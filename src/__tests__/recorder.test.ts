import { TrackRecorder, type TrackFix } from '../geo/recorder';

/**
 * A synthetic steady run: fixes every 10 seconds, each ~100 m further
 * north (0.0009 degrees of latitude is ~100 m), at a constant 10 m/s.
 */
function steadyRunFixes(count: number): TrackFix[] {
  const fixes: TrackFix[] = [];
  for (let i = 0; i < count; i++) {
    fixes.push({
      latitude: 42.3551 + i * 0.0009,
      longitude: -71.0656,
      accuracy: 8,
      altitude: 10,
      speed: 10,
      timestamp: 1_000_000 + i * 10_000,
    });
  }
  return fixes;
}

describe('TrackRecorder', () => {
  it('accumulates distance over accepted fixes', () => {
    const recorder = new TrackRecorder();
    for (const fix of steadyRunFixes(11)) {
      expect(recorder.addFix(fix)).toBe(true);
    }
    // 10 segments of ~100 m each.
    expect(recorder.distanceMeters).toBeGreaterThan(950);
    expect(recorder.distanceMeters).toBeLessThan(1050);
    expect(recorder.points).toHaveLength(11);
  });

  it('drops fixes that fail the filters', () => {
    const recorder = new TrackRecorder();
    const [first] = steadyRunFixes(1);
    expect(recorder.addFix(first!)).toBe(true);
    const sloppy: TrackFix = {
      latitude: 42.36,
      longitude: -71.0656,
      accuracy: 500,
      altitude: 10,
      speed: 3,
      timestamp: 2_000_000,
    };
    expect(recorder.addFix(sloppy)).toBe(false);
    expect(recorder.points).toHaveLength(1);
    expect(recorder.distanceMeters).toBe(0);
  });

  it('produces a per-kilometer split with sane pace', () => {
    const recorder = new TrackRecorder();
    for (const fix of steadyRunFixes(12)) {
      recorder.addFix(fix);
    }
    expect(recorder.splits).toHaveLength(1);
    const split = recorder.splits[0]!;
    expect(split.distanceMeters).toBeGreaterThan(1000);
    // 10 m/s is 100 seconds per kilometer.
    expect(split.paceSecondsPerKm).toBeGreaterThan(95);
    expect(split.paceSecondsPerKm).toBeLessThan(105);
  });

  it('separates moving time from stopped time', () => {
    const recorder = new TrackRecorder();
    const fixes = steadyRunFixes(6);
    for (const fix of fixes) {
      recorder.addFix(fix);
    }
    // Then stand still for 60 seconds: fixes at nearly the same place,
    // nudged just past the distance filter, reporting zero speed.
    const last = fixes[fixes.length - 1]!;
    for (let i = 1; i <= 3; i++) {
      recorder.addFix({
        latitude: last.latitude + i * 0.00006,
        longitude: last.longitude,
        accuracy: 8,
        altitude: 10,
        speed: 0,
        timestamp: last.timestamp + i * 20_000,
      });
    }
    expect(recorder.elapsedMs).toBeGreaterThan(recorder.movingMs);
    expect(recorder.stoppedMs).toBeGreaterThanOrEqual(60_000);
    expect(recorder.isStopped).toBe(true);
  });

  it('resets cleanly', () => {
    const recorder = new TrackRecorder();
    for (const fix of steadyRunFixes(5)) {
      recorder.addFix(fix);
    }
    recorder.reset();
    expect(recorder.points).toHaveLength(0);
    expect(recorder.distanceMeters).toBe(0);
    expect(recorder.splits).toHaveLength(0);
  });
});
