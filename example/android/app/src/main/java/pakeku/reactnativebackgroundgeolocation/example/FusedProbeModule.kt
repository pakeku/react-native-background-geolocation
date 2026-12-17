package pakeku.reactnativebackgroundgeolocation.example

import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource

/**
 * Demo-only probe for the OS-geofence E2E (issue #25): fused
 * locations for the test. The geofence engine evaluates
 * transitions against fused locations, and on the CI emulator the
 * fused provider starts out with no location at all
 * (getLastLocation() stays null). Worse, a one-shot fix is not
 * enough: the engine only sees locations that arrive while a
 * client holds an active fused request, and the geofence
 * registration alone does not keep the emulator's fused provider
 * producing. So the first call starts a continuous high-accuracy
 * stream (which is what keeps fused fed from the emulated GPS
 * while the app is alive) and also returns one current fix, so
 * the test can prove the provider is alive before the app is
 * killed. This module is example-app scaffolding, not library
 * API.
 */
class FusedProbeModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private var updatesStarted = false

  override fun getName() = "FusedProbe"

  @ReactMethod
  fun getFusedLocation(promise: Promise) {
    try {
      val client = LocationServices.getFusedLocationProviderClient(reactApplicationContext)
      if (!updatesStarted) {
        updatesStarted = true
        val request =
          LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000L).build()
        client.requestLocationUpdates(
          request,
          object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
              // The stream itself is the point: it keeps the fused
              // provider producing from the emulated GPS, so the
              // geofence engine sees the injected fixes. The
              // values are not needed here.
            }
          },
          Looper.getMainLooper(),
        )
      }
      client
        .getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, CancellationTokenSource().token)
        .addOnSuccessListener { location ->
          if (location == null) {
            promise.resolve(null)
            return@addOnSuccessListener
          }
          val map = Arguments.createMap().apply {
            putDouble("latitude", location.latitude)
            putDouble("longitude", location.longitude)
            putDouble("accuracy", location.accuracy.toDouble())
          }
          promise.resolve(map)
        }
        .addOnFailureListener { e -> promise.reject("E_FUSED", e.message, e) }
    } catch (e: Exception) {
      promise.reject("E_FUSED", e.message, e)
    }
  }
}
