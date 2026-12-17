package com.pakeku.reactnativebackgroundgeolocation

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Re-registers persisted OS geofences after a reboot (issue #25).
 * The OS clears GeofencingClient registrations on reboot; the
 * registry survives in SharedPreferences, so this restores the wake
 * path without the app having to be opened.
 */
class GeofenceBootReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED) {
      return
    }
    val registry = OsGeofenceManager.loadRegistry(context)
    if (registry.isEmpty()) {
      return
    }
    if (OsGeofenceManager.registerOsGeofences(context, registry)) {
      Log.i(TAG, "OS geofences re-registered after boot: ${registry.size} regions")
    }
  }

  private companion object {
    const val TAG = "RNBG"
  }
}
