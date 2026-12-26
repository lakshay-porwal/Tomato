export type SurgeLevel = 'NORMAL' | 'ELEVATED' | 'HIGH';

export const SURGE_MIN_PENDING_ORDERS = 3;
export const SURGE_ELEVATED_RATIO = 1.5;
export const SURGE_HIGH_RATIO = 2.5;
export const SURGE_MIN_OFFER_TIMEOUT_MS = 15_000;
export const MAX_SURGE_RADIUS_KM = 100;

export interface SurgeEvaluationInput {
  pendingReadyOrders: number;
  availableRiders: number;
  baseRadiusKm: number;
  baseOfferTimeoutMs: number;
}

export interface SurgeState {
  level: SurgeLevel;
  isSurgeActive: boolean;
  surgeMultiplier: number;
  demandRatio: number;
  effectiveRadiusKm: number;
  effectiveOfferTimeoutMs: number;
}

/**
 * Evaluate local dispatch surge state from unassigned READY order demand vs. nearby available riders.
 * Leaves low-volume dispatches (`pendingReadyOrders < 3`) untouched (`NORMAL`).
 */
export function evaluateAreaSurge(input: SurgeEvaluationInput): SurgeState {
  const pending = Math.max(0, Math.floor(input.pendingReadyOrders));
  const riders = Math.max(0, Math.floor(input.availableRiders));
  const baseRadiusKm = Math.max(0.1, input.baseRadiusKm);
  const baseOfferTimeoutMs = Math.max(1000, Math.floor(input.baseOfferTimeoutMs));

  const demandRatio =
    riders > 0 ? Number((pending / riders).toFixed(2)) : pending > 0 ? pending : 0;

  if (pending < SURGE_MIN_PENDING_ORDERS || (riders > 0 && demandRatio < SURGE_ELEVATED_RATIO)) {
    return {
      level: 'NORMAL',
      isSurgeActive: false,
      surgeMultiplier: 1,
      demandRatio,
      effectiveRadiusKm: baseRadiusKm,
      effectiveOfferTimeoutMs: baseOfferTimeoutMs,
    };
  }

  const isHighSurge =
    demandRatio >= SURGE_HIGH_RATIO || (riders === 0 && pending >= 5);

  if (isHighSurge) {
    return {
      level: 'HIGH',
      isSurgeActive: true,
      surgeMultiplier: 1.5,
      demandRatio,
      effectiveRadiusKm: Number(Math.min(MAX_SURGE_RADIUS_KM, baseRadiusKm * 1.5).toFixed(2)),
      effectiveOfferTimeoutMs: Math.min(
        baseOfferTimeoutMs,
        Math.max(SURGE_MIN_OFFER_TIMEOUT_MS, Math.round(baseOfferTimeoutMs * 0.67)),
      ),
    };
  }

  return {
    level: 'ELEVATED',
    isSurgeActive: true,
    surgeMultiplier: 1.25,
    demandRatio,
    effectiveRadiusKm: Number(Math.min(MAX_SURGE_RADIUS_KM, baseRadiusKm * 1.25).toFixed(2)),
    effectiveOfferTimeoutMs: Math.min(
      baseOfferTimeoutMs,
      Math.max(SURGE_MIN_OFFER_TIMEOUT_MS, Math.round(baseOfferTimeoutMs * 0.8)),
    ),
  };
}
