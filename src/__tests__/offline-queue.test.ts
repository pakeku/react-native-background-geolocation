/**
 * Offline queue: fixes recorded with no connectivity are persisted
 * through a caller-supplied storage adapter and flushed in batches,
 * oldest first, when a sender succeeds. Nothing is ever dropped
 * silently except by the explicit max-size trim, oldest first.
 */
import { OfflineFixQueue, type QueueStorage } from '../geo/offline-queue';
import type { GeoFix } from '../location';

function fix(timestamp: number): GeoFix {
  return {
    latitude: 42.3601,
    longitude: -71.0589,
    accuracy: 5,
    altitude: 10,
    speed: 2,
    timestampMs: timestamp,
  };
}

class MemoryStorage implements QueueStorage {
  data: GeoFix[] = [];
  writes = 0;
  async read(): Promise<GeoFix[]> {
    return [...this.data];
  }
  async write(fixes: GeoFix[]): Promise<void> {
    this.writes += 1;
    this.data = [...fixes];
  }
}

async function makeQueue(
  storage: MemoryStorage,
  options?: { maxSize?: number; batchSize?: number }
): Promise<OfflineFixQueue> {
  const queue = new OfflineFixQueue({ storage, ...options });
  await queue.init();
  return queue;
}

describe('enqueue and persistence', () => {
  it('starts empty and reports its size', async () => {
    const queue = await makeQueue(new MemoryStorage());
    expect(queue.size).toBe(0);
    expect(queue.peek()).toEqual([]);
  });

  it('persists every enqueue through the storage adapter', async () => {
    const storage = new MemoryStorage();
    const queue = await makeQueue(storage);
    await queue.enqueue(fix(1000));
    await queue.enqueue(fix(2000));
    expect(queue.size).toBe(2);
    expect(storage.data.map((f) => f.timestampMs)).toEqual([1000, 2000]);
  });

  it('restores persisted fixes on init (an app restart loses nothing)', async () => {
    const storage = new MemoryStorage();
    const first = await makeQueue(storage);
    await first.enqueue(fix(1000));
    await first.enqueue(fix(2000));

    const second = await makeQueue(storage);
    expect(second.size).toBe(2);
    expect(second.peek().map((f) => f.timestampMs)).toEqual([1000, 2000]);
  });

  it('trims the oldest fixes when maxSize is exceeded', async () => {
    const storage = new MemoryStorage();
    const queue = await makeQueue(storage, { maxSize: 3 });
    for (const t of [1000, 2000, 3000, 4000]) {
      await queue.enqueue(fix(t));
    }
    expect(queue.size).toBe(3);
    expect(queue.peek().map((f) => f.timestampMs)).toEqual([2000, 3000, 4000]);
    expect(storage.data.map((f) => f.timestampMs)).toEqual([2000, 3000, 4000]);
  });
});

describe('flush', () => {
  it('sends everything in one batch when it fits, then empties', async () => {
    const storage = new MemoryStorage();
    const queue = await makeQueue(storage);
    await queue.enqueue(fix(1000));
    await queue.enqueue(fix(2000));
    const sent: GeoFix[][] = [];
    const result = await queue.flush(async (batch) => {
      sent.push(batch);
    });
    expect(result).toEqual({ sentCount: 2, remainingCount: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.map((f) => f.timestampMs)).toEqual([1000, 2000]);
    expect(queue.size).toBe(0);
    expect(storage.data).toEqual([]);
  });

  it('sends oldest first in batchSize chunks', async () => {
    const queue = await makeQueue(new MemoryStorage(), { batchSize: 2 });
    for (const t of [1000, 2000, 3000, 4000, 5000]) {
      await queue.enqueue(fix(t));
    }
    const batches: number[][] = [];
    const result = await queue.flush(async (batch) => {
      batches.push(batch.map((f) => f.timestampMs));
    });
    expect(batches).toEqual([[1000, 2000], [3000, 4000], [5000]]);
    expect(result.sentCount).toBe(5);
  });

  it('keeps every fix when the sender fails, and reports the error', async () => {
    const storage = new MemoryStorage();
    const queue = await makeQueue(storage);
    await queue.enqueue(fix(1000));
    const result = await queue.flush(async () => {
      throw new Error('offline');
    });
    expect(result.sentCount).toBe(0);
    expect(result.remainingCount).toBe(1);
    expect(result.error).toBeInstanceOf(Error);
    expect(queue.size).toBe(1);
    expect(storage.data.map((f) => f.timestampMs)).toEqual([1000]);
  });

  it('keeps only the unsent remainder when a later batch fails', async () => {
    const storage = new MemoryStorage();
    const queue = await makeQueue(storage, { batchSize: 2 });
    for (const t of [1000, 2000, 3000, 4000]) {
      await queue.enqueue(fix(t));
    }
    let calls = 0;
    const result = await queue.flush(async () => {
      calls += 1;
      if (calls === 2) {
        throw new Error('connection dropped');
      }
    });
    expect(result.sentCount).toBe(2);
    expect(result.remainingCount).toBe(2);
    expect(queue.peek().map((f) => f.timestampMs)).toEqual([3000, 4000]);
    expect(storage.data.map((f) => f.timestampMs)).toEqual([3000, 4000]);
  });

  it('a flush of an empty queue is a no-op success', async () => {
    const queue = await makeQueue(new MemoryStorage());
    const send = jest.fn(async () => {});
    const result = await queue.flush(send);
    expect(result).toEqual({ sentCount: 0, remainingCount: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('a second flush while one is running sends nothing twice', async () => {
    const queue = await makeQueue(new MemoryStorage());
    await queue.enqueue(fix(1000));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = queue.flush(async () => {
      await gate;
    });
    const second = await queue.flush(async () => {});
    expect(second.sentCount).toBe(0);
    release();
    const firstResult = await first;
    expect(firstResult.sentCount).toBe(1);
    expect(queue.size).toBe(0);
  });
});
