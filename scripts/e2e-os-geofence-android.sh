#!/usr/bin/env bash
# OS-geofence end-to-end test: a geofence registered while tracking
# is stopped must wake the app through the OS with tracking off.
#
# Runs on the CI host (ubuntu + KVM) with adb available and the emulator
# already booted; cwd is the repo root. Called from
# .github/workflows/e2e-os-geofence-android.yml as a single line, for
# the same reason as scripts/smoke-android.sh: the emulator-runner
# action executes its `script:` one line per /usr/bin/sh invocation,
# so all of the logic lives here, in normal bash.
#
# The UI helpers (dump_ui, button_center) are copied from
# smoke-android.sh on purpose: the smoke script is proven, and this
# test must not risk breaking it by refactoring it into a shared file.
#
# The proof, step by step:
#   1. Register the demo OS geofence in the example app with tracking
#      never started. The module registers it with the OS
#      (GeofencingClient) and logs the registration.
#   2. Prime the fused provider (one explicit fused fix): the
#      geofence engine evaluates transitions against fused
#      locations, and the emulator's fused provider starts out
#      with no location at all.
#   3. Phase 1, live: move inside with the app alive and watch the
#      enter arrive through the live event sink, then move back
#      outside to re-arm.
#   4. Phase 2, wake: kill the app process with `am kill` after
#      moving it to the background (NOT `am force-stop`: force-stop
#      marks the package stopped and the system will not deliver
#      broadcasts to it, which is the user-force-kill case, not the
#      system-kill case). `am kill` SIGKILLs background processes
#      without the stopped flag, and needs no root — `adb root`
#      does not exist on the Play Store image. No foreground
#      service is running: tracking is off. Move inside again: the
#      OS delivers the enter transition to the broadcast receiver
#      in a fresh process — the receiver logs it and persists the
#      event (JS is down).
#   5. Relaunch the app and read the pending events: the stored enter
#      event must come back through getPendingGeofenceEvents().
set -euo pipefail

PACKAGE="${PACKAGE:-pakeku.reactnativebackgroundgeolocation.example}"
APK="example/android/app/build/outputs/apk/release/app-release.apk"
DUMP_XML="/tmp/window_dump.xml"
# Demo geofence (example/src/App.tsx): center 42.373, -71.05, radius
# 200 m. The outside position is the smoke-test location, ~1.4 km
# south — well outside the fence. adb emu geo fix takes LONGITUDE
# first, latitude second — do not swap these.
OUTSIDE_LON="-71.05"
OUTSIDE_LAT="42.36"
INSIDE_LON="-71.05"
INSIDE_LAT="42.373"

diagnostics() {
  echo "== Collecting diagnostics"
  adb shell screencap -p /sdcard/e2e-os-geofence.png >/dev/null 2>&1 || true
  adb pull /sdcard/e2e-os-geofence.png e2e-os-geofence.png >/dev/null 2>&1 || true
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

# True when the UI dump contains the given fixed string.
ui_has() {
  dump_ui && grep -Fq "$1" "$DUMP_XML"
}

# True when logcat contains the given fixed string.
log_has() {
  adb logcat -d 2>/dev/null | grep -Fq "$1"
}

# Kill the app the way the system kills a backgrounded app: move
# it to the background, then `am kill` (SIGKILL via
# killBackgroundProcesses, no stopped flag, so the OS still
# delivers geofence broadcasts — unlike `am force-stop`). Needs no
# root, so it works on the Play Store image too. Falls back to
# `kill -9` via adb root on userdebug images.
kill_app() {
  adb shell input keyevent KEYCODE_HOME
  sleep 2
  adb shell am kill "$PACKAGE" >/dev/null 2>&1
  sleep 5
  if [ -z "$(adb shell pidof "$PACKAGE" | tr -d '\r')" ]; then
    return 0
  fi
  # am kill only kills background processes; if the app is somehow
  # still foreground, retry once after another HOME press.
  adb shell input keyevent KEYCODE_HOME
  sleep 2
  adb shell am kill "$PACKAGE" >/dev/null 2>&1
  sleep 5
  if [ -z "$(adb shell pidof "$PACKAGE" | tr -d '\r')" ]; then
    return 0
  fi
  local pid
  pid="$(adb shell pidof "$PACKAGE" | tr -d '\r')"
  [ -n "$pid" ] || return 0
  adb root >/dev/null 2>&1 || return 1
  adb shell kill -9 "$pid"
  sleep 5
  [ -z "$(adb shell pidof "$PACKAGE" | tr -d '\r')" ]
}

echo "== Running the instrumented wake-path test (receiver -> persist -> drain)"
# GeofenceWakeTest proves the stored half of the wake path with a
# real-format GeofencingEvent while JS is down. It runs first, on
# the already-booted emulator, and cleans up after itself so the
# E2E's registry is unaffected.
(cd example/android && ./gradlew :app:connectedDebugAndroidTest --console=plain) ||
  fail "instrumented wake-path test failed"

echo "== Installing $APK"
adb install -r "$APK"

echo "== Pre-granting location permissions (no permission dialogs)"
adb shell pm grant "$PACKAGE" android.permission.ACCESS_FINE_LOCATION ||
  fail "could not pre-grant ACCESS_FINE_LOCATION"
# Background location needs fine location granted first (API 34).
adb shell pm grant "$PACKAGE" android.permission.ACCESS_BACKGROUND_LOCATION ||
  fail "could not pre-grant ACCESS_BACKGROUND_LOCATION"

echo "== Clearing logcat"
adb logcat -c

echo "== Launching $PACKAGE"
adb shell am start -n "$PACKAGE/.MainActivity"
sleep 10

echo "== Setting simulated location OUTSIDE the demo fence (lon $OUTSIDE_LON, lat $OUTSIDE_LAT)"
adb emu geo fix "$OUTSIDE_LON" "$OUTSIDE_LAT" ||
  fail "could not set simulated location with adb emu geo fix"

echo "== Verifying OS geofencing is available on this device"
available=0
for attempt in $(seq 1 6); do
  if ui_has "OS geofences: available"; then
    available=1
    break
  fi
  sleep 5
done
[ "$available" = 1 ] ||
  fail "OS geofencing not available (Play Services missing on this emulator?)"

echo "== Tapping 'Add OS geofence'"
tap_button "Add OS geofence"

echo "== Waiting for the UI to confirm registration"
registered=0
for attempt in $(seq 1 6); do
  if ui_has "OS geofence: demo-os registered"; then
    registered=1
    break
  fi
  sleep 5
done
[ "$registered" = 1 ] ||
  fail "demo OS geofence never registered in the UI"

echo "== Waiting for the OS registration in logcat"
os_registered=0
for attempt in $(seq 1 6); do
  if log_has "OS geofences registered: 1 regions"; then
    os_registered=1
    break
  fi
  sleep 5
done
[ "$os_registered" = 1 ] ||
  fail "no OS geofence registration in logcat (GeofencingClient call failed?)"

# Prime the fused provider: the geofence engine evaluates
# transitions against fused locations, and on the CI emulator the
# fused provider starts out with no location at all. One explicit
# fused request proves the provider is alive and gives the engine
# its first (outside) fix before the app is killed.
echo "== Priming the fused location provider"
tap_button "Prime fused location"
fused_seen=0
for attempt in $(seq 1 12); do
  if ui_has "Fused: 42."; then
    fused_seen=1
    break
  fi
  sleep 5
done
[ "$fused_seen" = 1 ] ||
  fail "no fused location fix (Play Services fused provider is dead on this emulator)"
echo "  fused provider alive with an outside fix"

# Phase 1 — live transition, app alive: prove the OS actually
# evaluates the geofence and delivers the enter while JS is up.
# (On this emulator the fused service has crashed shortly after
# every app kill so far, so the live phase isolates OS evaluation
# from dead-process delivery: if the enter fires here, the engine
# works and any later failure is about the wake delivery, not the
# geofence itself.)
echo "== Phase 1: injecting a fix INSIDE the demo fence (app alive)"
adb emu geo fix "$INSIDE_LON" "$INSIDE_LAT" ||
  fail "could not set simulated location for the live phase"
echo "== Waiting for the live enter event in the UI"
live_enter=0
for attempt in $(seq 1 36); do
  if ui_has "Geofence event: enter demo-os"; then
    live_enter=1
    break
  fi
  adb emu geo fix "$INSIDE_LON" "$INSIDE_LAT" || true
  sleep 5
done
[ "$live_enter" = 1 ] ||
  fail "no live OS geofence enter in ~180s (OS evaluation did not fire on this emulator)"
echo "  live enter delivered: OS evaluation + receiver + live sink work"

# Re-arm outside so the kill phase starts from a clean crossing.
echo "== Re-arming: driving the device outside (live exit)"
adb emu geo fix "$OUTSIDE_LON" "$OUTSIDE_LAT" || true
live_exit=0
for attempt in $(seq 1 36); do
  if ui_has "Geofence event: exit demo-os"; then
    live_exit=1
    break
  fi
  adb emu geo fix "$OUTSIDE_LON" "$OUTSIDE_LAT" || true
  sleep 5
done
[ "$live_exit" = 1 ] ||
  fail "no live OS geofence exit in ~180s (engine did not re-arm outside)"
echo "  live exit delivered: engine re-armed outside"

# Clear logcat before the kill: the Phase 1 live enter/exit lines
# must not satisfy the Phase 2 wait, which looks for the same
# strings. Without this the wait passes instantly on the stale
# live-enter line and the pending check then correctly finds
# nothing — a false pass that hides a missing wake.
adb logcat -c

echo "== Phase 2: killing the app process (system-kill simulation, not force-stop)"
old_pid="$(adb shell pidof "$PACKAGE" | tr -d '\r')"
[ -n "$old_pid" ] || fail "no pid for $PACKAGE before kill"
echo "  old pid: $old_pid"
kill_app || fail "could not kill $old_pid"
sleep 5
# Tracking is off: no foreground service may be running, and the
# process must stay dead until the OS wakes it for the transition.
if [ -n "$(adb shell pidof "$PACKAGE" | tr -d '\r')" ]; then
  fail "app process came back after kill with tracking off (nothing should restart it)"
fi
if adb shell dumpsys activity services "$PACKAGE" 2>/dev/null | grep -q "LocationForegroundService"; then
  fail "foreground service is running with tracking off"
fi
echo "  process dead, no service: tracking is off"

echo "== Injecting a fix INSIDE the demo fence (lon $INSIDE_LON, lat $INSIDE_LAT)"
adb emu geo fix "$INSIDE_LON" "$INSIDE_LAT" ||
  fail "could not set simulated location after kill"

echo "== Waiting for the OS enter transition in logcat (JS down)"
# ~360s, not 180s: the emulator's fused service crashes shortly
# after the kill in every run and only restarts ~190-280s later.
# The wait has to outlast the crash + restart, with the inside fix
# re-injected throughout, or the engine never gets a location to
# evaluate while the app is down.
enter_seen=0
for attempt in $(seq 1 72); do
  if log_has "OS geofence enter demo-os"; then
    enter_seen=1
    break
  fi
  adb emu geo fix "$INSIDE_LON" "$INSIDE_LAT" || true
  sleep 5
done
if [ "$enter_seen" != 1 ]; then
  # One bounded recovery round: the emulator's Play Services
  # location stack is flaky (the fused service can crash and stay
  # down for minutes, and a GMS restart can drop the OS set).
  # Relaunching re-registers from the persisted registry via the
  # module init reconciliation, then the kill/inject/wait repeats.
  echo "== No enter in ~360s: one recovery round (relaunch to re-register, kill, re-inject)"
  adb shell am start -n "$PACKAGE/.MainActivity"
  sleep 10
  reregistered=0
  for attempt in $(seq 1 6); do
    if log_has "OS geofences registered: 1 regions"; then
      reregistered=1
      break
    fi
    sleep 5
  done
  [ "$reregistered" = 1 ] ||
    fail "no OS geofence re-registration in logcat on relaunch"
  # Re-arm a clean crossing: drive the device outside first (any
  # exit fires live while the app is up, never persisted), so the
  # inside injection after the kill is a fresh boundary crossing.
  echo "  re-registered; driving the device outside before the second kill"
  adb emu geo fix "$OUTSIDE_LON" "$OUTSIDE_LAT" || true
  sleep 10
  echo "  killing the app process again"
  old_pid="$(adb shell pidof "$PACKAGE" | tr -d '\r')"
  [ -n "$old_pid" ] || fail "no pid for $PACKAGE before second kill"
  kill_app || fail "could not kill $old_pid on recovery round"
  sleep 5
  if [ -n "$(adb shell pidof "$PACKAGE" | tr -d '\r')" ]; then
    fail "app process came back after second kill with tracking off"
  fi
  adb emu geo fix "$INSIDE_LON" "$INSIDE_LAT" ||
    fail "could not set simulated location on recovery round"
  for attempt in $(seq 1 72); do
    if log_has "OS geofence enter demo-os"; then
      enter_seen=1
      break
    fi
    adb emu geo fix "$INSIDE_LON" "$INSIDE_LAT" || true
    sleep 5
  done
fi
[ "$enter_seen" = 1 ] ||
  fail "no OS geofence enter in logcat within ~360s x2 (wake path did not fire)"
echo "  enter transition delivered to the receiver with JS down:"
adb logcat -d 2>/dev/null | grep -F "OS geofence enter demo-os" | tail -1

echo "== Verifying the foreground service did NOT start (wake only, no tracking)"
if adb shell dumpsys activity services "$PACKAGE" 2>/dev/null | grep -q "LocationForegroundService"; then
  fail "foreground service started on wake, but the demo region does not ask for tracking"
fi

echo "== Relaunching the app to read the pending events"
adb shell am start -n "$PACKAGE/.MainActivity"
sleep 10

echo "== Tapping 'Check pending events'"
tap_button "Check pending events"

echo "== Waiting for the stored enter event in the UI"
pending_seen=0
for attempt in $(seq 1 6); do
  if ui_has "Pending: enter demo-os"; then
    pending_seen=1
    break
  fi
  sleep 5
done
[ "$pending_seen" = 1 ] ||
  fail "pending enter event did not come back after relaunch"

echo "== Verifying no fatal exception in logcat"
adb logcat -d >logcat.txt
if grep -q "FATAL EXCEPTION" logcat.txt; then
  echo "FAIL: fatal exception in logcat"
  grep -A 20 "FATAL EXCEPTION" logcat.txt | head -40
  diagnostics
  exit 1
fi

echo "== Saving screencap"
adb shell screencap -p /sdcard/e2e-os-geofence.png
adb pull /sdcard/e2e-os-geofence.png e2e-os-geofence.png || true

echo "E2E OS GEOFENCE OK: enter fired with tracking off and JS down, pending event read back after relaunch"
