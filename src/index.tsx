import { NativeEventEmitter, type EmitterSubscription } from 'react-native';
import NativeBackgroundGeolocation, {
  type GeolocationConfig,
  type GeolocationError,
  type LocationFix,
} from './NativeReactNativeBackgroundGeolocation';

export type { GeolocationConfig, GeolocationError, LocationFix };

export {
  haversineMeters,
  totalDistanceMeters,
  filterByAccuracy,
  durationSeconds,
  averagePaceMinPerKm,
  type Coordinate,
  type GeoFix,
} from './location';
export {
  shouldAcceptFix,
  hasAcceptableAccuracy,
  isChronological,
  isFarEnough,
  DEFAULT_FILTER_OPTIONS,
  type FilterOptions,
  type FixLike,
} from './geo/filter';
export {
  TrackRecorder,
  type TrackFix,
  type Split,
  type RecorderOptions,
} from './geo/recorder';

const eventEmitter = new NativeEventEmitter(
  NativeBackgroundGeolocation as never
);

type RawListener = (...args: readonly Object[]) => unknown;

function addTypedListener<T>(
  event: string,
  listener: (event: T) => void
): EmitterSubscription {
  return eventEmitter.addListener(event, listener as unknown as RawListener);
}

/**
 * Start background location tracking.
 *
 * The app is responsible for holding location permission (and, for true
 * background tracking, the background location permission) before calling
 * this. The promise rejects with code E_PERMISSION when it does not.
 */
export function start(config: GeolocationConfig = {}): Promise<void> {
  return NativeBackgroundGeolocation.start(config);
}

/** Stop tracking and release the native engine. */
export function stop(): Promise<void> {
  return NativeBackgroundGeolocation.stop();
}

/**
 * One-shot position query: ask the OS where the device is right now,
 * without starting continuous tracking.
 */
export function getCurrentPosition(): Promise<LocationFix> {
  return NativeBackgroundGeolocation.getCurrentPosition();
}

/** Whether native tracking is currently running. */
export function isTracking(): Promise<boolean> {
  return NativeBackgroundGeolocation.isTracking();
}

/** Subscribe to fixes while tracking. Returns a subscription to remove. */
export function addLocationListener(
  listener: (fix: LocationFix) => void
): EmitterSubscription {
  return addTypedListener('onLocation', listener);
}

/** Subscribe to native engine errors. Returns a subscription to remove. */
export function addErrorListener(
  listener: (error: GeolocationError) => void
): EmitterSubscription {
  return addTypedListener('onError', listener);
}

export default {
  start,
  stop,
  getCurrentPosition,
  isTracking,
  addLocationListener,
  addErrorListener,
};
