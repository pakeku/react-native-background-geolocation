/**
 * Motion-gated tracking (stop detection), the policy half.
 *
 * GPS is the battery budget, and a device sitting still does not need
 * it. This module consumes the motion activity stream the native
 * engines already emit (CoreMotion on iOS, the sensor-based
 * MotionDetector on Android) and decides when recording should pause:
 * after `stopTimeout` minutes of continuous stillness the gate closes,
 * and the first real movement opens it again immediately.
 *
 * Semantics (documented on `GeolocationConfig.stopTimeout`, decided by
 * the library owner): undefined means the gate is ON with a default of
 * 5 minutes; 0 disables the gate entirely, preserving always-record
 * behavior; a positive value is that many minutes of stillness.
 *
 * 'unknown' activity is deliberately inert: it neither starts nor
 * resets the stillness clock, and it never resumes a closed gate.
 * Absence of information is not stillness, and it is not movement.
 *
 * Stillness is only ever counted from inside the session. A 'still'
 * report's timestamp is when the activity began, which can predate
 * the session by hours (the user sat on the couch, then pressed
 * Start): that earlier stillness is not the session's, and counting
 * it closes the gate at the very moment recording begins. Engines
 * call reset(sessionStartMs) when tracking starts; the clock is
 * clamped to that floor.
 *
 * The native engines implement this same policy where it matters —
 * only they can actually stop the GPS subscription while keeping the
 * motion stream alive to notice resumption. This class is the shared,
 * unit-tested statement of the policy, and is exported for JS
 * consumers that want gate state on the JS side too.
 */

/** The slice of a motion activity report the gate reasons about. */
export interface GateActivity {
  /**
   * 'still', 'walking', 'running', 'cycling', 'driving', or 'unknown',
   * as classified by the OS motion hardware.
   */
  activity: string;
  /** OS confidence: 0 = low, 1 = medium, 2 = high. Not gated on. */
  confidence: number;
  /**
   * Milliseconds since the Unix epoch when this activity began (the
   * native engines timestamp an activity with its start, so a 'still'
   * report can describe stillness that began minutes ago).
   */
  timestamp: number;
}

export interface MotionGateOptions {
  /**
   * Minutes of stillness before recording pauses. Undefined uses
   * DEFAULT_STOP_TIMEOUT_MINUTES (the gate is on by default); 0
   * disables the gate.
   */
  stopTimeoutMinutes?: number;
}

export interface GateState {
  /** True while the gate is closed and recording should be paused. */
  paused: boolean;
  /** True when this observation changed the paused state. */
  changed: boolean;
}

export const DEFAULT_STOP_TIMEOUT_MINUTES = 5;

const MS_PER_MINUTE = 60_000;

export class MotionGate {
  /** Whether gating is active at all (stopTimeout > 0). */
  readonly enabled: boolean;
  /** The stillness budget in milliseconds (0 when disabled). */
  readonly stopTimeoutMs: number;
  private stillSince: number | null = null;
  private isPaused = false;
  /** Session start floor: stillness before this instant never counts. */
  private sessionStartMs: number | null = null;

  constructor(options: MotionGateOptions = {}) {
    const minutes = options.stopTimeoutMinutes ?? DEFAULT_STOP_TIMEOUT_MINUTES;
    this.stopTimeoutMs = minutes > 0 ? minutes * MS_PER_MINUTE : 0;
    this.enabled = this.stopTimeoutMs > 0;
  }

  /** True while the gate is closed and recording should be paused. */
  get paused(): boolean {
    return this.isPaused;
  }

  /**
   * Feed a motion activity report. `nowMs` is the observation time,
   * used only when the report's own timestamp cannot be trusted to be
   * in the past (clock skew); it defaults to the report's timestamp.
   */
  observe(activity: GateActivity, nowMs?: number): GateState {
    if (!this.enabled) {
      return { paused: false, changed: false };
    }
    if (activity.activity === 'still') {
      if (this.stillSince === null) {
        // Clamp to the session floor: a report can describe stillness
        // that began before tracking started, and that stillness is
        // not the session's to count.
        this.stillSince =
          this.sessionStartMs != null
            ? Math.max(activity.timestamp, this.sessionStartMs)
            : activity.timestamp;
      }
      return this.evaluate(nowMs ?? activity.timestamp);
    }
    if (activity.activity === 'unknown') {
      // Inert: no clock start, no reset, no resume.
      return { paused: this.isPaused, changed: false };
    }
    // Any real movement: clock resets, and a closed gate opens now.
    this.stillSince = null;
    return this.setPaused(false);
  }

  /**
   * Advance time without a new activity report. Motion events only
   * fire on change, so a device that goes still and stays still
   * produces no further events; the engines call this (via a timer)
   * to notice the timeout expiring.
   */
  tick(nowMs: number): GateState {
    if (!this.enabled) {
      return { paused: false, changed: false };
    }
    return this.evaluate(nowMs);
  }

  /**
   * Back to a fresh session: recording, no stillness clock. Pass the
   * session's start time so stillness that began before it is never
   * counted (see the header note); engines call this when tracking
   * starts.
   */
  reset(nowMs?: number): void {
    this.stillSince = null;
    this.isPaused = false;
    this.sessionStartMs = nowMs ?? null;
  }

  private evaluate(nowMs: number): GateState {
    if (this.stillSince === null) {
      return { paused: this.isPaused, changed: false };
    }
    if (nowMs - this.stillSince >= this.stopTimeoutMs) {
      return this.setPaused(true);
    }
    return { paused: this.isPaused, changed: false };
  }

  private setPaused(paused: boolean): GateState {
    const changed = paused !== this.isPaused;
    this.isPaused = paused;
    return { paused, changed };
  }
}

/** Called with the new paused state whenever the gate opens or closes. */
export type GateSink = (paused: boolean) => void;

/**
 * The wiring that turns gate decisions into action. Feed it every
 * motion report (and timer ticks); it invokes the sink only when the
 * paused state actually changes, so an engine can stop and start its
 * GPS subscription without redundant calls.
 */
export class GateController {
  private readonly gate: MotionGate;
  private readonly sink: GateSink;

  constructor(gate: MotionGate, sink: GateSink) {
    this.gate = gate;
    this.sink = sink;
  }

  /** Feed a motion report; fires the sink when the gate transitions. */
  observe(activity: GateActivity, nowMs?: number): GateState {
    const state = this.gate.observe(activity, nowMs);
    if (state.changed) {
      this.sink(state.paused);
    }
    return state;
  }

  /** Advance time; fires the sink when the gate transitions. */
  tick(nowMs: number): GateState {
    const state = this.gate.tick(nowMs);
    if (state.changed) {
      this.sink(state.paused);
    }
    return state;
  }

  /** Fresh session; pass the session start so pre-session stillness is ignored. */
  reset(nowMs?: number): void {
    this.gate.reset(nowMs);
  }
}
