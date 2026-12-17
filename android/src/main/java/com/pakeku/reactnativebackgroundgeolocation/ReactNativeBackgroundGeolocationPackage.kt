package com.pakeku.reactnativebackgroundgeolocation

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class ReactNativeBackgroundGeolocationPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return when (name) {
      ReactNativeBackgroundGeolocationModule.NAME -> {
        ReactNativeBackgroundGeolocationModule(reactContext)
      }
      ReactNativeBackgroundGeolocationSyncModule.NAME -> {
        ReactNativeBackgroundGeolocationSyncModule(reactContext)
      }
      else -> null
    }
  }

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      ReactNativeBackgroundGeolocationModule.NAME to ReactModuleInfo(
        name = ReactNativeBackgroundGeolocationModule.NAME,
        className = ReactNativeBackgroundGeolocationModule.NAME,
        canOverrideExistingModule = false,
        needsEagerInit = false,
        isCxxModule = false,
        isTurboModule = true
      ),
      ReactNativeBackgroundGeolocationSyncModule.NAME to ReactModuleInfo(
        name = ReactNativeBackgroundGeolocationSyncModule.NAME,
        className = ReactNativeBackgroundGeolocationSyncModule.NAME,
        canOverrideExistingModule = false,
        needsEagerInit = false,
        isCxxModule = false,
        isTurboModule = true
      )
    )
  }
}
