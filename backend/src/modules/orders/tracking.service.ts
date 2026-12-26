import { OrderStatus } from '@prisma/client';
import { Request, Response } from 'express';
import Redis from 'ioredis';
import { prisma } from '../../config/db';
import { env } from '../../config/env';
import { redis } from '../../config/redis';
import { AppError } from '../../middleware/error';
import type { AuthenticatedUser } from '../../types/express';
import { calculateEtaMinutes, type Coordinates } from '../../utils/eta';
import { assertOwnership } from '../../utils/ownership';
import {
  ACTIVE_ASSIGNED_ORDER_STATUSES,
  computeBatchOrderEtas,
} from '../dispatch/batching';

export const DEFAULT_SSE_HEARTBEAT_MS = 15_000;
const RIDERS_GEO_KEY = 'riders:geo';

export type TrackingEventMessage =
  | {
      event: 'location';
      data: {
        lat: number;
        lng: number;
        eta_minutes: number | null;
      };
    }
  | {
      event: 'status';
      data: {
        status: OrderStatus;
      };
    };

export interface TrackingSnapshot {
  order_id: string;
  status: OrderStatus;
  location: Coordinates | null;
  eta_minutes: number | null;
}

type ChannelListener = (message: TrackingEventMessage) => void;

const listenersByOrder = new Map<string, Set<ChannelListener>>();
const activeClosers = new Set<() => void>();
let subscriberClient: Redis | undefined;

/** Build the order-specific Redis Pub/Sub channel name. */
export function getOrderTrackingChannel(orderId: string): string {
  return `order:tracking:${orderId}`;
}

function parseChannelOrderId(channel: string): string | null {
  const prefix = 'order:tracking:';
  return channel.startsWith(prefix) ? channel.slice(prefix.length) : null;
}

function getOrCreateSubscriber(): Redis {
  if (!subscriberClient) {
    subscriberClient = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });

    subscriberClient.on('error', (err) => {
      console.error('Tracking Redis subscriber error:', err.message);
    });

    subscriberClient.on('message', (channel, rawPayload) => {
      const orderId = parseChannelOrderId(channel);
      if (!orderId) {
        return;
      }

      const listeners = listenersByOrder.get(orderId);
      if (!listeners || listeners.size === 0) {
        return;
      }

      try {
        const parsed = JSON.parse(rawPayload) as TrackingEventMessage;
        for (const listener of listeners) {
          listener(parsed);
        }
      } catch (error) {
        console.error(
          `Invalid tracking Pub/Sub payload on ${channel}:`,
          error instanceof Error ? error.message : 'Unknown error',
        );
      }
    });
  }

  return subscriberClient;
}

async function subscribeOrderChannel(orderId: string, listener: ChannelListener): Promise<void> {
  const subscriber = getOrCreateSubscriber();
  let set = listenersByOrder.get(orderId);

  if (!set) {
    set = new Set();
    listenersByOrder.set(orderId, set);
    await subscriber.subscribe(getOrderTrackingChannel(orderId));
  }

  set.add(listener);
}

async function unsubscribeOrderChannel(orderId: string, listener: ChannelListener): Promise<void> {
  const set = listenersByOrder.get(orderId);
  if (!set) {
    return;
  }

  set.delete(listener);
  if (set.size === 0) {
    listenersByOrder.delete(orderId);
    if (subscriberClient && subscriberClient.status !== 'end') {
      await subscriberClient.unsubscribe(getOrderTrackingChannel(orderId)).catch(() => undefined);
    }
  }
}

/** Return the count of active in-process SSE listeners for an order (useful for cleanup verification). */
export function getActiveTrackingListenerCount(orderId: string): number {
  return listenersByOrder.get(orderId)?.size ?? 0;
}

/** Close all active SSE streams and the shared Redis Pub/Sub subscriber cleanly on shutdown. */
export async function closeTrackingSubscriber(): Promise<void> {
  for (const closeStream of Array.from(activeClosers)) {
    closeStream();
  }
  activeClosers.clear();
  listenersByOrder.clear();
  if (subscriberClient) {
    const client = subscriberClient;
    subscriberClient = undefined;
    if (client.status !== 'end' && client.status !== 'wait') {
      await client.quit().catch(() => undefined);
    }
  }
}

/** Publish a live rider location & ETA event to the order's Redis Pub/Sub channel. */
export async function publishOrderLocationEvent(
  orderId: string,
  payload: { lat: number; lng: number; eta_minutes: number | null },
): Promise<void> {
  const message: TrackingEventMessage = {
    event: 'location',
    data: payload,
  };
  await redis.publish(getOrderTrackingChannel(orderId), JSON.stringify(message));
}

/** Publish an order status transition event to the order's Redis Pub/Sub channel. */
export async function publishOrderStatusEvent(
  orderId: string,
  status: OrderStatus,
): Promise<void> {
  const message: TrackingEventMessage = {
    event: 'status',
    data: { status },
  };
  await redis.publish(getOrderTrackingChannel(orderId), JSON.stringify(message));
}

function writeSseEvent(res: Response, event: string, data: unknown, id = Date.now()): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`id: ${id}\n`);
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function isTerminalStatus(status: OrderStatus): boolean {
  return status === OrderStatus.DELIVERED || status === OrderStatus.CANCELLED;
}

/**
 * Authorize customer ownership, fetch initial order snapshot + rider coordinates + ETA,
 * stream SSE events over Redis Pub/Sub, emit heartbeats, and clean up on disconnect or completion.
 */
export async function streamOrderTracking(
  orderId: string,
  user: AuthenticatedUser,
  req: Request,
  res: Response,
  heartbeatIntervalMs = DEFAULT_SSE_HEARTBEAT_MS,
): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      customerId: true,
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

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  assertOwnership(order.customerId, user, {
    allowAdmin: false,
    message: 'You do not have permission to track this order',
  });

  let initialLocation: Coordinates | null = null;
  let initialEta: number | null = null;

  if (order.riderId) {
    const geoPos = await redis.geopos(RIDERS_GEO_KEY, order.riderId);
    const coords = geoPos[0];
    if (coords && coords[0] !== undefined && coords[1] !== undefined) {
      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        initialLocation = { lat, lng };
        const riderActiveOrders = await prisma.order.findMany({
          where: {
            riderId: order.riderId,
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
        });

        const batchPlan =
          riderActiveOrders.length > 0
            ? computeBatchOrderEtas(initialLocation, riderActiveOrders)
            : null;
        initialEta =
          batchPlan?.etasByOrderId.get(order.id)?.etaMinutes ??
          calculateEtaMinutes(initialLocation, {
            lat: order.restaurant.latitude,
            lng: order.restaurant.longitude,
          });
      }
    }
  }

  req.socket.setTimeout(0);
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write('retry: 3000\n\n');

  const snapshot: TrackingSnapshot = {
    order_id: order.id,
    status: order.status,
    location: initialLocation,
    eta_minutes: initialEta,
  };
  writeSseEvent(res, 'snapshot', snapshot);

  if (isTerminalStatus(order.status)) {
    res.end();
    return;
  }

  let closed = false;
  let heartbeatTimer: NodeJS.Timeout | undefined;

  const cleanup = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    activeClosers.delete(cleanup);

    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }

    void unsubscribeOrderChannel(order.id, onTrackingEvent);

    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  };

  activeClosers.add(cleanup);

  const onTrackingEvent: ChannelListener = (message) => {
    if (closed) {
      return;
    }

    writeSseEvent(res, message.event, message.data);

    if (message.event === 'status' && isTerminalStatus(message.data.status)) {
      cleanup();
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);

  try {
    await subscribeOrderChannel(order.id, onTrackingEvent);

    // Re-check status after subscribing to prevent missing a concurrent terminal transition
    const latestOrder = await prisma.order.findUnique({
      where: { id: order.id },
      select: { status: true },
    });

    if (!latestOrder || isTerminalStatus(latestOrder.status)) {
      if (latestOrder && latestOrder.status !== order.status) {
        writeSseEvent(res, 'status', { status: latestOrder.status });
      }
      cleanup();
      return;
    }

    heartbeatTimer = setInterval(() => {
      if (!closed) {
        writeSseEvent(res, 'heartbeat', { timestamp: new Date().toISOString() });
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref();
  } catch (error) {
    cleanup();
    throw error;
  }
}
