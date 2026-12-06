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
};

export const DEFAULT_FILTER_OPTIONS: FilterOptions = {
  maxAccuracyMeters: 50,
  minDistanceMeters: 5,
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
    hasAcceptableAccuracy(fix, options) &&
    isChronological(fix, last) &&
    isFarEnough(fix, last, options)
  );
}
