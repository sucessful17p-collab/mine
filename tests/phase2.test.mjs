import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const engine = require(path.join(rootDir, 'sessionEngine.js'));
const { SESSION_STATES, canTransition, assertTransition } = engine;

test('State machine defines all 9 states and validates transitions strictly', () => {
  const expected = [
    'IDLE',
    'CONFIGURING',
    'READY',
    'ACTIVE',
    'CHECKPOINT_REQUIRED',
    'PAUSED',
    'INTERRUPTED',
    'COMPLETED',
    'ABANDONED'
  ];
  assert.deepEqual(Object.keys(SESSION_STATES), expected);

  // Allowed transitions
  assert.equal(canTransition('IDLE', 'CONFIGURING'), true);
  assert.equal(canTransition('CONFIGURING', 'READY'), true);
  assert.equal(canTransition('READY', 'ACTIVE'), true);
  assert.equal(canTransition('ACTIVE', 'PAUSED'), true);
  assert.equal(canTransition('ACTIVE', 'CHECKPOINT_REQUIRED'), true);
  assert.equal(canTransition('ACTIVE', 'INTERRUPTED'), true);
  assert.equal(canTransition('ACTIVE', 'COMPLETED'), true);
  assert.equal(canTransition('PAUSED', 'ACTIVE'), true);
  assert.equal(canTransition('INTERRUPTED', 'ACTIVE'), true);
  assert.equal(canTransition('INTERRUPTED', 'CHECKPOINT_REQUIRED'), true);
  assert.equal(canTransition('CHECKPOINT_REQUIRED', 'ACTIVE'), true);

  // Forbidden transitions
  assert.equal(canTransition('IDLE', 'COMPLETED'), false);
  assert.equal(canTransition('CHECKPOINT_REQUIRED', 'COMPLETED'), false);
  assert.equal(canTransition('PAUSED', 'COMPLETED'), false);
  assert.equal(canTransition('COMPLETED', 'ACTIVE'), false);
  assert.equal(canTransition('COMPLETED', 'ABANDONED'), false);
  assert.equal(canTransition('ABANDONED', 'ACTIVE'), false);
  assert.throws(() => assertTransition('CHECKPOINT_REQUIRED', 'COMPLETED'), /Invalid session state transition/);
  assert.throws(() => assertTransition('COMPLETED', 'PAUSED'), /Invalid session state transition/);
});

test('Timestamp-based countdown handles start, pause without drift, resume, and completion', () => {
  const t0 = 1_700_000_000_000;
  const session = engine.createSession({
    durationMinutes: 10,
    source: 'https://youtu.be/dQw4w9WgXcQ',
    sourceType: 'video',
    declaredResourceId: 'dQw4w9WgXcQ',
    task: 'Watch lecture 1',
    ready: false
  }, t0);

  assert.equal(session.status, 'CONFIGURING');
  assert.equal(session.targetDurationMs, 600_000);
  assert.equal(session.remainingMs, 600_000);

  engine.markReady(session, { durationMinutes: 10 }, t0 + 1000);
  assert.equal(session.status, 'READY');

  engine.startSession(session, t0 + 2000, t0 + 300_000);
  assert.equal(session.status, 'ACTIVE');
  assert.equal(session.startedAt, t0 + 2000);
  assert.equal(engine.computeRemainingMs(session, t0 + 122_000), 480_000); // 8 mins left after 2 mins

  // Pause for 5 full wall-clock minutes — remainingMs must stay 480_000
  engine.pauseSession(session, t0 + 122_000);
  assert.equal(session.status, 'PAUSED');
  assert.equal(engine.computeRemainingMs(session, t0 + 422_000), 480_000);

  // Resume at t0 + 422_000
  engine.resumeSession(session, t0 + 422_000);
  assert.equal(session.status, 'ACTIVE');
  assert.equal(engine.computeRemainingMs(session, t0 + 522_000), 380_000);

  // Complete at end
  const done = engine.completeSession(session, t0 + 902_000);
  assert.equal(done.ok, true);
  assert.equal(session.status, 'COMPLETED');
  assert.equal(session.completedAt, t0 + 902_000);
  assert.equal(session.elapsed, 900);

  // Prevent accidental duplicate completion or abandonment
  const dupComplete = engine.completeSession(session, t0 + 905_000);
  assert.equal(dupComplete.ok, false);
  assert.equal(dupComplete.reason, 'already-finished');

  const dupAbandon = engine.abandonSession(session, 'late click', t0 + 906_000);
  assert.equal(dupAbandon.ok, false);
  assert.equal(dupAbandon.reason, 'already-finished');
  assert.equal(session.completedAt, t0 + 902_000);
});

test('Checkpoints block completion until resolved and preserve timestamps', () => {
  const t0 = 1_700_000_000_000;
  const session = engine.createSession({ durationMinutes: 5, declaredResourceId: 'abc123def45' }, t0);
  engine.startSession(session, t0);

  engine.requireCheckpoint(session, 'What is the main concept?', t0 + 60_000);
  assert.equal(session.status, 'CHECKPOINT_REQUIRED');
  assert.equal(session.checkpointState.pending, true);
  assert.equal(session.remainingMs, 240_000);

  // Cannot complete while checkpoint pending
  const blocked = engine.completeSession(session, t0 + 120_000);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'checkpoint-pending');

  // Empty answer rejected
  const emptyRes = engine.resolveCheckpoint(session, '   ', t0 + 120_000);
  assert.equal(emptyRes.ok, false);

  // Valid answer transitions back to ACTIVE without losing frozen remainingMs
  const okRes = engine.resolveCheckpoint(session, 'Dynamic programming memoization', t0 + 130_000, t0 + 300_000);
  assert.equal(okRes.ok, true);
  assert.equal(session.status, 'ACTIVE');
  assert.equal(session.checkpointState.pending, false);
  assert.equal(session.answers.length, 1);
  assert.equal(engine.computeRemainingMs(session, t0 + 130_000), 240_000);
});

test('Reload restoration preserves ACTIVE, PAUSED, CHECKPOINT_REQUIRED, and ignores terminal sessions', () => {
  const t0 = 1_700_000_000_000;

  // 1. ACTIVE session across 60s reload -> INTERRUPTED with 60s deducted
  const activeSess = engine.createSession({ durationMinutes: 10, declaredResourceId: 'vid1' }, t0);
  engine.startSession(activeSess, t0);
  engine.applyStrike(activeSess, 'Tab switched', 2, t0 + 10_000); // +2 min penalty => 12 min total
  const restoredActive = engine.restoreSession(activeSess, t0 + 60_000);
  assert.equal(restoredActive.status, 'INTERRUPTED');
  assert.equal(restoredActive.remainingMs, 11 * 60_000);
  assert.equal(restoredActive.strikeCount, 1);
  assert.equal(restoredActive.penalty, 2);
  assert.ok(restoredActive.events.some((e) => e.type === 'session-restored'));

  // 2. PAUSED session across 10m reload -> stays PAUSED with frozen remainingMs
  const pausedSess = engine.createSession({ durationMinutes: 10, declaredResourceId: 'vid2' }, t0);
  engine.startSession(pausedSess, t0);
  engine.pauseSession(pausedSess, t0 + 120_000); // 8m left
  const restoredPaused = engine.restoreSession(pausedSess, t0 + 720_000);
  assert.equal(restoredPaused.status, 'PAUSED');
  assert.equal(restoredPaused.remainingMs, 8 * 60_000);

  // 3. CHECKPOINT_REQUIRED across reload -> preserves pending checkpoint and resumes into CHECKPOINT_REQUIRED
  const cpSess = engine.createSession({ durationMinutes: 10, declaredResourceId: 'vid3' }, t0);
  engine.startSession(cpSess, t0);
  engine.requireCheckpoint(cpSess, 'Explain step 2', t0 + 60_000);
  const restoredCp = engine.restoreSession(cpSess, t0 + 180_000);
  assert.equal(restoredCp.status, 'INTERRUPTED');
  assert.equal(restoredCp.checkpointState.pending, true);
  assert.equal(restoredCp.remainingMs, 9 * 60_000);
  engine.resumeSession(restoredCp, t0 + 185_000);
  assert.equal(restoredCp.status, 'CHECKPOINT_REQUIRED');

  // 4. Terminal sessions return null on restore
  engine.completeSession(activeSess, t0 + 100_000); // not active in raw obj; create fresh completed:
  const doneSess = engine.createSession({ durationMinutes: 5 }, t0);
  engine.startSession(doneSess, t0);
  engine.completeSession(doneSess, t0 + 300_000);
  assert.equal(engine.restoreSession(doneSess, t0 + 400_000), null);
});

test('App browser integration restores persisted session cleanly and prevents duplicate finish', () => {
  const { initBrowserApp } = require(path.join(rootDir, 'app.js'));
  const wakelockMod = require(path.join(rootDir, 'wakelock.js'));
  const pwaMod = require(path.join(rootDir, 'pwa.js'));

  const t0 = Date.now() - 30_000;
  const saved = engine.createSession({
    durationMinutes: 20,
    source: 'https://youtu.be/dQw4w9WgXcQ',
    sourceType: 'video',
    declaredResourceId: 'dQw4w9WgXcQ',
    yt: { type: 'video', id: 'dQw4w9WgXcQ' },
    task: 'Study algorithms'
  }, t0);
  engine.startSession(saved, t0);

  const store = {
    'warden-v2': JSON.stringify({
      routine: 'Study algorithms — 20',
      session: saved,
      history: []
    })
  };

  function makeEl(tag = 'div') {
    const attrs = {};
    const classes = new Set();
    return {
      tagName: tag.toUpperCase(),
      value: '',
      textContent: '',
      innerHTML: '',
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
      addEventListener() {},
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
    'previewResource', 'resourcePreview', 'lock', 'open', 'locked', 'active', 'current',
    'sessionBadge', 'player', 'localPlayer', 'reattachLocalRow', 'reattachLocal',
    'playState', 'wakeStatus', 'timer', 'timerMeta', 'progress', 'pause', 'done', 'awake',
    'checkpoint', 'question', 'answer', 'submitAnswer', 'eventCount', 'sessionLog',
    'history', 'chatlog', 'chat', 'send'
  ];
  const elements = new Map(ids.map((id) => [id, makeEl()]));
  elements.get('duration').value = '20';
  elements.get('frequency').value = '8';

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevLS = globalThis.localStorage;
  const prevEngine = globalThis.WardenSessionEngine;
  const prevWL = globalThis.WardenWakeLock;
  const prevPWA = globalThis.WardenPWA;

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
    addEventListener() {}
  };
  globalThis.WardenSessionEngine = engine;
  globalThis.WardenWakeLock = wakelockMod;
  globalThis.WardenPWA = pwaMod;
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
    const restored = app.getSession();
    assert.equal(restored.status, 'INTERRUPTED');
    assert.equal(elements.get('sessionBadge').textContent, 'INTERRUPTED');
    assert.equal(elements.get('pause').textContent, 'Resume');
    assert.equal(elements.get('current').textContent, 'Study algorithms');
    assert.notEqual(elements.get('timer').textContent, 'DONE');
    assert.ok(Number(elements.get('eventCount').textContent) >= 3);

    // Resume then abandon
    elements.get('pause').click();
    assert.equal(app.getSession().status, 'ACTIVE');
    app.finish('ABANDONED', 'Test exit');
    app.finish('ABANDONED', 'Duplicate exit');

    const persisted = JSON.parse(store['warden-v2']);
    assert.equal(persisted.session, null);
    assert.equal(persisted.history.length, 1);
    assert.equal(persisted.history[0].status, 'ABANDONED');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.localStorage = prevLS;
    globalThis.WardenSessionEngine = prevEngine;
    globalThis.WardenWakeLock = prevWL;
    globalThis.WardenPWA = prevPWA;
  }
});
