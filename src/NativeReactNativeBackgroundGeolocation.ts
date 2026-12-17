import { TurboModuleRegistry, type TurboModule } from 'react-native';
import type { EventEmitter } from 'react-native/Libraries/Types/CodegenTypes';

/**
 * Codegen spec for the ReactNativeBackgroundGeolocation TurboModule.
 *
 * This file is the contract between TypeScript and the native engines.
 * React Native's codegen generates the Kotlin and Objective-C++ bindings
 * from the types declared here, so every public type must stay
 * codegen-compatible (plain object type aliases, no interfaces for data).
 */

export type GeolocationConfig = {
  /**
   * Accuracy profile: 'high' (GPS, for run/walk tracking),
   * 'balanced' (default), or 'low' (network/cell, battery-sipping).
   */
  desiredAccuracy?: string;
  /** Minimum distance in meters between fixes. Default 10. */
  distanceFilter?: number;
  /** Android: desired interval in milliseconds between fixes. Default 5000. */
  interval?: number;
  /** Android: fastest interval in milliseconds the app will accept. Default 2000. */
  fastestInterval?: number;
  /**
   * Minutes of detected stillness after which tracking pauses itself
   * (stop detection). Set to 0 to disable. Default 5.
   */
  stopTimeout?: number;
  /** Verbose native logging while developing. Default false. */
  debug?: boolean;
  /**
   * Android: title of the persistent notification shown while the
   * foreground tracking service runs. Default 'Location tracking active'.
   */
  notificationTitle?: string;
  /**
   * Android: body text of the persistent foreground-service notification.
   * Default 'Your location is being recorded.'
   */
  notificationText?: string;
};

export type LocationFix = {
  latitude: number;
  longitude: number;
  /** Horizontal accuracy in meters (radius of uncertainty). */
  accuracy: number;
  /** Altitude in meters above sea level, or -1 when unavailable. */
  altitude: number;
  /** Speed in meters per second, or -1 when unavailable. */
  speed: number;
  /** Heading in degrees clockwise from north, or -1 when unavailable. */
  heading: number;
  /** Milliseconds since the Unix epoch, as reported by the OS. */
  timestamp: number;
  /**
   * True when the OS believes this fix was simulated (mock location on
   * Android, a software simulator on iOS) rather than measured.
   * Optional: older engines may not report it.
   */
  isMock?: boolean;
};

export type EngineDiagnostics = {
  /**
   * iOS only: whether the codegen EventEmitter callback is bound to
   * the running native instance — i.e. whether a SpecJSI was ever
   * constructed against it, so native events have somewhere to go.
   * False after start() means the instance executing methods is not
   * the instance JS events are bound to (or none is). Android's
   * emitter has no equivalent signal and omits the field.
   */
  eventChannelAttached?: boolean;
  /** Times start() has run on this native instance. */
  startCount: number;
  /** Times stop() has run on this native instance. */
  stopCount: number;
  /** Times the engine emitted on its error/diagnostic channel. */
  errorsEmitted: number;
  /** Times the engine emitted a location fix while tracking. */
  locationsEmitted: number;
  /** Whether tracking is currently running. */
  tracking: boolean;
  /** Location authorization at query time (same strings as ProviderState). */
  authorization: string;
};

export type GeolocationError = {
  /**
   * 1 = permission denied, 2 = position unavailable, 3 = timeout.
   * 0 = diagnostic, not an error: the engine narrating itself
   * (session start, gate transitions, fix counters) so an app can
   * show what the engine did in its own logs.
   */
  code: number;
  message: string;
};

export type ProviderState = {
  /** Whether the GPS provider is enabled (iOS: location services on). */
  gpsEnabled: boolean;
  /** Whether the network provider is enabled (iOS: location services on). */
  networkEnabled: boolean;
  /**
   * Location authorization as the user has set it:
   * 'always', 'whenInUse', 'denied', 'restricted', or 'notDetermined'.
   */
  authorization: string;
  /** Milliseconds since the Unix epoch when this state was observed. */
  timestamp: number;
};

export type MotionActivity = {
  /**
   * What the motion hardware believes the device is doing:
   * 'still', 'walking', 'running', 'cycling', 'driving', or 'unknown'.
   * iOS reports all six from CoreMotion; Android classifies from the
   * accelerometer and step counter, so it reports still/walking/running.
   */
  activity: string;
  /** OS confidence: 0 = low, 1 = medium, 2 = high. */
  confidence: number;
  /** Milliseconds since the Unix epoch when the activity began. */
  timestamp: number;
};

export type Geofence = {
  /** Consumer-chosen identifier, unique within the registry. */
  id: string;
  /** Center latitude in degrees. */
  latitude: number;
  /** Center longitude in degrees. */
  longitude: number;
  /**
   * Radius in meters. On iOS the value is clamped to the OS maximum
   * region monitoring distance; the practical minimum is ~100 m (see
   * the README's Geofencing section).
   */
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
  /**
   * Android only, ignored on iOS: when an OS-registered geofence
   * fires while tracking is stopped, start the foreground tracking
   * service for this region's transitions. Default false. On
   * Android 12+ the OS may refuse a background service start; the
   * library then posts a tap-to-start notification instead (see the
   * README's Geofencing section).
   */
  startTrackingOnTransition?: boolean;
};

export type GeofenceEvent = {
  /** The id of the region that was entered or exited. */
  geofenceId: string;
  /** 'enter' or 'exit'. */
  action: string;
  /**
   * The fix that triggered the transition. iOS region-callback events
   * (no fix involved) carry the last known fix instead, or a
   * synthetic fix at the region center when no fix is known yet.
   */
  location: LocationFix;
  /** Milliseconds since the Unix epoch when the transition was observed. */
  timestamp: number;
};

export interface Spec extends TurboModule {
  /** Start background tracking with the given configuration. */
  start(config: GeolocationConfig): Promise<void>;
  /** Stop tracking and release native resources. */
  stop(): Promise<void>;
  /** One-shot position query: ask the OS where the device is right now. */
  getCurrentPosition(): Promise<LocationFix>;
  /** Whether native tracking is currently running. */
  isTracking(): Promise<boolean>;
  /**
   * The engine's own account of itself, over the promise channel:
   * start/stop counts, emit counts, and (iOS) whether the event
   * channel JS listens on is bound to this instance. Exists so a
   * dead event path can be diagnosed even when events themselves
   * are the thing that is broken.
   */
  getDiagnostics(): Promise<EngineDiagnostics>;

  /** Register a circular region to watch, or replace one by id. */
  addGeofence(geofence: Geofence): Promise<void>;
  /** Register several regions at once, or replace them by id. */
  addGeofences(geofences: Array<Geofence>): Promise<void>;
  /** Unregister a region by id. Unknown ids are ignored. */
  removeGeofence(id: string): Promise<void>;
  /** Unregister every region. */
  removeAllGeofences(): Promise<void>;
  /** The registered regions, with notification defaults applied. */
  getGeofences(): Promise<Array<Geofence>>;

  /**
   * Transitions the OS delivered while JS was down (Android
   * OS-registered geofences only): enter/exit events the broadcast
   * receiver persisted because no JS runtime was listening. Reading
   * them clears the store — call this on app start as the catch-up,
   * the way getSyncState() is the catch-up for background sync.
   * iOS delivers region events live on relaunch, so this returns an
   * empty list there.
   */
  getPendingGeofenceEvents(): Promise<Array<GeofenceEvent>>;
  /**
   * Whether OS-registered geofences can wake the app while tracking
   * is stopped: on Android Play Services must be available
   * (GoogleApiAvailability SUCCESS); on iOS region monitoring must
   * be available. False means regions still work, but only while
   * tracking runs (the in-app evaluator).
   */
  isOsGeofencingAvailable(): Promise<boolean>;

  /** Fires for every accepted fix while tracking. */
  readonly onLocation: EventEmitter<LocationFix>;
  /** Fires when the native engine reports an error. */
  readonly onError: EventEmitter<GeolocationError>;
  /**
   * Fires when the device's motion activity changes while tracking
   * (still to walking, walking to running, and so on), as classified by
   * the OS motion coprocessor or the platform sensors.
   */
  readonly onMotionChange: EventEmitter<MotionActivity>;
  /**
   * Fires when a location provider is enabled or disabled, or when the
   * app's location authorization changes, so an app learns immediately
   * that GPS was switched off or permission was revoked instead of
   * wondering why fixes stopped.
   */
  readonly onProviderChange: EventEmitter<ProviderState>;
  /**
   * Fires when the device enters or exits a registered geofence.
   * Both native engines run the state machine described in
   * src/geo/geofence.ts (including the silent first determination),
   * so events fire while backgrounded on Android and, with "Always"
   * authorization, after an iOS relaunch.
   */
  readonly onGeofence: EventEmitter<GeofenceEvent>;
}

export default TurboModuleRegistry.getEnforcing<Spec>(
  'ReactNativeBackgroundGeolocation'
);
