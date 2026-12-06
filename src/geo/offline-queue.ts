import type { GeoFix } from '../location';

/**
 * Offline fix queue.
 *
 * Tracking does not stop where coverage does. Fixes recorded offline
 * are held in this queue, persisted through a storage adapter the app
 * supplies (AsyncStorage, MMKV, a file, anything that can hold an
 * array), and flushed oldest-first in batches when a sender succeeds:
 *
 *   const queue = new OfflineFixQueue({ storage });
 *   await queue.init();               // restores yesterday's backlog
 *   await queue.enqueue(fix);         // per accepted fix, online or not
 *   const { sentCount } = await queue.flush((batch) => api.post(batch));
 *
 * The queue never drops a fix silently: the only removal paths are a
 * successful flush and the explicit max-size trim, which removes the
 * oldest fixes first and persists the result like everything else.
 */

export interface QueueStorage {
  read(): Promise<GeoFix[]>;
  write(fixes: GeoFix[]): Promise<void>;
}

export interface OfflineQueueOptions {
  storage: QueueStorage;
  /** Oldest fixes are trimmed beyond this many queued. Default 10,000. */
  maxSize?: number;
  /** Fixes per flush batch. Default 50. */
  batchSize?: number;
}

export interface FlushResult {
  sentCount: number;
  remainingCount: number;
  /** Set when the sender failed; the unsent fixes are still queued. */
  error?: Error;
}

export type BatchSender = (batch: GeoFix[]) => Promise<void>;

const DEFAULT_MAX_SIZE = 10_000;
const DEFAULT_BATCH_SIZE = 50;

export class OfflineFixQueue {
  private readonly storage: QueueStorage;
  private readonly maxSize: number;
  private readonly batchSize: number;
  private fixes: GeoFix[] = [];
  private flushing = false;

  constructor(options: OfflineQueueOptions) {
    this.storage = options.storage;
    this.maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  }

  /** Load any persisted backlog. Call once, before enqueueing. */
  async init(): Promise<void> {
    this.fixes = await this.storage.read();
  }

  get size(): number {
    return this.fixes.length;
  }

  /** A snapshot of the queued fixes, oldest first. */
  peek(): GeoFix[] {
    return [...this.fixes];
  }

  /** Append a fix and persist. Trims oldest fixes beyond maxSize. */
  async enqueue(fix: GeoFix): Promise<void> {
    this.fixes.push(fix);
    if (this.fixes.length > this.maxSize) {
      this.fixes.splice(0, this.fixes.length - this.maxSize);
    }
    await this.storage.write([...this.fixes]);
  }

  /**
   * Send queued fixes oldest-first, in batches. A batch is removed
   * (and the removal persisted) only after the sender accepts it. On
   * the first failure the flush stops: everything unsent stays queued
   * and the error is reported in the result instead of thrown, so a
   * fire-and-forget caller can simply retry on the next fix.
   *
   * A flush while another flush is running is a no-op that reports
   * zero sent; nothing is ever sent twice.
   */
  async flush(send: BatchSender): Promise<FlushResult> {
    if (this.flushing) {
      return { sentCount: 0, remainingCount: this.fixes.length };
    }
    this.flushing = true;
    let sentCount = 0;
    try {
      while (this.fixes.length > 0) {
        const batch = this.fixes.slice(0, this.batchSize);
        try {
          await send(batch);
        } catch (error) {
          return {
            sentCount,
            remainingCount: this.fixes.length,
            error: error instanceof Error ? error : new Error(String(error)),
          };
        }
        this.fixes.splice(0, batch.length);
        sentCount += batch.length;
        await this.storage.write([...this.fixes]);
      }
      return { sentCount, remainingCount: 0 };
    } finally {
      this.flushing = false;
    }
  }
}
