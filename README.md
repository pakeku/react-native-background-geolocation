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

### Expo (config plugin)

If your app is managed Expo, add the plugin to `app.json` instead of
editing the native files by hand. No separate install, the plugin
ships in the package:

```json
{
  "expo": {
    "plugins": ["@nobody-os/react-native-background-geolocation"]
  }
}
```

On `expo prebuild` it writes the six Android permissions and the
foreground-service entry, both iOS usage descriptions, and the
`location` background mode.

| Prop | Default | What it does |
| --- | --- | --- |
| `locationAlways` | `true` | Android only. `false` removes `ACCESS_BACKGROUND_LOCATION`. iOS always requests Always authorization, so this changes nothing there. |
| `locationWhenInUseUsageDescription` | `"This app uses your location to track runs and walks in the background."` | `NSLocationWhenInUseUsageDescription` |
| `locationAlwaysUsageDescription` | `"This app uses your location in the background to track runs and walks with the screen off."` | `NSLocationAlwaysAndWhenInUseUsageDescription` |

The `location` background mode is always set, there is no prop for
it.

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
notification speaks in your app's voice. They are runtime-only
options, the plugin does not write them anywhere. On Android 13+ the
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
| `addGeofence(geofence)` | Register a circular region (`{id, latitude, longitude, radius, notifyOnEntry?, notifyOnExit?, startTrackingOnTransition?}`) to watch, or replace one by id. See Geofencing below. |
| `addGeofences(geofences)` | Register several regions at once, or replace them by id. |
| `removeGeofence(id)` | Unregister a region by id. Unknown ids are ignored. |
| `removeAllGeofences()` | Unregister every region. |
| `getGeofences()` | The registered regions, with notification defaults applied. |
| `getPendingGeofenceEvents()` | Transitions the OS delivered while JS was down (Android only; iOS returns `[]`). Reading them clears the store — call once on app start. |
| `isOsGeofencingAvailable()` | Whether OS-registered geofences can wake the app while tracking is stopped. |
| `addGeofenceListener(cb)` | Subscribe to geofence entries and exits. Returns a subscription with `.remove()`. |

Plus the pure layer, exported from the same package: `haversineMeters`,
`totalDistanceMeters`, `filterByAccuracy`, `shouldAcceptFix`,
`TrackRecorder` (with `serialize()` / `TrackRecorder.restore()` session
persistence), `KalmanSmoother`, `AdaptiveSampler` with
`SamplerController`, `MotionGate` with `GateController`,
`GeofenceEngine` with `GeofenceController`, `OfflineFixQueue`, and
their types.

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

### Geofencing

Register circular regions and hear about crossings as they happen:

```ts
await BackgroundGeolocation.addGeofence({
  id: 'home',
  latitude: 42.3601,
  longitude: -71.0589,
  radius: 150, // meters
  // notifyOnEntry / notifyOnExit default to true; set either to
  // false to mute that direction (the state still tracks).
});

const subscription = BackgroundGeolocation.addGeofenceListener((event) => {
  // event: { geofenceId, action: 'enter' | 'exit', location, timestamp }
  console.log(`${event.action} ${event.geofenceId}`);
});
```

Events fire natively on both platforms, under one set of rules (the
policy is stated once, in `src/geo/geofence.ts`, and exported as
`GeofenceEngine` / `GeofenceController` for consumers who want to
evaluate fences against their own fix stream):

- A fix counts as evidence only when its accuracy is 50 m or better.
  A fix is *definitely inside* when distance + accuracy fits the
  radius and *definitely outside* when distance − accuracy clears it;
  between those bounds the region keeps its prior state, so a device
  sitting on the fence line does not flap enter/exit.
- **The first determination is silent.** When a region is registered
  (or its definition replaced), the first fix or OS callback that
  places the device only establishes the state — no event. Events
  fire only on crossings observed after that, so registering a fence
  around the user's current location never synthesizes an "enter".

Platform notes:

- **iOS** evaluates every delivered fix *and* hands regions to
  CoreLocation's region monitoring, whose callbacks are treated as
  authoritative determinations of the same state machine. iOS
  monitors at most **20 regions per app**: when more are registered,
  the 20 nearest the last known location are monitored (fix
  evaluation still covers all of them), and the monitored set
  refreshes as the device moves. A monitored radius is clamped to
  the OS maximum region monitoring distance. Region-callback events
  carry the last known fix as their `location`, or a synthetic fix
  at the region center when no fix is known yet. Regions persist
  across relaunches and are restored when the app comes back;
  delivering their events in the background requires **"Always"**
  authorization, like tracking restoration. Treat **~100 m as the
  practical minimum radius**: smaller fences are inside GPS noise.
- **Android** evaluates regions inside the foreground service's fix
  pipeline while tracking runs, and registers them with the OS
  (Play Services `GeofencingClient`) while tracking is stopped, so
  entries and exits can wake the app without 24/7 tracking. The OS
  keeps the registration across process death; the registry itself
  persists natively and is re-registered after a reboot. When
  tracking starts again the OS set is dropped, so a crossing can
  never fire twice. OS events carry the triggering fix, or a
  synthetic fix at the region center when the OS delivers none.
  Treat **~100 m as the practical minimum radius**, and note the OS
  accepts at most **100 regions per app** (the first 100 in
  registration order win).

### OS geofences on Android (wake while stopped)

The OS path is the point of registering regions: arrival and
departure use cases without running the tracker all day. It works
like this:

- **When it applies.** While tracking runs, the in-app evaluator
  owns the regions. The moment `stop()` is called (or a region is
  registered while stopped), the regions go to the OS. The switch is
  automatic; the JS API is one shape either way.
- **Play Services.** OS registration needs Play Services
  (`GoogleApiAvailability` SUCCESS). The dependency is
  `compileOnly`: it never ships in the AAR, and every call site is
  gated on availability, so de-Googled builds stay clean and
  `isOsGeofencingAvailable()` reports `false` there. An app opts in
  by adding the dependency itself (the example app does):
  `implementation("com.google.android.gms:play-services-location:21.3.0")`
  in its `build.gradle`. Without that line the client classes are
  absent at runtime and the OS path stays inactive. Without Play
  Services, regions still work — only while tracking runs, through
  the evaluator. Headless JS is out of scope: there is no
  background JS task on wake.
- **Permissions.** OS geofences need background location
  (`ACCESS_BACKGROUND_LOCATION`): the OS will not deliver
  transitions to a stopped app without it. The Expo config plugin
  writes it when `locationAlways` is on (the default).
- **Events while JS is down.** A transition that fires with no JS
  runtime is persisted, not lost. Call `getPendingGeofenceEvents()`
  once on app start to read and clear them — the catch-up, the way
  `getSyncState()` is the catch-up for background sync. When JS is
  up, the same events arrive live through `addGeofenceListener`;
  an event is never both stored and emitted, so the catch-up cannot
  duplicate a live delivery.
- **Starting tracking on a transition.** Set
  `startTrackingOnTransition: true` on a region and the wake starts
  the foreground tracking service (with its defaults; call `start()`
  when the app comes to the foreground to take over the session).
  Android 12+ may refuse a background service start; the library
  then posts a tap-to-start notification instead. Default `false`.
- **Battery.** OS geofences are hardware-batched by the OS and cost
  far less than continuous tracking — that is the reason to use them
  instead of leaving the tracker on. No continuous GPS runs while
  stopped.
- **Limits worth knowing.** A user force-stop (swipe away in
  Settings, not the recents swipe) blocks broadcasts until the user
  manually relaunches the app — that is an Android platform rule,
  not this library. Registration uses initial trigger 0, so
  registering a fence around the current location never synthesizes
  an "enter"; only genuine crossings after registration fire.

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

### Background sync (optional `/sync` import)

`OfflineFixQueue` above needs JS alive: your app wires storage and
calls `flush()`. When the JS runtime is terminated — the app swiped
away, the OS reclaiming the process — fixes stop reaching your
server. If you run a fleet or passive tracking and need uploads that
survive app kill, use the native sync module instead:

```ts
import {
  configureSync,
  syncNow,
  getSyncState,
  addSyncUploadListener,
  addSyncErrorListener,
} from '@nobody-os/react-native-background-geolocation/sync';

await configureSync({
  url: 'https://your-server.example.com/fixes',
  headers: { Authorization: 'Bearer …' },
  batchSize: 50,
  deviceId: 'van-7',
});

// Later, while JS is alive:
const { uploadedCount, remainingCount } = await syncNow();
const state = await getSyncState(); // queueDepth, lastUploadAt, lastError
addSyncUploadListener((e) => console.log('uploaded', e.uploadedCount));
addSyncErrorListener((e) => console.warn('sync failed', e.message));
```

The queue and the uploader live in the native engine, not in JS.
Every accepted fix is written to a persistent on-device queue
(append-only file, oldest first) the moment the engine delivers it,
and batches upload in the background. The queue mirrors
`OfflineFixQueue`'s semantics: a batch leaves the queue only after
the server answers HTTP 2xx; any other outcome keeps the batch
queued and retries with exponential backoff (base delay doubled per
consecutive failure, capped at the max). The only other removal
paths are the max-size trim (oldest first) and an explicit
`clearSyncQueue()`.

**When you need this vs `OfflineFixQueue`:** use the JS queue when
your app is normally open and you want full control of storage and
sending in TypeScript. Use `/sync` when fixes must keep flowing
while the app is closed or terminated — fleet tracking, passive
logging, anything where the phone, not the user, is the operator.

**Payload.** The default body is
`{"fixes":[{latitude, longitude, accuracy, altitude, speed, heading,
timestamp, isMock}, …],"deviceId":"…"}` (or `"deviceId":null` when
unset), with `timestamp` in epoch milliseconds. `bodyTemplate`
replaces that shape: `{fixes}` becomes the fixes array,
`{deviceId}` the JSON-encoded device id. `method` is `POST` by
default (`PUT` also accepted). There is no server component and no
opinion on your backend beyond this default payload.

**What each OS actually allows, honestly.** Sync is fully inert
until `configureSync()` is called: nothing is queued, nothing is
uploaded, no timers run. The config persists natively, so a
restarted service or a relaunched app resumes without JS.

- **Android:** the foreground service survives the app being swiped
  away, and a system kill restarts it (`START_STICKY`) into a
  process with no JS runtime — the service re-reads the persisted
  config and keeps recording and uploading. Uploads also fire when a
  network appears. A *user* force-stop is different: the system will
  not restart anything until the user opens the app again.
- **iOS:** after a system termination, iOS relaunches the app for
  significant location changes (requires "Always" authorization and
  the location background mode, which this library already sets up),
  tracking resumes, and any backlog flushes. A *user* force-kill
  (swiping up in the app switcher) disables OS relaunch entirely —
  Apple documents this, and no library can work around it. While
  the app is terminated, uploads happen on fix arrivals, the retry
  timer, and relaunch; there is no background network-change trigger
  on iOS.

Events (`onSyncUpload`, `onSyncError`) are best-effort: when JS is
down, uploads still happen and no event is delivered.
`getSyncState()` is how JS catches up when it returns. The library
declares the `INTERNET` permission (a normal permission — no runtime
prompt, no user-visible change); it is only used by the `/sync`
uploader, and only after `configureSync()`. The demo endpoint is
plain HTTP to a local catcher; the example app permits cleartext
only to `10.0.2.2` and `localhost` via a network security config —
use HTTPS for a real endpoint.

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
- **Next, parity where it counts** (tracked as issues):
  - [`setConfig`](https://github.com/pakeku/react-native-background-geolocation/issues/19) — retune a running engine in place, no stop/start cycle.
  - [`changePace`](https://github.com/pakeku/react-native-background-geolocation/issues/20) — a manual override of the motion gate, for when the user knows better than the sensors.
  - [Odometer](https://github.com/pakeku/react-native-background-geolocation/issues/21) — a native cumulative distance counter that survives restarts.
  - [`requestTemporaryFullAccuracy`](https://github.com/pakeku/react-native-background-geolocation/issues/22) — the iOS prompt that upgrades reduced accuracy for a stated purpose, like recording a workout.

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
