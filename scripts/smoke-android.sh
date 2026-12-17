#!/usr/bin/env bash
# Android smoke test: install the example app, launch it, start tracking
# with a simulated location, and assert a fix lands in the UI.
#
# Runs on the CI host (ubuntu + KVM) with adb available and the emulator
# already booted; cwd is the repo root. Called from
# .github/workflows/smoke-android.yml as a single line, because the
# emulator-runner action executes its `script:` one line per /usr/bin/sh
# invocation — no multi-line if blocks, no script-local variables carrying
# across lines. All of that lives here instead, in normal bash.
#
# Why the UI is the assertion: the example app logs fixes nowhere (no
# console.log, no Log calls in the native module), so logcat cannot prove
# tracking. The app shows "Fixes recorded: N" and "Last fix: lat, lng"
# on screen, so the test dumps the UI hierarchy and reads those.
set -euo pipefail

PACKAGE="${PACKAGE:-pakeku.reactnativebackgroundgeolocation.example}"
# Release APK: the bundle is embedded (debug APKs expect Metro).
APK="example/android/app/build/outputs/apk/release/app-release.apk"
# Simulated location: Boston. adb emu geo fix takes LONGITUDE first,
# latitude second — do not swap these.
GEO_LON="-71.05"
GEO_LAT="42.36"
# toFixed(5) rendering of the injected coordinates, as the app displays them.
EXPECT_LAT="42.36000"
EXPECT_LON="-71.05000"
DUMP_XML="/tmp/window_dump.xml"

diagnostics() {
  echo "== Collecting diagnostics"
  adb shell screencap -p /sdcard/smoke.png >/dev/null 2>&1 || true
  adb pull /sdcard/smoke.png smoke-android.png >/dev/null 2>&1 || true
  adb logcat -d >logcat.txt 2>&1 || true
}

fail() {
  echo "FAIL: $*"
  diagnostics
  exit 1
}

# Dump the current UI hierarchy to $DUMP_XML (and to window_dump.xml in
# the workspace, so it ships in the diagnostics artifact). Retries: the
# dump can fail with "could not get idle state" while the app settles.
dump_ui() {
  local attempt
  for attempt in 1 2 3; do
    if adb shell uiautomator dump /sdcard/window_dump.xml >/dev/null 2>&1 &&
      adb pull /sdcard/window_dump.xml "$DUMP_XML" >/dev/null 2>&1; then
      cp "$DUMP_XML" window_dump.xml 2>/dev/null || true
      return 0
    fi
    sleep 2
  done
  return 1
}

# Print every node with text in the current dump (class + text), so the
# CI log shows what the hierarchy actually contains when a lookup fails.
dump_node_texts() {
  python3 - "$DUMP_XML" <<'PY'
import sys, xml.etree.ElementTree as ET

try:
    root = ET.parse(sys.argv[1]).getroot()
except Exception as e:
    print(f"  (could not parse UI dump: {e})")
    sys.exit(0)
seen = 0
for node in root.iter("node"):
    text = node.get("text") or ""
    desc = node.get("content-desc") or ""
    if text or desc:
        print(f"  {node.get('class')}: text={text!r} desc={desc!r}")
        seen += 1
if seen == 0:
    print("  (no nodes with text in UI dump)")
PY
}

# Print the center coordinates of the node whose text is $1.
# Case-insensitive: React Native's Button renders its title in ALL CAPS
# on Android (native Button textAllCaps), so the node reads
# "START TRACKING" even though App.tsx says "Start tracking".
button_center() {
  local label="$1"
  python3 - "$label" "$DUMP_XML" <<'PY'
import sys, xml.etree.ElementTree as ET

label, path = sys.argv[1], sys.argv[2]
try:
    root = ET.parse(path).getroot()
except Exception as e:
    print(f"could not parse UI dump: {e}", file=sys.stderr)
    sys.exit(1)
for node in root.iter("node"):
    if (node.get("text") or "").lower() == label.lower():
        bounds = node.get("bounds", "")
        # bounds look like "[540,1050][900,1150]"
        parts = bounds.replace("[", "").replace("]", ",").split(",")
        x1, y1, x2, y2 = (int(p) for p in parts if p != "")
        print(f"{(x1 + x2) // 2} {(y1 + y2) // 2}")
        sys.exit(0)
print(f'button "{label}" not found in UI dump', file=sys.stderr)
sys.exit(1)
PY
}

echo "== Installing $APK"
adb install -r "$APK"

echo "== Pre-granting ACCESS_FINE_LOCATION (no permission dialog)"
adb shell pm grant "$PACKAGE" android.permission.ACCESS_FINE_LOCATION ||
  fail "could not pre-grant ACCESS_FINE_LOCATION"

echo "== Clearing logcat"
adb logcat -c

echo "== Launching $PACKAGE"
adb shell am start -n "$PACKAGE/.MainActivity"
sleep 10

echo "== Setting simulated location (lon $GEO_LON, lat $GEO_LAT)"
adb emu geo fix "$GEO_LON" "$GEO_LAT" ||
  fail "could not set simulated location with adb emu geo fix"

echo "== Tapping 'Start tracking'"
tapped=0
for attempt in $(seq 1 6); do
  if dump_ui; then
    if coords=$(button_center "Start tracking" 2>/tmp/button_err.txt); then
      read -r tap_x tap_y <<<"$coords"
      echo "  button center: $tap_x,$tap_y"
      adb shell input tap "$tap_x" "$tap_y"
      tapped=1
      break
    fi
    echo "  attempt $attempt/6: $(cat /tmp/button_err.txt)"
    echo "  UI hierarchy at attempt $attempt:"
    dump_node_texts | head -30
  else
    echo "  attempt $attempt/6: UI dump failed"
  fi
  sleep 5
done
[ "$tapped" = 1 ] || fail "'Start tracking' button never appeared"

sleep 3
dump_ui || fail "UI dump failed after tapping Start tracking"
if grep -q "Tracking" "$DUMP_XML"; then
  echo "  status: Tracking"
else
  echo "  warning: status text is not 'Tracking' yet, polling for a fix anyway"
fi

echo "== Polling for a recorded fix (up to ~60s)"
fix_ok=0
for attempt in $(seq 1 12); do
  dump_ui || fail "UI dump failed while polling for a fix"
  if grep -Eq "Fixes recorded: [1-9]" "$DUMP_XML" &&
    grep -q "$EXPECT_LAT" "$DUMP_XML" &&
    grep -q -- "$EXPECT_LON" "$DUMP_XML"; then
    fix_ok=1
    break
  fi
  echo "  attempt $attempt/12: no fix yet, re-injecting location"
  adb emu geo fix "$GEO_LON" "$GEO_LAT" || true
  sleep 5
done
[ "$fix_ok" = 1 ] ||
  fail "no location fix in UI after ~60s (expected Fixes recorded >= 1 at $EXPECT_LAT, $EXPECT_LON)"

echo "== Verifying process is alive and logcat is clean"
adb shell pidof "$PACKAGE" >/dev/null ||
  fail "$PACKAGE is not running after launch"
adb logcat -d >logcat.txt
if grep -q "FATAL EXCEPTION" logcat.txt; then
  echo "FAIL: fatal exception in logcat"
  grep -A 20 "FATAL EXCEPTION" logcat.txt | head -40
  diagnostics
  exit 1
fi

echo "== Saving screencap"
adb shell screencap -p /sdcard/smoke.png
adb pull /sdcard/smoke.png smoke-android.png || true

echo "SMOKE OK: tracking live, fix recorded at $EXPECT_LAT, $EXPECT_LON, no fatal exception"
