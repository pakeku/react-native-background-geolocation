#import "ReactNativeBackgroundGeolocation.h"
#import <CoreLocation/CoreLocation.h>

@interface ReactNativeBackgroundGeolocation () <CLLocationManagerDelegate>
@property (nonatomic, strong) CLLocationManager *locationManager;
@property (nonatomic, assign) BOOL tracking;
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
  }
  return _locationManager;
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
  if ([profile isEqualToString:@"high"]) {
    manager.desiredAccuracy = kCLLocationAccuracyBest;
  } else if ([profile isEqualToString:@"low"]) {
    manager.desiredAccuracy = kCLLocationAccuracyKilometer;
  } else {
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters;
  }

  auto distanceFilter = config.distanceFilter();
  manager.distanceFilter = distanceFilter.has_value() ? distanceFilter.value() : 10;

  [manager requestAlwaysAuthorization];
  [manager startUpdatingLocation];
  self.tracking = YES;
  resolve(nil);
}

- (void)stop:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [self.locationManager stopUpdatingLocation];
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
