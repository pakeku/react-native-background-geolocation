package com.pakeku.reactnativebackgroundgeolocation

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap

/**
 * Android engine for the background geolocation module.
 *
 * v0.1 uses the platform LocationManager (no Play Services dependency).
 * Fixes are pushed to JS through the codegen event emitters
 * (emitOnLocation / emitOnError) declared in the TurboModule spec.
 * A foreground service so tracking survives the app being swiped away
 * is the headline v0.2 item; see the README roadmap.
 */
class ReactNativeBackgroundGeolocationModule(reactContext: ReactApplicationContext) :
  NativeReactNativeBackgroundGeolocationSpec(reactContext), LocationListener {

  private val locationManager: LocationManager? =
    reactContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager

  @Volatile
  private var tracking = false

  private var pendingPromise: Promise? = null
  private var singleShot = false

  @SuppressLint("MissingPermission")
  override fun start(config: ReadableMap, promise: Promise) {
    val manager = locationManager
    if (manager == null) {
      promise.reject("E_UNAVAILABLE", "LocationManager is not available on this device")
      return
    }
    val provider = pickProvider(manager, config)
    if (provider == null) {
      promise.reject("E_UNAVAILABLE", "No location provider is enabled")
      return
    }
    val intervalMs =
      if (config.hasKey("interval")) config.getDouble("interval").toLong() else 5_000L
    val distanceFilter =
      if (config.hasKey("distanceFilter")) config.getDouble("distanceFilter").toFloat() else 10f
    try {
      manager.requestLocationUpdates(
        provider,
        intervalMs,
        distanceFilter,
        this,
        Looper.getMainLooper(),
      )
      tracking = true
      promise.resolve(null)
    } catch (e: SecurityException) {
      emitError(1, "Location permission not granted")
      promise.reject("E_PERMISSION", "Location permission not granted", e)
    }
  }

  override fun stop(promise: Promise) {
    locationManager?.removeUpdates(this)
    tracking = false
    singleShot = false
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
    promise.resolve(tracking)
  }

  override fun onLocationChanged(location: Location) {
    val map = fixToMap(location)
    pendingPromise?.let {
      it.resolve(map)
      pendingPromise = null
      if (singleShot && !tracking) {
        locationManager?.removeUpdates(this)
      }
      singleShot = false
    }
    if (tracking) {
      emitOnLocation(map)
    }
  }

  override fun onProviderEnabled(provider: String) = Unit

  override fun onProviderDisabled(provider: String) {
    emitError(2, "Location provider disabled: $provider")
  }

  @Deprecated("Deprecated in the Android SDK; required by the LocationListener interface")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit

  override fun invalidate() {
    locationManager?.removeUpdates(this)
    tracking = false
    super.invalidate()
  }

  private fun pickProvider(manager: LocationManager, config: ReadableMap?): String? {
    val accuracy = config?.let { if (it.hasKey("desiredAccuracy")) it.getString("desiredAccuracy") else null }
    val preferred =
      if (accuracy == "low") LocationManager.NETWORK_PROVIDER else LocationManager.GPS_PROVIDER
    val fallback =
      if (preferred == LocationManager.GPS_PROVIDER) {
        LocationManager.NETWORK_PROVIDER
      } else {
        LocationManager.GPS_PROVIDER
      }
    return when {
      manager.isProviderEnabled(preferred) -> preferred
      manager.isProviderEnabled(fallback) -> fallback
      else -> null
    }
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
    return map
  }

  private fun emitError(code: Int, message: String) {
    val map = Arguments.createMap()
    map.putInt("code", code)
    map.putString("message", message)
    emitOnError(map)
  }

  companion object {
    const val NAME = NativeReactNativeBackgroundGeolocationSpec.NAME
    private const val FRESH_FIX_MS = 60_000L
  }
}
