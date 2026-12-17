package com.pakeku.reactnativebackgroundgeolocation

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap

/**
 * JS-facing control plane for native background sync. Thin on
 * purpose: every decision (queueing, uploading, retry) lives in
 * [SyncManager], which the tracking service also drives when JS is
 * down. This module only translates the codegen spec into manager
 * calls and forwards manager events to JS.
 *
 * The event sink is set when this module is created and cleared on
 * invalidate: when JS is down, the manager's uploads still happen
 * and its events simply have nowhere to go.
 */
class ReactNativeBackgroundGeolocationSyncModule(reactContext: ReactApplicationContext) :
  NativeReactNativeBackgroundGeolocationSyncSpec(reactContext) {

  init {
    SyncManager.eventSink = { event ->
      when (event) {
        is SyncManager.SyncEvent.Uploaded -> {
          val map = Arguments.createMap()
          map.putDouble("uploadedCount", event.uploadedCount.toDouble())
          map.putDouble("remainingCount", event.remainingCount.toDouble())
          map.putDouble("timestamp", event.timestampMs.toDouble())
          emitOnSyncUpload(map)
        }
        is SyncManager.SyncEvent.Failed -> {
          val map = Arguments.createMap()
          map.putString("message", event.message)
          event.httpStatus?.let { map.putDouble("httpStatus", it.toDouble()) }
          map.putDouble("remainingCount", event.remainingCount.toDouble())
          emitOnSyncError(map)
        }
      }
    }
  }

  override fun configureSync(config: ReadableMap, promise: Promise) {
    val url = config.getString("url")
    if (url.isNullOrEmpty()) {
      promise.reject("E_SYNC_CONFIG", "configureSync requires a non-empty url")
      return
    }
    val headers = LinkedHashMap<String, String>()
    config.getArray("headers")?.let { array -> readHeaders(array, headers) }
    val persisted = SyncManager.PersistedConfig(
      url = url,
      method = config.getString("method") ?: "POST",
      headers = headers,
      batchSize = if (config.hasKey("batchSize")) config.getDouble("batchSize").toInt() else 50,
      maxQueueSize = if (config.hasKey("maxQueueSize")) config.getDouble("maxQueueSize").toInt() else 10_000,
      deviceId = config.getString("deviceId"),
      bodyTemplate = config.getString("bodyTemplate")
        ?: "{\"fixes\":{fixes},\"deviceId\":{deviceId}}",
      retryBaseDelayMs = if (config.hasKey("retryBaseDelayMs")) config.getDouble("retryBaseDelayMs").toLong() else 5_000L,
      retryMaxDelayMs = if (config.hasKey("retryMaxDelayMs")) config.getDouble("retryMaxDelayMs").toLong() else 300_000L,
    )
    SyncManager.configure(reactApplicationContext, persisted)
    promise.resolve(null)
  }

  override fun syncNow(promise: Promise) {
    // Network on the bridge thread would stall JS; flush off-thread
    // and resolve from there (Promise.resolve is thread-safe).
    Thread {
      val result = SyncManager.flushNow(reactApplicationContext)
      val map = Arguments.createMap()
      map.putDouble("uploadedCount", result.uploadedCount.toDouble())
      map.putDouble("remainingCount", result.remainingCount.toDouble())
      promise.resolve(map)
    }.start()
  }

  override fun getSyncState(promise: Promise) {
    val state = SyncManager.getState(reactApplicationContext)
    val map = Arguments.createMap()
    map.putBoolean("configured", state.configured)
    map.putDouble("queueDepth", state.queueDepth.toDouble())
    state.lastUploadAt?.let { map.putDouble("lastUploadAt", it.toDouble()) }
    state.lastUploadedCount?.let { map.putDouble("lastUploadedCount", it.toDouble()) }
    state.lastError?.let { map.putString("lastError", it) }
    state.url?.let { map.putString("url", it) }
    promise.resolve(map)
  }

  override fun clearSyncQueue(promise: Promise) {
    SyncManager.clearQueue(reactApplicationContext)
    promise.resolve(null)
  }

  override fun invalidate() {
    if (SyncManager.eventSink != null) {
      SyncManager.eventSink = null
    }
    super.invalidate()
  }

  private fun readHeaders(array: ReadableArray, out: MutableMap<String, String>) {
    for (i in 0 until array.size()) {
      val entry = array.getMap(i) ?: continue
      val name = entry.getString("name") ?: continue
      val value = entry.getString("value") ?: continue
      out[name] = value
    }
  }

  companion object {
    const val NAME = NativeReactNativeBackgroundGeolocationSyncSpec.NAME
  }
}
