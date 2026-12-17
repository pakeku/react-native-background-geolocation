package pakeku.reactnativebackgroundgeolocation.example

import android.content.Context
import android.content.Intent
import android.location.Location
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.android.gms.location.Geofence
import com.pakeku.reactnativebackgroundgeolocation.GeofenceBroadcastReceiver
import com.pakeku.reactnativebackgroundgeolocation.GeofenceDefinition
import com.pakeku.reactnativebackgroundgeolocation.OsGeofenceManager
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Wake-path test for OS geofences (issue #25): a GeofencingEvent
 * delivered to the broadcast receiver while JS is down (no module
 * created, live sink null) must be persisted, and
 * drainPendingEvents() must return it — the catch-up half of the
 * wake path.
 *
 * The intent is built with the exact extras GeofencingClient puts
 * on a real transition (keys verified against
 * play-services-location 21.3.0). The live half — the OS
 * evaluating a real crossing and delivering it — is proven by the
 * E2E's Phase 1; this test proves the stored half, which the
 * emulator's fused starvation after process death keeps the E2E
 * from observing end to end (no active high-accuracy fused client
 * remains once the app is dead, so the engine never re-evaluates).
 * The test cleans up after itself so the E2E's registry is
 * unaffected.
 */
@RunWith(AndroidJUnit4::class)
class GeofenceWakeTest {

  private val context: Context =
    InstrumentationRegistry.getInstrumentation().targetContext

  @After
  fun tearDown() {
    OsGeofenceManager.persistRegistry(context, emptyList())
    OsGeofenceManager.drainPendingEvents(context)
    OsGeofenceManager.liveGeofenceSink = null
  }

  @Test
  fun enterWithJsDownIsPersistedAndDrained() {
    OsGeofenceManager.persistRegistry(
      context,
      listOf(
        GeofenceDefinition(
          id = "wake-test",
          latitude = 42.373,
          longitude = -71.05,
          radiusMeters = 200.0,
        ),
      ),
    )
    // JS is down in this process: no module, no live sink, so the
    // receiver must persist instead of emitting.
    OsGeofenceManager.liveGeofenceSink = null

    val triggering = Location("gps").apply {
      latitude = 42.373
      longitude = -71.05
      accuracy = 10f
      time = System.currentTimeMillis()
    }
    val intent = Intent(context, GeofenceBroadcastReceiver::class.java).apply {
      action = OsGeofenceManager.ACTION_GEOFENCE_TRANSITION
      putExtra(
        "com.google.android.location.intent.extra.transition",
        Geofence.GEOFENCE_TRANSITION_ENTER,
      )
      putStringArrayListExtra(
        "com.google.android.location.intent.extra.geofence_list",
        arrayListOf("wake-test"),
      )
      putExtra(
        "com.google.android.location.intent.extra.triggering_location",
        triggering,
      )
    }
    context.sendBroadcast(intent)

    // The receiver runs on the broadcast queue; poll the store
    // until the event lands (or time out). Draining consumes, so
    // poll by draining and stop at the first non-empty result.
    var drained: List<String> = emptyList()
    val deadline = System.currentTimeMillis() + 10_000
    while (System.currentTimeMillis() < deadline) {
      drained = OsGeofenceManager.drainPendingEvents(context)
      if (drained.isNotEmpty()) break
      Thread.sleep(200)
    }
    assertEquals(1, drained.size)
    val event = JSONObject(drained[0])
    assertEquals("wake-test", event.getString("geofenceId"))
    assertEquals("enter", event.getString("action"))
    // Draining clears the store: a second drain must be empty, so
    // a live delivery can never be duplicated by catch-up.
    assertTrue(OsGeofenceManager.drainPendingEvents(context).isEmpty())
  }
}
