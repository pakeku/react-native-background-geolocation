package com.pakeku.reactnativebackgroundgeolocation

import android.location.Location

/** A circular region to watch for entries and exits. */
data class GeofenceDefinition(
  val id: String,
  val latitude: Double,
  val longitude: Double,
  val radiusMeters: Double,
  val notifyOnEntry: Boolean = true,
  val notifyOnExit: Boolean = true,
  /**
   * Android only (issue #25), ignored by the in-app evaluator: when
   * an OS-registered geofence fires while tracking is stopped, start
   * the foreground tracking service for this region's transitions.
   */
  val startTrackingOnTransition: Boolean = false,
)

/**
 * Geofence state machine for the Android engine: the native half of
 * the GeofenceEngine policy in src/geo/geofence.ts, mirroring its
 * rules exactly.
 *
 * - A fix is evidence only when its accuracy is acceptable (0-50 m,
 *   the same ceiling the TS policy applies via DEFAULT_FILTER_OPTIONS).
 *   Worse fixes are ignored entirely: they neither fire events nor
 *   establish state.
 * - Definitely inside when distance + accuracy fits the radius,
 *   definitely outside when distance - accuracy clears it; between
 *   those bounds the fix is indeterminate and the region keeps its
 *   prior state (the hysteresis band that prevents enter/exit flapping
 *   on a fence line).
 * - Conservative first-fix rule: a region's first determination only
 *   establishes state and emits nothing; events fire only on
 *   transitions between established states.
 * - notifyOnEntry / notifyOnExit mute individual events while the
 *   state keeps tracking underneath.
 *
 * Events carry the triggering fix, matching the payload contract.
 * Evaluation happens inside the foreground service's fix pipeline, so
 * geofences are evaluated whenever tracking delivers fixes; Android
 * has no OS region monitoring in this library by design (the Play
 * Services Geofencing API is an opt-in engine, not this one).
 */
class GeofenceEvaluator(
  private val onEvent: (geofenceId: String, action: String, location: Location) -> Unit,
) {

  private enum class State { UNKNOWN, INSIDE, OUTSIDE }

  private class TrackedRegion(
    val definition: GeofenceDefinition,
    var state: State = State.UNKNOWN,
  )

  private val regions = LinkedHashMap<String, TrackedRegion>()

  /**
   * Replace the watched set. Regions whose definition is unchanged
   * keep their determined state; new or changed definitions start
   * UNKNOWN, re-arming the conservative first-fix rule for them.
   */
  @Synchronized
  fun setGeofences(definitions: List<GeofenceDefinition>) {
    val next = LinkedHashMap<String, TrackedRegion>()
    for (definition in definitions) {
      val existing = regions[definition.id]
      next[definition.id] =
        if (existing != null && existing.definition == definition) {
          existing
        } else {
          TrackedRegion(definition)
        }
    }
    regions.clear()
    regions.putAll(next)
  }

  /** Feed a fix from the service's location pipeline. */
  @Synchronized
  fun evaluate(location: Location) {
    // Mirror the fix the module emits to JS: a fix with no accuracy
    // reading reports 0 there, so it is 0 here too.
    val accuracy = if (location.hasAccuracy()) location.accuracy.toDouble() else 0.0
    if (accuracy < 0.0 || accuracy > MAX_ACCURACY_METERS) {
      return
    }
    val center = Location("")
    for (tracked in regions.values) {
      val definition = tracked.definition
      center.latitude = definition.latitude
      center.longitude = definition.longitude
      val distance = location.distanceTo(center).toDouble()
      val determined =
        when {
          distance + accuracy <= definition.radiusMeters -> State.INSIDE
          distance - accuracy > definition.radiusMeters -> State.OUTSIDE
          else -> null // Boundary band: keep the prior state.
        } ?: continue
      if (tracked.state == State.UNKNOWN) {
        // Conservative first-fix rule: establish state, emit nothing.
        tracked.state = determined
        continue
      }
      if (determined == tracked.state) {
        continue
      }
      tracked.state = determined
      val entered = determined == State.INSIDE
      val notify = if (entered) definition.notifyOnEntry else definition.notifyOnExit
      if (notify) {
        onEvent(definition.id, if (entered) "enter" else "exit", location)
      }
    }
  }

  companion object {
    /** Same accuracy ceiling as the TS policy (DEFAULT_FILTER_OPTIONS). */
    const val MAX_ACCURACY_METERS = 50.0
  }
}
