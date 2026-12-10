# Warden — Study Mode

Warden is a mobile-first, local-first study accountability PWA with a minimal Android native companion integration.

## Key Capabilities

### Web / PWA Layer
- **Mobile-first UI & Installable PWA**: Bottom tab navigation (`Study`, `Routine`, `History`, `Guard`), dedicated mobile study screen, dark/light themes, Screen Wake Lock integration (`wakelock.js`), and offline app shell caching (`sw.js`, `manifest.webmanifest`).
- **Validated 9-State Session Engine** (`sessionEngine.js`): `IDLE`, `CONFIGURING`, `READY`, `ACTIVE`, `CHECKPOINT_REQUIRED`, `PAUSED`, `INTERRUPTED`, `COMPLETED`, `ABANDONED`, with timestamp-based countdown math, reload recovery, duplicate-completion prevention, and chronological event logging.
- **Declared Video & Playlist Lock** (`mediaResource.js`): Validates YouTube video, Shorts, Live, Embed, and Playlist URLs plus local video files; presents a confirmation step before locking; hides setup/browsing controls during active blocks; detects player video drift and URL replacement attempts.
- **Leave Detection, Strikes & Penalties** (`accountability.js`): Monitors `visibilitychange`, `pagehide`, `blur`, and `focus` with configurable grace periods, cooldowns, iframe-focus protection, and repeated-interruption escalation.
- **Random Learning Checkpoints** (`checkpoints.js`): Pauses YouTube or local playback, prompts from user-created or built-in active-recall questions (including optional `Question | expected keyword` checking), supports reporting incorrect questions, and blocks completion while checkpoints remain unanswered.
- **Offline Study Mode & Local Playback**: Cached PWA shell + local video player controls (`-10s`, `Play / Pause`, `+10s`) + honest guide for official YouTube app offline viewing.
- **Analytics & Privacy** (`analytics.js`, `security.js`): Computes strictly verified metrics from local session history, supports JSON export and complete local data deletion, and never requests or stores device PINs.

### Native Android Companion Layer (`android-companion/`)
- Includes a minimal Kotlin/WebView companion skeleton (`MainActivity.kt`, `UsageConsentManager.kt`, `ForegroundMonitorService.kt`, `AndroidManifest.xml`, `build.gradle.kts`) paired with `androidBridge.js`.
- Clearly separates browser-only monitoring from native `UsageStatsManager` monitoring, requires explicit user consent, and degrades gracefully if permissions are denied, revoked, or battery-restricted.

## Running Locally
Serve the root folder over `localhost` or HTTPS (required for Service Worker & PWA install):

```bash
python -m http.server 8080
```

Then open `http://localhost:8080/index.html`.

## Running Tests
Requires Node.js 20+:

```bash
node --test tests/phase1.test.mjs tests/phase2.test.mjs tests/phase3.test.mjs tests/phase4.test.mjs tests/phase5.test.mjs tests/phase6.test.mjs tests/phase7.test.mjs tests/phase8.test.mjs
```

## Platform Limitations
- Standard web browsers cannot lock other Android apps, enable Android Screen Pinning/Focus Mode automatically, read `UsageStatsManager`, or inspect YouTube Premium offline downloads.
- External playback inside the official YouTube mobile app cannot be verified by Warden.
- The `android-companion/` Kotlin project requires Android Studio / Android SDK to build and run on an Android device.
