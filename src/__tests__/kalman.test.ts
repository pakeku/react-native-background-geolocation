import { KalmanSmoother } from '../geo/kalman';
import { haversineMeters } from '../location';
import type { TrackFix } from '../geo/recorder';

function fix(
  latitude: number,
  longitude: number,
  accuracy: number,
  timestamp: number,
  extra: Partial<TrackFix> = {}
): TrackFix {
  return {
    latitude,
    longitude,
    accuracy,
    altitude: 0,
    speed: 0,
    timestamp,
    ...extra,
  };
}

// A point in East Boston and helpers to move in meters from it.
const ORIGIN = { latitude: 42.3701, longitude: -71.0389 };
const METERS_PER_DEG_LAT = 111_320;
const metersPerDegLng = (lat: number) =>
  METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

function offset(
  origin: typeof ORIGIN,
  eastMeters: number,
  northMeters: number
): typeof ORIGIN {
  return {
    latitude: origin.latitude + northMeters / METERS_PER_DEG_LAT,
    longitude: origin.longitude + eastMeters / metersPerDegLng(origin.latitude),
  };
}

// Deterministic pseudo-jitter so the tests never flake.
function jitter(i: number, radius: number): { east: number; north: number } {
  const angle = (i * 2.399963) % (Math.PI * 2); // golden angle spread
  const r = radius * (0.4 + (0.6 * ((i * 37) % 10)) / 10);
  return { east: Math.cos(angle) * r, north: Math.sin(angle) * r };
}

describe('KalmanSmoother', () => {
  it('passes the first fix through at its own position', () => {
    const smoother = new KalmanSmoother();
    const out = smoother.process(
      fix(ORIGIN.latitude, ORIGIN.longitude, 8, 1_000)
    );
    expect(out.latitude).toBeCloseTo(ORIGIN.latitude, 7);
    expect(out.longitude).toBeCloseTo(ORIGIN.longitude, 7);
    expect(out.accuracy).toBeCloseTo(8, 5);
  });

  it('crushes stationary GPS jitter', () => {
    const smoother = new KalmanSmoother();
    let maxRawError = 0;
    let maxSmoothedError = 0;
    let lastOut: TrackFix | null = null;
    for (let i = 0; i < 30; i++) {
      const j = jitter(i, 15);
      const p = offset(ORIGIN, j.east, j.north);
      const raw = fix(p.latitude, p.longitude, 10, 1_000 + i * 1_000);
      maxRawError = Math.max(maxRawError, haversineMeters(raw, ORIGIN));
      lastOut = smoother.process(raw);
      maxSmoothedError = Math.max(
        maxSmoothedError,
        haversineMeters(lastOut, ORIGIN)
      );
    }
    // Raw fixes wander the full jitter radius; the smoothed track must
    // sit far tighter, and the settled estimate must be near the truth.
    expect(maxRawError).toBeGreaterThan(10);
    expect(maxSmoothedError).toBeLessThan(maxRawError * 0.6);
    expect(haversineMeters(lastOut!, ORIGIN)).toBeLessThan(5);
    // The estimate also reports a tighter accuracy than any single fix.
    expect(lastOut!.accuracy).toBeLessThan(10);
  });

  it('follows real movement without runaway lag', () => {
    const smoother = new KalmanSmoother();
    // Walk east at 3 m/s for 30 seconds, fixes every second.
    let out: TrackFix | null = null;
    for (let i = 0; i <= 30; i++) {
      const p = offset(ORIGIN, 3 * i, 0);
      out = smoother.process(
        fix(p.latitude, p.longitude, 5, 1_000 + i * 1_000)
      );
    }
    const truth = offset(ORIGIN, 90, 0);
    expect(haversineMeters(out!, truth)).toBeLessThan(10);
  });

  it('trusts a precise fix more than a sloppy one', () => {
    const settle = (smoother: KalmanSmoother) => {
      for (let i = 0; i < 15; i++) {
        smoother.process(
          fix(ORIGIN.latitude, ORIGIN.longitude, 5, 1_000 + i * 1_000)
        );
      }
    };
    const wild = offset(ORIGIN, 60, 0);

    const sloppy = new KalmanSmoother();
    settle(sloppy);
    const afterSloppy = sloppy.process(
      fix(wild.latitude, wild.longitude, 200, 20_000)
    );
    const sloppyMove = haversineMeters(afterSloppy, ORIGIN);

    const precise = new KalmanSmoother();
    settle(precise);
    const afterPrecise = precise.process(
      fix(wild.latitude, wild.longitude, 3, 20_000)
    );
    const preciseMove = haversineMeters(afterPrecise, ORIGIN);

    expect(sloppyMove).toBeLessThan(5);
    expect(preciseMove).toBeGreaterThan(sloppyMove * 3);
  });

  it('survives equal and out-of-order timestamps', () => {
    const smoother = new KalmanSmoother();
    smoother.process(fix(ORIGIN.latitude, ORIGIN.longitude, 5, 5_000));
    const sameTime = smoother.process(
      fix(ORIGIN.latitude, ORIGIN.longitude, 5, 5_000)
    );
    expect(Number.isFinite(sameTime.latitude)).toBe(true);
    expect(Number.isFinite(sameTime.longitude)).toBe(true);
    const earlier = smoother.process(
      fix(ORIGIN.latitude, ORIGIN.longitude, 5, 4_000)
    );
    expect(Number.isFinite(earlier.latitude)).toBe(true);
  });

  it('preserves the fix fields it does not smooth', () => {
    const smoother = new KalmanSmoother();
    const out = smoother.process(
      fix(ORIGIN.latitude, ORIGIN.longitude, 6, 9_000, {
        speed: 3.2,
        altitude: 12,
      })
    );
    expect(out.speed).toBe(3.2);
    expect(out.altitude).toBe(12);
    expect(out.timestamp).toBe(9_000);
  });

  it('reset makes the next fix a fresh start', () => {
    const smoother = new KalmanSmoother();
    for (let i = 0; i < 10; i++) {
      smoother.process(
        fix(ORIGIN.latitude, ORIGIN.longitude, 5, 1_000 + i * 1_000)
      );
    }
    smoother.reset();
    const far = offset(ORIGIN, 500, 0);
    const out = smoother.process(fix(far.latitude, far.longitude, 7, 99_000));
    expect(haversineMeters(out, far)).toBeLessThan(0.5);
    expect(out.accuracy).toBeCloseTo(7, 5);
  });
});
