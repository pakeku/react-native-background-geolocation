// First Jest tests for @nobody-os/react-native-background-geolocation.
// Run with `yarn test` once jest + @types/jest are added (see
// docs/airport-session.md). Pure functions only: no phone, no emulator.

import {
  averagePaceMinPerKm,
  durationSeconds,
  filterByAccuracy,
  haversineMeters,
  totalDistanceMeters,
  type GeoFix,
} from '../location';

function fix(
  latitude: number,
  longitude: number,
  timestampMs = 0,
  accuracy?: number
): GeoFix {
  return accuracy === undefined
    ? { latitude, longitude, timestampMs }
    : { latitude, longitude, timestampMs, accuracy };
}

describe('haversineMeters', () => {
  it('is zero for the same point', () => {
    expect(haversineMeters(fix(43.65, -79.38), fix(43.65, -79.38))).toBe(0);
  });

  it('is about 111.2 km for one degree of latitude', () => {
    const d = haversineMeters(fix(0, 0), fix(1, 0));
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it('is about 111.2 km for one degree of longitude at the equator', () => {
    const d = haversineMeters(fix(0, 0), fix(0, 1));
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });
});

describe('totalDistanceMeters', () => {
  it('sums consecutive segments', () => {
    const fixes = [fix(0, 0), fix(0, 0.001), fix(0, 0.002)];
    const one = haversineMeters(fixes[0] as GeoFix, fixes[1] as GeoFix);
    expect(totalDistanceMeters(fixes)).toBeCloseTo(one * 2, 6);
  });

  it('is zero for fewer than two fixes', () => {
    expect(totalDistanceMeters([])).toBe(0);
    expect(totalDistanceMeters([fix(0, 0)])).toBe(0);
  });
});

describe('filterByAccuracy', () => {
  it('drops fixes worse than the threshold and keeps the rest', () => {
    const fixes = [fix(0, 0, 0, 10), fix(0, 0, 0, 100), fix(0, 0, 0, 50)];
    expect(filterByAccuracy(fixes, 50)).toHaveLength(2);
  });

  it('keeps fixes with no accuracy reading', () => {
    expect(filterByAccuracy([fix(0, 0)])).toHaveLength(1);
  });
});

describe('durationSeconds and averagePaceMinPerKm', () => {
  it('measures elapsed time between first and last fix', () => {
    expect(durationSeconds([fix(0, 0, 1000), fix(0, 0, 61_000)])).toBe(60);
  });

  it('returns null pace with no distance or no duration', () => {
    expect(averagePaceMinPerKm([])).toBeNull();
    expect(averagePaceMinPerKm([fix(0, 0, 0), fix(0, 0, 60_000)])).toBeNull();
  });

  it('computes a 6:00 min/km pace for 1 km in 6 minutes', () => {
    // 0.0089932 degrees of latitude is ~1,000 m.
    const fixes = [fix(0, 0, 0), fix(0.0089932, 0, 360_000)];
    const pace = averagePaceMinPerKm(fixes);
    expect(pace).not.toBeNull();
    expect(pace as number).toBeGreaterThan(5.9);
    expect(pace as number).toBeLessThan(6.1);
  });
});
