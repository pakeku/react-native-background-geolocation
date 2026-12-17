package com.pakeku.reactnativebackgroundgeolocation

import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

/**
 * The sync HTTP uploader: batching, retry policy, and payload shaping.
 *
 * Pure where it can be: [renderBody] and [nextDelayMs] are
 * dependency-free functions so the payload shape and the backoff
 * curve are unit-testable on a plain JVM. [upload] is blocking
 * HttpURLConnection — call it off the main thread — and needs no
 * third-party HTTP client.
 *
 * Semantics (mirroring the JS OfflineFixQueue): a batch is removed
 * from the queue only after the server accepts it (HTTP 2xx). Any
 * other outcome is a failure and the batch stays queued.
 */
object SyncUploader {

  /** Everything the uploader needs, resolved from the JS config. */
  data class UploadConfig(
    val url: String,
    val method: String,
    val headers: Map<String, String>,
    val bodyTemplate: String,
    val deviceId: String?,
  )

  sealed class UploadOutcome {
    /** The server accepted the batch (HTTP 2xx). */
    data object Success : UploadOutcome()

    /** Network error (message) or a non-2xx response (status set). */
    data class Failure(val message: String, val httpStatus: Int? = null) : UploadOutcome()
  }

  /**
   * Render the request body from the template: `{fixes}` is replaced
   * by the JSON array of fix objects, `{deviceId}` by the
   * JSON-encoded device id (or `null` when unset). The template was
   * validated in JS to contain `{fixes}`.
   */
  fun renderBody(template: String, fixesJson: String, deviceId: String?): String {
    return template
      .replace("{fixes}", fixesJson)
      .replace("{deviceId}", if (deviceId == null) "null" else jsonString(deviceId))
  }

  /**
   * Retry delay for the Nth consecutive failure (1-based): the base
   * delay doubled each time, capped at the max. Deterministic — no
   * jitter — so the curve is testable and a fleet's retries stay
   * predictable. Failures reset to zero on the next success.
   */
  fun nextDelayMs(baseMs: Long, maxMs: Long, consecutiveFailures: Int): Long {
    if (consecutiveFailures <= 0) {
      return 0L
    }
    var delay = baseMs
    var step = 1
    while (step < consecutiveFailures && delay < maxMs) {
      delay = minOf(maxMs, delay * 2)
      step += 1
    }
    return minOf(maxMs, delay)
  }

  /** One fix as a JSON object, with the LocationFix field names. */
  fun fixJson(
    latitude: Double,
    longitude: Double,
    accuracy: Float,
    altitude: Double,
    speed: Float,
    heading: Float,
    timestampMs: Long,
    isMock: Boolean,
  ): String {
    return buildString {
      append("{")
      append("\"latitude\":").append(formatDouble(latitude)).append(",")
      append("\"longitude\":").append(formatDouble(longitude)).append(",")
      append("\"accuracy\":").append(formatDouble(accuracy.toDouble())).append(",")
      append("\"altitude\":").append(formatDouble(altitude)).append(",")
      append("\"speed\":").append(formatDouble(speed.toDouble())).append(",")
      append("\"heading\":").append(formatDouble(heading.toDouble())).append(",")
      append("\"timestamp\":").append(timestampMs).append(",")
      append("\"isMock\":").append(isMock)
      append("}")
    }
  }

  /**
   * POST/PUT one batch. Returns Success only on HTTP 2xx. Connect,
   * read, and write timeouts are 15 s: a batch is small, and a hung
   * socket must not wedge the uploader thread.
   */
  fun upload(config: UploadConfig, batchJson: String): UploadOutcome {
    val connection = try {
      (URL(config.url).openConnection() as HttpURLConnection).apply {
        requestMethod = config.method
        connectTimeout = 15_000
        readTimeout = 15_000
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        for ((name, value) in config.headers) {
          setRequestProperty(name, value)
        }
      }
    } catch (e: Exception) {
      return UploadOutcome.Failure("Could not reach ${config.url}: ${e.message ?: e.javaClass.simpleName}")
    }
    return try {
      val body = renderBody(config.bodyTemplate, batchJson, config.deviceId)
      OutputStreamWriter(connection.outputStream, Charsets.UTF_8).use { it.write(body) }
      val status = connection.responseCode
      // Drain the body so the connection can be reused; ignore errors.
      try {
        (if (status in 200..299) connection.inputStream else connection.errorStream)
          ?.bufferedReader()?.use { it.readText() }
      } catch (_: Exception) {
      }
      if (status in 200..299) {
        UploadOutcome.Success
      } else {
        UploadOutcome.Failure("Server answered HTTP $status", status)
      }
    } catch (e: Exception) {
      UploadOutcome.Failure("Upload failed: ${e.message ?: e.javaClass.simpleName}")
    } finally {
      connection.disconnect()
    }
  }

  /** A JSON string literal for [value], with the required escapes. */
  fun jsonString(value: String): String {
    val out = StringBuilder("\"")
    for (ch in value) {
      when (ch) {
        '"' -> out.append("\\\"")
        '\\' -> out.append("\\\\")
        '\n' -> out.append("\\n")
        '\r' -> out.append("\\r")
        '\t' -> out.append("\\t")
        '\b' -> out.append("\\b")
        '\u000C' -> out.append("\\f")
        else -> {
          if (ch.code < 0x20) {
            out.append(String.format("\\u%04x", ch.code))
          } else {
            out.append(ch)
          }
        }
      }
    }
    out.append("\"")
    return out.toString()
  }

  /**
   * Locale-independent number formatting: a German-locale device
   * must never write `42,36` into JSON. Integral doubles render
   * without a decimal point; everything else renders plainly.
   */
  private fun formatDouble(value: Double): String {
    return if (value == kotlin.math.floor(value) && !value.isInfinite()) {
      value.toLong().toString()
    } else {
      java.lang.Double.toString(value)
    }
  }
}
