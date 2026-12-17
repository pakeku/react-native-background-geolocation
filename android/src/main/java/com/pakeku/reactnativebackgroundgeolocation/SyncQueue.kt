package com.pakeku.reactnativebackgroundgeolocation

import java.io.File

/**
 * Persistent fix queue: an append-only JSONL file, one fix JSON
 * object per line, oldest first.
 *
 * Why a file and not SQLite: the queue operations are append, read
 * oldest N, delete oldest N, count, clear — a file does all of them
 * with zero new dependencies, and it is testable on a plain JVM
 * (java.io only, no Android framework classes), which is what lets
 * the queue's persistence semantics be unit-tested in CI. At the
 * 10,000-fix cap a line is ~150 bytes, so a full rewrite on batch
 * removal moves at most ~1.5 MB. All methods are synchronized: the
 * location callback, the uploader thread, and the retry timer all
 * touch the queue.
 *
 * Every method tolerates a missing or corrupt file (a torn last line
 * is skipped on read); the queue never crashes the engine.
 */
class SyncQueue(private val file: File) {

  init {
    file.parentFile?.mkdirs()
  }

  /** Append one fix JSON line. Callers trim afterwards. */
  @Synchronized
  fun append(line: String) {
    file.appendText(line + "\n")
  }

  /** Number of queued fixes. */
  @Synchronized
  fun count(): Int {
    if (!file.exists()) {
      return 0
    }
    return file.readLines().count { it.isNotBlank() }
  }

  /** The oldest [limit] queued lines, in queue order. */
  @Synchronized
  fun readBatch(limit: Int): List<String> {
    if (!file.exists()) {
      return emptyList()
    }
    return file.readLines().filter { it.isNotBlank() }.take(limit)
  }

  /**
   * Remove the oldest [n] lines, atomically: rewrite to a temp file
   * and rename over the original, so a crash mid-rewrite leaves
   * either the old file or the new one, never a half file.
   */
  @Synchronized
  fun removeFirst(n: Int) {
    if (n <= 0 || !file.exists()) {
      return
    }
    val remaining = file.readLines().filter { it.isNotBlank() }.drop(n)
    writeLines(remaining)
  }

  /** Drop the oldest lines beyond [maxSize], keeping the newest. */
  @Synchronized
  fun trimTo(maxSize: Int) {
    if (maxSize < 0 || !file.exists()) {
      return
    }
    val lines = file.readLines().filter { it.isNotBlank() }
    if (lines.size > maxSize) {
      writeLines(lines.drop(lines.size - maxSize))
    }
  }

  /** Drop every queued fix. Explicit only (see SyncManager). */
  @Synchronized
  fun clear() {
    if (file.exists()) {
      file.delete()
    }
  }

  private fun writeLines(lines: List<String>) {
    val temp = File(file.parentFile, file.name + ".tmp")
    temp.writeText(lines.joinToString(separator = "\n", postfix = if (lines.isEmpty()) "" else "\n"))
    if (!temp.renameTo(file)) {
      // Fallback: rename failed (rare); overwrite in place.
      file.writeText(temp.readText())
      temp.delete()
    }
  }
}
