import { OfferStatus, OrderStatus, Prisma } from '@prisma/client';
import { Worker, type Job } from 'bullmq';
import { connectDatabase, disconnectDatabase, prisma } from '../config/db';
import { env } from '../config/env';
import { connectRedis, disconnectRedis } from '../config/redis';
import {
  ACTIVE_ASSIGNED_ORDER_STATUSES,
  evaluateBatchCompatibility,
  getEffectiveBatchCapacity,
  type BatchableOrderNode,
} from '../modules/dispatch/batching';
import {
  CONSECUTIVE_MISSES_COOLDOWN_THRESHOLD,
  scoreDispatchCandidate,
} from '../modules/dispatch/ranking';
import { evaluateAreaSurge } from '../modules/dispatch/surge';
import { publishLiveOrderSyncByOrderId } from '../modules/orders/live-sync.service';
import {
  cleanupStaleRiders,
  findNearbyAvailableRiders,
  getRiderRecentMissCounts,
  recordRiderOfferTimeout,
  RIDER_OFFLINE_THRESHOLD_MS,
  type NearbyRider,
} from '../modules/riders/riders.service';
import {
  closeDispatchQueue,
  createBullMqConnection,
  DISPATCH_QUEUE_NAME,
  scheduleOfferTimeout,
  scheduleOrderDispatchRetry,
  startOutboxPublisherJob,
  stopOutboxPublisherJob,
  type DispatchQueueJobData,
  type OfferTimeoutJobData,
  type OrderDispatchJobData,
} from './dispatch.queue';

export type DispatchJobResult =
  | {
      status: 'offer_prepared';
      orderId: string;
      offerId: string;
      riderId: string;
      distanceKm: number;
      candidateCount: number;
    }
  | {
      status: 'no_candidates';
      orderId: string;
      candidateCount: 0;
    }
  | {
      status: 'ignored';
      orderId: string;
      reason:
        | 'order_not_found'
        | 'order_not_ready'
        | 'already_assigned'
        | 'pending_offer_exists';
    };

export type OfferTimeoutJobResult =
  | {
      status: 'expired_and_reoffered';
      orderId: string;
      expiredOfferId: string;
      nextOfferId: string;
      nextRiderId: string;
      distanceKm: number;
    }
  | {
      status: 'expired_retry_scheduled';
      orderId: string;
      expiredOfferId: string;
    }
  | {
      status: 'ignored';
      orderId: string;
      offerId: string;
      reason: 'offer_not_found' | 'offer_not_pending' | 'order_not_dispatchable';
      offerStatus?: OfferStatus;
    };

interface SelectedDispatchCandidate {
  riderId: string;
  distanceKm: number;
  score: number;
}

async function getExcludedRiderIdsForOrder(
  tx: Prisma.TransactionClient,
  orderId: string,
  cooldownMs: number,
  nowMs: number,
): Promise<Set<string>> {
  const priorOffers = await tx.dispatchOffer.findMany({
    where: {
      orderId,
      status: { in: [OfferStatus.REJECTED, OfferStatus.EXPIRED] },
    },
    select: {
      riderId: true,
      status: true,
      updatedAt: true,
    },
  });

  const excluded = new Set<string>();
  const expiryCutoff = nowMs - cooldownMs;
  for (const prior of priorOffers) {
    if (prior.status === OfferStatus.REJECTED) {
      excluded.add(prior.riderId);
    } else if (prior.updatedAt.getTime() >= expiryCutoff) {
      excluded.add(prior.riderId);
    }
  }
  return excluded;
}

async function selectBestDispatchCandidate(
  tx: Prisma.TransactionClient,
  candidates: NearbyRider[],
  orderNode: BatchableOrderNode,
  excludedRiderIds: Set<string>,
  missCounts: Map<string, number>,
  searchRadiusKm: number,
  nowMs: number,
  surgeMultiplier = 1,
): Promise<SelectedDispatchCandidate | null> {
  const now = new Date(nowMs);
  const eligibleCandidates = candidates.filter((candidate) => {
    if (excludedRiderIds.has(candidate.riderId)) {
      return false;
    }
    const recentMisses = missCounts.get(candidate.riderId) ?? 0;
    return recentMisses < CONSECUTIVE_MISSES_COOLDOWN_THRESHOLD;
  });

  if (eligibleCandidates.length === 0) {
    return null;
  }

  const candidateIds = eligibleCandidates.map((c) => c.riderId);

  const [freshRiders, pendingOfferGroups] = await Promise.all([
    tx.rider.findMany({
      where: { id: { in: candidateIds } },
      select: { id: true, isOnline: true, activeOrders: true, capacity: true },
    }),
    tx.dispatchOffer.groupBy({
      by: ['riderId'],
      where: {
        riderId: { in: candidateIds },
        status: OfferStatus.PENDING,
        expiresAt: { gt: now },
      },
      _count: { id: true },
    }),
  ]);

  const riderMap = new Map(freshRiders.map((r) => [r.id, r]));
  const pendingCountMap = new Map(pendingOfferGroups.map((g) => [g.riderId, g._count.id]));

  const ridersNeedingBatchCheck = freshRiders
    .filter((r) => {
      const effectiveCap = getEffectiveBatchCapacity(r.capacity);
      const pendingCount = pendingCountMap.get(r.id) ?? 0;
      return r.isOnline && r.activeOrders > 0 && r.activeOrders + pendingCount < effectiveCap;
    })
    .map((r) => r.id);

  const activeOrdersByRider = new Map<string, BatchableOrderNode[]>();
  if (ridersNeedingBatchCheck.length > 0) {
    const activeOrders = await tx.order.findMany({
      where: {
        riderId: { in: ridersNeedingBatchCheck },
        id: { not: orderNode.id },
        status: { in: ACTIVE_ASSIGNED_ORDER_STATUSES },
      },
      select: {
        id: true,
        riderId: true,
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

    for (const active of activeOrders) {
      if (!active.riderId) {
        continue;
      }
      const list = activeOrdersByRider.get(active.riderId) ?? [];
      list.push({
        id: active.id,
        status: active.status,
        deliveryLatitude: active.deliveryLatitude,
        deliveryLongitude: active.deliveryLongitude,
        restaurant: active.restaurant,
      });
      activeOrdersByRider.set(active.riderId, list);
    }
  }

  let best: SelectedDispatchCandidate | null = null;

  for (const candidate of eligibleCandidates) {
    const freshRider = riderMap.get(candidate.riderId);
    const pendingOfferCount = pendingCountMap.get(candidate.riderId) ?? 0;
    const effectiveCapacity = freshRider ? getEffectiveBatchCapacity(freshRider.capacity) : 0;

    if (
      !freshRider ||
      !freshRider.isOnline ||
      freshRider.activeOrders + pendingOfferCount >= effectiveCapacity
    ) {
      continue;
    }

    let detourKm = 0;

    if (freshRider.activeOrders > 0) {
      const activeOrders = activeOrdersByRider.get(freshRider.id) ?? [];

      if (activeOrders.length + pendingOfferCount >= effectiveCapacity) {
        continue;
      }

      if (activeOrders.length > 0) {
        const riderCoords =
          candidate.lat !== null && candidate.lng !== null
            ? { lat: candidate.lat, lng: candidate.lng }
            : null;
        const compatibility = evaluateBatchCompatibility(riderCoords, activeOrders, orderNode);
        if (!compatibility.compatible) {
          continue;
        }
        detourKm = compatibility.detourKm;
      }
    }

    const recentMisses = missCounts.get(candidate.riderId) ?? 0;
    const ranking = scoreDispatchCandidate({
      distanceKm: candidate.distanceKm,
      radiusKm: searchRadiusKm,
      activeOrders: freshRider.activeOrders,
      pendingOffers: pendingOfferCount,
      capacity: freshRider.capacity,
      detourKm,
      lastActiveMs: candidate.lastActiveMs,
      nowMs,
      heartbeatThresholdMs: RIDER_OFFLINE_THRESHOLD_MS,
      recentMisses,
      surgeMultiplier,
    });

    if (!best || ranking.totalScore > best.score) {
      best = {
        riderId: freshRider.id,
        distanceKm: candidate.distanceKm,
        score: ranking.totalScore,
      };
    }
  }

  return best;
}

/**
 * Process an asynchronous dispatch job for a READY order:
 * validates order state & unassigned rider, finds eligible nearby riders via Redis GEO
 * within configurable radius, excludes riders in cooldown or who already rejected/missed this order,
 * ranks candidates across proximity, route, availability/capacity, and heartbeat freshness,
 * locks Order -> Rider in PostgreSQL, creates a PENDING DispatchOffer, and schedules timeout.
 */
export async function processDispatchJob(
  data: OrderDispatchJobData,
  options: { scheduleTimeout?: boolean; radiusKm?: number } = {},
): Promise<DispatchJobResult> {
  const { orderId } = data;
  const { scheduleTimeout = true, radiusKm = env.DISPATCH_RADIUS_KM } = options;
  const offerTimeoutMs = env.DISPATCH_OFFER_TIMEOUT_MS;
  const nowMs = Date.now();

  const order = await prisma.order.findUnique({
    where: { id: orderId },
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
  });

  if (!order) {
    return { status: 'ignored', orderId, reason: 'order_not_found' };
  }

  if (order.status !== OrderStatus.READY) {
    return { status: 'ignored', orderId, reason: 'order_not_ready' };
  }

  if (order.riderId !== null) {
    return { status: 'ignored', orderId, reason: 'already_assigned' };
  }

  const existingPending = await prisma.dispatchOffer.findFirst({
    where: { orderId: order.id, status: OfferStatus.PENDING },
    select: { id: true },
  });

  if (existingPending) {
    return { status: 'ignored', orderId, reason: 'pending_offer_exists' };
  }

  await cleanupStaleRiders();

  let effectiveRadiusKm = radiusKm;
  let candidates = await findNearbyAvailableRiders({
    lat: order.restaurant.latitude,
    lng: order.restaurant.longitude,
    radiusKm: effectiveRadiusKm,
    limit: 20,
    nowMs,
  });

  const pendingReadyOrders = await prisma.order.count({
    where: { status: OrderStatus.READY, riderId: null },
  });
  const surge = evaluateAreaSurge({
    pendingReadyOrders,
    availableRiders: candidates.length,
    baseRadiusKm: radiusKm,
    baseOfferTimeoutMs: offerTimeoutMs,
  });

  if (
    surge.isSurgeActive &&
    options.radiusKm === undefined &&
    surge.effectiveRadiusKm > effectiveRadiusKm
  ) {
    effectiveRadiusKm = surge.effectiveRadiusKm;
    candidates = await findNearbyAvailableRiders({
      lat: order.restaurant.latitude,
      lng: order.restaurant.longitude,
      radiusKm: effectiveRadiusKm,
      limit: 20,
      nowMs,
    });
  }

  const effectiveOfferTimeoutMs = surge.effectiveOfferTimeoutMs;

  if (candidates.length === 0) {
    return { status: 'no_candidates', orderId, candidateCount: 0 };
  }

  const missCounts = await getRiderRecentMissCounts(candidates.map((c) => c.riderId));
  let createdOffer: { id: string; riderId: string; distanceKm: number } | null = null;

  try {
    createdOffer = await prisma.$transaction(async (tx) => {
      const lockedOrder = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Order" WHERE id = ${order.id}::uuid FOR UPDATE
      `;
      if (lockedOrder.length === 0) {
        return null;
      }

      const freshOrder = await tx.order.findUnique({
        where: { id: order.id },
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
      });

      if (!freshOrder || freshOrder.status !== OrderStatus.READY || freshOrder.riderId !== null) {
        return null;
      }

      const pendingCheck = await tx.dispatchOffer.findFirst({
        where: { orderId: order.id, status: OfferStatus.PENDING },
        select: { id: true },
      });
      if (pendingCheck) {
        throw new Error('PENDING_OFFER_EXISTS');
      }

      const excludedRiderIds = await getExcludedRiderIdsForOrder(
        tx,
        order.id,
        env.DISPATCH_UNAVAILABLE_COOLDOWN_MS,
        nowMs,
      );

      const chosen = await selectBestDispatchCandidate(
        tx,
        candidates,
        {
          id: freshOrder.id,
          status: freshOrder.status,
          deliveryLatitude: freshOrder.deliveryLatitude,
          deliveryLongitude: freshOrder.deliveryLongitude,
          restaurant: freshOrder.restaurant,
        },
        excludedRiderIds,
        missCounts,
        effectiveRadiusKm,
        nowMs,
        surge.surgeMultiplier,
      );

      if (!chosen) {
        return null;
      }

      const offer = await tx.dispatchOffer.create({
        data: {
          orderId: order.id,
          riderId: chosen.riderId,
          status: OfferStatus.PENDING,
          expiresAt: new Date(Date.now() + effectiveOfferTimeoutMs),
        },
        select: { id: true, riderId: true },
      });

      return {
        id: offer.id,
        riderId: offer.riderId,
        distanceKm: chosen.distanceKm,
      };
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'PENDING_OFFER_EXISTS') {
      return { status: 'ignored', orderId, reason: 'pending_offer_exists' };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { status: 'ignored', orderId, reason: 'pending_offer_exists' };
    }
    throw error;
  }

  if (!createdOffer) {
    const latest = await prisma.order.findUnique({
      where: { id: order.id },
      select: { status: true, riderId: true },
    });
    if (!latest) {
      return { status: 'ignored', orderId, reason: 'order_not_found' };
    }
    if (latest.riderId !== null) {
      return { status: 'ignored', orderId, reason: 'already_assigned' };
    }
    if (latest.status !== OrderStatus.READY) {
      return { status: 'ignored', orderId, reason: 'order_not_ready' };
    }
    return { status: 'no_candidates', orderId, candidateCount: 0 };
  }

  if (scheduleTimeout) {
    await scheduleOfferTimeout(createdOffer.id, order.id, effectiveOfferTimeoutMs);
  }

  await publishLiveOrderSyncByOrderId(order.id, 'order:offer', {
    targetRiderId: createdOffer.riderId,
  });

  return {
    status: 'offer_prepared',
    orderId: order.id,
    offerId: createdOffer.id,
    riderId: createdOffer.riderId,
    distanceKm: createdOffer.distanceKm,
    candidateCount: candidates.length,
  };
}

/**
 * Process a delayed offer timeout job:
 * atomically locks Order -> DispatchOffer, verifies the offer is still PENDING,
 * marks it EXPIRED, records the rider's missed offer for unavailability cooldown,
 * selects the next highest-ranked eligible rider, or schedules a delayed retry.
 */
export async function processOfferTimeoutJob(
  data: OfferTimeoutJobData,
  options: { scheduleFollowUp?: boolean; radiusKm?: number } = {},
): Promise<OfferTimeoutJobResult> {
  const { offerId, orderId } = data;
  const { scheduleFollowUp = true, radiusKm = env.DISPATCH_RADIUS_KM } = options;
  const offerTimeoutMs = env.DISPATCH_OFFER_TIMEOUT_MS;
  const nowMs = Date.now();

  const orderInfo = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      restaurant: {
        select: { latitude: true, longitude: true },
      },
    },
  });

  if (!orderInfo) {
    return { status: 'ignored', orderId, offerId, reason: 'order_not_dispatchable' };
  }

  await cleanupStaleRiders();
  let effectiveRadiusKm = radiusKm;
  let nearbyCandidates = await findNearbyAvailableRiders({
    lat: orderInfo.restaurant.latitude,
    lng: orderInfo.restaurant.longitude,
    radiusKm: effectiveRadiusKm,
    limit: 20,
    nowMs,
  });
  const pendingReadyOrders = await prisma.order.count({
    where: { status: OrderStatus.READY, riderId: null },
  });
  const surge = evaluateAreaSurge({
    pendingReadyOrders,
    availableRiders: nearbyCandidates.length,
    baseRadiusKm: radiusKm,
    baseOfferTimeoutMs: offerTimeoutMs,
  });
  if (
    surge.isSurgeActive &&
    options.radiusKm === undefined &&
    surge.effectiveRadiusKm > effectiveRadiusKm
  ) {
    effectiveRadiusKm = surge.effectiveRadiusKm;
    nearbyCandidates = await findNearbyAvailableRiders({
      lat: orderInfo.restaurant.latitude,
      lng: orderInfo.restaurant.longitude,
      radiusKm: effectiveRadiusKm,
      limit: 20,
      nowMs,
    });
  }
  const effectiveOfferTimeoutMs = surge.effectiveOfferTimeoutMs;
  const missCounts = await getRiderRecentMissCounts(nearbyCandidates.map((c) => c.riderId));

  const outcome = await prisma.$transaction(async (tx) => {
    const lockedOrder = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Order" WHERE id = ${orderId}::uuid FOR UPDATE
    `;
    if (lockedOrder.length === 0) {
      return { kind: 'ignored' as const, reason: 'order_not_dispatchable' as const };
    }

    const lockedOffer = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "DispatchOffer" WHERE id = ${offerId}::uuid FOR UPDATE
    `;
    if (lockedOffer.length === 0) {
      return { kind: 'ignored' as const, reason: 'offer_not_found' as const };
    }

    const [order, offer] = await Promise.all([
      tx.order.findUniqueOrThrow({
        where: { id: orderId },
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
      tx.dispatchOffer.findUniqueOrThrow({
        where: { id: offerId },
        select: { id: true, status: true, riderId: true },
      }),
    ]);

    if (offer.status !== OfferStatus.PENDING) {
      return {
        kind: 'ignored' as const,
        reason: 'offer_not_pending' as const,
        offerStatus: offer.status,
      };
    }

    // Expire the pending offer atomically
    await tx.dispatchOffer.update({
      where: { id: offer.id },
      data: { status: OfferStatus.EXPIRED },
    });

    if (order.status !== OrderStatus.READY || order.riderId !== null) {
      return {
        kind: 'ignored' as const,
        reason: 'order_not_dispatchable' as const,
        expiredRiderId: offer.riderId,
      };
    }

    const excludedRiderIds = await getExcludedRiderIdsForOrder(
      tx,
      order.id,
      env.DISPATCH_UNAVAILABLE_COOLDOWN_MS,
      nowMs,
    );
    excludedRiderIds.add(offer.riderId);

    const chosen = await selectBestDispatchCandidate(
      tx,
      nearbyCandidates,
      {
        id: order.id,
        status: order.status,
        deliveryLatitude: order.deliveryLatitude,
        deliveryLongitude: order.deliveryLongitude,
        restaurant: order.restaurant,
      },
      excludedRiderIds,
      missCounts,
      effectiveRadiusKm,
      nowMs,
      surge.surgeMultiplier,
    );

    if (!chosen) {
      return { kind: 'no_next_candidate' as const, expiredRiderId: offer.riderId };
    }

    const nextOffer = await tx.dispatchOffer.create({
      data: {
        orderId: order.id,
        riderId: chosen.riderId,
        status: OfferStatus.PENDING,
        expiresAt: new Date(Date.now() + effectiveOfferTimeoutMs),
      },
      select: { id: true, riderId: true },
    });

    return {
      kind: 'reoffered' as const,
      expiredRiderId: offer.riderId,
      nextOfferId: nextOffer.id,
      nextRiderId: nextOffer.riderId,
      distanceKm: chosen.distanceKm,
    };
  });

  if ('expiredRiderId' in outcome && outcome.expiredRiderId) {
    await recordRiderOfferTimeout(outcome.expiredRiderId).catch(() => undefined);
  }

  if (outcome.kind === 'ignored') {
    return {
      status: 'ignored',
      orderId,
      offerId,
      reason: outcome.reason,
      offerStatus: outcome.offerStatus,
    };
  }

  if (outcome.kind === 'reoffered') {
    if (scheduleFollowUp) {
      await scheduleOfferTimeout(outcome.nextOfferId, orderId, effectiveOfferTimeoutMs);
    }
    await publishLiveOrderSyncByOrderId(orderId, 'order:offer', {
      targetRiderId: outcome.nextRiderId,
    });
    return {
      status: 'expired_and_reoffered',
      orderId,
      expiredOfferId: offerId,
      nextOfferId: outcome.nextOfferId,
      nextRiderId: outcome.nextRiderId,
      distanceKm: outcome.distanceKm,
    };
  }

  if (scheduleFollowUp) {
    await scheduleOrderDispatchRetry(orderId);
  }

  return {
    status: 'expired_retry_scheduled',
    orderId,
    expiredOfferId: offerId,
  };
}

export interface ManagedDispatchWorker {
  worker: Worker<DispatchQueueJobData, DispatchJobResult | OfferTimeoutJobResult>;
  close: () => Promise<void>;
}

/** Create a BullMQ Worker listening on the `order-dispatch` queue. */
export function createDispatchWorker(): ManagedDispatchWorker {
  const connection = createBullMqConnection();

  const worker = new Worker<DispatchQueueJobData, DispatchJobResult | OfferTimeoutJobResult>(
    DISPATCH_QUEUE_NAME,
    async (job: Job<DispatchQueueJobData>) => {
      if (job.name === 'offer-timeout') {
        return processOfferTimeoutJob(job.data as OfferTimeoutJobData);
      }
      const result = await processDispatchJob(job.data as OrderDispatchJobData);
      if (result.status === 'no_candidates') {
        await scheduleOrderDispatchRetry(job.data.orderId, 5_000);
      }
      return result;
    },
    {
      connection,
      concurrency: 10,
    },
  );

  worker.on('completed', (job, result) => {
    console.info(
      `[DispatchWorker] Job ${job.id} (${job.name}) completed for order ${job.data.orderId}: ${JSON.stringify(result)}`,
    );
  });

  worker.on('failed', (job, err) => {
    console.error(
      `[DispatchWorker] Job ${job?.id ?? 'unknown'} (${job?.name ?? 'unknown'}) failed (attempt ${job?.attemptsMade ?? 0}): ${err.message}`,
    );
  });

  worker.on('error', (err) => {
    console.error('[DispatchWorker] Worker/Redis error:', err.message);
  });

  return {
    worker,
    close: async () => {
      await worker.close();
      if (connection.status !== 'end' && connection.status !== 'wait') {
        await connection.quit();
      }
    },
  };
}

async function startWorkerProcess(): Promise<void> {
  let managedWorker: ManagedDispatchWorker | undefined;
  let isShuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    console.log(`[DispatchWorker] Received ${signal}. Starting graceful shutdown...`);

    try {
      stopOutboxPublisherJob();
      if (managedWorker) {
        await managedWorker.close();
      }
      await closeDispatchQueue();
      await Promise.all([disconnectDatabase(), disconnectRedis()]);
      console.log('[DispatchWorker] Graceful shutdown completed.');
      process.exit(0);
    } catch (error) {
      console.error('[DispatchWorker] Error during graceful shutdown:', error);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await connectDatabase();
    console.log('[DispatchWorker] PostgreSQL connected.');

    const pingResult = await connectRedis();
    console.log(`[DispatchWorker] Redis connected (PING: ${pingResult}).`);

    managedWorker = createDispatchWorker();
    startOutboxPublisherJob(1000);
    console.log(`[DispatchWorker] Listening on queue "${DISPATCH_QUEUE_NAME}".`);
  } catch (error) {
    console.error('[DispatchWorker] Failed to start worker:', error);
    stopOutboxPublisherJob();
    if (managedWorker) {
      await managedWorker.close().catch(() => undefined);
    }
    await closeDispatchQueue().catch(() => undefined);
    await Promise.allSettled([disconnectDatabase(), disconnectRedis()]);
    process.exit(1);
  }
}

if (require.main === module) {
  void startWorkerProcess();
}
