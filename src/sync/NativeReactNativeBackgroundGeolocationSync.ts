import { TurboModuleRegistry, type TurboModule } from 'react-native';
import type { EventEmitter } from 'react-native/Libraries/Types/CodegenTypes';

/**
 * Codegen spec for the ReactNativeBackgroundGeolocationSync TurboModule.
 *
 * This is the second TurboModule in the package, and deliberately a
 * separate spec from the core engine (see src/sync/index.tsx): the
 * sync module is an optional subpath import, so its native surface
 * must not grow the core spec or the default import. The core engine
 * never calls this module; it writes fixes to the native sync queue
 * directly, and this module is only the JS-facing control plane
 * (configure, flush now, diagnostics, events).
 *
 * Every public type must stay codegen-compatible (plain object type
 * aliases, no interfaces for data). In particular headers cross the
 * bridge as an array of {name, value} pairs — codegen has no map
 * type — and the JS wrapper converts the friendlier Record for you.
 */

export type SyncHeader = {
  name: string;
  value: string;
};

/**
 * The config as it crosses the bridge: fully resolved, no defaults
 * left to fill in. The JS wrapper resolves defaults from SyncConfig
 * (see src/sync/index.tsx) before calling configureSync.
 */
export type NativeSyncConfig = {
  /** Absolute http(s) URL receiving the batches. */
  url: string;
  /** 'POST' or 'PUT'. */
  method: string;
  /** Auth and custom headers, as name/value pairs. */
  headers: Array<SyncHeader>;
  /** Fixes per upload batch. */
  batchSize: number;
  /** Oldest fixes are trimmed beyond this many queued. */
  maxQueueSize: number;
  /** Included in the payload when set; null in the template otherwise. */
  deviceId?: string;
  /**
   * JSON body template with two tokens: {fixes} is replaced by the
   * JSON array of fixes, {deviceId} by the JSON-encoded device id
   * (or null). Default: '{"fixes":{fixes},"deviceId":{deviceId}}'.
   */
  bodyTemplate: string;
  /** First retry delay in milliseconds. */
  retryBaseDelayMs: number;
  /** Retry delay cap in milliseconds. */
  retryMaxDelayMs: number;
};

export type SyncState = {
  /** True once configureSync has been called (and persisted). */
  configured: boolean;
  /** Fixes waiting in the native queue right now. */
  queueDepth: number;
  /** Epoch milliseconds of the last successful upload, if any. */
  lastUploadAt?: number;
  /** Fixes the last successful upload delivered, if any. */
  lastUploadedCount?: number;
  /** Last upload failure message, if any. */
  lastError?: string;
  /** The configured endpoint, if any. */
  url?: string;
};

export type SyncFlushResult = {
  /** Fixes delivered by this flush attempt. */
  uploadedCount: number;
  /** Fixes still queued after it. */
  remainingCount: number;
};

export type SyncUploadEvent = {
  /** Fixes the upload just delivered. */
  uploadedCount: number;
  /** Fixes still queued after it. */
  remainingCount: number;
  /** Epoch milliseconds of the upload. */
  timestamp: number;
};

export type SyncErrorEvent = {
  /** Human-readable failure (network error, HTTP status text). */
  message: string;
  /** HTTP status when the server answered with one. */
  httpStatus?: number;
  /** Fixes still queued after the failure. */
  remainingCount: number;
};

export interface Spec extends TurboModule {
  /**
   * Configure (or reconfigure) native background sync. Persists
   * natively, so a restarted service or a relaunched app resumes
   * uploading without JS ever calling this again. Also attempts an
   * immediate flush of any backlog.
   */
  configureSync(config: NativeSyncConfig): Promise<void>;
  /**
   * Flush the queue now: upload batches until the queue is empty or
   * an upload fails. The first failure stops the flush; everything
   * unsent stays queued for the next attempt.
   */
  syncNow(): Promise<SyncFlushResult>;
  /** Queue depth, last upload, last error — readable when JS is back. */
  getSyncState(): Promise<SyncState>;
  /**
   * Drop every queued fix. Explicit only: the queue never drops a
   * fix silently, and this is the one deliberate exception.
   */
  clearSyncQueue(): Promise<void>;

  /** Fires after each successful upload batch. Best-effort: when JS is down, uploads still happen and no event is delivered. */
  readonly onSyncUpload: EventEmitter<SyncUploadEvent>;
  /** Fires when an upload attempt fails (network or HTTP). */
  readonly onSyncError: EventEmitter<SyncErrorEvent>;
}

export default TurboModuleRegistry.getEnforcing<Spec>(
  'ReactNativeBackgroundGeolocationSync'
);
