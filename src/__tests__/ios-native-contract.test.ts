/**
 * Source contract for the iOS implementation: the one property the
 * whole continuous-tracking path silently depends on.
 *
 * React Native dispatches TurboModule methods on a shared GCD serial
 * queue whose threads have no run loop unless the module overrides
 * methodQueue. CLLocationManager delivers delegate callbacks on the
 * run loop of the thread that created the manager and started its
 * updates, so without the override didUpdateLocations never fires:
 * tracking runs, promises resolve, diagnostics emit, and zero fixes
 * ever arrive (field failure, builds 31-39; one-shot lookups masked
 * it by resolving from the cached manager.location). Jest cannot
 * run the ObjC side, so this test pins the override in the shipped
 * source: if it disappears, this fails before a device has to.
 */
/// <reference types="node" />
import { readFileSync } from 'fs';
import { join } from 'path';

const mm = readFileSync(
  join(__dirname, '..', '..', 'ios', 'ReactNativeBackgroundGeolocation.mm'),
  'utf8'
);

describe('iOS native contract', () => {
  it('overrides methodQueue to the main queue so the location delegate can fire', () => {
    expect(mm).toMatch(
      /- \(dispatch_queue_t\)methodQueue\s*\{\s*return dispatch_get_main_queue\(\);\s*\}/
    );
  });
});

/**
 * Explicit codegen registration: package.json's codegenConfig must map
 * the module name to its iOS class under ios.modulesProvider, so the
 * codegen-generated RCTModuleProviders.mm carries a real moduleMapping
 * entry for this library. Without it the mapping is empty and runtime
 * registration silently relies on RCTTurboModuleManager's
 * NSClassFromString fallback — it works (proven in the field), but the
 * explicit entry is the registration RN's codegen is designed around,
 * and this test keeps it from quietly disappearing.
 */
const pkg = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')
);

describe('iOS codegen registration contract', () => {
  it('declares ios.modulesProvider mapping the module name to its class', () => {
    expect(pkg.codegenConfig?.ios?.modulesProvider).toEqual({
      ReactNativeBackgroundGeolocation: 'ReactNativeBackgroundGeolocation',
      ReactNativeBackgroundGeolocationSync:
        'ReactNativeBackgroundGeolocationSync',
    });
  });

  it('maps to the class the native implementation actually provides', () => {
    expect(mm).toMatch(/@implementation ReactNativeBackgroundGeolocation\b/);
    expect(mm).toMatch(
      /\+ \(NSString \*\)moduleName\s*\{\s*return @"ReactNativeBackgroundGeolocation";/
    );
  });
});

/**
 * Background sync wiring (issue #23): the core engine must hand
 * every emitted fix to the native sync queue, and a relaunched
 * session must flush any backlog — otherwise fixes recorded while
 * JS is down would never reach a server. Jest cannot run the ObjC
 * side, so these tests pin the wiring in the shipped source.
 */
const syncMm = readFileSync(
  join(__dirname, '..', '..', 'ios', 'ReactNativeBackgroundGeolocationSync.mm'),
  'utf8'
);
const syncHeader = readFileSync(
  join(__dirname, '..', '..', 'ios', 'ReactNativeBackgroundGeolocationSync.h'),
  'utf8'
);
const syncEngine = readFileSync(
  join(__dirname, '..', '..', 'ios', 'RNBackgroundSync.m'),
  'utf8'
);

describe('iOS background sync wiring', () => {
  it('records every emitted fix to the sync queue', () => {
    expect(mm).toMatch(/#import "RNBackgroundSync\.h"/);
    expect(mm).toMatch(/\[\[RNBackgroundSync sharedManager\] recordFix:fix\]/);
  });

  it('flushes a sync backlog when a terminated session is restored', () => {
    expect(mm).toMatch(
      /\[\[RNBackgroundSync sharedManager\] flushIfConfigured\]/
    );
  });

  it('sync TurboModule implements the generated spec and its module name', () => {
    expect(syncHeader).toMatch(
      /@interface ReactNativeBackgroundGeolocationSync : NativeReactNativeBackgroundGeolocationSyncSpecBase <NativeReactNativeBackgroundGeolocationSyncSpec>/
    );
    expect(syncMm).toMatch(/return @"ReactNativeBackgroundGeolocationSync";/);
    expect(syncMm).toMatch(/NativeReactNativeBackgroundGeolocationSyncSpecJSI/);
  });

  it('sync engine uploads with NSURLSession and a serial queue, no new frameworks', () => {
    expect(syncEngine).toMatch(/NSURLSession sharedSession/);
    expect(syncEngine).toMatch(
      /dispatch_queue_create\("com\.pakeku\.rnbg\.sync", DISPATCH_QUEUE_SERIAL\)/
    );
    expect(syncEngine).toMatch(/queue\.jsonl/);
  });

  it('sync engine removes a batch only on HTTP 2xx', () => {
    expect(syncEngine).toMatch(/status >= 200 && status < 300/);
  });
});

/**
 * Android sync wiring (issue #23): the foreground service must
 * record fixes to the sync queue itself — not via the module's
 * fixListener, which is null after a START_STICKY restart into a
 * JS-less process — and the package must register the sync module.
 */
const serviceKt = readFileSync(
  join(
    __dirname,
    '..',
    '..',
    'android',
    'src',
    'main',
    'java',
    'com',
    'pakeku',
    'reactnativebackgroundgeolocation',
    'LocationForegroundService.kt'
  ),
  'utf8'
);
const packageKt = readFileSync(
  join(
    __dirname,
    '..',
    '..',
    'android',
    'src',
    'main',
    'java',
    'com',
    'pakeku',
    'reactnativebackgroundgeolocation',
    'ReactNativeBackgroundGeolocationPackage.kt'
  ),
  'utf8'
);
const androidManifest = readFileSync(
  join(__dirname, '..', '..', 'android', 'src', 'main', 'AndroidManifest.xml'),
  'utf8'
);

describe('Android background sync wiring', () => {
  it('service records fixes to the sync queue on every location update', () => {
    expect(serviceKt).toMatch(/SyncManager\.recordFix\(this, location\)/);
  });

  it('service resumes sync on start, including a STICKY restart', () => {
    expect(serviceKt).toMatch(/SyncManager\.onServiceStarted\(this\)/);
    expect(serviceKt).toMatch(/SyncManager\.onServiceDestroyed\(this\)/);
  });

  it('package registers the sync TurboModule', () => {
    expect(packageKt).toMatch(
      /ReactNativeBackgroundGeolocationSyncModule\.NAME ->/
    );
    expect(packageKt).toMatch(
      /ReactNativeBackgroundGeolocationSyncModule\.NAME to ReactModuleInfo/
    );
  });

  it('library manifest declares INTERNET for the uploader', () => {
    expect(androidManifest).toMatch(
      /<uses-permission android:name="android\.permission\.INTERNET" \/>/
    );
  });
});
