import { OfferStatus, OrderStatus } from '@prisma/client';
import { prisma } from '../../config/db';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { AppError } from '../../middleware/error';
import { scheduleOrderDispatchRetry } from '../../queues/dispatch.queue';
import type { AuthenticatedUser } from '../../types/express';
import { calculateEtaMinutes, type Coordinates } from '../../utils/eta';
import { assertOwnership } from '../../utils/ownership';
import {
  ACTIVE_ASSIGNED_ORDER_STATUSES,
  computeBatchOrderEtas,
  evaluateBatchCompatibility,
  getEffectiveBatchCapacity,
  type BatchableOrderNode,
} from '../dispatch/batching';
import { publishLiveOrderSyncByOrderId } from '../orders/live-sync.service';
import { publishOrderLocationEvent } from '../orders/tracking.service';
import type { UpdateRiderLocationInput } from './riders.schema';

export const RIDERS_GEO_KEY = 'riders:geo';
export const RIDERS_HEARTBEAT_KEY = 'riders:last_seen';
export const RIDER_OFFLINE_THRESHOLD_MS = 60_000;
export const RIDER_MISSES_KEY_PREFIX = 'dispatch:rider_misses:';
const CLEANUP_BATCH_LIMIT = 500;

const CLEANUP_STALE_RIDERS_LUA = `
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
if #stale > 0 then
  redis.call('ZREM', KEYS[1], unpack(stale))
  redis.call('ZREM', KEYS[2], unpack(stale))
end
return stale
`;

export interface LocationUpdateResult {
  riderId: string;
  lat: number;
  lng: number;
  isOnline: true;
  lastSeen: string;
}

export interface NearbyRider {
  riderId: string;
  userId: string;
  distanceKm: number;
  lat: number | null;
  lng: number | null;
  activeOrders: number;
  capacity: number;
  lastActiveMs: number;
}

export interface RiderOfferSummary {
  offer_id: string;
  order_id: string;
}

export interface AcceptOfferResult {
  offer: {
    id: string;
    orderId: string;
    riderId: string;
    status: OfferStatus;
  };
  order: {
    id: string;
    status: OrderStatus;
    total: string;
    riderId: string;
  };
}

export interface RejectOfferResult {
  offer: {
    id: string;
    orderId: string;
    riderId: string;
    status: OfferStatus;
  };
  reofferScheduled: boolean;
}

export interface RiderOfflineResult {
  riderId: string;
  isOnline: false;
  expiredOffersCount: number;
}

/** Increment the unanswered-timeout counter for a rider within the unavailability cooldown window. */
export async function recordRiderOfferTimeout(riderId: string): Promise<number> {
  const key = `${RIDER_MISSES_KEY_PREFIX}${riderId}`;
  const pipeline = redis.pipeline();
  pipeline.incr(key);
  pipeline.pexpire(key, env.DISPATCH_UNAVAILABLE_COOLDOWN_MS);
  const results = await pipeline.exec();
  const count = Number(results?.[0]?.[1] ?? 1);
  return Number.isFinite(count) ? count : 1;
}

/** Clear temporary dispatch cooldown/miss penalty when a rider actively pings or accepts an offer. */
export async function clearRiderDispatchCooldown(riderId: string): Promise<void> {
  await redis.del(`${RIDER_MISSES_KEY_PREFIX}${riderId}`).catch(() => undefined);
}

/** Fetch recent unanswered timeout counts for a batch of candidate rider IDs from Redis. */
export async function getRiderRecentMissCounts(
  riderIds: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (riderIds.length === 0) {
    return counts;
  }

  const pipeline = redis.pipeline();
  for (const id of riderIds) {
    pipeline.get(`${RIDER_MISSES_KEY_PREFIX}${id}`);
  }
  const results = (await pipeline.exec()) ?? [];
  for (let i = 0; i < riderIds.length; i += 1) {
    const [err, val] = results[i] ?? [];
    if (!err && val !== null && val !== undefined) {
      const parsed = Number(val);
      if (Number.isFinite(parsed) && parsed > 0) {
        counts.set(riderIds[i], parsed);
      }
    }
  }
  return counts;
}

/** Check if a rider's Redis heartbeat timestamp is within the 60-second freshness window. */
export async function isRiderHeartbeatFresh(
  riderId: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const scoreStr = await redis.zscore(RIDERS_HEARTBEAT_KEY, riderId);
  if (scoreStr === null) {
    return false;
  }
  const lastPingMs = Number(scoreStr);
  return Number.isFinite(lastPingMs) && lastPingMs > nowMs - RIDER_OFFLINE_THRESHOLD_MS;
}

/**
 * Ingest a rider's GPS ping into Redis GEO (`riders:geo`, lng then lat) and
 * heartbeat sorted set (`riders:last_seen`), updating PostgreSQL only on offline->online transition.
 */
export async function updateRiderLocation(
  riderId: string,
  user: AuthenticatedUser,
  input: UpdateRiderLocationInput,
  nowMs = Date.now(),
): Promise<LocationUpdateResult> {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: {
      id: true,
      userId: true,
      isOnline: true,
      activeOrders: true,
      capacity: true,
    },
  });

  if (!rider) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
  }

  assertOwnership(rider.userId, user, {
    allowAdmin: false,
    message: 'You can only update your own location',
  });

  const pipeline = redis.pipeline();
  // Redis GEOADD requires longitude first, latitude second
  pipeline.geoadd(RIDERS_GEO_KEY, input.lng, input.lat, rider.id);
  pipeline.zadd(RIDERS_HEARTBEAT_KEY, nowMs, rider.id);
  const pipelineResults = await pipeline.exec();
  if (!pipelineResults) {
    throw new AppError(503, 'REDIS_UNAVAILABLE', 'Location store is unavailable');
  }
  for (const [err] of pipelineResults) {
    if (err) {
      throw err;
    }
  }

  if (!rider.isOnline) {
    await prisma.rider.update({
      where: { id: rider.id },
      data: {
        isOnline: true,
        lastSeen: new Date(nowMs),
      },
    });
  }

  await clearRiderDispatchCooldown(rider.id);

  if (env.NODE_ENV !== 'test' && rider.activeOrders < getEffectiveBatchCapacity(rider.capacity)) {
    try {
      const waitingReadyOrders = await prisma.order.findMany({
        where: {
          status: OrderStatus.READY,
          riderId: null,
          dispatchOffers: {
            none: {
              OR: [
                { status: OfferStatus.PENDING },
                { riderId: rider.id, status: OfferStatus.REJECTED },
              ],
            },
          },
        },
        orderBy: { updatedAt: 'asc' },
        take: 5,
        select: { id: true },
      });

      if (waitingReadyOrders.length > 0) {
        await Promise.all(
          waitingReadyOrders.map((o) => scheduleOrderDispatchRetry(o.id, 0).catch(() => undefined)),
        );
      }
    } catch (error) {
      console.error(
        'Failed to trigger pending READY order dispatch for online rider:',
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  }

  try {
    const activeOrders = await prisma.order.findMany({
      where: {
        riderId: rider.id,
        status: {
          in: ACTIVE_ASSIGNED_ORDER_STATUSES,
        },
      },
      select: {
        id: true,
        status: true,
        deliveryLatitude: true,
        deliveryLongitude: true,
        restaurant: {
          select: {
            id: true,
            latitude: true,
            longitude: true,
          },
        },
      },
    });

    if (activeOrders.length > 0) {
      const riderPoint: Coordinates = { lat: input.lat, lng: input.lng };
      const etaPlan = computeBatchOrderEtas(riderPoint, activeOrders);

      await Promise.all(
        activeOrders.map(async (order) => {
          const etaMinutes =
            etaPlan?.etasByOrderId.get(order.id)?.etaMinutes ??
            calculateEtaMinutes(riderPoint, {
              lat: order.restaurant.latitude,
              lng: order.restaurant.longitude,
            });

          await prisma.order.updateMany({
            where: {
              id: order.id,
              riderId: rider.id,
              status: { in: ACTIVE_ASSIGNED_ORDER_STATUSES },
            },
            data: { estimatedEtaMinutes: etaMinutes },
          });

          await publishOrderLocationEvent(order.id, {
            lat: input.lat,
            lng: input.lng,
            eta_minutes: etaMinutes,
          });
        }),
      );
    }
  } catch (error) {
    console.error(
      'Failed to publish rider location tracking event:',
      error instanceof Error ? error.message : 'Unknown error',
    );
  }

  return {
    riderId: rider.id,
    lat: input.lat,
    lng: input.lng,
    isOnline: true,
    lastSeen: new Date(nowMs).toISOString(),
  };
}

export interface RiderProfileSummary {
  id: string;
  isOnline: boolean;
  activeOrders: number;
  capacity: number;
  lastSeen: Date | null;
  location: Coordinates | null;
}

/** Fetch the authenticated rider's profile along with their latest Redis GEO coordinates. */
export async function getRiderProfileByUserId(userId: string): Promise<RiderProfileSummary> {
  const rider = await prisma.rider.findUnique({
    where: { userId },
    select: {
      id: true,
      isOnline: true,
      activeOrders: true,
      capacity: true,
      lastSeen: true,
    },
  });

  if (!rider) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider profile not found');
  }

  const location = await getRiderCoordinatesFromRedis(rider.id);
  return {
    id: rider.id,
    isOnline: rider.isOnline,
    activeOrders: rider.activeOrders,
    capacity: rider.capacity,
    lastSeen: rider.lastSeen,
    location,
  };
}

export interface AdminRiderSummary {
  id: string;
  name: string;
  email: string;
  isOnline: boolean;
  activeOrders: number;
  capacity: number;
  lastSeen: Date | null;
}

export interface AdminDispatchOfferSummary {
  id: string;
  orderId: string;
  restaurantName: string;
  riderId: string;
  riderName: string;
  status: OfferStatus;
  expiresAt: Date;
  createdAt: Date;
}

/** List all registered riders and their live status for ADMIN monitoring. */
export async function listAllRidersForAdmin(): Promise<AdminRiderSummary[]> {
  const riders = await prisma.rider.findMany({
    orderBy: [{ isOnline: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      isOnline: true,
      activeOrders: true,
      capacity: true,
      lastSeen: true,
      user: {
        select: {
          name: true,
          email: true,
        },
      },
    },
  });

  return riders.map((r) => ({
    id: r.id,
    name: r.user.name,
    email: r.user.email,
    isOnline: r.isOnline,
    activeOrders: r.activeOrders,
    capacity: r.capacity,
    lastSeen: r.lastSeen,
  }));
}

/** List recent dispatch offers across the platform for ADMIN monitoring. */
export async function listRecentDispatchOffersForAdmin(): Promise<AdminDispatchOfferSummary[]> {
  const offers = await prisma.dispatchOffer.findMany({
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true,
      orderId: true,
      riderId: true,
      status: true,
      expiresAt: true,
      createdAt: true,
      order: {
        select: {
          restaurant: { select: { name: true } },
        },
      },
      rider: {
        select: {
          user: { select: { name: true } },
        },
      },
    },
  });

  return offers.map((o) => ({
    id: o.id,
    orderId: o.orderId,
    restaurantName: o.order.restaurant.name,
    riderId: o.riderId,
    riderName: o.rider.user.name,
    status: o.status,
    expiresAt: o.expiresAt,
    createdAt: o.createdAt,
  }));
}

/** Return active non-expired PENDING offers for the authenticated rider. */
export async function getPendingOffersForRider(
  riderId: string,
  user: AuthenticatedUser,
): Promise<RiderOfferSummary[]> {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: { id: true, userId: true },
  });

  if (!rider) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
  }

  assertOwnership(rider.userId, user, {
    allowAdmin: false,
    message: 'You can only view your own dispatch offers',
  });

  const now = new Date();
  const offers = await prisma.dispatchOffer.findMany({
    where: {
      riderId: rider.id,
      status: OfferStatus.PENDING,
      expiresAt: { gt: now },
      order: {
        status: OrderStatus.READY,
        riderId: null,
      },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      orderId: true,
    },
  });

  return offers.map((offer) => ({
    offer_id: offer.id,
    order_id: offer.orderId,
  }));
}

export async function getRiderCoordinatesFromRedis(riderId: string): Promise<Coordinates | null> {
  const geoPos = await redis.geopos(RIDERS_GEO_KEY, riderId);
  const coords = geoPos[0];
  if (!coords || coords[0] === undefined || coords[1] === undefined) {
    return null;
  }
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  return { lat, lng };
}

/**
 * Atomically accept a dispatch offer using consistent PostgreSQL row-level locks:
 * Order (`FOR UPDATE`) -> Rider (`FOR UPDATE`) -> DispatchOffer (`FOR UPDATE`).
 */
export async function acceptRiderOffer(
  riderId: string,
  offerId: string,
  user: AuthenticatedUser,
): Promise<AcceptOfferResult> {
  const riderLookup = await prisma.rider.findUnique({
    where: { id: riderId },
    select: { id: true, userId: true },
  });

  if (!riderLookup) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
  }

  assertOwnership(riderLookup.userId, user, {
    allowAdmin: false,
    message: 'You can only accept offers for your own rider profile',
  });

  const offerLookup = await prisma.dispatchOffer.findUnique({
    where: { id: offerId },
    select: { id: true, orderId: true, riderId: true },
  });

  if (!offerLookup) {
    throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found');
  }

  if (offerLookup.riderId !== riderId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to accept this offer');
  }

  const riderCoords = await getRiderCoordinatesFromRedis(riderId);

  const assignment = await prisma.$transaction(async (tx) => {
    // 1. Lock Order row
    const lockedOrder = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Order" WHERE id = ${offerLookup.orderId}::uuid FOR UPDATE
    `;
    if (lockedOrder.length === 0) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    // 2. Lock Rider row
    const lockedRider = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Rider" WHERE id = ${riderId}::uuid FOR UPDATE
    `;
    if (lockedRider.length === 0) {
      throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
    }

    // 3. Lock DispatchOffer row
    const lockedOffer = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "DispatchOffer" WHERE id = ${offerId}::uuid FOR UPDATE
    `;
    if (lockedOffer.length === 0) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found');
    }

    // 4. Re-read fresh state and recheck all preconditions under locks
    const [order, rider, offer, existingActiveOrders] = await Promise.all([
      tx.order.findUniqueOrThrow({
        where: { id: offerLookup.orderId },
        select: {
          id: true,
          status: true,
          riderId: true,
          deliveryLatitude: true,
          deliveryLongitude: true,
          restaurant: {
            select: {
              id: true,
              latitude: true,
              longitude: true,
            },
          },
        },
      }),
      tx.rider.findUniqueOrThrow({
        where: { id: riderId },
        select: { id: true, userId: true, isOnline: true, activeOrders: true, capacity: true },
      }),
      tx.dispatchOffer.findUniqueOrThrow({
        where: { id: offerId },
        select: { id: true, orderId: true, riderId: true, status: true, expiresAt: true },
      }),
      tx.order.findMany({
        where: {
          riderId,
          id: { not: offerLookup.orderId },
          status: { in: ACTIVE_ASSIGNED_ORDER_STATUSES },
        },
        select: {
          id: true,
          status: true,
          deliveryLatitude: true,
          deliveryLongitude: true,
          restaurant: {
            select: {
              id: true,
              latitude: true,
              longitude: true,
            },
          },
        },
      }),
    ]);

    assertOwnership(rider.userId, user, {
      allowAdmin: false,
      message: 'You can only accept offers for your own rider profile',
    });

    if (offer.riderId !== rider.id) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to accept this offer');
    }

    if (offer.status === OfferStatus.EXPIRED) {
      throw new AppError(409, 'OFFER_EXPIRED', 'Dispatch offer has expired');
    }

    if (offer.status !== OfferStatus.PENDING) {
      throw new AppError(409, 'OFFER_NOT_PENDING', 'Dispatch offer is no longer pending');
    }

    const now = new Date();
    if (now.getTime() >= offer.expiresAt.getTime()) {
      throw new AppError(409, 'OFFER_EXPIRED', 'Dispatch offer has expired');
    }

    if (order.status !== OrderStatus.READY) {
      throw new AppError(409, 'ORDER_NOT_READY', 'Order is no longer ready for dispatch');
    }

    if (order.riderId !== null) {
      throw new AppError(409, 'ORDER_ALREADY_ASSIGNED', 'Order has already been assigned');
    }

    if (!rider.isOnline || !(await isRiderHeartbeatFresh(rider.id, now.getTime()))) {
      throw new AppError(409, 'RIDER_OFFLINE', 'Rider must be online with an active heartbeat');
    }

    const effectiveCapacity = getEffectiveBatchCapacity(rider.capacity);
    if (rider.activeOrders >= effectiveCapacity || existingActiveOrders.length >= effectiveCapacity) {
      throw new AppError(409, 'RIDER_AT_CAPACITY', 'Rider has reached maximum active order capacity');
    }

    const candidateNode: BatchableOrderNode = {
      id: order.id,
      status: order.status,
      restaurant: order.restaurant,
      deliveryLatitude: order.deliveryLatitude,
      deliveryLongitude: order.deliveryLongitude,
    };

    if (existingActiveOrders.length > 0) {
      const compatibility = evaluateBatchCompatibility(riderCoords, existingActiveOrders, candidateNode);
      if (!compatibility.compatible) {
        throw new AppError(
          409,
          'BATCH_ROUTE_INCOMPATIBLE',
          `Order cannot be batched onto rider's active route (${compatibility.reason ?? 'INCOMPATIBLE'})`,
        );
      }
    }

    const batchedOrders = [...existingActiveOrders, candidateNode];
    const etaPlan = computeBatchOrderEtas(riderCoords, batchedOrders);
    const newOrderEta = etaPlan?.etasByOrderId.get(order.id)?.etaMinutes ?? null;

    // 5. Assign rider to order and record initial/batched ETA
    const updatedOrder = await tx.order.update({
      where: { id: order.id },
      data: {
        riderId: rider.id,
        estimatedEtaMinutes: newOrderEta,
      },
      select: { id: true, status: true, total: true, riderId: true },
    });

    // 6. Change offer status to ACCEPTED
    const updatedOffer = await tx.dispatchOffer.update({
      where: { id: offer.id },
      data: { status: OfferStatus.ACCEPTED },
      select: { id: true, orderId: true, riderId: true, status: true },
    });

    // 7. Increment activeOrders atomically inside the transaction
    await tx.rider.update({
      where: { id: rider.id },
      data: { activeOrders: { increment: 1 } },
    });

    const coOrderEtas = existingActiveOrders.map((coOrder) => ({
      orderId: coOrder.id,
      etaMinutes: etaPlan?.etasByOrderId.get(coOrder.id)?.etaMinutes ?? null,
    }));

    return {
      offer: updatedOffer,
      order: {
        id: updatedOrder.id,
        status: updatedOrder.status,
        total: updatedOrder.total.toFixed(2),
        riderId: updatedOrder.riderId!,
      },
      allOrderEtas: [
        { orderId: updatedOrder.id, etaMinutes: newOrderEta },
        ...coOrderEtas,
      ],
      coOrderEtas,
    };
  });

  try {
    // Update ETA on co-assigned order outside the Order->Rider lock graph to avoid deadlocks
    await Promise.all(
      assignment.coOrderEtas.map((entry) =>
        prisma.order.updateMany({
          where: {
            id: entry.orderId,
            riderId,
            status: { in: ACTIVE_ASSIGNED_ORDER_STATUSES },
          },
          data: { estimatedEtaMinutes: entry.etaMinutes },
        }),
      ),
    );

    await clearRiderDispatchCooldown(riderId);
    await publishLiveOrderSyncByOrderId(assignment.order.id, 'order:offer', {
      targetRiderId: riderId,
    });

    if (riderCoords) {
      await Promise.all(
        assignment.allOrderEtas.map((entry) =>
          publishOrderLocationEvent(entry.orderId, {
            lat: riderCoords.lat,
            lng: riderCoords.lng,
            eta_minutes: entry.etaMinutes,
          }),
        ),
      );
    }
  } catch (error) {
    console.error(
      'Failed to propagate post-assignment batch ETA/location event:',
      error instanceof Error ? error.message : 'Unknown error',
    );
  }

  return {
    offer: assignment.offer,
    order: assignment.order,
  };
}

/**
 * Atomically reject a PENDING dispatch offer for the authenticated rider (`Order -> Rider -> DispatchOffer`)
 * and immediately schedule re-dispatch so the order can be offered to another eligible rider.
 */
export async function rejectRiderOffer(
  riderId: string,
  offerId: string,
  user: AuthenticatedUser,
  options: { scheduleReoffer?: boolean } = {},
): Promise<RejectOfferResult> {
  const { scheduleReoffer = true } = options;

  const riderLookup = await prisma.rider.findUnique({
    where: { id: riderId },
    select: { id: true, userId: true },
  });

  if (!riderLookup) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
  }

  assertOwnership(riderLookup.userId, user, {
    allowAdmin: false,
    message: 'You can only reject offers for your own rider profile',
  });

  const offerLookup = await prisma.dispatchOffer.findUnique({
    where: { id: offerId },
    select: { id: true, orderId: true, riderId: true },
  });

  if (!offerLookup) {
    throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found');
  }

  if (offerLookup.riderId !== riderId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to reject this offer');
  }

  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "Order" WHERE id = ${offerLookup.orderId}::uuid FOR UPDATE
    `;
    await tx.$queryRaw`
      SELECT id FROM "Rider" WHERE id = ${riderId}::uuid FOR UPDATE
    `;
    await tx.$queryRaw`
      SELECT id FROM "DispatchOffer" WHERE id = ${offerId}::uuid FOR UPDATE
    `;

    const [order, rider, offer] = await Promise.all([
      tx.order.findUniqueOrThrow({
        where: { id: offerLookup.orderId },
        select: { id: true, status: true, riderId: true },
      }),
      tx.rider.findUniqueOrThrow({
        where: { id: riderId },
        select: { id: true, userId: true },
      }),
      tx.dispatchOffer.findUniqueOrThrow({
        where: { id: offerId },
        select: { id: true, orderId: true, riderId: true, status: true, expiresAt: true },
      }),
    ]);

    assertOwnership(rider.userId, user, {
      allowAdmin: false,
      message: 'You can only reject offers for your own rider profile',
    });

    if (offer.riderId !== rider.id) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to reject this offer');
    }

    if (offer.status === OfferStatus.EXPIRED || Date.now() >= offer.expiresAt.getTime()) {
      throw new AppError(409, 'OFFER_EXPIRED', 'Dispatch offer has expired');
    }

    if (offer.status !== OfferStatus.PENDING) {
      throw new AppError(409, 'OFFER_NOT_PENDING', 'Dispatch offer is no longer pending');
    }

    const updatedOffer = await tx.dispatchOffer.update({
      where: { id: offer.id },
      data: { status: OfferStatus.REJECTED },
      select: { id: true, orderId: true, riderId: true, status: true },
    });

    return {
      offer: updatedOffer,
      shouldReoffer: order.status === OrderStatus.READY && order.riderId === null,
    };
  });

  let reofferScheduled = false;
  if (outcome.shouldReoffer && scheduleReoffer) {
    try {
      await scheduleOrderDispatchRetry(outcome.offer.orderId, 0);
      reofferScheduled = true;
    } catch (error) {
      console.error(
        `Failed to schedule immediate re-dispatch after offer rejection for order ${outcome.offer.orderId}:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  }

  return {
    offer: outcome.offer,
    reofferScheduled,
  };
}

/**
 * Mark an authenticated rider offline, remove them from Redis GEO/heartbeat pools,
 * expire any active PENDING offers they hold, and immediately re-dispatch affected READY orders.
 */
export async function markRiderOffline(
  riderId: string,
  user: AuthenticatedUser,
  options: { scheduleReoffer?: boolean } = {},
): Promise<RiderOfflineResult> {
  const { scheduleReoffer = true } = options;

  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: { id: true, userId: true },
  });

  if (!rider) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider not found');
  }

  assertOwnership(rider.userId, user, {
    allowAdmin: false,
    message: 'You can only update your own availability',
  });

  await redis.pipeline()
    .zrem(RIDERS_GEO_KEY, rider.id)
    .zrem(RIDERS_HEARTBEAT_KEY, rider.id)
    .exec();

  const expiredOrders = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "Rider" WHERE id = ${rider.id}::uuid FOR UPDATE
    `;

    await tx.rider.update({
      where: { id: rider.id },
      data: { isOnline: false },
    });

    const pendingOffers = await tx.dispatchOffer.findMany({
      where: {
        riderId: rider.id,
        status: OfferStatus.PENDING,
      },
      select: {
        id: true,
        orderId: true,
        order: {
          select: {
            status: true,
            riderId: true,
          },
        },
      },
    });

    if (pendingOffers.length === 0) {
      return [];
    }

    await tx.dispatchOffer.updateMany({
      where: {
        id: { in: pendingOffers.map((o) => o.id) },
        status: OfferStatus.PENDING,
      },
      data: { status: OfferStatus.EXPIRED },
    });

    return pendingOffers
      .filter((o) => o.order.status === OrderStatus.READY && o.order.riderId === null)
      .map((o) => o.orderId);
  });

  if (scheduleReoffer && expiredOrders.length > 0) {
    await Promise.all(
      Array.from(new Set(expiredOrders)).map((orderId) =>
        scheduleOrderDispatchRetry(orderId, 0).catch(() => undefined),
      ),
    );
  }

  return {
    riderId: rider.id,
    isOnline: false,
    expiredOffersCount: expiredOrders.length,
  };
}

/**
 * Find nearby eligible riders sorted by distance using Redis GEOSEARCH,
 * filtering by live heartbeat freshness (< 60s), online status, and available capacity.
 */
export async function findNearbyAvailableRiders(params: {
  lat: number;
  lng: number;
  radiusKm?: number;
  limit?: number;
  nowMs?: number;
}): Promise<NearbyRider[]> {
  const { lat, lng, radiusKm = 5, limit = 20, nowMs = Date.now() } = params;
  const minFreshTimestamp = nowMs - RIDER_OFFLINE_THRESHOLD_MS;

  const rawResults = (await redis.geosearch(
    RIDERS_GEO_KEY,
    'FROMLONLAT',
    lng,
    lat,
    'BYRADIUS',
    radiusKm,
    'km',
    'ASC',
    'WITHDIST',
    'WITHCOORD',
    'COUNT',
    limit,
  )) as Array<[string, string, [string, string]]>;

  if (rawResults.length === 0) {
    return [];
  }

  const candidateIds = rawResults.map(([id]) => id);
  const scorePipeline = redis.pipeline();
  for (const id of candidateIds) {
    scorePipeline.zscore(RIDERS_HEARTBEAT_KEY, id);
  }
  const scoreResults = (await scorePipeline.exec()) ?? [];

  const freshGeo = new Map<
    string,
    { distanceKm: number; lat: number | null; lng: number | null; lastActiveMs: number }
  >();
  for (let i = 0; i < rawResults.length; i += 1) {
    const [riderId, distStr, coordPair] = rawResults[i];
    const [err, scoreValue] = scoreResults[i] ?? [];
    if (err || scoreValue === null || scoreValue === undefined) {
      continue;
    }
    const lastPingMs = Number(scoreValue);
    if (!Number.isFinite(lastPingMs) || lastPingMs <= minFreshTimestamp) {
      continue;
    }
    const parsedLng = coordPair?.[0] !== undefined ? Number(coordPair[0]) : NaN;
    const parsedLat = coordPair?.[1] !== undefined ? Number(coordPair[1]) : NaN;
    freshGeo.set(riderId, {
      distanceKm: Number(distStr),
      lat: Number.isFinite(parsedLat) ? parsedLat : null,
      lng: Number.isFinite(parsedLng) ? parsedLng : null,
      lastActiveMs: lastPingMs,
    });
  }

  const freshIds = Array.from(freshGeo.keys());
  if (freshIds.length === 0) {
    return [];
  }

  const riders = await prisma.rider.findMany({
    where: {
      id: { in: freshIds },
      isOnline: true,
    },
    select: {
      id: true,
      userId: true,
      activeOrders: true,
      capacity: true,
    },
  });

  const eligibleMap = new Map(
    riders
      .filter((rider) => rider.activeOrders < getEffectiveBatchCapacity(rider.capacity))
      .map((rider) => [rider.id, rider]),
  );

  const ordered: NearbyRider[] = [];
  for (const riderId of freshIds) {
    const rider = eligibleMap.get(riderId);
    if (!rider) {
      continue;
    }
    const geo = freshGeo.get(riderId)!;
    ordered.push({
      riderId: rider.id,
      userId: rider.userId,
      distanceKm: geo.distanceKm,
      lat: geo.lat,
      lng: geo.lng,
      activeOrders: rider.activeOrders,
      capacity: rider.capacity,
      lastActiveMs: geo.lastActiveMs,
    });
  }

  return ordered;
}

/**
 * Check whether a specific rider is currently eligible for dispatch
 * (online, fresh heartbeat within 60s, and activeOrders < effective batch capacity).
 */
export async function isRiderEligibleForDispatch(
  riderId: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const [rider, fresh] = await Promise.all([
    prisma.rider.findUnique({
      where: { id: riderId },
      select: { isOnline: true, activeOrders: true, capacity: true },
    }),
    isRiderHeartbeatFresh(riderId, nowMs),
  ]);

  if (!rider || !rider.isOnline || rider.activeOrders >= getEffectiveBatchCapacity(rider.capacity)) {
    return false;
  }

  return fresh;
}

/**
 * Evict riders without a heartbeat in the last 60 seconds from Redis GEO and heartbeat sets,
 * and mark them offline in PostgreSQL.
 */
export async function cleanupStaleRiders(nowMs = Date.now()): Promise<string[]> {
  const cutoffMs = nowMs - RIDER_OFFLINE_THRESHOLD_MS;
  const evictedAll: string[] = [];

  while (true) {
    const batch = (await redis.eval(
      CLEANUP_STALE_RIDERS_LUA,
      2,
      RIDERS_GEO_KEY,
      RIDERS_HEARTBEAT_KEY,
      cutoffMs,
      CLEANUP_BATCH_LIMIT,
    )) as string[];

    if (!Array.isArray(batch) || batch.length === 0) {
      break;
    }

    evictedAll.push(...batch);
    if (batch.length < CLEANUP_BATCH_LIMIT) {
      break;
    }
  }

  if (evictedAll.length > 0) {
    await prisma.rider.updateMany({
      where: {
        id: { in: evictedAll },
        isOnline: true,
      },
      data: {
        isOnline: false,
      },
    });

    const stalePendingOffers = await prisma.dispatchOffer.findMany({
      where: {
        riderId: { in: evictedAll },
        status: OfferStatus.PENDING,
      },
      select: {
        id: true,
        orderId: true,
        order: {
          select: {
            status: true,
            riderId: true,
          },
        },
      },
    });

    if (stalePendingOffers.length > 0) {
      await prisma.dispatchOffer.updateMany({
        where: {
          id: { in: stalePendingOffers.map((o) => o.id) },
          status: OfferStatus.PENDING,
        },
        data: { status: OfferStatus.EXPIRED },
      });

      const affectedOrders = Array.from(
        new Set(
          stalePendingOffers
            .filter((o) => o.order.status === OrderStatus.READY && o.order.riderId === null)
            .map((o) => o.orderId),
        ),
      );

      await Promise.all(
        affectedOrders.map((orderId) =>
          scheduleOrderDispatchRetry(orderId, 0).catch(() => undefined),
        ),
      );
    }
  }

  return evictedAll;
}

let cleanupTimer: NodeJS.Timeout | undefined;
let cleanupInProgress = false;

/** Start the background interval that marks stale riders offline. */
export function startRiderCleanupJob(intervalMs = 15_000): void {
  if (cleanupTimer) {
    return;
  }

  cleanupTimer = setInterval(() => {
    if (cleanupInProgress) {
      return;
    }
    cleanupInProgress = true;
    void cleanupStaleRiders()
      .catch((error) => {
        console.error(
          'Rider cleanup job error:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      })
      .finally(() => {
        cleanupInProgress = false;
      });
  }, intervalMs);

  cleanupTimer.unref();
}

/** Stop the background rider cleanup interval cleanly. */
export function stopRiderCleanupJob(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = undefined;
  }
}
