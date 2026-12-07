import { haversineMeters } from '../location';
import { hasAcceptableAccuracy, DEFAULT_FILTER_OPTIONS } from './filter';

/**
 * Geofencing, the policy half.
 *
 * A geofence is a circle: a center and a radius. The interesting part
 * is not the geometry, it is deciding when the device has genuinely
 * crossed the boundary. GPS fixes carry an accuracy radius of their
 * own, and a fix whose uncertainty circle straddles the boundary
 * proves nothing either way. This module encodes the rules both
 * native engines implement, so the behavior is one policy stated in
 * one place, unit-tested here:
 *
 * - A fix is only evidence when its accuracy is acceptable (the same
 *   50 m ceiling the fix filter uses). Worse fixes are ignored
 *   entirely: they neither fire events nor establish state.
 * - A fix is *definitely inside* when distance + accuracy fits within
 *   the radius, and *definitely outside* when distance - accuracy
 *   clears it. Between those bounds the fix is indeterminate and the
 *   region keeps its prior state — the hysteresis band that stops a
 *   device sitting on a fence line from flapping enter/exit.
 * - CONSERVATIVE FIRST-FIX RULE: a region's first determination only
 *   establishes its state and emits nothing. Events fire only on
 *   transitions between established states, so registering a fence
 *   around the user's current location never produces a synthetic
 *   "enter" for a crossing that was never observed.
 * - notifyOnEntry / notifyOnExit mute individual events. The state
 *   still tracks underneath, so muting entries does not corrupt a
 *   later exit.
 *
 * The native engines run this same state machine where the fixes and
 * OS region callbacks actually arrive (only they can fire while the
 * app is backgrounded or relaunched). This class is the shared,
 * unit-tested statement of the policy, and is exported for JS
 * consumers that want to evaluate fences against their own fix stream.
 */

/** A circular region to watch for entries and exits. */
export interface GeofenceRegion {
  /** Consumer-chosen identifier, unique within the registry. */
  id: string;
  /** Center latitude in degrees. */
  latitude: number;
  /** Center longitude in degrees. */
  longitude: number;
  /** Region radius in meters. */
  radius: number;
  /**
   * Emit an 'enter' event when the device enters. Default true. The
   * region's state still tracks when false; only the event is muted.
   */
  notifyOnEntry?: boolean;
  /**
   * Emit an 'exit' event when the device leaves. Default true. The
   * region's state still tracks when false; only the event is muted.
   */
  notifyOnExit?: boolean;
}

/** The slice of a location fix the engine reasons about. */
export interface GeofenceFix {
  latitude: number;
  longitude: number;
  /** Horizontal accuracy in meters (radius of uncertainty). */
  accuracy: number;
  /** Milliseconds since the Unix epoch. */
  timestamp: number;
}

/** 'unknown' until a fix determines the device is inside or outside. */
export type GeofenceState = 'unknown' | 'inside' | 'outside';

/** A state transition worth telling the consumer about. */
export interface GeofenceTransition {
  /** The id of the region that was entered or exited. */
  geofenceId: string;
  /** 'enter' or 'exit'. */
  action: string;
  /** The fix that caused the transition. */
  location: GeofenceFix;
  /** Milliseconds since the Unix epoch (the fix's timestamp). */
  timestamp: number;
}

interface TrackedRegion {
  /** The region definition, with notification defaults applied. */
  region: Required<GeofenceRegion>;
  state: GeofenceState;
}

export class GeofenceEngine {
  private readonly regions = new Map<string, TrackedRegion>();

  /**
   * Register a region, or replace the definition of an existing id.
   * Replacing re-arms the conservative first-fix rule: the new
   * definition's state starts 'unknown', so its first determination
   * is silent.
   */
  addGeofence(region: GeofenceRegion): void {
    this.regions.set(region.id, {
      region: {
        id: region.id,
        latitude: region.latitude,
        longitude: region.longitude,
        radius: region.radius,
        notifyOnEntry: region.notifyOnEntry ?? true,
        notifyOnExit: region.notifyOnExit ?? true,
      },
      state: 'unknown',
    });
  }

  /** Register several regions at once. */
  addGeofences(regions: readonly GeofenceRegion[]): void {
    for (const region of regions) {
      this.addGeofence(region);
    }
  }

  /** Unregister a region. Returns true when one was registered. */
  removeGeofence(id: string): boolean {
    return this.regions.delete(id);
  }

  /** Unregister every region and forget all state. */
  removeAllGeofences(): void {
    this.regions.clear();
  }

  /** Registered regions, with notification defaults applied. */
  getGeofences(): GeofenceRegion[] {
    return Array.from(this.regions.values(), (tracked) => ({
      ...tracked.region,
    }));
  }

  /**
   * The determined state for a region, or undefined when no region
   * with that id is registered.
   */
  getState(id: string): GeofenceState | undefined {
    return this.regions.get(id)?.state;
  }

  /** How many regions are registered. */
  get size(): number {
    return this.regions.size;
  }

  /**
   * Feed a fix. Returns the transitions it caused (usually none);
   * muted transitions and first determinations update state without
   * appearing here.
   */
  evaluate(fix: GeofenceFix): GeofenceTransition[] {
    if (!hasAcceptableAccuracy(fix, DEFAULT_FILTER_OPTIONS)) {
      // Not evidence: too coarse to place the device anywhere useful.
      // It does not even count as a region's first determination.
      return [];
    }
    const events: GeofenceTransition[] = [];
    for (const tracked of this.regions.values()) {
      const { region } = tracked;
      const distance = haversineMeters(region, fix);
      let determined: GeofenceState | null = null;
      if (distance + fix.accuracy <= region.radius) {
        determined = 'inside';
      } else if (distance - fix.accuracy > region.radius) {
        determined = 'outside';
      }
      if (determined === null) {
        // Boundary band: the uncertainty circle straddles the fence
        // line, so this fix proves nothing. Keep the prior state.
        continue;
      }
      if (tracked.state === 'unknown') {
        // Conservative first-fix rule: establish state, emit nothing.
        tracked.state = determined;
        continue;
      }
      if (determined === tracked.state) {
        continue;
      }
      tracked.state = determined;
      const action = determined === 'inside' ? 'enter' : 'exit';
      const notify =
        action === 'enter' ? region.notifyOnEntry : region.notifyOnExit;
      if (notify) {
        events.push({
          geofenceId: region.id,
          action,
          location: fix,
          timestamp: fix.timestamp,
        });
      }
    }
    return events;
  }
}

/** Called once per transition the engine reports. */
export type GeofenceSink = (event: GeofenceTransition) => void;

/**
 * The wiring that turns engine transitions into action. Feed it every
 * fix; it invokes the sink once per reported transition, in the order
 * the regions were registered, mirroring GateController's shape.
 */
export class GeofenceController {
  private readonly engine: GeofenceEngine;
  private readonly sink: GeofenceSink;

  constructor(engine: GeofenceEngine, sink: GeofenceSink) {
    this.engine = engine;
    this.sink = sink;
  }

  addGeofence(region: GeofenceRegion): void {
    this.engine.addGeofence(region);
  }

  addGeofences(regions: readonly GeofenceRegion[]): void {
    this.engine.addGeofences(regions);
  }

  removeGeofence(id: string): boolean {
    return this.engine.removeGeofence(id);
  }

  removeAllGeofences(): void {
    this.engine.removeAllGeofences();
  }

  getGeofences(): GeofenceRegion[] {
    return this.engine.getGeofences();
  }

  /** Feed a fix; fires the sink per reported transition. */
  evaluate(fix: GeofenceFix): GeofenceTransition[] {
    const events = this.engine.evaluate(fix);
    for (const event of events) {
      this.sink(event);
    }
    return events;
  }
}
