import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const analytics = require(path.join(rootDir, 'analytics.js'));
const security = require(path.join(rootDir, 'security.js'));

test('Analytics computes honest metrics solely from recorded session history', () => {
  const empty = analytics.computeStudyAnalytics([]);
  assert.equal(empty.totalSessions, 0);
  assert.equal(empty.completionRatePct, 0);

  const stats = analytics.computeStudyAnalytics([
    {
      id: '1',
      status: 'COMPLETED',
      elapsed: 1500,
      answers: [{}, {}],
      strikeCount: 1,
      penalty: 2,
      declaredResourceId: 'vidA',
      sourceType: 'video'
    },
    {
      id: '2',
      status: 'ABANDONED',
      elapsed: 600,
      answers: [{}],
      strikeCount: 2,
      penalty: 4,
      declaredResourceId: 'vidA',
      sourceType: 'video'
    },
    {
      id: '3',
      status: 'COMPLETED',
      elapsed: 1800,
      answers: [{}, {}, {}],
      strikeCount: 0,
      penalty: 0,
      declaredResourceId: 'PL1234567890ABCD',
      sourceType: 'playlist'
    }
  ]);

  assert.equal(stats.totalSessions, 3);
  assert.equal(stats.completedSessions, 2);
  assert.equal(stats.abandonedSessions, 1);
  assert.equal(stats.completionRatePct, 67);
  assert.equal(stats.totalStudySeconds, 3900);
  assert.equal(stats.totalCheckpointsAnswered, 6);
  assert.equal(stats.totalStrikes, 3);
  assert.equal(stats.totalPenaltyMinutes, 6);
  assert.equal(stats.declaredResources.length, 2);
  assert.equal(analytics.formatStudyDuration(3900), '1h 5m');
});

test('Security sanitizes corrupted storage, rejects unsafe URL schemes, and builds clean export payload without PINs', () => {
  assert.equal(security.isSafeHttpUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(security.isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(security.isSafeHttpUrl('data:text/html,<script>'), false);

  const sanitized = security.sanitizeStorageDb({
    routine: 'Study math',
    history: [{ id: 's1' }, null, 'bad'],
    settings: { frequency: 999, theme: 'unexpected', checkpointsEnabled: false }
  });
  assert.equal(sanitized.history.length, 1);
  assert.equal(sanitized.settings.frequency, 60);
  assert.equal(sanitized.settings.theme, 'dark');
  assert.equal(sanitized.settings.checkpointsEnabled, false);

  const exported = security.buildExportPayload(sanitized);
  assert.equal(exported.app, 'Warden Study Focus');
  assert.match(exported.note, /no device PINs/i);
  assert.equal(exported.history.length, 1);
});

test('index.html has zero duplicate element IDs and all referenced scripts parse cleanly', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1]);
  const seen = new Set();
  const dups = [];
  for (const id of ids) {
    if (seen.has(id)) dups.push(id);
    seen.add(id);
  }
  assert.deepEqual(dups, [], `Duplicate IDs found in index.html: ${dups.join(', ')}`);

  const scripts = Array.from(html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g), (m) => m[1]);
  assert.ok(scripts.length >= 10);
  for (const src of scripts) {
    const filePath = path.join(rootDir, src);
    assert.ok(fs.existsSync(filePath), `Missing script referenced in index.html: ${src}`);
    assert.doesNotThrow(() => new Function(fs.readFileSync(filePath, 'utf8')), `Syntax error in ${src}`);
  }
});

test('Full end-to-end regression: install -> lock -> playback -> strike -> checkpoint -> reload -> finish -> analytics -> delete', async () => {
  const { initBrowserApp } = require(path.join(rootDir, 'app.js'));
  const engine = require(path.join(rootDir, 'sessionEngine.js'));
  const media = require(path.join(rootDir, 'mediaResource.js'));
  const wakelockMod = require(path.join(rootDir, 'wakelock.js'));
  const pwaMod = require(path.join(rootDir, 'pwa.js'));
  const accountability = require(path.join(rootDir, 'accountability.js'));
  const checkpointsMod = require(path.join(rootDir, 'checkpoints.js'));
  const androidMod = require(path.join(rootDir, 'androidBridge.js'));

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
      checked: false,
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
      removeEventListener(t, fn) {
        if (listeners[t]) listeners[t] = listeners[t].filter((f) => f !== fn);
      },
      emit(t) { (listeners[t] || []).forEach((fn) => fn()); },
      append(child) { this.children.push(child); },
      appendChild(child) { this.children.push(child); return child; },
      remove() {},
      load() {},
      pause() {},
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
    'playerErrorNotice', 'timer', 'timerMeta', 'progress', 'pause', 'nextTask', 'taskStepMeta',
    'done', 'awake',
    'graceNotice', 'strikeBanner', 'checkpoint', 'question', 'answer',
    'checkpointFeedback', 'submitAnswer', 'reportQuestion', 'strikeCountSummary',
    'strikeHistory', 'checkpointCountSummary', 'checkpointHistory', 'eventCount',
    'sessionLog', 'history', 'statCompleted', 'statTime', 'statRate', 'statCheckpoints',
    'statStrikes', 'statPenalty', 'analyticsResources', 'exportData', 'deleteAllData',
    'chatlog', 'chat', 'send', 'monitoringModeLabel', 'nativePermissionMsg',
    'nativeConsent', 'openUsageSettings', 'androidChecklist'
  ];

  const elements = new Map(ids.map((id) => [id, makeEl()]));
  elements.get('duration').value = '20';
  elements.get('frequency').value = '5';
  elements.get('checkpointsEnabled').checked = true;
  elements.get('graceSeconds').value = '1';
  elements.get('penaltyMinutes').value = '2';
  elements.get('escalationThreshold').value = '2';
  elements.get('escalationPenaltyMinutes').value = '4';

  const store = {
    'warden-v2': JSON.stringify({
      routine: 'Full regression block — 20\nSecond routine step — 10',
      settings: {
        frequency: 5,
        questions: 'Q1 | answer1\nQ2 | answer2',
        checkpointsEnabled: true
      }
    })
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevLS = globalThis.localStorage;
  const prevConfirm = globalThis.confirm;
  const prevAlert = globalThis.alert;

  globalThis.localStorage = {
    getItem(k) { return store[k] ?? null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true, userAgent: 'Mozilla/5.0 (Linux; Android 14)' }
  });

  const winListeners = {};
  const docListeners = {};
  globalThis.window = {
    isSecureContext: true,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener(t, fn) { (winListeners[t] ||= []).push(fn); },
    removeEventListener(t, fn) {
      if (winListeners[t]) winListeners[t] = winListeners[t].filter((f) => f !== fn);
    },
    open() {}
  };
  globalThis.confirm = () => true;
  globalThis.alert = () => {};
  globalThis.WardenSessionEngine = engine;
  globalThis.WardenMediaResource = media;
  globalThis.WardenWakeLock = wakelockMod;
  globalThis.WardenPWA = pwaMod;
  globalThis.WardenAccountability = accountability;
  globalThis.WardenCheckpoints = checkpointsMod;
  globalThis.WardenAndroidBridge = androidMod;
  globalThis.WardenAnalytics = analytics;
  globalThis.WardenSecurity = security;
  globalThis.YT = {
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 },
    Player: function () {
      return {
        playVideo() {},
        pauseVideo() {},
        destroy() {},
        getCurrentTime: () => 12,
        getDuration: () => 300,
        getVideoData: () => ({ video_id: 'dQw4w9WgXcQ', title: 'Regression Study' })
      };
    }
  };
  globalThis.document = {
    readyState: 'complete',
    visibilityState: 'visible',
    hidden: false,
    documentElement: makeEl('html'),
    body: makeEl('body'),
    head: makeEl('head'),
    hasFocus: () => true,
    addEventListener(t, fn) { (docListeners[t] ||= []).push(fn); },
    removeEventListener(t, fn) {
      if (docListeners[t]) docListeners[t] = docListeners[t].filter((f) => f !== fn);
    },
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => (sel.startsWith('#') ? elements.get(sel.slice(1)) || null : null),
    querySelectorAll: () => []
  };

  let app1 = null;
  let app2 = null;
  try {
    // 1. Boot & Android bridge check
    app1 = initBrowserApp();
    globalThis.onYouTubeIframeAPIReady();
    assert.equal(elements.get('monitoringModeLabel').textContent, 'Browser-only');

    // 2. Declare & lock video
    elements.get('video').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    assert.equal(app1.prepareStudyPlan(), true);
    assert.equal(app1.startPreparedSession(), true);
    assert.equal(app1.getSession().status, 'ACTIVE');
    assert.equal(elements.get('taskStepMeta').textContent, '· 1 of 2');
    assert.equal(elements.get('nextTask').classList.contains('hidden'), false);

    // Advance multi-task routine
    elements.get('nextTask').click();
    assert.equal(app1.getSession().task, 'Second routine step');
    assert.equal(elements.get('taskStepMeta').textContent, '· 2 of 2');
    assert.equal(elements.get('nextTask').classList.contains('hidden'), true);

    // 3. Trigger strike & verify penalty banner
    app1.strike('Simulated tab switch');
    assert.equal(app1.getSession().strikeCount, 1);
    assert.equal(app1.getSession().penalty, 2);
    assert.equal(elements.get('strikeBanner').classList.contains('hidden'), false);

    // 4. Trigger checkpoint, reload mid-checkpoint, answer restored checkpoint directly
    app1.askCheckpoint();
    assert.equal(app1.getSession().status, 'CHECKPOINT_REQUIRED');
    app1.reportCurrentQuestion();
    assert.ok(app1.getSession().events.some((e) => e.type === 'checkpoint-reported'));

    app1.destroy();
    app1 = null;
    app2 = initBrowserApp();
    const recovered = app2.getSession();
    assert.equal(recovered.status, 'INTERRUPTED');
    assert.equal(recovered.checkpointState.pending, true);
    assert.equal(recovered.strikeCount, 1);
    assert.equal(recovered.penalty, 2);

    // Submitting checkpoint answer from INTERRUPTED transitions cleanly back to ACTIVE
    elements.get('answer').value = 'answer1 and answer2';
    app2.answer();
    assert.equal(app2.getSession().status, 'ACTIVE');
    assert.equal(app2.getSession().answers.length, 1);
    app2.finish('COMPLETED');

    assert.equal(elements.get('statCompleted').textContent, '1');
    assert.equal(elements.get('statCheckpoints').textContent, '1');
    assert.equal(elements.get('statStrikes').textContent, '1');
    assert.equal(elements.get('statPenalty').textContent, '2m');
    assert.match(elements.get('history').innerHTML, /<details class="history-item">/);
    assert.match(elements.get('history').innerHTML, /Simulated tab switch/);

    // 6. Delete all local data clears cleanly
    elements.get('deleteAllData').click();
    assert.equal(store['warden-v2'], undefined);
    assert.equal(elements.get('statCompleted').textContent, '0');
  } finally {
    if (app1) app1.destroy();
    if (app2) app2.destroy();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.localStorage = prevLS;
    globalThis.confirm = prevConfirm;
    globalThis.alert = prevAlert;
  }
});
