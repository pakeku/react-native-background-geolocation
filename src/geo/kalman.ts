import type { TrackFix } from './recorder';

/**
 * Kalman smoothing for a stream of location fixes.
 *
 * Raw GPS jitter makes a standing user wander tens of meters and turns
 * a clean run into a scribble. This filter keeps a running estimate of
 * position in a local tangent plane (meters east/north of the first
 * fix) and blends every new fix into it, weighted by the fix's own
 * reported accuracy: precise fixes pull hard, sloppy fixes barely
 * nudge. Between fixes the estimate's uncertainty grows at a rate set
 * by how fast the device could plausibly be moving, so a moving user
 * is followed without runaway lag while a still user stays pinned.
 *
 * Pure TypeScript, no native code: the same smoothing serves Android
 * and iOS, and it is proven by unit tests like everything else in the
 * pure layer.
 */

export type KalmanSmootherOptions = {
  /**
   * How fast the true position can change, in meters per second. The
   * estimate's uncertainty grows by this much per second between fixes,
   * which is what lets the filter follow a runner yet hold a standing
   * user still. Default 3 (a brisk run).
   */
  processNoiseMetersPerSecond?: number;
};

const METERS_PER_DEG_LAT = 111_320;
const MIN_ACCURACY_METERS = 1;

function metersPerDegLng(latitude: number): number {
  return METERS_PER_DEG_LAT * Math.cos((latitude * Math.PI) / 180);
}

export class KalmanSmoother {
  private readonly processNoise: number;
  private originLat = 0;
  private originLng = 0;
  private east = 0;
  private north = 0;
  private variance = 0;
  private lastTimestamp: number | null = null;

  constructor(options: KalmanSmootherOptions = {}) {
    this.processNoise = options.processNoiseMetersPerSecond ?? 3;
  }

  /** Forget the estimate; the next fix starts a new track. */
  reset(): void {
    this.lastTimestamp = null;
    this.variance = 0;
    this.east = 0;
    this.north = 0;
  }

  /**
   * Blend one fix into the estimate and return the smoothed fix. All
   * fields other than latitude, longitude, and accuracy pass through
   * untouched; the returned accuracy is the estimate's own uncertainty,
   * which tightens as fixes accumulate.
   */
  process(fix: TrackFix): TrackFix {
    const accuracy = Number.isFinite(fix.accuracy)
      ? Math.max(fix.accuracy, MIN_ACCURACY_METERS)
      : 100;

    if (this.lastTimestamp === null) {
      this.originLat = fix.latitude;
      this.originLng = fix.longitude;
      this.east = 0;
      this.north = 0;
      this.variance = accuracy * accuracy;
      this.lastTimestamp = fix.timestamp;
      return { ...fix };
    }

    const dtSeconds = Math.max(0, (fix.timestamp - this.lastTimestamp) / 1000);
    this.lastTimestamp = Math.max(this.lastTimestamp, fix.timestamp);

    // Predict: position holds, uncertainty grows with elapsed time.
    this.variance +=
      dtSeconds * dtSeconds * this.processNoise * this.processNoise;

    // The fix in tangent-plane meters relative to the origin.
    const measuredEast =
      (fix.longitude - this.originLng) * metersPerDegLng(this.originLat);
    const measuredNorth = (fix.latitude - this.originLat) * METERS_PER_DEG_LAT;

    // Update: gain weighs the estimate against the fix's accuracy.
    const measurementVariance = accuracy * accuracy;
    const gain = this.variance / (this.variance + measurementVariance);
    this.east += gain * (measuredEast - this.east);
    this.north += gain * (measuredNorth - this.north);
    this.variance = (1 - gain) * this.variance;

    return {
      ...fix,
      latitude: this.originLat + this.north / METERS_PER_DEG_LAT,
      longitude: this.originLng + this.east / metersPerDegLng(this.originLat),
      accuracy: Math.max(Math.sqrt(this.variance), MIN_ACCURACY_METERS),
    };
  }
}
