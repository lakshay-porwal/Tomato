import { OrderStatus, PaymentMethod, PaymentStatus, Role } from '@prisma/client';
import { Request, Response } from 'express';
import Redis from 'ioredis';
import { prisma } from '../../config/db';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import type { AuthenticatedUser } from '../../types/express';

export const ORDERS_LIVE_CHANNEL = 'orders:live';
const DEFAULT_SYNC_HEARTBEAT_MS = 15_000;

export interface LiveOrderSyncEvent {
  type: 'order:created' | 'order:payment' | 'order:status' | 'order:offer';
  orderId: string;
  customerId: string;
  restaurantId: string;
  restaurantUserId: string;
  riderId: string | null;
  riderUserId: string | null;
  targetRiderId?: string | null;
  targetRiderUserId?: string | null;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  timestamp: string;
}

type SyncListener = (event: LiveOrderSyncEvent) => void;

const syncListeners = new Set<SyncListener>();
const activeSyncClosers = new Set<() => void>();
let syncSubscriber: Redis | undefined;

function getOrCreateSyncSubscriber(): Redis {
  if (!syncSubscriber) {
    syncSubscriber = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });

    syncSubscriber.on('error', (err) => {
      console.error('Live sync Redis subscriber error:', err.message);
    });

    syncSubscriber.on('message', (channel, rawPayload) => {
      if (channel !== ORDERS_LIVE_CHANNEL || syncListeners.size === 0) {
        return;
      }

      try {
        const parsed = JSON.parse(rawPayload) as LiveOrderSyncEvent;
        for (const listener of syncListeners) {
          listener(parsed);
        }
      } catch (error) {
        console.error(
          'Invalid live sync payload:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      }
    });
  }

  return syncSubscriber;
}

async function subscribeLiveSync(listener: SyncListener): Promise<void> {
  const subscriber = getOrCreateSyncSubscriber();
  const isFirst = syncListeners.size === 0;
  syncListeners.add(listener);
  if (isFirst) {
    await subscriber.subscribe(ORDERS_LIVE_CHANNEL);
  }
}

async function unsubscribeLiveSync(listener: SyncListener): Promise<void> {
  syncListeners.delete(listener);
  if (syncListeners.size === 0 && syncSubscriber && syncSubscriber.status !== 'end') {
    await syncSubscriber.unsubscribe(ORDERS_LIVE_CHANNEL).catch(() => undefined);
  }
}

/** Register an in-process listener (e.g. Socket.IO gateway) to receive cross-process Redis Pub/Sub events. */
export async function registerLiveSyncListener(listener: SyncListener): Promise<() => void> {
  await subscribeLiveSync(listener);
  return () => {
    void unsubscribeLiveSync(listener);
  };
}

/** Close all active live-sync SSE streams and the shared Redis subscriber on shutdown. */
export async function closeLiveSyncSubscriber(): Promise<void> {
  for (const closeStream of Array.from(activeSyncClosers)) {
    closeStream();
  }
  activeSyncClosers.clear();
  syncListeners.clear();
  if (syncSubscriber) {
    const client = syncSubscriber;
    syncSubscriber = undefined;
    if (client.status !== 'end' && client.status !== 'wait') {
      await client.quit().catch(() => undefined);
    }
  }
}

/** Publish a cross-tab / cross-process order update event over Redis Pub/Sub. */
export async function publishLiveOrderSyncByOrderId(
  orderId: string,
  type: LiveOrderSyncEvent['type'],
  extra?: { targetRiderId?: string | null; targetRiderUserId?: string | null },
): Promise<void> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        customerId: true,
        restaurantId: true,
        riderId: true,
        status: true,
        paymentStatus: true,
        paymentMethod: true,
        restaurant: { select: { userId: true } },
        rider: { select: { userId: true } },
      },
    });
    if (!order) {
      return;
    }

    let targetRiderUserId = extra?.targetRiderUserId ?? null;
    if (extra?.targetRiderId && !targetRiderUserId) {
      const targetRider = await prisma.rider.findUnique({
        where: { id: extra.targetRiderId },
        select: { userId: true },
      });
      targetRiderUserId = targetRider?.userId ?? null;
    }

    const payload: LiveOrderSyncEvent = {
      type,
      orderId: order.id,
      customerId: order.customerId,
      restaurantId: order.restaurantId,
      restaurantUserId: order.restaurant.userId,
      riderId: order.riderId,
      riderUserId: order.rider?.userId ?? null,
      targetRiderId: extra?.targetRiderId ?? null,
      targetRiderUserId,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      timestamp: new Date().toISOString(),
    };

    await redis.publish(ORDERS_LIVE_CHANNEL, JSON.stringify(payload));
  } catch (error) {
    console.error(
      `Failed to publish live order sync for ${orderId}:`,
      error instanceof Error ? error.message : 'Unknown error',
    );
  }
}

function isEventRelevantToUser(event: LiveOrderSyncEvent, user: AuthenticatedUser): boolean {
  if (user.role === Role.ADMIN) {
    return true;
  }
  if (user.role === Role.CUSTOMER) {
    return event.customerId === user.id;
  }
  if (user.role === Role.RESTAURANT) {
    return event.restaurantUserId === user.id;
  }
  if (user.role === Role.RIDER) {
    return event.riderUserId === user.id || event.targetRiderUserId === user.id;
  }
  return false;
}

function writeSse(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`id: ${Date.now()}\n`);
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

/** Stream real-time role-scoped order & offer updates to a connected frontend tab. */
export async function streamOrdersLiveSync(
  user: AuthenticatedUser,
  req: Request,
  res: Response,
): Promise<void> {
  req.socket.setTimeout(0);
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write('retry: 3000\n\n');

  writeSse(res, 'ready', { userId: user.id, role: user.role, timestamp: new Date().toISOString() });

  let closed = false;
  let heartbeatTimer: NodeJS.Timeout | undefined;

  const cleanup = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    activeSyncClosers.delete(cleanup);
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    void unsubscribeLiveSync(onEvent);
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  };

  activeSyncClosers.add(cleanup);

  const onEvent: SyncListener = (event) => {
    if (closed || !isEventRelevantToUser(event, user)) {
      return;
    }
    writeSse(res, 'order_update', event);
  };

  req.on('close', cleanup);
  res.on('close', cleanup);

  try {
    await subscribeLiveSync(onEvent);
    heartbeatTimer = setInterval(() => {
      if (!closed) {
        writeSse(res, 'heartbeat', { timestamp: new Date().toISOString() });
      }
    }, DEFAULT_SYNC_HEARTBEAT_MS);
    heartbeatTimer.unref();
  } catch (error) {
    cleanup();
    throw error;
  }
}
