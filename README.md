# @nobody-os/react-native-background-geolocation

Open-source background geolocation for React Native: continuous background
location tracking for iOS and Android, MIT licensed.

The React Native ecosystem's serious background-location library is
commercial. This one is not, and never will be: MIT, modern (TurboModules,
the new architecture), TypeScript-first, and tested. It is built and
dogfooded by a runner, for anyone building run, walk, hike, or delivery
tracking into a React Native app.

## Status

v0.1: the contract, the engines, and the brains.

- **Contract:** a typed TurboModule spec (`start`, `stop`,
  `getCurrentPosition`, `isTracking`) with `onLocation` / `onError` events,
  codegen-verified for both platforms.
- **Engines:** iOS on `CLLocationManager` (background updates enabled),
  Android on the platform `LocationManager` (no Play Services dependency).
- **Brains:** a pure TypeScript layer any app can use on top of the fix
  stream: haversine distance, GPS fix filtering (accuracy, jitter,
  out-of-order), and a `TrackRecorder` that builds distance, moving vs
  stopped time, and per-kilometer splits. This layer is fully unit-tested
  and runs anywhere, including CI on a machine with no phone attached.

## Installation

```sh
npm install @nobody-os/react-native-background-geolocation
# or
yarn add @nobody-os/react-native-background-geolocation
```

### Permissions

Your app owns the permission prompts; the library owns the tracking.

- **Android:** the library's manifest declares fine/coarse/background
  location and foreground-service permissions. Request
  `ACCESS_FINE_LOCATION` at runtime (and background location separately)
  before calling `start`.
- **iOS:** add `NSLocationWhenInUseUsageDescription` and
  `NSLocationAlwaysAndWhenInUseUsageDescription` to your Info.plist and
  enable the `location` background mode. The example app shows both.

### iOS: "While Using" vs "Always", honestly

iOS gives your user two meaningful choices, and they are not equal for
a tracking library. Pick the one your app actually needs, and ask for
"Always" only when you use what it unlocks.

| Capability | While Using | Always |
| --- | --- | --- |
| Track while the app is open | Yes | Yes |
| Keep tracking with the app in the background | Yes | Yes |
| Survive the user swiping the app away | No | Yes (significant-change relaunch + state restoration) |
| Resume by itself after iOS terminates the app | No | Yes |
| Extra system prompts and periodic reminders to the user | No | Yes |

Practical guidance:

- A workout tracker that only records while the user keeps the app
  alive can live on "While Using", but one swipe ends the session for
  good. If losing a long run to an accidental swipe is unacceptable,
  you need "Always", and since v0.1.4 this library resumes the session
  automatically after a system relaunch when it has it.
- iOS only ever offers the "Always" upgrade after the user has granted
  "While Using" and the app has used it, and Apple reviews apps that
  request it. Explain the benefit in your usage-description strings in
  plain words, for example: "Your runs keep recording if the app is
  closed, so a long run is never lost."
- While tracking in the background the library shows the system
  background-location indicator, so the user can always see that
  tracking is live.

### Android: the notification is part of the deal

Background tracking runs in a foreground service, which Android
requires to show a persistent notification. That is a feature, not
fine print: the user can always see that tracking is on. Set
`notificationTitle` and `notificationText` in the start config so the
notification speaks in your app's voice. On Android 13+ the
notification's visibility needs the `POST_NOTIFICATIONS` runtime
permission (declared in the library manifest); the service still runs
without it, but the user will not see the notification in the drawer.

## Usage

```ts
import BackgroundGeolocation, {
  TrackRecorder,
} from '@nobody-os/react-native-background-geolocation';

const recorder = new TrackRecorder();

const subscription = BackgroundGeolocation.addLocationListener((fix) => {
  recorder.addFix(fix);
  console.log(
    `${(recorder.distanceMeters / 1000).toFixed(2)} km`,
    `pace ${recorder.averagePaceSecondsPerKm.toFixed(0)} s/km`
  );
});

await BackgroundGeolocation.start({
  desiredAccuracy: 'high', // GPS, for run/walk tracking
  distanceFilter: 10, // meters between fixes
});

// Later, when the workout ends:
await BackgroundGeolocation.stop();
subscription.remove();

// One-shot query, no tracking:
const fix = await BackgroundGeolocation.getCurrentPosition();
```

## API

| Function | Description |
| --- | --- |
| `start(config)` | Start background tracking. Config: `desiredAccuracy` (`'high'` / `'balanced'` / `'low'`), `distanceFilter` (m), `interval` / `fastestInterval` (ms, Android), `stopTimeout` (min, see below), `debug`. |
| `stop()` | Stop tracking and release the native engine. |
| `getCurrentPosition()` | One-shot position query: ask the OS where the device is right now. |
| `isTracking()` | Whether native tracking is currently running. |
| `addLocationListener(cb)` | Subscribe to fixes while tracking. Returns a subscription with `.remove()`. |
| `addErrorListener(cb)` | Subscribe to native errors (`code` 1 = permission denied, 2 = position unavailable, 3 = timeout). |
| `addMotionListener(cb)` | Subscribe to motion activity changes while tracking: `still`, `walking`, `running`, `cycling`, `driving`, from the OS motion hardware (CoreMotion on iOS; accelerometer + step counter on Android). |
| `addProviderListener(cb)` | Subscribe to provider and authorization changes: GPS or network provider toggled, permission granted, upgraded, or revoked. |

Plus the pure layer, exported from the same package: `haversineMeters`,
`totalDistanceMeters`, `filterByAccuracy`, `shouldAcceptFix`,
`TrackRecorder` (with `serialize()` / `TrackRecorder.restore()` session
persistence), `KalmanSmoother`, `AdaptiveSampler` with
`SamplerController`, `MotionGate` with `GateController`,
`OfflineFixQueue`, and their types.

### Stop detection (`stopTimeout`)

Tracking pauses itself when the device sits still. After
`stopTimeout` minutes of detected stillness (from the OS motion
hardware), the native engines stop the GPS subscription while keeping
motion detection alive; the first real movement resumes recording
immediately. `stopTimeout` defaults to **5 minutes** when omitted;
set it to `0` to disable stop detection and record continuously, or
to any positive number of minutes to use that budget. An `unknown`
motion classification never pauses recording. On iOS,
significant-change monitoring stays armed while paused, so a long
still period followed by real travel reopens recording (and can
relaunch a terminated app, with "Always" authorization) as before.

### Offline queue

Tracking does not stop where coverage does. `OfflineFixQueue` holds
fixes through a storage adapter your app supplies (AsyncStorage, MMKV,
a file) and delivers them oldest-first in batches when a sender
succeeds:

```ts
import { OfflineFixQueue } from '@nobody-os/react-native-background-geolocation';

const queue = new OfflineFixQueue({ storage: myStorageAdapter });
await queue.init(); // restores any backlog from before a restart
await queue.enqueue(fix); // per accepted fix, online or not
const { sentCount, remainingCount } = await queue.flush((batch) =>
  api.postFixes(batch)
);
```

A batch leaves the queue only after the sender accepts it; a failure
keeps everything unsent, persisted, ready for the next attempt.

## Roadmap

The full plan lives in [ROADMAP.md](ROADMAP.md) and in the issue
tracker. The short version:

- **v0.2:** Android foreground service and iOS state restoration, so
  tracking survives the app being swiped away or terminated.
- **v0.3:** Activity-aware sampling and an offline fix queue with batch
  sync, for battery life and reliability.
- **v0.4:** Geofencing events, free like everything else here.
- Geofencing aside: GPX import/export helpers and a MapLibre-based
  example with live route drawing are also on the list.

## Development

```sh
yarn          # install dependencies
yarn test     # unit tests (pure TypeScript, no phone needed)
yarn typecheck
yarn lint
yarn prepare  # build the library with bob
```

The example app (`example/`) is the test bench: it requests permission,
tracks, and shows live distance from the `TrackRecorder`.

## Contributing

- [Development workflow](CONTRIBUTING.md#development-workflow)
- [Sending a pull request](CONTRIBUTING.md#sending-a-pull-request)
- [Code of conduct](CODE_OF_CONDUCT.md)

## License

MIT

---

Made with [create-react-native-library](https://github.com/callstack/react-native-builder-bob)
