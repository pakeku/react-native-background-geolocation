/**
 * Contract tests for the public JS API: every exported function must
 * delegate to the native TurboModule exactly as documented, pass its
 * arguments through untouched, and hand back the native subscription
 * for listeners. The native module is mocked; no device involved.
 */
import NativeBackgroundGeolocation from '../NativeReactNativeBackgroundGeolocation';
import BackgroundGeolocation, {
  addErrorListener,
  addGeofence,
  addGeofenceListener,
  addGeofences,
  addLocationListener,
  addMotionListener,
  addProviderListener,
  getCurrentPosition,
  getDiagnostics,
  getGeofences,
  isTracking,
  removeAllGeofences,
  removeGeofence,
  start,
  stop,
  type Geofence,
  type LocationFix,
} from '../index';

jest.mock('../NativeReactNativeBackgroundGeolocation', () => ({
  __esModule: true,
  default: {
    start: jest.fn(() => Promise.resolve()),
    stop: jest.fn(() => Promise.resolve()),
    getCurrentPosition: jest.fn(() =>
      Promise.resolve({
        latitude: 42.3601,
        longitude: -71.0589,
        accuracy: 5,
        altitude: 10,
        speed: 2.5,
        heading: 90,
        timestamp: 1_700_000_000_000,
        isMock: false,
      })
    ),
    isTracking: jest.fn(() => Promise.resolve(true)),
    getDiagnostics: jest.fn(() =>
      Promise.resolve({
        eventChannelAttached: true,
        startCount: 2,
        stopCount: 1,
        errorsEmitted: 5,
        locationsEmitted: 42,
        tracking: true,
        authorization: 'always',
      })
    ),
    addGeofence: jest.fn(() => Promise.resolve()),
    addGeofences: jest.fn(() => Promise.resolve()),
    removeGeofence: jest.fn(() => Promise.resolve()),
    removeAllGeofences: jest.fn(() => Promise.resolve()),
    getGeofences: jest.fn(() =>
      Promise.resolve([
        {
          id: 'home',
          latitude: 42.3601,
          longitude: -71.0589,
          radius: 100,
          notifyOnEntry: true,
          notifyOnExit: true,
        },
      ])
    ),
    onLocation: jest.fn(() => ({ remove: jest.fn() })),
    onError: jest.fn(() => ({ remove: jest.fn() })),
    onMotionChange: jest.fn(() => ({ remove: jest.fn() })),
    onProviderChange: jest.fn(() => ({ remove: jest.fn() })),
    onGeofence: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

const native = NativeBackgroundGeolocation as jest.Mocked<
  typeof NativeBackgroundGeolocation
>;

const aFix: LocationFix = {
  latitude: 42.3601,
  longitude: -71.0589,
  accuracy: 5,
  altitude: 10,
  speed: 2.5,
  heading: 90,
  timestamp: 1_700_000_000_000,
  isMock: false,
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('start / stop', () => {
  it('passes the config through to the native module untouched', async () => {
    const config = {
      desiredAccuracy: 'high',
      distanceFilter: 5,
      interval: 3000,
      notificationTitle: 'Nobody is tracking',
    };
    await start(config);
    expect(native.start).toHaveBeenCalledTimes(1);
    expect(native.start).toHaveBeenCalledWith(config);
  });

  it('defaults to an empty config', async () => {
    await start();
    expect(native.start).toHaveBeenCalledWith({});
  });

  it('delegates stop', async () => {
    await stop();
    expect(native.stop).toHaveBeenCalledTimes(1);
  });

  it('propagates a native rejection (e.g. E_PERMISSION)', async () => {
    (native.start as jest.Mock).mockRejectedValueOnce(
      new Error('E_PERMISSION')
    );
    await expect(start()).rejects.toThrow('E_PERMISSION');
  });
});

describe('getCurrentPosition / isTracking', () => {
  it('returns the native fix, including the mock flag', async () => {
    await expect(getCurrentPosition()).resolves.toEqual(aFix);
    expect(native.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('returns the native tracking state', async () => {
    await expect(isTracking()).resolves.toBe(true);
    expect(native.isTracking).toHaveBeenCalledTimes(1);
  });

  it('returns the native engine diagnostics untouched', async () => {
    await expect(getDiagnostics()).resolves.toEqual({
      eventChannelAttached: true,
      startCount: 2,
      stopCount: 1,
      errorsEmitted: 5,
      locationsEmitted: 42,
      tracking: true,
      authorization: 'always',
    });
    expect(native.getDiagnostics).toHaveBeenCalledTimes(1);
  });
});

describe('geofences', () => {
  const aGeofence: Geofence = {
    id: 'home',
    latitude: 42.3601,
    longitude: -71.0589,
    radius: 100,
  };

  it('passes a geofence through to the native module untouched', async () => {
    await addGeofence(aGeofence);
    expect(native.addGeofence).toHaveBeenCalledTimes(1);
    expect(native.addGeofence).toHaveBeenCalledWith(aGeofence);
  });

  it('passes a batch of geofences through untouched', async () => {
    const batch = [aGeofence, { ...aGeofence, id: 'office' }];
    await addGeofences(batch);
    expect(native.addGeofences).toHaveBeenCalledTimes(1);
    expect(native.addGeofences).toHaveBeenCalledWith(batch);
  });

  it('delegates removeGeofence with the id', async () => {
    await removeGeofence('home');
    expect(native.removeGeofence).toHaveBeenCalledTimes(1);
    expect(native.removeGeofence).toHaveBeenCalledWith('home');
  });

  it('delegates removeAllGeofences', async () => {
    await removeAllGeofences();
    expect(native.removeAllGeofences).toHaveBeenCalledTimes(1);
  });

  it('returns the native registry from getGeofences', async () => {
    await expect(getGeofences()).resolves.toEqual([
      { ...aGeofence, notifyOnEntry: true, notifyOnExit: true },
    ]);
    expect(native.getGeofences).toHaveBeenCalledTimes(1);
  });

  it('subscribes the exact listener to onGeofence', () => {
    const listener = jest.fn();
    const subscription = addGeofenceListener(listener);
    expect(native.onGeofence).toHaveBeenCalledWith(listener);
    expect(typeof subscription.remove).toBe('function');
  });
});

describe('listeners', () => {
  it('subscribes the exact listener to onLocation and returns its subscription', () => {
    const listener = jest.fn();
    const subscription = addLocationListener(listener);
    expect(native.onLocation).toHaveBeenCalledWith(listener);
    expect(typeof subscription.remove).toBe('function');
  });

  it('subscribes the exact listener to onError', () => {
    const listener = jest.fn();
    const subscription = addErrorListener(listener);
    expect(native.onError).toHaveBeenCalledWith(listener);
    expect(typeof subscription.remove).toBe('function');
  });

  it('subscribes the exact listener to onMotionChange', () => {
    const listener = jest.fn();
    const subscription = addMotionListener(listener);
    expect(native.onMotionChange).toHaveBeenCalledWith(listener);
    expect(typeof subscription.remove).toBe('function');
  });

  it('subscribes the exact listener to onProviderChange', () => {
    const listener = jest.fn();
    const subscription = addProviderListener(listener);
    expect(native.onProviderChange).toHaveBeenCalledWith(listener);
    expect(typeof subscription.remove).toBe('function');
  });
});

describe('default export', () => {
  it('bundles the same functions as the named exports', () => {
    expect(BackgroundGeolocation.start).toBe(start);
    expect(BackgroundGeolocation.stop).toBe(stop);
    expect(BackgroundGeolocation.getCurrentPosition).toBe(getCurrentPosition);
    expect(BackgroundGeolocation.isTracking).toBe(isTracking);
    expect(BackgroundGeolocation.getDiagnostics).toBe(getDiagnostics);
    expect(BackgroundGeolocation.addLocationListener).toBe(addLocationListener);
    expect(BackgroundGeolocation.addErrorListener).toBe(addErrorListener);
    expect(BackgroundGeolocation.addMotionListener).toBe(addMotionListener);
    expect(BackgroundGeolocation.addProviderListener).toBe(addProviderListener);
    expect(BackgroundGeolocation.addGeofence).toBe(addGeofence);
    expect(BackgroundGeolocation.addGeofences).toBe(addGeofences);
    expect(BackgroundGeolocation.removeGeofence).toBe(removeGeofence);
    expect(BackgroundGeolocation.removeAllGeofences).toBe(removeAllGeofences);
    expect(BackgroundGeolocation.getGeofences).toBe(getGeofences);
    expect(BackgroundGeolocation.addGeofenceListener).toBe(addGeofenceListener);
  });
});
