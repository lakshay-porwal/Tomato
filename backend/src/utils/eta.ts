const EARTH_RADIUS_KM = 6371;

/**
 * Default estimated rider speed (km/h) for urban deliveries.
 * Note: Haversine calculates straight-line (great-circle) distance as an
 * approximation; actual road-route distance and traffic conditions are not modeled.
 */
export const DEFAULT_RIDER_SPEED_KMH = 25;

export interface Coordinates {
  lat: number;
  lng: number;
}

/** Validate finite geographic coordinates (`lat` in [-90, 90], `lng` in [-180, 180]). */
export function isValidCoordinates(coords: Partial<Coordinates> | null | undefined): coords is Coordinates {
  if (!coords) {
    return false;
  }

  const { lat, lng } = coords;
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Calculate straight-line (great-circle) distance in kilometers using the Haversine formula.
 * This is an approximation of travel distance, not actual road-route distance.
 */
export function calculateHaversineDistanceKm(
  from: Partial<Coordinates> | null | undefined,
  to: Partial<Coordinates> | null | undefined,
): number | null {
  if (!isValidCoordinates(from) || !isValidCoordinates(to)) {
    return null;
  }

  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);

  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLng * sinHalfLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.max(0, EARTH_RADIUS_KM * c);
}

/**
 * Estimate non-negative ETA in whole minutes from straight-line Haversine distance
 * and estimated rider speed. Returns `null` when coordinates or speed are missing/invalid.
 */
export function calculateEtaMinutes(
  from: Partial<Coordinates> | null | undefined,
  to: Partial<Coordinates> | null | undefined,
  speedKmh = DEFAULT_RIDER_SPEED_KMH,
): number | null {
  if (typeof speedKmh !== 'number' || !Number.isFinite(speedKmh) || speedKmh <= 0) {
    return null;
  }

  const distanceKm = calculateHaversineDistanceKm(from, to);
  if (distanceKm === null) {
    return null;
  }

  if (distanceKm === 0) {
    return 0;
  }

  return Math.max(0, Math.ceil((distanceKm / speedKmh) * 60));
}
