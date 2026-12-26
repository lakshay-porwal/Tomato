import { OrderStatus } from '@prisma/client';
import {
  calculateEtaMinutes,
  calculateHaversineDistanceKm,
  DEFAULT_RIDER_SPEED_KMH,
  isValidCoordinates,
  type Coordinates,
} from '../../utils/eta';

export const MAX_BATCH_ACTIVE_ORDERS = 2;
export const MAX_BATCH_RESTAURANT_DISTANCE_KM = 2.0;
export const MAX_BATCH_DESTINATION_DISTANCE_KM = 3.0;
export const MAX_BATCH_DETOUR_KM = 3.0;
export const BATCH_STOP_HANDOFF_MINUTES = 2;

export const ACTIVE_ASSIGNED_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.ACCEPTED,
  OrderStatus.READY,
  OrderStatus.PICKED_UP,
];

export interface BatchableOrderNode {
  id: string;
  status: OrderStatus;
  restaurant: {
    id: string;
    latitude: number;
    longitude: number;
  };
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
}

export type BatchIncompatibilityReason =
  | 'MAX_BATCH_ORDERS_REACHED'
  | 'INVALID_COORDINATES'
  | 'RESTAURANTS_TOO_FAR'
  | 'DESTINATIONS_TOO_FAR'
  | 'INCOMPATIBLE_ROUTE_DIRECTION'
  | 'EXCESSIVE_ROUTE_DETOUR';

export interface BatchCompatibilityResult {
  compatible: boolean;
  reason?: BatchIncompatibilityReason;
  restaurantDistanceKm: number | null;
  destinationDistanceKm: number | null;
  detourKm: number;
  totalRouteKm: number | null;
}

interface RouteStop {
  orderId: string;
  kind: 'pickup' | 'dropoff';
  coords: Coordinates;
}

interface OrderRouteMetrics {
  distanceKm: number;
  etaMinutes: number;
}

export interface BatchEtaPlan {
  totalRouteKm: number;
  stopSequence: Array<{ orderId: string; kind: 'pickup' | 'dropoff' }>;
  etasByOrderId: Map<string, OrderRouteMetrics>;
}

/** Extract valid restaurant coordinates from an order node. */
export function getRestaurantCoordinates(order: BatchableOrderNode): Coordinates | null {
  const coords = {
    lat: order.restaurant.latitude,
    lng: order.restaurant.longitude,
  };
  return isValidCoordinates(coords) ? coords : null;
}

/** Extract valid delivery coordinates from an order node when present. */
export function getDeliveryCoordinates(order: BatchableOrderNode): Coordinates | null {
  if (order.deliveryLatitude === null || order.deliveryLongitude === null) {
    return null;
  }
  const coords = {
    lat: order.deliveryLatitude,
    lng: order.deliveryLongitude,
  };
  return isValidCoordinates(coords) ? coords : null;
}

/** Compute effective max active orders for a rider, capped by both configured capacity and 2-order batch limit. */
export function getEffectiveBatchCapacity(riderCapacity: number): number {
  return Math.max(0, Math.min(riderCapacity, MAX_BATCH_ACTIVE_ORDERS));
}

function vectorCosineSimilarity(
  fromA: Coordinates,
  toA: Coordinates,
  fromB: Coordinates,
  toB: Coordinates,
): number | null {
  const distA = calculateHaversineDistanceKm(fromA, toA);
  const distB = calculateHaversineDistanceKm(fromB, toB);
  if (distA === null || distB === null || distA < 0.3 || distB < 0.3) {
    return null;
  }

  const meanLatRad = (((fromA.lat + fromB.lat) / 2) * Math.PI) / 180;
  const kmPerDegLng = 111.32 * Math.cos(meanLatRad);
  const kmPerDegLat = 111.32;

  const ax = (toA.lng - fromA.lng) * kmPerDegLng;
  const ay = (toA.lat - fromA.lat) * kmPerDegLat;
  const bx = (toB.lng - fromB.lng) * kmPerDegLng;
  const by = (toB.lat - fromB.lat) * kmPerDegLat;

  const magA = Math.hypot(ax, ay);
  const magB = Math.hypot(bx, by);
  if (magA === 0 || magB === 0) {
    return null;
  }

  return (ax * bx + ay * by) / (magA * magB);
}

function buildValidStopPermutations(orders: BatchableOrderNode[]): RouteStop[][] {
  const pendingPickupByOrder = new Map<string, RouteStop>();
  const dropoffByOrder = new Map<string, RouteStop>();

  for (const order of orders) {
    const restCoords = getRestaurantCoordinates(order);
    const delivCoords = getDeliveryCoordinates(order);

    if (order.status !== OrderStatus.PICKED_UP && restCoords) {
      pendingPickupByOrder.set(order.id, {
        orderId: order.id,
        kind: 'pickup',
        coords: restCoords,
      });
    }

    if (delivCoords) {
      dropoffByOrder.set(order.id, {
        orderId: order.id,
        kind: 'dropoff',
        coords: delivCoords,
      });
    } else if (order.status !== OrderStatus.PICKED_UP && restCoords) {
      // Fallback for orders without delivery coordinates: destination treated as restaurant pickup
    }
  }

  const pickedOrders = new Set<string>();
  for (const order of orders) {
    if (order.status === OrderStatus.PICKED_UP || !pendingPickupByOrder.has(order.id)) {
      pickedOrders.add(order.id);
    }
  }

  const totalStops = pendingPickupByOrder.size + dropoffByOrder.size;
  if (totalStops === 0) {
    return [[]];
  }

  const results: RouteStop[][] = [];
  const usedPickups = new Set<string>();
  const usedDropoffs = new Set<string>();
  const current: RouteStop[] = [];

  function backtrack(): void {
    if (current.length === totalStops) {
      results.push([...current]);
      return;
    }

    for (const order of orders) {
      const pickup = pendingPickupByOrder.get(order.id);
      if (pickup && !usedPickups.has(order.id)) {
        usedPickups.add(order.id);
        current.push(pickup);
        backtrack();
        current.pop();
        usedPickups.delete(order.id);
      }

      const dropoff = dropoffByOrder.get(order.id);
      const pickupCompleted = pickedOrders.has(order.id) || usedPickups.has(order.id);
      if (dropoff && pickupCompleted && !usedDropoffs.has(order.id)) {
        usedDropoffs.add(order.id);
        current.push(dropoff);
        backtrack();
        current.pop();
        usedDropoffs.delete(order.id);
      }
    }
  }

  backtrack();
  return results;
}

function evaluateSequenceMetrics(
  start: Coordinates,
  orders: BatchableOrderNode[],
  sequence: RouteStop[],
  speedKmh: number,
): BatchEtaPlan {
  let cursor = start;
  let cumulativeKm = 0;

  const finalStopIndexByOrder = new Map<string, number>();
  for (let i = 0; i < sequence.length; i += 1) {
    const stop = sequence[i];
    const currentIdx = finalStopIndexByOrder.get(stop.orderId);
    if (currentIdx === undefined || stop.kind === 'dropoff') {
      finalStopIndexByOrder.set(stop.orderId, i);
    }
  }

  const cumulativeAtStop: number[] = [];
  for (const stop of sequence) {
    const legKm = calculateHaversineDistanceKm(cursor, stop.coords) ?? 0;
    cumulativeKm += legKm;
    cumulativeAtStop.push(cumulativeKm);
    cursor = stop.coords;
  }

  const isBatched = orders.length > 1;
  const etasByOrderId = new Map<string, OrderRouteMetrics>();

  for (const order of orders) {
    const finalIdx = finalStopIndexByOrder.get(order.id);
    if (finalIdx === undefined) {
      const restCoords = getRestaurantCoordinates(order);
      const fallbackDist = restCoords ? (calculateHaversineDistanceKm(start, restCoords) ?? 0) : 0;
      const baseEta = Math.max(0, Math.ceil((fallbackDist / speedKmh) * 60));
      etasByOrderId.set(order.id, {
        distanceKm: Number(fallbackDist.toFixed(3)),
        etaMinutes: isBatched ? baseEta + BATCH_STOP_HANDOFF_MINUTES : baseEta,
      });
      continue;
    }

    const orderDistKm = cumulativeAtStop[finalIdx];
    const baseEta = orderDistKm === 0 ? 0 : Math.max(0, Math.ceil((orderDistKm / speedKmh) * 60));

    let extraBatchMinutes = 0;
    if (isBatched) {
      const otherOrderStopsBefore = sequence
        .slice(0, finalIdx)
        .filter((s) => s.orderId !== order.id).length;
      const handoffMultiplier = Math.max(1, Math.min(2, otherOrderStopsBefore));
      extraBatchMinutes = handoffMultiplier * BATCH_STOP_HANDOFF_MINUTES;
    }

    etasByOrderId.set(order.id, {
      distanceKm: Number(orderDistKm.toFixed(3)),
      etaMinutes: baseEta + extraBatchMinutes,
    });
  }

  return {
    totalRouteKm: Number(cumulativeKm.toFixed(3)),
    stopSequence: sequence.map((s) => ({ orderId: s.orderId, kind: s.kind })),
    etasByOrderId,
  };
}

/**
 * Compute the minimum-distance multi-stop route and per-order ETAs for a rider's active orders.
 * Preserves the legacy single-order ETA behavior when delivery coordinates are omitted.
 */
export function computeBatchOrderEtas(
  riderLocation: Partial<Coordinates> | null | undefined,
  activeOrders: BatchableOrderNode[],
  speedKmh = DEFAULT_RIDER_SPEED_KMH,
): BatchEtaPlan | null {
  if (activeOrders.length === 0) {
    return null;
  }

  const start: Coordinates | null = isValidCoordinates(riderLocation)
    ? riderLocation
    : getRestaurantCoordinates(activeOrders[0]);

  if (!start || !Number.isFinite(speedKmh) || speedKmh <= 0) {
    return null;
  }

  // Single-order shortcut preserving exact legacy behavior when delivery coords are absent
  if (activeOrders.length === 1) {
    const order = activeOrders[0];
    const restCoords = getRestaurantCoordinates(order);
    const delivCoords = getDeliveryCoordinates(order);

    if (!delivCoords) {
      const distKm = calculateHaversineDistanceKm(start, restCoords);
      const eta = calculateEtaMinutes(start, restCoords, speedKmh);
      if (distKm === null || eta === null) {
        return null;
      }
      return {
        totalRouteKm: Number(distKm.toFixed(3)),
        stopSequence: [{ orderId: order.id, kind: 'pickup' }],
        etasByOrderId: new Map([
          [order.id, { distanceKm: Number(distKm.toFixed(3)), etaMinutes: eta }],
        ]),
      };
    }
  }

  const sequences = buildValidStopPermutations(activeOrders);
  let bestPlan: BatchEtaPlan | null = null;

  for (const sequence of sequences) {
    const plan = evaluateSequenceMetrics(start, activeOrders, sequence, speedKmh);
    if (!bestPlan || plan.totalRouteKm < bestPlan.totalRouteKm) {
      bestPlan = plan;
    }
  }

  return bestPlan;
}

function getDirectDistanceKm(start: Coordinates, order: BatchableOrderNode): number {
  const rest = getRestaurantCoordinates(order);
  const deliv = getDeliveryCoordinates(order);

  if (!deliv) {
    if (order.status === OrderStatus.PICKED_UP) {
      return 0;
    }
    return rest ? (calculateHaversineDistanceKm(start, rest) ?? 0) : 0;
  }

  if (order.status === OrderStatus.PICKED_UP) {
    return calculateHaversineDistanceKm(start, deliv) ?? 0;
  }

  const leg1 = rest ? (calculateHaversineDistanceKm(start, rest) ?? 0) : 0;
  const leg2 = rest ? (calculateHaversineDistanceKm(rest, deliv) ?? 0) : 0;
  return leg1 + leg2;
}

/**
 * Evaluate whether `candidateOrder` can be safely batched onto a rider currently carrying `activeOrders`:
 * checks batch capacity (<= 2), restaurant proximity, delivery destination proximity, directional compatibility,
 * and route detour tolerance.
 */
export function evaluateBatchCompatibility(
  riderLocation: Partial<Coordinates> | null | undefined,
  activeOrders: BatchableOrderNode[],
  candidateOrder: BatchableOrderNode,
): BatchCompatibilityResult {
  if (activeOrders.length === 0) {
    return {
      compatible: true,
      restaurantDistanceKm: 0,
      destinationDistanceKm: 0,
      detourKm: 0,
      totalRouteKm: null,
    };
  }

  if (activeOrders.length >= MAX_BATCH_ACTIVE_ORDERS) {
    return {
      compatible: false,
      reason: 'MAX_BATCH_ORDERS_REACHED',
      restaurantDistanceKm: null,
      destinationDistanceKm: null,
      detourKm: Number.POSITIVE_INFINITY,
      totalRouteKm: null,
    };
  }

  const existing = activeOrders[0];
  const r1 = getRestaurantCoordinates(existing);
  const r2 = getRestaurantCoordinates(candidateOrder);

  if (!r1 || !r2) {
    return {
      compatible: false,
      reason: 'INVALID_COORDINATES',
      restaurantDistanceKm: null,
      destinationDistanceKm: null,
      detourKm: Number.POSITIVE_INFINITY,
      totalRouteKm: null,
    };
  }

  const restaurantDistanceKm = calculateHaversineDistanceKm(r1, r2);
  if (
    restaurantDistanceKm === null ||
    restaurantDistanceKm > MAX_BATCH_RESTAURANT_DISTANCE_KM
  ) {
    return {
      compatible: false,
      reason: 'RESTAURANTS_TOO_FAR',
      restaurantDistanceKm,
      destinationDistanceKm: null,
      detourKm: Number.POSITIVE_INFINITY,
      totalRouteKm: null,
    };
  }

  const d1 = getDeliveryCoordinates(existing);
  const d2 = getDeliveryCoordinates(candidateOrder);
  const start = isValidCoordinates(riderLocation) ? riderLocation : r1;

  if (d1 && d2) {
    const destinationDistanceKm = calculateHaversineDistanceKm(d1, d2);
    if (
      destinationDistanceKm === null ||
      destinationDistanceKm > MAX_BATCH_DESTINATION_DISTANCE_KM
    ) {
      return {
        compatible: false,
        reason: 'DESTINATIONS_TOO_FAR',
        restaurantDistanceKm,
        destinationDistanceKm,
        detourKm: Number.POSITIVE_INFINITY,
        totalRouteKm: null,
      };
    }

    const from1 = existing.status === OrderStatus.PICKED_UP ? start : r1;
    const cosSim = vectorCosineSimilarity(from1, d1, r2, d2);
    if (cosSim !== null && cosSim < 0) {
      return {
        compatible: false,
        reason: 'INCOMPATIBLE_ROUTE_DIRECTION',
        restaurantDistanceKm,
        destinationDistanceKm,
        detourKm: Number.POSITIVE_INFINITY,
        totalRouteKm: null,
      };
    }

    const plan = computeBatchOrderEtas(start, [existing, candidateOrder]);
    if (!plan) {
      return {
        compatible: false,
        reason: 'INVALID_COORDINATES',
        restaurantDistanceKm,
        destinationDistanceKm,
        detourKm: Number.POSITIVE_INFINITY,
        totalRouteKm: null,
      };
    }

    const direct1 = getDirectDistanceKm(start, existing);
    const direct2 = getDirectDistanceKm(start, candidateOrder);
    const batched1 = plan.etasByOrderId.get(existing.id)?.distanceKm ?? direct1;
    const batched2 = plan.etasByOrderId.get(candidateOrder.id)?.distanceKm ?? direct2;

    const detour1 = Math.max(0, batched1 - direct1);
    const detour2 = Math.max(0, batched2 - direct2);
    const maxDetour = Math.max(detour1, detour2);

    const maxAllowed1 = Math.max(direct1 * 1.75 + 0.5, direct1 + 1.5);
    const maxAllowed2 = Math.max(direct2 * 1.75 + 0.5, direct2 + 1.5);

    if (
      detour1 > MAX_BATCH_DETOUR_KM ||
      detour2 > MAX_BATCH_DETOUR_KM ||
      batched1 > maxAllowed1 ||
      batched2 > maxAllowed2
    ) {
      return {
        compatible: false,
        reason: 'EXCESSIVE_ROUTE_DETOUR',
        restaurantDistanceKm,
        destinationDistanceKm,
        detourKm: Number(maxDetour.toFixed(3)),
        totalRouteKm: plan.totalRouteKm,
      };
    }

    return {
      compatible: true,
      restaurantDistanceKm: Number(restaurantDistanceKm.toFixed(3)),
      destinationDistanceKm: Number(destinationDistanceKm.toFixed(3)),
      detourKm: Number(maxDetour.toFixed(3)),
      totalRouteKm: plan.totalRouteKm,
    };
  }

  // Fallback when one or both orders omit delivery coordinates
  if (existing.status === OrderStatus.PICKED_UP && isValidCoordinates(riderLocation)) {
    const legToSecondRestaurant = calculateHaversineDistanceKm(riderLocation, r2);
    if (
      legToSecondRestaurant !== null &&
      legToSecondRestaurant > MAX_BATCH_RESTAURANT_DISTANCE_KM
    ) {
      return {
        compatible: false,
        reason: 'EXCESSIVE_ROUTE_DETOUR',
        restaurantDistanceKm,
        destinationDistanceKm: null,
        detourKm: Number(legToSecondRestaurant.toFixed(3)),
        totalRouteKm: null,
      };
    }
  }

  return {
    compatible: true,
    restaurantDistanceKm: Number(restaurantDistanceKm.toFixed(3)),
    destinationDistanceKm: null,
    detourKm: Number(restaurantDistanceKm.toFixed(3)),
    totalRouteKm: null,
  };
}
