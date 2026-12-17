package com.pakeku.reactnativebackgroundgeolocation

/**
 * One resolved OS geofence transition: a genuine entry or exit the
 * OS reported for a region the registry knows.
 */
data class OsGeofenceTransition(
  val geofenceId: String,
  /** 'enter' or 'exit'. */
  val action: String,
  /** True when this region asked to start tracking on transitions. */
  val startTracking: Boolean,
)

/**
 * Pure decision logic for OS-delivered geofence transitions (issue
 * #25): given what the OS reported and the persisted registry, which
 * events exist and which of them should start tracking.
 *
 * Kept free of Play Services types (the transition arrives as a
 * plain boolean) and of Android framework classes, so it runs on a
 * plain JVM in unit tests. The broadcast receiver does the OS
 * parsing; this is the policy.
 */
object OsGeofencePolicy {

  /**
   * Resolve one OS transition into per-region events.
   *
   * - Unknown ids (the OS reporting a region the registry no longer
   *   knows) are skipped: the registry is the source of truth.
   * - notifyOnEntry / notifyOnExit mute the event for that direction.
   *   The OS fires each direction independently, so muting an entry
   *   cannot corrupt a later exit — there is no state to corrupt here.
   * - The OS only fires on genuine crossings after registration
   *   (the initial trigger is 0), so there is no synthetic first
   *   event to suppress, unlike the evaluator's conservative
   *   first-fix rule.
   */
  fun resolveTransitions(
    entered: Boolean,
    triggeringIds: List<String>,
    registry: Map<String, GeofenceDefinition>,
  ): List<OsGeofenceTransition> {
    val action = if (entered) "enter" else "exit"
    val out = ArrayList<OsGeofenceTransition>()
    for (id in triggeringIds) {
      val definition = registry[id] ?: continue
      val notify = if (entered) definition.notifyOnEntry else definition.notifyOnExit
      if (!notify) {
        continue
      }
      out.add(
        OsGeofenceTransition(
          geofenceId = id,
          action = action,
          startTracking = definition.startTrackingOnTransition,
        ),
      )
    }
    return out
  }
}
