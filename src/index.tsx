import NativeBackgroundGeolocation, {
  type EngineDiagnostics,
  type Geofence,
  type GeofenceEvent,
  type GeolocationConfig,
  type GeolocationError,
  type LocationFix,
  type MotionActivity,
  type ProviderState,
} from './NativeReactNativeBackgroundGeolocation';

export type {
  EngineDiagnostics,
  Geofence,
  GeofenceEvent,
  GeolocationConfig,
  GeolocationError,
  LocationFix,
  MotionActivity,
  ProviderState,
};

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
  isValidCoordinate,
  isPlausibleSpeed,
  DEFAULT_FILTER_OPTIONS,
  type FilterOptions,
  type FixLike,
} from './geo/filter';
export {
  TrackRecorder,
  type TrackFix,
  type Split,
  type TrackSegment,
  type TripSummary,
  type RecorderOptions,
} from './geo/recorder';
export {
  OfflineFixQueue,
  type QueueStorage,
  type OfflineQueueOptions,
  type FlushResult,
  type BatchSender,
} from './geo/offline-queue';
export {
  AdaptiveSampler,
  SamplerController,
  classifyMotion,
  profileForMotion,
  SAMPLING_PROFILES,
  type MotionState,
  type SamplingProfile,
  type SamplingProfileSink,
  type SamplerFix,
  type AdaptiveSamplerOptions,
  type SamplingRecommendation,
} from './geo/sampling';
export { KalmanSmoother, type KalmanSmootherOptions } from './geo/kalman';
export {
  MotionGate,
  GateController,
  DEFAULT_STOP_TIMEOUT_MINUTES,
  type GateActivity,
  type GateSink,
  type GateState,
  type MotionGateOptions,
} from './geo/gating';
export {
  GeofenceEngine,
  GeofenceController,
  type GeofenceFix,
  type GeofenceRegion,
  type GeofenceSink,
  type GeofenceState,
  type GeofenceTransition,
} from './geo/geofence';

type ListenerSubscription = ReturnType<
  typeof NativeBackgroundGeolocation.onLocation
>;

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

/**
 * The engine's own account of itself, over the promise channel:
 * start/stop counts, emit counts, and (iOS) whether the event
 * channel is bound to the running instance. Deliberately a method,
 * not an event: it stays readable when the event path is the thing
 * that is broken.
 */
export function getDiagnostics(): Promise<EngineDiagnostics> {
  return NativeBackgroundGeolocation.getDiagnostics();
}

/**
 * Register a circular region to watch for entries and exits, or
 * replace the region already registered under the same id (which
 * resets its state, so its next determination is silent again).
 * Registration is independent of tracking: on Android regions are
 * evaluated while tracking runs, and registered with the OS
 * (GeofencingClient, when Play Services is available) while tracking
 * is stopped, so entries and exits can wake the app; on iOS they
 * are also monitored by the OS, which can deliver events after a
 * relaunch. See the README's Geofencing section.
 */
export function addGeofence(geofence: Geofence): Promise<void> {
  return NativeBackgroundGeolocation.addGeofence(geofence);
}

/** Register several regions at once, or replace them by id. */
export function addGeofences(geofences: Geofence[]): Promise<void> {
  return NativeBackgroundGeolocation.addGeofences(geofences);
}

/** Unregister a region by id. Unknown ids are ignored. */
export function removeGeofence(id: string): Promise<void> {
  return NativeBackgroundGeolocation.removeGeofence(id);
}

/** Unregister every region. */
export function removeAllGeofences(): Promise<void> {
  return NativeBackgroundGeolocation.removeAllGeofences();
}

/** The registered regions, with notification defaults applied. */
export function getGeofences(): Promise<Geofence[]> {
  return NativeBackgroundGeolocation.getGeofences();
}

/**
 * Transitions the OS delivered while JS was down (Android
 * OS-registered geofences only). Reading them clears the store, so
 * call this once on app start as the catch-up for events that fired
 * while the app was dead. iOS returns an empty list: region events
 * there are delivered live on relaunch.
 */
export function getPendingGeofenceEvents(): Promise<GeofenceEvent[]> {
  return NativeBackgroundGeolocation.getPendingGeofenceEvents();
}

/**
 * Whether OS-registered geofences can wake the app while tracking
 * is stopped. On Android this is false without Play Services; on
 * iOS it is false when region monitoring is unavailable. False does
 * not mean geofences are broken: regions still evaluate while
 * tracking runs.
 */
export function isOsGeofencingAvailable(): Promise<boolean> {
  return NativeBackgroundGeolocation.isOsGeofencingAvailable();
}

/**
 * Subscribe to fixes while tracking. Returns a subscription to remove.
 *
 * With codegen EventEmitter properties, the spec property itself is the
 * subscribe function. Do NOT route this through NativeEventEmitter: its
 * legacy addListener call throws inside the new-architecture TurboModule
 * invocation layer and aborts the app (found the hard way, build 7).
 */
export function addLocationListener(
  listener: (fix: LocationFix) => void
): ListenerSubscription {
  return NativeBackgroundGeolocation.onLocation(listener);
}

/**
 * Subscribe to native engine errors. Returns a subscription to remove.
 * Events with code 0 are diagnostics, not errors: the engine
 * narrating itself (session start, gate transitions, fix counters).
 */
export function addErrorListener(
  listener: (error: GeolocationError) => void
): ListenerSubscription {
  return NativeBackgroundGeolocation.onError(listener);
}

/**
 * Subscribe to motion activity changes while tracking: the OS motion
 * hardware reporting still, walking, running, cycling, or driving.
 * Returns a subscription to remove.
 */
export function addMotionListener(
  listener: (activity: MotionActivity) => void
): ListenerSubscription {
  return NativeBackgroundGeolocation.onMotionChange(listener);
}

/**
 * Subscribe to provider and authorization changes: GPS switched off,
 * permission revoked, permission upgraded. Returns a subscription to
 * remove.
 */
export function addProviderListener(
  listener: (state: ProviderState) => void
): ListenerSubscription {
  return NativeBackgroundGeolocation.onProviderChange(listener);
}

/**
 * Subscribe to geofence entries and exits. Events fire natively on
 * both platforms under the rules in src/geo/geofence.ts: the first
 * determination of a region is silent, and events fire only on
 * transitions between established states. Returns a subscription to
 * remove.
 */
export function addGeofenceListener(
  listener: (event: GeofenceEvent) => void
): ListenerSubscription {
  return NativeBackgroundGeolocation.onGeofence(listener);
}

export default {
  start,
  stop,
  getCurrentPosition,
  isTracking,
  getDiagnostics,
  addGeofence,
  addGeofences,
  removeGeofence,
  removeAllGeofences,
  getGeofences,
  getPendingGeofenceEvents,
  isOsGeofencingAvailable,
  addLocationListener,
  addErrorListener,
  addMotionListener,
  addProviderListener,
  addGeofenceListener,
};
