/**
 * Contract tests for the OS-geofence JS surface (issue #25): the two
 * new methods delegate to the native TurboModule, and the
 * startTrackingOnTransition flag passes through addGeofence
 * untouched. The native module is mocked; no device involved.
 */
import NativeBackgroundGeolocation from '../NativeReactNativeBackgroundGeolocation';
import BackgroundGeolocation, {
  addGeofence,
  getGeofences,
  getPendingGeofenceEvents,
  isOsGeofencingAvailable,
  type Geofence,
} from '../index';

jest.mock('../NativeReactNativeBackgroundGeolocation', () => ({
  __esModule: true,
  default: {
    addGeofence: jest.fn(() => Promise.resolve()),
    addGeofences: jest.fn(() => Promise.resolve()),
    removeGeofence: jest.fn(() => Promise.resolve()),
    removeAllGeofences: jest.fn(() => Promise.resolve()),
    getGeofences: jest.fn(() =>
      Promise.resolve([
        {
          id: 'depot',
          latitude: 42.373,
          longitude: -71.05,
          radius: 200,
          notifyOnEntry: true,
          notifyOnExit: true,
          startTrackingOnTransition: true,
        },
      ])
    ),
    getPendingGeofenceEvents: jest.fn(() =>
      Promise.resolve([
        {
          geofenceId: 'depot',
          action: 'enter',
          location: {
            latitude: 42.373,
            longitude: -71.05,
            accuracy: 12,
            altitude: -1,
            speed: -1,
            heading: -1,
            timestamp: 1_700_000_000_000,
            isMock: false,
          },
          timestamp: 1_700_000_000_000,
        },
      ])
    ),
    isOsGeofencingAvailable: jest.fn(() => Promise.resolve(true)),
    onGeofence: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

const native = NativeBackgroundGeolocation as jest.Mocked<
  typeof NativeBackgroundGeolocation
>;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('getPendingGeofenceEvents', () => {
  it('delegates to the native module and returns the stored events', async () => {
    const events = await getPendingGeofenceEvents();
    expect(native.getPendingGeofenceEvents).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toBeDefined();
    expect(event!.geofenceId).toBe('depot');
    expect(event!.action).toBe('enter');
  });

  it('is exposed on the default export', async () => {
    await BackgroundGeolocation.getPendingGeofenceEvents();
    expect(native.getPendingGeofenceEvents).toHaveBeenCalledTimes(1);
  });
});

describe('isOsGeofencingAvailable', () => {
  it('delegates to the native module and returns its answer', async () => {
    await expect(isOsGeofencingAvailable()).resolves.toBe(true);
    expect(native.isOsGeofencingAvailable).toHaveBeenCalledTimes(1);
  });

  it('is exposed on the default export', async () => {
    await BackgroundGeolocation.isOsGeofencingAvailable();
    expect(native.isOsGeofencingAvailable).toHaveBeenCalledTimes(1);
  });
});

describe('startTrackingOnTransition', () => {
  it('passes through addGeofence untouched', async () => {
    const region: Geofence = {
      id: 'depot',
      latitude: 42.373,
      longitude: -71.05,
      radius: 200,
      startTrackingOnTransition: true,
    };
    await addGeofence(region);
    expect(native.addGeofence).toHaveBeenCalledTimes(1);
    expect(native.addGeofence).toHaveBeenCalledWith(region);
  });

  it('comes back from getGeofences with the region', async () => {
    const regions = await getGeofences();
    expect(regions).toHaveLength(1);
    expect(regions[0]!.startTrackingOnTransition).toBe(true);
  });
});
