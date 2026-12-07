# Roadmap

`@nobody-os/react-native-background-geolocation` is a free, MIT-licensed
background geolocation library for React Native: no license key, no
paywall, no phone-home. This roadmap is the public plan. Work is tracked
in GitHub issues; versions below are targets, not promises.

## Shipped

- **v0.1.x** — TurboModule core (new architecture): `start`, `stop`,
  `getCurrentPosition`, `isTracking`, `onLocation` / `onError` events.
  Android via platform `LocationManager` (no Play Services dependency),
  iOS via `CLLocationManager`. Pure TypeScript layer: haversine math,
  fix filtering, and a `TrackRecorder`. Jest suite, CI on every push,
  automatic npm publishing with provenance.

## v0.2 — Survive the background

The release that makes tracking trustworthy on real phones.

- **Android foreground service** with a persistent notification, so a
  long pocketed run is not throttled or killed by the OS.
  *(Shipped early in v0.1.3, with `notificationTitle` / `notificationText`
  config options.)*
- **iOS state restoration**: if the system terminates the app mid-track,
  relaunch and resume the session instead of losing it.
  *(Shipped early in v0.1.4: tracking intent and config persist across
  termination, significant-change monitoring relaunches the app, and the
  session resumes on bridge startup. Requires "Always" authorization.)*
- **Android Fused Location Provider** as an opt-in alternative engine,
  keeping the platform `LocationManager` default dependency-free.

## v0.3 — Battery and offline

- **Activity-aware adaptive sampling**: widen intervals and relax
  accuracy when the device is still, tighten them in motion.
  *(Policy core shipped early in v0.1.8: `AdaptiveSampler` classifies
  motion from fix speeds (deriving speed from movement when the OS
  reports none) and recommends a per-state sampling profile, with a
  sticky still state so a water stop never relaxes a run's GPS. The
  app applies a profile when the recommendation changes; native-side
  automatic application remains future work.)*
- **Offline queue**: persist fixes locally when there is no network and
  deliver them in batches when connectivity returns.
  *(Core shipped early in v0.1.6: `OfflineFixQueue` in the TypeScript
  layer, with a caller-supplied storage adapter, oldest-first batch
  flush, and failure-safe persistence.)*
- **Trip persistence**: a session's recorder state survives the app
  being killed, so a resumed track keeps its distance, splits, and
  segments. *(Shipped in v0.1.10: `TrackRecorder.serialize()` /
  `TrackRecorder.restore()`, replay-based so the restored summary is
  exact.)*
- **Sampler auto-application**: recommendations apply themselves.
  *(Controller shipped in v0.1.10: `SamplerController` invokes a sink
  only when the profile changes, including the first fix.)*

## v0.4 — Places

- **Geofencing**: region enter/exit events on iOS (`CLCircularRegion`)
  and Android (Geofencing API), exposed through the same event pattern
  as location fixes. This is a headline feature other libraries paywall.

## Fusion (in progress)

The goal: the best fix a phone can produce, from every signal it has.

- **Kalman smoothing**: every fix blended into a running position
  estimate, weighted by its own accuracy, so jitter collapses and the
  drawn path follows the true one. *(Shipped in v0.1.9 as
  `KalmanSmoother` in the pure TypeScript layer.)*
- **Motion activity events**: the OS motion coprocessors (iOS
  CoreMotion, Android activity recognition and sensors) exposed as an
  event stream, so apps and the adaptive sampler react to real motion
  instead of guessing from GPS speed. *(Shipped in v0.2.0:
  `onMotionChange` / `addMotionListener`. iOS classifies with
  CoreMotion; Android fuses the accelerometer and step counter, no
  Play Services required.)*
- **Fused positioning**: on Android, the Fused provider (GPS, WiFi,
  cell, Bluetooth fused by the OS) as the opt-in engine (see v0.2);
  on iOS, CoreLocation's own fusion, tuned for tracking.

## Pure-layer intelligence (any release)

- **Pause detection**: a stop longer than a configurable threshold ends
  the current trip segment.
- **Trip summaries**: distance, duration, moving time, average pace,
  elevation gain — computed in the TypeScript layer on top of
  `TrackRecorder`.
- **Mock-location detection** surfaced on each fix where the platform
  provides it. *(Shipped early in v0.1.5 as the `isMock` flag on every
  fix: Android `isFromMockProvider`, iOS `sourceInformation`.)*

## Testing strategy

- **Launch smoke test in CI**: the example app is built for the iOS
  Simulator and launched on every push. A launch crash can never ship
  silently again (learned the hard way on Dec 6, 2026).
- **JS API contract tests** for the public surface: subscription
  cleanup, start/stop idempotency, error propagation through `onError`.
  *(First pass shipped in v0.1.5: delegation, config pass-through,
  rejection propagation, and listener subscription contracts.)*
- **Filter edge cases**: teleport jumps, out-of-order timestamps, GPS
  drift while stationary, antimeridian crossings.
  *(Boundary pass shipped in v0.1.5: accuracy and distance thresholds,
  NaN accuracy, timestamp ties, zero-option configurations. Teleport
  rejection shipped in v0.1.7: a plausible-speed rule plus coordinate
  validity in `shouldAcceptFix`, so a glitch fix kilometers away no
  longer corrupts the recorded distance. Antimeridian crossings
  remain.)*
- **Android emulator smoke test**: same idea as iOS, scheduled rather
  than per-push if runtime demands it.

## Documentation

- **Permissions guide**: "Always" vs "While Using" on iOS, background
  location permission on Android — what survives a force-close, what
  survives a reboot, and what to ask the user for, written from real
  integration experience.
- A complete API reference table in the README, kept in sync with the
  TypeScript types.
