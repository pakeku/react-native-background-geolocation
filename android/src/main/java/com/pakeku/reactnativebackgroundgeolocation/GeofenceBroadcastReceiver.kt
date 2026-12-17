package com.pakeku.reactnativebackgroundgeolocation

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.location.Location
import android.util.Log
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent

/**
 * Receives OS geofence transitions while tracking is stopped (issue #25).
 *
 * The receiver runs in a fresh process when the app is dead: it never
 * touches JS or the TurboModule directly. It resolves the transition
 * against the persisted registry, delivers it live when the module's
 * sink is set (app alive) or durably into the pending store when it
 * is not, and optionally starts tracking for regions that asked for
 * it. The module's getPendingGeofenceEvents() is the catch-up for
 * the stored half.
 */
class GeofenceBroadcastReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != OsGeofenceManager.ACTION_GEOFENCE_TRANSITION) {
      return
    }
    val event = GeofencingEvent.fromIntent(intent) ?: return
    if (event.hasError()) {
      Log.w(TAG, "OS geofence error: ${event.errorCode}")
      return
    }
    val entered = when (event.geofenceTransition) {
      Geofence.GEOFENCE_TRANSITION_ENTER -> true
      Geofence.GEOFENCE_TRANSITION_EXIT -> false
      else -> return
    }
    val triggering = event.triggeringGeofences?.map { it.requestId } ?: return
    if (triggering.isEmpty()) {
      return
    }
    val registry = OsGeofenceManager.loadRegistry(context).associateBy { it.id }
    val transitions = OsGeofencePolicy.resolveTransitions(entered, triggering, registry)
    for (transition in transitions) {
      val definition = registry[transition.geofenceId] ?: continue
      val location = event.triggeringLocation ?: syntheticLocation(definition)
      Log.i(TAG, "OS geofence ${transition.action} ${transition.geofenceId}")
      OsGeofenceManager.deliverTransition(context, transition, location)
      if (transition.startTracking) {
        OsGeofenceManager.attemptTrackingStart(context, transition)
      }
    }
  }

  /**
   * The OS sometimes delivers a transition with no triggering
   * location. Mirror the iOS fallback: a synthetic fix at the region
   * center, accuracy set to the radius, timestamp now.
   */
  private fun syntheticLocation(definition: GeofenceDefinition): Location {
    return Location("").apply {
      latitude = definition.latitude
      longitude = definition.longitude
      accuracy = definition.radiusMeters.toFloat()
      time = System.currentTimeMillis()
    }
  }

  private companion object {
    const val TAG = "RNBG"
  }
}
