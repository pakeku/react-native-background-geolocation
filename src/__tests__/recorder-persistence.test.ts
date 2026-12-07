import { TrackRecorder, type TrackFix } from '../geo/recorder';

function fix(
  latitude: number,
  longitude: number,
  timestamp: number,
  speed = 3,
  altitude = 10
): TrackFix {
  return { latitude, longitude, accuracy: 5, altitude, speed, timestamp };
}

/** A short run east, ~11 m per fix, one fix per second. */
function buildRun(recorder: TrackRecorder, count = 30): void {
  for (let i = 0; i < count; i++) {
    recorder.addFix(fix(42.3701 + i * 0.0001, -71.0389, 1_000 + i * 1_000));
  }
}

describe('TrackRecorder persistence', () => {
  it('restores an identical summary from a serialized snapshot', () => {
    const recorder = new TrackRecorder();
    buildRun(recorder);
    const before = recorder.summary();

    const restored = TrackRecorder.restore(recorder.serialize());
    expect(restored.summary()).toEqual(before);
    expect(restored.points).toEqual(recorder.points);
  });

  it('continues accumulating after restore instead of starting over', () => {
    const recorder = new TrackRecorder();
    buildRun(recorder);
    const distanceBefore = recorder.distanceMeters;

    const restored = TrackRecorder.restore(recorder.serialize());
    for (let i = 30; i < 40; i++) {
      restored.addFix(fix(42.3701 + i * 0.0001, -71.0389, 1_000 + i * 1_000));
    }
    expect(restored.distanceMeters).toBeGreaterThan(distanceBefore);
    expect(restored.summary().fixCount).toBe(40);
  });

  it('preserves recorder options through the round trip', () => {
    const recorder = new TrackRecorder({ splitLengthMeters: 100 });
    buildRun(recorder, 60);
    expect(recorder.splits.length).toBeGreaterThan(0);

    const restored = TrackRecorder.restore(recorder.serialize());
    expect(restored.splits).toEqual(recorder.splits);
    expect(restored.summary()).toEqual(recorder.summary());
  });

  it('restores an empty recorder', () => {
    const restored = TrackRecorder.restore(new TrackRecorder().serialize());
    expect(restored.summary().fixCount).toBe(0);
    expect(restored.distanceMeters).toBe(0);
  });

  it('rejects malformed snapshots loudly', () => {
    expect(() => TrackRecorder.restore('not json')).toThrow();
    expect(() => TrackRecorder.restore('{"version":99,"fixes":[]}')).toThrow();
    expect(() => TrackRecorder.restore('{"version":1}')).toThrow();
    expect(() => TrackRecorder.restore('null')).toThrow();
  });
});
