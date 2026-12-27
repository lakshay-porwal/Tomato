import { OrderStatus, PaymentMethod, Prisma } from '@prisma/client';
import { prisma } from '../../config/db';
import { AppError } from '../../middleware/error';

const RIDER_BASE_PAY = new Prisma.Decimal('40.00');
const RIDER_ORDER_COMMISSION_RATE = new Prisma.Decimal('0.10');

export interface RiderEarningItemDto {
  id: string;
  restaurantName: string;
  orderTotal: string;
  deliveryPayout: string;
  paymentMethod: PaymentMethod;
  deliveredAt: string;
}

export interface RiderEarningsResponse {
  riderId: string;
  payoutRule: string;
  totalEarnings: string;
  todayEarnings: string;
  weekEarnings: string;
  deliveredCount: number;
  activeDeliveriesCount: number;
  totalOrderValueDelivered: string;
  averagePayoutPerDelivery: string;
  codCashCollected: string;
  codCashPending: string;
  recentDeliveries: RiderEarningItemDto[];
}

export function computeRiderDeliveryPayout(orderTotal: Prisma.Decimal): Prisma.Decimal {
  return RIDER_BASE_PAY.plus(orderTotal.mul(RIDER_ORDER_COMMISSION_RATE)).toDecimalPlaces(
    2,
    Prisma.Decimal.ROUND_HALF_UP,
  );
}

/**
 * Compute authoritative delivery earnings and cash-on-delivery summary for the authenticated rider.
 */
export async function getRiderEarningsForUser(userId: string): Promise<RiderEarningsResponse> {
  const rider = await prisma.rider.findUnique({
    where: { userId },
    select: { id: true },
  });

  if (!rider) {
    throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider profile not found');
  }

  const orders = await prisma.order.findMany({
    where: {
      riderId: rider.id,
      status: {
        in: [OrderStatus.DELIVERED, OrderStatus.READY, OrderStatus.PICKED_UP],
      },
    },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      status: true,
      total: true,
      paymentMethod: true,
      updatedAt: true,
      restaurant: { select: { name: true } },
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
  let totalOrderValueDelivered = new Prisma.Decimal('0.00');
  let codCashCollected = new Prisma.Decimal('0.00');
  let codCashPending = new Prisma.Decimal('0.00');
  let deliveredCount = 0;
  let activeDeliveriesCount = 0;

  const recentDeliveries: RiderEarningItemDto[] = [];

  for (const order of orders) {
    if (order.status === OrderStatus.DELIVERED) {
      deliveredCount += 1;
      const payout = computeRiderDeliveryPayout(order.total);
      totalEarnings = totalEarnings.plus(payout);
      totalOrderValueDelivered = totalOrderValueDelivered.plus(order.total);

      if (order.updatedAt >= startOfTodayUtc) {
        todayEarnings = todayEarnings.plus(payout);
      }
      if (order.updatedAt >= sevenDaysAgo) {
        weekEarnings = weekEarnings.plus(payout);
      }
      if (order.paymentMethod === PaymentMethod.COD) {
        codCashCollected = codCashCollected.plus(order.total);
      }

      if (recentDeliveries.length < 30) {
        recentDeliveries.push({
          id: order.id,
          restaurantName: order.restaurant.name,
          orderTotal: order.total.toFixed(2),
          deliveryPayout: payout.toFixed(2),
          paymentMethod: order.paymentMethod,
          deliveredAt: order.updatedAt.toISOString(),
        });
      }
    } else {
      activeDeliveriesCount += 1;
      if (order.paymentMethod === PaymentMethod.COD) {
        codCashPending = codCashPending.plus(order.total);
      }
    }
  }

  const averagePayout =
    deliveredCount > 0
      ? totalEarnings.div(deliveredCount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
      : new Prisma.Decimal('0.00');

  return {
    riderId: rider.id,
    payoutRule: '₹40.00 base + 10% of order value per delivered order',
    totalEarnings: totalEarnings.toFixed(2),
    todayEarnings: todayEarnings.toFixed(2),
    weekEarnings: weekEarnings.toFixed(2),
    deliveredCount,
    activeDeliveriesCount,
    totalOrderValueDelivered: totalOrderValueDelivered.toFixed(2),
    averagePayoutPerDelivery: averagePayout.toFixed(2),
    codCashCollected: codCashCollected.toFixed(2),
    codCashPending: codCashPending.toFixed(2),
    recentDeliveries,
  };
}
