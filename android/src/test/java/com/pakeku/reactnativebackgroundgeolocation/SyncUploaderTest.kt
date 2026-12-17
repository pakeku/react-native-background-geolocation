package com.pakeku.reactnativebackgroundgeolocation

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Payload shaping, the retry curve, and the uploader against a real
 * local HTTP endpoint (a throwaway JDK HttpServer on localhost — no
 * public service, no network beyond loopback).
 */
class SyncUploaderTest {

  private lateinit var server: HttpServer
  private var port: Int = 0
  private val receivedBodies = CopyOnWriteArrayList<String>()
  private val receivedMethods = CopyOnWriteArrayList<String>()
  private val receivedAuth = CopyOnWriteArrayList<String?>()
  private var nextStatus: Int = 200

  @Before
  fun setUp() {
    server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    port = server.address.port
    server.createContext("/fixes") { exchange ->
      receivedMethods.add(exchange.requestMethod)
      receivedAuth.add(exchange.requestHeaders.getFirst("Authorization"))
      val body = exchange.requestBody.readAllBytes().toString(StandardCharsets.UTF_8)
      receivedBodies.add(body)
      val bytes = "{}".toByteArray(StandardCharsets.UTF_8)
      exchange.sendResponseHeaders(nextStatus, bytes.size.toLong())
      exchange.responseBody.use { it.write(bytes) }
    }
    server.executor = null
    server.start()
  }

  @After
  fun tearDown() {
    server.stop(0)
  }

  private fun config(status: Int = 200): SyncUploader.UploadConfig {
    nextStatus = status
    return SyncUploader.UploadConfig(
      url = "http://127.0.0.1:$port/fixes",
      method = "POST",
      headers = mapOf("Authorization" to "Bearer test-token"),
      bodyTemplate = "{\"fixes\":{fixes},\"deviceId\":{deviceId}}",
      deviceId = "van-7",
    )
  }

  @Test
  fun `renderBody substitutes fixes and a quoted deviceId`() {
    val body = SyncUploader.renderBody(
      "{\"fixes\":{fixes},\"deviceId\":{deviceId}}",
      "[{\"latitude\":42.36}]",
      "van-7",
    )
    assertEquals("{\"fixes\":[{\"latitude\":42.36}],\"deviceId\":\"van-7\"}", body)
  }

  @Test
  fun `renderBody writes null when no deviceId is set`() {
    val body = SyncUploader.renderBody(
      "{\"fixes\":{fixes},\"deviceId\":{deviceId}}",
      "[]",
      null,
    )
    assertEquals("{\"fixes\":[],\"deviceId\":null}", body)
  }

  @Test
  fun `renderBody escapes quotes in the deviceId`() {
    val body = SyncUploader.renderBody("{fixes} {deviceId}", "[]", "van \"7\"")
    assertEquals("[] \"van \\\"7\\\"\"", body)
  }

  @Test
  fun `fixJson uses LocationFix field names`() {
    val json = SyncUploader.fixJson(
      latitude = 42.3601,
      longitude = -71.0589,
      accuracy = 5f,
      altitude = 10.0,
      speed = 2.5f,
      heading = 90f,
      timestampMs = 1_700_000_000_000L,
      isMock = false,
    )
    assertEquals(
      "{\"latitude\":42.3601,\"longitude\":-71.0589,\"accuracy\":5,\"altitude\":10,\"speed\":2.5,\"heading\":90,\"timestamp\":1700000000000,\"isMock\":false}",
      json,
    )
  }

  @Test
  fun `nextDelayMs doubles each failure and caps at the max`() {
    assertEquals(0L, SyncUploader.nextDelayMs(5_000, 300_000, 0))
    assertEquals(5_000L, SyncUploader.nextDelayMs(5_000, 300_000, 1))
    assertEquals(10_000L, SyncUploader.nextDelayMs(5_000, 300_000, 2))
    assertEquals(40_000L, SyncUploader.nextDelayMs(5_000, 300_000, 4))
    assertEquals(300_000L, SyncUploader.nextDelayMs(5_000, 300_000, 10))
    assertEquals(300_000L, SyncUploader.nextDelayMs(5_000, 300_000, 100))
  }

  @Test
  fun `upload posts the rendered body with headers and succeeds on 2xx`() {
    val outcome = SyncUploader.upload(config(200), "[{\"latitude\":42.36}]")
    assertEquals(SyncUploader.UploadOutcome.Success, outcome)
    assertEquals(listOf("POST"), receivedMethods)
    assertEquals(listOf("Bearer test-token"), receivedAuth)
    assertEquals(
      listOf("{\"fixes\":[{\"latitude\":42.36}],\"deviceId\":\"van-7\"}"),
      receivedBodies,
    )
  }

  @Test
  fun `upload reports the HTTP status on non-2xx`() {
    val outcome = SyncUploader.upload(config(500), "[{\"latitude\":42.36}]")
    assertTrue(outcome is SyncUploader.UploadOutcome.Failure)
    val failure = outcome as SyncUploader.UploadOutcome.Failure
    assertEquals(500, failure.httpStatus)
    assertTrue(failure.message.contains("500"))
  }

  @Test
  fun `upload reports a failure with no status when the server is unreachable`() {
    val unreachable = config().copy(url = "http://127.0.0.1:1/fixes")
    val outcome = SyncUploader.upload(unreachable, "[]")
    assertTrue(outcome is SyncUploader.UploadOutcome.Failure)
    val failure = outcome as SyncUploader.UploadOutcome.Failure
    assertEquals(null, failure.httpStatus)
  }

  @Test
  fun `a PUT method is honored`() {
    val put = config().copy(method = "PUT")
    val outcome = SyncUploader.upload(put, "[]")
    assertEquals(SyncUploader.UploadOutcome.Success, outcome)
    assertEquals(listOf("PUT"), receivedMethods)
  }
}
