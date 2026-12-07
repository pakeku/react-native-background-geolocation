import {
  GeofenceController,
  GeofenceEngine,
  type GeofenceFix,
  type GeofenceRegion,
} from '../geo/geofence';

const T0 = 1_700_000_000_000;

// Center of the 'home' fence. 0.001 degrees of latitude is ~111 m, so
// the offsets below land at known distances from the center.
const HOME: GeofenceRegion = {
  id: 'home',
  latitude: 42.3601,
  longitude: -71.0589,
  radius: 100,
};

function fix(
  latitudeOffset: number,
  accuracy: number,
  timestamp: number
): GeofenceFix {
  return {
    latitude: HOME.latitude + latitudeOffset,
    longitude: HOME.longitude,
    accuracy,
    timestamp,
  };
}

const INSIDE = (ts: number, accuracy = 5) => fix(0, accuracy, ts);
const OUTSIDE = (ts: number, accuracy = 5) => fix(0.002, accuracy, ts); // ~222 m
// ~100 m out with 10 m accuracy: the uncertainty circle straddles the
// 100 m fence line, so the fix is indeterminate either way.
const BOUNDARY = (ts: number) => fix(0.0009, 10, ts);

describe('GeofenceEngine conservative first-fix rule', () => {
  it('establishes inside state silently on the first fix', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    expect(engine.evaluate(INSIDE(T0))).toEqual([]);
    expect(engine.getState('home')).toBe('inside');
  });

  it('establishes outside state silently on the first fix', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    expect(engine.evaluate(OUTSIDE(T0))).toEqual([]);
    expect(engine.getState('home')).toBe('outside');
  });

  it('does not count an indeterminate fix as a first determination', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    expect(engine.evaluate(BOUNDARY(T0))).toEqual([]);
    expect(engine.getState('home')).toBe('unknown');
    // The next determinate fix is still the first determination.
    expect(engine.evaluate(INSIDE(T0 + 1000))).toEqual([]);
    expect(engine.getState('home')).toBe('inside');
  });
});

describe('GeofenceEngine transitions', () => {
  it('fires enter exactly once when crossing in', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    engine.evaluate(OUTSIDE(T0));
    const events = engine.evaluate(INSIDE(T0 + 1000));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ geofenceId: 'home', action: 'enter' });
    expect(events[0]?.timestamp).toBe(T0 + 1000);
    expect(events[0]?.location.timestamp).toBe(T0 + 1000);
    // Staying inside fires nothing more.
    expect(engine.evaluate(INSIDE(T0 + 2000))).toEqual([]);
    expect(engine.evaluate(INSIDE(T0 + 3000))).toEqual([]);
  });

  it('fires exit exactly once when crossing out', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    engine.evaluate(INSIDE(T0));
    const events = engine.evaluate(OUTSIDE(T0 + 1000));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ geofenceId: 'home', action: 'exit' });
    // Staying outside fires nothing more.
    expect(engine.evaluate(OUTSIDE(T0 + 2000))).toEqual([]);
  });

  it('tracks a full round trip: silent in, exit, enter', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    expect(engine.evaluate(INSIDE(T0))).toEqual([]);
    expect(engine.evaluate(OUTSIDE(T0 + 1000))[0]?.action).toBe('exit');
    expect(engine.evaluate(INSIDE(T0 + 2000))[0]?.action).toBe('enter');
    expect(engine.evaluate(OUTSIDE(T0 + 3000))[0]?.action).toBe('exit');
  });
});

describe('GeofenceEngine hysteresis (boundary band)', () => {
  it('does not flap when fixes straddle the fence line', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    engine.evaluate(INSIDE(T0));
    // A string of indeterminate fixes must not produce an exit.
    expect(engine.evaluate(BOUNDARY(T0 + 1000))).toEqual([]);
    expect(engine.evaluate(BOUNDARY(T0 + 2000))).toEqual([]);
    expect(engine.getState('home')).toBe('inside');
    // A clearly-outside fix then exits exactly once.
    const events = engine.evaluate(fix(0.0013, 10, T0 + 3000)); // ~145 m
    expect(events).toHaveLength(1);
    expect(events[0]?.action).toBe('exit');
  });

  it('keeps an outside state through the band, then enters', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    engine.evaluate(OUTSIDE(T0));
    expect(engine.evaluate(BOUNDARY(T0 + 1000))).toEqual([]);
    expect(engine.getState('home')).toBe('outside');
    const events = engine.evaluate(INSIDE(T0 + 2000));
    expect(events[0]?.action).toBe('enter');
  });
});

describe('GeofenceEngine accuracy gate', () => {
  it('ignores fixes with accuracy worse than 50 m entirely', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    expect(engine.evaluate(INSIDE(T0, 100))).toEqual([]);
    // Not even a first determination: state stays unknown, so the
    // next good fix is still silent.
    expect(engine.getState('home')).toBe('unknown');
    expect(engine.evaluate(INSIDE(T0 + 1000, 5))).toEqual([]);
    expect(engine.getState('home')).toBe('inside');
  });

  it('ignores fixes with negative accuracy', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    expect(engine.evaluate(INSIDE(T0, -1))).toEqual([]);
    expect(engine.getState('home')).toBe('unknown');
  });

  it('accepts a fix at exactly 50 m accuracy', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    engine.evaluate(INSIDE(T0, 50));
    expect(engine.getState('home')).toBe('inside');
  });
});

describe('GeofenceEngine notification flags', () => {
  it('suppresses enter when notifyOnEntry is false, but state still tracks', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence({ ...HOME, notifyOnEntry: false });
    engine.evaluate(OUTSIDE(T0));
    expect(engine.evaluate(INSIDE(T0 + 1000))).toEqual([]);
    expect(engine.getState('home')).toBe('inside');
    // The later exit is not suppressed: state tracking stayed honest.
    const events = engine.evaluate(OUTSIDE(T0 + 2000));
    expect(events).toHaveLength(1);
    expect(events[0]?.action).toBe('exit');
  });

  it('suppresses exit when notifyOnExit is false, but state still tracks', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence({ ...HOME, notifyOnExit: false });
    engine.evaluate(INSIDE(T0));
    expect(engine.evaluate(OUTSIDE(T0 + 1000))).toEqual([]);
    expect(engine.getState('home')).toBe('outside');
    const events = engine.evaluate(INSIDE(T0 + 2000));
    expect(events).toHaveLength(1);
    expect(events[0]?.action).toBe('enter');
  });

  it('applies the notification defaults in getGeofences', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    expect(engine.getGeofences()).toEqual([
      { ...HOME, notifyOnEntry: true, notifyOnExit: true },
    ]);
  });
});

describe('GeofenceEngine multiple regions', () => {
  const OFFICE: GeofenceRegion = {
    id: 'office',
    latitude: 42.3701, // ~1.1 km north of home
    longitude: -71.0589,
    radius: 100,
  };

  it('tracks regions independently', () => {
    const engine = new GeofenceEngine();
    engine.addGeofences([HOME, OFFICE]);
    // At home: inside home, outside office, both silent.
    expect(engine.evaluate(INSIDE(T0))).toEqual([]);
    expect(engine.getState('home')).toBe('inside');
    expect(engine.getState('office')).toBe('outside');
    // At the office: exit home and enter office from one fix.
    const atOffice: GeofenceFix = {
      latitude: OFFICE.latitude,
      longitude: OFFICE.longitude,
      accuracy: 5,
      timestamp: T0 + 1000,
    };
    const events = engine.evaluate(atOffice);
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ geofenceId: 'home', action: 'exit' }),
        expect.objectContaining({ geofenceId: 'office', action: 'enter' }),
      ])
    );
  });
});

describe('GeofenceEngine runtime add/remove', () => {
  it('starts evaluating a region added after fixes have flowed', () => {
    const engine = new GeofenceEngine();
    expect(engine.evaluate(INSIDE(T0))).toEqual([]);
    engine.addGeofence(HOME);
    // First determination for the new region is still silent.
    expect(engine.evaluate(INSIDE(T0 + 1000))).toEqual([]);
    expect(engine.evaluate(OUTSIDE(T0 + 2000))).toHaveLength(1);
  });

  it('stops evaluating a removed region', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    engine.evaluate(INSIDE(T0));
    expect(engine.removeGeofence('home')).toBe(true);
    expect(engine.removeGeofence('home')).toBe(false);
    expect(engine.getState('home')).toBeUndefined();
    expect(engine.evaluate(OUTSIDE(T0 + 1000))).toEqual([]);
  });

  it('removeAllGeofences clears the registry and state', () => {
    const engine = new GeofenceEngine();
    engine.addGeofences([HOME, { ...HOME, id: 'other' }]);
    expect(engine.size).toBe(2);
    engine.removeAllGeofences();
    expect(engine.size).toBe(0);
    expect(engine.getGeofences()).toEqual([]);
    expect(engine.evaluate(INSIDE(T0))).toEqual([]);
  });

  it('re-adding an id replaces the definition and resets its state', () => {
    const engine = new GeofenceEngine();
    engine.addGeofence(HOME);
    engine.evaluate(INSIDE(T0));
    expect(engine.getState('home')).toBe('inside');
    engine.addGeofence({ ...HOME, radius: 200 });
    expect(engine.getState('home')).toBe('unknown');
    expect(engine.getGeofences()[0]?.radius).toBe(200);
    // First determination under the new definition is silent again.
    expect(engine.evaluate(INSIDE(T0 + 1000))).toEqual([]);
    expect(engine.getState('home')).toBe('inside');
  });
});

describe('GeofenceController', () => {
  it('invokes the sink once per reported transition, in order', () => {
    const seen: string[] = [];
    const controller = new GeofenceController(new GeofenceEngine(), (e) =>
      seen.push(`${e.geofenceId}:${e.action}`)
    );
    controller.addGeofence(HOME);
    controller.evaluate(INSIDE(T0));
    expect(seen).toEqual([]);
    const events = controller.evaluate(OUTSIDE(T0 + 1000));
    expect(events).toHaveLength(1);
    expect(seen).toEqual(['home:exit']);
    controller.evaluate(INSIDE(T0 + 2000));
    expect(seen).toEqual(['home:exit', 'home:enter']);
  });

  it('delegates registry management to the engine', () => {
    const controller = new GeofenceController(new GeofenceEngine(), () => {});
    controller.addGeofences([HOME]);
    expect(controller.getGeofences()).toHaveLength(1);
    expect(controller.removeGeofence('home')).toBe(true);
    controller.addGeofence(HOME);
    controller.removeAllGeofences();
    expect(controller.getGeofences()).toEqual([]);
  });
});
