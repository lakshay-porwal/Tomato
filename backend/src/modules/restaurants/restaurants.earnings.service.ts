import { OrderStatus, PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import { prisma } from '../../config/db';
import { AppError } from '../../middleware/error';

export interface RestaurantEarningTransactionDto {
  id: string;
  customerName: string;
  itemCount: number;
  total: string;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  createdAt: string;
  deliveredAt: string;
}

export interface RestaurantEarningsResponse {
  restaurantId: string;
  restaurantName: string;
  totalEarnings: string;
  todayEarnings: string;
  weekEarnings: string;
  pendingSettlement: string;
  codPendingSettlement: string;
  deliveredOrdersCount: number;
  activeOrdersCount: number;
  cancelledOrdersCount: number;
  averageOrderValue: string;
  paymentBreakdown: {
    onlineOrUpiTotal: string;
    codTotal: string;
  };
  recentTransactions: RestaurantEarningTransactionDto[];
}

/**
 * Compute authoritative revenue and settlement totals for the authenticated restaurant owner.
 */
export async function getRestaurantEarningsForUser(
  userId: string,
): Promise<RestaurantEarningsResponse> {
  const restaurant = await prisma.restaurant.findUnique({
    where: { userId },
    select: { id: true, name: true },
  });

  if (!restaurant) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant profile not found');
  }

  const orders = await prisma.order.findMany({
    where: { restaurantId: restaurant.id },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      status: true,
      total: true,
      paymentMethod: true,
      paymentStatus: true,
      createdAt: true,
      updatedAt: true,
      customer: { select: { name: true } },
      items: { select: { quantity: true } },
    },
  });

  const now = new Date();
  const startOfTodayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  let totalEarnings = new Prisma.Decimal('0.00');
  let todayEarnings = new Prisma.Decimal('0.00');
  let weekEarnings = new Prisma.Decimal('0.00');
  let pendingSettlement = new Prisma.Decimal('0.00');
  let codPendingSettlement = new Prisma.Decimal('0.00');
  let onlineOrUpiTotal = new Prisma.Decimal('0.00');
  let codTotal = new Prisma.Decimal('0.00');
  let deliveredOrdersCount = 0;
  let activeOrdersCount = 0;
  let cancelledOrdersCount = 0;

  const recentTransactions: RestaurantEarningTransactionDto[] = [];

  for (const order of orders) {
    if (order.status === OrderStatus.DELIVERED) {
      deliveredOrdersCount += 1;
      totalEarnings = totalEarnings.plus(order.total);

      if (order.updatedAt >= startOfTodayUtc) {
        todayEarnings = todayEarnings.plus(order.total);
      }
      if (order.updatedAt >= sevenDaysAgo) {
        weekEarnings = weekEarnings.plus(order.total);
      }
      if (order.paymentMethod === PaymentMethod.COD) {
        codTotal = codTotal.plus(order.total);
      } else {
        onlineOrUpiTotal = onlineOrUpiTotal.plus(order.total);
      }

      if (recentTransactions.length < 30) {
        recentTransactions.push({
          id: order.id,
          customerName: order.customer.name,
          itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
          total: order.total.toFixed(2),
          paymentMethod: order.paymentMethod,
          paymentStatus: order.paymentStatus,
          createdAt: order.createdAt.toISOString(),
          deliveredAt: order.updatedAt.toISOString(),
        });
      }
    } else if (order.status === OrderStatus.CANCELLED) {
      cancelledOrdersCount += 1;
    } else {
      activeOrdersCount += 1;
      if (order.paymentStatus === PaymentStatus.SUCCEEDED) {
        pendingSettlement = pendingSettlement.plus(order.total);
      } else if (order.paymentMethod === PaymentMethod.COD) {
        codPendingSettlement = codPendingSettlement.plus(order.total);
      }
    }
  }

  const averageOrderValue =
    deliveredOrdersCount > 0
      ? totalEarnings.div(deliveredOrdersCount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
      : new Prisma.Decimal('0.00');

  return {
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    totalEarnings: totalEarnings.toFixed(2),
    todayEarnings: todayEarnings.toFixed(2),
    weekEarnings: weekEarnings.toFixed(2),
    pendingSettlement: pendingSettlement.toFixed(2),
    codPendingSettlement: codPendingSettlement.toFixed(2),
    deliveredOrdersCount,
    activeOrdersCount,
    cancelledOrdersCount,
    averageOrderValue: averageOrderValue.toFixed(2),
    paymentBreakdown: {
      onlineOrUpiTotal: onlineOrUpiTotal.toFixed(2),
      codTotal: codTotal.toFixed(2),
    },
    recentTransactions,
  };
}
