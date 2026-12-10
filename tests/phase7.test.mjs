import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const androidBridge = require(path.join(rootDir, 'androidBridge.js'));

test('Android setup guides cover Screen Pinning, Focus Mode, Family Link, and Accountability Partner', () => {
  const ids = androidBridge.ANDROID_SETUP_GUIDES.map((g) => g.id);
  assert.deepEqual(ids, ['screen_pinning', 'focus_mode', 'family_link', 'accountability_partner']);
});

test('AndroidBridge clearly separates browser-only mode from native companion and handles permission states', () => {
  // 1. Standard browser without native companion
  const browserBridge = androidBridge.createAndroidBridge({ win: {} });
  const browserStatus = browserBridge.queryStatus();
  assert.equal(browserStatus.nativeAvailable, false);
  assert.equal(browserStatus.mode, 'browser-only');
  assert.equal(browserStatus.usageAccessGranted, false);
  assert.equal(browserBridge.requestUsageAccessSettings().opened, false);

  // 2. Native companion present: consent required -> permission denied -> granted -> revoked
  let mockPermission = { granted: false, revoked: false, backgroundRestricted: false };
  let openedSettings = 0;
  const receivedEvents = [];
  const bridge = androidBridge.createAndroidBridge({
    win: {
      WardenAndroidNative: {
        getUsageAccessState: () => mockPermission,
        openUsageAccessSettings: () => { openedSettings += 1; },
        startSessionMonitoring() {},
        stopSessionMonitoring() {}
      }
    },
    consentGranted: false,
    onNativeEvent: (ev) => receivedEvents.push(ev)
  });

  assert.equal(bridge.queryStatus().state, androidBridge.NATIVE_STATES.CONSENT_REQUIRED);
  assert.equal(bridge.requestUsageAccessSettings().opened, false);

  bridge.setConsent(true);
  assert.equal(bridge.queryStatus().state, androidBridge.NATIVE_STATES.PERMISSION_DENIED);
  assert.equal(bridge.requestUsageAccessSettings().opened, true);
  assert.equal(openedSettings, 1);

  mockPermission = { granted: true, revoked: false, backgroundRestricted: true };
  assert.equal(bridge.queryStatus().state, androidBridge.NATIVE_STATES.BACKGROUND_RESTRICTED);

  mockPermission = { granted: true, revoked: false, backgroundRestricted: false };
  const startRes = bridge.startSessionMonitoring('sess-1');
  assert.equal(startRes.started, true);
  assert.ok(startRes.token);

  // Token mismatch rejected
  assert.equal(bridge.handleIncomingNativePayload({ token: 'bad', eventType: 'foreground-app-switch' }).accepted, false);

  // Valid foreground switch accepted
  const accepted = bridge.handleIncomingNativePayload({
    token: startRes.token,
    eventType: 'foreground-app-switch',
    appCategory: 'social'
  });
  assert.equal(accepted.accepted, true);
  assert.equal(receivedEvents.length, 1);
  assert.equal(receivedEvents[0].source, 'android-native');

  // Revocation handled cleanly
  mockPermission = { granted: false, revoked: true, backgroundRestricted: false };
  bridge.handleIncomingNativePayload({ token: startRes.token, eventType: 'usage-permission-revoked' });
  assert.equal(bridge.getLastStatus().state, androidBridge.NATIVE_STATES.PERMISSION_REVOKED);
});

test('Minimal Android companion Kotlin and Manifest files exist with explicit consent & UsageStats declarations', () => {
  const mainDir = path.join(rootDir, 'android-companion', 'app', 'src', 'main');
  const pkgDir = path.join(mainDir, 'java', 'com', 'warden', 'companion');
  const manifest = fs.readFileSync(path.join(mainDir, 'AndroidManifest.xml'), 'utf8');
  const consentKt = fs.readFileSync(path.join(pkgDir, 'UsageConsentManager.kt'), 'utf8');
  const serviceKt = fs.readFileSync(path.join(pkgDir, 'ForegroundMonitorService.kt'), 'utf8');
  const mainKt = fs.readFileSync(path.join(pkgDir, 'MainActivity.kt'), 'utf8');
  const gradle = fs.readFileSync(path.join(rootDir, 'android-companion', 'app', 'build.gradle.kts'), 'utf8');
  assert.match(manifest, /android\.permission\.PACKAGE_USAGE_STATS/);
  assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
  assert.ok(fs.existsSync(path.join(mainDir, 'res', 'mipmap-xxxhdpi', 'ic_launcher.png')), 'Android launcher icon must exist');
  assert.match(consentKt, /ACTION_USAGE_ACCESS_SETTINGS/);
  assert.match(serviceKt, /UsageStatsManager/);
  assert.match(mainKt, /addJavascriptInterface\(WardenBridge\(\), "WardenAndroidNative"\)/);
  assert.match(mainKt, /WebViewAssetLoader/);
  assert.match(gradle, /com\.warden\.companion/);
  assert.ok(fs.existsSync(path.join(mainDir, 'assets', 'index.html')), 'Bundled offline PWA assets must exist in Android assets/');
  assert.ok(fs.existsSync(path.join(mainDir, 'assets', 'app.js')), 'Bundled app.js must exist in Android assets/');
});
