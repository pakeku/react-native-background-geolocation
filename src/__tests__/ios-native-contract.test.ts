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
