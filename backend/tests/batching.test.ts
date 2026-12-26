import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OfferStatus, OrderStatus, PaymentStatus, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/config/db';
import { env } from '../src/config/env';
import { connectRedis, disconnectRedis, redis } from '../src/config/redis';
import {
  computeBatchOrderEtas,
  evaluateBatchCompatibility,
} from '../src/modules/dispatch/batching';
import { closeTrackingSubscriber } from '../src/modules/orders/tracking.service';
import { closeDispatchQueue } from '../src/queues/dispatch.queue';
import { processDispatchJob } from '../src/queues/dispatch.worker';
import { signAuthToken } from '../src/utils/jwt';

interface ParsedSseEvent {
  id?: string;
  event: string;
  data: unknown;
}

class SseTestClient {
  public readonly events: ParsedSseEvent[] = [];
  private buffer = '';
  private waiters: Array<() => void> = [];
  private readonly req: http.ClientRequest;
  private readonly res: http.IncomingMessage;

  private constructor(req: http.ClientRequest, res: http.IncomingMessage) {
    this.req = req;
    this.res = res;

    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.flushEvents();
    });
  }

  static connect(
    baseUrl: string,
    path: string,
    headers: Record<string, string>,
  ): Promise<SseTestClient> {
    return new Promise((resolve, reject) => {
      const url = new URL(path, baseUrl);
      const req = http.request(url, { method: 'GET', headers }, (res) => {
        resolve(new SseTestClient(req, res));
      });
      req.on('error', reject);
      req.end();
    });
  }

  private flushEvents(): void {
    const frames = this.buffer.split('\n\n');
    this.buffer = frames.pop() ?? '';

    for (const frame of frames) {
      const lines = frame.split('\n').map((l) => l.trimEnd());
      let eventName = 'message';
      let id: string | undefined;
      const dataLines: string[] = [];

      for (const line of lines) {
        if (!line || line.startsWith(':')) {
          continue;
        }
        if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('id:')) {
          id = line.slice('id:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trim());
        }
      }

      if (dataLines.length > 0) {
        this.events.push({
          id,
          event: eventName,
          data: JSON.parse(dataLines.join('\n')),
        });
      }
    }

    for (const resolve of this.waiters.splice(0)) {
      resolve();
    }
  }

  async waitForEvent(
    predicate: (evt: ParsedSseEvent) => boolean,
    timeoutMs = 5000,
  ): Promise<ParsedSseEvent> {
    const existing = this.events.find(predicate);
    if (existing) {
      return existing;
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });

      const found = this.events.find(predicate);
      if (found) {
        return found;
      }
    }

    throw new Error(`Timed out waiting for SSE event. Received: ${JSON.stringify(this.events)}`);
  }

  close(): void {
    this.res.destroy();
    this.req.destroy();
  }
}

async function cleanupTestState(): Promise<void> {
  await redis.flushdb();
  await prisma.outboxEvent.deleteMany();
  await prisma.paymentEvent.deleteMany();
  await prisma.orderStatusHistory.deleteMany();
  await prisma.dispatchOffer.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.menuItem.deleteMany();
  await prisma.rider.deleteMany();
  await prisma.restaurant.deleteMany();
  await prisma.user.deleteMany();
}

describe('Smart Rider Batching', () => {
  let server: http.Server;
  let baseUrl: string;
  let customerToken: string;
  let ownerNearAToken: string;
  let ownerNearBToken: string;
  let ownerFarToken: string;
  let restNearAId: string;
  let restNearBId: string;
  let restFarId: string;
  let itemNearAId: string;
  let itemNearBId: string;
  let itemFarId: string;
  let rider1Id: string;
  let rider2Id: string;
  let rider1Token: string;
  let rider2Token: string;

  beforeAll(async () => {
    expect(env.DATABASE_URL).toContain('tomato_test');
    expect(env.REDIS_URL).toMatch(/\/1$/);
    await prisma.$connect();
    await connectRedis();

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await cleanupTestState();
    const passwordHash = await bcrypt.hash('StrongPassword123', 4);

    const [cust, ownerA, ownerB, ownerFar, rUser1, rUser2] = await Promise.all([
      prisma.user.create({
        data: {
          name: 'Batch Customer',
          email: 'batch-cust@example.com',
          password: passwordHash,
          role: Role.CUSTOMER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Owner Near A',
          email: 'batch-owner-a@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Owner Near B',
          email: 'batch-owner-b@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Owner Far',
          email: 'batch-owner-far@example.com',
          password: passwordHash,
          role: Role.RESTAURANT,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Batch Rider 1',
          email: 'batch-rider-1@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
      prisma.user.create({
        data: {
          name: 'Batch Rider 2',
          email: 'batch-rider-2@example.com',
          password: passwordHash,
          role: Role.RIDER,
        },
      }),
    ]);

    // Near A at base (25.2138, 75.8648)
    // Near B ~0.5 km North (25.2183, 75.8648)
    // Far   ~4.0 km East  (25.2138, 75.9045)
    const [restA, restB, restFar] = await Promise.all([
      prisma.restaurant.create({
        data: {
          userId: ownerA.id,
          name: 'Kitchen Near A',
          latitude: 25.2138,
          longitude: 75.8648,
        },
      }),
      prisma.restaurant.create({
        data: {
          userId: ownerB.id,
          name: 'Kitchen Near B',
          latitude: 25.2183,
          longitude: 75.8648,
        },
      }),
      prisma.restaurant.create({
        data: {
          userId: ownerFar.id,
          name: 'Kitchen Far',
          latitude: 25.2138,
          longitude: 75.9045,
        },
      }),
    ]);

    const [itemA, itemB, itemF] = await Promise.all([
      prisma.menuItem.create({
        data: {
          restaurantId: restA.id,
          name: 'Dosa',
          price: '120.00',
          isAvailable: true,
        },
      }),
      prisma.menuItem.create({
        data: {
          restaurantId: restB.id,
          name: 'Idli',
          price: '80.00',
          isAvailable: true,
        },
      }),
      prisma.menuItem.create({
        data: {
          restaurantId: restFar.id,
          name: 'Burger',
          price: '150.00',
          isAvailable: true,
        },
      }),
    ]);

    const [r1, r2] = await Promise.all([
      prisma.rider.create({
        data: { userId: rUser1.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
      prisma.rider.create({
        data: { userId: rUser2.id, isOnline: false, capacity: 2, activeOrders: 0 },
      }),
    ]);

    customerToken = signAuthToken({ sub: cust.id, role: Role.CUSTOMER });
    ownerNearAToken = signAuthToken({ sub: ownerA.id, role: Role.RESTAURANT });
    ownerNearBToken = signAuthToken({ sub: ownerB.id, role: Role.RESTAURANT });
    ownerFarToken = signAuthToken({ sub: ownerFar.id, role: Role.RESTAURANT });
    restNearAId = restA.id;
    restNearBId = restB.id;
    restFarId = restFar.id;
    itemNearAId = itemA.id;
    itemNearBId = itemB.id;
    itemFarId = itemF.id;
    rider1Id = r1.id;
    rider2Id = r2.id;
    rider1Token = signAuthToken({ sub: rUser1.id, role: Role.RIDER });
    rider2Token = signAuthToken({ sub: rUser2.id, role: Role.RIDER });
  });

  afterAll(async () => {
    await closeTrackingSubscriber();
    await closeDispatchQueue();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cleanupTestState();
    await disconnectRedis();
    await prisma.$disconnect();
  });

  async function createReadyOrder(params: {
    restaurantId: string;
    menuItemId: string;
    ownerToken: string;
    deliveryLat?: number;
    deliveryLng?: number;
  }): Promise<string> {
    const body: Record<string, unknown> = {
      restaurant_id: params.restaurantId,
      items: [{ menu_item_id: params.menuItemId, quantity: 1 }],
    };
    if (params.deliveryLat !== undefined && params.deliveryLng !== undefined) {
      body.delivery_lat = params.deliveryLat;
      body.delivery_lng = params.deliveryLng;
    }

    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
    expect(createRes.status).toBe(201);
    const orderId = createRes.body.order.id as string;

    await prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: PaymentStatus.SUCCEEDED },
    });

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${params.ownerToken}`)
      .send({ status: OrderStatus.ACCEPTED });

    await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${params.ownerToken}`)
      .send({ status: OrderStatus.READY });

    return orderId;
  }

  it('evaluates batch compatibility and multi-order ETAs accurately', () => {
    const riderLoc = { lat: 25.2138, lng: 75.8648 };
    const existing = {
      id: 'order-1',
      status: OrderStatus.READY,
      restaurant: { id: 'rest-a', latitude: 25.2138, longitude: 75.8648 },
      deliveryLatitude: 25.2318, // 2 km North
      deliveryLongitude: 75.8648,
    };

    // Compatible: nearby restaurant (+0.5 km N) and nearby destination (+2.5 km N, same heading)
    const compatibleSecond = {
      id: 'order-2',
      status: OrderStatus.READY,
      restaurant: { id: 'rest-b', latitude: 25.2183, longitude: 75.8648 },
      deliveryLatitude: 25.2363,
      deliveryLongitude: 75.8648,
    };

    const ok = evaluateBatchCompatibility(riderLoc, [existing], compatibleSecond);
    expect(ok.compatible).toBe(true);
    expect(ok.restaurantDistanceKm).toBeLessThan(1.0);
    expect(ok.destinationDistanceKm).toBeLessThan(1.0);

    const etaPlan = computeBatchOrderEtas(riderLoc, [existing, compatibleSecond]);
    expect(etaPlan).not.toBeNull();
    expect(etaPlan!.etasByOrderId.get('order-1')!.etaMinutes).toBeGreaterThan(0);
    expect(etaPlan!.etasByOrderId.get('order-2')!.etaMinutes).toBeGreaterThanOrEqual(
      etaPlan!.etasByOrderId.get('order-1')!.etaMinutes,
    );

    // Incompatible: opposite direction (Southbound)
    const oppositeSecond = {
      id: 'order-opp',
      status: OrderStatus.READY,
      restaurant: { id: 'rest-a', latitude: 25.2138, longitude: 75.8648 },
      deliveryLatitude: 25.1958, // 2 km South
      deliveryLongitude: 75.8648,
    };
    const opp = evaluateBatchCompatibility(riderLoc, [existing], oppositeSecond);
    expect(opp.compatible).toBe(false);
    expect(['DESTINATIONS_TOO_FAR', 'INCOMPATIBLE_ROUTE_DIRECTION']).toContain(opp.reason);

    // Incompatible: far restaurant (> 2.0 km)
    const farRestSecond = {
      id: 'order-far-rest',
      status: OrderStatus.READY,
      restaurant: { id: 'rest-far', latitude: 25.2138, longitude: 75.9045 },
      deliveryLatitude: 25.2318,
      deliveryLongitude: 75.8648,
    };
    const farRest = evaluateBatchCompatibility(riderLoc, [existing], farRestSecond);
    expect(farRest.compatible).toBe(false);
    expect(farRest.reason).toBe('RESTAURANTS_TOO_FAR');
  });

  it('validates paired delivery_lat / delivery_lng on POST /api/orders', async () => {
    const partialRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        restaurant_id: restNearAId,
        items: [{ menu_item_id: itemNearAId, quantity: 1 }],
        delivery_lat: 25.2318,
      });
    expect(partialRes.status).toBe(400);
    expect(partialRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('batches a compatible second order onto a rider carrying one active order and updates ETAs for both orders', async () => {
    // Only Rider 1 is online near Kitchen A / B
    await request(app)
      .post(`/api/riders/${rider1Id}/location`)
      .set('Authorization', `Bearer ${rider1Token}`)
      .send({ lat: 25.2138, lng: 75.8648 });

    // Order 1: Near A -> 2.0 km North
    const order1Id = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.2318,
      deliveryLng: 75.8648,
    });

    const dispatch1 = await processDispatchJob({ orderId: order1Id }, { scheduleTimeout: false });
    expect(dispatch1).toMatchObject({ status: 'offer_prepared', riderId: rider1Id });
    if (dispatch1.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared for order 1');
    }

    const accept1 = await request(app)
      .post(`/api/riders/${rider1Id}/offers/${dispatch1.offerId}/accept`)
      .set('Authorization', `Bearer ${rider1Token}`);
    expect(accept1.status).toBe(200);

    const o1BeforeBatch = await request(app)
      .get(`/api/orders/${order1Id}`)
      .set('Authorization', `Bearer ${customerToken}`);
    const singleEtaOrder1 = o1BeforeBatch.body.order.estimatedEtaMinutes as number;
    expect(singleEtaOrder1).toBeGreaterThan(0);

    // Subscribe to Order 1 SSE stream before batching Order 2
    const sseClient1 = await SseTestClient.connect(baseUrl, `/api/orders/${order1Id}/track`, {
      Authorization: `Bearer ${customerToken}`,
    });
    await sseClient1.waitForEvent((e) => e.event === 'snapshot');

    // Order 2: Near B (~0.5 km North) -> 2.5 km North (compatible route)
    const order2Id = await createReadyOrder({
      restaurantId: restNearBId,
      menuItemId: itemNearBId,
      ownerToken: ownerNearBToken,
      deliveryLat: 25.2363,
      deliveryLng: 75.8648,
    });

    const dispatch2 = await processDispatchJob({ orderId: order2Id }, { scheduleTimeout: false });
    expect(dispatch2).toMatchObject({ status: 'offer_prepared', riderId: rider1Id });
    if (dispatch2.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared for order 2');
    }

    const accept2 = await request(app)
      .post(`/api/riders/${rider1Id}/offers/${dispatch2.offerId}/accept`)
      .set('Authorization', `Bearer ${rider1Token}`);
    expect(accept2.status).toBe(200);

    // Rider now carries 2 active orders
    const riderAfterBatch = await prisma.rider.findUniqueOrThrow({ where: { id: rider1Id } });
    expect(riderAfterBatch.activeOrders).toBe(2);

    // Both orders have updated ETAs persisted in PostgreSQL
    const [o1AfterBatch, o2AfterBatch] = await Promise.all([
      request(app).get(`/api/orders/${order1Id}`).set('Authorization', `Bearer ${customerToken}`),
      request(app).get(`/api/orders/${order2Id}`).set('Authorization', `Bearer ${customerToken}`),
    ]);
    const batchedEta1 = o1AfterBatch.body.order.estimatedEtaMinutes as number;
    const batchedEta2 = o2AfterBatch.body.order.estimatedEtaMinutes as number;
    expect(batchedEta1).toBeGreaterThan(singleEtaOrder1);
    expect(batchedEta2).toBeGreaterThanOrEqual(batchedEta1);

    // Order 1 SSE subscriber received updated ETA event upon batching
    const updatedSse1 = await sseClient1.waitForEvent((e) => e.event === 'location');
    expect((updatedSse1.data as { eta_minutes: number }).eta_minutes).toBe(batchedEta1);
    sseClient1.close();

    // Order 3: compatible too, but Rider 1 already has 2 active orders (at max batch limit)
    const order3Id = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.233,
      deliveryLng: 75.8648,
    });
    const dispatch3 = await processDispatchJob({ orderId: order3Id }, { scheduleTimeout: false });
    expect(dispatch3).toEqual({
      status: 'no_candidates',
      orderId: order3Id,
      candidateCount: 0,
    });

    // Deliver Order 1 -> activeOrders drops to 1 and Order 2 ETA recalculates
    await request(app)
      .patch(`/api/orders/${order1Id}/status`)
      .set('Authorization', `Bearer ${rider1Token}`)
      .send({ status: OrderStatus.PICKED_UP });
    await request(app)
      .patch(`/api/orders/${order1Id}/status`)
      .set('Authorization', `Bearer ${rider1Token}`)
      .send({ status: OrderStatus.DELIVERED });

    const riderAfterDeliver1 = await prisma.rider.findUniqueOrThrow({ where: { id: rider1Id } });
    expect(riderAfterDeliver1.activeOrders).toBe(1);

    const o2AfterDeliver1 = await request(app)
      .get(`/api/orders/${order2Id}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(o2AfterDeliver1.body.order.estimatedEtaMinutes).toBeLessThan(batchedEta2);
  });

  it('rejects batching when routes are incompatible (opposite direction or far restaurant) and prefers idle compatible rider', async () => {
    // Rider 1 is right at Kitchen Near A carrying Northbound Order 1
    await request(app)
      .post(`/api/riders/${rider1Id}/location`)
      .set('Authorization', `Bearer ${rider1Token}`)
      .send({ lat: 25.2138, lng: 75.8648 });

    const northOrderId = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.2318, // 2 km North
      deliveryLng: 75.8648,
    });

    const d1 = await processDispatchJob({ orderId: northOrderId }, { scheduleTimeout: false });
    if (d1.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    await request(app)
      .post(`/api/riders/${rider1Id}/offers/${d1.offerId}/accept`)
      .set('Authorization', `Bearer ${rider1Token}`);

    // Southbound order from the SAME restaurant (opposite direction, >90 deg)
    const southOrderId = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.1958, // 2 km South
      deliveryLng: 75.8648,
    });

    // With only Rider 1 online -> rejected for incompatible route
    const dSouthAlone = await processDispatchJob({ orderId: southOrderId }, { scheduleTimeout: false });
    expect(dSouthAlone).toEqual({
      status: 'no_candidates',
      orderId: southOrderId,
      candidateCount: 0,
    });

    // Far restaurant order -> also rejected for Rider 1
    const farOrderId = await createReadyOrder({
      restaurantId: restFarId,
      menuItemId: itemFarId,
      ownerToken: ownerFarToken,
      deliveryLat: 25.2318,
      deliveryLng: 75.8648,
    });
    const dFarAlone = await processDispatchJob({ orderId: farOrderId }, { scheduleTimeout: false });
    expect(dFarAlone).toEqual({
      status: 'no_candidates',
      orderId: farOrderId,
      candidateCount: 0,
    });

    // When an idle Rider 2 is available ~1 km away, Southbound order is dispatched to Rider 2 (not Rider 1)
    await request(app)
      .post(`/api/riders/${rider2Id}/location`)
      .set('Authorization', `Bearer ${rider2Token}`)
      .send({ lat: 25.205, lng: 75.8648 });

    const dSouthWithIdle = await processDispatchJob(
      { orderId: southOrderId },
      { scheduleTimeout: false },
    );
    expect(dSouthWithIdle).toMatchObject({
      status: 'offer_prepared',
      orderId: southOrderId,
      riderId: rider2Id,
    });
  });

  it('enforces rider capacity cap (capacity=1 and max=2 even if capacity=3)', async () => {
    await prisma.rider.update({
      where: { id: rider1Id },
      data: { capacity: 1 },
    });
    await request(app)
      .post(`/api/riders/${rider1Id}/location`)
      .set('Authorization', `Bearer ${rider1Token}`)
      .send({ lat: 25.2138, lng: 75.8648 });

    const order1 = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.2318,
      deliveryLng: 75.8648,
    });
    const d1 = await processDispatchJob({ orderId: order1 }, { scheduleTimeout: false });
    if (d1.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    const a1 = await request(app)
      .post(`/api/riders/${rider1Id}/offers/${d1.offerId}/accept`)
      .set('Authorization', `Bearer ${rider1Token}`);
    expect(a1.status).toBe(200);

    // Rider with capacity=1 cannot get a 2nd compatible order
    const order2 = await createReadyOrder({
      restaurantId: restNearBId,
      menuItemId: itemNearBId,
      ownerToken: ownerNearBToken,
      deliveryLat: 25.2363,
      deliveryLng: 75.8648,
    });
    const d2 = await processDispatchJob({ orderId: order2 }, { scheduleTimeout: false });
    expect(d2).toEqual({
      status: 'no_candidates',
      orderId: order2,
      candidateCount: 0,
    });

    // Raise capacity to 3 -> rider still caps active batched orders at 2
    await prisma.rider.update({
      where: { id: rider1Id },
      data: { capacity: 3 },
    });
    const d2Cap3 = await processDispatchJob({ orderId: order2 }, { scheduleTimeout: false });
    expect(d2Cap3).toMatchObject({ status: 'offer_prepared', riderId: rider1Id });
    if (d2Cap3.status !== 'offer_prepared') {
      throw new Error('Expected offer_prepared');
    }
    const a2 = await request(app)
      .post(`/api/riders/${rider1Id}/offers/${d2Cap3.offerId}/accept`)
      .set('Authorization', `Bearer ${rider1Token}`);
    expect(a2.status).toBe(200);

    const order3 = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.238,
      deliveryLng: 75.8648,
    });
    const offer3 = await prisma.dispatchOffer.create({
      data: {
        orderId: order3,
        riderId: rider1Id,
        status: OfferStatus.PENDING,
        expiresAt: new Date(Date.now() + 30_000),
      },
    });
    const a3 = await request(app)
      .post(`/api/riders/${rider1Id}/offers/${offer3.id}/accept`)
      .set('Authorization', `Bearer ${rider1Token}`);
    expect(a3.status).toBe(409);
    expect(a3.body.error.code).toBe('RIDER_AT_CAPACITY');
    expect((await prisma.rider.findUniqueOrThrow({ where: { id: rider1Id } })).activeOrders).toBe(2);
  });

  it('prevents race conditions on concurrent batch offer acceptances and rejects concurrent incompatible routes atomically', async () => {
    await request(app)
      .post(`/api/riders/${rider1Id}/location`)
      .set('Authorization', `Bearer ${rider1Token}`)
      .send({ lat: 25.2138, lng: 75.8648 });

    // 1. Concurrent acceptance when Rider 1 is idle on two INCOMPATIBLE routes (North vs South)
    const northOrderId = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.2318, // North
      deliveryLng: 75.8648,
    });
    const southOrderId = await createReadyOrder({
      restaurantId: restNearAId,
      menuItemId: itemNearAId,
      ownerToken: ownerNearAToken,
      deliveryLat: 25.1958, // South
      deliveryLng: 75.8648,
    });

    const [northOffer, southOffer] = await Promise.all([
      prisma.dispatchOffer.create({
        data: {
          orderId: northOrderId,
          riderId: rider1Id,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
      prisma.dispatchOffer.create({
        data: {
          orderId: southOrderId,
          riderId: rider1Id,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
    ]);

    const [resNorth, resSouth] = await Promise.all([
      request(app)
        .post(`/api/riders/${rider1Id}/offers/${northOffer.id}/accept`)
        .set('Authorization', `Bearer ${rider1Token}`),
      request(app)
        .post(`/api/riders/${rider1Id}/offers/${southOffer.id}/accept`)
        .set('Authorization', `Bearer ${rider1Token}`),
    ]);

    expect([resNorth.status, resSouth.status].sort()).toEqual([200, 409]);
    const rejected = resNorth.status === 409 ? resNorth : resSouth;
    expect(rejected.body.error.code).toBe('BATCH_ROUTE_INCOMPATIBLE');
    expect((await prisma.rider.findUniqueOrThrow({ where: { id: rider1Id } })).activeOrders).toBe(1);

    // 2. Now Rider 1 carries 1 active order; two compatible orders compete concurrently for the 2nd slot
    const winningFirstOrder = await prisma.order.findUniqueOrThrow({
      where: { id: resNorth.status === 200 ? northOrderId : southOrderId },
    });
    const compatLat = winningFirstOrder.deliveryLatitude! + 0.002;
    const compatOrderA = await createReadyOrder({
      restaurantId: restNearBId,
      menuItemId: itemNearBId,
      ownerToken: ownerNearBToken,
      deliveryLat: compatLat,
      deliveryLng: 75.8648,
    });
    const compatOrderB = await createReadyOrder({
      restaurantId: restNearBId,
      menuItemId: itemNearBId,
      ownerToken: ownerNearBToken,
      deliveryLat: compatLat + 0.001,
      deliveryLng: 75.8648,
    });

    const [offerCompatA, offerCompatB] = await Promise.all([
      prisma.dispatchOffer.create({
        data: {
          orderId: compatOrderA,
          riderId: rider1Id,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
      prisma.dispatchOffer.create({
        data: {
          orderId: compatOrderB,
          riderId: rider1Id,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
    ]);

    const [acceptCompatA, acceptCompatB] = await Promise.all([
      request(app)
        .post(`/api/riders/${rider1Id}/offers/${offerCompatA.id}/accept`)
        .set('Authorization', `Bearer ${rider1Token}`),
      request(app)
        .post(`/api/riders/${rider1Id}/offers/${offerCompatB.id}/accept`)
        .set('Authorization', `Bearer ${rider1Token}`),
    ]);

    expect([acceptCompatA.status, acceptCompatB.status].sort()).toEqual([200, 409]);
    const capLoser = acceptCompatA.status === 409 ? acceptCompatA : acceptCompatB;
    expect(capLoser.body.error.code).toBe('RIDER_AT_CAPACITY');
    expect((await prisma.rider.findUniqueOrThrow({ where: { id: rider1Id } })).activeOrders).toBe(2);
  });
});
