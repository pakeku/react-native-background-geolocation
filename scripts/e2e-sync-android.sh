#!/usr/bin/env bash
# Sync end-to-end test: a fix recorded while JS is down must reach the
# configured endpoint without opening the app.
#
# Runs on the CI host (ubuntu + KVM) with adb available and the emulator
# already booted; cwd is the repo root. The workflow starts the catcher
# (scripts/sync-catcher.py) before this script runs. Called from
# .github/workflows/e2e-sync-android.yml as a single line, for the same
# reason as scripts/smoke-android.sh: the emulator-runner action
# executes its `script:` one line per /usr/bin/sh invocation, so all of
# the logic lives here, in normal bash.
#
# The UI helpers (dump_ui, button_center) are copied from
# smoke-android.sh on purpose: the smoke script is proven, and this
# test must not risk breaking it by refactoring it into a shared file.
#
# The proof, step by step:
#   1. Enable sync in the example app (batchSize 1, so every fix
#      uploads as it lands) and start tracking; a geo fix must arrive
#      at the catcher — the JS-alive path. The geo fix is injected
#      before starting tracking and re-injected while polling, exactly
#      as scripts/smoke-android.sh does: a single post-start
#      injection was observed to deliver nothing in 90s, while the
#      smoke pattern delivers reliably.
#   2. Kill the app process with `adb root` + `kill` (NOT `am
#      force-stop`: force-stop marks the package stopped and the
#      system will not restart it, which is the user-force-kill case,
#      not the system-kill case). START_STICKY restarts the
#      foreground service into a process with no Activity and no JS
#      runtime; the service re-reads the persisted sync config.
#   3. Inject another geo fix. A second batch must arrive at the
#      catcher while the app was never relaunched — the JS-down path.
set -euo pipefail

PACKAGE="${PACKAGE:-pakeku.reactnativebackgroundgeolocation.example}"
APK="example/android/app/build/outputs/apk/release/app-release.apk"
CATCHER_LOG="${CATCHER_LOG:-sync-catcher.log}"
# Simulated location: Boston. adb emu geo fix takes LONGITUDE first,
# latitude second — do not swap these.
GEO_LON="-71.05"
GEO_LAT="42.36"
EXPECT_LAT="42.36000"
EXPECT_LON="-71.05000"
DUMP_XML="/tmp/window_dump.xml"

diagnostics() {
  echo "== Collecting diagnostics"
  adb shell screencap -p /sdcard/e2e-sync.png >/dev/null 2>&1 || true
  adb pull /sdcard/e2e-sync.png e2e-sync.png >/dev/null 2>&1 || true
  adb logcat -d >logcat.txt 2>&1 || true
}

fail() {
  echo "FAIL: $*"
  diagnostics
  exit 1
}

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

# Print the center coordinates of the node whose text is $1.
# Case-insensitive: React Native's Button renders its title in ALL CAPS
# on Android (native Button textAllCaps).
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
        parts = bounds.replace("[", "").replace("]", ",").split(",")
        x1, y1, x2, y2 = (int(p) for p in parts if p != "")
        print(f"{(x1 + x2) // 2} {(y1 + y2) // 2}")
        sys.exit(0)
print(f'button "{label}" not found in UI dump', file=sys.stderr)
sys.exit(1)
PY
}

tap_button() { # tap_button <label>
  local label="$1"
  local tapped=0
  for attempt in $(seq 1 6); do
    if dump_ui; then
      if coords=$(button_center "$label" 2>/tmp/button_err.txt); then
        read -r tap_x tap_y <<<"$coords"
        echo "  button center: $tap_x,$tap_y"
        adb shell input tap "$tap_x" "$tap_y"
        tapped=1
        break
      fi
      echo "  attempt $attempt/6: $(cat /tmp/button_err.txt)"
    else
      echo "  attempt $attempt/6: UI dump failed"
    fi
    sleep 5
  done
  [ "$tapped" = 1 ] || fail "'$label' button never appeared"
}

# Number of POSTs the catcher has logged so far.
catcher_count() {
  [ -f "$CATCHER_LOG" ] && grep -c '"method": "POST"' "$CATCHER_LOG" || echo 0
}

# True when the NEWEST catcher batch carries a fix within 0.001
# degrees of the injected coordinates (used after the kill, where
# the whole-log check would pass trivially on the pre-kill batch).
catcher_last_has_fix() {
  EXPECT_LAT_NUM="$GEO_LAT" EXPECT_LON_NUM="$GEO_LON" CATCHER_LOG="$CATCHER_LOG" python3 - <<'PY'
import json, os, sys

lat, lon = float(os.environ["EXPECT_LAT_NUM"]), float(os.environ["EXPECT_LON_NUM"])
try:
    with open(os.environ["CATCHER_LOG"], encoding="utf-8") as f:
        lines = f.readlines()
except OSError:
    sys.exit(1)
if not lines:
    sys.exit(1)
try:
    record = json.loads(lines[-1])
    body = json.loads(record["body"])
except (ValueError, KeyError, TypeError):
    sys.exit(1)
for fix in body.get("fixes", []):
    if abs(fix["latitude"] - lat) < 0.001 and abs(fix["longitude"] - lon) < 0.001:
        sys.exit(0)
sys.exit(1)
PY
}
# True when some catcher batch carries a fix within 0.001 degrees of
# the injected coordinates. The emulator stores geo fixes as
# microdegrees, so the posted latitude is 42.35999833..., not the
# 42.36000 the UI formats — a string match on the UI text would
# never hit the catcher log.
catcher_has_fix() {
  EXPECT_LAT_NUM="$GEO_LAT" EXPECT_LON_NUM="$GEO_LON" CATCHER_LOG="$CATCHER_LOG" python3 - <<'PY'
import json, os, sys

lat, lon = float(os.environ["EXPECT_LAT_NUM"]), float(os.environ["EXPECT_LON_NUM"])
try:
    with open(os.environ["CATCHER_LOG"], encoding="utf-8") as f:
        lines = f.readlines()
except OSError:
    sys.exit(1)
for line in lines:
    try:
        record = json.loads(line)
        body = json.loads(record["body"])
    except (ValueError, KeyError, TypeError):
        continue
    for fix in body.get("fixes", []):
        if abs(fix["latitude"] - lat) < 0.001 and abs(fix["longitude"] - lon) < 0.001:
            sys.exit(0)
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

# Snapshot the catcher count BEFORE any fix can be recorded: with
# batchSize 1 the first fix uploads the moment it lands, so a count
# taken after the UI shows the fix would already include the batch
# and the wait below would never see a new one.
before_count="$(catcher_count)"

# Inject the simulated location BEFORE starting tracking, exactly as
# scripts/smoke-android.sh does: the emulator's GPS provider only
# reliably delivers a fix to a listener that registers after the fix
# is set (and the smoke test re-injects in its poll loop). A single
# post-start injection was observed to deliver nothing in 90s.
echo "== Setting simulated location (lon $GEO_LON, lat $GEO_LAT)"
adb emu geo fix "$GEO_LON" "$GEO_LAT" ||
  fail "could not set simulated location with adb emu geo fix"

echo "== Enabling sync (batchSize 1 in the demo)"
tap_button "Enable sync"

echo "== Tapping 'Start tracking'"
tap_button "Start tracking"
sleep 3

# Wait for the app UI to show a fix, re-injecting every 5s like the
# smoke test. This gates the catcher assertion: if no fix ever
# arrives, the failure is location delivery, not sync.
echo "== Waiting for a fix in the UI"
fix_seen=0
for attempt in $(seq 1 12); do
  if dump_ui; then
    if grep -Eq "Fixes recorded: [1-9]" "$DUMP_XML" &&
      grep -q "$EXPECT_LAT" "$DUMP_XML"; then
      fix_seen=1
      break
    fi
  fi
  adb emu geo fix "$GEO_LON" "$GEO_LAT" || true
  sleep 5
done
[ "$fix_seen" = 1 ] ||
  fail "no location fix in UI after ~60s (location delivery, not sync)"

echo "== Waiting for the first batch at the catcher (JS alive)"
catcher_seen=0
for attempt in $(seq 1 12); do
  if [ "$(catcher_count)" -gt "$before_count" ]; then
    catcher_seen=1
    break
  fi
  adb emu geo fix "$GEO_LON" "$GEO_LAT" || true
  sleep 5
done
[ "$catcher_seen" = 1 ] ||
  fail "no batch reached the catcher within ~60s (JS-alive path)"
echo "  catcher received batch 1:"
tail -1 "$CATCHER_LOG"

echo "== Verifying the first batch carries the injected fix"
catcher_has_fix ||
  fail "catcher batch does not contain a fix near $GEO_LAT, $GEO_LON"

echo "== Killing the app process (system-kill simulation, not force-stop)"
old_pid="$(adb shell pidof "$PACKAGE" | tr -d '\r')"
[ -n "$old_pid" ] || fail "no pid for $PACKAGE before kill"
echo "  old pid: $old_pid"
adb root >/dev/null 2>&1 || fail "adb root failed (needs a userdebug emulator)"
adb shell kill -9 "$old_pid" || fail "could not kill $old_pid"
# START_STICKY restarts the service into a fresh process. Wait for a
# DIFFERENT pid: the same pid would mean the kill never landed.
new_pid=""
for attempt in $(seq 1 12); do
  sleep 5
  new_pid="$(adb shell pidof "$PACKAGE" | tr -d '\r' | head -1)"
  if [ -n "$new_pid" ] && [ "$new_pid" != "$old_pid" ]; then
    break
  fi
  new_pid=""
done
[ -n "$new_pid" ] ||
  fail "foreground service did not restart after kill (no new pid in ~60s)"
echo "  service restarted, new pid: $new_pid (old: $old_pid)"
echo "  the app was never relaunched: no Activity, no JS runtime — only the service"

# Snapshot before injecting: the restarted service can record and
# upload a fix the moment the geo fix lands, same race as phase 1.
before_count="$(catcher_count)"

echo "== Injecting another fix into the restarted service"
adb emu geo fix "$GEO_LON" "$GEO_LAT" ||
  fail "could not set simulated location after restart"

echo "== Waiting for the second batch at the catcher (JS down)"
catcher_seen=0
for attempt in $(seq 1 18); do
  if [ "$(catcher_count)" -gt "$before_count" ]; then
    catcher_seen=1
    break
  fi
  adb emu geo fix "$GEO_LON" "$GEO_LAT" || true
  sleep 5
done
[ "$catcher_seen" = 1 ] ||
  fail "no batch reached the catcher within ~90s after the kill (JS-down path)"
echo "  catcher received batch 2:"
tail -1 "$CATCHER_LOG"

echo "== Verifying the second batch carries the injected fix"
catcher_last_has_fix ||
  fail "catcher batch 2 does not contain a fix near $GEO_LAT, $GEO_LON"

echo "== Verifying no fatal exception in logcat"
adb logcat -d >logcat.txt
if grep -q "FATAL EXCEPTION" logcat.txt; then
  echo "FAIL: fatal exception in logcat"
  grep -A 20 "FATAL EXCEPTION" logcat.txt | head -40
  diagnostics
  exit 1
fi

echo "== Saving screencap"
adb shell screencap -p /sdcard/e2e-sync.png
adb pull /sdcard/e2e-sync.png e2e-sync.png || true

echo "E2E SYNC OK: fix uploaded with JS alive AND with JS down after a system kill"
