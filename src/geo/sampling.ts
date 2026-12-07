import { haversineMeters } from '../location';
import type { FixLike } from './filter';

/**
 * Activity-aware adaptive sampling (the policy half).
 *
 * GPS is the battery budget. A device lying on a table does not need a
 * high-accuracy fix every three seconds, and a runner at mile 20 does
 * not want the relaxed profile a traffic-light stop would suggest.
 * This module classifies motion from fix speeds and recommends a
 * sampling profile per state; the app applies a new profile (by
 * restarting tracking with it) only when `changed` says it moved.
 *
 * Entering "still" is deliberately sticky: stillness must persist for
 * `stillThresholdMs` (default two minutes) before the profile relaxes.
 * A water stop is not the end of a run. Leaving still, and every other
 * transition, applies immediately.
 */

export type MotionState = 'still' | 'walking' | 'running' | 'driving';

export interface SamplingProfile {
  desiredAccuracy: 'high' | 'balanced' | 'low';
  /** Meters between fixes. */
  distanceFilter: number;
  /** Milliseconds between fixes (Android interval semantics). */
  interval: number;
}

export type SamplerFix = FixLike & {
  /** m/s as reported by the OS; negative when unavailable. */
  speed: number;
};

export const SAMPLING_PROFILES: Record<MotionState, SamplingProfile> = {
  still: { desiredAccuracy: 'balanced', distanceFilter: 50, interval: 60_000 },
  walking: { desiredAccuracy: 'high', distanceFilter: 10, interval: 5_000 },
  running: { desiredAccuracy: 'high', distanceFilter: 5, interval: 3_000 },
  driving: {
    desiredAccuracy: 'balanced',
    distanceFilter: 25,
    interval: 10_000,
  },
};

/** Classify a speed into a motion state. Unknown speed reads as walking. */
export function classifyMotion(speedMps: number): MotionState {
  if (speedMps < 0) {
    return 'walking';
  }
  if (speedMps < 0.5) {
    return 'still';
  }
  if (speedMps < 2.5) {
    return 'walking';
  }
  if (speedMps < 7) {
    return 'running';
  }
  return 'driving';
}

export function profileForMotion(state: MotionState): SamplingProfile {
  return SAMPLING_PROFILES[state];
}

export interface AdaptiveSamplerOptions {
  /** Stillness required before the profile relaxes. Default 120,000. */
  stillThresholdMs?: number;
  /** GPS wander tolerated while judging stillness. Default 25 m. */
  stillDriftMeters?: number;
  /** Per-state profile overrides, merged over the defaults. */
  profiles?: Partial<Record<MotionState, Partial<SamplingProfile>>>;
}

export interface SamplingRecommendation {
  state: MotionState;
  profile: SamplingProfile;
  /** True when the profile differs from the previous recommendation. */
  changed: boolean;
}

const DEFAULT_STILL_THRESHOLD_MS = 120_000;
const DEFAULT_STILL_DRIFT_METERS = 25;

export class AdaptiveSampler {
  private readonly stillThresholdMs: number;
  private readonly stillDriftMeters: number;
  private readonly profiles: Record<MotionState, SamplingProfile>;
  private lastFix: SamplerFix | null = null;
  private state: MotionState | null = null;
  private lastProfile: SamplingProfile | null = null;
  private stillSince: number | null = null;
  private stillAnchor: SamplerFix | null = null;

  constructor(options: AdaptiveSamplerOptions = {}) {
    this.stillThresholdMs =
      options.stillThresholdMs ?? DEFAULT_STILL_THRESHOLD_MS;
    this.stillDriftMeters =
      options.stillDriftMeters ?? DEFAULT_STILL_DRIFT_METERS;
    this.profiles = {
      still: { ...SAMPLING_PROFILES.still, ...options.profiles?.still },
      walking: { ...SAMPLING_PROFILES.walking, ...options.profiles?.walking },
      running: { ...SAMPLING_PROFILES.running, ...options.profiles?.running },
      driving: { ...SAMPLING_PROFILES.driving, ...options.profiles?.driving },
    };
  }

  /** Feed a fix; get the sampling recommendation for right now. */
  observe(fix: SamplerFix): SamplingRecommendation {
    const raw = classifyMotion(this.effectiveSpeed(fix));

    if (this.state === null) {
      this.state = raw;
    } else if (raw === 'still') {
      this.state = this.judgeStillness(fix);
    } else {
      this.stillSince = null;
      this.stillAnchor = null;
      this.state = raw;
    }

    const profile = this.profiles[this.state];
    const changed =
      this.lastProfile === null ||
      profile.desiredAccuracy !== this.lastProfile.desiredAccuracy ||
      profile.distanceFilter !== this.lastProfile.distanceFilter ||
      profile.interval !== this.lastProfile.interval;
    this.lastProfile = profile;
    this.lastFix = fix;
    return { state: this.state, profile, changed };
  }

  private judgeStillness(fix: SamplerFix): MotionState {
    if (this.stillSince === null || this.stillAnchor === null) {
      this.stillSince = fix.timestamp;
      this.stillAnchor = fix;
      return this.state ?? 'still';
    }
    if (haversineMeters(this.stillAnchor, fix) > this.stillDriftMeters) {
      // The device actually went somewhere while reporting no speed:
      // restart the stillness clock from here.
      this.stillSince = fix.timestamp;
      this.stillAnchor = fix;
      return this.state ?? 'still';
    }
    if (fix.timestamp - this.stillSince >= this.stillThresholdMs) {
      return 'still';
    }
    return this.state ?? 'still';
  }

  private effectiveSpeed(fix: SamplerFix): number {
    if (fix.speed >= 0) {
      return fix.speed;
    }
    if (this.lastFix) {
      const dtSeconds = (fix.timestamp - this.lastFix.timestamp) / 1000;
      if (dtSeconds > 0) {
        return haversineMeters(this.lastFix, fix) / dtSeconds;
      }
    }
    return -1;
  }
}

/** Called with the new profile whenever the applied profile must change. */
export type SamplingProfileSink = (
  profile: SamplingProfile,
  state: MotionState
) => void;

/**
 * The wiring that turns sampler recommendations into action. Feed it
 * every fix; it invokes the sink only when the profile actually
 * changes, including the very first fix, so an app can apply profiles
 * to the native engine (re-calling start with the profile's accuracy,
 * distance filter, and interval) without spamming reconfigurations.
 */
export class SamplerController {
  private readonly sampler: AdaptiveSampler;
  private readonly sink: SamplingProfileSink;

  constructor(sampler: AdaptiveSampler, sink: SamplingProfileSink) {
    this.sampler = sampler;
    this.sink = sink;
  }

  /** Feed a fix; applies the profile to the sink when it changed. */
  addFix(fix: SamplerFix): SamplingRecommendation {
    const recommendation = this.sampler.observe(fix);
    if (recommendation.changed) {
      this.sink(recommendation.profile, recommendation.state);
    }
    return recommendation;
  }
}
