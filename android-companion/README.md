# Warden Native Android Companion

This Gradle/Kotlin Android project wraps the Warden PWA offline via `WebViewAssetLoader` (`https://appassets.androidplatform.net/assets/index.html`) and adds consent-based Android capabilities that web browsers cannot perform natively.

## Project Structure
- `app/src/main/AndroidManifest.xml` — Declares `PACKAGE_USAGE_STATS` (requires manual user grant), `FOREGROUND_SERVICE_DATA_SYNC`, and `MainActivity`.
- `app/src/main/java/com/warden/companion/MainActivity.kt` — Hosts the bundled PWA and exposes `WardenAndroidNative` (`@JavascriptInterface`).
- `app/src/main/java/com/warden/companion/UsageConsentManager.kt` — Checks Usage Access (`AppOpsManager`) and battery optimization state.
- `app/src/main/java/com/warden/companion/ForegroundMonitorService.kt` — Consent-based `UsageStatsManager` + `KeyguardManager` monitor emitting minimal sanitized interruption events (`foreground-app-switch`, `screen-locked`, `usage-permission-revoked`).
- `app/src/main/assets/` — Bundled Warden PWA assets (updated via `./sync-web-assets.ps1`).

## Building an APK
1. Install **Android Studio** (JDK 17 + Android SDK 34).
2. Open `android-companion/` in Android Studio.
3. Run **Build -> Build Bundle(s) / APK(s) -> Build APK(s)** (or `gradle assembleDebug`).
4. Install `app/build/outputs/apk/debug/app-debug.apk` onto your Android device.

## Privacy Boundaries
- Never requests or stores device PINs.
- Emits only `{ token, eventType, appCategory, at }` — never screen contents, browsing URLs, or keystrokes.
- Falls back cleanly to browser-level monitoring if Usage Access is denied, revoked, or battery-restricted.
