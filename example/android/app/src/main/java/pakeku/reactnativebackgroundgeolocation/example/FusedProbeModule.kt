package pakeku.reactnativebackgroundgeolocation.example

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource

/**
 * Demo-only probe for the OS-geofence E2E (issue #25): a single
 * fused-location request, so the test can prove Play Services'
 * fused provider actually produces a location from the emulated
 * GPS before the app is killed. The geofence engine evaluates
 * transitions against fused locations; on the CI emulator the
 * fused provider starts out with no location at all
 * (getLastLocation() stays null), and without a first fix the
 * wake path can never fire. This module is example-app
 * scaffolding, not library API: it exists to prime fused and to
 * make a dead fused provider diagnosable in the UI.
 */
class FusedProbeModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName() = "FusedProbe"

  @ReactMethod
  fun getFusedLocation(promise: Promise) {
    try {
      val client = LocationServices.getFusedLocationProviderClient(reactApplicationContext)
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
