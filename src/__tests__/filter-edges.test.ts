/**
 * Filter edge cases: the boundary values and degenerate inputs the
 * happy-path tests do not reach. GPS data lives at these edges.
 */
import {
  hasAcceptableAccuracy,
  isChronological,
  isFarEnough,
  shouldAcceptFix,
  DEFAULT_FILTER_OPTIONS,
  type FixLike,
} from '../geo/filter';

const base: FixLike = {
  latitude: 42.3601,
  longitude: -71.0589,
  accuracy: 5,
  timestamp: 1_000_000,
};

// 1 degree of latitude is ~111,195 m with this library's earth radius,
// so 0.000045 deg is ~5.0 m and 0.000044 deg is ~4.9 m.
const stepMeters = (deg: number): FixLike => ({
  ...base,
  latitude: base.latitude + deg,
  timestamp: base.timestamp + 10_000,
});

describe('accuracy boundaries', () => {
  it('accepts accuracy exactly at the max', () => {
    expect(
      hasAcceptableAccuracy({ ...base, accuracy: 50 }, DEFAULT_FILTER_OPTIONS)
    ).toBe(true);
  });

  it('rejects accuracy a hair over the max', () => {
    expect(
      hasAcceptableAccuracy(
        { ...base, accuracy: 50.01 },
        DEFAULT_FILTER_OPTIONS
      )
    ).toBe(false);
  });

  it('accepts a perfect zero-accuracy fix', () => {
    expect(
      hasAcceptableAccuracy({ ...base, accuracy: 0 }, DEFAULT_FILTER_OPTIONS)
    ).toBe(true);
  });

  it('rejects NaN accuracy (a broken fix, not a precise one)', () => {
    expect(
      hasAcceptableAccuracy(
        { ...base, accuracy: Number.NaN },
        DEFAULT_FILTER_OPTIONS
      )
    ).toBe(false);
  });

  it('with maxAccuracyMeters 0, only perfect fixes pass', () => {
    const strict = { maxAccuracyMeters: 0, minDistanceMeters: 5 };
    expect(hasAcceptableAccuracy({ ...base, accuracy: 0 }, strict)).toBe(true);
    expect(hasAcceptableAccuracy({ ...base, accuracy: 0.5 }, strict)).toBe(
      false
    );
  });
});

describe('distance boundaries', () => {
  it('accepts a step just over the minimum distance', () => {
    expect(
      isFarEnough(stepMeters(0.000045), base, DEFAULT_FILTER_OPTIONS)
    ).toBe(true);
  });

  it('rejects a step just under the minimum distance', () => {
    expect(
      isFarEnough(stepMeters(0.000044), base, DEFAULT_FILTER_OPTIONS)
    ).toBe(false);
  });

  it('with minDistanceMeters 0, a stationary fix is far enough', () => {
    const dense = { maxAccuracyMeters: 50, minDistanceMeters: 0 };
    const sameSpot: FixLike = { ...base, timestamp: base.timestamp + 30_000 };
    expect(isFarEnough(sameSpot, base, dense)).toBe(true);
    expect(shouldAcceptFix(sameSpot, base, dense)).toBe(true);
  });
});

describe('combined rules at the edges', () => {
  it('rejects a precise, moved fix whose timestamp only ties the last one', () => {
    const tied: FixLike = { ...stepMeters(0.001), timestamp: base.timestamp };
    expect(isChronological(tied, base)).toBe(false);
    expect(shouldAcceptFix(tied, base)).toBe(false);
  });

  it('accepts the very first fix even with mediocre accuracy', () => {
    expect(shouldAcceptFix({ ...base, accuracy: 49 }, undefined)).toBe(true);
  });

  it('rejects the very first fix when its accuracy is hopeless', () => {
    expect(shouldAcceptFix({ ...base, accuracy: 500 }, undefined)).toBe(false);
  });
});
