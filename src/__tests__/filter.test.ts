import {
  shouldAcceptFix,
  hasAcceptableAccuracy,
  isChronological,
  isFarEnough,
  DEFAULT_FILTER_OPTIONS,
  type FixLike,
} from '../geo/filter';

const base: FixLike = {
  latitude: 42.3551,
  longitude: -71.0656,
  accuracy: 10,
  timestamp: 1_000_000,
};

describe('hasAcceptableAccuracy', () => {
  it('accepts a precise fix', () => {
    expect(hasAcceptableAccuracy(base, DEFAULT_FILTER_OPTIONS)).toBe(true);
  });

  it('rejects a sloppy fix', () => {
    expect(
      hasAcceptableAccuracy({ ...base, accuracy: 500 }, DEFAULT_FILTER_OPTIONS)
    ).toBe(false);
  });

  it('rejects a negative (invalid) accuracy', () => {
    expect(
      hasAcceptableAccuracy({ ...base, accuracy: -1 }, DEFAULT_FILTER_OPTIONS)
    ).toBe(false);
  });
});

describe('isChronological', () => {
  it('accepts the first fix and later fixes', () => {
    expect(isChronological(base, undefined)).toBe(true);
    expect(isChronological({ ...base, timestamp: 2_000_000 }, base)).toBe(true);
  });

  it('rejects out-of-order and duplicate timestamps', () => {
    expect(isChronological({ ...base, timestamp: 500 }, base)).toBe(false);
    expect(isChronological(base, base)).toBe(false);
  });
});

describe('isFarEnough', () => {
  it('accepts the first fix', () => {
    expect(isFarEnough(base, undefined, DEFAULT_FILTER_OPTIONS)).toBe(true);
  });

  it('rejects GPS jitter around the same spot', () => {
    const jitter = { ...base, latitude: 42.35511, timestamp: 2_000_000 };
    expect(isFarEnough(jitter, base, DEFAULT_FILTER_OPTIONS)).toBe(false);
  });

  it('accepts real movement', () => {
    const moved = { ...base, latitude: 42.36, timestamp: 2_000_000 };
    expect(isFarEnough(moved, base, DEFAULT_FILTER_OPTIONS)).toBe(true);
  });
});

describe('shouldAcceptFix', () => {
  it('accepts a good, fresh, moved fix', () => {
    const next = { ...base, latitude: 42.36, timestamp: 2_000_000 };
    expect(shouldAcceptFix(next, base)).toBe(true);
  });

  it('rejects when any single rule fails', () => {
    const badAccuracy = {
      ...base,
      latitude: 42.36,
      accuracy: 999,
      timestamp: 2_000_000,
    };
    const stale = { ...base, latitude: 42.36, timestamp: 500 };
    const jitter = { ...base, latitude: 42.35511, timestamp: 2_000_000 };
    expect(shouldAcceptFix(badAccuracy, base)).toBe(false);
    expect(shouldAcceptFix(stale, base)).toBe(false);
    expect(shouldAcceptFix(jitter, base)).toBe(false);
  });
});
