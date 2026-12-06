/**
 * Teleport rejection (issue #14): raw GPS occasionally reports a fix
 * kilometers away and then snaps back. Without a plausibility rule the
 * recorder would add the whole out-and-back to the track distance.
 */
import {
  isPlausibleSpeed,
  isValidCoordinate,
  shouldAcceptFix,
  DEFAULT_FILTER_OPTIONS,
  type FixLike,
} from '../geo/filter';
import { TrackRecorder } from '../geo/recorder';

const base: FixLike = {
  latitude: 42.3601,
  longitude: -71.0589,
  accuracy: 5,
  timestamp: 1_000_000,
};

// Latitude steps: 0.00045 deg is ~50 m, 0.045 deg is ~5 km.
const step = (deg: number, msLater: number): FixLike => ({
  ...base,
  latitude: base.latitude + deg,
  timestamp: base.timestamp + msLater,
});

describe('isValidCoordinate', () => {
  it('accepts ordinary and boundary coordinates', () => {
    expect(isValidCoordinate(base)).toBe(true);
    expect(isValidCoordinate({ ...base, latitude: 90, longitude: 180 })).toBe(
      true
    );
    expect(isValidCoordinate({ ...base, latitude: -90, longitude: -180 })).toBe(
      true
    );
  });

  it('rejects out-of-range and non-finite coordinates', () => {
    expect(isValidCoordinate({ ...base, latitude: 90.01 })).toBe(false);
    expect(isValidCoordinate({ ...base, longitude: -180.5 })).toBe(false);
    expect(isValidCoordinate({ ...base, latitude: Number.NaN })).toBe(false);
    expect(
      isValidCoordinate({ ...base, longitude: Number.POSITIVE_INFINITY })
    ).toBe(false);
  });
});

describe('isPlausibleSpeed', () => {
  it('accepts the first fix and ordinary running speeds', () => {
    expect(isPlausibleSpeed(base, undefined, DEFAULT_FILTER_OPTIONS)).toBe(
      true
    );
    // ~50 m in 10 s: a 5 m/s run.
    expect(isPlausibleSpeed(step(0.00045, 10_000), base, DEFAULT_FILTER_OPTIONS)).toBe(
      true
    );
  });

  it('rejects a 5 km teleport 10 seconds later', () => {
    expect(isPlausibleSpeed(step(0.045, 10_000), base, DEFAULT_FILTER_OPTIONS)).toBe(
      false
    );
  });

  it('respects the configured maximum', () => {
    // ~150 m in 10 s is 15 m/s: fine for a car, not for a runner profile.
    const cycling = { ...DEFAULT_FILTER_OPTIONS, maxSpeedMetersPerSecond: 12 };
    expect(isPlausibleSpeed(step(0.00135, 10_000), base, cycling)).toBe(false);
    expect(isPlausibleSpeed(step(0.00135, 10_000), base, DEFAULT_FILTER_OPTIONS)).toBe(
      true
    );
  });

  it('rejects movement in zero elapsed time, accepts stillness', () => {
    expect(isPlausibleSpeed(step(0.00045, 0), base, DEFAULT_FILTER_OPTIONS)).toBe(
      false
    );
    expect(isPlausibleSpeed(step(0, 0), base, DEFAULT_FILTER_OPTIONS)).toBe(
      true
    );
  });
});

describe('shouldAcceptFix with teleports', () => {
  it('rejects a teleport even with perfect accuracy', () => {
    expect(shouldAcceptFix(step(0.045, 10_000), base)).toBe(false);
  });

  it('rejects a fix with invalid coordinates', () => {
    expect(
      shouldAcceptFix({ ...step(0.00045, 10_000), latitude: 123 }, undefined)
    ).toBe(false);
  });

  it('accepts the snap-back fix, judged against the last accepted one', () => {
    // The teleport never became "last", so the real next fix is compared
    // to the pre-teleport position: ~50 m in 20 s, entirely plausible.
    expect(shouldAcceptFix(step(0.0009, 20_000), base)).toBe(true);
  });
});

describe('TrackRecorder with a teleport in the stream', () => {
  it('keeps the out-and-back out of the distance', () => {
    const recorder = new TrackRecorder();
    const feed = (deg: number, msLater: number) =>
      recorder.addFix({ ...step(deg, msLater), altitude: 10, speed: 5 });
    expect(feed(0, 0)).toBe(true);
    expect(feed(0.00045, 10_000)).toBe(true); // +50 m
    expect(feed(0.045, 20_000)).toBe(false); // teleport, ~5 km away
    expect(feed(0.0009, 30_000)).toBe(true); // snap back, +50 m more
    const summary = recorder.summary();
    expect(summary.fixCount).toBe(3);
    expect(summary.distanceMeters).toBeGreaterThan(90);
    expect(summary.distanceMeters).toBeLessThan(110);
  });
});
