import type { Server as HttpServer } from 'node:http';
import { OrderChatChannel, Role } from '@prisma/client';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';
import { getAllowedCorsOrigins } from '../config/env';
import { redis } from '../config/redis';
import {
  authorizeOrderChatParticipant,
  createOrderMessage,
  type OrderChatMessageDto,
  type OrderChatParticipants,
} from '../modules/orders/chat.service';
import {
  registerLiveSyncListener,
  type LiveOrderSyncEvent,
} from '../modules/orders/live-sync.service';
import type { AuthenticatedUser } from '../types/express';
import { verifyAuthToken } from '../utils/jwt';

interface SocketData {
  user: AuthenticatedUser;
}

const joinOrderSchema = z.object({
  orderId: z.string().uuid('Invalid orderId'),
});

const sendMessageSchema = z.object({
  orderId: z.string().uuid('Invalid orderId'),
  channel: z.nativeEnum(OrderChatChannel).default(OrderChatChannel.ALL),
  body: z.string().trim().min(1, 'Message cannot be empty').max(1000, 'Message is too long'),
});

const typingSchema = z.object({
  orderId: z.string().uuid('Invalid orderId'),
  channel: z.nativeEnum(OrderChatChannel).default(OrderChatChannel.ALL),
  isTyping: z.boolean(),
});

let ioInstance: SocketIOServer | undefined;
let unregisterLiveSyncBridge: (() => void) | undefined;

export function buildOrderChannelRoom(orderId: string, channel: OrderChatChannel): string {
  return `order:${orderId}:${channel}`;
}

export function buildUserRoom(userId: string): string {
  return `user:${userId}`;
}

function getParticipantUserIdsForChannel(
  participants: OrderChatParticipants,
  channel: OrderChatChannel,
): string[] {
  const userIds = new Set<string>([participants.customerId]);
  if (channel === OrderChatChannel.CUSTOMER_RESTAURANT || channel === OrderChatChannel.ALL) {
    userIds.add(participants.restaurantUserId);
  }
  if (
    (channel === OrderChatChannel.CUSTOMER_RIDER || channel === OrderChatChannel.ALL) &&
    participants.riderUserId
  ) {
    userIds.add(participants.riderUserId);
  }
  return Array.from(userIds);
}

/**
 * Emit a newly created chat message to the authorized order channel room and notify participant user rooms.
 */
export function emitOrderChatMessage(
  participants: OrderChatParticipants,
  message: OrderChatMessageDto,
): void {
  if (!ioInstance) {
    return;
  }

  const room = buildOrderChannelRoom(message.orderId, message.channel);
  ioInstance.to(room).emit('order:message', message);

  for (const userId of getParticipantUserIdsForChannel(participants, message.channel)) {
    if (userId !== message.senderId) {
      ioInstance.to(buildUserRoom(userId)).emit('order:chat_notification', message);
    }
  }
}

/** Broadcast real-time order status/payment/offer sync events to relevant connected Socket.IO users. */
export function emitLiveOrderSyncOverSocket(event: LiveOrderSyncEvent): void {
  if (!ioInstance) {
    return;
  }

  const recipients = new Set<string>([event.customerId, event.restaurantUserId]);
  if (event.riderUserId) {
    recipients.add(event.riderUserId);
  }
  if (event.targetRiderUserId) {
    recipients.add(event.targetRiderUserId);
  }

  for (const userId of recipients) {
    ioInstance.to(buildUserRoom(userId)).emit('order:sync', event);
  }
}

async function authenticateSocket(socket: Socket): Promise<AuthenticatedUser> {
  const authToken =
    typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : undefined;
  const headerAuth =
    typeof socket.handshake.headers.authorization === 'string'
      ? socket.handshake.headers.authorization
      : undefined;

  const rawToken =
    authToken?.trim() ||
    (headerAuth?.startsWith('Bearer ') ? headerAuth.slice('Bearer '.length).trim() : '');

  if (!rawToken) {
    throw new Error('Missing authentication token');
  }

  const payload = verifyAuthToken(rawToken);
  if (payload.jti && redis.status === 'ready') {
    try {
      const revoked = await redis.get(`auth:revoked:${payload.jti}`);
      if (revoked) {
        throw new Error('Authentication token revoked');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('revoked')) {
        throw err;
      }
    }
  }

  return {
    id: payload.sub,
    role: payload.role as Role,
  };
}

/**
 * Initialize Socket.IO on the Express HTTP server for real-time order chat and order-sync updates.
 */
export function initSocketServer(httpServer: HttpServer): SocketIOServer {
  if (ioInstance) {
    return ioInstance;
  }

  const corsOrigins = getAllowedCorsOrigins();
  ioInstance = new SocketIOServer(httpServer, {
    cors: {
      origin: corsOrigins === true ? true : corsOrigins,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  ioInstance.use(async (socket, next) => {
    try {
      const user = await authenticateSocket(socket);
      (socket.data as SocketData).user = user;
      next();
    } catch (err) {
      next(new Error(err instanceof Error ? err.message : 'Unauthorized'));
    }
  });

  ioInstance.on('connection', (socket) => {
    const user = (socket.data as SocketData).user;
    void socket.join(buildUserRoom(user.id));

    socket.on('order:join', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const { orderId } = joinOrderSchema.parse(rawPayload);
        const { allowedChannels } = await authorizeOrderChatParticipant(orderId, user);
        for (const ch of allowedChannels) {
          await socket.join(buildOrderChannelRoom(orderId, ch));
        }
        ack?.({ ok: true, orderId, allowedChannels });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to join order chat',
        });
      }
    });

    socket.on('order:leave', async (rawPayload: unknown) => {
      const parsed = joinOrderSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return;
      }
      for (const ch of Object.values(OrderChatChannel)) {
        await socket.leave(buildOrderChannelRoom(parsed.data.orderId, ch));
      }
    });

    socket.on('order:message', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const parsed = sendMessageSchema.parse(rawPayload);
        const message = await createOrderMessage(parsed.orderId, user, {
          body: parsed.body,
          channel: parsed.channel,
        });
        ack?.({ ok: true, message });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to send message',
        });
      }
    });

    socket.on('order:typing', async (rawPayload: unknown) => {
      try {
        const parsed = typingSchema.parse(rawPayload);
        const { allowedChannels } = await authorizeOrderChatParticipant(parsed.orderId, user);
        if (!allowedChannels.includes(parsed.channel)) {
          return;
        }
        socket
          .to(buildOrderChannelRoom(parsed.orderId, parsed.channel))
          .emit('order:typing', {
            orderId: parsed.orderId,
            channel: parsed.channel,
            senderId: user.id,
            senderRole: user.role,
            isTyping: parsed.isTyping,
          });
      } catch {
        // Ignore unauthorized or malformed typing events
      }
    });
  });

  if (redis.status === 'ready') {
    void registerLiveSyncListener((event) => {
      emitLiveOrderSyncOverSocket(event);
    })
      .then((unsubscribe) => {
        unregisterLiveSyncBridge = unsubscribe;
      })
      .catch(() => undefined);
  }

  return ioInstance;
}

export function getSocketServer(): SocketIOServer | undefined {
  return ioInstance;
}

/** Gracefully close Socket.IO connections and Redis live-sync bridge on shutdown. */
export async function closeSocketServer(): Promise<void> {
  unregisterLiveSyncBridge?.();
  unregisterLiveSyncBridge = undefined;

  if (ioInstance) {
    const server = ioInstance;
    ioInstance = undefined;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
