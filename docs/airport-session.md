# Airport session: @pakeku/react-native-background-geolocation

> **Status update, Dec 6 ~1:25 PM Toronto (supersedes the scaffold-state
> section below):** Erick gave the go-ahead. Dependencies are installed,
> the spec below was replaced by a modern codegen EventEmitter spec
> (`start` / `stop` / `getCurrentPosition` / `isTracking` + `onLocation` /
> `onError` events), native engines are written (Android LocationManager,
> iOS CLLocationManager), the pure layer now also includes fix filtering
> and a `TrackRecorder` (splits, moving vs stopped time), 25 Jest tests
> pass, and typecheck, lint, and the bob build are green locally. The repo
> is being pushed to GitHub and CI watched as the remaining step. The
> scaffold-state notes below are kept as the record of where it started.

For Erick, Sun Dec 6, 2026. Pearson wait (aiming to be at the airport ~2 PM
for the 6:15 PM AA 5886 to Philadelphia, then AA 1874 landing Boston
10:59 PM) and the Philadelphia layover (8:06-9:34 PM) are design-and-review
time. The build work that needs a laptop happens at home on Windows.

## Scaffold state, verified this run (Dec 6, ~12:55 PM Toronto)

Location: `~/workspace/react-native-background-geolocation`

- Package is `@pakeku/react-native-background-geolocation` v0.1.0, MIT,
  author Erick Pacheco, repo `github.com/pakeku/react-native-background-geolocation`.
- **Correction to the chat tour:** git did initialise. `.git` exists, all
  template files are staged (82 files), but there are **zero commits yet**.
  Nothing has been committed, so the first commit is still an open step.
- **Not yet done:** no `node_modules`, no `yarn.lock`, no dependency install,
  no typecheck run, no test run. Yarn is not on PATH here; the template
  bundles Yarn 4.18.1 under `.yarn/releases/` (run via corepack).
- **Spec is still the template placeholder:** `src/NativeReactNativeBackgroundGeolocation.ts`
  only has `multiply(a, b)`. Same in `src/index.tsx`, the Kotlin module,
  the iOS `.mm`, the example app, and the README (which still shows a
  `multiply(3, 7)` usage example).
- **TDD gap found:** there is no `test` script in `package.json`, no Jest
  config at the library root (only `example/jest.config.js`), no `jest` or
  `@types/jest` in devDependencies, and the CI workflow
  (`.github/workflows/ci.yml`) has lint, typecheck, build-library,
  build-android and build-ios jobs but **no test job**. The template's
  "Jest configured" claim does not hold for the library itself.

## Already written this run (new files, not yet wired in)

- `src/location.ts` — pure location math, no React Native imports, strict-TS
  clean by construction: `haversineMeters`, `totalDistanceMeters`,
  `filterByAccuracy` (default 50 m, keeps fixes with no accuracy reading),
  `durationSeconds`, `averagePaceMinPerKm` (null when unusable, no Infinity).
- `src/__tests__/location.test.ts` — 10 Jest tests for the above.
  Verified numerically with Node's type-stripping import (no install needed):
  1 degree = 111,194.9 m, same point = 0, 1 km in 6 min = 6.00001 min/km,
  accuracy filter keeps 2 of 3, duration 60 s. All expectations in the
  tests match those numbers.

Before `yarn typecheck` can pass with the test file present, add:
`jest`, `@types/jest`, a `"test": "jest"` script, a root `jest.config.js`,
and a `test` job in `.github/workflows/ci.yml` (ubuntu-latest,
`yarn install --immutable` via the existing setup action, then `yarn test`).

## Task one: replace the placeholder spec (exact code, ready to apply)

Replace the whole of `src/NativeReactNativeBackgroundGeolocation.ts` with:

```ts
import { TurboModuleRegistry, type TurboModule } from 'react-native';

export interface LocationFix {
  latitude: number;
  longitude: number;
  timestampMs: number;
  altitude?: number;
  accuracy?: number;
  speed?: number;
}

export interface TrackingConfig {
  /** Minimum distance in metres between reported fixes. */
  distanceFilter?: number;
  /** Desired accuracy in metres; the OS treats this as a hint. */
  desiredAccuracy?: number;
  /** Report fixes this often at most, in milliseconds. */
  intervalMs?: number;
}

export interface Spec extends TurboModule {
  start(config: TrackingConfig): Promise<void>;
  stop(): Promise<void>;
  getCurrentPosition(): Promise<LocationFix>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>(
  'ReactNativeBackgroundGeolocation',
);
```

Then replace `src/index.tsx` so it exports `start`, `stop`,
`getCurrentPosition` and a typed `location` listener instead of `multiply`,
and delete `src/multiply*.tsx`. The Kotlin module and the iOS `.mm` then
implement `start`/`stop`/`getCurrentPosition` against
FusedLocationProvider / CLLocationManager; codegen generates the bindings
from this spec, so the spec is the contract both sides code against.

## Suggested order

1. (His go-ahead) Install deps, run typecheck + tests, first commit.
   This is the step the main chat paused on: running the template's install
   scripts. Say the word and it runs.
2. Apply the spec above; add the Jest wiring listed above; watch the first
   test run go green.
3. Native engines: Android foreground service + FusedLocationProvider first
   (buildable on his Windows laptop), iOS via GitHub Actions macOS runner
   (Xcode is Mac-only; CI already has a `build-ios` job).
4. Example app: MapLibre map + live polyline, dogfooded on the Castle
   Island 5K (Sat Dec 12, sub-20 target) and a Memorial Park walk with Noah.

## Windows laptop, answered from the chat

Metro, all TypeScript, and the full Android side run natively on Windows.
iOS builds need Xcode (Mac-only); the public repo's GitHub Actions macOS
runner covers iOS builds and tests in CI, and a cloud build or secondhand
Mac mini closes the gap later for a build on his own iPhone.

## What still needs his call

- Run the setup inside the scaffold (install, typecheck, tests, first commit).
- Nothing here has been pushed anywhere: no GitHub repo exists yet under
  `pakeku/react-native-background-geolocation` as far as this run checked;
  creating it and pushing is his call, not assumed.
