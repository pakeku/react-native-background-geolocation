package com.pakeku.reactnativebackgroundgeolocation

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper

/**
 * Foreground service that owns the Android location subscription while
 * tracking is on.
 *
 * A foreground service is what lets tracking survive the user swiping the
 * app away or the system reclaiming the activity: Android requires a
 * visible persistent notification in exchange, which is also honest UX
 * for a location library. The service runs in the app process and hands
 * fixes to the module through the companion callbacks below; it holds no
 * React Native references itself.
 */
class LocationForegroundService : Service(), LocationListener {

  private var locationManager: LocationManager? = null
  private var motionDetector: MotionDetector? = null

  // Stop detection state (the native half of the MotionGate policy in
  // src/geo/gating.ts). The MotionDetector keeps running while the
  // gate is closed; only the GPS subscription stops, which is where
  // the battery goes. The service itself stays alive throughout.
  private val gateHandler = Handler(Looper.getMainLooper())
  private var gateRunnable: Runnable? = null
  private var stopTimeoutMs = 0L
  private var gatePaused = false
  private var stillSinceMs: Long? = null
  /** Session start floor: stillness before it never counts (see MotionGate). */
  private var sessionStartMs = 0L
  private var activeProvider: String? = null
  private var activeIntervalMs = 5_000L
  private var activeDistanceFilter = 10f

  // Geofencing (the native half of the GeofenceEngine policy in
  // src/geo/geofence.ts). The module owns the registry and publishes
  // it through the companion below; the evaluator runs here, in the
  // fix pipeline, so regions are evaluated whenever tracking delivers
  // fixes — including while the stop-detection gate is open. (While
  // the gate is closed no fixes arrive, so nothing evaluates; that is
  // the same trade the gate makes with recording itself.)
  private val geofenceEvaluator = GeofenceEvaluator { geofenceId, action, location ->
    geofenceListener?.invoke(geofenceId, action, location)
  }
  private var syncedGeofences: List<GeofenceDefinition>? = null

  override fun onBind(intent: Intent?): IBinder? = null

  @SuppressLint("MissingPermission")
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_NOTIFICATION_TITLE) ?: DEFAULT_TITLE
    val text = intent?.getStringExtra(EXTRA_NOTIFICATION_TEXT) ?: DEFAULT_TEXT

    // Android requires startForeground to be called promptly after
    // startForegroundService, before any work that can fail.
    startForegroundWithNotification(title, text)

    val manager = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    if (manager == null) {
      errorListener?.invoke(2, "LocationManager is not available on this device")
      stopSelf()
      return START_NOT_STICKY
    }
    locationManager = manager

    // Background sync resumes here too, including a START_STICKY
    // restart into a process with no JS runtime: the manager reads
    // the persisted config and keeps uploading without JS.
    SyncManager.onServiceStarted(this)

    val provider = pickProvider(manager, intent?.getStringExtra(EXTRA_DESIRED_ACCURACY))
    if (provider == null) {
      errorListener?.invoke(2, "No location provider is enabled")
      stopSelf()
      return START_NOT_STICKY
    }
    val intervalMs = intent?.getLongExtra(EXTRA_INTERVAL_MS, 5_000L) ?: 5_000L
    val distanceFilter = intent?.getFloatExtra(EXTRA_DISTANCE_FILTER, 10f) ?: 10f
    stopTimeoutMs =
      intent?.getLongExtra(EXTRA_STOP_TIMEOUT_MS, DEFAULT_STOP_TIMEOUT_MS)
        ?: DEFAULT_STOP_TIMEOUT_MS
    activeProvider = provider
    activeIntervalMs = intervalMs
    activeDistanceFilter = distanceFilter
    sessionStartMs = System.currentTimeMillis()
    resetGate()
    syncGeofencesIfChanged()
    return try {
      manager.requestLocationUpdates(
        provider,
        intervalMs,
        distanceFilter,
        this,
        Looper.getMainLooper(),
      )
      running = true
      motionDetector = MotionDetector(this) { activity, confidence, timestampMs ->
        motionListener?.invoke(activity, confidence, timestampMs)
        handleGateMotion(activity, timestampMs)
      }.also { it.start() }
      START_STICKY
    } catch (e: SecurityException) {
      errorListener?.invoke(1, "Location permission not granted")
      stopSelf()
      START_NOT_STICKY
    }
  }

  /**
   * Feeds a motion classification into the stop-detection gate.
   * Mirrors MotionGate: 'still' starts (never restarts) the clock,
   * any real movement resets it and reopens a closed gate at once,
   * and 'unknown' is inert — it neither pauses nor resumes.
   */
  private fun handleGateMotion(activity: String, timestampMs: Long) {
    if (stopTimeoutMs <= 0L) {
      return
    }
    when (activity) {
      "still" -> {
        if (gatePaused || stillSinceMs != null) {
          return
        }
        // Clamp to the session floor, mirroring MotionGate: a report
        // can describe stillness that began before this session, and
        // that stillness must not exhaust the budget at start.
        val since = maxOf(timestampMs, sessionStartMs)
        stillSinceMs = since
        val elapsed = System.currentTimeMillis() - since
        val remaining = (stopTimeoutMs - elapsed).coerceAtLeast(0L)
        val runnable = Runnable { pauseRecordingForStillness() }
        gateRunnable = runnable
        gateHandler.postDelayed(runnable, remaining)
      }
      "unknown" -> Unit
      else -> {
        cancelGateTimer()
        stillSinceMs = null
        if (gatePaused) {
          resumeRecordingAfterStillness()
        }
      }
    }
  }

  private fun pauseRecordingForStillness() {
    gateRunnable = null
    if (gatePaused) {
      return
    }
    gatePaused = true
    try {
      locationManager?.removeUpdates(this)
    } catch (e: SecurityException) {
      // Permission may already be revoked; the subscription is gone either way.
    }
  }

  @SuppressLint("MissingPermission")
  private fun resumeRecordingAfterStillness() {
    val manager = locationManager ?: return
    val provider = activeProvider ?: return
    try {
      manager.requestLocationUpdates(
        provider,
        activeIntervalMs,
        activeDistanceFilter,
        this,
        Looper.getMainLooper(),
      )
      gatePaused = false
    } catch (e: SecurityException) {
      errorListener?.invoke(1, "Location permission not granted")
    }
  }

  private fun cancelGateTimer() {
    gateRunnable?.let { gateHandler.removeCallbacks(it) }
    gateRunnable = null
  }

  private fun resetGate() {
    cancelGateTimer()
    stillSinceMs = null
    gatePaused = false
  }

  override fun onDestroy() {
    SyncManager.onServiceDestroyed(this)
    resetGate()
    motionDetector?.stop()
    motionDetector = null
    try {
      locationManager?.removeUpdates(this)
    } catch (e: SecurityException) {
      // Permission may already be revoked; the subscription is gone either way.
    }
    running = false
    super.onDestroy()
  }

  override fun onLocationChanged(location: Location) {
    // Durable first: the sync queue records the fix before the
    // volatile JS emit, so a crash between the two cannot lose it.
    // No-op unless sync was configured.
    SyncManager.recordFix(this, location)
    fixListener?.invoke(location)
    syncGeofencesIfChanged()
    geofenceEvaluator.evaluate(location)
  }

  /**
   * Picks up registry changes the module published through the
   * companion while the service is running. The list instance is
   * replaced (never mutated) on every change, so a reference
   * comparison is a complete change check.
   */
  private fun syncGeofencesIfChanged() {
    val current = geofences
    if (current !== syncedGeofences) {
      geofenceEvaluator.setGeofences(current)
      syncedGeofences = current
    }
  }

  override fun onProviderEnabled(provider: String) {
    providerListener?.invoke(provider, true)
  }

  override fun onProviderDisabled(provider: String) {
    providerListener?.invoke(provider, false)
    errorListener?.invoke(2, "Location provider disabled: $provider")
  }

  @Deprecated("Deprecated in the Android SDK; required by the LocationListener interface")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit

  private fun startForegroundWithNotification(title: String, text: String) {
    val channelId = "location_tracking"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        channelId,
        "Location tracking",
        NotificationManager.IMPORTANCE_LOW,
      )
      val manager = getSystemService(NotificationManager::class.java)
      manager?.createNotificationChannel(channel)
    }
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val contentIntent = launchIntent?.let {
      android.app.PendingIntent.getActivity(
        this,
        0,
        it,
        android.app.PendingIntent.FLAG_UPDATE_CURRENT or
          android.app.PendingIntent.FLAG_IMMUTABLE,
      )
    }
    val notification: Notification = Notification.Builder(this, channelId)
      .setContentTitle(title)
      .setContentText(text)
      .setSmallIcon(applicationInfo.icon)
      .setContentIntent(contentIntent)
      .setOngoing(true)
      .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  companion object {
    const val EXTRA_INTERVAL_MS = "intervalMs"
    const val EXTRA_DISTANCE_FILTER = "distanceFilter"
    const val EXTRA_DESIRED_ACCURACY = "desiredAccuracy"
    const val EXTRA_STOP_TIMEOUT_MS = "stopTimeoutMs"

    /** Documented default stop-detection budget: 5 minutes. */
    const val DEFAULT_STOP_TIMEOUT_MS = 5L * 60_000L
    const val EXTRA_NOTIFICATION_TITLE = "notificationTitle"
    const val EXTRA_NOTIFICATION_TEXT = "notificationText"

    private const val NOTIFICATION_ID = 1201
    private const val DEFAULT_TITLE = "Location tracking active"
    private const val DEFAULT_TEXT = "Your location is being recorded."

    /** True while the service holds a live location subscription. */
    @Volatile
    var running: Boolean = false

    /** Set by the module while tracking; receives every accepted fix. */
    @Volatile
    var fixListener: ((Location) -> Unit)? = null

    /** Set by the module while tracking; receives (code, message) errors. */
    @Volatile
    var errorListener: ((Int, String) -> Unit)? = null

    /** Set by the module while tracking; receives motion classifications. */
    @Volatile
    var motionListener: ((String, Int, Long) -> Unit)? = null

    /** Set by the module while tracking; receives (provider, enabled). */
    @Volatile
    var providerListener: ((String, Boolean) -> Unit)? = null

    /**
     * The geofence registry, owned by the module (the source for
     * getGeofences()) and published here for the service's evaluator.
     * Replaced with a fresh list on every change, never mutated.
     */
    @Volatile
    var geofences: List<GeofenceDefinition> = emptyList()

    /** Set by the module while tracking; receives (geofenceId, action, triggering fix). */
    @Volatile
    var geofenceListener: ((String, String, Location) -> Unit)? = null
  }
}

/**
 * Chooses the best enabled provider for the requested accuracy profile:
 * GPS first for 'high'/'balanced', network first for 'low', falling back
 * to whichever provider is enabled.
 */
internal fun pickProvider(manager: LocationManager, desiredAccuracy: String?): String? {
  val preferred =
    if (desiredAccuracy == "low") {
      LocationManager.NETWORK_PROVIDER
    } else {
      LocationManager.GPS_PROVIDER
    }
  val fallback =
    if (preferred == LocationManager.GPS_PROVIDER) {
      LocationManager.NETWORK_PROVIDER
    } else {
      LocationManager.GPS_PROVIDER
    }
  return when {
    manager.isProviderEnabled(preferred) -> preferred
    manager.isProviderEnabled(fallback) -> fallback
    else -> null
  }
}
