#import "ReactNativeBackgroundGeolocation.h"
#import "RNBackgroundSync.h"
#import <CoreLocation/CoreLocation.h>
#import <CoreMotion/CoreMotion.h>

// Persisted tracking intent, so a session can resume if iOS terminates
// the app mid-track and later relaunches it (see restoreTrackingIfNeeded).
static NSString *const kRNBGTrackingKey = @"RNBG.tracking";
static NSString *const kRNBGDesiredAccuracyKey = @"RNBG.desiredAccuracy";
static NSString *const kRNBGDistanceFilterKey = @"RNBG.distanceFilter";
static NSString *const kRNBGStopTimeoutKey = @"RNBG.stopTimeout";
static NSString *const kRNBGGeofencesKey = @"RNBG.geofences";

@interface ReactNativeBackgroundGeolocation () <CLLocationManagerDelegate>
/** Counted emit on the error/diagnostic channel (see getDiagnostics). */
- (void)emitErrorCode:(NSInteger)code message:(NSString *)message;
@property (nonatomic, strong) CLLocationManager *locationManager;
@property (nonatomic, strong) CMMotionActivityManager *motionManager;
@property (nonatomic, copy, nullable) NSString *lastMotionActivity;
@property (nonatomic, assign) BOOL tracking;
@property (nonatomic, assign) BOOL restored;
/** Stop-detection budget in minutes; 0 disables the gate. Default 5. */
@property (nonatomic, assign) double stopTimeoutMinutes;
/** True while the gate is closed: still too long, GPS updates stopped. */
@property (nonatomic, assign) BOOL gatePaused;
/** When the current tracking session began; the gate's floor. */
@property (nonatomic, strong, nullable) NSDate *trackingStartedAt;
@property (nonatomic, strong, nullable) NSTimer *stillTimer;
/** Fixes CoreLocation delivered since the current session started. */
@property (nonatomic, assign) NSInteger sessionFixCount;
/** Fixes handed to JS (emitOnLocation) since the session started. */
@property (nonatomic, assign) NSInteger sessionEmitCount;
/** Lifetime counters for getDiagnostics (never reset per session). */
@property (nonatomic, assign) NSInteger startCount;
@property (nonatomic, assign) NSInteger stopCount;
@property (nonatomic, assign) NSInteger errorsEmitted;
@property (nonatomic, assign) NSInteger lifetimeLocationsEmitted;
/**
 * Repeating one-shot probe while the gate is closed. Significant-
 * change monitoring alone reopens the gate only after ~500 m of
 * movement; the probe gives the reopen path a trigger that works on
 * a short walk around the block.
 */
@property (nonatomic, strong, nullable) NSTimer *gateWatchdogTimer;
@property (nonatomic, copy, nullable) RCTPromiseResolveBlock pendingResolve;
@property (nonatomic, copy, nullable) RCTPromiseRejectBlock pendingReject;
@property (nonatomic, strong, nullable) NSTimer *pendingTimeout;
/** Registered geofences, normalized dictionaries, in registration order. */
@property (nonatomic, strong) NSMutableArray<NSDictionary *> *geofenceRegistry;
/** Per-region state: 'unknown', 'inside', or 'outside', keyed by id. */
@property (nonatomic, strong) NSMutableDictionary<NSString *, NSString *> *geofenceStates;
/** Ids currently handed to CLLocationManager region monitoring. */
@property (nonatomic, strong) NSMutableSet<NSString *> *monitoredRegionIds;
@property (nonatomic, assign) BOOL geofencesRestored;
@end

@implementation ReactNativeBackgroundGeolocation

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

/**
 * Every module method must run on the main queue. Without this
 * override, React Native dispatches TurboModule methods on a shared
 * GCD serial queue ("com.meta.react.turbomodulemanager.queue") whose
 * threads have no run loop. CLLocationManager delivers its delegate
 * callbacks on the run loop of the thread that created the manager
 * and started its updates, so on that queue didUpdateLocations,
 * didFailWithError, and didChangeAuthorization silently NEVER fire:
 * continuous tracking emits zero fixes while everything else appears
 * healthy (promises resolve, events emit, authorization reads fine).
 * One-shot getCurrentPosition masked the failure because it resolves
 * from the cached manager.location fast path, which needs no
 * delegate callback. requiresMainQueueSetup above only covers module
 * construction, not method invocation, which is why it was never
 * enough on its own. Main-queue methods also put the module's
 * NSTimers (the one-shot timeout, the gate timers) on a live run
 * loop, and serialize all manager/delegate/state access on one
 * thread.
 */
- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

- (CLLocationManager *)locationManager
{
  if (!_locationManager) {
    _locationManager = [CLLocationManager new];
    _locationManager.delegate = self;
    _locationManager.allowsBackgroundLocationUpdates = YES;
    _locationManager.pausesLocationUpdatesAutomatically = NO;
    // This library exists for run/walk tracking; telling iOS the activity
    // type lets it tune GPS behavior for fitness movement.
    _locationManager.activityType = CLActivityTypeFitness;
    [self restoreTrackingIfNeeded];
    [self restoreGeofencesIfNeeded];
  }
  return _locationManager;
}

- (NSMutableArray<NSDictionary *> *)geofenceRegistry
{
  if (!_geofenceRegistry) {
    _geofenceRegistry = [NSMutableArray array];
  }
  return _geofenceRegistry;
}

- (NSMutableDictionary<NSString *, NSString *> *)geofenceStates
{
  if (!_geofenceStates) {
    _geofenceStates = [NSMutableDictionary dictionary];
  }
  return _geofenceStates;
}

- (NSMutableSet<NSString *> *)monitoredRegionIds
{
  if (!_monitoredRegionIds) {
    _monitoredRegionIds = [NSMutableSet set];
  }
  return _monitoredRegionIds;
}

/**
 * Motion updates come from the phone's motion coprocessor (CoreMotion),
 * which classifies still / walking / running / cycling / driving at
 * negligible battery cost. Events fire only when the classification
 * changes, and only while tracking.
 */
- (void)startMotionUpdates
{
  if (![CMMotionActivityManager isActivityAvailable] || self.motionManager) {
    return;
  }
  self.motionManager = [CMMotionActivityManager new];
  __weak ReactNativeBackgroundGeolocation *weakSelf = self;
  [self.motionManager startActivityUpdatesToQueue:[NSOperationQueue mainQueue]
                                      withHandler:^(CMMotionActivity *activity) {
                                        ReactNativeBackgroundGeolocation *strongSelf = weakSelf;
                                        if (strongSelf == nil || activity == nil) {
                                          return;
                                        }
                                        NSString *name = @"unknown";
                                        if (activity.stationary) {
                                          name = @"still";
                                        } else if (activity.running) {
                                          name = @"running";
                                        } else if (activity.cycling) {
                                          name = @"cycling";
                                        } else if (activity.automotive) {
                                          name = @"driving";
                                        } else if (activity.walking) {
                                          name = @"walking";
                                        }
                                        if ([name isEqualToString:strongSelf.lastMotionActivity]) {
                                          return;
                                        }
                                        strongSelf.lastMotionActivity = name;
                                        [strongSelf updateGateWithActivity:name startDate:activity.startDate];
                                        NSInteger confidence = 0;
                                        if (activity.confidence == CMMotionActivityConfidenceMedium) {
                                          confidence = 1;
                                        } else if (activity.confidence == CMMotionActivityConfidenceHigh) {
                                          confidence = 2;
                                        }
                                        [strongSelf emitOnMotionChange:@{
                                          @"activity" : name,
                                          @"confidence" : @(confidence),
                                          @"timestamp" : @([activity.startDate timeIntervalSince1970] * 1000),
                                        }];
                                      }];
}

- (void)stopMotionUpdates
{
  [self.motionManager stopActivityUpdates];
  self.motionManager = nil;
  self.lastMotionActivity = nil;
}

/**
 * Stop detection (the native half of the MotionGate policy in
 * src/geo/gating.ts). CoreMotion keeps running while the gate is
 * closed; only the GPS subscription stops, which is where the battery
 * goes. The first real movement reopens the gate immediately, and
 * 'unknown' is inert: it neither starts the stillness clock nor
 * resumes a closed gate.
 */
- (void)updateGateWithActivity:(NSString *)name startDate:(NSDate *)startDate
{
  if (!self.tracking || self.stopTimeoutMinutes <= 0) {
    return;
  }
  if ([name isEqualToString:@"still"]) {
    if (self.gatePaused) {
      return;
    }
    // CoreMotion timestamps an activity with its start, so stillness
    // may already be minutes old when the report arrives (including
    // stillness that began before an app relaunch). But stillness
    // from BEFORE this session is not the session's to count: a user
    // who sat on the couch for half an hour and then pressed Start
    // would otherwise exhaust the whole budget instantly and close
    // the gate before the first fix. Clamp the clock to the session.
    NSDate *effectiveStart = startDate;
    if (self.trackingStartedAt != nil &&
        [effectiveStart compare:self.trackingStartedAt] == NSOrderedAscending) {
      effectiveStart = self.trackingStartedAt;
    }
    NSTimeInterval elapsed = [[NSDate date] timeIntervalSinceDate:effectiveStart];
    NSTimeInterval remaining = self.stopTimeoutMinutes * 60 - elapsed;
    if (remaining <= 0) {
      [self pauseRecordingForStillness];
      return;
    }
    [self.stillTimer invalidate];
    self.stillTimer = [NSTimer scheduledTimerWithTimeInterval:remaining
                                                        target:self
                                                      selector:@selector(stillTimerFired:)
                                                      userInfo:nil
                                                       repeats:NO];
  } else if (![name isEqualToString:@"unknown"]) {
    [self.stillTimer invalidate];
    self.stillTimer = nil;
    if (self.gatePaused) {
      [self resumeRecordingAfterStillness];
    }
  }
}

- (void)stillTimerFired:(NSTimer *)timer
{
  self.stillTimer = nil;
  if (self.tracking && !self.gatePaused &&
      [self.lastMotionActivity isEqualToString:@"still"]) {
    [self pauseRecordingForStillness];
  }
}

/**
 * Diagnostics ride the existing error channel with code 0: they are
 * not errors, they are the engine narrating itself (session start,
 * gate transitions, fix counters) so the app's Logs screen can show
 * what the engine actually did. Two field failures hid behind a
 * silent engine; a build that can say what happened is how the next
 * one gets diagnosed in minutes instead of guessed at.
 */
- (void)emitDiagnostic:(NSString *)message
{
  [self emitErrorCode:0 message:message];
}

/**
 * Every error-channel emit funnels through here so getDiagnostics
 * can count them: if the count climbs while JS hears nothing, the
 * loss is downstream of the native engine, not inside it.
 */
- (void)emitErrorCode:(NSInteger)code message:(NSString *)message
{
  self.errorsEmitted += 1;
  [self emitOnError:@{@"code" : @(code), @"message" : message}];
}

- (void)pauseRecordingForStillness
{
  if (self.sessionFixCount == 0) {
    // Never close the gate before the session's first fix. A gate
    // that closes on an empty session is indistinguishable from a
    // dead engine in the field, and a genuinely still user loses
    // nothing by waiting: re-check in 30 seconds, and keep
    // re-checking for as long as no fix has arrived.
    [self emitDiagnostic:@"gate: stillness pause deferred (no fixes yet this session)"];
    [self.stillTimer invalidate];
    self.stillTimer = [NSTimer scheduledTimerWithTimeInterval:30
                                                        target:self
                                                      selector:@selector(stillTimerFired:)
                                                      userInfo:nil
                                                       repeats:NO];
    return;
  }
  self.gatePaused = YES;
  [self.locationManager stopUpdatingLocation];
  [self emitDiagnostic:[NSString stringWithFormat:@"gate: paused for stillness after %ld fixes",
                                                  (long)self.sessionFixCount]];
  // Significant-change monitoring stays armed while paused: it is the
  // relaunch net, and a fix from it while paused is movement evidence
  // that reopens the gate (see didUpdateLocations). The watchdog is
  // the short-range version of the same net: one probe a minute, and
  // any answer lands in didUpdateLocations and reopens the gate.
  [self.gateWatchdogTimer invalidate];
  self.gateWatchdogTimer = [NSTimer scheduledTimerWithTimeInterval:60
                                                            target:self
                                                          selector:@selector(gateWatchdogFired:)
                                                           userInfo:nil
                                                           repeats:YES];
}

- (void)gateWatchdogFired:(NSTimer *)timer
{
  if (!self.tracking || !self.gatePaused) {
    [self.gateWatchdogTimer invalidate];
    self.gateWatchdogTimer = nil;
    return;
  }
  [self.locationManager requestLocation];
}

- (void)resumeRecordingAfterStillness
{
  self.gatePaused = NO;
  [self.gateWatchdogTimer invalidate];
  self.gateWatchdogTimer = nil;
  [self.locationManager startUpdatingLocation];
  [self emitDiagnostic:@"gate: reopened by movement"];
}

- (void)resetGate
{
  [self.stillTimer invalidate];
  self.stillTimer = nil;
  [self.gateWatchdogTimer invalidate];
  self.gateWatchdogTimer = nil;
  self.gatePaused = NO;
}

#pragma mark - Geofencing

/**
 * Geofencing (the native half of the GeofenceEngine policy in
 * src/geo/geofence.ts; the rules are stated once, there). Two inputs
 * feed one state machine per region: fixes from didUpdateLocations,
 * evaluated with the accuracy hysteresis band, and CLCircularRegion
 * callbacks, treated as authoritative determinations. Both go through
 * applyDeterminedState, which owns the conservative first-fix rule
 * (a region's first determination only establishes state) and the
 * notifyOnEntry/notifyOnExit muting (state tracks regardless).
 *
 * The registry persists to NSUserDefaults and is restored when the
 * module is created, so regions survive an app relaunch; states reset
 * to 'unknown', so a relaunched app re-establishes them silently.
 * iOS monitors at most 20 regions per app, so only the 20 nearest to
 * the last known location are handed to the OS; fix evaluation covers
 * every registered region regardless.
 */

- (nullable NSDictionary *)geofenceWithId:(NSString *)geofenceId
{
  for (NSDictionary *region in self.geofenceRegistry) {
    if ([region[@"id"] isEqualToString:geofenceId]) {
      return region;
    }
  }
  return nil;
}

- (void)persistGeofences
{
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  if (self.geofenceRegistry.count == 0) {
    [defaults removeObjectForKey:kRNBGGeofencesKey];
  } else {
    [defaults setObject:self.geofenceRegistry forKey:kRNBGGeofencesKey];
  }
}

- (void)restoreGeofencesIfNeeded
{
  if (self.geofencesRestored) {
    return;
  }
  self.geofencesRestored = YES;
  NSArray *stored = [[NSUserDefaults standardUserDefaults] arrayForKey:kRNBGGeofencesKey];
  for (id entry in stored) {
    if (![entry isKindOfClass:[NSDictionary class]]) {
      continue;
    }
    NSDictionary *region = (NSDictionary *)entry;
    NSString *geofenceId = region[@"id"];
    // Regions registered from JS before the location manager existed
    // are already in memory (and identical: registering persisted
    // them). Never clobber live state with the stored copy.
    if (geofenceId == nil || [self geofenceWithId:geofenceId] != nil) {
      continue;
    }
    [self.geofenceRegistry addObject:region];
    self.geofenceStates[geofenceId] = @"unknown";
  }
  [self refreshMonitoredRegions];
}

- (nullable NSDictionary *)normalizedGeofenceFromDictionary:(NSDictionary *)input
{
  NSString *geofenceId = input[@"id"];
  NSNumber *latitude = input[@"latitude"];
  NSNumber *longitude = input[@"longitude"];
  NSNumber *radius = input[@"radius"];
  if (![geofenceId isKindOfClass:[NSString class]] || geofenceId.length == 0 ||
      ![latitude isKindOfClass:[NSNumber class]] ||
      ![longitude isKindOfClass:[NSNumber class]] ||
      ![radius isKindOfClass:[NSNumber class]]) {
    return nil;
  }
  BOOL notifyOnEntry = [input[@"notifyOnEntry"] respondsToSelector:@selector(boolValue)]
      ? [input[@"notifyOnEntry"] boolValue]
      : YES;
  BOOL notifyOnExit = [input[@"notifyOnExit"] respondsToSelector:@selector(boolValue)]
      ? [input[@"notifyOnExit"] boolValue]
      : YES;
  // Android-only (issue #25): accepted so the region shape stays one
  // across platforms, but iOS ignores it — region callbacks already
  // wake the app, and tracking is driven from JS.
  BOOL startTrackingOnTransition =
      [input[@"startTrackingOnTransition"] respondsToSelector:@selector(boolValue)]
      ? [input[@"startTrackingOnTransition"] boolValue]
      : NO;
  return @{
    @"id" : geofenceId,
    @"latitude" : latitude,
    @"longitude" : longitude,
    @"radius" : radius,
    @"notifyOnEntry" : @(notifyOnEntry),
    @"notifyOnExit" : @(notifyOnExit),
    @"startTrackingOnTransition" : @(startTrackingOnTransition),
  };
}

- (void)registerGeofence:(NSDictionary *)region
{
  NSString *geofenceId = region[@"id"];
  // A replaced definition may differ in center or radius: drop any OS
  // monitoring of the old definition before refreshing.
  [self stopMonitoringGeofenceId:geofenceId];
  NSUInteger existing = [self.geofenceRegistry
      indexOfObjectPassingTest:^BOOL(NSDictionary *candidate, NSUInteger idx, BOOL *stop) {
        return [candidate[@"id"] isEqualToString:geofenceId];
      }];
  if (existing == NSNotFound) {
    [self.geofenceRegistry addObject:region];
  } else {
    self.geofenceRegistry[existing] = region;
  }
  // Registering (or replacing) re-arms the conservative first-fix rule.
  self.geofenceStates[geofenceId] = @"unknown";
  [self persistGeofences];
  [self refreshMonitoredRegions];
}

- (void)unregisterGeofenceId:(NSString *)geofenceId
{
  [self stopMonitoringGeofenceId:geofenceId];
  NSDictionary *existing = [self geofenceWithId:geofenceId];
  if (existing != nil) {
    [self.geofenceRegistry removeObject:existing];
  }
  [self.geofenceStates removeObjectForKey:geofenceId];
  [self persistGeofences];
  [self refreshMonitoredRegions];
}

- (void)stopMonitoringGeofenceId:(NSString *)geofenceId
{
  if (![self.monitoredRegionIds containsObject:geofenceId]) {
    return;
  }
  for (CLRegion *region in [_locationManager.monitoredRegions copy]) {
    if ([region.identifier isEqualToString:geofenceId]) {
      [_locationManager stopMonitoringForRegion:region];
    }
  }
  [self.monitoredRegionIds removeObject:geofenceId];
}

/**
 * Keep the OS monitoring set equal to the 20 registered regions
 * nearest the last known location (all of them when no location is
 * known yet). Called on registry changes, authorization changes, and
 * fixes, so the set tracks the device as it moves.
 */
- (void)refreshMonitoredRegions
{
  CLLocationManager *manager = _locationManager;
  if (manager == nil) {
    return;
  }
  CLAuthorizationStatus status = manager.authorizationStatus;
  if (status == kCLAuthorizationStatusDenied || status == kCLAuthorizationStatusRestricted) {
    return;
  }
  if (![CLLocationManager isMonitoringAvailableForClass:[CLCircularRegion class]]) {
    return;
  }
  NSArray<NSDictionary *> *regions = [self.geofenceRegistry copy];
  CLLocation *last = manager.location;
  if (last != nil) {
    regions = [regions sortedArrayUsingComparator:^NSComparisonResult(
        NSDictionary *a, NSDictionary *b) {
      CLLocation *centerA = [[CLLocation alloc] initWithLatitude:[a[@"latitude"] doubleValue]
                                                        longitude:[a[@"longitude"] doubleValue]];
      CLLocation *centerB = [[CLLocation alloc] initWithLatitude:[b[@"latitude"] doubleValue]
                                                        longitude:[b[@"longitude"] doubleValue]];
      double distanceA = [last distanceFromLocation:centerA];
      double distanceB = [last distanceFromLocation:centerB];
      if (distanceA < distanceB) {
        return NSOrderedAscending;
      }
      return distanceA > distanceB ? NSOrderedDescending : NSOrderedSame;
    }];
  }
  NSUInteger limit = MIN(regions.count, (NSUInteger)20);
  NSMutableSet<NSString *> *wanted = [NSMutableSet set];
  for (NSUInteger i = 0; i < limit; i++) {
    [wanted addObject:regions[i][@"id"]];
  }
  for (NSString *monitoredId in [self.monitoredRegionIds copy]) {
    if (![wanted containsObject:monitoredId]) {
      [self stopMonitoringGeofenceId:monitoredId];
    }
  }
  for (NSUInteger i = 0; i < limit; i++) {
    NSDictionary *region = regions[i];
    NSString *geofenceId = region[@"id"];
    if ([self.monitoredRegionIds containsObject:geofenceId]) {
      continue;
    }
    double radius = [region[@"radius"] doubleValue];
    double maximum = manager.maximumRegionMonitoringDistance;
    if (maximum > 0) {
      radius = MIN(radius, maximum);
    }
    CLLocationCoordinate2D center =
        CLLocationCoordinate2DMake([region[@"latitude"] doubleValue],
                                   [region[@"longitude"] doubleValue]);
    CLCircularRegion *circular =
        [[CLCircularRegion alloc] initWithCenter:center radius:radius identifier:geofenceId];
    // Both callbacks always on: applyDeterminedState owns the
    // notifyOnEntry/notifyOnExit muting, and the state machine needs
    // the determination even when the event itself is muted.
    circular.notifyOnEntry = YES;
    circular.notifyOnExit = YES;
    [manager startMonitoringForRegion:circular];
    [self.monitoredRegionIds addObject:geofenceId];
  }
}

/**
 * The one transition path for both inputs. A first determination only
 * establishes state; a change between established states emits unless
 * the region mutes that direction.
 */
- (void)applyDeterminedState:(NSString *)determined
                   forRegion:(NSDictionary *)region
                    location:(NSDictionary *)location
                 timestampMs:(double)timestampMs
{
  NSString *geofenceId = region[@"id"];
  NSString *state = self.geofenceStates[geofenceId] ?: @"unknown";
  if ([state isEqualToString:@"unknown"]) {
    self.geofenceStates[geofenceId] = determined;
    return;
  }
  if ([state isEqualToString:determined]) {
    return;
  }
  self.geofenceStates[geofenceId] = determined;
  BOOL entered = [determined isEqualToString:@"inside"];
  BOOL notify = entered ? [region[@"notifyOnEntry"] boolValue]
                        : [region[@"notifyOnExit"] boolValue];
  if (!notify) {
    return;
  }
  [self emitOnGeofence:@{
    @"geofenceId" : geofenceId,
    @"action" : entered ? @"enter" : @"exit",
    @"location" : location,
    @"timestamp" : @(timestampMs),
  }];
}

/** Fix-driven evaluation: the hysteresis rules from the TS policy. */
- (void)evaluateGeofencesForLocation:(CLLocation *)location
{
  if (self.geofenceRegistry.count == 0) {
    return;
  }
  double accuracy = location.horizontalAccuracy;
  // Mirror DEFAULT_FILTER_OPTIONS: a fix is evidence only when its
  // accuracy is acceptable (0-50 m). Worse fixes are ignored entirely.
  if (accuracy < 0 || accuracy > 50) {
    return;
  }
  NSDictionary *fix = [self dictionaryFromLocation:location];
  double timestampMs = [location.timestamp timeIntervalSince1970] * 1000;
  for (NSDictionary *region in self.geofenceRegistry) {
    CLLocation *center = [[CLLocation alloc] initWithLatitude:[region[@"latitude"] doubleValue]
                                                      longitude:[region[@"longitude"] doubleValue]];
    double distance = [location distanceFromLocation:center];
    double radius = [region[@"radius"] doubleValue];
    NSString *determined = nil;
    if (distance + accuracy <= radius) {
      determined = @"inside";
    } else if (distance - accuracy > radius) {
      determined = @"outside";
    }
    if (determined == nil) {
      // Boundary band: this fix proves nothing; keep the prior state.
      continue;
    }
    [self applyDeterminedState:determined
                       forRegion:region
                        location:fix
                     timestampMs:timestampMs];
  }
  // The device moved; the nearest-20 monitoring set may have changed.
  [self refreshMonitoredRegions];
}

/**
 * Region-callback input: iOS's determination is authoritative. The
 * event payload carries the last known fix, or a synthetic fix at the
 * region center when no fix is known yet (documented in the README).
 */
- (void)applyRegionCallbackForRegion:(CLRegion *)region entered:(BOOL)entered
{
  NSDictionary *geofence = [self geofenceWithId:region.identifier];
  if (geofence == nil) {
    return;
  }
  double timestampMs = [[NSDate date] timeIntervalSince1970] * 1000;
  CLLocation *last = self.locationManager.location;
  NSDictionary *location;
  if (last != nil) {
    location = [self dictionaryFromLocation:last];
  } else {
    location = @{
      @"latitude" : geofence[@"latitude"],
      @"longitude" : geofence[@"longitude"],
      @"accuracy" : geofence[@"radius"],
      @"altitude" : @(-1),
      @"speed" : @(-1),
      @"heading" : @(-1),
      @"timestamp" : @(timestampMs),
      @"isMock" : @NO,
    };
  }
  [self applyDeterminedState:(entered ? @"inside" : @"outside")
                     forRegion:geofence
                      location:location
                   timestampMs:timestampMs];
}

- (void)applyAccuracyProfile:(nullable NSString *)profile toManager:(CLLocationManager *)manager
{
  if ([profile isEqualToString:@"high"]) {
    manager.desiredAccuracy = kCLLocationAccuracyBest;
  } else if ([profile isEqualToString:@"low"]) {
    manager.desiredAccuracy = kCLLocationAccuracyKilometer;
  } else {
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters;
  }
}

- (void)persistTrackingWithProfile:(nullable NSString *)profile
                    distanceFilter:(double)distanceFilter
                       stopTimeout:(double)stopTimeout
{
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  [defaults setBool:YES forKey:kRNBGTrackingKey];
  [defaults setObject:profile ?: @"balanced" forKey:kRNBGDesiredAccuracyKey];
  [defaults setDouble:distanceFilter forKey:kRNBGDistanceFilterKey];
  [defaults setDouble:stopTimeout forKey:kRNBGStopTimeoutKey];
}

- (void)clearPersistedTracking
{
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  [defaults removeObjectForKey:kRNBGTrackingKey];
  [defaults removeObjectForKey:kRNBGDesiredAccuracyKey];
  [defaults removeObjectForKey:kRNBGDistanceFilterKey];
  [defaults removeObjectForKey:kRNBGStopTimeoutKey];
}

/**
 * State restoration: if the previous process was tracking when iOS
 * terminated the app, resume the session with the persisted config.
 * This module requires main-queue setup, so it is created while the
 * bridge starts, which is what makes resume-on-relaunch work: iOS
 * relaunches the app for a significant location change (armed in start),
 * the bridge comes up, this module is created, and tracking resumes
 * before JS even asks. Resuming after a relaunch requires "Always"
 * authorization; with anything less, iOS never relaunches the app.
 */
- (void)restoreTrackingIfNeeded
{
  if (self.restored) {
    return;
  }
  self.restored = YES;
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  if (![defaults boolForKey:kRNBGTrackingKey]) {
    return;
  }
  CLAuthorizationStatus status = _locationManager.authorizationStatus;
  if (status == kCLAuthorizationStatusDenied || status == kCLAuthorizationStatusRestricted) {
    [self clearPersistedTracking];
    return;
  }
  [self applyAccuracyProfile:[defaults stringForKey:kRNBGDesiredAccuracyKey] toManager:_locationManager];
  double distanceFilter = [defaults doubleForKey:kRNBGDistanceFilterKey];
  _locationManager.distanceFilter = distanceFilter > 0 ? distanceFilter : 10;
  // Sessions persisted before stop detection shipped have no value
  // stored; the documented default (5 minutes) applies to them.
  NSNumber *stopTimeout = [defaults objectForKey:kRNBGStopTimeoutKey];
  self.stopTimeoutMinutes = stopTimeout != nil ? stopTimeout.doubleValue : 5;
  self.trackingStartedAt = [NSDate date];
  self.sessionFixCount = 0;
  self.sessionEmitCount = 0;
  self.gatePaused = NO;
  [_locationManager startUpdatingLocation];
  [_locationManager startMonitoringSignificantLocationChanges];
  _locationManager.showsBackgroundLocationIndicator = YES;
  self.tracking = YES;
  [self startMotionUpdates];
  // A relaunched session may have a sync backlog: the manager reads
  // its persisted config and uploads without JS ever asking.
  [[RNBackgroundSync sharedManager] flushIfConfigured];
}

- (NSDictionary *)dictionaryFromLocation:(CLLocation *)location
{
  BOOL isMock = NO;
  if (@available(iOS 15.0, *)) {
    isMock = location.sourceInformation.isSimulatedBySoftware;
  }
  return @{
    @"latitude" : @(location.coordinate.latitude),
    @"longitude" : @(location.coordinate.longitude),
    @"accuracy" : @(location.horizontalAccuracy),
    @"altitude" : @(location.altitude),
    @"speed" : @(location.speed),
    @"heading" : @(location.course),
    @"timestamp" : @([location.timestamp timeIntervalSince1970] * 1000),
    @"isMock" : @(isMock),
  };
}

- (void)clearPending
{
  [self.pendingTimeout invalidate];
  self.pendingTimeout = nil;
  self.pendingResolve = nil;
  self.pendingReject = nil;
}

- (void)pendingTimedOut:(NSTimer *)timer
{
  if (self.pendingReject != nil) {
    self.pendingReject(@"E_TIMEOUT", @"Position request timed out", nil);
  }
  [self clearPending];
  [self emitErrorCode:3 message:@"Position request timed out"];
}

- (void)start:(JS::NativeReactNativeBackgroundGeolocation::GeolocationConfig &)config
      resolve:(RCTPromiseResolveBlock)resolve
       reject:(RCTPromiseRejectBlock)reject
{
  self.startCount += 1;
  CLLocationManager *manager = self.locationManager;

  NSString *profile = config.desiredAccuracy();
  [self applyAccuracyProfile:profile toManager:manager];

  auto distanceFilter = config.distanceFilter();
  double filterValue = distanceFilter.has_value() ? distanceFilter.value() : 10;
  manager.distanceFilter = filterValue;

  auto stopTimeout = config.stopTimeout();
  self.stopTimeoutMinutes = stopTimeout.has_value() ? stopTimeout.value() : 5;
  self.trackingStartedAt = [NSDate date];
  self.sessionFixCount = 0;
  self.sessionEmitCount = 0;
  [self resetGate];

  [manager requestAlwaysAuthorization];
  [manager startUpdatingLocation];
  // The blue indicator is honest UX: the user can see tracking is live
  // even when the app is in the background.
  manager.showsBackgroundLocationIndicator = YES;
  // Significant-change monitoring is the relaunch net: if iOS terminates
  // the app mid-track, this is the service that wakes it again when the
  // user moves, and restoreTrackingIfNeeded resumes the session.
  [manager startMonitoringSignificantLocationChanges];
  // Geofence monitoring is independent of the tracking session, but
  // a start() is a natural point to make sure the set is current.
  [self refreshMonitoredRegions];
  [self persistTrackingWithProfile:profile
                    distanceFilter:filterValue
                       stopTimeout:self.stopTimeoutMinutes];
  self.tracking = YES;
  [self startMotionUpdates];
  [self emitDiagnostic:[NSString stringWithFormat:@"start: auth=%@ stopTimeout=%.0f min",
                                                  [self providerStateDictionary][@"authorization"],
                                                  self.stopTimeoutMinutes]];
  resolve(nil);
}

- (void)stop:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  self.stopCount += 1;
  [self.locationManager stopUpdatingLocation];
  [self.locationManager stopMonitoringSignificantLocationChanges];
  self.locationManager.showsBackgroundLocationIndicator = NO;
  [self clearPersistedTracking];
  [self emitDiagnostic:[NSString stringWithFormat:@"stop: delivered=%ld emitted=%ld",
                                                  (long)self.sessionFixCount,
                                                  (long)self.sessionEmitCount]];
  self.tracking = NO;
  [self resetGate];
  [self stopMotionUpdates];
  [self clearPending];
  resolve(nil);
}

- (void)getCurrentPosition:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  CLLocation *last = self.locationManager.location;
  if (last != nil && last.horizontalAccuracy >= 0 &&
      fabs([last.timestamp timeIntervalSinceNow]) < 60) {
    resolve([self dictionaryFromLocation:last]);
    return;
  }
  self.pendingResolve = resolve;
  self.pendingReject = reject;
  // A one-shot request must not hang forever in a tunnel or a dead zone:
  // after 10 seconds it rejects with a timeout instead.
  [self.pendingTimeout invalidate];
  self.pendingTimeout = [NSTimer scheduledTimerWithTimeInterval:10.0
                                                           target:self
                                                         selector:@selector(pendingTimedOut:)
                                                         userInfo:nil
                                                          repeats:NO];
  [self.locationManager requestLocation];
}

- (void)isTracking:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  resolve(@(self.tracking));
}

/**
 * The engine's account of itself, served over the promise channel
 * precisely because that channel is independent of the event path
 * it describes. eventChannelAttached reads the SpecBase ivar the
 * generated SpecJSI sets when it is constructed against this
 * instance: false means methods are executing on an instance no
 * event subscriber was ever bound to.
 */
- (void)getDiagnostics:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  resolve(@{
    @"eventChannelAttached" : @(_eventEmitterCallback != nullptr),
    @"startCount" : @(self.startCount),
    @"stopCount" : @(self.stopCount),
    @"errorsEmitted" : @(self.errorsEmitted),
    @"locationsEmitted" : @(self.lifetimeLocationsEmitted),
    @"tracking" : @(self.tracking),
    @"authorization" : [self providerStateDictionary][@"authorization"],
  });
}

- (void)addGeofence:(JS::NativeReactNativeBackgroundGeolocation::Geofence &)geofence
            resolve:(RCTPromiseResolveBlock)resolve
             reject:(RCTPromiseRejectBlock)reject
{
  auto notifyOnEntry = geofence.notifyOnEntry();
  auto notifyOnExit = geofence.notifyOnExit();
  auto startTrackingOnTransition = geofence.startTrackingOnTransition();
  [self registerGeofence:@{
    @"id" : geofence.id_(),
    @"latitude" : @(geofence.latitude()),
    @"longitude" : @(geofence.longitude()),
    @"radius" : @(geofence.radius()),
    @"notifyOnEntry" : @(notifyOnEntry.has_value() ? notifyOnEntry.value() : true),
    @"notifyOnExit" : @(notifyOnExit.has_value() ? notifyOnExit.value() : true),
    // Android-only (issue #25): kept so the region shape stays one
    // across platforms; iOS ignores it.
    @"startTrackingOnTransition" : @(startTrackingOnTransition.has_value()
                                         ? startTrackingOnTransition.value()
                                         : false),
  }];
  resolve(nil);
}

- (void)addGeofences:(NSArray *)geofences
             resolve:(RCTPromiseResolveBlock)resolve
              reject:(RCTPromiseRejectBlock)reject
{
  for (id entry in geofences) {
    if (![entry isKindOfClass:[NSDictionary class]]) {
      continue;
    }
    NSDictionary *region = [self normalizedGeofenceFromDictionary:(NSDictionary *)entry];
    if (region != nil) {
      [self registerGeofence:region];
    }
  }
  resolve(nil);
}

- (void)removeGeofence:(NSString *)geofenceId
               resolve:(RCTPromiseResolveBlock)resolve
                reject:(RCTPromiseRejectBlock)reject
{
  [self unregisterGeofenceId:geofenceId];
  resolve(nil);
}

- (void)removeAllGeofences:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  for (NSString *monitoredId in [self.monitoredRegionIds copy]) {
    [self stopMonitoringGeofenceId:monitoredId];
  }
  [self.geofenceRegistry removeAllObjects];
  [self.geofenceStates removeAllObjects];
  [self persistGeofences];
  resolve(nil);
}

- (void)getGeofences:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  resolve([self.geofenceRegistry copy]);
}

- (void)getPendingGeofenceEvents:(RCTPromiseResolveBlock)resolve
                          reject:(RCTPromiseRejectBlock)reject
{
  // iOS delivers region events live (including on background
  // relaunch); there is no pending store on this platform. The
  // Android OS path is the one that needs the catch-up call.
  resolve(@[]);
}

- (void)isOsGeofencingAvailable:(RCTPromiseResolveBlock)resolve
                          reject:(RCTPromiseRejectBlock)reject
{
  resolve(@([CLLocationManager isMonitoringAvailableForClass:[CLCircularRegion class]]));
}

#pragma mark - CLLocationManagerDelegate

- (void)locationManager:(CLLocationManager *)manager didUpdateLocations:(NSArray<CLLocation *> *)locations
{
  CLLocation *location = locations.lastObject;
  if (location == nil) {
    return;
  }
  if (self.tracking) {
    self.sessionFixCount += 1;
    if (self.sessionFixCount == 1) {
      [self emitDiagnostic:[NSString stringWithFormat:@"first fix delivered (accuracy %.0f m)",
                                                      location.horizontalAccuracy]];
    }
  }
  NSDictionary *fix = [self dictionaryFromLocation:location];
  if (self.pendingResolve != nil) {
    RCTPromiseResolveBlock resolve = self.pendingResolve;
    [self clearPending];
    resolve(fix);
  }
  if (self.gatePaused) {
    // Standard updates are stopped while the gate is closed, so this
    // fix arrived via significant-change monitoring: the device moved
    // a significant distance. Reopen the gate and treat it as a
    // normal fix.
    [self resetGate];
    [self.locationManager startUpdatingLocation];
  }
  if (self.tracking) {
    self.sessionEmitCount += 1;
    self.lifetimeLocationsEmitted += 1;
    [self emitOnLocation:fix];
    // Durable first, in the same breath: the sync queue records the
    // fix before anything downstream can lose it. No-op unless sync
    // was configured — the default import pays nothing for this line.
    [[RNBackgroundSync sharedManager] recordFix:fix];
    if (self.sessionEmitCount % 25 == 0) {
      [self emitDiagnostic:[NSString stringWithFormat:@"fixes: delivered=%ld emitted=%ld",
                                                      (long)self.sessionFixCount,
                                                      (long)self.sessionEmitCount]];
    }
  }
  // Every delivered fix is geofence evidence, including one that
  // arrived via significant-change monitoring or a one-shot request.
  [self evaluateGeofencesForLocation:location];
}

- (void)locationManager:(CLLocationManager *)manager didEnterRegion:(CLRegion *)region
{
  [self applyRegionCallbackForRegion:region entered:YES];
}

- (void)locationManager:(CLLocationManager *)manager didExitRegion:(CLRegion *)region
{
  [self applyRegionCallbackForRegion:region entered:NO];
}

- (void)locationManager:(CLLocationManager *)manager
    monitoringDidFailForRegion:(nullable CLRegion *)region
                     withError:(NSError *)error
{
  // Monitoring is best-effort on top of fix evaluation; a region iOS
  // refuses (e.g. beyond its monitoring distance) simply stays
  // unmonitored and keeps being evaluated from fixes.
  if (region != nil) {
    [self.monitoredRegionIds removeObject:region.identifier];
  }
}

- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error
{
  NSString *message = error.localizedDescription ?: @"Position unavailable";
  if (self.pendingReject != nil) {
    RCTPromiseRejectBlock reject = self.pendingReject;
    [self clearPending];
    reject(@"E_LOCATION", message, error);
  }
  [self emitErrorCode:2 message:message];
}

- (NSDictionary *)providerStateDictionary
{
  BOOL servicesEnabled = [CLLocationManager locationServicesEnabled];
  NSString *authorization = @"notDetermined";
  switch (self.locationManager.authorizationStatus) {
    case kCLAuthorizationStatusAuthorizedAlways:
      authorization = @"always";
      break;
    case kCLAuthorizationStatusAuthorizedWhenInUse:
      authorization = @"whenInUse";
      break;
    case kCLAuthorizationStatusDenied:
      authorization = @"denied";
      break;
    case kCLAuthorizationStatusRestricted:
      authorization = @"restricted";
      break;
    default:
      break;
  }
  return @{
    @"gpsEnabled" : @(servicesEnabled),
    @"networkEnabled" : @(servicesEnabled),
    @"authorization" : authorization,
    @"timestamp" : @([[NSDate date] timeIntervalSince1970] * 1000),
  };
}

- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager
{
  [self emitOnProviderChange:[self providerStateDictionary]];
  CLAuthorizationStatus status = manager.authorizationStatus;
  if (status != kCLAuthorizationStatusDenied && status != kCLAuthorizationStatusRestricted) {
    // A grant (or an upgrade to Always) may make region monitoring
    // possible that was not before.
    [self refreshMonitoredRegions];
  }
  if (status == kCLAuthorizationStatusDenied || status == kCLAuthorizationStatusRestricted) {
    // Permission is gone, so a persisted session can never resume.
    [self clearPersistedTracking];
    self.tracking = NO;
    [self resetGate];
    if (self.pendingReject != nil) {
      RCTPromiseRejectBlock reject = self.pendingReject;
      [self clearPending];
      reject(@"E_PERMISSION", @"Location permission not granted", nil);
    }
    [self emitErrorCode:1 message:@"Location permission not granted"];
  }
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeReactNativeBackgroundGeolocationSpecJSI>(params);
}

+ (NSString *)moduleName
{
  return @"ReactNativeBackgroundGeolocation";
}

@end
