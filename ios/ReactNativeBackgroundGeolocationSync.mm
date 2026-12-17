#import "ReactNativeBackgroundGeolocationSync.h"
#import "RNBackgroundSync.h"

/**
 * JS-facing control plane for native background sync. Thin on
 * purpose: every decision (queueing, uploading, retry) lives in
 * RNBackgroundSync, which the tracking module also drives when JS is
 * down. This module only translates the codegen spec into manager
 * calls and forwards manager events to JS.
 *
 * The manager's event blocks are set here so uploads emit while JS
 * is alive. When JS is down (a background relaunch that never
 * creates this module), the blocks stay nil: uploads still happen,
 * nothing is delivered, and getSyncState() is how JS catches up.
 */
@implementation ReactNativeBackgroundGeolocationSync

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

- (instancetype)init
{
  self = [super init];
  if (self) {
    __weak ReactNativeBackgroundGeolocationSync *weakSelf = self;
    RNBackgroundSync *manager = [RNBackgroundSync sharedManager];
    manager.onUpload = ^(NSDictionary *event) {
      ReactNativeBackgroundGeolocationSync *strongSelf = weakSelf;
      if (strongSelf != nil) {
        [strongSelf emitOnSyncUpload:event];
      }
    };
    manager.onError = ^(NSDictionary *event) {
      ReactNativeBackgroundGeolocationSync *strongSelf = weakSelf;
      if (strongSelf != nil) {
        [strongSelf emitOnSyncError:event];
      }
    };
  }
  return self;
}

- (void)configureSync:(JS::NativeReactNativeBackgroundGeolocationSync::NativeSyncConfig &)config
              resolve:(RCTPromiseResolveBlock)resolve
               reject:(RCTPromiseRejectBlock)reject
{
  NSString *url = config.url();
  if (url == nil || url.length == 0) {
    reject(@"E_SYNC_CONFIG", @"configureSync requires a non-empty url", nil);
    return;
  }
  NSMutableArray<NSDictionary *> *headers = [NSMutableArray array];
  auto nativeHeaders = config.headers();
  for (size_t i = 0; i < nativeHeaders.size(); i++) {
    auto header = nativeHeaders[i];
    NSString *name = header.name();
    NSString *value = header.value();
    if (name != nil && value != nil) {
      [headers addObject:@{@"name" : name, @"value" : value}];
    }
  }
  NSString *deviceId = config.deviceId();
  NSMutableDictionary *dict = [@{
    @"url" : url,
    @"method" : config.method() ?: @"POST",
    @"headers" : headers,
    @"batchSize" : @(config.batchSize()),
    @"maxQueueSize" : @(config.maxQueueSize()),
    @"bodyTemplate" : config.bodyTemplate() ?: @"{\"fixes\":{fixes},\"deviceId\":{deviceId}}",
    @"retryBaseDelayMs" : @(config.retryBaseDelayMs()),
    @"retryMaxDelayMs" : @(config.retryMaxDelayMs()),
  } mutableCopy];
  if (deviceId != nil) {
    dict[@"deviceId"] = deviceId;
  }
  [[RNBackgroundSync sharedManager] configureWithDictionary:dict];
  resolve(nil);
}

- (void)syncNow:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [[RNBackgroundSync sharedManager]
      flushWithCompletion:^(NSInteger uploadedCount, NSInteger remainingCount) {
        resolve(@{
          @"uploadedCount" : @(uploadedCount),
          @"remainingCount" : @(remainingCount),
        });
      }];
}

- (void)getSyncState:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  resolve([[RNBackgroundSync sharedManager] syncState]);
}

- (void)clearSyncQueue:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [[RNBackgroundSync sharedManager] clearQueue];
  resolve(nil);
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeReactNativeBackgroundGeolocationSyncSpecJSI>(
      params);
}

+ (NSString *)moduleName
{
  return @"ReactNativeBackgroundGeolocationSync";
}

@end
