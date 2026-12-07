package com.pakeku.reactnativebackgroundgeolocation

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import kotlin.math.sqrt

/**
 * Classifies device motion from the platform sensors, no Play Services.
 *
 * Android has no dependency-free equivalent of iOS CoreMotion, so this
 * detector fuses the two signals every phone has: the accelerometer
 * (is the device physically moving, and how violently) and the step
 * counter (cadence separates walking from running). It evaluates on a
 * fixed cadence and reports only changes, mirroring the iOS event
 * contract: still / walking / running with a confidence level
 * (2 = step-counter backed, 1 = accelerometer only).
 */
class MotionDetector(
  context: Context,
  private val onChange: (activity: String, confidence: Int, timestampMs: Long) -> Unit,
) : SensorEventListener {

  private val sensorManager =
    context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
  private val accelerometer: Sensor? =
    sensorManager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
  private val stepCounter: Sensor? =
    sensorManager?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)

  private var running = false
  private var lastActivity: String? = null

  // Accelerometer magnitude statistics over the current window.
  private var sampleCount = 0
  private var magnitudeSum = 0.0
  private var magnitudeSquareSum = 0.0
  private var windowStartMs = 0L

  // Step counter state: the sensor reports steps since boot.
  private var stepsAtWindowStart: Float? = null
  private var latestSteps: Float? = null

  fun start() {
    val manager = sensorManager ?: return
    if (running) {
      return
    }
    running = true
    windowStartMs = System.currentTimeMillis()
    accelerometer?.let {
      manager.registerListener(this, it, SAMPLING_PERIOD_US)
    }
    stepCounter?.let {
      manager.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL)
    }
  }

  fun stop() {
    if (!running) {
      return
    }
    running = false
    sensorManager?.unregisterListener(this)
    lastActivity = null
    stepsAtWindowStart = null
    latestSteps = null
  }

  override fun onSensorChanged(event: SensorEvent) {
    if (!running) {
      return
    }
    when (event.sensor.type) {
      Sensor.TYPE_ACCELEROMETER -> {
        val x = event.values[0]
        val y = event.values[1]
        val z = event.values[2]
        val magnitude = sqrt((x * x + y * y + z * z).toDouble())
        sampleCount += 1
        magnitudeSum += magnitude
        magnitudeSquareSum += magnitude * magnitude
        val now = System.currentTimeMillis()
        if (now - windowStartMs >= WINDOW_MS) {
          evaluate(now)
        }
      }
      Sensor.TYPE_STEP_COUNTER -> {
        if (stepsAtWindowStart == null) {
          stepsAtWindowStart = event.values[0]
        }
        latestSteps = event.values[0]
      }
    }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

  private fun evaluate(nowMs: Long) {
    val windowSeconds = (nowMs - windowStartMs) / 1000.0
    val variance =
      if (sampleCount > 0) {
        val mean = magnitudeSum / sampleCount
        (magnitudeSquareSum / sampleCount - mean * mean).coerceAtLeast(0.0)
      } else {
        0.0
      }

    val stepsThisWindow =
      if (stepsAtWindowStart != null && latestSteps != null) {
        (latestSteps!! - stepsAtWindowStart!!).toInt()
      } else {
        null
      }
    val cadence =
      if (stepsThisWindow != null && windowSeconds > 0) {
        stepsThisWindow / windowSeconds
      } else {
        null
      }

    val (activity, confidence) =
      when {
        cadence != null && cadence >= RUNNING_CADENCE -> "running" to 2
        cadence != null && cadence >= WALKING_CADENCE -> "walking" to 2
        cadence != null && variance < STILL_VARIANCE -> "still" to 2
        cadence != null -> "walking" to 1
        variance < STILL_VARIANCE -> "still" to 1
        variance > RUNNING_VARIANCE -> "running" to 1
        else -> "walking" to 1
      }

    if (activity != lastActivity) {
      lastActivity = activity
      onChange(activity, confidence, nowMs)
    }

    // Reset the window.
    sampleCount = 0
    magnitudeSum = 0.0
    magnitudeSquareSum = 0.0
    windowStartMs = nowMs
    stepsAtWindowStart = latestSteps ?: stepsAtWindowStart
  }

  companion object {
    private const val WINDOW_MS = 3_000L
    private const val SAMPLING_PERIOD_US = 200_000

    /** Below this accelerometer variance (m/s^2)^2 the device is at rest. */
    private const val STILL_VARIANCE = 0.12

    /** Above this variance with no step data, motion reads as a run. */
    private const val RUNNING_VARIANCE = 6.0

    /** Steps per second separating a walk from a run. */
    private const val RUNNING_CADENCE = 2.2

    /** Steps per second above which the device is at least walking. */
    private const val WALKING_CADENCE = 0.4
  }
}
