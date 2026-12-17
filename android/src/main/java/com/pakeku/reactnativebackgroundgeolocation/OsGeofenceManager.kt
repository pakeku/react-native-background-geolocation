package com.pakeku.reactnativebackgroundgeolocation

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.location.Location
import android.os.Build
import android.util.Log
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import org.json.JSONArray
import org.json.JSONObject

/**
 * Android OS-registered geofences (issue #25): the GeofencingClient
 * path that wakes the app while tracking is stopped.
 *
 * The deal with Play Services: it is a `compileOnly` dependency, so
 * nothing here ships in the AAR and nothing loads a Play Services
 * class on a build without it. Every entry point goes through
 * [isAvailable] first, which reports false (never throws) when the
 * classes are absent; the in-app evaluator remains the fallback
 * while tracking runs, and OS registration simply does not happen.
 *
 * Lifecycle, owned by the module:
 * - Tracking runs: the evaluator owns the regions; the OS set is
 *   empty, so a crossing can never fire twice.
 * - Tracking stops: the current registry is registered with the OS.
 *   The OS keeps the registration across process death; the registry
 *   itself persists in SharedPreferences so the module can restore
 *   it, reconcile it, and re-register it after a reboot.
 * - A transition arrives at [GeofenceBroadcastReceiver], which runs
 *   in a fresh process when the app is dead: it resolves the
 *   transition against the persisted registry, delivers it live
 *   through [liveGeofenceSink] when JS is up, or stores it in the
 *   pending-events store when it is down. Reading the store via
 *   getPendingGeofenceEvents() clears it, so a live delivery can
 *   never be duplicated by the catch-up call.
 *
 * Registration uses initial trigger 0: the OS fires only on genuine
 * crossings after registration, never a synthetic enter for a device
 * already inside — the same no-synthetic-enter rule the evaluator
 * enforces with its conservative first fix.
 */
object OsGeofenceManager {

  const val ACTION_GEOFENCE_TRANSITION =
    "com.pakeku.reactnativebackgroundgeolocation.GEOFENCE_TRANSITION"

  private const val TAG = "RNBG"
  private const val PREFS_NAME = "rnbg_os_geofences"
  private const val KEY_REGISTRY = "registry"
  private const val KEY_PENDING_EVENTS = "pendingEvents"

  /** The OS accepts at most 100 geofences per app; the first 100 in registry order win. */
  private const val MAX_OS_REGIONS = 100

  private const val NOTIFICATION_ID_WAKE = 1202

  /**
   * Set by the module while JS is alive; the receiver emits through
   * it. Null when JS is down — that is the signal to persist the
   * event instead of emitting it.
   */
  @Volatile
  var liveGeofenceSink: ((geofenceId: String, action: String, location: Location) -> Unit)? = null

  /** True when Play Services is present and usable for geofencing. Never throws. */
  fun isAvailable(context: Context): Boolean {
    return try {
      val result = GoogleApiAvailability.getInstance()
        .isGooglePlayServicesAvailable(context)
      if (result != ConnectionResult.SUCCESS) {
        Log.i(TAG, "OS geofences unavailable: Play Services check returned $result")
      }
      result == ConnectionResult.SUCCESS
    } catch (e: Throwable) {
      // No Play Services client classes in this app — either a
      // de-Googled build, or the app never added the
      // play-services-location dependency (the library declares it
      // compileOnly, so the app must opt in). The OS path is
      // inactive, and nothing here may load a gms class.
      Log.i(TAG, "OS geofences unavailable: Play Services client classes absent (${e.javaClass.simpleName})")
      false
    }
  }

  /** Persist the registry (the module's source of truth, restored on init). */
  fun persistRegistry(context: Context, definitions: List<GeofenceDefinition>) {
    val array = JSONArray()
    for (definition in definitions) {
      array.put(
        JSONObject().apply {
          put("id", definition.id)
          put("latitude", definition.latitude)
          put("longitude", definition.longitude)
          put("radius", definition.radiusMeters)
          put("notifyOnEntry", definition.notifyOnEntry)
          put("notifyOnExit", definition.notifyOnExit)
          put("startTrackingOnTransition", definition.startTrackingOnTransition)
        },
      )
    }
    prefs(context).edit().putString(KEY_REGISTRY, array.toString()).apply()
  }

  /** The persisted registry, or empty when nothing was ever registered. */
  fun loadRegistry(context: Context): List<GeofenceDefinition> {
    val raw = prefs(context).getString(KEY_REGISTRY, null) ?: return emptyList()
    return try {
      val array = JSONArray(raw)
      (0 until array.length()).mapNotNull { i ->
        val obj = array.optJSONObject(i) ?: return@mapNotNull null
        val id = obj.optString("id").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val latitude = obj.optDouble("latitude", Double.NaN)
        val longitude = obj.optDouble("longitude", Double.NaN)
        val radius = obj.optDouble("radius", Double.NaN)
        if (!latitude.isFinite() || !longitude.isFinite() || !radius.isFinite()) {
          return@mapNotNull null
        }
        GeofenceDefinition(
          id = id,
          latitude = latitude,
          longitude = longitude,
          radiusMeters = radius,
          notifyOnEntry = obj.optBoolean("notifyOnEntry", true),
          notifyOnExit = obj.optBoolean("notifyOnExit", true),
          startTrackingOnTransition = obj.optBoolean("startTrackingOnTransition", false),
        )
      }
    } catch (e: Exception) {
      Log.w(TAG, "OS geofence registry unreadable, starting empty", e)
      emptyList()
    }
  }

  /**
   * Register the given regions with the OS, replacing any previous
   * OS set. An empty list removes the OS set. Returns false when
   * Play Services is unavailable (the caller keeps the evaluator
   * fallback); registration itself is async and best-effort, with
   * failures logged, never thrown.
   */
  fun registerOsGeofences(context: Context, definitions: List<GeofenceDefinition>): Boolean {
    if (definitions.isEmpty()) {
      removeAllOsGeofences(context)
      return true
    }
    if (!isAvailable(context)) {
      Log.i(TAG, "OS geofences unavailable: Play Services not present")
      return false
    }
    return try {
      val appContext = context.applicationContext
      val client = LocationServices.getGeofencingClient(appContext)
      val request = GeofencingRequest.Builder().apply {
        setInitialTrigger(0)
        for (definition in definitions.take(MAX_OS_REGIONS)) {
          addGeofence(
            Geofence.Builder()
              .setRequestId(definition.id)
              .setCircularRegion(
                definition.latitude,
                definition.longitude,
                definition.radiusMeters.toFloat().coerceAtLeast(1f),
              )
              .setExpirationDuration(Geofence.NEVER_EXPIRE)
              .setTransitionTypes(
                Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT,
              )
              .build(),
          )
        }
      }.build()
      client.addGeofences(request, geofencePendingIntent(appContext))
        .addOnSuccessListener {
          Log.i(TAG, "OS geofences registered: ${definitions.size} regions")
        }
        .addOnFailureListener { e ->
          Log.w(TAG, "OS geofence registration failed", e)
        }
      true
    } catch (e: Throwable) {
      Log.w(TAG, "OS geofence registration failed", e)
      false
    }
  }

  /** Remove the given regions from the OS set. No-op when Play Services is absent. */
  fun removeOsGeofences(context: Context, ids: List<String>) {
    if (ids.isEmpty() || !isAvailable(context)) {
      return
    }
    try {
      LocationServices.getGeofencingClient(context.applicationContext)
        .removeGeofences(ids)
        .addOnFailureListener { e -> Log.w(TAG, "OS geofence removal failed", e) }
    } catch (e: Throwable) {
      Log.w(TAG, "OS geofence removal failed", e)
    }
  }

  /** Remove every region from the OS set. No-op when Play Services is absent. */
  fun removeAllOsGeofences(context: Context) {
    if (!isAvailable(context)) {
      return
    }
    try {
      LocationServices.getGeofencingClient(context.applicationContext)
        .removeGeofences(geofencePendingIntent(context.applicationContext))
        .addOnFailureListener { e -> Log.w(TAG, "OS geofence removal failed", e) }
    } catch (e: Throwable) {
      Log.w(TAG, "OS geofence removal failed", e)
    }
  }

  /**
   * Deliver one resolved transition: live through the module's sink
   * when JS is up, durable into the pending store when it is down.
   * The two paths are mutually exclusive, so the catch-up call can
   * never duplicate a live delivery.
   */
  fun deliverTransition(context: Context, transition: OsGeofenceTransition, location: Location) {
    val sink = liveGeofenceSink
    if (sink != null) {
      sink(transition.geofenceId, transition.action, location)
      return
    }
    val eventJson = PendingGeofenceEvents.eventJson(
      geofenceId = transition.geofenceId,
      action = transition.action,
      latitude = location.latitude,
      longitude = location.longitude,
      accuracy = if (location.hasAccuracy()) location.accuracy.toDouble() else 0.0,
      altitude = if (location.hasAltitude()) location.altitude else -1.0,
      speed = if (location.hasSpeed()) location.speed.toDouble() else -1.0,
      heading = if (location.hasBearing()) location.bearing.toDouble() else -1.0,
      timestampMs = location.time,
      isMock = location.isFromMockProvider,
    )
    recordPendingEvent(context, eventJson)
    Log.i(TAG, "OS geofence ${transition.action} ${transition.geofenceId} (JS down, stored)")
  }

  /** Take every stored pending event and clear the store. */
  fun drainPendingEvents(context: Context): List<String> {
    val store = loadPendingEvents(context)
    val drained = store.drain()
    savePendingEvents(context, store)
    return drained
  }

  /** Persist one transition that fired while JS was down. */
  fun recordPendingEvent(context: Context, eventJson: String) {
    val store = loadPendingEvents(context)
    store.append(eventJson)
    savePendingEvents(context, store)
  }

  private fun loadPendingEvents(context: Context): PendingGeofenceEvents {
    val store = PendingGeofenceEvents()
    prefs(context).getString(KEY_PENDING_EVENTS, null)?.let { store.load(it) }
    return store
  }

  private fun savePendingEvents(context: Context, store: PendingGeofenceEvents) {
    prefs(context).edit().putString(KEY_PENDING_EVENTS, store.toJsonLines()).apply()
  }

  /**
   * Start the foreground tracking service for a wake transition.
   * Best-effort within Android's background-start limits: Android
   * 12+ refuses a foreground-service start from a background
   * broadcast receiver, so a refusal falls back to a tap-to-start
   * notification instead of crashing or silently doing nothing.
   * The service starts with its defaults; the app should call
   * start() when it comes to the foreground to take over the session.
   */
  fun attemptTrackingStart(context: Context, transition: OsGeofenceTransition) {
    val appContext = context.applicationContext
    val intent = Intent(appContext, LocationForegroundService::class.java)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        appContext.startForegroundService(intent)
      } else {
        appContext.startService(intent)
      }
      Log.i(TAG, "OS geofence ${transition.geofenceId}: tracking started on transition")
    } catch (e: Exception) {
      // ForegroundServiceStartNotAllowedException (API 31+) or a
      // missing permission: fall back to a notification the user taps.
      Log.i(TAG, "OS geofence ${transition.geofenceId}: background service start refused", e)
      postWakeNotification(appContext, transition)
    }
  }

  private fun postWakeNotification(context: Context, transition: OsGeofenceTransition) {
    val channelId = "location_tracking"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        channelId,
        "Location tracking",
        NotificationManager.IMPORTANCE_LOW,
      )
      context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }
    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val contentIntent = launchIntent?.let {
      PendingIntent.getActivity(
        context,
        0,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
    val title = if (transition.action == "enter") {
      "Arrived at ${transition.geofenceId}"
    } else {
      "Left ${transition.geofenceId}"
    }
    // The channel-id constructor needs API 26; the min SDK is 24.
    val notification = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, channelId)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context)
    }
      .setContentTitle(title)
      .setContentText("Tap to start tracking")
      .setSmallIcon(context.applicationInfo.icon)
      .setContentIntent(contentIntent)
      .setAutoCancel(true)
      .build()
    try {
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager)
        ?.notify(NOTIFICATION_ID_WAKE, notification)
    } catch (e: Exception) {
      // Without POST_NOTIFICATIONS (API 33+) the post is dropped
      // silently; anything else is logged, never fatal.
      Log.w(TAG, "OS geofence wake notification failed", e)
    }
  }

  // The geofence PendingIntent MUST be mutable: the system fills
  // in the transition (GeofencingEvent) extras when it fires the
  // intent. An immutable one registers fine on older Play Services
  // but the transition can never be delivered — and newer Play
  // Services reject the registration outright with ApiException 10
  // ("PendingIntent must be mutable"). The wake notification's
  // activity intent stays immutable; only this one is mutable.
  private fun geofencePendingIntent(context: Context): PendingIntent {
    val intent = Intent(context.applicationContext, GeofenceBroadcastReceiver::class.java).apply {
      action = ACTION_GEOFENCE_TRANSITION
    }
    return PendingIntent.getBroadcast(
      context.applicationContext,
      0,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
    )
  }

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
}
