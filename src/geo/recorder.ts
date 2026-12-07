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

/**
 * One continuous stretch of a track, bounded by pauses. When the recorder
 * stays stopped for at least `pauseThresholdMs`, the current segment is
 * closed at the last moving fix and the next moving fix opens a new one.
 * The pause itself belongs to no segment.
 */
export type TrackSegment = {
  /** Timestamp of the segment's first fix. */
  startTimestamp: number;
  /** Timestamp of the segment's last fix. */
  endTimestamp: number;
  /** endTimestamp - startTimestamp, in milliseconds. */
  durationMs: number;
  /** Distance covered inside the segment, in meters. */
  distanceMeters: number;
  /** Time spent moving inside the segment, in milliseconds. */
  movingMs: number;
  /** Accepted fixes in the segment. */
  fixCount: number;
};

/** Everything an app needs to render a finished (or live) activity. */
export type TripSummary = {
  distanceMeters: number;
  elapsedMs: number;
  movingMs: number;
  stoppedMs: number;
  /** Sum of positive altitude changes, in meters. Descents are ignored. */
  elevationGainMeters: number;
  /** Moving-time pace, seconds per kilometer. 0 when undefined. */
  averagePaceSecondsPerKm: number;
  fixCount: number;
  segmentCount: number;
  segments: TrackSegment[];
  splits: Split[];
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
  /**
   * A stop lasting at least this long ends the current segment; the next
   * moving fix starts a new one. Default 180000 (3 minutes).
   */
  pauseThresholdMs?: number;
};

const DEFAULT_SPLIT_LENGTH = 1000;
const DEFAULT_STOP_SPEED = 0.5;
const DEFAULT_PAUSE_THRESHOLD_MS = 180_000;

type SegmentAccumulators = {
  fixCount: number;
  distanceMeters: number;
  movingMs: number;
  startTimestamp: number;
  lastTimestamp: number;
};

export class TrackRecorder {
  private readonly filterOptions: FilterOptions;
  private readonly splitLengthMeters: number;
  private readonly stopSpeedThresholdMps: number;
  private readonly pauseThresholdMs: number;

  private fixes: TrackFix[] = [];
  private _distanceMeters = 0;
  private _movingMs = 0;
  private _elapsedMs = 0;
  private _elevationGainMeters = 0;
  private _splits: Split[] = [];
  private distanceAtSplitStart = 0;
  private timeAtSplitStart = 0;

  private completedSegments: TrackSegment[] = [];
  private segment: SegmentAccumulators | null = null;
  /** Stopped time accumulated in the current, not-yet-a-pause stop. */
  private stopEpisodeMs = 0;
  /**
   * Segment state captured when the current stop began. If the stop turns
   * into a pause, the segment is closed from this snapshot, so the stopped
   * fixes never join the segment they interrupted.
   */
  private stopSnapshot: SegmentAccumulators | null = null;

  constructor(options: RecorderOptions = {}) {
    this.filterOptions = options.filter ?? DEFAULT_FILTER_OPTIONS;
    this.splitLengthMeters = options.splitLengthMeters ?? DEFAULT_SPLIT_LENGTH;
    this.stopSpeedThresholdMps =
      options.stopSpeedThresholdMps ?? DEFAULT_STOP_SPEED;
    this.pauseThresholdMs =
      options.pauseThresholdMs ?? DEFAULT_PAUSE_THRESHOLD_MS;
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

      const altitudeDelta = fix.altitude - last.altitude;
      if (altitudeDelta > 0) {
        this._elevationGainMeters += altitudeDelta;
      }

      const impliedSpeed =
        segmentMs > 0 ? segmentMeters / (segmentMs / 1000) : 0;
      const reportedSpeed = fix.speed >= 0 ? fix.speed : impliedSpeed;
      const pairMoving = reportedSpeed >= this.stopSpeedThresholdMps;
      // Sparse-fix pause: the engine emitted nothing while the user was
      // stopped (stationary fixes are filtered out), so the pause shows up
      // as one long, barely-moving gap before a MOVING fix. (A stopped
      // pair, however long, belongs to the stop-episode accounting below,
      // never to this rule.)
      const isLongPauseGap =
        pairMoving &&
        segmentMs >= this.pauseThresholdMs &&
        impliedSpeed < this.stopSpeedThresholdMps;
      if (pairMoving && !isLongPauseGap) {
        this._movingMs += segmentMs;
      }

      this.recordSegmentPair(
        fix,
        segmentMeters,
        segmentMs,
        pairMoving,
        isLongPauseGap
      );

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
      this.segment = {
        fixCount: 1,
        distanceMeters: 0,
        movingMs: 0,
        startTimestamp: fix.timestamp,
        lastTimestamp: fix.timestamp,
      };
    }

    this.fixes.push(fix);
    return true;
  }

  /**
   * Fold one accepted pair (previous fix -> this fix) into the segment
   * bookkeeping, closing and reopening segments around pauses.
   */
  private recordSegmentPair(
    fix: TrackFix,
    segmentMeters: number,
    segmentMs: number,
    pairMoving: boolean,
    isLongPauseGap: boolean
  ): void {
    if (!this.segment) {
      return;
    }

    if (isLongPauseGap) {
      // Close the segment at the last fix before the gap (the snapshot if
      // a stop episode was in progress, else the live accumulators) and
      // open a new segment at this fix.
      const closing = this.stopSnapshot ?? this.segment;
      this.completedSegments.push(toTrackSegment(closing));
      this.segment = {
        fixCount: 1,
        distanceMeters: 0,
        movingMs: 0,
        startTimestamp: fix.timestamp,
        lastTimestamp: fix.timestamp,
      };
      this.stopEpisodeMs = 0;
      this.stopSnapshot = null;
      return;
    }

    if (pairMoving) {
      if (
        this.stopSnapshot !== null &&
        this.stopEpisodeMs >= this.pauseThresholdMs
      ) {
        // The stop became a pause: close the segment where movement last
        // happened, and let this fix open a fresh segment. The bridging
        // distance (GPS drift at a standstill) counts toward the track
        // totals but belongs to neither segment.
        this.completedSegments.push(toTrackSegment(this.stopSnapshot));
        this.segment = {
          fixCount: 1,
          distanceMeters: 0,
          movingMs: 0,
          startTimestamp: fix.timestamp,
          lastTimestamp: fix.timestamp,
        };
      } else {
        this.segment.fixCount += 1;
        this.segment.distanceMeters += segmentMeters;
        this.segment.movingMs += segmentMs;
        this.segment.lastTimestamp = fix.timestamp;
      }
      this.stopEpisodeMs = 0;
      this.stopSnapshot = null;
      return;
    }

    // Stopped pair: tentatively part of the current segment, unless the
    // stop grows into a pause, in which case the snapshot taken here is
    // what gets closed.
    if (this.stopSnapshot === null) {
      this.stopSnapshot = { ...this.segment };
    }
    this.stopEpisodeMs += segmentMs;
    this.segment.fixCount += 1;
    this.segment.distanceMeters += segmentMeters;
    this.segment.lastTimestamp = fix.timestamp;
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

  /** Total climbing, in meters: positive altitude changes only. */
  get elevationGainMeters(): number {
    return this._elevationGainMeters;
  }

  /**
   * All segments, finished ones plus the one still in progress. When the
   * recorder is sitting in a pause that has passed the threshold, the
   * interrupted segment is already shown closed at its last moving fix.
   */
  get segments(): TrackSegment[] {
    const visible = [...this.completedSegments];
    if (
      this.stopSnapshot !== null &&
      this.stopEpisodeMs >= this.pauseThresholdMs
    ) {
      visible.push(toTrackSegment(this.stopSnapshot));
    } else if (this.segment !== null && this.segment.fixCount > 0) {
      visible.push(toTrackSegment(this.segment));
    }
    return visible;
  }

  /** One-call snapshot of the whole track, for rendering an activity. */
  summary(): TripSummary {
    const segments = this.segments;
    return {
      distanceMeters: this._distanceMeters,
      elapsedMs: this._elapsedMs,
      movingMs: this._movingMs,
      stoppedMs: this.stoppedMs,
      elevationGainMeters: this._elevationGainMeters,
      averagePaceSecondsPerKm: this.averagePaceSecondsPerKm,
      fixCount: this.fixes.length,
      segmentCount: segments.length,
      segments,
      splits: this.splits,
    };
  }

  /**
   * Serialize the track to a JSON string an app can persist (file,
   * AsyncStorage, MMKV) so a session survives the app being killed.
   * The snapshot carries the accepted fixes and the recorder options;
   * restoring replays the fixes, which reproduces every accumulator
   * exactly because fix acceptance is deterministic.
   */
  serialize(): string {
    return JSON.stringify({
      version: 1,
      options: {
        filter: this.filterOptions,
        splitLengthMeters: this.splitLengthMeters,
        stopSpeedThresholdMps: this.stopSpeedThresholdMps,
        pauseThresholdMs: this.pauseThresholdMs,
      },
      fixes: this.fixes,
    });
  }

  /**
   * Rebuild a recorder from a `serialize()` snapshot. Throws on
   * malformed input: a corrupt snapshot must fail loudly at restore
   * time, never silently zero out somebody's run.
   */
  static restore(serialized: string): TrackRecorder {
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch {
      throw new Error('TrackRecorder.restore: snapshot is not valid JSON');
    }
    const data = parsed as {
      version?: number;
      options?: RecorderOptions;
      fixes?: TrackFix[];
    } | null;
    if (
      data === null ||
      typeof data !== 'object' ||
      data.version !== 1 ||
      !Array.isArray(data.fixes)
    ) {
      throw new Error(
        'TrackRecorder.restore: unsupported or malformed snapshot'
      );
    }
    const recorder = new TrackRecorder(data.options ?? {});
    for (const fix of data.fixes) {
      recorder.addFix(fix);
    }
    return recorder;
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
    this._elevationGainMeters = 0;
    this._splits = [];
    this.distanceAtSplitStart = 0;
    this.timeAtSplitStart = 0;
    this.completedSegments = [];
    this.segment = null;
    this.stopEpisodeMs = 0;
    this.stopSnapshot = null;
  }
}

function toTrackSegment(acc: SegmentAccumulators): TrackSegment {
  return {
    startTimestamp: acc.startTimestamp,
    endTimestamp: acc.lastTimestamp,
    durationMs: acc.lastTimestamp - acc.startTimestamp,
    distanceMeters: acc.distanceMeters,
    movingMs: acc.movingMs,
    fixCount: acc.fixCount,
  };
}
