/**
 * Tests for the Expo config plugin. The plugin's with* functions are
 * tested against in-memory Expo configs — no prebuild, no emulator,
 * no phone. The fixture script (scripts/verify-expo-plugin.sh) covers
 * the real `expo prebuild` output.
 */
'use strict';

const {
  applyAndroidConfig,
  applyIosPlist,
  resolveProps,
  withBackgroundGeolocation,
  DEFAULT_PROPS,
  REQUIRED_PERMISSIONS,
} = require('../index');

const BACKGROUND_LOCATION_PERMISSION =
  'android.permission.ACCESS_BACKGROUND_LOCATION';

/** A bare manifest the way @expo/config-plugins parses AndroidManifest.xml. */
function emptyManifest() {
  return {
    manifest: {
      $: {
        'xmlns:android': 'http://schemas.android.com/apk/res/android',
        'package': 'com.example',
      },
      application: [
        {
          $: { 'android:name': '.MainApplication' },
          activity: [
            {
              $: {
                'android:name': '.MainActivity',
                'android:exported': 'true',
              },
            },
          ],
        },
      ],
    },
  };
}

function permissionNames(manifest) {
  return (manifest.manifest['uses-permission'] ?? []).map(
    (entry) => entry.$['android:name']
  );
}

function backgroundEntry(manifest) {
  return (manifest.manifest['uses-permission'] ?? []).find(
    (entry) => entry.$['android:name'] === BACKGROUND_LOCATION_PERMISSION
  );
}

function services(manifest) {
  return manifest.manifest.application[0].service ?? [];
}

describe('resolveProps', () => {
  it('defaults everything when no props are passed', () => {
    expect(resolveProps()).toEqual(DEFAULT_PROPS);
    expect(resolveProps(undefined)).toEqual(DEFAULT_PROPS);
    expect(resolveProps({})).toEqual(DEFAULT_PROPS);
  });

  it('keeps locationAlways true unless explicitly false', () => {
    expect(resolveProps({ locationAlways: false }).locationAlways).toBe(false);
    expect(resolveProps({ locationAlways: true }).locationAlways).toBe(true);
  });

  it('honors custom usage descriptions', () => {
    const props = resolveProps({
      locationWhenInUseUsageDescription: 'Custom when in use.',
      locationAlwaysUsageDescription: 'Custom always.',
    });
    expect(props.locationWhenInUseUsageDescription).toBe('Custom when in use.');
    expect(props.locationAlwaysUsageDescription).toBe('Custom always.');
  });
});

describe('applyAndroidConfig', () => {
  it('adds all six permissions and the service to a bare manifest', () => {
    const manifest = applyAndroidConfig(emptyManifest(), resolveProps());
    expect(permissionNames(manifest).sort()).toEqual(
      [...REQUIRED_PERMISSIONS].sort()
    );
    expect(backgroundEntry(manifest).$['tools:node']).toBeUndefined();
    expect(services(manifest)).toHaveLength(1);
    expect(services(manifest)[0].$).toEqual({
      'android:name': '.LocationForegroundService',
      'android:exported': 'false',
      'android:foregroundServiceType': 'location',
    });
  });

  it('is idempotent: a second run changes nothing', () => {
    const manifest = applyAndroidConfig(emptyManifest(), resolveProps());
    const once = JSON.stringify(manifest);
    applyAndroidConfig(manifest, resolveProps());
    expect(JSON.stringify(manifest)).toBe(once);
  });

  it('re-adds permissions and the service a user stripped', () => {
    const manifest = emptyManifest();
    manifest.manifest['uses-permission'] = [
      { $: { 'android:name': 'android.permission.ACCESS_FINE_LOCATION' } },
      { $: { 'android:name': 'android.permission.INTERNET' } },
    ];
    applyAndroidConfig(manifest, resolveProps());
    expect(permissionNames(manifest)).toEqual(
      expect.arrayContaining(REQUIRED_PERMISSIONS)
    );
    expect(permissionNames(manifest)).toContain('android.permission.INTERNET');
    expect(services(manifest)).toHaveLength(1);
  });

  it('does not duplicate a service that is already there', () => {
    const manifest = emptyManifest();
    manifest.manifest.application[0].service = [
      {
        $: {
          'android:name': '.LocationForegroundService',
          'android:exported': 'false',
          'android:foregroundServiceType': 'location',
        },
      },
    ];
    applyAndroidConfig(manifest, resolveProps());
    expect(services(manifest)).toHaveLength(1);
  });

  describe('locationAlways: false', () => {
    it('marks ACCESS_BACKGROUND_LOCATION tools:node=remove and keeps the rest', () => {
      const manifest = applyAndroidConfig(
        emptyManifest(),
        resolveProps({ locationAlways: false })
      );
      const entry = backgroundEntry(manifest);
      expect(entry.$['tools:node']).toBe('remove');
      expect(manifest.manifest.$['xmlns:tools']).toBe(
        'http://schemas.android.com/tools'
      );
      const others = REQUIRED_PERMISSIONS.filter(
        (name) => name !== BACKGROUND_LOCATION_PERMISSION
      );
      expect(permissionNames(manifest)).toEqual(expect.arrayContaining(others));
      for (const name of others) {
        const found = manifest.manifest['uses-permission'].find(
          (e) => e.$['android:name'] === name
        );
        expect(found.$['tools:node']).toBeUndefined();
      }
      // The service and foreground-service permissions stay.
      expect(services(manifest)).toHaveLength(1);
    });

    it('is idempotent: a second run adds no duplicate marker entry', () => {
      const manifest = applyAndroidConfig(
        emptyManifest(),
        resolveProps({ locationAlways: false })
      );
      const once = JSON.stringify(manifest);
      applyAndroidConfig(manifest, resolveProps({ locationAlways: false }));
      expect(JSON.stringify(manifest)).toBe(once);
    });

    it('a later run with locationAlways: true strips the marker back off', () => {
      const manifest = applyAndroidConfig(
        emptyManifest(),
        resolveProps({ locationAlways: false })
      );
      expect(backgroundEntry(manifest).$['tools:node']).toBe('remove');
      applyAndroidConfig(manifest, resolveProps({ locationAlways: true }));
      expect(backgroundEntry(manifest).$['tools:node']).toBeUndefined();
      expect(permissionNames(manifest)).toContain(
        BACKGROUND_LOCATION_PERMISSION
      );
    });
  });
});

describe('applyIosPlist', () => {
  it('writes both usage descriptions and the location mode to an empty plist', () => {
    const plist = applyIosPlist({}, resolveProps());
    expect(plist.NSLocationWhenInUseUsageDescription).toBe(
      DEFAULT_PROPS.locationWhenInUseUsageDescription
    );
    expect(plist.NSLocationAlwaysAndWhenInUseUsageDescription).toBe(
      DEFAULT_PROPS.locationAlwaysUsageDescription
    );
    expect(plist.UIBackgroundModes).toEqual(['location']);
  });

  it('merges location into existing background modes without duplicating', () => {
    const plist = applyIosPlist(
      { UIBackgroundModes: ['fetch', 'audio'] },
      resolveProps()
    );
    expect(plist.UIBackgroundModes).toEqual(['fetch', 'audio', 'location']);
    const again = applyIosPlist(plist, resolveProps());
    expect(again.UIBackgroundModes).toEqual(['fetch', 'audio', 'location']);
  });

  it('honors custom usage descriptions', () => {
    const plist = applyIosPlist(
      {},
      resolveProps({
        locationWhenInUseUsageDescription: 'Custom when in use.',
        locationAlwaysUsageDescription: 'Custom always.',
      })
    );
    expect(plist.NSLocationWhenInUseUsageDescription).toBe(
      'Custom when in use.'
    );
    expect(plist.NSLocationAlwaysAndWhenInUseUsageDescription).toBe(
      'Custom always.'
    );
  });

  it('always writes both descriptions even with locationAlways: false', () => {
    // The iOS engine requests Always unconditionally; omitting the
    // Always description would crash the app on start().
    const plist = applyIosPlist({}, resolveProps({ locationAlways: false }));
    expect(plist.NSLocationWhenInUseUsageDescription).toBe(
      DEFAULT_PROPS.locationWhenInUseUsageDescription
    );
    expect(plist.NSLocationAlwaysAndWhenInUseUsageDescription).toBe(
      DEFAULT_PROPS.locationAlwaysUsageDescription
    );
    expect(plist.UIBackgroundModes).toEqual(['location']);
  });
});

describe('withBackgroundGeolocation', () => {
  it('is exported as the module itself (the app.plugin.js shape)', () => {
    expect(typeof withBackgroundGeolocation).toBe('function');
    expect(require('../index')).toBe(withBackgroundGeolocation);
    expect(require('../../app.plugin')).toBe(withBackgroundGeolocation);
  });
});
