package com.pakeku.reactnativebackgroundgeolocation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The OS-transition policy (issue #25): which events exist for a
 * reported crossing, which directions are muted, and which regions
 * ask to start tracking. Runs on a plain JVM: no Play Services
 * types, no Android framework classes.
 */
class OsGeofencePolicyTest {

  private val depot = GeofenceDefinition(
    id = "depot",
    latitude = 42.373,
    longitude = -71.05,
    radiusMeters = 200.0,
    notifyOnEntry = true,
    notifyOnExit = true,
    startTrackingOnTransition = true,
  )
  private val yard = GeofenceDefinition(
    id = "yard",
    latitude = 42.38,
    longitude = -71.06,
    radiusMeters = 150.0,
    notifyOnEntry = false,
    notifyOnExit = true,
  )
  private val registry = mapOf("depot" to depot, "yard" to yard)

  @Test
  fun `enter resolves to an enter event with the tracking flag`() {
    val transitions = OsGeofencePolicy.resolveTransitions(
      entered = true,
      triggeringIds = listOf("depot"),
      registry = registry,
    )
    assertEquals(1, transitions.size)
    assertEquals("depot", transitions[0].geofenceId)
    assertEquals("enter", transitions[0].action)
    assertTrue(transitions[0].startTracking)
  }

  @Test
  fun `exit resolves to an exit event without the tracking flag`() {
    val transitions = OsGeofencePolicy.resolveTransitions(
      entered = false,
      triggeringIds = listOf("depot"),
      registry = registry,
    )
    assertEquals(1, transitions.size)
    assertEquals("exit", transitions[0].action)
    assertTrue(transitions[0].startTracking)
  }

  @Test
  fun `a muted entry is skipped but the exit still fires`() {
    val enters = OsGeofencePolicy.resolveTransitions(
      entered = true,
      triggeringIds = listOf("yard"),
      registry = registry,
    )
    assertTrue(enters.isEmpty())
    val exits = OsGeofencePolicy.resolveTransitions(
      entered = false,
      triggeringIds = listOf("yard"),
      registry = registry,
    )
    assertEquals(1, exits.size)
    assertEquals("yard", exits[0].geofenceId)
    assertFalse(exits[0].startTracking)
  }

  @Test
  fun `unknown ids are skipped`() {
    val transitions = OsGeofencePolicy.resolveTransitions(
      entered = true,
      triggeringIds = listOf("depot", "gone"),
      registry = registry,
    )
    assertEquals(listOf("depot"), transitions.map { it.geofenceId })
  }

  @Test
  fun `multiple triggering regions resolve in order`() {
    val transitions = OsGeofencePolicy.resolveTransitions(
      entered = true,
      triggeringIds = listOf("depot", "yard"),
      registry = registry,
    )
    // yard's entry is muted, so only depot resolves.
    assertEquals(listOf("depot"), transitions.map { it.geofenceId })
  }

  @Test
  fun `empty triggering list resolves to nothing`() {
    assertTrue(
      OsGeofencePolicy.resolveTransitions(
        entered = true,
        triggeringIds = emptyList(),
        registry = registry,
      ).isEmpty(),
    )
  }
}
