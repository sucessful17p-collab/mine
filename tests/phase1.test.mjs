import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const { createWakeLockManager } = require(path.join(rootDir, 'wakelock.js'));
const { getInstallGuidance, createPwaManager } = require(path.join(rootDir, 'pwa.js'));
const { esc, parse, getYT, formatTimer, resolveTheme, MOBILE_TABS } = require(path.join(rootDir, 'app.js'));

function readPngSize(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${path.basename(filePath)} must be a valid PNG`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

test('PWA manifest is valid and all referenced icons exist with correct dimensions', () => {
  const manifestPath = path.join(rootDir, 'manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.name, 'Warden Study Focus');
  assert.equal(manifest.short_name, 'Warden');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './index.html');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

  const sizesSeen = new Set();
  for (const icon of manifest.icons) {
    const iconFile = path.join(rootDir, icon.src);
    assert.ok(fs.existsSync(iconFile), `Missing icon file: ${icon.src}`);
    sizesSeen.add(icon.sizes);
  }
  assert.ok(sizesSeen.has('192x192'));
  assert.ok(sizesSeen.has('512x512'));
  assert.deepEqual(readPngSize(path.join(rootDir, 'icon-192.png')), { width: 192, height: 192 });
  assert.deepEqual(readPngSize(path.join(rootDir, 'icon-512.png')), { width: 512, height: 512 });
});

test('Service worker parses cleanly and all SHELL assets exist on disk', () => {
  const swText = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
  assert.doesNotThrow(() => new Function(swText));

  const shellMatch = swText.match(/const\s+SHELL\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(shellMatch, 'SHELL array must exist in sw.js');
  const entries = Array.from(shellMatch[1].matchAll(/'([^']+)'/g), (m) => m[1]);
  assert.ok(entries.includes('./index.html'));
  assert.ok(entries.includes('./styles.css'));
  assert.ok(entries.includes('./wakelock.js'));
  assert.ok(entries.includes('./pwa.js'));
  assert.ok(entries.includes('./app.js'));

  for (const entry of entries) {
    const rel = entry === './' ? 'index.html' : entry.replace(/^\.\//, '');
    assert.ok(fs.existsSync(path.join(rootDir, rel)), `Missing SW cached asset: ${entry}`);
  }
});

test('index.html includes required mobile PWA metadata and navigation tabs', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /rel="manifest"\s+href="manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"\s+href="icon-192\.png"/);
  assert.match(html, /src="wakelock\.js"/);
  assert.match(html, /src="pwa\.js"/);
  assert.match(html, /src="app\.js"/);
  for (const tab of MOBILE_TABS) {
    assert.ok(html.includes(`data-tab="${tab}"`), `Missing mobile nav tab: ${tab}`);
  }
});

test('WakeLockManager handles unsupported, active, release, visibility reacquire, and errors gracefully', async () => {
  // Unsupported browser fallback
  const unsupportedMgr = createWakeLockManager({ nav: {}, doc: { visibilityState: 'visible' }, enabled: true, sessionActive: true });
  assert.equal(unsupportedMgr.isSupported(), false);
  const resUnsupported = await unsupportedMgr.acquire();
  assert.equal(resUnsupported.state, 'unsupported');
  assert.equal(resUnsupported.active, false);

  // Supported lifecycle
  let releaseHandler = null;
  let releasedCalled = 0;
  let requestCount = 0;
  const docListeners = {};
  const fakeDoc = {
    visibilityState: 'visible',
    addEventListener(type, fn) { docListeners[type] = fn; },
    removeEventListener(type) { delete docListeners[type]; }
  };
  const fakeNav = {
    wakeLock: {
      async request(kind) {
        assert.equal(kind, 'screen');
        requestCount += 1;
        return {
          released: false,
          addEventListener(type, fn) {
            if (type === 'release') releaseHandler = fn;
          },
          async release() {
            this.released = true;
            releasedCalled += 1;
          }
        };
      }
    }
  };

  const statuses = [];
  const mgr = createWakeLockManager({
    nav: fakeNav,
    doc: fakeDoc,
    enabled: true,
    sessionActive: true,
    onStatus: (s) => statuses.push(s.state)
  });

  assert.equal(mgr.isSupported(), true);
  const activeState = await mgr.acquire();
  assert.equal(activeState.state, 'active');
  assert.equal(activeState.active, true);
  assert.equal(requestCount, 1);

  // Simulate OS releasing wake lock
  releaseHandler();
  assert.equal(mgr.getState().state, 'released');
  assert.equal(mgr.getState().active, false);

  // Simulate returning to visible tab
  await docListeners.visibilitychange();
  assert.equal(requestCount, 2);
  assert.equal(mgr.getState().active, true);

  // Disable releases sentinel
  await mgr.setEnabled(false);
  assert.equal(releasedCalled, 1);
  assert.equal(mgr.getState().state, 'off');
  await mgr.destroy();

  // Permission error fallback
  const errMgr = createWakeLockManager({
    nav: { wakeLock: { async request() { throw new Error('NotAllowedError'); } } },
    doc: { visibilityState: 'visible' },
    enabled: true,
    sessionActive: true
  });
  const errState = await errMgr.acquire();
  assert.equal(errState.state, 'unavailable');
  assert.equal(errState.active, false);
});

test('PWA manager handles install guidance, beforeinstallprompt, online/offline, and SW registration', async () => {
  assert.equal(getInstallGuidance({ isStandalone: true }).status, 'installed');
  assert.equal(getInstallGuidance({ isSecureContext: false }).status, 'insecure');
  assert.equal(getInstallGuidance({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' }).status, 'manual-ios');
  assert.equal(getInstallGuidance({ userAgent: 'Mozilla/5.0 (Linux; Android 14)' }).status, 'manual-android');

  const winListeners = {};
  const fakeWin = {
    isSecureContext: true,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener(type, fn) { winListeners[type] = fn; }
  };
  let swRegisteredPath = null;
  const fakeNav = {
    userAgent: 'Mozilla/5.0 (Linux; Android 14)',
    onLine: true,
    serviceWorker: {
      async register(p) {
        swRegisteredPath = p;
        return { addEventListener() {} };
      }
    }
  };

  const pwa = createPwaManager({ win: fakeWin, nav: fakeNav });
  let state = pwa.init();
  assert.equal(state.canPrompt, false);
  assert.equal(state.online, true);

  // Trigger beforeinstallprompt
  let prevented = false;
  let prompted = false;
  winListeners.beforeinstallprompt({
    preventDefault() { prevented = true; },
    async prompt() { prompted = true; },
    userChoice: Promise.resolve({ outcome: 'accepted' })
  });
  assert.equal(prevented, true);
  assert.equal(pwa.getState().canPrompt, true);

  const installResult = await pwa.promptInstall();
  assert.equal(prompted, true);
  assert.equal(installResult.outcome, 'accepted');
  assert.equal(pwa.getState().isInstalled, true);

  // Offline event
  winListeners.offline();
  assert.equal(pwa.getState().online, false);
  winListeners.online();
  assert.equal(pwa.getState().online, true);

  // SW registration
  state = await pwa.registerServiceWorker('./sw.js');
  assert.equal(swRegisteredPath, './sw.js');
  assert.equal(state.swStatus, 'ready');
});

test('Core pure helpers format timer, parse routine, validate YT URLs, resolve theme, and escape HTML', () => {
  assert.equal(formatTimer(0), '00:00');
  assert.equal(formatTimer(-5000), '00:00');
  assert.equal(formatTimer(25 * 60000), '25:00');
  assert.equal(formatTimer(90 * 60000 + 5000), '90:05');

  assert.deepEqual(parse('Lesson 1 — 30\nNotes: 15\nPractice'), [
    { title: 'Lesson 1', mins: 30 },
    { title: 'Notes', mins: 15 },
    { title: 'Practice', mins: 25 }
  ]);

  assert.deepEqual(getYT('https://youtu.be/dQw4w9WgXcQ'), { type: 'video', id: 'dQw4w9WgXcQ' });
  assert.deepEqual(getYT('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), { type: 'video', id: 'dQw4w9WgXcQ' });
  assert.deepEqual(getYT('https://www.youtube.com/playlist?list=PL1234567890ABCD'), {
    type: 'playlist',
    id: 'PL1234567890ABCD',
    video: null
  });
  assert.equal(getYT('https://example.com/watch?v=dQw4w9WgXcQ'), null);

  assert.equal(resolveTheme(undefined), 'dark');
  assert.equal(resolveTheme('dark'), 'dark');
  assert.equal(resolveTheme('light'), 'light');
  assert.equal(esc('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
});

test('Browser app initializes mobile dashboard, bottom nav tabs, theme toggle, and study screen cleanly', () => {
  const { initBrowserApp } = require(path.join(rootDir, 'app.js'));

  function makeEl(tag = 'div') {
    const attrs = {};
    const classes = new Set();
    const listeners = {};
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
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c); else classes.add(c);
          } else if (force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        },
        contains(c) { return classes.has(c); }
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k] ?? null; },
      addEventListener(t, fn) { (listeners[t] ||= []).push(fn); },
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
    'pwaStatusText', 'studyCard', 'strikes', 'setupFields', 'duration', 'localFile',
    'frequency', 'questionBank', 'resourceSetup', 'video', 'previewResource',
    'resourcePreview', 'lock', 'open', 'locked', 'active', 'current', 'sessionBadge',
    'player', 'localPlayer', 'playState', 'wakeStatus', 'timer', 'progress', 'pause',
    'done', 'awake', 'checkpoint', 'question', 'answer', 'submitAnswer', 'history',
    'chatlog', 'chat', 'send'
  ];
  const elements = new Map(ids.map((id) => [id, makeEl()]));
  elements.get('duration').value = '25';
  elements.get('frequency').value = '8';
  elements.get('routine').value = 'Watch lecture — 30\nSolve quiz — 15';

  const themeMeta = makeEl('meta');
  const navButtons = MOBILE_TABS.map((t) => {
    const b = makeEl('button');
    b.setAttribute('data-tab', t);
    b.setAttribute('aria-selected', t === 'study' ? 'true' : 'false');
    return b;
  });

  const store = {
    'warden-v2': JSON.stringify({
      routine: 'Watch lecture — 30\nSolve quiz — 15'
    })
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevLS = globalThis.localStorage;
  const prevAlert = globalThis.alert;
  const prevConfirm = globalThis.confirm;

  globalThis.localStorage = {
    getItem(k) { return store[k] ?? null; },
    setItem(k, v) { store[k] = String(v); }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true, userAgent: 'Mozilla/5.0 (Linux; Android 14)' }
  });
  globalThis.window = {
    isSecureContext: true,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {}
  };
  globalThis.alert = () => {};
  globalThis.confirm = () => true;
  globalThis.WardenWakeLock = { createWakeLockManager };
  globalThis.WardenPWA = { createPwaManager };

  const body = makeEl('body');
  const docEl = makeEl('html');
  globalThis.document = {
    readyState: 'complete',
    visibilityState: 'visible',
    hidden: false,
    documentElement: docEl,
    body: body,
    head: makeEl('head'),
    hasFocus: () => true,
    addEventListener() {},
    createElement: (tag) => makeEl(tag),
    querySelector(sel) {
      if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
      if (sel === 'meta[name="theme-color"]') return themeMeta;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.mobile-nav [data-tab]') return navButtons;
      return [];
    }
  };

  try {
    const app = initBrowserApp();
    assert.equal(elements.get('dashTasks').textContent, '2 tasks');
    assert.equal(elements.get('dashMins').textContent, '45 min');
    assert.equal(docEl.getAttribute('data-theme'), 'dark');

    // Toggle theme to light and verify persistence
    elements.get('themeToggle').click();
    assert.equal(docEl.getAttribute('data-theme'), 'light');
    assert.equal(themeMeta.getAttribute('content'), '#f3f6f0');
    assert.equal(JSON.parse(store['warden-v2']).settings.theme, 'light');

    // Switch mobile navigation tabs
    navButtons[1].click(); // routine
    assert.equal(body.getAttribute('data-mobile-tab'), 'routine');
    assert.equal(navButtons[1].getAttribute('aria-selected'), 'true');
    assert.equal(navButtons[0].getAttribute('aria-selected'), 'false');

    // Jump back to study tab
    elements.get('dashJump').click();
    assert.equal(body.getAttribute('data-mobile-tab'), 'study');
    assert.equal(typeof app.setMobileTab, 'function');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.localStorage = prevLS;
    globalThis.alert = prevAlert;
    globalThis.confirm = prevConfirm;
    delete globalThis.WardenWakeLock;
    delete globalThis.WardenPWA;
  }
});
