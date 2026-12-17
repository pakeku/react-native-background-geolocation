package com.pakeku.reactnativebackgroundgeolocation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The pending-events store (issue #25): append, oldest-first drain,
 * the 100-event cap, and the line-delimited persistence round-trip.
 * Runs on a plain JVM: no Android framework classes.
 */
class PendingGeofenceEventsTest {

  private fun anEvent(id: String, action: String = "enter"): String {
    return PendingGeofenceEvents.eventJson(
      geofenceId = id,
      action = action,
      latitude = 42.373,
      longitude = -71.05,
      accuracy = 12.0,
      altitude = -1.0,
      speed = -1.0,
      heading = -1.0,
      timestampMs = 1_700_000_000_000L,
      isMock = false,
    )
  }

  @Test
  fun `empty store drains to nothing`() {
    val store = PendingGeofenceEvents()
    assertTrue(store.isEmpty())
    assertEquals(emptyList<String>(), store.drain())
  }

  @Test
  fun `append then drain returns oldest first and empties the store`() {
    val store = PendingGeofenceEvents()
    store.append(anEvent("a"))
    store.append(anEvent("b", "exit"))
    assertEquals(listOf(anEvent("a"), anEvent("b", "exit")), store.drain())
    assertTrue(store.isEmpty())
  }

  @Test
  fun `the store caps at 100 events, dropping the oldest`() {
    val store = PendingGeofenceEvents()
    for (i in 0 until 105) {
      store.append(anEvent("geofence-$i"))
    }
    val drained = store.drain()
    assertEquals(PendingGeofenceEvents.MAX_PENDING_EVENTS, drained.size)
    assertTrue(drained[0].contains("geofence-5"))
    assertTrue(drained.last().contains("geofence-104"))
  }

  @Test
  fun `toJsonLines and load round-trip`() {
    val store = PendingGeofenceEvents()
    store.append(anEvent("depot"))
    store.append(anEvent("yard", "exit"))
    val restored = PendingGeofenceEvents()
    restored.load(store.toJsonLines())
    assertEquals(store.snapshot(), restored.snapshot())
  }

  @Test
  fun `load skips malformed lines instead of failing`() {
    val store = PendingGeofenceEvents()
    store.load("not json\n" + anEvent("depot") + "\n\n")
    assertEquals(listOf(anEvent("depot")), store.snapshot())
  }

  @Test
  fun `eventJson escapes quotes and backslashes in ids`() {
    val json = PendingGeofenceEvents.eventJson(
      geofenceId = "we\"ird\\id",
      action = "enter",
      latitude = 42.373,
      longitude = -71.05,
      accuracy = 12.0,
      altitude = -1.0,
      speed = -1.0,
      heading = -1.0,
      timestampMs = 1_700_000_000_000L,
      isMock = false,
    )
    assertTrue(json.contains("\"geofenceId\":\"we\\\"ird\\\\id\""))
    assertTrue(json.contains("\"action\":\"enter\""))
    assertTrue(json.contains("\"latitude\":42.373"))
    assertTrue(json.contains("\"timestamp\":1700000000000"))
  }

  @Test
  fun `eventJson replaces non-finite numbers with -1`() {
    val json = PendingGeofenceEvents.eventJson(
      geofenceId = "depot",
      action = "enter",
      latitude = Double.NaN,
      longitude = -71.05,
      accuracy = Double.POSITIVE_INFINITY,
      altitude = -1.0,
      speed = -1.0,
      heading = -1.0,
      timestampMs = 1_700_000_000_000L,
      isMock = false,
    )
    assertTrue(json.contains("\"latitude\":-1"))
    assertTrue(json.contains("\"accuracy\":-1"))
  }
}
