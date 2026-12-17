#import "RNBackgroundSync.h"

static NSString *const kRNBackgroundSyncURLKey = @"RNBackgroundSync.url";
static NSString *const kRNBackgroundSyncMethodKey = @"RNBackgroundSync.method";
static NSString *const kRNBackgroundSyncHeadersKey = @"RNBackgroundSync.headers";
static NSString *const kRNBackgroundSyncBatchSizeKey = @"RNBackgroundSync.batchSize";
static NSString *const kRNBackgroundSyncMaxQueueSizeKey = @"RNBackgroundSync.maxQueueSize";
static NSString *const kRNBackgroundSyncDeviceIdKey = @"RNBackgroundSync.deviceId";
static NSString *const kRNBackgroundSyncBodyTemplateKey = @"RNBackgroundSync.bodyTemplate";
static NSString *const kRNBackgroundSyncRetryBaseMsKey = @"RNBackgroundSync.retryBaseDelayMs";
static NSString *const kRNBackgroundSyncRetryMaxMsKey = @"RNBackgroundSync.retryMaxDelayMs";
static NSString *const kRNBackgroundSyncLastUploadAtKey = @"RNBackgroundSync.lastUploadAt";
static NSString *const kRNBackgroundSyncLastUploadedCountKey =
    @"RNBackgroundSync.lastUploadedCount";
static NSString *const kRNBackgroundSyncLastErrorKey = @"RNBackgroundSync.lastError";

static NSString *const kDefaultBodyTemplate = @"{\"fixes\":{fixes},\"deviceId\":{deviceId}}";

@interface RNBackgroundSync ()
@property (nonatomic, strong) dispatch_queue_t queue;
@property (nonatomic, copy, nullable) NSString *url;
@property (nonatomic, copy) NSString *method;
@property (nonatomic, strong) NSArray<NSDictionary *> *headers;
@property (nonatomic, assign) NSInteger batchSize;
@property (nonatomic, assign) NSInteger maxQueueSize;
@property (nonatomic, copy, nullable) NSString *deviceId;
@property (nonatomic, copy) NSString *bodyTemplate;
@property (nonatomic, assign) NSTimeInterval retryBaseDelayMs;
@property (nonatomic, assign) NSTimeInterval retryMaxDelayMs;
@property (nonatomic, assign) NSInteger consecutiveFailures;
@property (nonatomic, assign) BOOL flushing;
@property (nonatomic, assign) BOOL retryScheduled;
@property (nonatomic, assign) BOOL configLoaded;
@end

@implementation RNBackgroundSync

+ (instancetype)sharedManager
{
  static RNBackgroundSync *shared = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    shared = [[RNBackgroundSync alloc] init];
  });
  return shared;
}

- (instancetype)init
{
  self = [super init];
  if (self) {
    _queue = dispatch_queue_create("com.pakeku.rnbg.sync", DISPATCH_QUEUE_SERIAL);
    _method = @"POST";
    _headers = @[];
    _batchSize = 50;
    _maxQueueSize = 10000;
    _bodyTemplate = kDefaultBodyTemplate;
    _retryBaseDelayMs = 5000;
    _retryMaxDelayMs = 300000;
  }
  return self;
}

#pragma mark - Config

- (void)loadConfigIfNeeded
{
  if (self.configLoaded) {
    return;
  }
  self.configLoaded = YES;
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  self.url = [defaults stringForKey:kRNBackgroundSyncURLKey];
  NSString *method = [defaults stringForKey:kRNBackgroundSyncMethodKey];
  if (method != nil) {
    self.method = method;
  }
  NSArray *headers = [defaults arrayForKey:kRNBackgroundSyncHeadersKey];
  if (headers != nil) {
    self.headers = headers;
  }
  if ([defaults objectForKey:kRNBackgroundSyncBatchSizeKey] != nil) {
    self.batchSize = [defaults integerForKey:kRNBackgroundSyncBatchSizeKey];
  }
  if ([defaults objectForKey:kRNBackgroundSyncMaxQueueSizeKey] != nil) {
    self.maxQueueSize = [defaults integerForKey:kRNBackgroundSyncMaxQueueSizeKey];
  }
  self.deviceId = [defaults stringForKey:kRNBackgroundSyncDeviceIdKey];
  NSString *bodyTemplate = [defaults stringForKey:kRNBackgroundSyncBodyTemplateKey];
  if (bodyTemplate != nil) {
    self.bodyTemplate = bodyTemplate;
  }
  if ([defaults objectForKey:kRNBackgroundSyncRetryBaseMsKey] != nil) {
    self.retryBaseDelayMs = [defaults doubleForKey:kRNBackgroundSyncRetryBaseMsKey];
  }
  if ([defaults objectForKey:kRNBackgroundSyncRetryMaxMsKey] != nil) {
    self.retryMaxDelayMs = [defaults doubleForKey:kRNBackgroundSyncRetryMaxMsKey];
  }
}

- (BOOL)isConfigured
{
  __block BOOL configured = NO;
  dispatch_sync(self.queue, ^{
    [self loadConfigIfNeeded];
    configured = self.url != nil;
  });
  return configured;
}

- (void)configureWithDictionary:(NSDictionary *)config
{
  dispatch_async(self.queue, ^{
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    NSString *url = config[@"url"];
    if (![url isKindOfClass:[NSString class]] || url.length == 0) {
      return;
    }
    self.url = url;
    NSString *method = config[@"method"];
    self.method = [method isKindOfClass:[NSString class]] ? method : @"POST";
    NSArray *headers = config[@"headers"];
    self.headers = [headers isKindOfClass:[NSArray class]] ? headers : @[];
    self.batchSize = [config[@"batchSize"] respondsToSelector:@selector(integerValue)]
        ? [config[@"batchSize"] integerValue]
        : 50;
    self.maxQueueSize = [config[@"maxQueueSize"] respondsToSelector:@selector(integerValue)]
        ? [config[@"maxQueueSize"] integerValue]
        : 10000;
    id deviceId = config[@"deviceId"];
    self.deviceId = [deviceId isKindOfClass:[NSString class]] ? deviceId : nil;
    NSString *bodyTemplate = config[@"bodyTemplate"];
    self.bodyTemplate = [bodyTemplate isKindOfClass:[NSString class]] ? bodyTemplate
                                                                       : kDefaultBodyTemplate;
    self.retryBaseDelayMs =
        [config[@"retryBaseDelayMs"] respondsToSelector:@selector(doubleValue)]
        ? [config[@"retryBaseDelayMs"] doubleValue]
        : 5000;
    self.retryMaxDelayMs =
        [config[@"retryMaxDelayMs"] respondsToSelector:@selector(doubleValue)]
        ? [config[@"retryMaxDelayMs"] doubleValue]
        : 300000;
    self.configLoaded = YES;
    self.consecutiveFailures = 0;
    [defaults setObject:self.url forKey:kRNBackgroundSyncURLKey];
    [defaults setObject:self.method forKey:kRNBackgroundSyncMethodKey];
    [defaults setObject:self.headers forKey:kRNBackgroundSyncHeadersKey];
    [defaults setInteger:self.batchSize forKey:kRNBackgroundSyncBatchSizeKey];
    [defaults setInteger:self.maxQueueSize forKey:kRNBackgroundSyncMaxQueueSizeKey];
    if (self.deviceId != nil) {
      [defaults setObject:self.deviceId forKey:kRNBackgroundSyncDeviceIdKey];
    } else {
      [defaults removeObjectForKey:kRNBackgroundSyncDeviceIdKey];
    }
    [defaults setObject:self.bodyTemplate forKey:kRNBackgroundSyncBodyTemplateKey];
    [defaults setDouble:self.retryBaseDelayMs forKey:kRNBackgroundSyncRetryBaseMsKey];
    [defaults setDouble:self.retryMaxDelayMs forKey:kRNBackgroundSyncRetryMaxMsKey];
    [self flushLocked];
  });
}

#pragma mark - Queue file

- (NSString *)queueFilePath
{
  NSArray<NSString *> *paths = NSSearchPathForDirectoriesInDomains(
      NSApplicationSupportDirectory, NSUserDomainMask, YES);
  NSString *dir = [paths.firstObject
      stringByAppendingPathComponent:@"RNBackgroundSync"];
  [[NSFileManager defaultManager] createDirectoryAtPath:dir
                            withIntermediateDirectories:YES
                                             attributes:nil
                                                  error:nil];
  return [dir stringByAppendingPathComponent:@"queue.jsonl"];
}

- (NSArray<NSString *> *)readQueueLines
{
  NSString *path = [self queueFilePath];
  NSString *contents = [NSString stringWithContentsOfFile:path
                                                 encoding:NSUTF8StringEncoding
                                                    error:nil];
  if (contents == nil) {
    return @[];
  }
  NSMutableArray<NSString *> *lines = [NSMutableArray array];
  for (NSString *line in [contents componentsSeparatedByString:@"\n"]) {
    if (line.length > 0) {
      [lines addObject:line];
    }
  }
  return lines;
}

- (void)writeQueueLines:(NSArray<NSString *> *)lines
{
  NSString *path = [self queueFilePath];
  NSString *contents = lines.count == 0
      ? @""
      : [[lines componentsJoinedByString:@"\n"] stringByAppendingString:@"\n"];
  // Atomic write: a crash mid-write leaves the old file or the new
  // one, never a half file.
  [contents writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

- (NSInteger)queueCountLocked
{
  return (NSInteger)[self readQueueLines].count;
}

- (void)appendFixLine:(NSString *)line
{
  NSString *path = [self queueFilePath];
  NSFileManager *fm = [NSFileManager defaultManager];
  if (![fm fileExistsAtPath:path]) {
    [[line stringByAppendingString:@"\n"] writeToFile:path
                                           atomically:YES
                                             encoding:NSUTF8StringEncoding
                                                error:nil];
    return;
  }
  NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:path];
  if (handle == nil) {
    return;
  }
  @try {
    [handle seekToEndOfFile];
    [handle writeData:[[line stringByAppendingString:@"\n"]
                          dataUsingEncoding:NSUTF8StringEncoding]];
  } @finally {
    [handle closeFile];
  }
}

- (void)trimQueueLocked
{
  NSArray<NSString *> *lines = [self readQueueLines];
  if ((NSInteger)lines.count > self.maxQueueSize) {
    NSRange keep = NSMakeRange(lines.count - (NSUInteger)self.maxQueueSize,
                               (NSUInteger)self.maxQueueSize);
    [self writeQueueLines:[lines subarrayWithRange:keep]];
  }
}

#pragma mark - Recording

- (void)recordFix:(NSDictionary *)fix
{
  dispatch_async(self.queue, ^{
    [self loadConfigIfNeeded];
    if (self.url == nil) {
      return;
    }
    NSError *error = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:fix options:0 error:&error];
    if (data == nil) {
      return;
    }
    NSString *line = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (line == nil) {
      return;
    }
    [self appendFixLine:line];
    [self trimQueueLocked];
    if ([self queueCountLocked] >= self.batchSize) {
      [self flushLocked];
    }
  });
}

#pragma mark - Upload

- (NSString *)renderBodyWithFixesJson:(NSString *)fixesJson
{
  NSString *deviceIdJson = @"null";
  if (self.deviceId != nil) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:self.deviceId
                                                     options:0
                                                       error:nil];
    if (data != nil) {
      deviceIdJson = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    }
  }
  NSString *body = [self.bodyTemplate stringByReplacingOccurrencesOfString:@"{fixes}"
                                                                 withString:fixesJson];
  return [body stringByReplacingOccurrencesOfString:@"{deviceId}" withString:deviceIdJson];
}

- (NSTimeInterval)nextDelayMs
{
  if (self.consecutiveFailures <= 0) {
    return 0;
  }
  NSTimeInterval delay = self.retryBaseDelayMs;
  NSInteger step = 1;
  while (step < self.consecutiveFailures && delay < self.retryMaxDelayMs) {
    delay = MIN(self.retryMaxDelayMs, delay * 2);
    step += 1;
  }
  return MIN(self.retryMaxDelayMs, delay);
}

- (void)scheduleRetryLocked
{
  if (self.retryScheduled) {
    return;
  }
  self.retryScheduled = YES;
  NSTimeInterval delayMs = [self nextDelayMs];
  __weak RNBackgroundSync *weakSelf = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delayMs * NSEC_PER_MSEC)),
                 self.queue, ^{
                   RNBackgroundSync *strongSelf = weakSelf;
                   if (strongSelf == nil) {
                     return;
                   }
                   strongSelf.retryScheduled = NO;
                   [strongSelf flushLocked];
                 });
}

/**
 * One flush pass on the serial queue. Batches leave the queue only
 * on HTTP 2xx; the first failure stops the pass and schedules a
 * retry. Concurrent flush calls are dropped — the in-flight pass
 * covers them.
 */
- (void)flushLocked
{
  [self loadConfigIfNeeded];
  if (self.url == nil || self.flushing) {
    return;
  }
  NSArray<NSString *> *lines = [self readQueueLines];
  NSArray<NSString *> *batch = [lines
      subarrayWithRange:NSMakeRange(0, MIN((NSUInteger)self.batchSize, lines.count))];
  if (batch.count == 0) {
    return;
  }
  self.flushing = YES;
  NSString *fixesJson = [NSString
      stringWithFormat:@"[%@]", [batch componentsJoinedByString:@","]];
  NSString *body = [self renderBodyWithFixesJson:fixesJson];
  NSURL *endpoint = [NSURL URLWithString:self.url];
  if (endpoint == nil) {
    self.flushing = NO;
    return;
  }
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:endpoint];
  request.HTTPMethod = self.method;
  request.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];
  [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
  for (NSDictionary *header in self.headers) {
    NSString *name = header[@"name"];
    NSString *value = header[@"value"];
    if ([name isKindOfClass:[NSString class]] &&
        [value isKindOfClass:[NSString class]]) {
      [request setValue:value forHTTPHeaderField:name];
    }
  }
  request.timeoutInterval = 15;
  __weak RNBackgroundSync *weakSelf = self;
  NSURLSessionDataTask *task =
      [[NSURLSession sharedSession] dataTaskWithRequest:request
                                      completionHandler:^(NSData *_Nullable data,
                                                          NSURLResponse *_Nullable response,
                                                          NSError *_Nullable error) {
                                        RNBackgroundSync *strongSelf = weakSelf;
                                        if (strongSelf == nil) {
                                          return;
                                        }
                                        dispatch_async(strongSelf.queue, ^{
                                          [strongSelf handleUploadResultWithBatch:batch
                                                                         response:response
                                                                            error:error];
                                        });
                                      }];
  [task resume];
}

- (void)handleUploadResultWithBatch:(NSArray<NSString *> *)batch
                           response:(NSURLResponse *_Nullable)response
                              error:(NSError *_Nullable)error
{
  self.flushing = NO;
  NSInteger status = 0;
  if ([response isKindOfClass:[NSHTTPURLResponse class]]) {
    status = ((NSHTTPURLResponse *)response).statusCode;
  }
  if (error == nil && status >= 200 && status < 300) {
    NSArray<NSString *> *remaining = [self readQueueLines];
    NSUInteger drop = MIN(batch.count, remaining.count);
    [self writeQueueLines:[remaining subarrayWithRange:NSMakeRange(drop, remaining.count - drop)]];
    self.consecutiveFailures = 0;
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    [defaults setDouble:[[NSDate date] timeIntervalSince1970] * 1000
                 forKey:kRNBackgroundSyncLastUploadAtKey];
    [defaults setInteger:(NSInteger)batch.count
                  forKey:kRNBackgroundSyncLastUploadedCountKey];
    [defaults removeObjectForKey:kRNBackgroundSyncLastErrorKey];
    NSInteger remainingCount = [self queueCountLocked];
    void (^onUpload)(NSDictionary *) = self.onUpload;
    if (onUpload != nil) {
      onUpload(@{
        @"uploadedCount" : @(batch.count),
        @"remainingCount" : @(remainingCount),
        @"timestamp" : @([[NSDate date] timeIntervalSince1970] * 1000),
      });
    }
    // More batches may be waiting: keep flushing until the queue is
    // empty or an upload fails.
    [self flushLocked];
    return;
  }
  self.consecutiveFailures += 1;
  NSString *message = nil;
  if (error != nil) {
    message = [NSString stringWithFormat:@"Upload failed: %@", error.localizedDescription];
  } else {
    message = [NSString stringWithFormat:@"Server answered HTTP %ld", (long)status];
  }
  [[NSUserDefaults standardUserDefaults] setObject:message
                                            forKey:kRNBackgroundSyncLastErrorKey];
  NSInteger remainingCount = [self queueCountLocked];
  void (^onError)(NSDictionary *) = self.onError;
  if (onError != nil) {
    NSMutableDictionary *event = [@{
      @"message" : message,
      @"remainingCount" : @(remainingCount),
    } mutableCopy];
    if (status > 0) {
      event[@"httpStatus"] = @(status);
    }
    onError(event);
  }
  [self scheduleRetryLocked];
}

#pragma mark - Public control

- (void)flushWithCompletion:(nullable void (^)(NSInteger, NSInteger))completion
{
  dispatch_async(self.queue, ^{
    [self loadConfigIfNeeded];
    if (self.url == nil) {
      if (completion != nil) {
        completion(0, [self queueCountLocked]);
      }
      return;
    }
    // Uploaded count is the queue depth before the pass minus the
    // depth after it settles: success drains the queue, failure
    // leaves it untouched.
    NSInteger initialCount = [self queueCountLocked];
    __block void (^poll)(void);
    __weak RNBackgroundSync *weakSelf = self;
    poll = ^{
      RNBackgroundSync *strongSelf = weakSelf;
      if (strongSelf == nil) {
        return;
      }
      if (strongSelf.flushing) {
        // The pass is still running (or chaining into the next
        // batch): check again shortly.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(100 * NSEC_PER_MSEC)),
                       strongSelf.queue, poll);
        return;
      }
      // The pass settled: queue empty, or a failure stopped it (a
      // retry may be scheduled — that is a later pass, not this one).
      if (completion != nil) {
        NSInteger remaining = [strongSelf queueCountLocked];
        completion(MAX(0, initialCount - remaining), remaining);
      }
    };
    [self flushLocked];
    // If nothing was queued, the pass never started: answer at once.
    dispatch_async(self.queue, poll);
  });
}

- (void)flushIfConfigured
{
  dispatch_async(self.queue, ^{
    [self loadConfigIfNeeded];
    if (self.url != nil && [self queueCountLocked] > 0) {
      [self flushLocked];
    }
  });
}

- (NSDictionary *)syncState
{
  __block NSDictionary *state = nil;
  dispatch_sync(self.queue, ^{
    [self loadConfigIfNeeded];
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    NSMutableDictionary *dict = [@{
      @"configured" : @(self.url != nil),
      @"queueDepth" : @([self queueCountLocked]),
    } mutableCopy];
    if ([defaults objectForKey:kRNBackgroundSyncLastUploadAtKey] != nil) {
      dict[@"lastUploadAt"] = @([defaults doubleForKey:kRNBackgroundSyncLastUploadAtKey]);
    }
    if ([defaults objectForKey:kRNBackgroundSyncLastUploadedCountKey] != nil) {
      dict[@"lastUploadedCount"] =
          @([defaults integerForKey:kRNBackgroundSyncLastUploadedCountKey]);
    }
    NSString *lastError = [defaults stringForKey:kRNBackgroundSyncLastErrorKey];
    if (lastError != nil) {
      dict[@"lastError"] = lastError;
    }
    if (self.url != nil) {
      dict[@"url"] = self.url;
    }
    state = dict;
  });
  return state;
}

- (void)clearQueue
{
  dispatch_async(self.queue, ^{
    [self writeQueueLines:@[]];
  });
}

@end
