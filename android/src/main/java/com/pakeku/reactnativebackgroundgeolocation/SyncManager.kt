package com.pakeku.reactnativebackgroundgeolocation

import android.content.Context
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import java.io.File

/**
 * Native background sync: the queue, the uploader, and the schedule,
 * owned by neither JS nor the tracking module.
 *
 * Why a singleton, and why it reads its config from SharedPreferences:
 * the foreground service can be restarted by the OS (START_STICKY)
 * into a process with no JS runtime at all. The service must be able
 * to keep recording fixes and uploading them with nobody home — so
 * the config is persisted natively by configureSync, and the manager
 * lazily loads it on first use from any Context. If no config was
 * ever persisted, every method below is a no-op: sync is inert
 * until configured, exactly as documented.
 *
 * Upload triggers, in order of likelihood:
 * 1. A fix arrives and the queue reaches batchSize (immediate attempt).
 * 2. A network becomes available (NetworkCallback, service lifetime).
 * 3. A failed attempt schedules a retry with exponential backoff.
 * 4. JS calls syncNow(), or configureSync() with a backlog pending.
 *
 * Events to JS go through [eventSink], set by the sync TurboModule
 * while JS is alive and cleared when it goes away. When JS is down,
 * uploads still happen; nothing is delivered, and getSyncState() is
 * how JS catches up when it returns.
 */
object SyncManager {

  /** Fully resolved sync config, as persisted. */
  data class PersistedConfig(
    val url: String,
    val method: String,
    val headers: Map<String, String>,
    val batchSize: Int,
    val maxQueueSize: Int,
    val deviceId: String?,
    val bodyTemplate: String,
    val retryBaseDelayMs: Long,
    val retryMaxDelayMs: Long,
  )

  data class FlushResult(val uploadedCount: Int, val remainingCount: Int)

  data class SyncStateSnapshot(
    val configured: Boolean,
    val queueDepth: Int,
    val lastUploadAt: Long?,
    val lastUploadedCount: Int?,
    val lastError: String?,
    val url: String?,
  )

  sealed class SyncEvent {
    data class Uploaded(val uploadedCount: Int, val remainingCount: Int, val timestampMs: Long) : SyncEvent()
    data class Failed(val message: String, val httpStatus: Int?, val remainingCount: Int) : SyncEvent()
  }

  /** Set by the sync TurboModule while JS is alive; null otherwise. */
  @Volatile
  var eventSink: ((SyncEvent) -> Unit)? = null

  private const val PREFS_NAME = "rnbg_sync"
  private const val KEY_URL = "url"
  private const val KEY_METHOD = "method"
  private const val KEY_HEADERS = "headers"
  private const val KEY_BATCH_SIZE = "batchSize"
  private const val KEY_MAX_QUEUE_SIZE = "maxQueueSize"
  private const val KEY_DEVICE_ID = "deviceId"
  private const val KEY_BODY_TEMPLATE = "bodyTemplate"
  private const val KEY_RETRY_BASE_MS = "retryBaseDelayMs"
  private const val KEY_RETRY_MAX_MS = "retryMaxDelayMs"
  private const val KEY_LAST_UPLOAD_AT = "lastUploadAt"
  private const val KEY_LAST_UPLOADED_COUNT = "lastUploadedCount"
  private const val KEY_LAST_ERROR = "lastError"

  @Volatile
  private var cachedConfig: PersistedConfig? = null

  @Volatile
  private var flushing = false

  @Volatile
  private var consecutiveFailures = 0

  @Volatile
  private var retryScheduled = false

  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  private fun queueFile(context: Context): File {
    return File(File(context.applicationContext.filesDir, "rnbg-sync"), "queue.jsonl")
  }

  private fun queue(context: Context): SyncQueue {
    return SyncQueue(queueFile(context))
  }

  /** The persisted config, or null when sync was never configured. */
  @Synchronized
  fun loadConfig(context: Context): PersistedConfig? {
    cachedConfig?.let { return it }
    val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val url = prefs.getString(KEY_URL, null) ?: return null
    val config = PersistedConfig(
      url = url,
      method = prefs.getString(KEY_METHOD, "POST") ?: "POST",
      headers = parseHeaders(prefs.getString(KEY_HEADERS, "") ?: ""),
      batchSize = prefs.getInt(KEY_BATCH_SIZE, 50),
      maxQueueSize = prefs.getInt(KEY_MAX_QUEUE_SIZE, 10_000),
      deviceId = prefs.getString(KEY_DEVICE_ID, null),
      bodyTemplate = prefs.getString(KEY_BODY_TEMPLATE, null)
        ?: "{\"fixes\":{fixes},\"deviceId\":{deviceId}}",
      retryBaseDelayMs = prefs.getLong(KEY_RETRY_BASE_MS, 5_000L),
      retryMaxDelayMs = prefs.getLong(KEY_RETRY_MAX_MS, 300_000L),
    )
    cachedConfig = config
    return config
  }

  /** Persist a config from JS and apply it. Flushes any backlog. */
  @Synchronized
  fun configure(context: Context, config: PersistedConfig) {
    val appContext = context.applicationContext
    appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
      .putString(KEY_URL, config.url)
      .putString(KEY_METHOD, config.method)
      .putString(KEY_HEADERS, serializeHeaders(config.headers))
      .putInt(KEY_BATCH_SIZE, config.batchSize)
      .putInt(KEY_MAX_QUEUE_SIZE, config.maxQueueSize)
      .putString(KEY_DEVICE_ID, config.deviceId)
      .putString(KEY_BODY_TEMPLATE, config.bodyTemplate)
      .putLong(KEY_RETRY_BASE_MS, config.retryBaseDelayMs)
      .putLong(KEY_RETRY_MAX_MS, config.retryMaxDelayMs)
      .apply()
    cachedConfig = config
    consecutiveFailures = 0
    attemptFlushAsync(appContext)
  }

  /**
   * Record one fix from the tracking pipeline. Called by the
   * foreground service on every accepted fix — before the JS emit,
   * so the durable write happens first. No-op when unconfigured.
   */
  fun recordFix(context: Context, location: Location) {
    val config = loadConfig(context) ?: return
    val appContext = context.applicationContext
    val fixJson = SyncUploader.fixJson(
      latitude = location.latitude,
      longitude = location.longitude,
      accuracy = if (location.hasAccuracy()) location.accuracy else -1f,
      altitude = if (location.hasAltitude()) location.altitude else -1.0,
      speed = if (location.hasSpeed()) location.speed else -1f,
      heading = if (location.hasBearing()) location.bearing else -1f,
      timestampMs = location.time,
      isMock = location.isFromMockProvider,
    )
    val q = queue(appContext)
    q.append(fixJson)
    q.trimTo(config.maxQueueSize)
    if (q.count() >= config.batchSize) {
      attemptFlushAsync(appContext)
    }
  }

  /** Flush now, on the calling thread. For syncNow(). */
  fun flushNow(context: Context): FlushResult {
    val appContext = context.applicationContext
    val config = loadConfig(appContext) ?: return FlushResult(0, queue(appContext).count())
    return flushBlocking(appContext, config)
  }

  fun getState(context: Context): SyncStateSnapshot {
    val appContext = context.applicationContext
    val config = loadConfig(appContext)
    val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val lastUploadAt = prefs.getLong(KEY_LAST_UPLOAD_AT, -1L).takeIf { it >= 0 }
    val lastUploadedCount = prefs.getInt(KEY_LAST_UPLOADED_COUNT, -1).takeIf { it >= 0 }
    return SyncStateSnapshot(
      configured = config != null,
      queueDepth = queue(appContext).count(),
      lastUploadAt = lastUploadAt,
      lastUploadedCount = lastUploadedCount,
      lastError = prefs.getString(KEY_LAST_ERROR, null),
      url = config?.url,
    )
  }

  /** Drop every queued fix. Explicit only. */
  fun clearQueue(context: Context) {
    queue(context.applicationContext).clear()
  }

  /**
   * Called by the foreground service on start (including a
   * START_STICKY restart into a JS-less process): load the persisted
   * config, arm the network callback, and try the backlog.
   */
  fun onServiceStarted(context: Context) {
    val appContext = context.applicationContext
    val config = loadConfig(appContext) ?: return
    registerNetworkCallback(appContext)
    if (queue(appContext).count() > 0) {
      attemptFlushAsync(appContext)
    }
  }

  /** Called by the foreground service on destroy. */
  fun onServiceDestroyed(context: Context) {
    unregisterNetworkCallback(context.applicationContext)
  }

  /**
   * One flush attempt per background thread; concurrent attempts are
   * dropped (the in-flight one covers them). Batches leave the queue
   * only on HTTP 2xx; the first failure stops the flush and
   * schedules a retry with backoff.
   */
  private fun flushBlocking(context: Context, config: PersistedConfig): FlushResult {
    synchronized(this) {
      if (flushing) {
        return FlushResult(0, queue(context).count())
      }
      flushing = true
    }
    val q = queue(context)
    var uploaded = 0
    try {
      while (true) {
        val batch = q.readBatch(config.batchSize)
        if (batch.isEmpty()) {
          break
        }
        val batchJson = "[" + batch.joinToString(",") + "]"
        val uploadConfig = SyncUploader.UploadConfig(
          url = config.url,
          method = config.method,
          headers = config.headers,
          bodyTemplate = config.bodyTemplate,
          deviceId = config.deviceId,
        )
        when (val outcome = SyncUploader.upload(uploadConfig, batchJson)) {
          is SyncUploader.UploadOutcome.Success -> {
            q.removeFirst(batch.size)
            uploaded += batch.size
            consecutiveFailures = 0
            recordSuccess(context, batch.size)
            eventSink?.invoke(
              SyncEvent.Uploaded(batch.size, q.count(), System.currentTimeMillis())
            )
          }
          is SyncUploader.UploadOutcome.Failure -> {
            consecutiveFailures += 1
            recordFailure(context, outcome.message)
            eventSink?.invoke(
              SyncEvent.Failed(outcome.message, outcome.httpStatus, q.count())
            )
            scheduleRetry(context, config)
            break
          }
        }
      }
      return FlushResult(uploaded, q.count())
    } finally {
      synchronized(this) {
        flushing = false
      }
    }
  }

  private fun attemptFlushAsync(context: Context) {
    Thread {
      val config = loadConfig(context) ?: return@Thread
      flushBlocking(context, config)
    }.start()
  }

  private fun scheduleRetry(context: Context, config: PersistedConfig) {
    synchronized(this) {
      if (retryScheduled) {
        return
      }
      retryScheduled = true
    }
    val delay = SyncUploader.nextDelayMs(
      config.retryBaseDelayMs,
      config.retryMaxDelayMs,
      consecutiveFailures,
    )
    Handler(Looper.getMainLooper()).postDelayed({
      synchronized(this) {
        retryScheduled = false
      }
      attemptFlushAsync(context)
    }, delay)
  }

  private fun registerNetworkCallback(context: Context) {
    if (networkCallback != null) {
      return
    }
    val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        if (queue(context).count() > 0) {
          attemptFlushAsync(context)
        }
      }
    }
    val request = NetworkRequest.Builder()
      .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .build()
    try {
      manager.registerNetworkCallback(request, callback)
      networkCallback = callback
    } catch (_: Exception) {
      // Registration is best-effort; the retry timer and the next
      // fix still trigger flushes without it.
    }
  }

  private fun unregisterNetworkCallback(context: Context) {
    val callback = networkCallback ?: return
    networkCallback = null
    val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      ?: return
    try {
      manager.unregisterNetworkCallback(callback)
    } catch (_: Exception) {
    }
  }

  private fun recordSuccess(context: Context, uploadedCount: Int) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
      .putLong(KEY_LAST_UPLOAD_AT, System.currentTimeMillis())
      .putInt(KEY_LAST_UPLOADED_COUNT, uploadedCount)
      .remove(KEY_LAST_ERROR)
      .apply()
  }

  private fun recordFailure(context: Context, message: String) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
      .putString(KEY_LAST_ERROR, message)
      .apply()
  }

  /** Headers persist as `name: value` lines; names cannot contain a colon or newline. */
  private fun serializeHeaders(headers: Map<String, String>): String {
    return headers.entries.joinToString("\n") { (name, value) -> "$name: $value" }
  }

  private fun parseHeaders(serialized: String): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    for (line in serialized.lines()) {
      val idx = line.indexOf(": ")
      if (idx > 0) {
        out[line.substring(0, idx)] = line.substring(idx + 2)
      }
    }
    return out
  }
}
