package com.xiaoxiongapp

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import expo.modules.ExpoModulesPackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Expo 模块靠 ExpoModulesPackage 注册（ExpoModulesPackageList 反射加载），
          // RN 的 autolinking 不会生成它，必须手动加入，否则 JS 侧 requireNativeModule('ExpoSpeech') 找不到
          add(ExpoModulesPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
  }
}
