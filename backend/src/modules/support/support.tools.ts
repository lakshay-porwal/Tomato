import { OfferStatus, OrderStatus, PaymentStatus } from '@prisma/client';
import { prisma } from '../../config/db';
import { redis } from '../../config/redis';
import { AppError } from '../../middleware/error';
import { calculateEtaMinutes, calculateHaversineDistanceKm } from '../../utils/eta';
import { assertOwnership } from '../../utils/ownership';
import {
  ACTIVE_ASSIGNED_ORDER_STATUSES,
  computeBatchOrderEtas,
} from '../dispatch/batching';
import { isRiderHeartbeatFresh, RIDERS_GEO_KEY } from '../riders/riders.service';

export type DelayClassification =
  | 'RESTAURANT_DELAY'
  | 'HIGH_TRAFFIC'
  | 'RIDER_UNAVAILABLE'
  | 'PAYMENT_DELAY'
  | 'WEATHER'
  | 'UNKNOWN';

export interface OrderDetailsToolResult {
  orderId: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  total: string;
  restaurantName: string;
  riderAssigned: boolean;
  riderName: string | null;
  createdAt: string;
  updatedAt: string;
  statusTimeline: Array<{
    previousStatus: OrderStatus | null;
    newStatus: OrderStatus;
    timestamp: string;
  }>;
}

export interface RiderLocationToolResult {
  available: boolean;
  lat: number | null;
  lng: number | null;
  isHeartbeatFresh: boolean;
  reason?: string;
}

export interface EstimatedArrivalToolResult {
  available: boolean;
  eta_minutes: number | null;
  distance_km: number | null;
  note: string;
  reason?: string;
}

export interface DelayReasonToolResult {
  classification: DelayClassification;
  evidence: string;
  elapsedMinutesSinceUpdate: number;
}

async function fetchAuthorizedOrder(orderId: string, customerUserId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      restaurant: {
        select: {
          name: true,
          latitude: true,
          longitude: true,
        },
      },
      rider: {
        select: {
          id: true,
          isOnline: true,
          user: {
            select: {
              name: true,
            },
          },
        },
      },
      statusHistory: {
        orderBy: { createdAt: 'asc' },
      },
      dispatchOffers: {
        orderBy: { createdAt: 'desc' },
        select: {
          status: true,
          expiresAt: true,
        },
      },
    },
  });

  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  assertOwnership(
    order.customerId,
    { id: customerUserId, role: 'CUSTOMER' },
    { allowAdmin: false, message: 'You can only ask support about your own orders' },
  );

  return order;
}

/** Tool 1: Fetch verified order status, payment status, total, and timeline from PostgreSQL. */
export async function getOrderDetails(
  orderId: string,
  customerUserId: string,
): Promise<OrderDetailsToolResult> {
  const order = await fetchAuthorizedOrder(orderId, customerUserId);

  return {
    orderId: order.id,
    status: order.status,
    paymentStatus: order.paymentStatus,
    total: order.total.toFixed(2),
    restaurantName: order.restaurant.name,
    riderAssigned: order.riderId !== null,
    riderName: order.rider?.user.name ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    statusTimeline: order.statusHistory.map((entry) => ({
      previousStatus: entry.previousStatus,
      newStatus: entry.newStatus,
      timestamp: entry.createdAt.toISOString(),
    })),
  };
}

/** Tool 2: Fetch actual assigned rider coordinates from Redis GEO. */
export async function getRiderLocation(
  orderId: string,
  customerUserId: string,
): Promise<RiderLocationToolResult> {
  const order = await fetchAuthorizedOrder(orderId, customerUserId);

  if (!order.riderId) {
    return {
      available: false,
      lat: null,
      lng: null,
      isHeartbeatFresh: false,
      reason: 'No rider has been assigned to this order yet',
    };
  }

  const [geoPos, fresh] = await Promise.all([
    redis.geopos(RIDERS_GEO_KEY, order.riderId),
    isRiderHeartbeatFresh(order.riderId),
  ]);

  const coords = geoPos[0];
  if (!coords || coords[0] === undefined || coords[1] === undefined) {
    return {
      available: false,
      lat: null,
      lng: null,
      isHeartbeatFresh: fresh,
      reason: 'Rider location is currently unavailable',
    };
  }

  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return {
      available: false,
      lat: null,
      lng: null,
      isHeartbeatFresh: fresh,
      reason: 'Rider location coordinates are invalid',
    };
  }

  return {
    available: true,
    lat,
    lng,
    isHeartbeatFresh: fresh,
  };
}

/** Tool 3: Calculate ETA from actual Redis GEO rider coordinates and restaurant location. */
export async function getEstimatedArrival(
  orderId: string,
  customerUserId: string,
): Promise<EstimatedArrivalToolResult> {
  const order = await fetchAuthorizedOrder(orderId, customerUserId);

  if (order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELLED) {
    return {
      available: false,
      eta_minutes: null,
      distance_km: null,
      note: 'ETA is not applicable for completed or cancelled orders',
      reason: `Order is already ${order.status}`,
    };
  }

  if (!order.riderId) {
    return {
      available: false,
      eta_minutes: null,
      distance_km: null,
      note: 'ETA is unavailable until a rider is assigned',
      reason: 'No rider has been assigned to this order yet',
    };
  }

  const location = await getRiderLocation(orderId, customerUserId);
  if (!location.available || location.lat === null || location.lng === null) {
    return {
      available: false,
      eta_minutes: null,
      distance_km: null,
      note: 'ETA cannot be computed without rider coordinates',
      reason: location.reason ?? 'Rider location is currently unavailable',
    };
  }

  const riderCoords = { lat: location.lat, lng: location.lng };
  const activeOrders = await prisma.order.findMany({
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

  const etaPlan =
    activeOrders.length > 0 ? computeBatchOrderEtas(riderCoords, activeOrders) : null;
  const routeMetrics = etaPlan?.etasByOrderId.get(order.id);

  const destCoords = {
    lat: order.restaurant.latitude,
    lng: order.restaurant.longitude,
  };

  const distanceKm =
    routeMetrics?.distanceKm ?? calculateHaversineDistanceKm(riderCoords, destCoords);
  const etaMinutes =
    routeMetrics?.etaMinutes ?? calculateEtaMinutes(riderCoords, destCoords);

  return {
    available: etaMinutes !== null,
    eta_minutes: etaMinutes,
    distance_km: distanceKm !== null ? Number(distanceKm.toFixed(2)) : null,
    note: 'Approximated from straight-line Haversine distance; actual road-route distance may differ',
  };
}

/**
 * Tool 4: Classify delay strictly from observed PostgreSQL and Redis operational facts.
 * Never invents HIGH_TRAFFIC or WEATHER without direct operational evidence.
 */
export async function getDelayReason(
  orderId: string,
  customerUserId: string,
  nowMs = Date.now(),
): Promise<DelayReasonToolResult> {
  const order = await fetchAuthorizedOrder(orderId, customerUserId);
  const elapsedMinutesSinceUpdate = Math.max(
    0,
    Math.round((nowMs - order.updatedAt.getTime()) / 60_000),
  );

  if (order.status === OrderStatus.DELIVERED || order.status === OrderStatus.CANCELLED) {
    return {
      classification: 'UNKNOWN',
      evidence: `Order is already in terminal status ${order.status}`,
      elapsedMinutesSinceUpdate,
    };
  }

  if (order.paymentStatus !== PaymentStatus.SUCCEEDED) {
    return {
      classification: 'PAYMENT_DELAY',
      evidence: `Order paymentStatus is ${order.paymentStatus}; restaurant cannot accept until payment succeeds`,
      elapsedMinutesSinceUpdate,
    };
  }

  if (order.status === OrderStatus.READY && order.riderId === null) {
    const expiredCount = order.dispatchOffers.filter(
      (offer) => offer.status === OfferStatus.EXPIRED,
    ).length;
    const detail =
      expiredCount > 0
        ? `Order is READY with no assigned rider after ${expiredCount} expired dispatch offer(s)`
        : 'Order is READY at the restaurant and waiting for an available rider to accept';

    return {
      classification: 'RIDER_UNAVAILABLE',
      evidence: detail,
      elapsedMinutesSinceUpdate,
    };
  }

  if (order.status === OrderStatus.PLACED || order.status === OrderStatus.ACCEPTED) {
    return {
      classification: 'RESTAURANT_DELAY',
      evidence:
        order.status === OrderStatus.PLACED
          ? `Payment succeeded and order is waiting for ${order.restaurant.name} to accept`
          : `Order was accepted by ${order.restaurant.name} and is still being prepared (${elapsedMinutesSinceUpdate} min since last update)`,
      elapsedMinutesSinceUpdate,
    };
  }

  // PICKED_UP: no live traffic or weather telemetry exists in the system, so avoid guessing
  return {
    classification: 'UNKNOWN',
    evidence:
      order.rider && !order.rider.isOnline
        ? 'Order is PICKED_UP, and the assigned rider is currently offline without live telemetry'
        : `Order is PICKED_UP and in transit (${elapsedMinutesSinceUpdate} min since last update); no external traffic or weather delay telemetry is available`,
    elapsedMinutesSinceUpdate,
  };
}
