import { createHmac, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import { OfferStatus, OrderStatus } from '@prisma/client';
import { app } from '../src/app';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import { closeTrackingSubscriber } from '../src/modules/orders/tracking.service';
import {
  RIDERS_GEO_KEY,
  RIDERS_HEARTBEAT_KEY,
  startRiderCleanupJob,
  stopRiderCleanupJob,
} from '../src/modules/riders/riders.service';
import {
  closeDispatchQueue,
  getDispatchQueue,
  startOutboxPublisherJob,
  stopOutboxPublisherJob,
} from '../src/queues/dispatch.queue';
import { createDispatchWorker } from '../src/queues/dispatch.worker';
import { calculateHaversineDistanceKm } from '../src/utils/eta';

interface SimConfig {
  riders: number;
  restaurants: number;
  customers: number;
  orders: number;
  durationSec: number;
  locationIntervalMs: number;
  capacity: number;
  centerLat: number;
  centerLng: number;
  cleanup: boolean;
}

interface SimRider {
  id: string;
  token: string;
  capacity: number;
  lat: number;
  lng: number;
}

interface SimRestaurant {
  id: string;
  token: string;
  menuItemId: string;
  price: number;
  lat: number;
  lng: number;
}

interface SimCustomer {
  id: string;
  token: string;
}

function parseArgs(argv: string[]): SimConfig {
  const getNum = (flag: string, fallback: number): number => {
    const idx = argv.indexOf(flag);
    if (idx === -1 || idx + 1 >= argv.length) {
      return fallback;
    }
    const parsed = Number(argv[idx + 1]);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  return {
    riders: Math.floor(getNum('--riders', 100)),
    restaurants: Math.floor(getNum('--restaurants', 10)),
    customers: Math.floor(getNum('--customers', 100)),
    orders: Math.floor(getNum('--orders', 200)),
    durationSec: getNum('--duration', 60),
    locationIntervalMs: Math.floor(getNum('--location-interval', 5000)),
    capacity: Math.floor(getNum('--capacity', 2)),
    centerLat: 25.2138,
    centerLng: 75.8648,
    cleanup: argv.includes('--cleanup'),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return sortedValues[index];
}

function summarizeDurations(values: number[]): {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
} {
  if (values.length === 0) {
    return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avgMs: sum / sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
  };
}

async function apiJson<T>(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
    metricName?: string;
    metrics?: Map<string, number[]>;
  } = {},
): Promise<{ status: number; data: T; durationMs: number }> {
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  let rawBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    rawBody = JSON.stringify(options.body);
  }

  const startedAt = performance.now();
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: rawBody,
  });
  const data = (await res.json()) as T;
  const durationMs = performance.now() - startedAt;

  if (options.metricName && options.metrics) {
    const bucket = options.metrics.get(options.metricName) ?? [];
    bucket.push(durationMs);
    options.metrics.set(options.metricName, bucket);
  }

  return { status: res.status, data, durationMs };
}

function signWebhook(rawBody: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', env.WEBHOOK_SECRET)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

async function cleanupSimulationBatch(params: {
  actorIdempotencyKey: string;
  orderIds: string[];
  riderIds: string[];
  restaurantIds: string[];
  userIds: string[];
  paymentEventIds: string[];
}): Promise<void> {
  const { actorIdempotencyKey, orderIds, riderIds, restaurantIds, userIds, paymentEventIds } =
    params;

  // Remove only BullMQ jobs created for this batch's orders (never obliterate shared queue)
  if (orderIds.length > 0) {
    const orderIdSet = new Set(orderIds);
    const queue = getDispatchQueue();
    const jobs = await queue
      .getJobs(['wait', 'active', 'delayed', 'completed', 'failed', 'paused'])
      .catch(() => []);
    for (const job of jobs) {
      const data = job?.data as { orderId?: string } | undefined;
      if (data?.orderId && orderIdSet.has(data.orderId)) {
        await job.remove().catch(() => undefined);
      }
    }
  }

  // Remove only Redis entries belonging to this batch
  const redisPipeline = redis.pipeline();
  redisPipeline.del(`eval:actors:idem:${actorIdempotencyKey}`);
  if (riderIds.length > 0) {
    redisPipeline.zrem(RIDERS_GEO_KEY, ...riderIds);
    redisPipeline.zrem(RIDERS_HEARTBEAT_KEY, ...riderIds);
    for (const riderId of riderIds) {
      redisPipeline.del(`dispatch:rider_misses:${riderId}`);
    }
  }
  await redisPipeline.exec().catch(() => undefined);

  // Remove only DB rows belonging to this batch
  if (orderIds.length > 0) {
    for (let i = 0; i < orderIds.length; i += 50) {
      const chunk = orderIds.slice(i, i + 50);
      await prisma.outboxEvent.deleteMany({
        where: {
          OR: chunk.map((id) => ({
            payload: { path: ['orderId'], equals: id },
          })),
        },
      });
    }
  }

  if (paymentEventIds.length > 0) {
    await prisma.paymentEvent.deleteMany({
      where: { eventId: { in: paymentEventIds } },
    });
  }

  if (orderIds.length > 0) {
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.payment.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  }

  if (restaurantIds.length > 0) {
    await prisma.menuItem.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  }
  if (riderIds.length > 0) {
    await prisma.rider.deleteMany({ where: { id: { in: riderIds } } });
  }
  if (restaurantIds.length > 0) {
    await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
  }
  if (userIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
}

async function runSimulation(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  const simStartMs = Date.now();
  const simDeadlineMs = simStartMs + config.durationSec * 1000;

  console.log('============================================================');
  console.log('Tomato Live - Load & Dispatch Simulator');
  console.log(
    `Config: riders=${config.riders}, restaurants=${config.restaurants}, customers=${config.customers}, orders=${config.orders}, duration=${config.durationSec}s, locationInterval=${config.locationIntervalMs}ms, capacity=${config.capacity}`,
  );
  console.log('============================================================');

  const previousEvalFlag = env.ENABLE_EVAL_ENDPOINTS;
  env.ENABLE_EVAL_ENDPOINTS = true;

  await connectDatabase();
  await connectRedis();

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let queueFailures = 0;
  const worker = createDispatchWorker();
  worker.worker.on('failed', () => {
    queueFailures += 1;
  });

  startOutboxPublisherJob(250);
  startRiderCleanupJob(15_000);

  const actorIdempotencyKey = `sim-${randomUUID()}`;
  const createdOrderIds: string[] = [];
  const createdRiderIds: string[] = [];
  const createdRestaurantIds: string[] = [];
  const createdCustomerIds: string[] = [];
  const createdUserIds = new Set<string>();
  const createdPaymentEventIds: string[] = [];
  const orderIdempotencyKeys: string[] = [];
  const acceptedDistanceKmList: number[] = [];
  const endpointMetrics = new Map<string, number[]>();

  let stopping = false;

  try {
    // 1. Create test actors via POST /api/eval/actors
    const actorsRes = await apiJson<{
      riders: Array<{ id: string; token: string; capacity: number }>;
      restaurants: Array<{ id: string; token: string }>;
      customers: Array<{ id: string; token: string }>;
    }>(baseUrl, '/api/eval/actors', {
      method: 'POST',
      headers: { 'Idempotency-Key': actorIdempotencyKey },
      body: {
        riders: config.riders,
        restaurants: config.restaurants,
        customers: config.customers,
        near: { lat: config.centerLat, lng: config.centerLng },
        rider_capacity: config.capacity,
      },
      metricName: 'POST /api/eval/actors',
      metrics: endpointMetrics,
    });

    if (actorsRes.status !== 201) {
      throw new Error(`Failed to create eval actors: HTTP ${actorsRes.status}`);
    }

    for (const r of actorsRes.data.riders) {
      createdRiderIds.push(r.id);
    }
    for (const rest of actorsRes.data.restaurants) {
      createdRestaurantIds.push(rest.id);
    }
    for (const c of actorsRes.data.customers) {
      createdCustomerIds.push(c.id);
      createdUserIds.add(c.id);
    }

    // Track exact User IDs and coordinates for restaurants and riders in this batch
    const [dbRestaurants, dbRiders] = await Promise.all([
      prisma.restaurant.findMany({
        where: { id: { in: createdRestaurantIds } },
        select: { id: true, userId: true, latitude: true, longitude: true },
      }),
      prisma.rider.findMany({
        where: { id: { in: createdRiderIds } },
        select: { id: true, userId: true },
      }),
    ]);

    for (const rest of dbRestaurants) {
      createdUserIds.add(rest.userId);
    }
    for (const rider of dbRiders) {
      createdUserIds.add(rider.userId);
    }

    const restCoordMap = new Map(dbRestaurants.map((r) => [r.id, r]));

    const simRestaurants: SimRestaurant[] = [];
    for (let i = 0; i < actorsRes.data.restaurants.length; i += 1) {
      const rest = actorsRes.data.restaurants[i];
      const coords = restCoordMap.get(rest.id)!;
      const price = 150 + (i % 5) * 25;
      const menuItem = await prisma.menuItem.create({
        data: {
          restaurantId: rest.id,
          name: `Sim Dish ${i + 1}`,
          price: price.toFixed(2),
          isAvailable: true,
        },
      });
      simRestaurants.push({
        id: rest.id,
        token: rest.token,
        menuItemId: menuItem.id,
        price,
        lat: coords.latitude,
        lng: coords.longitude,
      });
    }

    const simRiders: SimRider[] = actorsRes.data.riders.map((r, idx) => ({
      id: r.id,
      token: r.token,
      capacity: r.capacity,
      lat: config.centerLat + ((idx % 10) - 5) * 0.0015,
      lng: config.centerLng + (Math.floor(idx / 10) - 5) * 0.0015,
    }));
    const simCustomers: SimCustomer[] = actorsRes.data.customers;

    // 2. Register initial rider locations via POST /api/riders/:id/location
    await Promise.all(
      simRiders.map((rider) =>
        apiJson(baseUrl, `/api/riders/${rider.id}/location`, {
          method: 'POST',
          token: rider.token,
          body: { lat: rider.lat, lng: rider.lng },
          metricName: 'POST /api/riders/:id/location',
          metrics: endpointMetrics,
        }),
      ),
    );

    const restaurantByOrder = new Map<string, SimRestaurant>();
    const ignoredOffers = new Set<string>();
    const activeDeliveries = new Map<string, { orderId: string; rider: SimRider }>();

    // 3. Background rider movement loop around the city
    const movementLoop = (async () => {
      while (!stopping && Date.now() < simDeadlineMs) {
        await sleep(config.locationIntervalMs);
        if (stopping || Date.now() >= simDeadlineMs) {
          break;
        }
        await Promise.all(
          simRiders.map(async (rider, idx) => {
            if (stopping) {
              return;
            }
            const angle = (Date.now() / 1000 + idx) * 0.4;
            rider.lat = Number((rider.lat + Math.sin(angle) * 0.0005).toFixed(6));
            rider.lng = Number((rider.lng + Math.cos(angle) * 0.0005).toFixed(6));
            await apiJson(baseUrl, `/api/riders/${rider.id}/location`, {
              method: 'POST',
              token: rider.token,
              body: { lat: rider.lat, lng: rider.lng },
              metricName: 'POST /api/riders/:id/location',
              metrics: endpointMetrics,
            }).catch(() => undefined);
          }),
        );
      }
    })();

    // 8 & 9. Background rider offer polling, acceptance, rejection (timeout), and delivery loop
    const riderLoop = (async () => {
      let pollTick = 0;
      while (!stopping && Date.now() < simDeadlineMs) {
        pollTick += 1;

        const batchSize = 25;
        for (let start = 0; start < simRiders.length; start += batchSize) {
          if (stopping || Date.now() >= simDeadlineMs) {
            break;
          }
          const slice = simRiders.slice(start, start + batchSize);
          await Promise.all(
            slice.map(async (rider) => {
              const offersRes = await apiJson<{
                offers: Array<{ offer_id: string; order_id: string }>;
              }>(baseUrl, `/api/riders/${rider.id}/offers`, {
                token: rider.token,
                metricName: 'GET /api/riders/:id/offers',
                metrics: endpointMetrics,
              }).catch(() => null);

              if (!offersRes || offersRes.status !== 200 || offersRes.data.offers.length === 0) {
                return;
              }

              for (const offer of offersRes.data.offers) {
                if (ignoredOffers.has(offer.offer_id)) {
                  continue;
                }

                // Simulate ~10% rider rejections/ignores so 30s timeout + re-offer is exercised when duration permits
                if (config.durationSec >= 45 && pollTick % 10 === 0) {
                  ignoredOffers.add(offer.offer_id);
                  continue;
                }

                const acceptRes = await apiJson<{
                  offer?: { id: string; orderId: string; status: string };
                  order?: { id: string; status: string; total: string };
                }>(baseUrl, `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, {
                  method: 'POST',
                  token: rider.token,
                  metricName: 'POST /api/riders/:id/offers/:offerId/accept',
                  metrics: endpointMetrics,
                }).catch(() => null);

                if (acceptRes && acceptRes.status === 200) {
                  const rest = restaurantByOrder.get(offer.order_id);
                  if (rest) {
                    const dist = calculateHaversineDistanceKm(
                      { lat: rider.lat, lng: rider.lng },
                      { lat: rest.lat, lng: rest.lng },
                    );
                    if (dist !== null) {
                      acceptedDistanceKmList.push(dist);
                    }
                  }

                  const deliveryKey = offer.order_id;
                  if (!activeDeliveries.has(deliveryKey)) {
                    activeDeliveries.set(deliveryKey, { orderId: offer.order_id, rider });
                    void (async () => {
                      await sleep(Math.min(1500, Math.max(300, config.durationSec * 20)));
                      if (stopping) {
                        return;
                      }
                      const pickRes = await apiJson(baseUrl, `/api/orders/${offer.order_id}/status`, {
                        method: 'PATCH',
                        token: rider.token,
                        body: { status: OrderStatus.PICKED_UP },
                        metricName: 'PATCH /api/orders/:id/status (PICKED_UP)',
                        metrics: endpointMetrics,
                      }).catch(() => null);

                      if (!pickRes || pickRes.status !== 200 || stopping) {
                        return;
                      }

                      await sleep(Math.min(2000, Math.max(400, config.durationSec * 25)));
                      if (stopping) {
                        return;
                      }
                      await apiJson(baseUrl, `/api/orders/${offer.order_id}/status`, {
                        method: 'PATCH',
                        token: rider.token,
                        body: { status: OrderStatus.DELIVERED },
                        metricName: 'PATCH /api/orders/:id/status (DELIVERED)',
                        metrics: endpointMetrics,
                      }).catch(() => undefined);
                    })();
                  }
                }
              }
            }),
          );
        }

        await sleep(300);
      }
    })();

    // 4-7. Order creation, payment webhook, restaurant accept, and READY pacing across simulation window
    const orderWindowMs = Math.max(1000, Math.floor(config.durationSec * 1000 * 0.55));
    const perOrderDelayMs = orderWindowMs / Math.max(1, config.orders);

    const runOrderLifecycle = async (idx: number): Promise<void> => {
      const customer = simCustomers[idx % simCustomers.length];
      const restaurant = simRestaurants[idx % simRestaurants.length];
      const quantity = (idx % 3) + 1;
      const idemKey = `sim-order-${randomUUID()}`;
      orderIdempotencyKeys.push(idemKey);

      const createPayload = {
        restaurant_id: restaurant.id,
        items: [{ menu_item_id: restaurant.menuItemId, quantity }],
      };

      const createRes = await apiJson<{
        order: { id: string; status: OrderStatus; total: string };
      }>(baseUrl, '/api/orders', {
        method: 'POST',
        token: customer.token,
        headers: { 'Idempotency-Key': idemKey },
        body: createPayload,
        metricName: 'POST /api/orders',
        metrics: endpointMetrics,
      });

      if (createRes.status !== 201) {
        throw new Error(`Order creation failed: HTTP ${createRes.status}`);
      }

      const orderId = createRes.data.order.id;
      createdOrderIds.push(orderId);
      restaurantByOrder.set(orderId, restaurant);

      // Periodic duplicate idempotency check (must return original order, never a duplicate)
      if (idx % 25 === 0) {
        const dupRes = await apiJson<{
          order: { id: string };
        }>(baseUrl, '/api/orders', {
          method: 'POST',
          token: customer.token,
          headers: { 'Idempotency-Key': idemKey },
          body: createPayload,
          metricName: 'POST /api/orders (idempotency replay)',
          metrics: endpointMetrics,
        });
        if (dupRes.status !== 200 || dupRes.data.order.id !== orderId) {
          throw new Error(`Idempotency replay violation on key ${idemKey}`);
        }
      }

      // 5. Simulate successful payment webhook with exact raw JSON bytes
      const eventId = `evt_sim_${randomUUID()}`;
      createdPaymentEventIds.push(eventId);
      const webhookPayload = JSON.stringify({
        id: eventId,
        type: 'payment.succeeded',
        data: {
          order_id: orderId,
          amount: Number(createRes.data.order.total),
        },
      });
      const webhookStart = performance.now();
      const rawWebhookRes = await fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Signature': signWebhook(webhookPayload),
        },
        body: webhookPayload,
      });
      const webhookDuration = performance.now() - webhookStart;
      const webhookBucket = endpointMetrics.get('POST /api/payments/webhook') ?? [];
      webhookBucket.push(webhookDuration);
      endpointMetrics.set('POST /api/payments/webhook', webhookBucket);

      if (rawWebhookRes.status !== 200) {
        throw new Error(
          `Webhook failed for order ${orderId}: HTTP ${rawWebhookRes.status}`,
        );
      }

      // 6. Restaurant accepts order
      const acceptRes = await apiJson(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: restaurant.token,
        body: { status: OrderStatus.ACCEPTED },
        metricName: 'PATCH /api/orders/:id/status (ACCEPTED)',
        metrics: endpointMetrics,
      });
      if (acceptRes.status !== 200) {
        throw new Error(`Restaurant accept failed for order ${orderId}: HTTP ${acceptRes.status}`);
      }

      // 7. Restaurant marks order READY (triggers Outbox -> BullMQ -> Dispatch Worker)
      const readyRes = await apiJson(baseUrl, `/api/orders/${orderId}/status`, {
        method: 'PATCH',
        token: restaurant.token,
        body: { status: OrderStatus.READY },
        metricName: 'PATCH /api/orders/:id/status (READY)',
        metrics: endpointMetrics,
      });
      if (readyRes.status !== 200) {
        throw new Error(`Restaurant ready failed for order ${orderId}: HTTP ${readyRes.status}`);
      }
    };

    const orderPromises: Array<Promise<void>> = [];
    for (let i = 0; i < config.orders; i += 1) {
      if (Date.now() >= simDeadlineMs) {
        break;
      }
      orderPromises.push(runOrderLifecycle(i));
      const targetTime = simStartMs + Math.round((i + 1) * perOrderDelayMs);
      const waitMs = targetTime - Date.now();
      if (waitMs > 5) {
        await sleep(waitMs);
      }
    }

    await Promise.all(orderPromises);

    const remainingMs = simDeadlineMs - Date.now();
    if (remainingMs > 0) {
      await sleep(remainingMs);
    }

    stopping = true;
    await Promise.allSettled([movementLoop, riderLoop]);
    await sleep(500);

    // 10. Collect metrics directly from PostgreSQL
    const [orders, readyHistory, firstOffers, expiredOffersCount, acceptedOffersByOrder] =
      await Promise.all([
        prisma.order.findMany({
          where: { id: { in: createdOrderIds } },
          select: { id: true, status: true, riderId: true, idempotencyKey: true },
        }),
        prisma.orderStatusHistory.findMany({
          where: { orderId: { in: createdOrderIds }, newStatus: OrderStatus.READY },
          select: { orderId: true, createdAt: true },
        }),
        prisma.dispatchOffer.findMany({
          where: { orderId: { in: createdOrderIds } },
          orderBy: { createdAt: 'asc' },
          select: { orderId: true, createdAt: true, status: true, expiresAt: true, updatedAt: true },
        }),
        prisma.dispatchOffer.count({
          where: { orderId: { in: createdOrderIds }, status: OfferStatus.EXPIRED },
        }),
        prisma.dispatchOffer.groupBy({
          by: ['orderId'],
          where: { orderId: { in: createdOrderIds }, status: OfferStatus.ACCEPTED },
          _count: { orderId: true },
        }),
      ]);

    const readyTimeMap = new Map<string, number>();
    for (const h of readyHistory) {
      if (!readyTimeMap.has(h.orderId)) {
        readyTimeMap.set(h.orderId, h.createdAt.getTime());
      }
    }

    const firstOfferTimeMap = new Map<string, number>();
    for (const o of firstOffers) {
      if (!firstOfferTimeMap.has(o.orderId)) {
        firstOfferTimeMap.set(o.orderId, o.createdAt.getTime());
      }
    }

    const dispatchLatenciesMs: number[] = [];
    for (const [orderId, readyTs] of readyTimeMap.entries()) {
      const offerTs = firstOfferTimeMap.get(orderId);
      if (offerTs !== undefined) {
        dispatchLatenciesMs.push(Math.max(0, offerTs - readyTs));
      }
    }
    dispatchLatenciesMs.sort((a, b) => a - b);

    const avgLatencyMs =
      dispatchLatenciesMs.length > 0
        ? dispatchLatenciesMs.reduce((sum, v) => sum + v, 0) / dispatchLatenciesMs.length
        : 0;
    const p50LatencyMs = percentile(dispatchLatenciesMs, 50);
    const p95LatencyMs = percentile(dispatchLatenciesMs, 95);

    const avgDistanceKm =
      acceptedDistanceKmList.length > 0
        ? acceptedDistanceKmList.reduce((sum, d) => sum + d, 0) / acceptedDistanceKmList.length
        : 0;

    const totalOrdersCreated = orders.length;
    const totalOrdersReady = readyTimeMap.size;
    const totalAssigned = orders.filter((o) => o.riderId !== null).length;
    const totalUnassigned = orders.filter((o) => o.riderId === null).length;
    const totalDelivered = orders.filter((o) => o.status === OrderStatus.DELIVERED).length;

    // Correctness Invariant Checks
    const doubleAssignments = acceptedOffersByOrder.filter((g) => g._count.orderId > 1).length;

    const ridersCheck = await prisma.rider.findMany({
      where: { id: { in: createdRiderIds } },
      select: { id: true, capacity: true, activeOrders: true },
    });
    const activeAssignedCounts = await prisma.order.groupBy({
      by: ['riderId'],
      where: {
        id: { in: createdOrderIds },
        riderId: { not: null },
        status: { in: [OrderStatus.READY, OrderStatus.PICKED_UP] },
      },
      _count: { id: true },
    });
    const activeCountMap = new Map(
      activeAssignedCounts.map((row) => [row.riderId!, row._count.id]),
    );

    let capacityViolations = 0;
    for (const r of ridersCheck) {
      const liveAssigned = activeCountMap.get(r.id) ?? 0;
      if (r.activeOrders > r.capacity || r.activeOrders < 0 || liveAssigned > r.capacity) {
        capacityViolations += 1;
      }
    }

    const expiredAcceptedViolations = firstOffers.filter(
      (o) => o.status === OfferStatus.ACCEPTED && o.updatedAt.getTime() > o.expiresAt.getTime(),
    ).length;

    const duplicateIdempotencyViolations =
      new Set(orders.map((o) => o.idempotencyKey)).size !== orders.length ? 1 : 0;

    const elapsedSec = ((Date.now() - simStartMs) / 1000).toFixed(2);

    console.log('\n==================== SIMULATION REPORT ====================');
    console.log(`Elapsed time:               ${elapsedSec} s`);
    console.log(`Total orders created:       ${totalOrdersCreated}`);
    console.log(`Total orders READY:         ${totalOrdersReady}`);
    console.log(`Total assigned:             ${totalAssigned}`);
    console.log(`Total unassigned:           ${totalUnassigned}`);
    console.log(`Total delivered:            ${totalDelivered}`);
    console.log(`Average dispatch latency:   ${avgLatencyMs.toFixed(1)} ms`);
    console.log(`P50 dispatch latency:       ${p50LatencyMs.toFixed(1)} ms`);
    console.log(`P95 dispatch latency:       ${p95LatencyMs.toFixed(1)} ms`);
    console.log(`Average rider distance:     ${avgDistanceKm.toFixed(3)} km`);
    console.log(`Expired offers:             ${expiredOffersCount}`);
    console.log(`Double assignments:         ${doubleAssignments}`);
    console.log(`Capacity violations:        ${capacityViolations}`);
    console.log(`Expired offer acceptances:  ${expiredAcceptedViolations}`);
    console.log(`Duplicate order violations: ${duplicateIdempotencyViolations}`);
    console.log(`Queue failures:             ${queueFailures}`);
    console.log('------------------ API ENDPOINT LATENCY -------------------');
    for (const [endpoint, durations] of endpointMetrics.entries()) {
      const stats = summarizeDurations(durations);
      console.log(
        `${endpoint.padEnd(40)} n=${String(stats.count).padStart(4)} avg=${stats.avgMs
          .toFixed(1)
          .padStart(6)}ms p50=${stats.p50Ms.toFixed(1).padStart(6)}ms p95=${stats.p95Ms
          .toFixed(1)
          .padStart(6)}ms`,
      );
    }
    console.log('===========================================================');

    const hasInvariantFailure =
      doubleAssignments > 0 ||
      capacityViolations > 0 ||
      expiredAcceptedViolations > 0 ||
      duplicateIdempotencyViolations > 0;

    if (hasInvariantFailure) {
      console.error('CRITICAL INVARIANT VIOLATION DETECTED!');
      process.exitCode = 1;
    } else {
      console.log('ALL CORRECTNESS INVARIANTS PASSED (0 violations).');
    }
  } finally {
    stopping = true;
    env.ENABLE_EVAL_ENDPOINTS = previousEvalFlag;
    stopRiderCleanupJob();
    stopOutboxPublisherJob();
    await worker.close();

    // Remove simulated riders from Redis GEO/heartbeat sets even without --cleanup so live dispatch stays accurate
    if (createdRiderIds.length > 0 && !config.cleanup) {
      const redisPipeline = redis.pipeline();
      redisPipeline.zrem(RIDERS_GEO_KEY, ...createdRiderIds);
      redisPipeline.zrem(RIDERS_HEARTBEAT_KEY, ...createdRiderIds);
      await redisPipeline.exec().catch(() => undefined);
    }

    if (config.cleanup) {
      await cleanupSimulationBatch({
        actorIdempotencyKey,
        orderIds: createdOrderIds,
        riderIds: createdRiderIds,
        restaurantIds: createdRestaurantIds,
        userIds: Array.from(createdUserIds),
        paymentEventIds: createdPaymentEventIds,
      }).catch((cleanupErr) => {
        console.error('Simulation batch cleanup error:', cleanupErr);
      });
    }

    await closeDispatchQueue();
    await closeTrackingSubscriber();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.allSettled([disconnectDatabase(), disconnectRedis()]);
  }
}

void runSimulation().catch((error) => {
  console.error('Simulation failed:', error);
  process.exit(1);
});
