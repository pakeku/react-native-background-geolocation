package com.pakeku.reactnativebackgroundgeolocation

/**
 * The pending-events store for OS geofence transitions that fired
 * while no JS runtime was listening (issue #25). Pure Kotlin: no
 * Android framework classes, so it runs on a plain JVM in unit
 * tests. The manager owns the durable copy (SharedPreferences);
 * this is the list logic and the wire format.
 *
 * Wire format: one JSON object per event, matching the GeofenceEvent
 * bridge shape, one per line. Events are JSON-built by hand (no
 * org.json on a plain JVM) with a small escaper for ids, and the
 * loader is a plain line split — an event never contains a raw
 * newline, because the escaper removes them.
 */
class PendingGeofenceEvents {

  private val events = ArrayDeque<String>()

  /** Append one serialized event; drops the oldest past the cap. */
  fun append(eventJson: String) {
    events.addLast(eventJson)
    while (events.size > MAX_PENDING_EVENTS) {
      events.removeFirst()
    }
  }

  /** All stored events, in arrival order. */
  fun snapshot(): List<String> = events.toList()

  /** Take every stored event and empty the store. */
  fun drain(): List<String> {
    val drained = events.toList()
    events.clear()
    return drained
  }

  fun isEmpty(): Boolean = events.isEmpty()

  /** Serialize for SharedPreferences: one event JSON object per line. */
  fun toJsonLines(): String = events.joinToString("\n")

  /** Restore from persisted lines; malformed lines are skipped, never fatal. */
  fun load(jsonLines: String) {
    events.clear()
    for (line in jsonLines.lines()) {
      if (line.isBlank()) {
        continue
      }
      // A stored event is a single JSON object; a line that is not
      // one cannot be an event we wrote.
      val trimmed = line.trim()
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        events.addLast(trimmed)
      }
    }
    while (events.size > MAX_PENDING_EVENTS) {
      events.removeFirst()
    }
  }

  companion object {
    /** Transitions are rare; a hundred stored events is far past any real backlog. */
    const val MAX_PENDING_EVENTS = 100

    /**
     * One GeofenceEvent-shaped JSON object. Location fields mirror
     * the module's fixToMap: -1 for unavailable altitude/speed/
     * heading, accuracy 0 when the fix carries none.
     */
    fun eventJson(
      geofenceId: String,
      action: String,
      latitude: Double,
      longitude: Double,
      accuracy: Double,
      altitude: Double,
      speed: Double,
      heading: Double,
      timestampMs: Long,
      isMock: Boolean,
    ): String {
      return buildString {
        append("{\"geofenceId\":\"")
        append(escapeJsonString(geofenceId))
        append("\",\"action\":\"")
        append(escapeJsonString(action))
        append("\",\"location\":{\"latitude\":")
        append(jsonNumber(latitude))
        append(",\"longitude\":")
        append(jsonNumber(longitude))
        append(",\"accuracy\":")
        append(jsonNumber(accuracy))
        append(",\"altitude\":")
        append(jsonNumber(altitude))
        append(",\"speed\":")
        append(jsonNumber(speed))
        append(",\"heading\":")
        append(jsonNumber(heading))
        append(",\"timestamp\":")
        append(timestampMs)
        append(",\"isMock\":")
        append(isMock)
        append("},\"timestamp\":")
        append(timestampMs)
        append("}")
      }
    }

    /** A finite double as JSON, or -1 when the value is not a real number. */
    internal fun jsonNumber(value: Double): String {
      return if (value.isFinite()) value.toString() else "-1"
    }

    /** Minimal JSON string escaping: quotes, backslashes, control characters. */
    internal fun escapeJsonString(value: String): String {
      val out = StringBuilder(value.length + 2)
      for (c in value) {
        when (c) {
          '"' -> out.append("\\\"")
          '\\' -> out.append("\\\\")
          '\n' -> out.append("\\n")
          '\r' -> out.append("\\r")
          '\t' -> out.append("\\t")
          else -> {
            if (c.code < 0x20) {
              out.append("\\u%04x".format(c.code))
            } else {
              out.append(c)
            }
          }
        }
      }
      return out.toString()
    }
  }
}
