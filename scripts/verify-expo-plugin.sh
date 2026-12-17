#!/usr/bin/env bash
# Verifies the Expo config plugin (issue #24) with a real `expo prebuild`.
#
# Builds two scratch Expo apps under $HOME/.cache/expo-plugin-verify
# (never in the repo): one with default plugin props, one with
# `locationAlways: false`. Each gets `npx expo prebuild`, then this
# script asserts on the generated AndroidManifest.xml and Info.plist
# and prints PASS/FAIL per check.
#
# What it does, plainly: scaffolds throwaway apps, installs Expo and the
# local plugin tarball from npm, and runs prebuild, which only generates
# the ios/ and android/ folders locally. No Apple ID, no upload, nothing
# leaves this machine except npm downloads.
#
# Usage: bash scripts/verify-expo-plugin.sh [--keep]
#   --keep  leaves the fixture dirs under /tmp/expo-plugin-verify for
#           inspection instead of deleting them on success.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Scratch work lives under $HOME, not /tmp: this VM's /tmp is a 512M tmpfs
# and two Expo fixtures need ~800M of node_modules between them.
WORKDIR="${EXPO_PLUGIN_VERIFY_DIR:-$HOME/.cache/expo-plugin-verify}"
KEEP=0
[ "${1:-}" = "--keep" ] && KEEP=1

fail=0
check() { # check <label> <command...>
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    echo "PASS: $label"
  else
    echo "FAIL: $label"
    fail=1
  fi
}

check_grep() { # check_grep <label> <file> <pattern>
  check "$1" grep -q "$3" "$2"
}

check_not_grep() { # check_not_grep <label> <file> <pattern>
  if grep -q "$3" "$2" 2>/dev/null; then
    echo "FAIL: $1"
    fail=1
  else
    echo "PASS: $1"
  fi
}

rm -rf "$WORKDIR"
mkdir -p "$WORKDIR"

# Pack the library as it would ship on npm (respects the `files` field,
# so this also proves app.plugin.js and plugin/ are in the tarball).
echo "--- packing library ---"
# `npm pack` runs the `prepare` script (bob build), whose log lines land
# on stdout too — take only the last line, which is the tarball filename.
TARBALL="$(cd "$REPO_ROOT" && npm pack --pack-destination "$WORKDIR" 2>/dev/null | tail -1)"
TARBALL="$WORKDIR/$TARBALL"
[ -f "$TARBALL" ] || { echo "FAIL: no tarball produced (got: $TARBALL)"; exit 1; }
echo "tarball: $TARBALL"

make_fixture() { # make_fixture <dir-name> <plugins-json>
  local dir="$WORKDIR/$1"
  local plugins="$2"
  mkdir -p "$dir"
  cd "$dir"
  cat > package.json <<JSON
{
  "name": "expo-plugin-fixture",
  "version": "1.0.0",
  "private": true,
  "main": "index.js",
  "scripts": {},
  "dependencies": {}
}
JSON
  cat > app.json <<JSON
{
  "expo": {
    "name": "expo-plugin-fixture",
    "slug": "expo-plugin-fixture",
    "version": "1.0.0",
    "plugins": $plugins
  }
}
JSON
  cat > babel.config.js <<JS
module.exports = { presets: ['babel-preset-expo'] };
JS
  cat > index.js <<JS
import { AppRegistry } from 'react-native';
import { Text, View } from 'react-native';
function App() { return null; }
AppRegistry.registerComponent('main', () => App);
JS
  echo "--- installing fixture deps in $dir ---"
  npm install --silent --no-audit --no-fund expo react react-native
  npm install --silent --no-audit --no-fund "$TARBALL"
  echo "--- prebuild in $dir ---"
  npx --no-install expo prebuild --non-interactive
}

# Fixture 1: default props.
make_fixture defaults '["@nobody-os/react-native-background-geolocation"]'

# Fixture 2: locationAlways off.
make_fixture no-always '[["@nobody-os/react-native-background-geolocation", {"locationAlways": false}]]'

echo "--- assertions: defaults fixture ---"
D_MANIFEST="$WORKDIR/defaults/android/app/src/main/AndroidManifest.xml"
D_PLIST="$(echo "$WORKDIR"/defaults/ios/*/Info.plist)"
for perm in ACCESS_COARSE_LOCATION ACCESS_FINE_LOCATION ACCESS_BACKGROUND_LOCATION FOREGROUND_SERVICE FOREGROUND_SERVICE_LOCATION POST_NOTIFICATIONS; do
  check_grep "defaults manifest has android.permission.$perm" "$D_MANIFEST" "android.permission.$perm"
done
check_grep "defaults manifest has LocationForegroundService" "$D_MANIFEST" "LocationForegroundService"
check_grep "defaults manifest service is foregroundServiceType location" "$D_MANIFEST" "foregroundServiceType=.location"
check_grep "defaults plist has NSLocationWhenInUseUsageDescription" "$D_PLIST" "NSLocationWhenInUseUsageDescription"
check_grep "defaults plist has NSLocationAlwaysAndWhenInUseUsageDescription" "$D_PLIST" "NSLocationAlwaysAndWhenInUseUsageDescription"
check_grep "defaults plist has default when-in-use string" "$D_PLIST" "track runs and walks in the background"
check_grep "defaults plist has location background mode" "$D_PLIST" "<string>location</string>"

echo "--- assertions: locationAlways:false fixture ---"
N_MANIFEST="$WORKDIR/no-always/android/app/src/main/AndroidManifest.xml"
N_PLIST="$(echo "$WORKDIR"/no-always/ios/*/Info.plist)"
for perm in ACCESS_COARSE_LOCATION ACCESS_FINE_LOCATION FOREGROUND_SERVICE FOREGROUND_SERVICE_LOCATION POST_NOTIFICATIONS; do
  check_grep "no-always manifest keeps android.permission.$perm" "$N_MANIFEST" "android.permission.$perm"
done
check_grep "no-always manifest keeps LocationForegroundService" "$N_MANIFEST" "LocationForegroundService"
check_grep "no-always manifest marks background location tools:node=remove" "$N_MANIFEST" 'tools:node="remove"'
check_grep "no-always plist still has both usage descriptions" "$N_PLIST" "NSLocationAlwaysAndWhenInUseUsageDescription"
check_grep "no-always plist still has location background mode" "$N_PLIST" "<string>location</string>"

if [ "$KEEP" -eq 0 ]; then
  rm -rf "$WORKDIR"
fi

if [ "$fail" -ne 0 ]; then
  echo "RESULT: FAIL — see failures above (fixtures kept in $WORKDIR)"
  exit 1
fi
echo "RESULT: PASS — both fixtures verified"
