#!/usr/bin/env python3
"""把 app.config.json 同步到 iOS / Android 原生工程。

用法：
    python3 scripts/sync_app_config.py            # 写入
    python3 scripts/sync_app_config.py --check    # 只检查，发现不一致时退出码 1

设计原则：
- 单一事实源：app.config.json
- 幂等：重复执行结果一致
- fail loud：原生文件里找不到预期锚点时报错退出，不静默跳过
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import shutil
import sys
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
CHECK = False
CHANGED: list[str] = []
BACKUPS = ROOT / "build" / "ios" / "config-backups"

IOS_ICON = "ios/xiaoxiongApp/Images.xcassets/AppIcon.appiconset"
IOS_LAUNCH_LOGO = "ios/xiaoxiongApp/Images.xcassets/LaunchLogo.imageset"
ANDROID_RES = "android/app/src/main/res"


def die(msg: str) -> None:
    print(f"[sync] ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def log(msg: str) -> None:
    print(f"[sync] {msg}")


# ---------------------------------------------------------------------------
# 基础写文件 / 替换工具
# ---------------------------------------------------------------------------

def write_file(rel: str, data: bytes | str) -> None:
    path = ROOT / rel
    if isinstance(data, str):
        data = data.encode("utf-8")
    current = path.read_bytes() if path.exists() else None
    if current == data:
        return
    CHANGED.append(rel)
    if CHECK:
        return
    if path.exists():
        backup = BACKUPS / rel
        if not backup.exists():
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, backup)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def read_text(rel: str) -> str:
    path = ROOT / rel
    if not path.exists():
        die(f"缺少文件：{rel}")
    return path.read_text(encoding="utf-8")


def patch(rel: str, fn) -> None:
    old = read_text(rel)
    new = fn(old)
    if new != old:
        write_file(rel, new)


def sub_required(pattern: str, repl, text: str, minimum: int, label: str) -> str:
    new, count = re.subn(pattern, repl, text, flags=re.M)
    if count < minimum:
        die(f"{label}：期望至少 {minimum} 处匹配，实际 {count} 处（锚点可能已变化）")
    return new


# ---------------------------------------------------------------------------
# 配置载入
# ---------------------------------------------------------------------------

def deep_merge(base: dict, override: dict) -> dict:
    """递归合并配置：override 的值覆盖 base，嵌套字典逐层合并。"""
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = deep_merge(result[key], value)
        else:
            result[key] = value
    return result


def load_config() -> dict:
    cfg_path = ROOT / "app.config.json"
    if not cfg_path.exists():
        die("缺少 app.config.json")
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    # 环境选择：dev / test / pro，默认 pro
    env_name = os.environ.get("APP_ENV", "dev")
    environments = cfg.get("environments", {})
    if env_name not in environments:
        die(f"未知环境 APP_ENV={env_name}，可选：{', '.join(environments) or '无'}")
    cfg = deep_merge(cfg, environments[env_name])
    cfg["_env"] = env_name

    if os.environ.get("APP_ID"):
        cfg["appId"] = os.environ["APP_ID"]
    if os.environ.get("APP_DISPLAY_NAME"):
        cfg["displayName"] = os.environ["APP_DISPLAY_NAME"]
    if os.environ.get("APP_VERSION"):
        cfg["version"] = os.environ["APP_VERSION"]
    if os.environ.get("APP_BUILD_NUMBER"):
        cfg["buildNumber"] = int(os.environ["APP_BUILD_NUMBER"])
    if os.environ.get("IOS_TEAM_ID"):
        cfg.setdefault("ios", {})["teamId"] = os.environ["IOS_TEAM_ID"]

    for key in ("appId", "moduleName", "displayName", "version", "buildNumber"):
        if key not in cfg:
            die(f"app.config.json 缺少字段：{key}")
    if not cfg.get("ios", {}).get("teamId"):
        die("app.config.json 缺少 ios.teamId")
    if "branding" not in cfg:
        die("app.config.json 缺少 branding")
    return cfg


def hex_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    if len(value) != 6:
        die(f"颜色必须是 #RRGGBB：{value}")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


def xe(value) -> str:
    return html.escape(str(value), quote=True)


# ---------------------------------------------------------------------------
# 图片工具
# ---------------------------------------------------------------------------

def open_rgba(rel: str) -> Image.Image:
    path = ROOT / rel
    if not path.exists():
        die(f"缺少图片：{rel}")
    image = Image.open(path)
    image.load()
    return image.convert("RGBA")


def resize(image: Image.Image, size: tuple[int, int]) -> Image.Image:
    return image.resize(size, Image.Resampling.LANCZOS)


def png_bytes(image: Image.Image) -> bytes:
    buf = BytesIO()
    image.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def load_brand_images(cfg: dict) -> tuple[Image.Image, Image.Image]:
    branding = cfg["branding"]
    icon_rel = branding["icon"]
    splash_rel = branding["splashLogo"]
    source = "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png"

    if (ROOT / icon_rel).exists():
        icon = open_rgba(icon_rel)
    else:
        base = open_rgba(source)
        bg = Image.new("RGBA", (1024, 1024), hex_rgb(branding["backgroundColor"]) + (255,))
        art = resize(base, (860, 860))
        bg.alpha_composite(art, ((1024 - 860) // 2, (1024 - 860) // 2))
        icon = bg
        write_file(icon_rel, png_bytes(bg.convert("RGB")))
        log(f"生成占位图标：{icon_rel}")

    if (ROOT / splash_rel).exists():
        splash = open_rgba(splash_rel)
    else:
        base = open_rgba(source)
        splash = resize(base, (512, 512))
        write_file(splash_rel, png_bytes(splash))
        log(f"生成占位启动页 logo：{splash_rel}")

    return icon, splash


# ---------------------------------------------------------------------------
# iOS
# ---------------------------------------------------------------------------

def patch_pbxproj(cfg: dict) -> None:
    app_id = cfg["appId"]
    team = cfg["ios"]["teamId"]

    def transform(text: str) -> str:
        # 先清除历史注入，保证幂等
        text = re.sub(r"^\s*(DEVELOPMENT_TEAM|CODE_SIGN_STYLE) = .*;\n", "", text, flags=re.M)
        text = sub_required(
            r"(PRODUCT_BUNDLE_IDENTIFIER = )[^;]+;",
            lambda m: m.group(1) + f'"{app_id}";',
            text, 2, "PRODUCT_BUNDLE_IDENTIFIER",
        )
        text = sub_required(
            r"(PRODUCT_BUNDLE_IDENTIFIER = [^;]+;\n)",
            lambda m: (
                m.group(1)
                + f'\t\t\t\tCODE_SIGN_STYLE = Automatic;\n'
                + f'\t\t\t\tDEVELOPMENT_TEAM = {team};\n'
            ),
            text, 2, "签名设置插入点",
        )
        text = sub_required(
            r"(CURRENT_PROJECT_VERSION = )[^;]+;",
            lambda m: m.group(1) + str(cfg["buildNumber"]) + ";",
            text, 2, "CURRENT_PROJECT_VERSION",
        )
        text = sub_required(
            r"(MARKETING_VERSION = )[^;]+;",
            lambda m: m.group(1) + cfg["version"] + ";",
            text, 2, "MARKETING_VERSION",
        )
        text = sub_required(
            r"(IPHONEOS_DEPLOYMENT_TARGET = )[^;]+;",
            lambda m: m.group(1) + cfg["ios"].get("deploymentTarget", "15.1") + ";",
            text, 4, "IPHONEOS_DEPLOYMENT_TARGET",
        )
        return text

    patch("ios/xiaoxiongApp.xcodeproj/project.pbxproj", transform)


def patch_info_plist(cfg: dict) -> None:
    name = xe(cfg["displayName"])

    def transform(text: str) -> str:
        text = sub_required(
            r"(<key>CFBundleDisplayName</key>\s*\n\s*<string>)[^<]*(</string>)",
            lambda m: m.group(1) + name + m.group(2),
            text, 1, "CFBundleDisplayName",
        )
        # 麦克风权限描述：KWS 唤醒必须有，否则 iOS 拒绝录音
        # 权限描述：缺任意一项 iOS 会直接 TCC 崩溃（隐私违规）
        perms = [
            ("NSMicrophoneUsageDescription", "需要使用麦克风进行「你好小熊」语音唤醒和语音对话"),
            ("NSPhotoLibraryUsageDescription", "需要访问相册以选择应用背景图片"),
            ("NSCameraUsageDescription", "需要使用相机拍照设置应用背景"),
        ]
        for key, desc in perms:
            if key not in text:
                idx = text.rfind("</dict>")  # 只在外层 dict 前插入
                if idx >= 0:
                    text = (text[:idx]
                            + f'\t<key>{key}</key>\n'
                            + f'\t<string>{desc}</string>\n'
                            + text[idx:])
        return text

    patch("ios/xiaoxiongApp/Info.plist", transform)


def patch_scene_delegate(cfg: dict) -> None:
    module = cfg["moduleName"]

    def transform(text: str) -> str:
        return sub_required(
            r'(withModuleName: )"[^"]*"',
            lambda m: m.group(1) + f'"{module}"',
            text, 1, "SceneDelegate withModuleName",
        )

    patch("ios/xiaoxiongApp/SceneDelegate.swift", transform)


IOS_ICON_ENTRIES = [
    ("iphone", "20x20", 1, 40), ("iphone", "20x20", 2, 60),
    ("iphone", "29x29", 2, 58), ("iphone", "29x29", 3, 87),
    ("iphone", "40x40", 2, 80), ("iphone", "40x40", 3, 120),
    ("iphone", "60x60", 2, 120), ("iphone", "60x60", 3, 180),
    ("ipad", "20x20", 1, 20), ("ipad", "20x20", 2, 40),
    ("ipad", "29x29", 1, 29), ("ipad", "29x29", 2, 58),
    ("ipad", "40x40", 1, 40), ("ipad", "40x40", 2, 80),
    ("ipad", "76x76", 1, 76), ("ipad", "76x76", 2, 152),
    ("ipad", "83.5x83.5", 2, 167),
    ("ios-marketing", "1024x1024", 1, 1024),
]


def gen_ios_icons(icon: Image.Image) -> None:
    images = []
    for idiom, size, scale, px in IOS_ICON_ENTRIES:
        filename = f"icon-{idiom}-{size}-{scale}x.png"
        write_file(f"{IOS_ICON}/{filename}", png_bytes(resize(icon, (px, px))))
        images.append(
            '    {\n'
            f'      "idiom" : "{idiom}",\n'
            f'      "size" : "{size}",\n'
            f'      "scale" : "{scale}x",\n'
            f'      "filename" : "{filename}"\n'
            '    }'
        )
    contents = (
        '{\n  "images" : [\n' + ",\n".join(images) + '\n  ],\n'
        '  "info" : { "author" : "xcode", "version" : 1 }\n}\n'
    )
    write_file(f"{IOS_ICON}/Contents.json", contents)


def gen_ios_launch_logo(splash: Image.Image) -> None:
    sizes = [(1, 256), (2, 512), (3, 768)]
    images = []
    for scale, px in sizes:
        filename = f"launch-logo-{scale}x.png"
        write_file(f"{IOS_LAUNCH_LOGO}/{filename}", png_bytes(resize(splash, (px, px))))
        images.append(
            '    {\n'
            f'      "idiom" : "universal",\n'
            f'      "scale" : "{scale}x",\n'
            f'      "filename" : "{filename}"\n'
            '    }'
        )
    contents = (
        '{\n  "images" : [\n' + ",\n".join(images) + '\n  ],\n'
        '  "info" : { "author" : "xcode", "version" : 1 }\n}\n'
    )
    write_file(f"{IOS_LAUNCH_LOGO}/Contents.json", contents)


def gen_ios_launch_screen(cfg: dict) -> None:
    brand = cfg["branding"]
    r, g, b = hex_rgb(brand["backgroundColor"])
    tr, tg, tb = hex_rgb(brand["textColor"])
    bg = (
        f'red="{r / 255:.6f}" green="{g / 255:.6f}" blue="{b / 255:.6f}"'
    )
    text_color = (
        f'red="{tr / 255:.6f}" green="{tg / 255:.6f}" blue="{tb / 255:.6f}"'
    )
    title = xe(brand.get("splashTitle", cfg["displayName"]))
    subtitle = xe(brand.get("splashSubtitle", ""))

    storyboard = f'''<?xml version="1.0" encoding="UTF-8"?>
<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0" toolsVersion="22155" targetRuntime="iOS.CocoaTouch" propertyAccessControl="none" useAutolayout="YES" launchScreen="YES" useTraitCollections="YES" useSafeAreas="YES" colorMatched="YES" initialViewController="01J-lp-oVM">
    <device id="retina6_12" orientation="portrait" appearance="light"/>
    <dependencies>
        <deployment identifier="iOS"/>
        <plugIn identifier="com.apple.InterfaceBuilder.IBCocoaTouchPlugin" version="22130"/>
        <capability name="Safe area layout guides" minToolsVersion="9.0"/>
        <capability name="documents saved in the Xcode 8 format" minToolsVersion="8.0"/>
    </dependencies>
    <scenes>
        <scene sceneID="EHf-IW-A2E">
            <objects>
                <viewController id="01J-lp-oVM" sceneMemberID="viewController">
                    <view key="view" contentMode="scaleToFill" id="Ze5-6b-2t3">
                        <rect key="frame" x="0.0" y="0.0" width="393" height="852"/>
                        <autoresizingMask key="autoresizingMask" widthSizable="YES" heightSizable="YES"/>
                        <subviews>
                            <imageView clipsSubviews="YES" userInteractionEnabled="NO" contentMode="scaleAspectFit" horizontalHuggingPriority="251" verticalHuggingPriority="251" image="LaunchLogo" translatesAutoresizingMaskIntoConstraints="NO" id="LogoImg">
                                <rect key="frame" x="106.5" y="310" width="180" height="180"/>
                            </imageView>
                            <label opaque="NO" userInteractionEnabled="NO" contentMode="left" horizontalHuggingPriority="251" verticalHuggingPriority="251" text="{title}" textAlignment="center" lineBreakMode="tailTruncation" baselineAdjustment="alignBaselines" adjustsFontSizeToFit="NO" translatesAutoresizingMaskIntoConstraints="NO" id="TitleLbl">
                                <rect key="frame" x="20" y="506" width="353" height="43"/>
                                <fontDescription key="fontDescription" type="boldSystem" pointSize="32"/>
                                <color key="textColor" {text_color} alpha="1" colorSpace="custom" customColorSpace="sRGB"/>
                                <nil key="highlightedColor"/>
                            </label>
                            <label opaque="NO" userInteractionEnabled="NO" contentMode="left" horizontalHuggingPriority="251" verticalHuggingPriority="251" text="{subtitle}" textAlignment="center" lineBreakMode="tailTruncation" baselineAdjustment="alignBaselines" adjustsFontSizeToFit="NO" translatesAutoresizingMaskIntoConstraints="NO" id="SubLbl">
                                <rect key="frame" x="20" y="557" width="353" height="21"/>
                                <fontDescription key="fontDescription" type="system" pointSize="17"/>
                                <color key="textColor" {text_color} alpha="1" colorSpace="custom" customColorSpace="sRGB"/>
                                <nil key="highlightedColor"/>
                            </label>
                        </subviews>
                        <color key="backgroundColor" {bg} alpha="1" colorSpace="custom" customColorSpace="sRGB"/>
                        <constraints>
                            <constraint firstItem="LogoImg" firstAttribute="centerX" secondItem="Ze5-6b-2t3" secondAttribute="centerX" id="c1"/>
                            <constraint firstItem="LogoImg" firstAttribute="centerY" secondItem="Ze5-6b-2t3" secondAttribute="centerY" constant="-60" id="c2"/>
                            <constraint firstItem="LogoImg" firstAttribute="width" constant="180" id="c3"/>
                            <constraint firstItem="LogoImg" firstAttribute="height" constant="180" id="c4"/>
                            <constraint firstItem="TitleLbl" firstAttribute="centerX" secondItem="Ze5-6b-2t3" secondAttribute="centerX" id="c5"/>
                            <constraint firstItem="TitleLbl" firstAttribute="top" secondItem="LogoImg" secondAttribute="bottom" constant="16" id="c6"/>
                            <constraint firstItem="TitleLbl" firstAttribute="leading" relation="greaterThanOrEqual" secondItem="Ze5-6b-2t3" secondAttribute="leading" constant="20" id="c7"/>
                            <constraint firstItem="TitleLbl" firstAttribute="trailing" relation="lessThanOrEqual" secondItem="Ze5-6b-2t3" secondAttribute="trailing" constant="-20" id="c8"/>
                            <constraint firstItem="SubLbl" firstAttribute="centerX" secondItem="Ze5-6b-2t3" secondAttribute="centerX" id="c9"/>
                            <constraint firstItem="SubLbl" firstAttribute="top" secondItem="TitleLbl" secondAttribute="bottom" constant="8" id="c10"/>
                            <constraint firstItem="SubLbl" firstAttribute="leading" relation="greaterThanOrEqual" secondItem="Ze5-6b-2t3" secondAttribute="leading" constant="20" id="c11"/>
                            <constraint firstItem="SubLbl" firstAttribute="trailing" relation="lessThanOrEqual" secondItem="Ze5-6b-2t3" secondAttribute="trailing" constant="-20" id="c12"/>
                        </constraints>
                        <viewLayoutGuide key="safeArea" id="Bcu-3y-fUS"/>
                    </view>
                </viewController>
                <placeholder placeholderIdentifier="IBFirstResponder" id="iYj-Kq-Ea1" userLabel="First Responder" sceneMemberID="firstResponder"/>
            </objects>
            <point key="canvasLocation" x="52.173913043478265" y="375"/>
        </scene>
    </scenes>
    <resources>
        <image name="LaunchLogo" width="512" height="512"/>
    </resources>
</document>
'''
    write_file("ios/xiaoxiongApp/LaunchScreen.storyboard", storyboard)


# ---------------------------------------------------------------------------
# Android
# ---------------------------------------------------------------------------

def patch_android_build_gradle(cfg: dict) -> None:
    app_id = cfg["appId"]

    def transform(text: str) -> str:
        text = sub_required(
            r'(\n\s*applicationId )"[^"]*"',
            lambda m: m.group(1) + f'"{app_id}"',
            text, 1, "applicationId",
        )
        text = sub_required(
            r'(\n\s*versionCode )\d+',
            lambda m: m.group(1) + str(cfg["buildNumber"]),
            text, 1, "versionCode",
        )
        text = sub_required(
            r'(\n\s*versionName )"[^"]*"',
            lambda m: m.group(1) + f'"{cfg["version"]}"',
            text, 1, "versionName",
        )
        return text

    patch("android/app/build.gradle", transform)


def patch_android_strings(cfg: dict) -> None:
    name = xe(cfg["displayName"])

    def transform(text: str) -> str:
        return sub_required(
            r'(<string name="app_name">)[^<]*(</string>)',
            lambda m: m.group(1) + name + m.group(2),
            text, 1, "app_name",
        )

    patch(f"{ANDROID_RES}/values/strings.xml", transform)


def patch_android_manifest() -> None:
    def transform(text: str) -> str:
        text = text.replace('        android:theme="@style/SplashTheme"\n', "")
        # OAuth 回调 scheme 按环境隔离：三环境同机共存时回调不串台
        env_name = os.environ.get("APP_ENV", "dev")
        scheme = {"dev": "xiaoxiongapp-dev", "test": "xiaoxiongapp-test"}.get(env_name, "xiaoxiongapp")
        text = re.sub(
            r'(<data android:scheme=")[^"]+(" android:host="oauth" />)',
            lambda m: m.group(1) + scheme + m.group(2),
            text,
        )
        text = re.sub(
            r'(<!-- OAuth2 授权回调：)[^ ]+(://oauth/callback -->)',
            lambda m: m.group(1) + scheme + m.group(2),
            text,
        )
        return sub_required(
            r'(      <activity\n        android:name="\.MainActivity"\n)',
            lambda m: m.group(1) + '        android:theme="@style/SplashTheme"\n',
            text, 1, "MainActivity theme",
        )

    patch("android/app/src/main/AndroidManifest.xml", transform)


def patch_android_styles(cfg: dict) -> None:
    def transform(text: str) -> str:
        text = re.sub(
            r'\n\s*<style name="SplashTheme".*?</style>\n', "\n", text, flags=re.S
        )
        block = (
            '\n    <style name="SplashTheme" parent="AppTheme">\n'
            '        <item name="android:windowBackground">@drawable/splash_background</item>\n'
            '    </style>\n'
        )
        return sub_required(
            r"(\n</resources>)", lambda m: block + m.group(1), text, 1, "styles.xml 结束标签"
        )

    patch(f"{ANDROID_RES}/values/styles.xml", transform)


def patch_main_activity(cfg: dict) -> None:
    module = cfg["moduleName"]

    def transform(text: str) -> str:
        # 模块名
        text = sub_required(
            r'(getMainComponentName\(\): String = )"[^"]*"',
            lambda m: m.group(1) + f'"{module}"',
            text, 1, "getMainComponentName",
        )
        # 保证 import
        if "import android.os.Bundle" not in text:
            text = sub_required(
                r"(package com\.xiaoxiongapp\n\n)",
                lambda m: m.group(1) + "import android.os.Bundle\n\n",
                text, 1, "package 声明",
            )
        # onCreate：先删除后插入，保证幂等
        text = re.sub(
            r"  override fun onCreate\(savedInstanceState: Bundle\?\) \{\n"
            r"    setTheme\(R\.style\.AppTheme\)\n"
            r"    super\.onCreate\(savedInstanceState\)\n"
            r"  \}\n\n",
            "",
            text,
        )
        if "override fun onCreate" not in text:
            onCreate = (
                "  override fun onCreate(savedInstanceState: Bundle?) {\n"
                "    setTheme(R.style.AppTheme)\n"
                "    super.onCreate(savedInstanceState)\n"
                "  }\n\n"
            )
            text = sub_required(
                r"(  /\*\*\n   \* Returns the name of the main component)",
                lambda m: onCreate + m.group(1),
                text, 1, "MainActivity 插入点",
            )
        return text

    patch("android/app/src/main/java/com/xiaoxiongapp/MainActivity.kt", transform)


def gen_android_icons(icon: Image.Image) -> None:
    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for density, px in densities.items():
        art = resize(icon, (px, px))
        write_file(f"{ANDROID_RES}/mipmap-{density}/ic_launcher.png", png_bytes(art))
        rounded = art.copy()
        mask = Image.new("L", (px, px), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, px - 1, px - 1), fill=255)
        rounded.putalpha(mask)
        write_file(
            f"{ANDROID_RES}/mipmap-{density}/ic_launcher_round.png",
            png_bytes(rounded),
        )


def gen_android_splash(cfg: dict, splash: Image.Image) -> None:
    brand = cfg["branding"]
    width, height = 1080, 1920
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)

    logo_size = 360
    logo_top = int(height * 0.30)
    canvas.alpha_composite(
        resize(splash, (logo_size, logo_size)),
        ((width - logo_size) // 2, logo_top),
    )

    color = hex_rgb(brand["textColor"]) + (255,)
    font_path = "/System/Library/Fonts/STHeiti Medium.ttc"
    title_font = ImageFont.truetype(font_path, 72)
    title = str(brand.get("splashTitle", cfg["displayName"]))
    bbox = draw.textbbox((0, 0), title, font=title_font)
    draw.text(
        ((width - (bbox[2] - bbox[0])) / 2, logo_top + logo_size + 72),
        title,
        font=title_font,
        fill=color,
    )
    subtitle = str(brand.get("splashSubtitle", ""))
    if subtitle:
        sub_font = ImageFont.truetype(font_path, 44)
        bbox = draw.textbbox((0, 0), subtitle, font=sub_font)
        draw.text(
            ((width - (bbox[2] - bbox[0])) / 2, logo_top + logo_size + 176),
            subtitle,
            font=sub_font,
            fill=color,
        )

    write_file(f"{ANDROID_RES}/drawable-nodpi/splash_art.png", png_bytes(canvas))

    r, g, b = hex_rgb(brand["backgroundColor"])
    drawable = f'''<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape android:shape="rectangle">
            <solid android:color="#{r:02X}{g:02X}{b:02X}" />
        </shape>
    </item>
    <item>
        <bitmap android:src="@drawable/splash_art" android:gravity="center" />
    </item>
</layer-list>
'''
    write_file(f"{ANDROID_RES}/drawable/splash_background.xml", drawable)


# ---------------------------------------------------------------------------
# app.json（RN 运行时读取）
# ---------------------------------------------------------------------------

def gen_app_json(cfg: dict) -> None:
    data = {
        "name": cfg["moduleName"],
        "displayName": cfg["displayName"],
        "apiBaseUrl": cfg.get("apiBaseUrl", ""),  # 当前环境的 API 地址，RN 运行时读取
        "env": os.environ.get("APP_ENV", "dev"),  # 当前环境 dev/test/pro，RN 运行时读取用于显示
    }
    write_file("app.json", json.dumps(data, ensure_ascii=False, indent=2) + "\n")


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------

def main() -> None:
    global CHECK
    parser = argparse.ArgumentParser(description="同步统一配置到 iOS / Android")
    parser.add_argument("--check", action="store_true", help="只检查是否一致")
    args = parser.parse_args()
    CHECK = args.check

    cfg = load_config()
    icon, splash = load_brand_images(cfg)

    gen_app_json(cfg)

    patch_pbxproj(cfg)
    patch_info_plist(cfg)
    patch_scene_delegate(cfg)
    gen_ios_icons(icon)
    gen_ios_launch_logo(splash)
    gen_ios_launch_screen(cfg)

    patch_android_build_gradle(cfg)
    patch_android_strings(cfg)
    patch_android_manifest()
    patch_android_styles(cfg)
    patch_main_activity(cfg)
    gen_android_icons(icon)
    gen_android_splash(cfg, splash)

    if CHANGED:
        if CHECK:
            print("[sync] 以下文件与配置不一致：")
            for rel in CHANGED:
                print(f"  - {rel}")
            sys.exit(1)
        log(f"已同步 {len(CHANGED)} 个文件：")
        for rel in CHANGED:
            print(f"  - {rel}")
    else:
        log("配置已是最新，无需改动")


if __name__ == "__main__":
    main()
