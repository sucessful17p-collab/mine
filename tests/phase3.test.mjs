import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const media = require(path.join(rootDir, 'mediaResource.js'));
const engine = require(path.join(rootDir, 'sessionEngine.js'));
const wakelockMod = require(path.join(rootDir, 'wakelock.js'));
const pwaMod = require(path.join(rootDir, 'pwa.js'));
const { initBrowserApp } = require(path.join(rootDir, 'app.js'));

test('parseYouTubeResource identifies videos, shorts, live, embeds, and playlists while rejecting feeds/invalid URLs', () => {
  const v1 = media.parseYouTubeResource('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(v1.ok, true);
  assert.equal(v1.resource.kind, 'video');
  assert.equal(v1.resource.id, 'dQw4w9WgXcQ');
  assert.equal(v1.resource.canonicalUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  const v2 = media.parseYouTubeResource('https://youtu.be/abcDEF12345?t=42');
  assert.equal(v2.ok, true);
  assert.equal(v2.resource.kind, 'video');
  assert.equal(v2.resource.id, 'abcDEF12345');

  const vShorts = media.parseYouTubeResource('https://youtube.com/shorts/abcDEF12345');
  assert.equal(vShorts.ok, true);
  assert.equal(vShorts.resource.kind, 'video');

  const vLive = media.parseYouTubeResource('https://www.youtube.com/live/abcDEF12345');
  assert.equal(vLive.ok, true);
  assert.equal(vLive.resource.kind, 'video');

  const pl = media.parseYouTubeResource('https://www.youtube.com/watch?v=abcDEF12345&list=PL1234567890ABCDEF');
  assert.equal(pl.ok, true);
  assert.equal(pl.resource.kind, 'playlist');
  assert.equal(pl.resource.id, 'PL1234567890ABCDEF');
  assert.equal(pl.resource.videoId, 'abcDEF12345');

  assert.equal(media.parseYouTubeResource('https://www.youtube.com/feed/subscriptions').ok, false);
  assert.equal(media.parseYouTubeResource('https://www.youtube.com/results?search_query=math').ok, false);
  assert.equal(media.parseYouTubeResource('https://vimeo.com/12345678').ok, false);
  assert.equal(media.parseYouTubeResource('not-a-url').ok, false);
});

test('validateLocalVideo, describeYouTubeError, formatVideoProgress, and verifyPlayingResource work accurately', () => {
  assert.equal(media.validateLocalVideo({ name: 'lecture.mp4', type: 'video/mp4', size: 1024 }).ok, true);
  assert.equal(media.validateLocalVideo({ name: 'lecture.mkv', type: '', size: 1024 }).ok, true);
  assert.equal(media.validateLocalVideo({ name: 'notes.pdf', type: 'application/pdf', size: 500 }).ok, false);

  assert.match(media.describeYouTubeError(100), /private, deleted, or removed/i);
  assert.match(media.describeYouTubeError(101), /disabled by the video owner/i);
  assert.match(media.describeYouTubeError(150), /disabled by the video owner/i);
  assert.match(media.describeYouTubeError(5), /HTML5 player error/i);

  const prog = media.formatVideoProgress(125, 500, { index: 1, count: 6 });
  assert.equal(prog.percent, 25);
  assert.equal(prog.label, 'Item 2 / 6 · 02:05 / 08:20 (25%)');

  const videoSess = { sourceType: 'video', declaredResourceId: 'dQw4w9WgXcQ' };
  assert.equal(media.verifyPlayingResource(videoSess, { videoId: 'dQw4w9WgXcQ' }).ok, true);
  assert.equal(media.verifyPlayingResource(videoSess, { videoId: 'OTHERVIDEO1' }).ok, false);

  const listSess = { sourceType: 'playlist', declaredResourceId: 'PL1234567890ABCD' };
  assert.equal(media.verifyPlayingResource(listSess, { playlistId: 'PL1234567890ABCD' }).ok, true);
  assert.equal(media.verifyPlayingResource(listSess, { playlistId: 'PL_DIFFERENT_LIST' }).ok, false);
});

test('Phase 3 workflow: preview -> confirm -> lock -> YT embed drift protection & error handling', () => {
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
      emit(t) { (listeners[t] || []).forEach((fn) => fn()); },
      append(child) { this.children.push(child); },
      appendChild(child) { this.children.push(child); return child; },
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
    'pwaStatusText', 'studyCard', 'setupStateTag', 'strikes', 'lastOutcome', 'setupFields',
    'duration', 'localFile', 'frequency', 'questionBank', 'resourceSetup', 'video',
    'previewResource', 'resourcePreview', 'resourcePreviewCard', 'previewThumb', 'previewKind',
    'previewMeta', 'lock', 'open', 'confirmPanel', 'confirmSummary', 'confirmStart',
    'confirmCancel', 'locked', 'active', 'current', 'sessionBadge', 'player', 'localPlayer',
    'playlistControls', 'prevPlaylistItem', 'nextPlaylistItem', 'reattachLocalRow',
    'reattachLocal', 'playState', 'videoProgress', 'wakeStatus', 'playerErrorNotice',
    'timer', 'timerMeta', 'progress', 'pause', 'done', 'awake', 'checkpoint', 'question',
    'answer', 'submitAnswer', 'eventCount', 'sessionLog', 'history', 'chatlog', 'chat', 'send'
  ];
  const elements = new Map(ids.map((id) => [id, makeEl()]));
  elements.get('duration').value = '30';
  elements.get('frequency').value = '10';

  const store = {
    'warden-v2': JSON.stringify({ routine: 'Watch lecture 2 — 30' })
  };

  let createdYtConfig = null;
  let reloadedVideoArgs = null;
  let fakeVideoData = { video_id: 'dQw4w9WgXcQ', title: 'Declared Lecture' };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevLS = globalThis.localStorage;
  const prevEngine = globalThis.WardenSessionEngine;
  const prevMedia = globalThis.WardenMediaResource;
  const prevWL = globalThis.WardenWakeLock;
  const prevPWA = globalThis.WardenPWA;
  const prevYT = globalThis.YT;

  globalThis.localStorage = {
    getItem(k) { return store[k] ?? null; },
    setItem(k, v) { store[k] = String(v); }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true, userAgent: 'Mozilla/5.0' }
  });
  globalThis.window = {
    isSecureContext: true,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    open() {}
  };
  globalThis.WardenSessionEngine = engine;
  globalThis.WardenMediaResource = media;
  globalThis.WardenWakeLock = wakelockMod;
  globalThis.WardenPWA = pwaMod;
  globalThis.YT = {
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 },
    Player: function (_id, opts) {
      createdYtConfig = opts;
      return {
        playVideo() {},
        pauseVideo() {},
        destroy() {},
        getCurrentTime: () => 45,
        getDuration: () => 600,
        getVideoData: () => fakeVideoData,
        loadVideoById(id, sec) { reloadedVideoArgs = { id, sec }; }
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
    addEventListener() {},
    createElement: (tag) => makeEl(tag),
    querySelector(sel) {
      if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; }
  };

  try {
    const app = initBrowserApp();
    globalThis.onYouTubeIframeAPIReady();

    // 1. Validate & preview URL
    elements.get('video').value = 'https://youtu.be/dQw4w9WgXcQ';
    elements.get('previewResource').click();
    assert.equal(elements.get('previewKind').textContent, 'YOUTUBE VIDEO');
    assert.equal(elements.get('open').disabled, false);

    // 2. Prepare confirmation screen (READY state)
    elements.get('lock').click();
    assert.equal(app.getSession().status, 'READY');
    assert.equal(elements.get('confirmPanel').classList.contains('hidden'), false);
    assert.equal(elements.get('setupFields').classList.contains('hidden'), true);

    // 3. Confirm & lock session (ACTIVE state)
    elements.get('confirmStart').click();
    const sess = app.getSession();
    assert.equal(sess.status, 'ACTIVE');
    assert.equal(sess.declaredResourceId, 'dQw4w9WgXcQ');
    assert.equal(elements.get('confirmPanel').classList.contains('hidden'), true);
    assert.equal(elements.get('video').disabled, true);
    assert.equal(elements.get('open').disabled, true);
    assert.equal(createdYtConfig.videoId, 'dQw4w9WgXcQ');

    // 4. Tamper attempt via #video input while locked
    elements.get('video').value = 'https://youtu.be/OTHERVIDEO1';
    elements.get('video').emit('input');
    assert.equal(elements.get('video').value, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(sess.declaredResourceId, 'dQw4w9WgXcQ');
    assert.ok(sess.events.some((e) => e.type === 'resource-change-attempt'));

    // 5. Embedded YT drift to another video triggers restore back to declared ID
    fakeVideoData = { video_id: 'OTHERVIDEO1', title: 'Distraction Video' };
    createdYtConfig.events.onStateChange({ data: 1 });
    assert.equal(reloadedVideoArgs.id, 'dQw4w9WgXcQ');

    // 6. Player error 100 handled transparently
    createdYtConfig.events.onError({ data: 100 });
    assert.equal(elements.get('playerErrorNotice').classList.contains('hidden'), false);
    assert.ok(sess.events.some((e) => e.type === 'player-error' && e.code === 100));

    app.finish('ABANDONED', 'Test cleanup');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.localStorage = prevLS;
    globalThis.WardenSessionEngine = prevEngine;
    globalThis.WardenMediaResource = prevMedia;
    globalThis.WardenWakeLock = prevWL;
    globalThis.WardenPWA = prevPWA;
    globalThis.YT = prevYT;
  }
});
