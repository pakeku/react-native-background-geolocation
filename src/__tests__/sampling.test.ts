/**
 * Adaptive sampling (issue #4): classify motion from fix speeds and
 * recommend a sampling profile per state. Battery is spent by GPS, so
 * a still device should sip and a running one should sip nothing.
 * Entering "still" is deliberately sticky: a water stop on a long run
 * must not relax the GPS before the runner sets off again.
 */
import {
  AdaptiveSampler,
  classifyMotion,
  profileForMotion,
  type SamplerFix,
} from '../geo/sampling';

function fix(timestamp: number, speed: number, stepMeters = 0): SamplerFix {
  // ~111,195 m per degree of latitude.
  return {
    latitude: 42.3601 + stepMeters / 111_195,
    longitude: -71.0589,
    accuracy: 5,
    timestamp,
    speed,
  };
}

describe('classifyMotion', () => {
  it('classifies by speed bands', () => {
    expect(classifyMotion(0)).toBe('still');
    expect(classifyMotion(0.4)).toBe('still');
    expect(classifyMotion(1.4)).toBe('walking');
    expect(classifyMotion(3.2)).toBe('running');
    expect(classifyMotion(6.9)).toBe('running');
    expect(classifyMotion(13)).toBe('driving');
  });

  it('treats an unknown speed (-1) as walking, the safe middle', () => {
    expect(classifyMotion(-1)).toBe('walking');
  });
});

describe('profileForMotion', () => {
  it('still sips battery, running spends it', () => {
    const still = profileForMotion('still');
    const running = profileForMotion('running');
    expect(still.desiredAccuracy).toBe('balanced');
    expect(still.interval).toBeGreaterThan(running.interval);
    expect(still.distanceFilter).toBeGreaterThan(running.distanceFilter);
    expect(running.desiredAccuracy).toBe('high');
  });
});

describe('AdaptiveSampler', () => {
  it('recommends the running profile for a runner, once', () => {
    const sampler = new AdaptiveSampler();
    const first = sampler.observe(fix(0, 3.2));
    expect(first.state).toBe('running');
    expect(first.changed).toBe(true);
    const second = sampler.observe(fix(3_000, 3.4, 10));
    expect(second.state).toBe('running');
    expect(second.changed).toBe(false);
  });

  it('upgrades immediately when movement starts', () => {
    const sampler = new AdaptiveSampler();
    sampler.observe(fix(0, 1.2));
    const moving = sampler.observe(fix(5_000, 3.5, 15));
    expect(moving.state).toBe('running');
    expect(moving.changed).toBe(true);
  });

  it('does not drop to still during a short stop (the water-stop rule)', () => {
    const sampler = new AdaptiveSampler({ stillThresholdMs: 120_000 });
    sampler.observe(fix(0, 3.2));
    // Stopped at a water station for 60 seconds.
    const stopped = sampler.observe(fix(60_000, 0, 200));
    expect(stopped.state).toBe('running');
    expect(stopped.changed).toBe(false);
    // Moving again: nothing to change, the profile never relaxed.
    const again = sampler.observe(fix(70_000, 3.1, 230));
    expect(again.state).toBe('running');
    expect(again.changed).toBe(false);
  });

  it('drops to still only after the full threshold of stillness', () => {
    const sampler = new AdaptiveSampler({ stillThresholdMs: 120_000 });
    sampler.observe(fix(0, 3.2));
    sampler.observe(fix(30_000, 0, 100)); // stops here
    const early = sampler.observe(fix(100_000, 0, 100));
    expect(early.state).toBe('running');
    const settled = sampler.observe(fix(160_000, 0, 100));
    expect(settled.state).toBe('still');
    expect(settled.changed).toBe(true);
    expect(settled.profile.desiredAccuracy).toBe('balanced');
  });

  it('wandering GPS while still does not reset the stillness clock', () => {
    const sampler = new AdaptiveSampler({ stillThresholdMs: 60_000 });
    sampler.observe(fix(0, 1.0));
    sampler.observe(fix(10_000, 0, 30)); // stops; anchor here
    sampler.observe(fix(40_000, 0, 38)); // 8 m of drift, still still
    const settled = sampler.observe(fix(75_000, 0, 33));
    expect(settled.state).toBe('still');
  });

  it('derives speed from movement when the fix reports none', () => {
    const sampler = new AdaptiveSampler();
    sampler.observe(fix(0, -1));
    // ~100 m in 30 s with no reported speed: a 3.3 m/s run.
    const derived = sampler.observe(fix(30_000, -1, 100));
    expect(derived.state).toBe('running');
  });
});
