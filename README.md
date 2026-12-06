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
| `start(config)` | Start background tracking. Config: `desiredAccuracy` (`'high'` / `'balanced'` / `'low'`), `distanceFilter` (m), `interval` / `fastestInterval` (ms, Android), `stopTimeout` (min), `debug`. |
| `stop()` | Stop tracking and release the native engine. |
| `getCurrentPosition()` | One-shot position query: ask the OS where the device is right now. |
| `isTracking()` | Whether native tracking is currently running. |
| `addLocationListener(cb)` | Subscribe to fixes while tracking. Returns a subscription with `.remove()`. |
| `addErrorListener(cb)` | Subscribe to native errors (`code` 1 = permission denied, 2 = position unavailable, 3 = timeout). |

Plus the pure layer, exported from the same package: `haversineMeters`,
`totalDistanceMeters`, `filterByAccuracy`, `shouldAcceptFix`,
`TrackRecorder`, and their types.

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
