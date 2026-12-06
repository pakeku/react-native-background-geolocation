// Pure location math for @nobody-os/react-native-background-geolocation.
//
// No React Native imports here on purpose: these are pure functions, so they
// are testable with Jest on any machine (including Windows, no phone, no
// emulator) and they are the engine the native bridge feeds into.
// Earth radius 6,371,000 m (mean radius), haversine formula.

export interface GeoFix {
  latitude: number;
  longitude: number;
  /** Unix epoch milliseconds, from the OS location timestamp. */
  timestampMs: number;
  /** Metres above sea level, when the OS reports it. */
  altitude?: number;
  /** Horizontal accuracy in metres, when the OS reports it. Lower is better. */
  accuracy?: number;
  /** Speed in m/s, when the OS reports it. */
  speed?: number;
}

const EARTH_RADIUS_M = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** Anything with a latitude and a longitude: a fix, a waypoint, a pin. */
export type Coordinate = {
  latitude: number;
  longitude: number;
};

/** Great-circle distance between two coordinates, in metres. */
export function haversineMeters(a: Coordinate, b: Coordinate): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/** Sum of haversine distances between consecutive points, in metres. */
export function totalDistanceMeters(fixes: readonly Coordinate[]): number {
  let total = 0;
  for (let i = 1; i < fixes.length; i += 1) {
    const prev = fixes[i - 1];
    const curr = fixes[i];
    if (prev !== undefined && curr !== undefined) {
      total += haversineMeters(prev, curr);
    }
  }
  return total;
}

/**
 * Drop fixes whose reported accuracy is worse than `maxAccuracyM`.
 * Fixes with no accuracy reading are kept: the OS gave us no reason to
 * distrust them. Default 50 m matches a typical running-track tolerance.
 */
export function filterByAccuracy(
  fixes: readonly GeoFix[],
  maxAccuracyM = 50
): GeoFix[] {
  return fixes.filter(
    (fix) => fix.accuracy === undefined || fix.accuracy <= maxAccuracyM
  );
}

/** Elapsed time between the first and last fix, in seconds. */
export function durationSeconds(fixes: readonly GeoFix[]): number {
  const first = fixes[0];
  const last = fixes[fixes.length - 1];
  if (first === undefined || last === undefined) {
    return 0;
  }
  return Math.max(0, (last.timestampMs - first.timestampMs) / 1000);
}

/**
 * Average pace in minutes per kilometre. Returns null when there is no
 * usable distance or duration (avoids a divide-by-zero pace of Infinity).
 */
export function averagePaceMinPerKm(fixes: readonly GeoFix[]): number | null {
  const distanceKm = totalDistanceMeters(fixes) / 1000;
  const durationMin = durationSeconds(fixes) / 60;
  if (distanceKm <= 0 || durationMin <= 0) {
    return null;
  }
  return durationMin / distanceKm;
}
