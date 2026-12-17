import NativeBackgroundGeolocationSync, {
  type NativeSyncConfig,
  type SyncErrorEvent,
  type SyncFlushResult,
  type SyncHeader,
  type SyncState,
  type SyncUploadEvent,
} from './NativeReactNativeBackgroundGeolocationSync';

export type {
  NativeSyncConfig,
  SyncErrorEvent,
  SyncFlushResult,
  SyncHeader,
  SyncState,
  SyncUploadEvent,
};

/**
 * Background sync: optional native HTTP upload of fixes, at
 * `@nobody-os/react-native-background-geolocation/sync`.
 *
 * The problem it solves: when the JS runtime is terminated, fixes
 * cannot reach a server — `OfflineFixQueue` (the JS queue in the
 * default import) needs the app to wire storage and call `flush()`
 * while JS is alive. This module moves the queue and the uploader
 * into the native engine, so fixes recorded while JS is down upload
 * on the next network availability without opening the app (where
 * the OS allows it; see the README's "Background sync" section for
 * the honest per-OS limits).
 *
 * It is fully inert unless you call `configureSync()`: no queue
 * writes, no network, no timers, no events. Apps that never import
 * this subpath pay nothing — the default import's bundle and API are
 * unchanged, and the native sync code does nothing until configured.
 *
 * The native queue mirrors `OfflineFixQueue`'s semantics: oldest
 * first, a batch leaves the queue only after the server accepts it
 * (HTTP 2xx), a failure keeps everything unsent, and the only other
 * removal path is the max-size trim (oldest first) or an explicit
 * `clearSyncQueue()`.
 */

export type SyncConfig = {
  /** Absolute http(s) URL receiving the batches. Required. */
  url: string;
  /** 'POST' (default) or 'PUT'. */
  method?: 'POST' | 'PUT';
  /**
   * Extra headers, e.g. `{ Authorization: 'Bearer …' }`. Sent with
   * every upload, alongside `Content-Type: application/json`.
   */
  headers?: Record<string, string>;
  /** Fixes per upload batch. Default 50. */
  batchSize?: number;
  /** Oldest fixes are trimmed beyond this many queued. Default 10,000. */
  maxQueueSize?: number;
  /**
   * Included in the payload when set. The default body template
   * carries it as `"deviceId"`.
   */
  deviceId?: string;
  /**
   * JSON body template with two tokens: `{fixes}` is replaced by the
   * JSON array of fixes, `{deviceId}` by the JSON-encoded device id
   * (or `null` when unset). Default:
   * `'{"fixes":{fixes},"deviceId":{deviceId}}'`.
   * Each fix is `{latitude, longitude, accuracy, altitude, speed,
   * heading, timestamp, isMock}` with `timestamp` in epoch
   * milliseconds — the same shape as `LocationFix`.
   */
  bodyTemplate?: string;
  /** First retry delay in milliseconds. Default 5,000. */
  retryBaseDelayMs?: number;
  /** Retry delay cap in milliseconds. Default 300,000. */
  retryMaxDelayMs?: number;
};

export const DEFAULT_SYNC_BODY_TEMPLATE =
  '{"fixes":{fixes},"deviceId":{deviceId}}';

const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_MAX_QUEUE_SIZE = 10_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 5_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 300_000;

function isRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Resolve a user config to the fully-specified native config,
 * validating as we go. Throws TypeError on anything the native side
 * could not honor, so a bad config fails here, in JS, instead of
 * silently never uploading.
 */
export function resolveSyncConfig(config: SyncConfig): NativeSyncConfig {
  if (!isRecord(config)) {
    throw new TypeError('configureSync requires a config object');
  }
  if (typeof config.url !== 'string' || config.url.length === 0) {
    throw new TypeError('configureSync requires a non-empty url');
  }
  if (!/^https?:\/\//.test(config.url)) {
    throw new TypeError(
      'configureSync url must start with http:// or https://'
    );
  }
  const method = config.method ?? 'POST';
  if (method !== 'POST' && method !== 'PUT') {
    throw new TypeError("configureSync method must be 'POST' or 'PUT'");
  }
  const headers: Array<SyncHeader> = [];
  if (config.headers !== undefined) {
    if (!isRecord(config.headers)) {
      throw new TypeError('configureSync headers must be an object of strings');
    }
    for (const [name, value] of Object.entries(config.headers)) {
      if (typeof value !== 'string') {
        throw new TypeError(`configureSync header '${name}' must be a string`);
      }
      headers.push({ name, value });
    }
  }
  const batchSize = config.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new TypeError('configureSync batchSize must be an integer >= 1');
  }
  const maxQueueSize = config.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
  if (!Number.isInteger(maxQueueSize) || maxQueueSize < 1) {
    throw new TypeError('configureSync maxQueueSize must be an integer >= 1');
  }
  const bodyTemplate = config.bodyTemplate ?? DEFAULT_SYNC_BODY_TEMPLATE;
  if (!bodyTemplate.includes('{fixes}')) {
    throw new TypeError(
      "configureSync bodyTemplate must contain a '{fixes}' token"
    );
  }
  const retryBaseDelayMs =
    config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  if (!Number.isInteger(retryBaseDelayMs) || retryBaseDelayMs < 0) {
    throw new TypeError(
      'configureSync retryBaseDelayMs must be an integer >= 0'
    );
  }
  const retryMaxDelayMs = config.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
  if (
    !Number.isInteger(retryMaxDelayMs) ||
    retryMaxDelayMs < retryBaseDelayMs
  ) {
    throw new TypeError(
      'configureSync retryMaxDelayMs must be an integer >= retryBaseDelayMs'
    );
  }
  if (config.deviceId !== undefined && typeof config.deviceId !== 'string') {
    throw new TypeError('configureSync deviceId must be a string');
  }
  return {
    url: config.url,
    method,
    headers,
    batchSize,
    maxQueueSize,
    deviceId: config.deviceId,
    bodyTemplate,
    retryBaseDelayMs,
    retryMaxDelayMs,
  };
}

type ListenerSubscription = ReturnType<
  typeof NativeBackgroundGeolocationSync.onSyncUpload
>;

/**
 * Configure (or reconfigure) native background sync. Persists
 * natively, so a restarted service or a relaunched app resumes
 * uploading without JS ever calling this again. Also attempts an
 * immediate flush of any backlog.
 *
 * Until you call this, the sync module is inert: nothing is queued,
 * nothing is uploaded, no timers run.
 */
export function configureSync(config: SyncConfig): Promise<void> {
  try {
    return NativeBackgroundGeolocationSync.configureSync(
      resolveSyncConfig(config)
    );
  } catch (error) {
    // Validation throws synchronously; the declared return is a
    // promise, so hand the caller a rejection instead.
    return Promise.reject(error);
  }
}

/**
 * Flush the queue now: upload batches until the queue is empty or an
 * upload fails. The first failure stops the flush; everything
 * unsent stays queued for the next attempt.
 */
export function syncNow(): Promise<SyncFlushResult> {
  return NativeBackgroundGeolocationSync.syncNow();
}

/**
 * Queue depth, last upload, last error — readable when JS is back,
 * including after a relaunch. This is how you learn what happened
 * while JS was down: the events below are best-effort and are not
 * delivered to a runtime that was not running.
 */
export function getSyncState(): Promise<SyncState> {
  return NativeBackgroundGeolocationSync.getSyncState();
}

/**
 * Drop every queued fix. Explicit only: the queue never drops a fix
 * silently, and this is the one deliberate exception.
 */
export function clearSyncQueue(): Promise<void> {
  return NativeBackgroundGeolocationSync.clearSyncQueue();
}

/**
 * Subscribe to successful upload batches. Returns a subscription to
 * remove. Best-effort: when JS is down, uploads still happen and no
 * event is delivered — use getSyncState() to catch up.
 */
export function addSyncUploadListener(
  listener: (event: SyncUploadEvent) => void
): ListenerSubscription {
  return NativeBackgroundGeolocationSync.onSyncUpload(listener);
}

/**
 * Subscribe to upload failures (network error or non-2xx HTTP).
 * Returns a subscription to remove.
 */
export function addSyncErrorListener(
  listener: (event: SyncErrorEvent) => void
): ListenerSubscription {
  return NativeBackgroundGeolocationSync.onSyncError(listener);
}

export default {
  configureSync,
  syncNow,
  getSyncState,
  clearSyncQueue,
  addSyncUploadListener,
  addSyncErrorListener,
};
