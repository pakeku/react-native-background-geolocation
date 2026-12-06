import { haversineMeters } from '../location';
import {
  shouldAcceptFix,
  DEFAULT_FILTER_OPTIONS,
  type FilterOptions,
  type FixLike,
} from './filter';

/**
 * TrackRecorder ingests raw fixes and builds a clean track: total distance,
 * elapsed and moving time, per-kilometer (or per-mile) splits, and stop
 * detection. It is the "Strava brain" of the library, written as pure
 * TypeScript so it can be proven with unit tests and reused by any app
 * built on the native engine.
 */

export type TrackFix = FixLike & {
  altitude: number;
  speed: number;
};

export type Split = {
  /** Split length in meters (1000 unless a custom length was configured). */
  distanceMeters: number;
  /** Duration of this split in milliseconds. */
  durationMs: number;
  /** Average pace for the split, seconds per kilometer. */
  paceSecondsPerKm: number;
};

export type RecorderOptions = {
  filter?: FilterOptions;
  /** Length of each split in meters. Default 1000 (per-kilometer splits). */
  splitLengthMeters?: number;
  /**
   * A fix counts as "stopped" when its speed (or implied speed from the
   * previous fix) stays below this, in meters per second. Default 0.5.
   */
  stopSpeedThresholdMps?: number;
};

const DEFAULT_SPLIT_LENGTH = 1000;
const DEFAULT_STOP_SPEED = 0.5;

export class TrackRecorder {
  private readonly filterOptions: FilterOptions;
  private readonly splitLengthMeters: number;
  private readonly stopSpeedThresholdMps: number;

  private fixes: TrackFix[] = [];
  private _distanceMeters = 0;
  private _movingMs = 0;
  private _elapsedMs = 0;
  private _splits: Split[] = [];
  private distanceAtSplitStart = 0;
  private timeAtSplitStart = 0;

  constructor(options: RecorderOptions = {}) {
    this.filterOptions = options.filter ?? DEFAULT_FILTER_OPTIONS;
    this.splitLengthMeters = options.splitLengthMeters ?? DEFAULT_SPLIT_LENGTH;
    this.stopSpeedThresholdMps =
      options.stopSpeedThresholdMps ?? DEFAULT_STOP_SPEED;
  }

  /**
   * Offer a raw fix to the track. Returns true when the fix was accepted
   * and recorded, false when a filter rule dropped it.
   */
  addFix(fix: TrackFix): boolean {
    const last = this.fixes[this.fixes.length - 1];
    if (!shouldAcceptFix(fix, last, this.filterOptions)) {
      return false;
    }

    if (last) {
      const segmentMeters = haversineMeters(last, fix);
      const segmentMs = fix.timestamp - last.timestamp;
      this._distanceMeters += segmentMeters;
      this._elapsedMs += segmentMs;

      const impliedSpeed =
        segmentMs > 0 ? segmentMeters / (segmentMs / 1000) : 0;
      const reportedSpeed = fix.speed >= 0 ? fix.speed : impliedSpeed;
      if (reportedSpeed >= this.stopSpeedThresholdMps) {
        this._movingMs += segmentMs;
      }

      if (
        this._distanceMeters - this.distanceAtSplitStart >=
        this.splitLengthMeters
      ) {
        const splitDuration = fix.timestamp - this.timeAtSplitStart;
        const splitDistance = this._distanceMeters - this.distanceAtSplitStart;
        this._splits.push({
          distanceMeters: splitDistance,
          durationMs: splitDuration,
          paceSecondsPerKm:
            splitDistance > 0
              ? splitDuration / 1000 / (splitDistance / 1000)
              : 0,
        });
        this.distanceAtSplitStart = this._distanceMeters;
        this.timeAtSplitStart = fix.timestamp;
      }
    } else {
      this.timeAtSplitStart = fix.timestamp;
    }

    this.fixes.push(fix);
    return true;
  }

  /** Accepted fixes, in order. */
  get points(): TrackFix[] {
    return [...this.fixes];
  }

  get distanceMeters(): number {
    return this._distanceMeters;
  }

  /** Wall-clock time from first to last accepted fix, in milliseconds. */
  get elapsedMs(): number {
    return this._elapsedMs;
  }

  /** Time actually spent moving (stops excluded), in milliseconds. */
  get movingMs(): number {
    return this._movingMs;
  }

  /** Elapsed minus moving: time spent standing still, in milliseconds. */
  get stoppedMs(): number {
    return this._elapsedMs - this._movingMs;
  }

  /** True when the most recent movement looks like a stop. */
  get isStopped(): boolean {
    if (this.fixes.length < 2) {
      return true;
    }
    const last = this.fixes[this.fixes.length - 1];
    return last !== undefined && last.speed >= 0
      ? last.speed < this.stopSpeedThresholdMps
      : false;
  }

  /** Completed splits so far. */
  get splits(): Split[] {
    return [...this._splits];
  }

  /** Average pace over the whole track, seconds per kilometer. */
  get averagePaceSecondsPerKm(): number {
    if (this._distanceMeters === 0 || this._movingMs === 0) {
      return 0;
    }
    return this._movingMs / 1000 / (this._distanceMeters / 1000);
  }

  reset(): void {
    this.fixes = [];
    this._distanceMeters = 0;
    this._movingMs = 0;
    this._elapsedMs = 0;
    this._splits = [];
    this.distanceAtSplitStart = 0;
    this.timeAtSplitStart = 0;
  }
}
