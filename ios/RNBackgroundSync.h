#import <Foundation/Foundation.h>

/**
 * Native background sync engine (queue + uploader + schedule).
 *
 * Owns no React Native references: the tracking module calls
 * -recordFix: from didUpdateLocations, and the sync TurboModule is
 * only the JS-facing control plane. That split is what lets uploads
 * continue after iOS relaunches the app into the background with no
 * JS runtime: the manager reads its persisted config and works from
 * the native fix pipeline alone.
 *
 * Store: an append-only JSONL file, one fix JSON object per line,
 * oldest first — the same store shape as the Android SyncQueue, and
 * chosen for the same reason: no new linker dependency (no sqlite3
 * in the podspec), and the queue operations are append, read oldest
 * N, delete oldest N, count, clear. All state lives behind one
 * serial dispatch queue.
 *
 * Semantics mirror the JS OfflineFixQueue: a batch leaves the queue
 * only after the server accepts it (HTTP 2xx); any other outcome
 * keeps the batch queued and schedules a retry with exponential
 * backoff (base doubled per consecutive failure, capped at the max,
 * deterministic — no jitter, so the curve is testable).
 */
@interface RNBackgroundSync : NSObject

+ (instancetype)sharedManager;

/** Fired after each successful upload batch (best-effort: nil when JS is down). */
@property (nonatomic, copy, nullable) void (^onUpload)(NSDictionary *event);
/** Fired when an upload attempt fails (best-effort: nil when JS is down). */
@property (nonatomic, copy, nullable) void (^onError)(NSDictionary *event);

/** True once configureSync has persisted a config. */
- (BOOL)isConfigured;

/**
 * Configure (or reconfigure) sync. The dictionary uses the spec's
 * NativeSyncConfig keys: url, method, headers (array of
 * @{@"name", @"value"}), batchSize, maxQueueSize, deviceId,
 * bodyTemplate, retryBaseDelayMs, retryMaxDelayMs. Persists to
 * NSUserDefaults and attempts an immediate flush of any backlog.
 */
- (void)configureWithDictionary:(NSDictionary *)config;

/**
 * Record one fix, as produced by the tracking module's
 * dictionaryFromLocation. No-op unless configured. When the queue
 * reaches batchSize, a flush attempt starts.
 */
- (void)recordFix:(NSDictionary *)fix;

/** Flush until the queue is empty or an upload fails. */
- (void)flushWithCompletion:(nullable void (^)(NSInteger uploadedCount,
                                              NSInteger remainingCount))completion;

/** Flush when configured and the queue is non-empty; otherwise nothing. */
- (void)flushIfConfigured;

/** Queue depth, last upload, last error — the getSyncState payload. */
- (NSDictionary *)syncState;

/** Drop every queued fix. Explicit only. */
- (void)clearQueue;

@end
