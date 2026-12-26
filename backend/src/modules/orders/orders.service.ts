import { createHash } from 'node:crypto';
import { OfferStatus, OrderStatus, PaymentMethod, PaymentStatus, Prisma, Role } from '@prisma/client';
import { prisma } from '../../config/db';
import { AppError } from '../../middleware/error';
import { OUTBOX_EVENT_ORDER_READY } from '../../queues/dispatch.queue';
import type { AuthenticatedUser } from '../../types/express';
import { assertOrderOwnership } from '../../utils/ownership';
import {
  ACTIVE_ASSIGNED_ORDER_STATUSES,
  computeBatchOrderEtas,
} from '../dispatch/batching';
import { getRiderCoordinatesFromRedis } from '../riders/riders.service';
import { publishLiveOrderSyncByOrderId } from './live-sync.service';
import { MAX_ITEM_QUANTITY, type CreateOrderInput } from './orders.schema';
import { publishOrderLocationEvent, publishOrderStatusEvent } from './tracking.service';

const ORDER_DETAIL_INCLUDE = {
  restaurant: {
    select: {
      id: true,
      name: true,
      userId: true,
    },
  },
  rider: {
    select: {
      id: true,
      userId: true,
      user: {
        select: {
          name: true,
        },
      },
    },
  },
  items: {
    orderBy: {
      id: 'asc' as const,
    },
  },
  payment: true,
  statusHistory: {
    orderBy: {
      createdAt: 'asc' as const,
    },
  },
} satisfies Prisma.OrderInclude;

type OrderWithDetails = Prisma.OrderGetPayload<{
  include: typeof ORDER_DETAIL_INCLUDE;
}>;

export interface OrderResponse {
  id: string;
  customerId: string;
  restaurantId: string;
  riderId: string | null;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  total: string;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  estimatedEtaMinutes: number | null;
  createdAt: Date;
  updatedAt: Date;
  restaurant: {
    id: string;
    name: string;
  };
  rider: {
    id: string;
    userId: string;
    name: string;
  } | null;
  items: Array<{
    id: string;
    menuItemId: string;
    name: string;
    quantity: number;
    unitPrice: string;
    subtotal: string;
  }>;
  payment: {
    id: string;
    amount: string;
    status: PaymentStatus;
    createdAt: Date;
    updatedAt: Date;
  } | null;
  statusHistory: Array<{
    id: string;
    previousStatus: OrderStatus | null;
    newStatus: OrderStatus;
    changedBy: string | null;
    createdAt: Date;
  }>;
}

export interface CreateOrderResult {
  order: OrderResponse;
  isReplay: boolean;
}

const LEGAL_NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  [OrderStatus.PLACED]: OrderStatus.ACCEPTED,
  [OrderStatus.ACCEPTED]: OrderStatus.READY,
  [OrderStatus.READY]: OrderStatus.PICKED_UP,
  [OrderStatus.PICKED_UP]: OrderStatus.DELIVERED,
};

const TARGET_STATUS_ALLOWED_ROLES: Record<OrderStatus, Role[]> = {
  [OrderStatus.PLACED]: [Role.CUSTOMER, Role.RESTAURANT, Role.RIDER, Role.ADMIN],
  [OrderStatus.ACCEPTED]: [Role.RESTAURANT, Role.ADMIN],
  [OrderStatus.READY]: [Role.RESTAURANT, Role.ADMIN],
  [OrderStatus.PICKED_UP]: [Role.RIDER, Role.ADMIN],
  [OrderStatus.DELIVERED]: [Role.RIDER, Role.ADMIN],
  [OrderStatus.CANCELLED]: [Role.CUSTOMER, Role.RESTAURANT, Role.ADMIN],
};

function formatOrderResponse(order: OrderWithDetails): OrderResponse {
  return {
    id: order.id,
    customerId: order.customerId,
    restaurantId: order.restaurantId,
    riderId: order.riderId,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    total: order.total.toFixed(2),
    deliveryLatitude: order.deliveryLatitude,
    deliveryLongitude: order.deliveryLongitude,
    estimatedEtaMinutes: order.estimatedEtaMinutes,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    restaurant: {
      id: order.restaurant.id,
      name: order.restaurant.name,
    },
    rider: order.rider
      ? {
          id: order.rider.id,
          userId: order.rider.userId,
          name: order.rider.user.name,
        }
      : null,
    items: order.items.map((item) => ({
      id: item.id,
      menuItemId: item.menuItemId,
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice.toFixed(2),
      subtotal: item.subtotal.toFixed(2),
    })),
    payment: order.payment
      ? {
          id: order.payment.id,
          amount: order.payment.amount.toFixed(2),
          status: order.payment.status,
          createdAt: order.payment.createdAt,
          updatedAt: order.payment.updatedAt,
        }
      : null,
    statusHistory: order.statusHistory.map((entry) => ({
      id: entry.id,
      previousStatus: entry.previousStatus,
      newStatus: entry.newStatus,
      changedBy: entry.changedBy,
      createdAt: entry.createdAt,
    })),
  };
}

function aggregateItems(
  items: CreateOrderInput['items'],
): Array<{ menu_item_id: string; quantity: number }> {
  const quantitiesByItem = new Map<string, number>();

  for (const item of items) {
    const nextQty = (quantitiesByItem.get(item.menu_item_id) ?? 0) + item.quantity;
    if (nextQty > MAX_ITEM_QUANTITY) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Quantity cannot exceed ${MAX_ITEM_QUANTITY} per item`,
      );
    }
    quantitiesByItem.set(item.menu_item_id, nextQty);
  }

  return Array.from(quantitiesByItem.entries())
    .map(([menu_item_id, quantity]) => ({ menu_item_id, quantity }))
    .sort((a, b) => a.menu_item_id.localeCompare(b.menu_item_id));
}

function computeRequestHash(
  restaurantId: string,
  aggregatedItems: Array<{ menu_item_id: string; quantity: number }>,
  deliveryLat?: number,
  deliveryLng?: number,
  paymentMethod?: PaymentMethod,
): string {
  const payload: Record<string, unknown> = {
    restaurant_id: restaurantId,
    items: aggregatedItems,
  };
  if (deliveryLat !== undefined && deliveryLng !== undefined) {
    payload.delivery_lat = deliveryLat;
    payload.delivery_lng = deliveryLng;
  }
  if (paymentMethod !== undefined) {
    payload.payment_method = paymentMethod;
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function assertIdempotencyMatch(
  existing: OrderWithDetails,
  customerId: string,
  requestHash: string,
): void {
  if (existing.customerId !== customerId || existing.requestHash !== requestHash) {
    throw new AppError(
      409,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key was already used with a different request',
    );
  }
}

function invalidTransitionError(): AppError {
  return new AppError(409, 'INVALID_TRANSITION', 'Invalid order status transition');
}

function validateCancellationPermission(currentStatus: OrderStatus, role: Role): void {
  if (currentStatus === OrderStatus.DELIVERED || currentStatus === OrderStatus.CANCELLED) {
    throw invalidTransitionError();
  }

  if (currentStatus === OrderStatus.PLACED) {
    if (role === Role.CUSTOMER || role === Role.RESTAURANT || role === Role.ADMIN) {
      return;
    }
    throw invalidTransitionError();
  }

  // Restaurant policy: after acceptance, restaurant (or admin) may cancel; customer cannot self-cancel
  if (currentStatus === OrderStatus.ACCEPTED) {
    if (role === Role.RESTAURANT || role === Role.ADMIN) {
      return;
    }
    throw invalidTransitionError();
  }

  // Restricted cancellation on READY and PICKED_UP: only ADMIN override is permitted
  if (currentStatus === OrderStatus.READY || currentStatus === OrderStatus.PICKED_UP) {
    if (role === Role.ADMIN) {
      return;
    }
    throw invalidTransitionError();
  }

  throw invalidTransitionError();
}

/**
 * Create an order idempotently along with its OrderItems and pending Payment inside a transaction.
 */
export async function createOrder(
  customerId: string,
  idempotencyKey: string,
  input: CreateOrderInput,
): Promise<CreateOrderResult> {
  const aggregatedItems = aggregateItems(input.items);
  const requestHash = computeRequestHash(
    input.restaurant_id,
    aggregatedItems,
    input.delivery_lat,
    input.delivery_lng,
    input.payment_method,
  );
  const paymentMethod = input.payment_method ?? PaymentMethod.ONLINE;

  const existing = await prisma.order.findUnique({
    where: { idempotencyKey },
    include: ORDER_DETAIL_INCLUDE,
  });

  if (existing) {
    assertIdempotencyMatch(existing, customerId, requestHash);
    return { order: formatOrderResponse(existing), isReplay: true };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: input.restaurant_id },
    select: { id: true },
  });

  if (!restaurant) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
  }

  const menuItemIds = aggregatedItems.map((item) => item.menu_item_id);
  const menuItems = await prisma.menuItem.findMany({
    where: { id: { in: menuItemIds } },
  });

  if (menuItems.length !== menuItemIds.length) {
    throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'One or more menu items were not found');
  }

  const menuItemMap = new Map(menuItems.map((item) => [item.id, item]));

  let total = new Prisma.Decimal(0);
  const orderItemsData = aggregatedItems.map(({ menu_item_id, quantity }) => {
    const menuItem = menuItemMap.get(menu_item_id)!;

    if (menuItem.restaurantId !== restaurant.id) {
      throw new AppError(
        400,
        'INVALID_MENU_ITEM',
        'Menu item does not belong to the selected restaurant',
      );
    }

    if (!menuItem.isAvailable) {
      throw new AppError(
        400,
        'MENU_ITEM_UNAVAILABLE',
        `Menu item "${menuItem.name}" is currently unavailable`,
      );
    }

    const unitPrice = menuItem.price;
    const subtotal = unitPrice.mul(quantity);
    total = total.add(subtotal);

    return {
      menuItemId: menuItem.id,
      name: menuItem.name,
      quantity,
      unitPrice,
      subtotal,
    };
  });

  try {
    const createdOrder = await prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          customerId,
          restaurantId: restaurant.id,
          riderId: null,
          status: OrderStatus.PLACED,
          paymentStatus: PaymentStatus.PENDING,
          paymentMethod,
          total,
          deliveryLatitude: input.delivery_lat ?? null,
          deliveryLongitude: input.delivery_lng ?? null,
          idempotencyKey,
          requestHash,
        },
      });

      await tx.orderItem.createMany({
        data: orderItemsData.map((item) => ({
          ...item,
          orderId: order.id,
        })),
      });

      await tx.payment.create({
        data: {
          orderId: order.id,
          amount: total,
          status: PaymentStatus.PENDING,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          previousStatus: null,
          newStatus: OrderStatus.PLACED,
          changedBy: customerId,
        },
      });

      return tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: ORDER_DETAIL_INCLUDE,
      });
    });

    await publishLiveOrderSyncByOrderId(createdOrder.id, 'order:created');

    return { order: formatOrderResponse(createdOrder), isReplay: false };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = Array.isArray(error.meta?.target) ? error.meta.target : [];
      if (target.includes('idempotencyKey')) {
        const winner = await prisma.order.findUnique({
          where: { idempotencyKey },
          include: ORDER_DETAIL_INCLUDE,
        });

        if (winner) {
          assertIdempotencyMatch(winner, customerId, requestHash);
          return { order: formatOrderResponse(winner), isReplay: true };
        }
      }
    }
    throw error;
  }
}

/** List orders scoped to the authenticated user's role, ordered newest first. */
export async function listOrdersForUser(user: AuthenticatedUser): Promise<OrderResponse[]> {
  let where: Prisma.OrderWhereInput = {};

  if (user.role === Role.CUSTOMER) {
    where = { customerId: user.id };
  } else if (user.role === Role.RESTAURANT) {
    where = { restaurant: { userId: user.id } };
  } else if (user.role === Role.RIDER) {
    where = { rider: { userId: user.id } };
  }

  const orders = await prisma.order.findMany({
    where,
    include: ORDER_DETAIL_INCLUDE,
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  return orders.map(formatOrderResponse);
}

/** Retrieve an order by ID after verifying role-appropriate resource ownership. */
export async function getOrderById(
  orderId: string,
  user: AuthenticatedUser,
): Promise<OrderResponse> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: ORDER_DETAIL_INCLUDE,
  });

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  assertOrderOwnership(order, user);
  return formatOrderResponse(order);
}

/**
 * Atomically transition an order's status using row-level locking (`FOR UPDATE`)
 * and optimistic state matching, recording an `OrderStatusHistory` audit entry.
 */
export async function transitionOrderStatus(
  orderId: string,
  targetStatus: OrderStatus,
  user: AuthenticatedUser,
): Promise<OrderResponse> {
  if (!TARGET_STATUS_ALLOWED_ROLES[targetStatus].includes(user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this transition');
  }

  const updatedOrder = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Order" WHERE id = ${orderId}::uuid FOR UPDATE
    `;

    if (locked.length === 0) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: ORDER_DETAIL_INCLUDE,
    });

    assertOrderOwnership(order, user);

    if (targetStatus === OrderStatus.CANCELLED) {
      validateCancellationPermission(order.status, user.role);
    } else {
      const expectedNext = LEGAL_NEXT_STATUS[order.status];
      if (expectedNext !== targetStatus) {
        throw invalidTransitionError();
      }
    }

    if (
      targetStatus === OrderStatus.ACCEPTED &&
      order.paymentStatus !== PaymentStatus.SUCCEEDED &&
      order.paymentMethod !== PaymentMethod.COD
    ) {
      throw new AppError(
        409,
        'PAYMENT_NOT_SUCCEEDED',
        'Payment must be SUCCEEDED before the order can be accepted',
      );
    }

    if (targetStatus === OrderStatus.PICKED_UP && !order.riderId) {
      throw new AppError(
        409,
        'RIDER_NOT_ASSIGNED',
        'Order cannot become PICKED_UP without an assigned rider',
      );
    }

    const shouldSettleCod =
      targetStatus === OrderStatus.DELIVERED &&
      order.paymentMethod === PaymentMethod.COD &&
      order.paymentStatus !== PaymentStatus.SUCCEEDED;

    const result = await tx.order.updateMany({
      where: {
        id: order.id,
        status: order.status,
      },
      data: {
        status: targetStatus,
        ...(shouldSettleCod ? { paymentStatus: PaymentStatus.SUCCEEDED } : {}),
      },
    });

    if (result.count !== 1) {
      throw invalidTransitionError();
    }

    if (shouldSettleCod && order.payment) {
      await tx.payment.update({
        where: { id: order.payment.id },
        data: { status: PaymentStatus.SUCCEEDED },
      });
    }

    if (
      (targetStatus === OrderStatus.DELIVERED || targetStatus === OrderStatus.CANCELLED) &&
      order.riderId !== null
    ) {
      await tx.$queryRaw`
        SELECT id FROM "Rider" WHERE id = ${order.riderId}::uuid FOR UPDATE
      `;
      await tx.$executeRaw`
        UPDATE "Rider"
        SET "activeOrders" = GREATEST("activeOrders" - 1, 0),
            "updatedAt" = now()
        WHERE id = ${order.riderId}::uuid
      `;
    }

    if (targetStatus === OrderStatus.CANCELLED) {
      await tx.dispatchOffer.updateMany({
        where: {
          orderId: order.id,
          status: OfferStatus.PENDING,
        },
        data: {
          status: OfferStatus.EXPIRED,
        },
      });
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        previousStatus: order.status,
        newStatus: targetStatus,
        changedBy: user.id,
      },
    });

    if (targetStatus === OrderStatus.READY) {
      await tx.outboxEvent.create({
        data: {
          eventType: OUTBOX_EVENT_ORDER_READY,
          payload: {
            orderId: order.id,
            restaurantId: order.restaurantId,
          },
        },
      });
    }

    if (user.role === Role.ADMIN) {
      console.info(
        `[AUDIT] Admin ${user.id} transitioned order ${order.id} from ${order.status} to ${targetStatus}`,
      );
    }

    return tx.order.findUniqueOrThrow({
      where: { id: order.id },
      include: ORDER_DETAIL_INCLUDE,
    });
  });

  try {
    await publishOrderStatusEvent(updatedOrder.id, updatedOrder.status);
    await publishLiveOrderSyncByOrderId(updatedOrder.id, 'order:status');

    if (
      updatedOrder.riderId &&
      (targetStatus === OrderStatus.PICKED_UP ||
        targetStatus === OrderStatus.DELIVERED ||
        targetStatus === OrderStatus.CANCELLED)
    ) {
      const remainingActiveOrders = await prisma.order.findMany({
        where: {
          riderId: updatedOrder.riderId,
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

      if (remainingActiveOrders.length > 0) {
        const riderCoords = await getRiderCoordinatesFromRedis(updatedOrder.riderId);
        const etaPlan = computeBatchOrderEtas(riderCoords, remainingActiveOrders);
        if (etaPlan) {
          await Promise.all(
            remainingActiveOrders.map(async (activeOrder) => {
              const nextEta = etaPlan.etasByOrderId.get(activeOrder.id)?.etaMinutes ?? null;
              await prisma.order.updateMany({
                where: {
                  id: activeOrder.id,
                  riderId: updatedOrder.riderId,
                  status: { in: ACTIVE_ASSIGNED_ORDER_STATUSES },
                },
                data: { estimatedEtaMinutes: nextEta },
              });
              if (riderCoords) {
                await publishOrderLocationEvent(activeOrder.id, {
                  lat: riderCoords.lat,
                  lng: riderCoords.lng,
                  eta_minutes: nextEta,
                });
              }
            }),
          );
        }
      }
    }
  } catch (error) {
    console.error(
      `Failed to publish status tracking event for order ${updatedOrder.id}:`,
      error instanceof Error ? error.message : 'Unknown error',
    );
  }

  return formatOrderResponse(updatedOrder);
}
