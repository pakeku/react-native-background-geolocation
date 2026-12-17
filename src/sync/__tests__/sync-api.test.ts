/**
 * Contract tests for the /sync JS API: config resolution must fill
 * defaults and reject anything the native side could not honor,
 * every function must delegate to the sync TurboModule exactly as
 * documented, and listeners must hand back the native subscription.
 * The native module is mocked; no device involved.
 */
import NativeBackgroundGeolocationSync from '../NativeReactNativeBackgroundGeolocationSync';
import BackgroundGeolocationSync, {
  addSyncErrorListener,
  addSyncUploadListener,
  clearSyncQueue,
  configureSync,
  DEFAULT_SYNC_BODY_TEMPLATE,
  getSyncState,
  resolveSyncConfig,
  syncNow,
} from '../index';

jest.mock('../NativeReactNativeBackgroundGeolocationSync', () => ({
  __esModule: true,
  default: {
    configureSync: jest.fn(() => Promise.resolve()),
    syncNow: jest.fn(() =>
      Promise.resolve({ uploadedCount: 3, remainingCount: 0 })
    ),
    getSyncState: jest.fn(() =>
      Promise.resolve({ configured: true, queueDepth: 0 })
    ),
    clearSyncQueue: jest.fn(() => Promise.resolve()),
    onSyncUpload: jest.fn(() => ({ remove: jest.fn() })),
    onSyncError: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

const mocked = NativeBackgroundGeolocationSync as unknown as {
  configureSync: jest.Mock;
  syncNow: jest.Mock;
  getSyncState: jest.Mock;
  clearSyncQueue: jest.Mock;
  onSyncUpload: jest.Mock;
  onSyncError: jest.Mock;
};

describe('resolveSyncConfig', () => {
  it('fills every default', () => {
    expect(resolveSyncConfig({ url: 'https://example.com/fixes' })).toEqual({
      url: 'https://example.com/fixes',
      method: 'POST',
      headers: [],
      batchSize: 50,
      maxQueueSize: 10_000,
      deviceId: undefined,
      bodyTemplate: DEFAULT_SYNC_BODY_TEMPLATE,
      retryBaseDelayMs: 5_000,
      retryMaxDelayMs: 300_000,
    });
  });

  it('keeps explicit values and converts headers to name/value pairs', () => {
    expect(
      resolveSyncConfig({
        url: 'https://example.com/fixes',
        method: 'PUT',
        headers: { 'Authorization': 'Bearer x', 'X-Fleet': '7' },
        batchSize: 10,
        maxQueueSize: 100,
        deviceId: 'van-7',
        bodyTemplate: '{"locations":{fixes}}',
        retryBaseDelayMs: 1_000,
        retryMaxDelayMs: 60_000,
      })
    ).toEqual({
      url: 'https://example.com/fixes',
      method: 'PUT',
      headers: [
        { name: 'Authorization', value: 'Bearer x' },
        { name: 'X-Fleet', value: '7' },
      ],
      batchSize: 10,
      maxQueueSize: 100,
      deviceId: 'van-7',
      bodyTemplate: '{"locations":{fixes}}',
      retryBaseDelayMs: 1_000,
      retryMaxDelayMs: 60_000,
    });
  });

  it('rejects a missing, empty, or non-http(s) url', () => {
    expect(() => resolveSyncConfig({} as never)).toThrow(
      'configureSync requires a non-empty url'
    );
    expect(() => resolveSyncConfig({ url: '' })).toThrow(
      'configureSync requires a non-empty url'
    );
    expect(() => resolveSyncConfig({ url: 'ftp://example.com' })).toThrow(
      'configureSync url must start with http:// or https://'
    );
  });

  it('rejects a method other than POST or PUT', () => {
    expect(() =>
      resolveSyncConfig({
        url: 'https://example.com',
        method: 'GET' as never,
      })
    ).toThrow("configureSync method must be 'POST' or 'PUT'");
  });

  it('rejects a body template without the {fixes} token', () => {
    expect(() =>
      resolveSyncConfig({
        url: 'https://example.com',
        bodyTemplate: '{"nothing":[]}',
      })
    ).toThrow("configureSync bodyTemplate must contain a '{fixes}' token");
  });

  it('rejects non-integer or out-of-range batch and queue sizes', () => {
    expect(() =>
      resolveSyncConfig({ url: 'https://example.com', batchSize: 0 })
    ).toThrow('configureSync batchSize must be an integer >= 1');
    expect(() =>
      resolveSyncConfig({ url: 'https://example.com', batchSize: 1.5 })
    ).toThrow('configureSync batchSize must be an integer >= 1');
    expect(() =>
      resolveSyncConfig({ url: 'https://example.com', maxQueueSize: 0 })
    ).toThrow('configureSync maxQueueSize must be an integer >= 1');
  });

  it('rejects an inverted retry window', () => {
    expect(() =>
      resolveSyncConfig({
        url: 'https://example.com',
        retryBaseDelayMs: 60_000,
        retryMaxDelayMs: 1_000,
      })
    ).toThrow(
      'configureSync retryMaxDelayMs must be an integer >= retryBaseDelayMs'
    );
  });

  it('rejects non-string headers and deviceId', () => {
    expect(() =>
      resolveSyncConfig({
        url: 'https://example.com',
        headers: { Authorization: 42 as never },
      })
    ).toThrow("configureSync header 'Authorization' must be a string");
    expect(() =>
      resolveSyncConfig({
        url: 'https://example.com',
        deviceId: 42 as never,
      })
    ).toThrow('configureSync deviceId must be a string');
  });
});

describe('sync API delegation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('configureSync resolves the config and passes it through', async () => {
    await configureSync({
      url: 'https://example.com/fixes',
      headers: { Authorization: 'Bearer x' },
    });
    expect(mocked.configureSync).toHaveBeenCalledTimes(1);
    expect(mocked.configureSync).toHaveBeenCalledWith({
      url: 'https://example.com/fixes',
      method: 'POST',
      headers: [{ name: 'Authorization', value: 'Bearer x' }],
      batchSize: 50,
      maxQueueSize: 10_000,
      deviceId: undefined,
      bodyTemplate: DEFAULT_SYNC_BODY_TEMPLATE,
      retryBaseDelayMs: 5_000,
      retryMaxDelayMs: 300_000,
    });
  });

  it('configureSync rejects before touching native when the config is bad', async () => {
    await expect(configureSync({ url: '' })).rejects.toThrow(
      'configureSync requires a non-empty url'
    );
    expect(mocked.configureSync).not.toHaveBeenCalled();
  });

  it('syncNow returns the native flush result', async () => {
    await expect(syncNow()).resolves.toEqual({
      uploadedCount: 3,
      remainingCount: 0,
    });
    expect(mocked.syncNow).toHaveBeenCalledTimes(1);
  });

  it('getSyncState returns the native state', async () => {
    await expect(getSyncState()).resolves.toEqual({
      configured: true,
      queueDepth: 0,
    });
    expect(mocked.getSyncState).toHaveBeenCalledTimes(1);
  });

  it('clearSyncQueue delegates', async () => {
    await clearSyncQueue();
    expect(mocked.clearSyncQueue).toHaveBeenCalledTimes(1);
  });

  it('listeners hand back the native subscription', () => {
    const uploadSub = addSyncUploadListener(() => {});
    expect(mocked.onSyncUpload).toHaveBeenCalledTimes(1);
    expect(uploadSub).toEqual({ remove: expect.any(Function) });
    const errorSub = addSyncErrorListener(() => {});
    expect(mocked.onSyncError).toHaveBeenCalledTimes(1);
    expect(errorSub).toEqual({ remove: expect.any(Function) });
  });

  it('default export carries the whole API', () => {
    expect(BackgroundGeolocationSync).toEqual({
      configureSync: expect.any(Function),
      syncNow: expect.any(Function),
      getSyncState: expect.any(Function),
      clearSyncQueue: expect.any(Function),
      addSyncUploadListener: expect.any(Function),
      addSyncErrorListener: expect.any(Function),
    });
  });
});
