import {
  GateController,
  MotionGate,
  DEFAULT_STOP_TIMEOUT_MINUTES,
  type GateActivity,
} from '../geo/gating';

const T0 = 1_700_000_000_000;
const MIN = 60_000;

function activity(name: string, timestamp: number): GateActivity {
  return { activity: name, confidence: 2, timestamp };
}

describe('MotionGate defaults (owner semantics: default 5, 0 disables)', () => {
  it('exposes the documented 5-minute default', () => {
    expect(DEFAULT_STOP_TIMEOUT_MINUTES).toBe(5);
  });

  it('is enabled with the 5-minute default when stopTimeout is undefined', () => {
    const gate = new MotionGate();
    expect(gate.enabled).toBe(true);
    expect(gate.stopTimeoutMs).toBe(5 * MIN);
    expect(gate.paused).toBe(false);
  });

  it('pauses after 5 minutes of stillness when stopTimeout is undefined', () => {
    const gate = new MotionGate();
    gate.observe(activity('walking', T0));
    const started = gate.observe(activity('still', T0 + 10_000));
    expect(started.paused).toBe(false);
    const justShort = gate.tick(T0 + 10_000 + 5 * MIN - 1);
    expect(justShort.paused).toBe(false);
    expect(justShort.changed).toBe(false);
    const atTimeout = gate.tick(T0 + 10_000 + 5 * MIN);
    expect(atTimeout.paused).toBe(true);
    expect(atTimeout.changed).toBe(true);
    expect(gate.paused).toBe(true);
  });

  it('never pauses when stopTimeout is 0, however long the stillness', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 0 });
    expect(gate.enabled).toBe(false);
    gate.observe(activity('still', T0));
    const state = gate.tick(T0 + 24 * 60 * MIN);
    expect(state.paused).toBe(false);
    expect(state.changed).toBe(false);
    expect(gate.paused).toBe(false);
  });

  it('honors an explicit stopTimeout value', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 2 });
    expect(gate.enabled).toBe(true);
    expect(gate.stopTimeoutMs).toBe(2 * MIN);
    gate.observe(activity('still', T0));
    expect(gate.tick(T0 + 2 * MIN - 1).paused).toBe(false);
    const atTimeout = gate.tick(T0 + 2 * MIN);
    expect(atTimeout.paused).toBe(true);
    expect(atTimeout.changed).toBe(true);
  });
});

describe('MotionGate session floor (pre-session stillness)', () => {
  it('does not pause at session start for stillness that began before it', () => {
    // Regression: CoreMotion's first report after start() describes
    // the CURRENT activity, timestamped with when it began — for a
    // user who sat still for half an hour before pressing Start, the
    // unclamped clock read that as 30 minutes of in-session stillness
    // and closed the gate (GPS off) before the first fix arrived.
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.reset(T0);
    const state = gate.observe(activity('still', T0 - 30 * MIN), T0);
    expect(state.paused).toBe(false);
    expect(state.changed).toBe(false);
    expect(gate.paused).toBe(false);
  });

  it('counts stillness from the session start, not the activity start', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.reset(T0);
    gate.observe(activity('still', T0 - 30 * MIN), T0);
    expect(gate.tick(T0 + 5 * MIN - 1).paused).toBe(false);
    const atTimeout = gate.tick(T0 + 5 * MIN);
    expect(atTimeout.paused).toBe(true);
    expect(atTimeout.changed).toBe(true);
  });

  it('still counts a late report of in-session stillness from its start', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.reset(T0);
    // Stillness began two minutes into the session; the report is
    // only observed at minute six. The clock runs from minute two.
    const state = gate.observe(activity('still', T0 + 2 * MIN), T0 + 6 * MIN);
    expect(state.paused).toBe(false);
    expect(gate.tick(T0 + 7 * MIN).paused).toBe(true);
  });

  it('without a session floor, behavior is unchanged', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.reset();
    const state = gate.observe(activity('still', T0 - 30 * MIN), T0);
    expect(state.paused).toBe(true);
  });
});

describe('MotionGate stillness clock', () => {
  it('keeps recording through stillness shorter than the timeout', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.observe(activity('running', T0));
    gate.observe(activity('still', T0 + 30_000));
    expect(gate.tick(T0 + 30_000 + 4 * MIN).paused).toBe(false);
    const resumed = gate.observe(activity('running', T0 + 30_000 + 4 * MIN));
    expect(resumed.paused).toBe(false);
    expect(resumed.changed).toBe(false);
  });

  it('does not restart the clock on repeated still reports', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.observe(activity('still', T0));
    gate.observe(activity('still', T0 + 3 * MIN));
    // Clock runs from the first still report, not the latest one.
    expect(gate.tick(T0 + 5 * MIN).paused).toBe(true);
  });

  it('counts stillness from when the activity began, not when observed', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    // CoreMotion timestamps an activity with its start time: a still
    // report observed now may describe stillness that began minutes ago.
    const state = gate.observe(activity('still', T0 - 6 * MIN), T0);
    expect(state.paused).toBe(true);
    expect(state.changed).toBe(true);
  });

  it('movement before the timeout resets the clock', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.observe(activity('still', T0));
    gate.observe(activity('walking', T0 + 4 * MIN));
    gate.observe(activity('still', T0 + 4 * MIN + 30_000));
    expect(gate.tick(T0 + 4 * MIN + 30_000 + 4 * MIN).paused).toBe(false);
    expect(gate.tick(T0 + 4 * MIN + 30_000 + 5 * MIN).paused).toBe(true);
  });
});

describe('MotionGate resumption', () => {
  it('resumes immediately on any real movement after pausing', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 1 });
    gate.observe(activity('still', T0));
    gate.tick(T0 + MIN);
    expect(gate.paused).toBe(true);
    const resumed = gate.observe(activity('walking', T0 + MIN + 5_000));
    expect(resumed.paused).toBe(false);
    expect(resumed.changed).toBe(true);
    expect(gate.paused).toBe(false);
  });

  it('treats cycling and driving as movement too', () => {
    for (const name of ['cycling', 'driving', 'running']) {
      const gate = new MotionGate({ stopTimeoutMinutes: 1 });
      gate.observe(activity('still', T0));
      gate.tick(T0 + MIN);
      expect(gate.paused).toBe(true);
      expect(gate.observe(activity(name, T0 + MIN + 1_000)).paused).toBe(false);
    }
  });

  it('does not re-report a transition that already happened', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 1 });
    gate.observe(activity('still', T0));
    expect(gate.tick(T0 + MIN).changed).toBe(true);
    expect(gate.tick(T0 + 2 * MIN).changed).toBe(false);
    expect(gate.tick(T0 + 2 * MIN).paused).toBe(true);
  });
});

describe('MotionGate unknown activity', () => {
  it('never pauses on unknown, however long it lasts', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.observe(activity('unknown', T0));
    const state = gate.tick(T0 + 60 * MIN);
    expect(state.paused).toBe(false);
    expect(gate.paused).toBe(false);
  });

  it('does not disturb an in-progress stillness clock', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 5 });
    gate.observe(activity('still', T0));
    gate.observe(activity('unknown', T0 + 2 * MIN));
    expect(gate.tick(T0 + 5 * MIN).paused).toBe(true);
  });

  it('does not resume a paused gate', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 1 });
    gate.observe(activity('still', T0));
    gate.tick(T0 + MIN);
    expect(gate.paused).toBe(true);
    const state = gate.observe(activity('unknown', T0 + MIN + 1_000));
    expect(state.paused).toBe(true);
    expect(state.changed).toBe(false);
  });
});

describe('MotionGate reset', () => {
  it('reset returns to recording with no stillness clock', () => {
    const gate = new MotionGate({ stopTimeoutMinutes: 1 });
    gate.observe(activity('still', T0));
    gate.tick(T0 + MIN);
    expect(gate.paused).toBe(true);
    gate.reset();
    expect(gate.paused).toBe(false);
    expect(gate.tick(T0 + 60 * MIN).paused).toBe(false);
  });
});

describe('GateController', () => {
  it('invokes the sink only on transitions', () => {
    const calls: boolean[] = [];
    const controller = new GateController(
      new MotionGate({ stopTimeoutMinutes: 1 }),
      (paused) => calls.push(paused)
    );
    controller.observe(activity('walking', T0));
    controller.observe(activity('still', T0 + 1_000));
    controller.tick(T0 + 1_000 + 30_000);
    expect(calls).toEqual([]);
    controller.tick(T0 + 1_000 + MIN);
    expect(calls).toEqual([true]);
    controller.tick(T0 + 1_000 + 2 * MIN);
    expect(calls).toEqual([true]);
    controller.observe(activity('walking', T0 + 1_000 + 2 * MIN));
    expect(calls).toEqual([true, false]);
  });

  it('stays silent forever when the gate is disabled', () => {
    const calls: boolean[] = [];
    const controller = new GateController(
      new MotionGate({ stopTimeoutMinutes: 0 }),
      (paused) => calls.push(paused)
    );
    controller.observe(activity('still', T0));
    controller.tick(T0 + 60 * MIN);
    controller.observe(activity('walking', T0 + 61 * MIN));
    expect(calls).toEqual([]);
  });

  it('returns the underlying gate state untouched', () => {
    const controller = new GateController(
      new MotionGate({ stopTimeoutMinutes: 1 }),
      () => {}
    );
    controller.observe(activity('still', T0));
    const state = controller.tick(T0 + MIN);
    expect(state.paused).toBe(true);
    expect(state.changed).toBe(true);
  });
});
