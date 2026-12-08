package com.pakeku.reactnativebackgroundgeolocation

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap

/**
 * Android engine for the background geolocation module.
 *
 * Uses the platform LocationManager (no Play Services dependency).
 * Continuous tracking runs inside [LocationForegroundService] so it
 * survives the app being swiped away; the service hands fixes back here
 * and they are pushed to JS through the codegen event emitters
 * (emitOnLocation / emitOnError) declared in the TurboModule spec.
 * One-shot getCurrentPosition requests subscribe directly from the
 * module, since they do not need the service's durability.
 */
class ReactNativeBackgroundGeolocationModule(reactContext: ReactApplicationContext) :
  NativeReactNativeBackgroundGeolocationSpec(reactContext), LocationListener {

  private val locationManager: LocationManager? =
    reactContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager

  @Volatile
  private var tracking = false

  /** Lifetime counters for getDiagnostics (never reset per session). */
  @Volatile
  private var startCount = 0
  @Volatile
  private var stopCount = 0
  @Volatile
  private var errorsEmitted = 0
  @Volatile
  private var locationsEmitted = 0

  private var pendingPromise: Promise? = null
  private var singleShot = false

  /**
   * The geofence registry. The module owns it (it is the source for
   * getGeofences(), independent of whether the service is running)
   * and publishes snapshots to the foreground service, whose
   * evaluator consumes them in its fix pipeline.
   */
  private val geofenceRegistry = LinkedHashMap<String, GeofenceDefinition>()

  override fun start(config: ReadableMap, promise: Promise) {
    startCount += 1
    val manager = locationManager
    if (manager == null) {
      promise.reject("E_UNAVAILABLE", "LocationManager is not available on this device")
      return
    }
    val accuracy =
      if (config.hasKey("desiredAccuracy")) config.getString("desiredAccuracy") else null
    if (pickProvider(manager, accuracy) == null) {
      promise.reject("E_UNAVAILABLE", "No location provider is enabled")
      return
    }

    LocationForegroundService.fixListener = { location -> handleFix(location) }
    LocationForegroundService.errorListener = { code, message -> emitError(code, message) }
    LocationForegroundService.motionListener = { activity, confidence, timestampMs ->
      emitMotion(activity, confidence, timestampMs)
    }
    LocationForegroundService.providerListener = { _, _ -> emitProviderState() }
    LocationForegroundService.geofenceListener = { geofenceId, action, location ->
      emitGeofence(geofenceId, action, location)
    }
    // Re-sync on start: the registry may have changed while the
    // service was stopped, and the fresh service instance starts
    // from the companion snapshot.
    syncGeofencesToService()

    val intent = Intent(reactApplicationContext, LocationForegroundService::class.java).apply {
      putExtra(
        LocationForegroundService.EXTRA_INTERVAL_MS,
        if (config.hasKey("interval")) config.getDouble("interval").toLong() else 5_000L,
      )
      putExtra(
        LocationForegroundService.EXTRA_DISTANCE_FILTER,
        if (config.hasKey("distanceFilter")) config.getDouble("distanceFilter").toFloat() else 10f,
      )
      putExtra(LocationForegroundService.EXTRA_DESIRED_ACCURACY, accuracy)
      // Stop detection: absent means the documented default (5 min);
      // 0 disables the gate. The service implements the policy.
      putExtra(
        LocationForegroundService.EXTRA_STOP_TIMEOUT_MS,
        if (config.hasKey("stopTimeout")) {
          (config.getDouble("stopTimeout") * 60_000).toLong()
        } else {
          5L * 60_000L
        },
      )
      if (config.hasKey("notificationTitle")) {
        putExtra(
          LocationForegroundService.EXTRA_NOTIFICATION_TITLE,
          config.getString("notificationTitle"),
        )
      }
      if (config.hasKey("notificationText")) {
        putExtra(
          LocationForegroundService.EXTRA_NOTIFICATION_TEXT,
          config.getString("notificationText"),
        )
      }
    }
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        reactApplicationContext.startForegroundService(intent)
      } else {
        reactApplicationContext.startService(intent)
      }
      tracking = true
      promise.resolve(null)
    } catch (e: SecurityException) {
      LocationForegroundService.fixListener = null
      LocationForegroundService.errorListener = null
      LocationForegroundService.motionListener = null
      LocationForegroundService.providerListener = null
      LocationForegroundService.geofenceListener = null
      emitError(1, "Location permission not granted")
      promise.reject("E_PERMISSION", "Location permission not granted", e)
    }
  }

  override fun stop(promise: Promise) {
    stopCount += 1
    reactApplicationContext.stopService(
      Intent(reactApplicationContext, LocationForegroundService::class.java)
    )
    LocationForegroundService.fixListener = null
    LocationForegroundService.errorListener = null
    LocationForegroundService.motionListener = null
    LocationForegroundService.providerListener = null
    LocationForegroundService.geofenceListener = null
    if (singleShot) {
      locationManager?.removeUpdates(this)
      singleShot = false
    }
    tracking = false
    pendingPromise = null
    promise.resolve(null)
  }

  @SuppressLint("MissingPermission")
  override fun getCurrentPosition(promise: Promise) {
    val manager = locationManager
    if (manager == null) {
      promise.reject("E_UNAVAILABLE", "LocationManager is not available on this device")
      return
    }
    val lastKnown = lastKnownFix(manager)
    if (lastKnown != null && System.currentTimeMillis() - lastKnown.time < FRESH_FIX_MS) {
      promise.resolve(fixToMap(lastKnown))
      return
    }
    val provider = pickProvider(manager, null)
    if (provider == null) {
      promise.reject("E_UNAVAILABLE", "No location provider is enabled")
      return
    }
    try {
      pendingPromise = promise
      singleShot = true
      manager.requestLocationUpdates(provider, 0L, 0f, this, Looper.getMainLooper())
    } catch (e: SecurityException) {
      pendingPromise = null
      singleShot = false
      promise.reject("E_PERMISSION", "Location permission not granted", e)
    }
  }

  override fun isTracking(promise: Promise) {
    promise.resolve(tracking || LocationForegroundService.running)
  }

  /**
   * The engine's account of itself over the promise channel (see the
   * spec). Android omits eventChannelAttached: its emitter binding
   * has no equivalent per-instance signal to report.
   */
  override fun getDiagnostics(promise: Promise) {
    val map = Arguments.createMap()
    map.putDouble("startCount", startCount.toDouble())
    map.putDouble("stopCount", stopCount.toDouble())
    map.putDouble("errorsEmitted", errorsEmitted.toDouble())
    map.putDouble("locationsEmitted", locationsEmitted.toDouble())
    map.putBoolean("tracking", tracking || LocationForegroundService.running)
    map.putString("authorization", authorizationState())
    promise.resolve(map)
  }

  private fun authorizationState(): String {
    val context = reactApplicationContext
    val fineGranted =
      context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
        PackageManager.PERMISSION_GRANTED
    if (!fineGranted) {
      return "denied"
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val backgroundGranted =
        context.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) ==
          PackageManager.PERMISSION_GRANTED
      return if (backgroundGranted) "always" else "whenInUse"
    }
    return "always"
  }

  override fun addGeofence(geofence: ReadableMap, promise: Promise) {
    parseGeofence(geofence)?.let { definition ->
      synchronized(geofenceRegistry) { geofenceRegistry[definition.id] = definition }
      syncGeofencesToService()
    }
    promise.resolve(null)
  }

  override fun addGeofences(geofences: ReadableArray, promise: Promise) {
    synchronized(geofenceRegistry) {
      for (i in 0 until geofences.size()) {
        val entry = geofences.getMap(i) ?: continue
        parseGeofence(entry)?.let { geofenceRegistry[it.id] = it }
      }
    }
    syncGeofencesToService()
    promise.resolve(null)
  }

  override fun removeGeofence(id: String, promise: Promise) {
    synchronized(geofenceRegistry) { geofenceRegistry.remove(id) }
    syncGeofencesToService()
    promise.resolve(null)
  }

  override fun removeAllGeofences(promise: Promise) {
    synchronized(geofenceRegistry) { geofenceRegistry.clear() }
    syncGeofencesToService()
    promise.resolve(null)
  }

  override fun getGeofences(promise: Promise) {
    val array = Arguments.createArray()
    synchronized(geofenceRegistry) {
      for (definition in geofenceRegistry.values) {
        val map = Arguments.createMap()
        map.putString("id", definition.id)
        map.putDouble("latitude", definition.latitude)
        map.putDouble("longitude", definition.longitude)
        map.putDouble("radius", definition.radiusMeters)
        map.putBoolean("notifyOnEntry", definition.notifyOnEntry)
        map.putBoolean("notifyOnExit", definition.notifyOnExit)
        array.pushMap(map)
      }
    }
    promise.resolve(array)
  }

  /** JS map -> definition, or null when a required field is absent. */
  private fun parseGeofence(map: ReadableMap): GeofenceDefinition? {
    if (
      !map.hasKey("id") || !map.hasKey("latitude") ||
      !map.hasKey("longitude") || !map.hasKey("radius")
    ) {
      return null
    }
    val id = map.getString("id") ?: return null
    if (id.isEmpty()) {
      return null
    }
    return GeofenceDefinition(
      id = id,
      latitude = map.getDouble("latitude"),
      longitude = map.getDouble("longitude"),
      radiusMeters = map.getDouble("radius"),
      notifyOnEntry = if (map.hasKey("notifyOnEntry")) map.getBoolean("notifyOnEntry") else true,
      notifyOnExit = if (map.hasKey("notifyOnExit")) map.getBoolean("notifyOnExit") else true,
    )
  }

  /** Publishes a fresh registry snapshot to the foreground service. */
  private fun syncGeofencesToService() {
    LocationForegroundService.geofences =
      synchronized(geofenceRegistry) { geofenceRegistry.values.toList() }
  }

  override fun onLocationChanged(location: Location) {
    // Module-level subscription: single-shot requests only.
    val map = fixToMap(location)
    pendingPromise?.let {
      it.resolve(map)
      pendingPromise = null
    }
    if (singleShot && !tracking) {
      locationManager?.removeUpdates(this)
    }
    singleShot = false
  }

  /** Fixes arriving from the foreground service while tracking. */
  private fun handleFix(location: Location) {
    val map = fixToMap(location)
    pendingPromise?.let {
      it.resolve(map)
      pendingPromise = null
      if (singleShot) {
        locationManager?.removeUpdates(this)
        singleShot = false
      }
    }
    if (tracking) {
      locationsEmitted += 1
      emitOnLocation(map)
    }
  }

  override fun onProviderEnabled(provider: String) {
    emitProviderState()
  }

  override fun onProviderDisabled(provider: String) {
    emitProviderState()
    emitError(2, "Location provider disabled: $provider")
  }

  @Deprecated("Deprecated in the Android SDK; required by the LocationListener interface")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit

  override fun invalidate() {
    reactApplicationContext.stopService(
      Intent(reactApplicationContext, LocationForegroundService::class.java)
    )
    LocationForegroundService.fixListener = null
    LocationForegroundService.errorListener = null
    LocationForegroundService.motionListener = null
    LocationForegroundService.providerListener = null
    LocationForegroundService.geofenceListener = null
    locationManager?.removeUpdates(this)
    tracking = false
    super.invalidate()
  }

  private fun lastKnownFix(manager: LocationManager): Location? {
    val gps = try { manager.getLastKnownLocation(LocationManager.GPS_PROVIDER) } catch (e: SecurityException) { null }
    val network = try { manager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) } catch (e: SecurityException) { null }
    return listOfNotNull(gps, network).maxByOrNull { it.time }
  }

  private fun fixToMap(location: Location): WritableMap {
    val map = Arguments.createMap()
    map.putDouble("latitude", location.latitude)
    map.putDouble("longitude", location.longitude)
    map.putDouble("accuracy", location.accuracy.toDouble())
    map.putDouble("altitude", if (location.hasAltitude()) location.altitude else -1.0)
    map.putDouble("speed", if (location.hasSpeed()) location.speed.toDouble() else -1.0)
    map.putDouble("heading", if (location.hasBearing()) location.bearing.toDouble() else -1.0)
    map.putDouble("timestamp", location.time.toDouble())
    map.putBoolean("isMock", location.isFromMockProvider)
    return map
  }

  private fun emitError(code: Int, message: String) {
    errorsEmitted += 1
    val map = Arguments.createMap()
    map.putInt("code", code)
    map.putString("message", message)
    emitOnError(map)
  }

  private fun emitMotion(activity: String, confidence: Int, timestampMs: Long) {
    val map = Arguments.createMap()
    map.putString("activity", activity)
    map.putInt("confidence", confidence)
    map.putDouble("timestamp", timestampMs.toDouble())
    emitOnMotionChange(map)
  }

  private fun emitGeofence(geofenceId: String, action: String, location: Location) {
    val map = Arguments.createMap()
    map.putString("geofenceId", geofenceId)
    map.putString("action", action)
    map.putMap("location", fixToMap(location))
    map.putDouble("timestamp", location.time.toDouble())
    emitOnGeofence(map)
  }

  private fun emitProviderState() {
    val manager = locationManager ?: return
    val fineGranted =
      reactApplicationContext.checkSelfPermission(
        android.Manifest.permission.ACCESS_FINE_LOCATION,
      ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    val coarseGranted =
      reactApplicationContext.checkSelfPermission(
        android.Manifest.permission.ACCESS_COARSE_LOCATION,
      ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    val backgroundGranted =
      Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
        reactApplicationContext.checkSelfPermission(
          android.Manifest.permission.ACCESS_BACKGROUND_LOCATION,
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    val authorization =
      when {
        fineGranted && backgroundGranted -> "always"
        fineGranted || coarseGranted -> "whenInUse"
        else -> "denied"
      }
    val map = Arguments.createMap()
    map.putBoolean(
      "gpsEnabled",
      try {
        manager.isProviderEnabled(LocationManager.GPS_PROVIDER)
      } catch (e: IllegalArgumentException) {
        false
      },
    )
    map.putBoolean(
      "networkEnabled",
      try {
        manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
      } catch (e: IllegalArgumentException) {
        false
      },
    )
    map.putString("authorization", authorization)
    map.putDouble("timestamp", System.currentTimeMillis().toDouble())
    emitOnProviderChange(map)
  }

  companion object {
    const val NAME = NativeReactNativeBackgroundGeolocationSpec.NAME
    private const val FRESH_FIX_MS = 60_000L
  }
}
