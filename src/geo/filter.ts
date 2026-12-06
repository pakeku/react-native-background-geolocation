import { haversineMeters, type Coordinate } from '../location';

/**
 * Fix acceptance rules. Raw GPS is noisy: fixes arrive with poor accuracy,
 * out of order, or jittering around a point while the device stands still.
 * A fix is only worth recording when it passes every rule below.
 */

export type FilterOptions = {
  /** Fixes with accuracy worse (larger) than this, in meters, are dropped. */
  maxAccuracyMeters: number;
  /** Fixes closer than this to the last accepted fix, in meters, are dropped. */
  minDistanceMeters: number;
  /**
   * Fixes implying a faster speed than this from the last accepted fix
   * are teleports (GPS glitches), not movement, and are dropped. When
   * omitted, the default of 60 m/s applies: far above any human
   * locomotion. Optional because consumers routinely pass partial
   * option objects; every rule falls back to its documented default.
   */
  maxSpeedMetersPerSecond?: number;
};

export const DEFAULT_FILTER_OPTIONS: FilterOptions = {
  maxAccuracyMeters: 50,
  minDistanceMeters: 5,
  maxSpeedMetersPerSecond: 60,
};

export type FixLike = Coordinate & {
  accuracy: number;
  timestamp: number;
};

/** True when the fix's own reported accuracy is good enough to trust. */
export function hasAcceptableAccuracy(
  fix: FixLike,
  options: FilterOptions
): boolean {
  return fix.accuracy >= 0 && fix.accuracy <= options.maxAccuracyMeters;
}

/** True when the coordinates are finite and within legal ranges. */
export function isValidCoordinate(fix: FixLike): boolean {
  return (
    Number.isFinite(fix.latitude) &&
    Number.isFinite(fix.longitude) &&
    Math.abs(fix.latitude) <= 90 &&
    Math.abs(fix.longitude) <= 180
  );
}

/**
 * True when reaching this fix from the last accepted one does not
 * require moving faster than the configured maximum. A GPS glitch can
 * report a position kilometers away for one fix; without this rule the
 * track would absorb the whole out-and-back as distance.
 */
export function isPlausibleSpeed(
  fix: FixLike,
  last: FixLike | undefined,
  options: FilterOptions
): boolean {
  if (!last) {
    return true;
  }
  const distance = haversineMeters(last, fix);
  const elapsedSeconds = (fix.timestamp - last.timestamp) / 1000;
  if (elapsedSeconds <= 0) {
    return distance === 0;
  }
  const maxSpeed =
    options.maxSpeedMetersPerSecond ??
    DEFAULT_FILTER_OPTIONS.maxSpeedMetersPerSecond ??
    60;
  return distance / elapsedSeconds <= maxSpeed;
}

/** True when the fix is newer than the last accepted one (no time travel). */
export function isChronological(fix: FixLike, last?: FixLike): boolean {
  return !last || fix.timestamp > last.timestamp;
}

/** True when the fix moved far enough from the last accepted fix to matter. */
export function isFarEnough(
  fix: FixLike,
  last: FixLike | undefined,
  options: FilterOptions
): boolean {
  if (!last) {
    return true;
  }
  return haversineMeters(last, fix) >= options.minDistanceMeters;
}

/** All rules combined: should this fix be recorded? */
export function shouldAcceptFix(
  fix: FixLike,
  last: FixLike | undefined,
  options: FilterOptions = DEFAULT_FILTER_OPTIONS
): boolean {
  return (
    isValidCoordinate(fix) &&
    hasAcceptableAccuracy(fix, options) &&
    isChronological(fix, last) &&
    isPlausibleSpeed(fix, last, options) &&
    isFarEnough(fix, last, options)
  );
}
