#import "ReactNativeBackgroundGeolocation.h"
#import <CoreLocation/CoreLocation.h>

// Persisted tracking intent, so a session can resume if iOS terminates
// the app mid-track and later relaunches it (see restoreTrackingIfNeeded).
static NSString *const kRNBGTrackingKey = @"RNBG.tracking";
static NSString *const kRNBGDesiredAccuracyKey = @"RNBG.desiredAccuracy";
static NSString *const kRNBGDistanceFilterKey = @"RNBG.distanceFilter";

@interface ReactNativeBackgroundGeolocation () <CLLocationManagerDelegate>
@property (nonatomic, strong) CLLocationManager *locationManager;
@property (nonatomic, assign) BOOL tracking;
@property (nonatomic, assign) BOOL restored;
@property (nonatomic, copy, nullable) RCTPromiseResolveBlock pendingResolve;
@property (nonatomic, copy, nullable) RCTPromiseRejectBlock pendingReject;
@end

@implementation ReactNativeBackgroundGeolocation

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

- (CLLocationManager *)locationManager
{
  if (!_locationManager) {
    _locationManager = [CLLocationManager new];
    _locationManager.delegate = self;
    _locationManager.allowsBackgroundLocationUpdates = YES;
    _locationManager.pausesLocationUpdatesAutomatically = NO;
    [self restoreTrackingIfNeeded];
  }
  return _locationManager;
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

- (void)persistTrackingWithProfile:(nullable NSString *)profile distanceFilter:(double)distanceFilter
{
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  [defaults setBool:YES forKey:kRNBGTrackingKey];
  [defaults setObject:profile ?: @"balanced" forKey:kRNBGDesiredAccuracyKey];
  [defaults setDouble:distanceFilter forKey:kRNBGDistanceFilterKey];
}

- (void)clearPersistedTracking
{
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  [defaults removeObjectForKey:kRNBGTrackingKey];
  [defaults removeObjectForKey:kRNBGDesiredAccuracyKey];
  [defaults removeObjectForKey:kRNBGDistanceFilterKey];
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
  [_locationManager startUpdatingLocation];
  [_locationManager startMonitoringSignificantLocationChanges];
  self.tracking = YES;
}

- (NSDictionary *)dictionaryFromLocation:(CLLocation *)location
{
  return @{
    @"latitude" : @(location.coordinate.latitude),
    @"longitude" : @(location.coordinate.longitude),
    @"accuracy" : @(location.horizontalAccuracy),
    @"altitude" : @(location.altitude),
    @"speed" : @(location.speed),
    @"heading" : @(location.course),
    @"timestamp" : @([location.timestamp timeIntervalSince1970] * 1000),
  };
}

- (void)start:(JS::NativeReactNativeBackgroundGeolocation::GeolocationConfig &)config
      resolve:(RCTPromiseResolveBlock)resolve
       reject:(RCTPromiseRejectBlock)reject
{
  CLLocationManager *manager = self.locationManager;

  NSString *profile = config.desiredAccuracy();
  [self applyAccuracyProfile:profile toManager:manager];

  auto distanceFilter = config.distanceFilter();
  double filterValue = distanceFilter.has_value() ? distanceFilter.value() : 10;
  manager.distanceFilter = filterValue;

  [manager requestAlwaysAuthorization];
  [manager startUpdatingLocation];
  // Significant-change monitoring is the relaunch net: if iOS terminates
  // the app mid-track, this is the service that wakes it again when the
  // user moves, and restoreTrackingIfNeeded resumes the session.
  [manager startMonitoringSignificantLocationChanges];
  [self persistTrackingWithProfile:profile distanceFilter:filterValue];
  self.tracking = YES;
  resolve(nil);
}

- (void)stop:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [self.locationManager stopUpdatingLocation];
  [self.locationManager stopMonitoringSignificantLocationChanges];
  [self clearPersistedTracking];
  self.tracking = NO;
  self.pendingResolve = nil;
  self.pendingReject = nil;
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
  [self.locationManager requestLocation];
}

- (void)isTracking:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  resolve(@(self.tracking));
}

#pragma mark - CLLocationManagerDelegate

- (void)locationManager:(CLLocationManager *)manager didUpdateLocations:(NSArray<CLLocation *> *)locations
{
  CLLocation *location = locations.lastObject;
  if (location == nil) {
    return;
  }
  NSDictionary *fix = [self dictionaryFromLocation:location];
  if (self.pendingResolve != nil) {
    self.pendingResolve(fix);
    self.pendingResolve = nil;
    self.pendingReject = nil;
  }
  if (self.tracking) {
    [self emitOnLocation:fix];
  }
}

- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error
{
  NSString *message = error.localizedDescription ?: @"Position unavailable";
  if (self.pendingReject != nil) {
    self.pendingReject(@"E_LOCATION", message, error);
    self.pendingResolve = nil;
    self.pendingReject = nil;
  }
  [self emitOnError:@{@"code" : @(2), @"message" : message}];
}

- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager
{
  CLAuthorizationStatus status = manager.authorizationStatus;
  if (status == kCLAuthorizationStatusDenied || status == kCLAuthorizationStatusRestricted) {
    // Permission is gone, so a persisted session can never resume.
    [self clearPersistedTracking];
    self.tracking = NO;
    if (self.pendingReject != nil) {
      self.pendingReject(@"E_PERMISSION", @"Location permission not granted", nil);
      self.pendingResolve = nil;
      self.pendingReject = nil;
    }
    [self emitOnError:@{@"code" : @(1), @"message" : @"Location permission not granted"}];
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
