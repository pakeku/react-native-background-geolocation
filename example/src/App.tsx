import { useEffect, useRef, useState } from 'react';
import {
  Button,
  PermissionsAndroid,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import BackgroundGeolocation, {
  TrackRecorder,
  type LocationFix,
} from '@nobody-os/react-native-background-geolocation';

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
  spacer: {
    height: 12,
  },
});
