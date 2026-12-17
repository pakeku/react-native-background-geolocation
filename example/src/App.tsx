import { useEffect, useRef, useState } from 'react';
import {
  Button,
  NativeModules,
  PermissionsAndroid,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import BackgroundGeolocation, {
  TrackRecorder,
  addGeofenceListener,
  getPendingGeofenceEvents,
  isOsGeofencingAvailable,
  type GeofenceEvent,
  type LocationFix,
} from '@nobody-os/react-native-background-geolocation';
import {
  addSyncErrorListener,
  addSyncUploadListener,
  configureSync,
  getSyncState,
  syncNow,
} from '@nobody-os/react-native-background-geolocation/sync';

async function ensureAndroidPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    {
      title: 'Location permission',
      message:
        'The example app needs your location to demonstrate background tracking.',
      buttonPositive: 'Allow',
      buttonNegative: 'Deny',
    }
  );
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

export default function App() {
  const recorderRef = useRef(new TrackRecorder());
  const [tracking, setTracking] = useState(false);
  const [lastFix, setLastFix] = useState<LocationFix | null>(null);
  const [distanceKm, setDistanceKm] = useState(0);
  const [fixCount, setFixCount] = useState(0);
  const [status, setStatus] = useState('Idle');
  // Sync demo: the default URL is the Android emulator's alias for
  // the host loopback, so the CI end-to-end test can point it at a
  // catcher on the runner. Point it at your own server to try it
  // for real. batchSize 1 uploads every fix as it lands.
  const [syncUrl, setSyncUrl] = useState('http://10.0.2.2:8765/fixes');
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [syncStatus, setSyncStatus] = useState('Sync off');
  // OS geofence demo (issue #25): a region ~1.4 km north of the
  // smoke-test location, so the E2E can register it while outside,
  // kill the app, then move inside and watch the wake fire with
  // tracking off. startTrackingOnTransition stays false here: the
  // E2E proves the event delivery, not the service start.
  const [osAvailable, setOsAvailable] = useState('OS geofences: ?');
  const [osStatus, setOsStatus] = useState('OS geofence: none');
  const [osEvent, setOsEvent] = useState('Geofence event: none');
  // Demo-only fused-location probe (issue #25): the geofence
  // engine evaluates transitions against fused locations, and on
  // the CI emulator the fused provider starts out with no location
  // at all. Priming one fused fix proves the provider is alive
  // before the E2E kills the app. Provided by the example app's
  // own FusedProbe native module, not by the library.
  const [fusedStatus, setFusedStatus] = useState('Fused: ?');

  useEffect(() => {
    const subscription = BackgroundGeolocation.addLocationListener((fix) => {
      recorderRef.current.addFix({
        latitude: fix.latitude,
        longitude: fix.longitude,
        accuracy: fix.accuracy,
        altitude: fix.altitude,
        speed: fix.speed,
        timestamp: fix.timestamp,
      });
      setLastFix(fix);
      setDistanceKm(recorderRef.current.distanceMeters / 1000);
      setFixCount(recorderRef.current.points.length);
    });
    return () => subscription.remove();
  }, []);

  const refreshSyncState = async () => {
    try {
      const state = await getSyncState();
      setSyncStatus(
        state.configured
          ? `Sync: queued ${state.queueDepth}` +
              (state.lastUploadedCount != null
                ? `, last upload ${state.lastUploadedCount}`
                : '') +
              (state.lastError != null ? `, error: ${state.lastError}` : '')
          : 'Sync off'
      );
    } catch (error) {
      setSyncStatus(`Sync error: ${String(error)}`);
    }
  };

  useEffect(() => {
    const uploadSub = addSyncUploadListener((event) => {
      setSyncStatus(
        `Sync: uploaded ${event.uploadedCount}, queued ${event.remainingCount}`
      );
    });
    const errorSub = addSyncErrorListener((event) => {
      setSyncStatus(`Sync error: ${event.message}`);
    });
    return () => {
      uploadSub.remove();
      errorSub.remove();
    };
  }, []);

  useEffect(() => {
    const geofenceSub = addGeofenceListener((event: GeofenceEvent) => {
      setOsEvent(`Geofence event: ${event.action} ${event.geofenceId}`);
    });
    isOsGeofencingAvailable()
      .then((available) =>
        setOsAvailable(
          available ? 'OS geofences: available' : 'OS geofences: unavailable'
        )
      )
      .catch(() => setOsAvailable('OS geofences: error'));
    return () => {
      geofenceSub.remove();
    };
  }, []);

  const onAddOsGeofence = async () => {
    try {
      await BackgroundGeolocation.addGeofence({
        id: 'demo-os',
        latitude: 42.373,
        longitude: -71.05,
        radius: 200,
        startTrackingOnTransition: false,
      });
      setOsStatus('OS geofence: demo-os registered');
    } catch (error) {
      setOsStatus(`OS geofence error: ${String(error)}`);
    }
  };

  const onRemoveOsGeofence = async () => {
    try {
      await BackgroundGeolocation.removeGeofence('demo-os');
      setOsStatus('OS geofence: none');
    } catch (error) {
      setOsStatus(`OS geofence error: ${String(error)}`);
    }
  };

  const onCheckPendingEvents = async () => {
    try {
      const events = await getPendingGeofenceEvents();
      const [first] = events;
      setOsStatus(
        first != null
          ? `Pending: ${first.action} ${first.geofenceId}`
          : 'Pending: none'
      );
    } catch (error) {
      setOsStatus(`OS geofence error: ${String(error)}`);
    }
  };

  const onPrimeFused = async () => {
    try {
      const fix = await (
        NativeModules.FusedProbe as {
          getFusedLocation: () => Promise<{
            latitude: number;
            longitude: number;
            accuracy: number;
          } | null>;
        }
      ).getFusedLocation();
      setFusedStatus(
        fix != null ? `Fused: ${fix.latitude}, ${fix.longitude}` : 'Fused: none'
      );
    } catch (error) {
      setFusedStatus(`Fused error: ${String(error)}`);
    }
  };

  const onEnableSync = async () => {
    try {
      await configureSync({ url: syncUrl, batchSize: 1 });
      setSyncEnabled(true);
      await refreshSyncState();
    } catch (error) {
      setSyncStatus(`Sync error: ${String(error)}`);
    }
  };

  const onSyncNow = async () => {
    try {
      await syncNow();
      await refreshSyncState();
    } catch (error) {
      setSyncStatus(`Sync error: ${String(error)}`);
    }
  };

  const onStart = async () => {
    const granted = await ensureAndroidPermission();
    if (!granted) {
      setStatus('Permission denied');
      return;
    }
    recorderRef.current.reset();
    setDistanceKm(0);
    setFixCount(0);
    await BackgroundGeolocation.start({
      desiredAccuracy: 'high',
      distanceFilter: 5,
      interval: 3000,
      fastestInterval: 1000,
      debug: true,
    });
    setTracking(true);
    setStatus('Tracking');
  };

  const onStop = async () => {
    await BackgroundGeolocation.stop();
    setTracking(false);
    setStatus('Stopped');
  };

  const onLocate = async () => {
    const granted = await ensureAndroidPermission();
    if (!granted) {
      setStatus('Permission denied');
      return;
    }
    try {
      const fix = await BackgroundGeolocation.getCurrentPosition();
      setLastFix(fix);
      setStatus('Got one-shot fix');
    } catch (error) {
      setStatus(`Position error: ${String(error)}`);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Background Geolocation</Text>
      <Text style={styles.status}>{status}</Text>
      {tracking ? (
        <Button title="Stop tracking" onPress={onStop} />
      ) : (
        <Button title="Start tracking" onPress={onStart} />
      )}
      <View style={styles.spacer} />
      <Button title="Where am I? (one-shot)" onPress={onLocate} />
      <View style={styles.spacer} />
      <Text style={styles.metric}>Distance: {distanceKm.toFixed(3)} km</Text>
      <Text style={styles.metric}>Fixes recorded: {fixCount}</Text>
      {lastFix ? (
        <Text style={styles.fix}>
          Last fix: {lastFix.latitude.toFixed(5)},{' '}
          {lastFix.longitude.toFixed(5)}
          {'\n'}Accuracy: {lastFix.accuracy.toFixed(0)} m · Speed:{' '}
          {lastFix.speed >= 0 ? `${lastFix.speed.toFixed(1)} m/s` : 'n/a'}
        </Text>
      ) : (
        <Text style={styles.fix}>No fix yet</Text>
      )}
      <View style={styles.spacer} />
      <Text style={styles.section}>Background sync (demo)</Text>
      <TextInput
        style={styles.input}
        value={syncUrl}
        onChangeText={setSyncUrl}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {syncEnabled ? (
        <Button title="Sync now" onPress={onSyncNow} />
      ) : (
        <Button title="Enable sync" onPress={onEnableSync} />
      )}
      <Text style={styles.metric}>{syncStatus}</Text>
      <View style={styles.spacer} />
      <Text style={styles.section}>OS geofences (demo)</Text>
      <Text style={styles.metric}>{osAvailable}</Text>
      <Button title="Add OS geofence" onPress={onAddOsGeofence} />
      <View style={styles.spacer} />
      <Button title="Prime fused location" onPress={onPrimeFused} />
      <Text style={styles.metric}>{fusedStatus}</Text>
      <View style={styles.spacer} />
      <Button title="Remove OS geofence" onPress={onRemoveOsGeofence} />
      <View style={styles.spacer} />
      <Button title="Check pending events" onPress={onCheckPendingEvents} />
      <Text style={styles.metric}>{osStatus}</Text>
      <Text style={styles.metric}>{osEvent}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  title: {
    fontSize: 22,
    fontWeight: '600',
    marginBottom: 8,
  },
  status: {
    fontSize: 16,
    marginBottom: 24,
  },
  metric: {
    fontSize: 16,
    marginTop: 4,
  },
  fix: {
    fontSize: 14,
    marginTop: 16,
    textAlign: 'center',
  },
  section: {
    fontSize: 16,
    fontWeight: '600',
    marginTop: 16,
  },
  input: {
    width: '100%',
    borderWidth: 1,
    borderColor: '#999',
    borderRadius: 6,
    padding: 8,
    marginTop: 8,
    marginBottom: 8,
  },
  spacer: {
    height: 12,
  },
});
