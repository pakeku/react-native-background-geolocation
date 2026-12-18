package com.pakeku.reactnativebackgroundgeolocation

import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Payload shaping, the retry curve, and the uploader against a real
 * local HTTP endpoint (a throwaway loopback server — no public
 * service, no network beyond loopback).
 *
 * The stub is a plain ServerSocket, not the JDK's
 * com.sun.net.httpserver.HttpServer: that class lives in the
 * jdk.httpserver module, which is not on the compile classpath of
 * an Android unit test, so the test never compiled in CI.
 */
class SyncUploaderTest {

  private lateinit var serverSocket: ServerSocket
  private lateinit var serverThread: Thread
  private var port: Int = 0
  private val receivedBodies = CopyOnWriteArrayList<String>()
  private val receivedMethods = CopyOnWriteArrayList<String>()
  private val receivedAuth = CopyOnWriteArrayList<String?>()
  private var nextStatus: Int = 200

  @Before
  fun setUp() {
    serverSocket = ServerSocket(0, 0, InetAddress.getByName("127.0.0.1"))
    port = serverSocket.localPort
    serverThread = Thread {
      while (!serverSocket.isClosed) {
        try {
          handle(serverSocket.accept())
        } catch (_: IOException) {
          break
        }
      }
    }.apply {
      isDaemon = true
      start()
    }
  }

  @After
  fun tearDown() {
    serverSocket.close()
    serverThread.join(1_000)
  }

  /**
   * One minimal HTTP/1.1 exchange: request line, headers, a body
   * of exactly Content-Length bytes (test bodies are ASCII, so
   * byte and char counts agree), then a fixed "{}" response with
   * the configured status and Connection: close.
   */
  private fun handle(socket: Socket) {
    socket.use { s ->
      val reader = BufferedReader(
        InputStreamReader(BufferedInputStream(s.getInputStream()), StandardCharsets.UTF_8),
      )
      val requestLine = reader.readLine() ?: return
      val method = requestLine.substringBefore(' ')
      var contentLength = 0
      var auth: String? = null
      while (true) {
        val line = reader.readLine() ?: break
        if (line.isEmpty()) break
        val parts = line.split(":", limit = 2)
        if (parts.size < 2) continue
        val name = parts[0].trim()
        val value = parts[1].trim()
        if (name.equals("Content-Length", ignoreCase = true)) {
          contentLength = value.toIntOrNull() ?: 0
        }
        if (name.equals("Authorization", ignoreCase = true)) {
          auth = value
        }
      }
      receivedMethods.add(method)
      receivedAuth.add(auth)
      val bodyChars = CharArray(contentLength)
      var read = 0
      while (read < contentLength) {
        val n = reader.read(bodyChars, read, contentLength - read)
        if (n == -1) break
        read += n
      }
      receivedBodies.add(String(bodyChars, 0, read))
      val payload = "{}".toByteArray(StandardCharsets.UTF_8)
      val reason = when (nextStatus) {
        200 -> "OK"
        500 -> "Internal Server Error"
        else -> "Status"
      }
      val head = "HTTP/1.1 $nextStatus $reason\r\n" +
        "Content-Type: application/json\r\n" +
        "Content-Length: ${payload.size}\r\n" +
        "Connection: close\r\n\r\n"
      val out = s.getOutputStream()
      out.write(head.toByteArray(StandardCharsets.US_ASCII))
      out.write(payload)
      out.flush()
    }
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
