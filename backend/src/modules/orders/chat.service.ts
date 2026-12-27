import { OrderChatChannel, Role } from '@prisma/client';
import { prisma } from '../../config/db';
import { AppError } from '../../middleware/error';
import { emitOrderChatMessage } from '../../realtime/socket';
import type { AuthenticatedUser } from '../../types/express';
import { assertOrderOwnership } from '../../utils/ownership';

export interface OrderChatMessageDto {
  id: string;
  orderId: string;
  senderId: string;
  senderName: string;
  senderRole: Role;
  channel: OrderChatChannel;
  body: string;
  createdAt: string;
}

export interface OrderChatParticipants {
  orderId: string;
  customerId: string;
  restaurantUserId: string;
  riderId: string | null;
  riderUserId: string | null;
}

export function getAllowedChannelsForRole(role: Role): OrderChatChannel[] {
  if (role === Role.RESTAURANT) {
    return [OrderChatChannel.CUSTOMER_RESTAURANT, OrderChatChannel.ALL];
  }
  if (role === Role.RIDER) {
    return [OrderChatChannel.CUSTOMER_RIDER, OrderChatChannel.ALL];
  }
  return [
    OrderChatChannel.CUSTOMER_RESTAURANT,
    OrderChatChannel.CUSTOMER_RIDER,
    OrderChatChannel.ALL,
  ];
}

export async function authorizeOrderChatParticipant(
  orderId: string,
  user: AuthenticatedUser,
): Promise<{
  participants: OrderChatParticipants;
  allowedChannels: OrderChatChannel[];
}> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      customerId: true,
      riderId: true,
      restaurant: { select: { userId: true } },
      rider: { select: { userId: true } },
    },
  });

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  assertOrderOwnership(order, user);

  return {
    participants: {
      orderId: order.id,
      customerId: order.customerId,
      restaurantUserId: order.restaurant.userId,
      riderId: order.riderId,
      riderUserId: order.rider?.userId ?? null,
    },
    allowedChannels: getAllowedChannelsForRole(user.role),
  };
}

/**
 * List persisted chat messages for an order filtered to channels the caller is permitted to view.
 */
export async function listOrderMessages(
  orderId: string,
  user: AuthenticatedUser,
  requestedChannel?: OrderChatChannel,
): Promise<OrderChatMessageDto[]> {
  const { allowedChannels } = await authorizeOrderChatParticipant(orderId, user);

  if (requestedChannel && !allowedChannels.includes(requestedChannel)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You do not have permission to view this order chat channel',
    );
  }

  const messages = await prisma.orderMessage.findMany({
    where: {
      orderId,
      channel: requestedChannel ? requestedChannel : { in: allowedChannels },
    },
    orderBy: { createdAt: 'asc' },
    take: 200,
    select: {
      id: true,
      orderId: true,
      senderId: true,
      senderRole: true,
      channel: true,
      body: true,
      createdAt: true,
      sender: { select: { name: true } },
    },
  });

  return messages.map((m) => ({
    id: m.id,
    orderId: m.orderId,
    senderId: m.senderId,
    senderName: m.sender.name,
    senderRole: m.senderRole,
    channel: m.channel,
    body: m.body,
    createdAt: m.createdAt.toISOString(),
  }));
}

/**
 * Persist an order chat message and broadcast it immediately to authorized Socket.IO participants.
 */
export async function createOrderMessage(
  orderId: string,
  user: AuthenticatedUser,
  input: { body: string; channel: OrderChatChannel },
): Promise<OrderChatMessageDto> {
  const { participants, allowedChannels } = await authorizeOrderChatParticipant(orderId, user);

  if (!allowedChannels.includes(input.channel)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You do not have permission to message this order chat channel',
    );
  }

  if (input.channel === OrderChatChannel.CUSTOMER_RIDER && !participants.riderId) {
    throw new AppError(
      409,
      'RIDER_NOT_ASSIGNED',
      'A rider has not been assigned to this order yet',
    );
  }

  const created = await prisma.orderMessage.create({
    data: {
      orderId,
      senderId: user.id,
      senderRole: user.role,
      channel: input.channel,
      body: input.body.trim(),
    },
    select: {
      id: true,
      orderId: true,
      senderId: true,
      senderRole: true,
      channel: true,
      body: true,
      createdAt: true,
      sender: { select: { name: true } },
    },
  });

  const dto: OrderChatMessageDto = {
    id: created.id,
    orderId: created.orderId,
    senderId: created.senderId,
    senderName: created.sender.name,
    senderRole: created.senderRole,
    channel: created.channel,
    body: created.body,
    createdAt: created.createdAt.toISOString(),
  };

  emitOrderChatMessage(participants, dto);

  return dto;
}
