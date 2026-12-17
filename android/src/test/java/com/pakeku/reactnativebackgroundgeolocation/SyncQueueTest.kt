package com.pakeku.reactnativebackgroundgeolocation

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Queue persistence semantics: append, oldest-first batches, removal
 * only after acceptance (here: after an explicit removeFirst, the way
 * the uploader calls it on HTTP 2xx), oldest-first trim, and survival
 * across instances — the queue is a file, so a new SyncQueue on the
 * same path must see yesterday's backlog.
 */
class SyncQueueTest {

  private lateinit var dir: File
  private lateinit var queue: SyncQueue

  @Before
  fun setUp() {
    dir = Files.createTempDirectory("rnbg-sync-queue-test").toFile()
    queue = SyncQueue(File(dir, "queue.jsonl"))
  }

  @After
  fun tearDown() {
    dir.deleteRecursively()
  }

  @Test
  fun `empty queue counts zero and reads nothing`() {
    assertEquals(0, queue.count())
    assertEquals(emptyList<String>(), queue.readBatch(10))
  }

  @Test
  fun `append then read returns oldest first`() {
    queue.append("""{"n":1}""")
    queue.append("""{"n":2}""")
    queue.append("""{"n":3}""")
    assertEquals(3, queue.count())
    assertEquals(listOf("""{"n":1}""", """{"n":2}"""), queue.readBatch(2))
  }

  @Test
  fun `removeFirst drops only the oldest lines`() {
    queue.append("""{"n":1}""")
    queue.append("""{"n":2}""")
    queue.append("""{"n":3}""")
    queue.removeFirst(2)
    assertEquals(1, queue.count())
    assertEquals(listOf("""{"n":3}"""), queue.readBatch(10))
  }

  @Test
  fun `a failed batch stays queued (removeFirst is the only removal)`() {
    queue.append("""{"n":1}""")
    queue.append("""{"n":2}""")
    val batch = queue.readBatch(2)
    assertEquals(2, batch.size)
    // No removal call: reading must not consume.
    assertEquals(2, queue.count())
  }

  @Test
  fun `trimTo drops oldest beyond maxSize`() {
    for (i in 1..5) {
      queue.append("""{"n":$i}""")
    }
    queue.trimTo(3)
    assertEquals(listOf("""{"n":3}""", """{"n":4}""", """{"n":5}"""), queue.readBatch(10))
  }

  @Test
  fun `backlog survives a new instance on the same file`() {
    queue.append("""{"n":1}""")
    queue.append("""{"n":2}""")
    val reopened = SyncQueue(File(dir, "queue.jsonl"))
    assertEquals(2, reopened.count())
    assertEquals(listOf("""{"n":1}""", """{"n":2}"""), reopened.readBatch(10))
    reopened.removeFirst(1)
    assertEquals(1, SyncQueue(File(dir, "queue.jsonl")).count())
  }

  @Test
  fun `clear drops everything`() {
    queue.append("""{"n":1}""")
    queue.clear()
    assertEquals(0, queue.count())
    assertTrue(queue.readBatch(10).isEmpty())
  }

  @Test
  fun `removeFirst beyond the queue empties it`() {
    queue.append("""{"n":1}""")
    queue.removeFirst(99)
    assertEquals(0, queue.count())
  }
}
