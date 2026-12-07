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

    val provider = pickProvider(manager, intent?.getStringExtra(EXTRA_DESIRED_ACCURACY))
    if (provider == null) {
      errorListener?.invoke(2, "No location provider is enabled")
      stopSelf()
      return START_NOT_STICKY
    }
    val intervalMs = intent?.getLongExtra(EXTRA_INTERVAL_MS, 5_000L) ?: 5_000L
    val distanceFilter = intent?.getFloatExtra(EXTRA_DISTANCE_FILTER, 10f) ?: 10f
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
      }.also { it.start() }
      START_STICKY
    } catch (e: SecurityException) {
      errorListener?.invoke(1, "Location permission not granted")
      stopSelf()
      START_NOT_STICKY
    }
  }

  override fun onDestroy() {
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
    fixListener?.invoke(location)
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
