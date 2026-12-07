import {
  AdaptiveSampler,
  SamplerController,
  type MotionState,
  type SamplingProfile,
  type SamplerFix,
} from '../geo/sampling';

function fix(speed: number, timestamp: number, driftMeters = 0): SamplerFix {
  return {
    latitude: 42.3701 + driftMeters / 111_320,
    longitude: -71.0389,
    accuracy: 5,
    speed,
    timestamp,
  };
}

describe('SamplerController', () => {
  it('applies the first profile immediately, then stays quiet', () => {
    const applied: { profile: SamplingProfile; state: MotionState }[] = [];
    const controller = new SamplerController(new AdaptiveSampler(), (p, s) =>
      applied.push({ profile: p, state: s })
    );
    controller.addFix(fix(3, 1_000)); // running speed
    expect(applied).toHaveLength(1);
    expect(applied[0]!.state).toBe('running');

    controller.addFix(fix(3.2, 2_000));
    controller.addFix(fix(2.9, 3_000));
    expect(applied).toHaveLength(1);
  });

  it('applies the still profile once stillness is proven, once', () => {
    const applied: MotionState[] = [];
    const sampler = new AdaptiveSampler({ stillThresholdMs: 10_000 });
    const controller = new SamplerController(sampler, (_p, s) =>
      applied.push(s)
    );
    controller.addFix(fix(3, 1_000)); // running
    controller.addFix(fix(0, 2_000)); // stopped, clock starts
    controller.addFix(fix(0, 5_000)); // still within threshold
    expect(applied).toEqual(['running']);
    controller.addFix(fix(0, 12_500)); // threshold passed: still
    expect(applied).toEqual(['running', 'still']);
    controller.addFix(fix(0, 13_500));
    expect(applied).toEqual(['running', 'still']);
  });

  it('applies again when motion resumes', () => {
    const applied: MotionState[] = [];
    const sampler = new AdaptiveSampler({ stillThresholdMs: 5_000 });
    const controller = new SamplerController(sampler, (_p, s) =>
      applied.push(s)
    );
    controller.addFix(fix(0, 1_000));
    controller.addFix(fix(0, 7_000)); // still proven
    controller.addFix(fix(1.5, 8_000)); // walking again
    expect(applied[applied.length - 1]).toBe('walking');
    expect(applied).toContain('still');
  });

  it('returns the underlying recommendation untouched', () => {
    const controller = new SamplerController(new AdaptiveSampler(), () => {});
    const rec = controller.addFix(fix(8, 1_000)); // driving speed
    expect(rec.state).toBe('driving');
    expect(rec.profile).toBeDefined();
  });
});
