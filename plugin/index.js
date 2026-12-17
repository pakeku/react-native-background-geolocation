/**
 * Expo config plugin for @nobody-os/react-native-background-geolocation.
 *
 * Running `expo prebuild` with this plugin writes the native setup the
 * library needs, so a managed Expo app never has to touch
 * AndroidManifest.xml or Info.plist by hand:
 *
 * - Android: the six permissions the library manifest already declares
 *   (fine/coarse/background location, foreground service, foreground
 *   service location, post notifications) and the
 *   LocationForegroundService entry, added idempotently — if a user
 *   strips one, the next prebuild puts it back.
 * - iOS: both location usage descriptions and the `location` background
 *   mode, merged with whatever modes the app already has.
 *
 * Two honest notes, because they decide what this plugin can and cannot
 * do:
 *
 * - `locationAlways` is Android-only in effect. The iOS engine calls
 *   `requestAlwaysAuthorization` unconditionally in `start:`, so there is
 *   no when-in-use-only mode on iOS and this plugin always writes both
 *   usage descriptions and the `location` background mode — omitting them
 *   would crash the app on start. `locationAlways: false` only removes
 *   `ACCESS_BACKGROUND_LOCATION` on Android (via `tools:node="remove"`,
 *   which is what strips a permission the library manifest merges in);
 *   the service and the other permissions stay.
 * - `notificationTitle` / `notificationText` are runtime-only options on
 *   `start(config)`. The foreground service reads them from the start
 *   intent, never from the manifest, resources, or plist, so this plugin
 *   writes no notification config anywhere.
 *
 * Plain JavaScript, not TypeScript: the library build (`bob`) compiles
 * `src/` only, so a TypeScript plugin would need its own build step to
 * produce requireable JS for Expo. Plain JS needs no build step, and
 * Jest requires it directly as CommonJS.
 */
'use strict';

const {
  AndroidConfig,
  withAndroidManifest,
  withInfoPlist,
} = require('@expo/config-plugins');

const BACKGROUND_LOCATION_PERMISSION =
  'android.permission.ACCESS_BACKGROUND_LOCATION';

/** The six permissions the library's own manifest declares. */
const REQUIRED_PERMISSIONS = [
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
  BACKGROUND_LOCATION_PERMISSION,
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_LOCATION',
  'android.permission.POST_NOTIFICATIONS',
];

const SERVICE_NAME = '.LocationForegroundService';

/**
 * @typedef {Object} BackgroundGeolocationPluginProps
 * @property {boolean} [locationAlways=true] Android only: when false,
 *   `ACCESS_BACKGROUND_LOCATION` is removed (the service and the other
 *   permissions stay). iOS always requests Always authorization.
 * @property {string} [locationWhenInUseUsageDescription] Goes to
 *   `NSLocationWhenInUseUsageDescription`.
 * @property {string} [locationAlwaysUsageDescription] Goes to
 *   `NSLocationAlwaysAndWhenInUseUsageDescription`.
 */

/** @type {Required<BackgroundGeolocationPluginProps>} */
const DEFAULT_PROPS = {
  locationAlways: true,
  locationWhenInUseUsageDescription:
    'This app uses your location to track runs and walks in the background.',
  locationAlwaysUsageDescription:
    'This app uses your location in the background to track runs and walks with the screen off.',
};

/**
 * @param {BackgroundGeolocationPluginProps} [props]
 * @returns {Required<BackgroundGeolocationPluginProps>}
 */
function resolveProps(props) {
  return {
    locationAlways: props?.locationAlways !== false,
    locationWhenInUseUsageDescription:
      props?.locationWhenInUseUsageDescription ??
      DEFAULT_PROPS.locationWhenInUseUsageDescription,
    locationAlwaysUsageDescription:
      props?.locationAlwaysUsageDescription ??
      DEFAULT_PROPS.locationAlwaysUsageDescription,
  };
}

/**
 * Find the `<uses-permission>` element for a permission, if present.
 *
 * @param {import('@expo/config-plugins').AndroidManifest} androidManifest
 * @param {string} permissionName
 * @returns {import('@expo/config-plugins').ManifestUsesPermission | undefined}
 */
function findPermission(androidManifest, permissionName) {
  const permissions = androidManifest.manifest['uses-permission'] ?? [];
  return permissions.find(
    (entry) => entry.$?.['android:name'] === permissionName
  );
}

/**
 * Guarantee the permissions and the foreground-service entry exist in the
 * Android manifest. Idempotent: running it twice changes nothing the
 * second time, and it re-adds anything a user stripped.
 *
 * @param {import('@expo/config-plugins').AndroidManifest} androidManifest
 * @param {Required<BackgroundGeolocationPluginProps>} props
 * @returns {import('@expo/config-plugins').AndroidManifest}
 */
function applyAndroidConfig(androidManifest, props) {
  const { ensureToolsAvailable, getMainApplicationOrThrow } =
    AndroidConfig.Manifest;
  const { ensurePermissions } = AndroidConfig.Permissions;
  const otherPermissions = REQUIRED_PERMISSIONS.filter(
    (name) => name !== BACKGROUND_LOCATION_PERMISSION
  );
  ensurePermissions(androidManifest, otherPermissions);

  if (props.locationAlways) {
    // A previous run with locationAlways: false leaves a
    // tools:node="remove" marker behind; a plain entry must not carry it.
    ensurePermissions(androidManifest, [BACKGROUND_LOCATION_PERMISSION]);
    const entry = findPermission(
      androidManifest,
      BACKGROUND_LOCATION_PERMISSION
    );
    if (entry?.$?.['tools:node']) {
      delete entry.$['tools:node'];
    }
  } else {
    // Deleting the element would not help: the library manifest merges
    // the permission back in. tools:node="remove" is the marker that
    // strips a library-merged permission at build time.
    let entry = findPermission(androidManifest, BACKGROUND_LOCATION_PERMISSION);
    if (!entry) {
      const permissions = androidManifest.manifest['uses-permission'] ?? [];
      entry = { $: { 'android:name': BACKGROUND_LOCATION_PERMISSION } };
      permissions.push(entry);
      androidManifest.manifest['uses-permission'] = permissions;
    }
    entry.$['tools:node'] = 'remove';
    ensureToolsAvailable(androidManifest);
  }

  const application = getMainApplicationOrThrow(androidManifest);
  const services = application.service ?? [];
  const hasService = services.some(
    (service) =>
      service.$?.['android:name'] === SERVICE_NAME ||
      service.$?.['android:name']?.endsWith('LocationForegroundService')
  );
  if (!hasService) {
    services.push({
      $: AndroidConfig.Manifest.prefixAndroidKeys({
        name: SERVICE_NAME,
        exported: 'false',
        foregroundServiceType: 'location',
      }),
    });
    application.service = services;
  }

  return androidManifest;
}

/**
 * Always write both usage descriptions and merge the `location`
 * background mode (existing modes are kept). iOS has no when-in-use-only
 * mode in this library — the engine requests Always unconditionally —
 * so there is no prop that skips this.
 *
 * @param {Record<string, unknown>} infoPlist
 * @param {Required<BackgroundGeolocationPluginProps>} props
 * @returns {Record<string, unknown>}
 */
function applyIosPlist(infoPlist, props) {
  const plist = infoPlist ?? {};
  plist.NSLocationWhenInUseUsageDescription =
    props.locationWhenInUseUsageDescription;
  plist.NSLocationAlwaysAndWhenInUseUsageDescription =
    props.locationAlwaysUsageDescription;
  const modes = Array.isArray(plist.UIBackgroundModes)
    ? plist.UIBackgroundModes
    : [];
  if (!modes.includes('location')) {
    modes.push('location');
  }
  plist.UIBackgroundModes = modes;
  return plist;
}

/**
 * @param {import('@expo/config-types').ExpoConfig} config
 * @param {BackgroundGeolocationPluginProps} [props]
 * @returns {import('@expo/config-types').ExpoConfig}
 */
function withBackgroundGeolocation(config, props) {
  const resolved = resolveProps(props);
  config = withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = applyAndroidConfig(modConfig.modResults, resolved);
    return modConfig;
  });
  config = withInfoPlist(config, (modConfig) => {
    modConfig.modResults = applyIosPlist(modConfig.modResults, resolved);
    return modConfig;
  });
  return config;
}

module.exports = withBackgroundGeolocation;
module.exports.withBackgroundGeolocation = withBackgroundGeolocation;
module.exports.applyAndroidConfig = applyAndroidConfig;
module.exports.applyIosPlist = applyIosPlist;
module.exports.resolveProps = resolveProps;
module.exports.DEFAULT_PROPS = DEFAULT_PROPS;
module.exports.REQUIRED_PERMISSIONS = REQUIRED_PERMISSIONS;
