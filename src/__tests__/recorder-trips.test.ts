// Trip intelligence tests for TrackRecorder: elevation gain, pause-based
// segmentation, and the one-call summary() an app renders on screen.
import { TrackRecorder, type TrackFix } from '../geo/recorder';

const BASE = { latitude: 42.3601, longitude: -71.0589 };
// ~100 m east per step at this latitude.
const STEP_LNG = 0.001215;

/**
 * A recorder fed the way a time-interval native engine feeds it: fixes
 * keep arriving while stationary, so the min-distance filter is off.
 * (With the default 5 m filter, stationary fixes are dropped instead and
 * a pause appears as one long gap — covered by the sparse test below.)
 */
function denseRecorder(options: { pauseThresholdMs?: number } = {}) {
  return new TrackRecorder({
    filter: { maxAccuracyMeters: 50, minDistanceMeters: 0 },
    ...options,
  });
}

function fix(
  step: number,
  timestamp: number,
  overrides: Partial<TrackFix> = {}
): TrackFix {
  return {
    latitude: BASE.latitude,
    longitude: BASE.longitude + step * STEP_LNG,
    accuracy: 5,
    altitude: 10,
    speed: 3,
    timestamp,
    ...overrides,
  };
}

/** Five moving fixes, 10 s apart, ~100 m each step: ~400 m in 40 s. */
function movingRun(
  recorder: TrackRecorder,
  startStep: number,
  startTs: number
) {
  for (let i = 0; i < 5; i += 1) {
    recorder.addFix(fix(startStep + i, startTs + i * 10_000));
  }
}

/** Stopped fixes at one spot, every 30 s, for the given total span. */
function stoppedSpan(
  recorder: TrackRecorder,
  step: number,
  startTs: number,
  spanMs: number
) {
  for (let t = 0; t <= spanMs; t += 30_000) {
    recorder.addFix(fix(step, startTs + t, { speed: 0 }));
  }
}

describe('TrackRecorder elevation gain', () => {
  it('sums positive altitude deltas and ignores descents', () => {
    const recorder = new TrackRecorder();
    recorder.addFix(fix(0, 0, { altitude: 10 }));
    recorder.addFix(fix(1, 10_000, { altitude: 25 }));
    recorder.addFix(fix(2, 20_000, { altitude: 20 }));
    recorder.addFix(fix(3, 30_000, { altitude: 40 }));
    expect(recorder.elevationGainMeters).toBe(35);
  });

  it('stays zero on a flat track', () => {
    const recorder = new TrackRecorder();
    movingRun(recorder, 0, 0);
    expect(recorder.elevationGainMeters).toBe(0);
  });
});

describe('TrackRecorder pause segmentation', () => {
  it('splits the track into two segments after a pause past the threshold', () => {
    const recorder = denseRecorder();
    movingRun(recorder, 0, 0); // ends at ts 40_000, step 4
    stoppedSpan(recorder, 4, 70_000, 240_000); // 4 minutes stopped
    movingRun(recorder, 5, 340_000); // resumes

    const segments = recorder.segments;
    expect(segments).toHaveLength(2);
    expect(segments[0]?.fixCount).toBe(5);
    expect(segments[0]?.distanceMeters).toBeGreaterThan(350);
    expect(segments[0]?.distanceMeters).toBeLessThan(450);
    expect(segments[1]?.fixCount).toBe(5);
    // The pause itself belongs to no segment: segment durations must not
    // include the 4 stopped minutes.
    expect(segments[0]?.durationMs).toBe(40_000);
  });

  it('keeps one segment when the pause is shorter than the threshold', () => {
    const recorder = denseRecorder();
    movingRun(recorder, 0, 0);
    stoppedSpan(recorder, 4, 70_000, 60_000); // 1 minute stopped
    movingRun(recorder, 5, 160_000);
    expect(recorder.segments).toHaveLength(1);
  });

  it('respects a custom pause threshold', () => {
    const recorder = denseRecorder({ pauseThresholdMs: 30_000 });
    movingRun(recorder, 0, 0);
    stoppedSpan(recorder, 4, 70_000, 60_000);
    movingRun(recorder, 5, 160_000);
    expect(recorder.segments).toHaveLength(2);
  });

  it('closes the open segment at the last moving fix when the track ends mid-pause', () => {
    const recorder = denseRecorder();
    movingRun(recorder, 0, 0);
    stoppedSpan(recorder, 4, 70_000, 240_000);
    // No resumption: the summary should still report one finished segment
    // plus the pause counted as stopped time, not as a second segment.
    const summary = recorder.summary();
    expect(summary.segmentCount).toBe(1);
    expect(summary.segments[0]?.durationMs).toBe(40_000);
    expect(summary.stoppedMs).toBeGreaterThanOrEqual(240_000);
  });

  it('detects a pause from one long gap when stationary fixes were filtered out', () => {
    // Default filter: stationary fixes never reach the recorder, so the
    // pause appears as a single 5-minute, ~100 m gap between two fixes.
    const recorder = new TrackRecorder();
    movingRun(recorder, 0, 0); // ends at ts 40_000, step 4
    recorder.addFix(fix(5, 340_000)); // resumes 5 minutes later, ~100 m on

    const summary = recorder.summary();
    expect(summary.segmentCount).toBe(2);
    expect(summary.segments[0]?.durationMs).toBe(40_000);
    // The gap counts as stopped time, not moving time.
    expect(summary.stoppedMs).toBeGreaterThanOrEqual(290_000);
    expect(summary.movingMs).toBe(40_000);
  });
});

describe('TrackRecorder summary()', () => {
  it('aggregates totals, elevation, pace, and segments in one object', () => {
    const recorder = new TrackRecorder();
    recorder.addFix(fix(0, 0, { altitude: 0 }));
    recorder.addFix(fix(1, 10_000, { altitude: 30 }));
    recorder.addFix(fix(2, 20_000, { altitude: 30 }));
    recorder.addFix(fix(3, 30_000, { altitude: 30 }));
    recorder.addFix(fix(4, 40_000, { altitude: 30 }));

    const summary = recorder.summary();
    expect(summary.fixCount).toBe(5);
    expect(summary.distanceMeters).toBe(recorder.distanceMeters);
    expect(summary.movingMs).toBe(recorder.movingMs);
    expect(summary.elevationGainMeters).toBe(30);
    expect(summary.segmentCount).toBe(1);
    expect(summary.averagePaceSecondsPerKm).toBeGreaterThan(0);
    expect(summary.splits).toEqual(recorder.splits);
  });

  it('reset() clears elevation and segments', () => {
    const recorder = denseRecorder();
    movingRun(recorder, 0, 0);
    stoppedSpan(recorder, 4, 70_000, 240_000);
    movingRun(recorder, 5, 340_000);
    recorder.reset();
    expect(recorder.elevationGainMeters).toBe(0);
    expect(recorder.segments).toHaveLength(0);
    expect(recorder.summary().segmentCount).toBe(0);
  });
});
