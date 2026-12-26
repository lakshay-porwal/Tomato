import {
  getEffectiveBatchCapacity,
  MAX_BATCH_ACTIVE_ORDERS,
  MAX_BATCH_DETOUR_KM,
} from './batching';

export const DISPATCH_WEIGHTS = {
  RESTAURANT_PROXIMITY: 0.45,
  DELIVERY_ROUTE: 0.25,
  AVAILABILITY_CAPACITY: 0.2,
  LAST_ACTIVE: 0.1,
} as const;

export const RECENT_MISS_PENALTY = 0.08;
export const CONSECUTIVE_MISSES_COOLDOWN_THRESHOLD = 2;

export interface RiderRankingInput {
  distanceKm: number;
  radiusKm: number;
  activeOrders: number;
  pendingOffers: number;
  capacity: number;
  detourKm: number;
  lastActiveMs: number | null;
  nowMs?: number;
  heartbeatThresholdMs?: number;
  recentMisses?: number;
  surgeMultiplier?: number;
}

export interface RiderRankingBreakdown {
  totalScore: number;
  restaurantProximityScore: number;
  deliveryRouteScore: number;
  availabilityCapacityScore: number;
  lastActiveScore: number;
  missPenalty: number;
}

/**
 * Rank an eligible rider candidate across weighted operational dimensions:
 * - Restaurant proximity (Haversine distance relative to configured dispatch radius)
 * - Estimated delivery route compatibility / minimal detour
 * - Availability headroom and configured carrying capacity
 * - Heartbeat freshness (last active time)
 *
 * Higher score represents a better candidate (range `[0, 1]`).
 */
export function scoreDispatchCandidate(input: RiderRankingInput): RiderRankingBreakdown {
  const {
    distanceKm,
    radiusKm,
    activeOrders,
    pendingOffers,
    capacity,
    detourKm,
    lastActiveMs,
    nowMs = Date.now(),
    heartbeatThresholdMs = 60_000,
    recentMisses = 0,
    surgeMultiplier = 1,
  } = input;

  const safeRadius = Math.max(0.1, radiusKm);
  const restaurantProximityScore = Math.max(0, Math.min(1, 1 - distanceKm / safeRadius));

  const deliveryRouteScore =
    activeOrders === 0
      ? 1
      : Math.max(0, Math.min(1, 1 - Math.max(0, detourKm) / MAX_BATCH_DETOUR_KM));

  const effectiveCapacity = getEffectiveBatchCapacity(capacity);
  const usedSlots = Math.max(0, activeOrders + pendingOffers);
  const freeRatio =
    effectiveCapacity > 0 ? Math.max(0, (effectiveCapacity - usedSlots) / effectiveCapacity) : 0;
  const capacityScale = Math.min(1, effectiveCapacity / MAX_BATCH_ACTIVE_ORDERS);
  const availabilityCapacityScore = 0.65 * freeRatio + 0.35 * capacityScale;

  const ageMs =
    lastActiveMs !== null && Number.isFinite(lastActiveMs)
      ? Math.max(0, nowMs - lastActiveMs)
      : heartbeatThresholdMs;
  const lastActiveScore = Math.max(
    0,
    Math.min(1, 1 - ageMs / Math.max(1000, heartbeatThresholdMs)),
  );

  const missPenalty = recentMisses > 0 ? RECENT_MISS_PENALTY * Math.min(2, recentMisses) : 0;

  // Under surge demand, shift weight toward availability/capacity headroom to absorb order spikes
  const isSurge = surgeMultiplier > 1;
  const wProximity = isSurge ? 0.35 : DISPATCH_WEIGHTS.RESTAURANT_PROXIMITY;
  const wRoute = DISPATCH_WEIGHTS.DELIVERY_ROUTE;
  const wAvailability = isSurge ? 0.3 : DISPATCH_WEIGHTS.AVAILABILITY_CAPACITY;
  const wLastActive = DISPATCH_WEIGHTS.LAST_ACTIVE;

  const rawScore =
    wProximity * restaurantProximityScore +
    wRoute * deliveryRouteScore +
    wAvailability * availabilityCapacityScore +
    wLastActive * lastActiveScore -
    missPenalty;

  return {
    totalScore: Number(Math.max(0, Math.min(1, rawScore)).toFixed(6)),
    restaurantProximityScore: Number(restaurantProximityScore.toFixed(6)),
    deliveryRouteScore: Number(deliveryRouteScore.toFixed(6)),
    availabilityCapacityScore: Number(availabilityCapacityScore.toFixed(6)),
    lastActiveScore: Number(lastActiveScore.toFixed(6)),
    missPenalty: Number(missPenalty.toFixed(6)),
  };
}
