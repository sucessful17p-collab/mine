import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const media = require(path.join(rootDir, 'mediaResource.js'));
const engine = require(path.join(rootDir, 'sessionEngine.js'));
const wakelockMod = require(path.join(rootDir, 'wakelock.js'));
const pwaMod = require(path.join(rootDir, 'pwa.js'));
const accountability = require(path.join(rootDir, 'accountability.js'));
const checkpointsMod = require(path.join(rootDir, 'checkpoints.js'));
const androidMod = require(path.join(rootDir, 'androidBridge.js'));
const analyticsMod = require(path.join(rootDir, 'analytics.js'));
const securityMod = require(path.join(rootDir, 'security.js'));
const { initBrowserApp } = require(path.join(rootDir, 'app.js'));

test('Offline SW caches all app modules and HTML includes honest YouTube offline guide', () => {
  const swText = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

  for (const mod of ['accountability.js', 'checkpoints.js', 'androidBridge.js', 'analytics.js', 'security.js']) {
    assert.ok(swText.includes(mod), `sw.js must cache ${mod} for offline mode`);
    assert.ok(fs.existsSync(path.join(rootDir, mod)));
  }
  assert.match(html, /cannot access YouTube Premium/i);
  assert.match(html, /does not mark external YouTube app playback as verified/i);
});

test('Service worker install, activate cache cleanup, and offline fetch fallbacks behave accurately', async () => {
  const swText = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  const swListeners = {};
  const cacheStore = new Map([
    ['warden-shell-v2', new Map([['./index.html', 'stale']])]
  ]);
  let skipWaitingCalled = false;
  let claimed = false;

  const sandbox = {
    URL,
    Response,
    fetch: async () => { throw new Error('Network offline'); },
    caches: {
      async open(name) {
        if (!cacheStore.has(name)) cacheStore.set(name, new Map());
        const map = cacheStore.get(name);
        return {
          async addAll(urls) {
            for (const u of urls) map.set(u, new Response('cached:' + u, { status: 200 }));
          },
          async put(req, res) {
            const key = typeof req === 'string' ? req : req.url;
            map.set(key, res);
          }
        };
      },
      async keys() { return Array.from(cacheStore.keys()); },
      async delete(k) { return cacheStore.delete(k); },
      async match(req) {
        const key = typeof req === 'string' ? req : req.url;
        for (const map of cacheStore.values()) {
          if (map.has(key)) return map.get(key);
          const rel = key.replace('https://warden.local/', './');
          if (map.has(rel)) return map.get(rel);
        }
        return undefined;
      }
    },
    self: {
      location: { origin: 'https://warden.local' },
      clients: { async claim() { claimed = true; } },
      skipWaiting: async () => { skipWaitingCalled = true; },
      addEventListener(type, fn) { swListeners[type] = fn; }
    }
  };

  vm.runInNewContext(swText, sandbox);

  // Install
  let installPromise;
  swListeners.install({ waitUntil(p) { installPromise = p; } });
  await installPromise;
  assert.equal(skipWaitingCalled, true);

  // Activate deletes old cache
  let activatePromise;
  swListeners.activate({ waitUntil(p) { activatePromise = p; } });
  await activatePromise;
  assert.equal(claimed, true);
  assert.equal(cacheStore.has('warden-shell-v2'), false);
  assert.equal(cacheStore.has('warden-shell-v6'), true);

  // Cross-origin request is ignored
  let crossResponded = false;
  swListeners.fetch({
    request: { method: 'GET', url: 'https://www.youtube.com/iframe_api', mode: 'no-cors' },
    respondWith() { crossResponded = true; }
  });
  assert.equal(crossResponded, false);

  // Offline navigation falls back to cached ./index.html
  let navPromise;
  swListeners.fetch({
    request: { method: 'GET', url: 'https://warden.local/index.html', mode: 'navigate' },
    respondWith(p) { navPromise = p; }
  });
  const navRes = await navPromise;
  assert.equal(await navRes.text(), 'cached:./index.html');

  // Offline same-origin asset returns cached response
  let assetPromise;
  swListeners.fetch({
    request: { method: 'GET', url: 'https://warden.local/app.js', mode: 'cors' },
    respondWith(p) { assetPromise = p; }
  });
  const assetRes = await assetPromise;
  assert.equal(await assetRes.text(), 'cached:./app.js');
});

test('Offline local video study workflow runs timer, local playback, error handling, and checkpoints offline', () => {
  function makeEl(tag = 'div') {
    const attrs = {};
    const classes = new Set();
    const listeners = {};
    return {
      tagName: tag.toUpperCase(),
      value: '',
      textContent: '',
      innerHTML: '',
      src: '',
      currentTime: 0,
      duration: 120,
      paused: true,
      checked: true,
      disabled: false,
      hidden: false,
      files: [],
      style: {},
      children: [],
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); }
          else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains(c) { return classes.has(c); }
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k] ?? null; },
      addEventListener(t, fn) { (listeners[t] ||= []).push(fn); },
      emit(t) { (listeners[t] || []).forEach((fn) => fn()); },
      append(child) { this.children.push(child); },
      appendChild(child) { this.children.push(child); return child; },
      load() {},
      pause() { this.paused = true; },
      play() { this.paused = false; return Promise.resolve(); },
      removeAttribute() {},
      scrollIntoView() {},
      click() { if (typeof this.onclick === 'function') this.onclick(); }
    };
  }

  const ids = [
    'netBadge', 'themeToggle', 'install', 'installBanner', 'installBannerText',
    'installBannerBtn', 'installDismiss', 'updateBanner', 'applyUpdate', 'dashTasks',
    'dashMins', 'dashPwa', 'dashJump', 'routine', 'analyse', 'clear', 'tasks', 'plan',
    'pwaStatusText', 'offlineModeNotice', 'studyCard', 'setupStateTag', 'strikes',
    'lastOutcome', 'setupFields', 'duration', 'localFile', 'frequency',
    'checkpointsEnabled', 'questionBank', 'graceSeconds', 'penaltyMinutes',
    'escalationThreshold', 'escalationPenaltyMinutes', 'resourceSetup', 'video',
    'previewResource', 'resourcePreview', 'resourcePreviewCard', 'previewThumb',
    'previewKind', 'previewMeta', 'lock', 'open', 'confirmPanel', 'confirmSummary',
    'confirmStart', 'confirmCancel', 'locked', 'active', 'current', 'sessionBadge',
    'player', 'localPlayer', 'localControls', 'localRewind', 'localPlayPause',
    'localForward', 'playlistControls', 'prevPlaylistItem', 'nextPlaylistItem',
    'reattachLocalRow', 'reattachLocal', 'playState', 'videoProgress', 'wakeStatus',
    'playerErrorNotice', 'timer', 'timerMeta', 'progress', 'pause', 'done', 'awake',
    'graceNotice', 'strikeBanner', 'checkpoint', 'question', 'answer',
    'checkpointFeedback', 'submitAnswer', 'reportQuestion', 'strikeCountSummary',
    'strikeHistory', 'checkpointCountSummary', 'checkpointHistory', 'eventCount',
    'sessionLog', 'history', 'statCompleted', 'statTime', 'statRate', 'statCheckpoints',
    'statStrikes', 'statPenalty', 'analyticsResources', 'exportData', 'deleteAllData',
    'chatlog', 'chat', 'send', 'monitoringModeLabel', 'nativePermissionMsg',
    'nativeConsent', 'openUsageSettings', 'androidChecklist'
  ];
  const elements = new Map(ids.map((id) => [id, makeEl()]));
  elements.get('duration').value = '15';
  elements.get('frequency').value = '5';
  elements.get('localFile').files = [{ name: 'offline-lecture.mp4', type: 'video/mp4', size: 2_000_000 }];

  const store = { 'warden-v2': JSON.stringify({ routine: 'Offline video study — 15' }) };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevLS = globalThis.localStorage;
  const prevUrl = globalThis.URL;

  globalThis.localStorage = {
    getItem(k) { return store[k] ?? null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: false, userAgent: 'Mozilla/5.0 (Linux; Android 14)' }
  });
  globalThis.window = {
    isSecureContext: true,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {}
  };
  globalThis.URL = class extends prevUrl {
    static createObjectURL() { return 'blob:offline-lecture'; }
    static revokeObjectURL() {}
  };
  globalThis.WardenSessionEngine = engine;
  globalThis.WardenMediaResource = media;
  globalThis.WardenWakeLock = wakelockMod;
  globalThis.WardenPWA = pwaMod;
  globalThis.WardenAccountability = accountability;
  globalThis.WardenCheckpoints = checkpointsMod;
  globalThis.WardenAndroidBridge = androidMod;
  globalThis.WardenAnalytics = analyticsMod;
  globalThis.WardenSecurity = securityMod;
  globalThis.document = {
    readyState: 'complete',
    visibilityState: 'visible',
    hidden: false,
    documentElement: makeEl('html'),
    body: makeEl('body'),
    head: makeEl('head'),
    hasFocus: () => true,
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => (sel.startsWith('#') ? elements.get(sel.slice(1)) || null : null),
    querySelectorAll: () => []
  };

  try {
    const app = initBrowserApp();
    assert.equal(elements.get('netBadge').textContent, 'Offline');
    assert.equal(elements.get('offlineModeNotice').classList.contains('hidden'), false);

    assert.equal(app.begin(), true);
    const sess = app.getSession();
    assert.equal(sess.sourceType, 'local');
    assert.equal(elements.get('localPlayer').src, 'blob:offline-lecture');
    assert.equal(elements.get('localControls').classList.contains('hidden'), false);

    // Local controls seek + checkpoint pauses localPlayer
    elements.get('localPlayer').paused = false;
    elements.get('localForward').click();
    assert.equal(elements.get('localPlayer').currentTime, 10);

    app.askCheckpoint();
    assert.equal(sess.status, 'CHECKPOINT_REQUIRED');
    assert.equal(elements.get('localPlayer').paused, true);

    elements.get('answer').value = 'Verified offline checkpoint answer';
    app.answer();
    assert.equal(sess.status, 'ACTIVE');
    assert.equal(elements.get('localPlayer').paused, false);

    // Unsupported format error surfaces clearly
    elements.get('localPlayer').emit('error');
    assert.equal(elements.get('playerErrorNotice').classList.contains('hidden'), false);

    app.finish('COMPLETED');
    assert.equal(elements.get('statCompleted').textContent, '1');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.localStorage = prevLS;
    globalThis.URL = prevUrl;
  }
});
