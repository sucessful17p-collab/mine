(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.WardenApp = factory(root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const STORE = 'warden-v2';
  const MOBILE_TABS = ['study', 'routine', 'history', 'guardrails'];

  function esc(v) {
    return String(v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function parse(s) {
    return String(s || '')
      .split(/\n/)
      .map(function (x) { return x.trim(); })
      .filter(Boolean)
      .map(function (x) {
        const m = x.match(/\s*[-–—:]\s*(\d{1,3})\s*(?:min)?$/i);
        return {
          title: m ? x.slice(0, m.index) : x,
          mins: m ? Math.min(180, Math.max(1, Number(m[1]))) : 25
        };
      });
  }

  function getYT(url) {
    if (root.WardenMediaResource && typeof root.WardenMediaResource.parseYouTubeResource === 'function') {
      const parsed = root.WardenMediaResource.parseYouTubeResource(url);
      return parsed.ok ? parsed.resource : null;
    }
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./, '');
      if (host === 'youtu.be') {
        const id = u.pathname.slice(1);
        return /^[\w-]{11}$/.test(id) ? { type: 'video', id: id } : null;
      }
      if (!['youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(host)) return null;
      const id = u.searchParams.get('v');
      const list = u.searchParams.get('list');
      if (list && /^[\w-]{10,80}$/.test(list)) return { type: 'playlist', id: list, video: id };
      if (id && /^[\w-]{11}$/.test(id)) return { type: 'video', id: id };
      return null;
    } catch (_err) {
      return null;
    }
  }

  function formatTimer(ms) {
    const safeMs = Math.max(0, Number(ms) || 0);
    const totalSeconds = Math.floor(safeMs / 1000);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function resolveTheme(savedTheme) {
    return savedTheme === 'light' ? 'light' : 'dark';
  }

  function initBrowserApp() {
    if (typeof document === 'undefined') return null;

    const $ = function (s) { return document.querySelector(s); };
    const $$ = function (s) { return Array.from(document.querySelectorAll(s)); };

    let db = {};
    try {
      db = JSON.parse(localStorage.getItem(STORE) || '{}');
    } catch (_err) {
      db = {};
    }

    let tasks = [];
    let idx = 0;
    let interval = null;
    let readInterval = null;
    let strikes = 0;
    let lockedURL = '';
    let waiting = false;
    let session = null;
    let player = null;
    let localObjectURL = null;
    let lastAway = 0;
    let ytReady = false;
    let installDismissed = false;
    let currentTheme = resolveTheme(db.settings && db.settings.theme);

    const engine = root.WardenSessionEngine || (typeof require === 'function' ? require('./sessionEngine.js') : null);
    const media = root.WardenMediaResource || (typeof require === 'function' ? require('./mediaResource.js') : null);
    const accountability = root.WardenAccountability || (typeof require === 'function' ? require('./accountability.js') : null);
    const checkpointsMod = root.WardenCheckpoints || (typeof require === 'function' ? require('./checkpoints.js') : null);
    const androidMod = root.WardenAndroidBridge || (typeof require === 'function' ? require('./androidBridge.js') : null);
    const analyticsMod = root.WardenAnalytics || (typeof require === 'function' ? require('./analytics.js') : null);
    const securityMod = root.WardenSecurity || (typeof require === 'function' ? require('./security.js') : null);

    if (securityMod) {
      db = securityMod.sanitizeStorageDb(db);
    }

    let pendingLocalFile = null;
    let lastPreviewedResource = null;
    let currentQuestionObj = null;
    const STATES = engine ? engine.SESSION_STATES : {
      IDLE: 'IDLE',
      CONFIGURING: 'CONFIGURING',
      READY: 'READY',
      ACTIVE: 'ACTIVE',
      CHECKPOINT_REQUIRED: 'CHECKPOINT_REQUIRED',
      PAUSED: 'PAUSED',
      INTERRUPTED: 'INTERRUPTED',
      COMPLETED: 'COMPLETED',
      ABANDONED: 'ABANDONED'
    };

    const wakeMgr = root.WardenWakeLock
      ? root.WardenWakeLock.createWakeLockManager({
        enabled: Boolean(db.settings && db.settings.awake),
        onStatus: function (status) {
          const el = $('#wakeStatus');
          if (el) el.textContent = status.message;
        }
      })
      : null;

    const pwaMgr = root.WardenPWA
      ? root.WardenPWA.createPwaManager({
        onStateChange: renderPwaState
      })
      : null;

    function getCurrentRules() {
      const raw = {
        graceSeconds: $('#graceSeconds') ? $('#graceSeconds').value : 5,
        penaltyMinutes: $('#penaltyMinutes') ? $('#penaltyMinutes').value : 2,
        escalationThreshold: $('#escalationThreshold') ? $('#escalationThreshold').value : 3,
        escalationPenaltyMinutes: $('#escalationPenaltyMinutes') ? $('#escalationPenaltyMinutes').value : 4
      };
      return accountability ? accountability.normalizeRules(raw) : raw;
    }

    function persist() {
      db.session = session;
      db.routine = $('#routine').value;
      db.settings = {
        frequency: $('#frequency').value,
        questions: $('#questionBank').value,
        theme: currentTheme,
        awake: $('#awake').checked,
        checkpointsEnabled: $('#checkpointsEnabled') ? $('#checkpointsEnabled').checked : true,
        nativeConsent: $('#nativeConsent') ? $('#nativeConsent').checked : false,
        rules: getCurrentRules()
      };
      try {
        localStorage.setItem(STORE, JSON.stringify(db));
      } catch (_err) {
        // Ignore storage quota errors gracefully.
      }
    }

    function applyTheme(theme) {
      currentTheme = resolveTheme(theme);
      document.documentElement.setAttribute('data-theme', currentTheme);
      const themeMeta = $('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute('content', currentTheme === 'light' ? '#f3f6f0' : '#101610');
      }
      const btn = $('#themeToggle');
      if (btn) {
        btn.textContent = currentTheme === 'light' ? 'Dark mode' : 'Light mode';
      }
    }

    function setMobileTab(tab) {
      const next = MOBILE_TABS.includes(tab) ? tab : 'study';
      document.body.setAttribute('data-mobile-tab', next);
      $$('.mobile-nav [data-tab]').forEach(function (btn) {
        btn.setAttribute('aria-selected', btn.getAttribute('data-tab') === next ? 'true' : 'false');
      });
    }

    function updateMobileDashboard() {
      const totalMins = tasks.reduce(function (n, t) { return n + t.mins; }, 0);
      if ($('#dashTasks')) $('#dashTasks').textContent = tasks.length + (tasks.length === 1 ? ' task' : ' tasks');
      if ($('#dashMins')) $('#dashMins').textContent = totalMins + ' min';
      if ($('#dashJump')) {
        $('#dashJump').textContent = session ? 'Return to Active Study Screen' : 'Go to Focus Study Screen';
      }
    }

    function renderPwaState(state) {
      if (!state) return;
      const net = $('#netBadge');
      if (net) {
        net.textContent = state.online ? 'Online' : 'Offline';
        net.classList.toggle('offline', !state.online);
      }
      if ($('#offlineModeNotice')) {
        $('#offlineModeNotice').classList.toggle('hidden', state.online);
      }
      if ($('#dashPwa')) {
        $('#dashPwa').textContent = state.isInstalled ? 'Installed' : (state.online ? 'Web' : 'Offline');
      }
      const installBtn = $('#install');
      if (installBtn) {
        installBtn.hidden = Boolean(state.isInstalled);
        installBtn.textContent = state.canPrompt ? 'Install Warden' : 'Install';
      }
      const banner = $('#installBanner');
      if (banner) {
        const showBanner = Boolean(state.canPrompt && !state.isInstalled && !installDismissed);
        banner.classList.toggle('hidden', !showBanner);
        if (showBanner && $('#installBannerText')) {
          $('#installBannerText').textContent = 'Install Warden to your home screen for dedicated study focus and offline use.';
        }
      }
      const updateBanner = $('#updateBanner');
      if (updateBanner) {
        updateBanner.classList.toggle('hidden', !state.updateReady);
      }
      const statusText = $('#pwaStatusText');
      if (statusText) {
        const swLabel = state.swStatus === 'ready'
          ? 'Offline app shell cached.'
          : state.swStatus === 'update-available'
            ? 'App update ready.'
            : state.swStatus === 'unsupported'
              ? 'Service worker unsupported in this browser.'
              : 'Service worker status: ' + state.swStatus + '.';
        statusText.textContent = swLabel + ' ' + state.guidance.message;
      }
    }

    function analyze() {
      tasks = parse($('#routine').value);
      $('#tasks').innerHTML = tasks
        .map(function (t, i) {
          return '<div class="item"><span>' + (i + 1) + '. ' + esc(t.title) + '</span><span>' + t.mins + ' min</span></div>';
        })
        .join('');
      const total = tasks.reduce(function (n, t) { return n + t.mins; }, 0);
      $('#plan').textContent = tasks.length
        ? tasks.length + ' tasks · ' + total + ' minutes.'
        : 'Enter at least one task.';
      updateSetupStateTag();
      updateMobileDashboard();
      persist();
    }

    function updateSetupStateTag() {
      const tag = $('#setupStateTag');
      if (!tag) return;
      if (session) {
        tag.textContent = session.status;
        return;
      }
      const hasInput = Boolean(tasks.length || $('#video').value.trim() || ($('#localFile').files && $('#localFile').files[0]));
      tag.textContent = hasInput ? STATES.CONFIGURING : STATES.IDLE;
    }

    function renderEventLog() {
      const countEl = $('#eventCount');
      const listEl = $('#sessionLog');
      const events = (session && Array.isArray(session.events)) ? session.events : [];
      if (countEl) countEl.textContent = String(events.length);
      if (!listEl) return;
      listEl.innerHTML = events
        .slice()
        .reverse()
        .slice(0, 30)
        .map(function (ev) {
          const time = new Date(ev.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          const label = ev.reason ? (ev.type + ' · ' + ev.reason) : ev.type;
          const transition = ev.toStatus ? ('[' + ev.toStatus + ']') : '';
          return '<div class="item event-row"><span>' + esc(label) + '</span><span>' + esc(transition + ' ' + time) + '</span></div>';
        })
        .join('');
    }

    function renderStrikeAndCheckpointHistory() {
      const strikeItems = accountability && session ? accountability.getStrikeHistory(session) : [];
      if ($('#strikeCountSummary')) $('#strikeCountSummary').textContent = String(strikeItems.length);
      if ($('#strikeHistory')) {
        $('#strikeHistory').innerHTML = strikeItems.length
          ? strikeItems.slice().reverse().map(function (ev) {
            const t = new Date(ev.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            return '<div class="item event-row"><span>' + esc(ev.reason) + ' (+' + (ev.penaltyMinutes || 0) + 'm)</span><span>' + esc(t) + '</span></div>';
          }).join('')
          : '<div class="small">No strikes recorded in this block.</div>';
      }

      const answers = session && Array.isArray(session.answers) ? session.answers : [];
      if ($('#checkpointCountSummary')) $('#checkpointCountSummary').textContent = String(answers.length);
      if ($('#checkpointHistory')) {
        $('#checkpointHistory').innerHTML = answers.length
          ? answers.slice().reverse().map(function (a) {
            const t = new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const status = a.evaluation ? (' · ' + a.evaluation) : '';
            return '<div class="item event-row"><span>' + esc(a.question) + status + '</span><span>' + esc(t) + '</span></div>';
          }).join('')
          : '<div class="small">No checkpoints answered yet.</div>';
      }
    }

    function syncSessionUi() {
      if (!session) {
        updateSetupStateTag();
        return;
      }
      strikes = session.strikeCount || 0;
      $('#strikes').textContent = String(strikes);
      if ($('#setupStateTag')) $('#setupStateTag').textContent = session.status;
      if ($('#sessionBadge')) $('#sessionBadge').textContent = session.status;
      if ($('#timerMeta')) {
        const penaltyPart = session.penalty > 0 ? (' · +' + session.penalty + ' min penalty') : '';
        $('#timerMeta').textContent = session.duration + ' min target' + penaltyPart;
      }
      if ($('#pause')) {
        if (session.status === STATES.READY) $('#pause').textContent = 'Start session';
        else if (session.status === STATES.PAUSED || session.status === STATES.INTERRUPTED) $('#pause').textContent = 'Resume';
        else $('#pause').textContent = 'Pause';
      }
      const checkpointPending = session.status === STATES.CHECKPOINT_REQUIRED || Boolean(session.checkpointState && session.checkpointState.pending);
      waiting = checkpointPending;
      if ($('#checkpoint')) {
        $('#checkpoint').style.display = checkpointPending ? 'block' : 'none';
      }
      if (checkpointPending && session.checkpointState && session.checkpointState.question) {
        $('#question').textContent = session.checkpointState.question;
      }
      if ($('#reattachLocalRow')) {
        $('#reattachLocalRow').classList.toggle('hidden', !(session.sourceType === 'local' && !localObjectURL));
      }
      if ($('#localControls')) {
        $('#localControls').classList.toggle('hidden', !(session.sourceType === 'local' && localObjectURL));
      }
      if ($('#playlistControls')) {
        $('#playlistControls').classList.toggle('hidden', session.sourceType !== 'playlist');
      }
      const routineList = Array.isArray(session.routineTasks) ? session.routineTasks : [];
      const tIdx = Number(session.taskIndex) || 0;
      idx = tIdx;
      if ($('#current')) $('#current').textContent = session.task || 'Study task';
      if ($('#taskStepMeta')) {
        $('#taskStepMeta').textContent = routineList.length > 1
          ? ('· ' + (tIdx + 1) + ' of ' + routineList.length)
          : '';
      }
      if ($('#nextTask')) {
        $('#nextTask').classList.toggle('hidden', !(routineList.length > 1 && tIdx < routineList.length - 1));
      }
      renderStrikeAndCheckpointHistory();
      renderEventLog();
    }

    function updateVideoProgressDisplay(currentSec, durationSec, playlistInfo) {
      const el = $('#videoProgress');
      if (!el) return;
      if (media && typeof media.formatVideoProgress === 'function') {
        el.textContent = media.formatVideoProgress(currentSec, durationSec, playlistInfo).label;
      } else {
        el.textContent = Math.floor(currentSec || 0) + 's';
      }
    }

    function recordResourceTamperAttempt(reason, details) {
      if (!session) return;
      session.events = session.events || [];
      session.events.push(Object.assign({
        type: 'resource-change-attempt',
        reason: reason || 'Attempted to replace locked study resource',
        preservedResourceId: session.declaredResourceId,
        at: Date.now()
      }, details || {}));
      if ($('#playState')) {
        $('#playState').textContent = 'Resource locked (' + session.declaredResourceId + ') · change attempt recorded.';
      }
      const rules = getCurrentRules();
      if (rules.strikeOnResourceAttempt && session.status === STATES.ACTIVE) {
        strike('Attempted resource replacement');
      } else {
        syncSessionUi();
        persist();
      }
    }

    function previewDeclaredResource() {
      const file = $('#localFile').files && $('#localFile').files[0];
      const urlVal = $('#video').value.trim();
      const previewEl = $('#resourcePreview');
      const card = $('#resourcePreviewCard');
      const thumb = $('#previewThumb');
      const kindEl = $('#previewKind');
      const metaEl = $('#previewMeta');
      const openBtn = $('#open');

      if (file) {
        const res = media ? media.validateLocalVideo(file) : { ok: file.type.startsWith('video/'), resource: { kind: 'local', id: file.name, name: file.name, size: file.size } };
        if (!res.ok) {
          lastPreviewedResource = null;
          if (previewEl) previewEl.textContent = res.error;
          if (card) card.classList.add('hidden');
          if (openBtn) openBtn.disabled = true;
          return { ok: false, error: res.error };
        }
        lastPreviewedResource = res.resource;
        const sizeMb = (res.resource.size / (1024 * 1024)).toFixed(1);
        if (previewEl) previewEl.textContent = 'Local video validated · ' + res.resource.name;
        if (card) card.classList.remove('hidden');
        if (thumb) thumb.classList.add('hidden');
        if (kindEl) kindEl.textContent = 'LOCAL VIDEO';
        if (metaEl) metaEl.textContent = res.resource.name + (res.resource.size ? ' · ' + sizeMb + ' MB · Stays on device' : ' · Stays on device');
        if (openBtn) openBtn.disabled = true;
        return res;
      }

      if (!urlVal) {
        lastPreviewedResource = null;
        if (previewEl) previewEl.textContent = 'No resource selected.';
        if (card) card.classList.add('hidden');
        if (openBtn) openBtn.disabled = true;
        return { ok: false, error: 'Select a YouTube link or local video.' };
      }

      const ytParsed = media ? media.parseYouTubeResource(urlVal) : (function () {
        const y = getYT(urlVal);
        return y ? { ok: true, resource: Object.assign({ kind: y.type, canonicalUrl: urlVal }, y) } : { ok: false, error: 'Invalid YouTube link.' };
      })();

      if (!ytParsed.ok) {
        lastPreviewedResource = null;
        if (previewEl) previewEl.textContent = ytParsed.error;
        if (card) card.classList.add('hidden');
        if (openBtn) openBtn.disabled = true;
        return ytParsed;
      }

      const r = ytParsed.resource;
      lastPreviewedResource = r;
      if (previewEl) {
        previewEl.textContent = (r.kind === 'playlist' ? 'Playlist' : 'Video') + ' validated · ID ' + r.id + ' · Playback and recommendations are controlled by YouTube.';
      }
      if (card) card.classList.remove('hidden');
      if (kindEl) kindEl.textContent = r.kind === 'playlist' ? 'YOUTUBE PLAYLIST' : 'YOUTUBE VIDEO';
      if (metaEl) metaEl.textContent = 'ID: ' + r.id + (r.videoId && r.kind === 'playlist' ? ' · Starts at video ' + r.videoId : '');
      if (thumb) {
        if (r.thumbnailUrl) {
          thumb.src = r.thumbnailUrl;
          thumb.classList.remove('hidden');
          thumb.onerror = function () { thumb.classList.add('hidden'); };
        } else {
          thumb.classList.add('hidden');
        }
      }
      if (openBtn) openBtn.disabled = false;
      return ytParsed;
    }

    function randomGap() {
      if ($('#checkpointsEnabled') && !$('#checkpointsEnabled').checked) return null;
      const freq = Math.max(1, Number($('#frequency').value) || 8);
      if (checkpointsMod && typeof checkpointsMod.computeNextCheckpointAt === 'function') {
        return checkpointsMod.computeNextCheckpointAt(Date.now(), freq);
      }
      return Date.now() + freq * 60000 * (0.65 + Math.random() * 0.7);
    }

    function pauseMedia() {
      try { player && player.pauseVideo && player.pauseVideo(); } catch (_err) {}
      const lp = $('#localPlayer');
      if (lp && !lp.classList.contains('hidden')) {
        try { lp.pause(); } catch (_err) {}
      }
    }

    function resumeMedia() {
      try { player && player.playVideo && player.playVideo(); } catch (_err) {}
      const lp = $('#localPlayer');
      if (lp && !lp.classList.contains('hidden')) {
        try {
          const p = lp.play();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (_err) {}
      }
    }

    function cleanupMedia() {
      clearInterval(readInterval);
      readInterval = null;
      if (player && typeof player.destroy === 'function') {
        try { player.destroy(); } catch (_err) {}
      }
      player = null;
      const lp = $('#localPlayer');
      if (lp) {
        try { lp.pause(); } catch (_err) {}
        lp.removeAttribute('src');
        lp.load();
        lp.classList.add('hidden');
      }
      if (localObjectURL) {
        try { URL.revokeObjectURL(localObjectURL); } catch (_err) {}
        localObjectURL = null;
      }
      const playerHost = $('#player');
      if (playerHost) {
        playerHost.innerHTML = '';
        playerHost.classList.remove('hidden');
      }
    }

    function loadYT(src) {
      if (!src) return;
      if (!ytReady || !root.YT || !root.YT.Player) {
        root.pendingYT = src;
        return;
      }
      const opts = {
        height: '390',
        width: '640',
        playerVars: {
          playsinline: 1,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          iv_load_policy: 3,
          fs: 1
        }
      };
      if (src.type === 'playlist') {
        opts.playerVars.listType = 'playlist';
        opts.playerVars.list = src.id;
      } else {
        opts.videoId = src.id;
      }
      if ($('#playerErrorNotice')) $('#playerErrorNotice').classList.add('hidden');
      player = new root.YT.Player('player', Object.assign(opts, {
        events: {
          onReady: function () {
            if (src.type === 'playlist') {
              player.loadPlaylist({ list: src.id, listType: 'playlist', index: 0 });
            } else {
              player.playVideo();
            }
            clearInterval(readInterval);
            readInterval = setInterval(readPlayer, 1000);
          },
          onStateChange: function (e) {
            if (!session) return;
            const data = typeof player.getVideoData === 'function' ? (player.getVideoData() || {}) : {};
            const playlistArr = typeof player.getPlaylist === 'function' ? player.getPlaylist() : null;
            const playlistIdx = typeof player.getPlaylistIndex === 'function' ? player.getPlaylistIndex() : -1;
            const playlistId = typeof player.getPlaylistId === 'function' ? player.getPlaylistId() : null;

            if (media && session.status !== STATES.COMPLETED && session.status !== STATES.ABANDONED) {
              const check = media.verifyPlayingResource(session, {
                videoId: data.video_id || null,
                playlistId: playlistId || null
              });
              if (!check.ok) {
                recordResourceTamperAttempt('Embedded player drifted to another resource', {
                  expected: check.expected,
                  actual: check.actual
                });
                if (session.sourceType === 'video' && typeof player.loadVideoById === 'function') {
                  player.loadVideoById(session.declaredResourceId, session.lastVideoTime || 0);
                }
                return;
              }
            }

            if (e.data === root.YT.PlayerState.ENDED) {
              session.events.push({
                type: 'video-ended',
                at: Date.now(),
                videoId: data.video_id || null,
                playlistIndex: playlistIdx
              });
              persist();
            }
            if (e.data === root.YT.PlayerState.PLAYING) {
              if ($('#playerErrorNotice')) $('#playerErrorNotice').classList.add('hidden');
              const itemPrefix = session.sourceType === 'playlist' && playlistIdx >= 0
                ? ('Playlist item ' + (playlistIdx + 1) + (Array.isArray(playlistArr) ? ' of ' + playlistArr.length : '') + ' · ')
                : '';
              $('#playState').textContent = 'Playing · ' + itemPrefix + (data.title || 'Declared video');
            }
            if (e.data === root.YT.PlayerState.PAUSED) {
              $('#playState').textContent = 'Video paused';
            }
          },
          onError: function (e) {
            const msg = media ? media.describeYouTubeError(e && e.data) : 'Player error. Check link, network, or embedding permissions.';
            $('#playState').textContent = msg;
            if ($('#playerErrorNotice')) {
              $('#playerErrorNotice').textContent = msg;
              $('#playerErrorNotice').classList.remove('hidden');
            }
            if (session) {
              session.events.push({ type: 'player-error', code: e && e.data, reason: msg, at: Date.now() });
              syncSessionUi();
              persist();
            }
          }
        }
      }));
    }

    root.onYouTubeIframeAPIReady = function () {
      ytReady = true;
      if (root.pendingYT) {
        const x = root.pendingYT;
        root.pendingYT = null;
        loadYT(x);
      }
    };

    function ensureYouTubeApi() {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if ($('script[data-yt-api="1"]')) return;
      const api = document.createElement('script');
      api.src = 'https://www.youtube.com/iframe_api';
      api.async = true;
      api.setAttribute('data-yt-api', '1');
      api.onerror = function () {
        if (session && session.sourceType !== 'local') {
          $('#playState').textContent = 'YouTube player unavailable offline.';
        }
      };
      document.head.appendChild(api);
    }

    function readPlayer() {
      if (!session || !player || !player.getCurrentTime) return;
      try {
        const cur = player.getCurrentTime();
        const dur = player.getDuration();
        const data = typeof player.getVideoData === 'function' ? (player.getVideoData() || {}) : {};
        const playlistArr = typeof player.getPlaylist === 'function' ? player.getPlaylist() : null;
        const playlistIdx = typeof player.getPlaylistIndex === 'function' ? player.getPlaylistIndex() : -1;

        if (media && session.sourceType === 'video' && data.video_id) {
          const check = media.verifyPlayingResource(session, { videoId: data.video_id });
          if (!check.ok) {
            recordResourceTamperAttempt('Video changed inside player', {
              expected: check.expected,
              actual: check.actual
            });
            if (typeof player.loadVideoById === 'function') {
              player.loadVideoById(session.declaredResourceId, session.lastVideoTime || 0);
            }
            return;
          }
        }

        session.lastVideoTime = cur;
        session.currentVideo = data.video_id;
        session.videoDuration = dur;
        session.playlistIndex = playlistIdx >= 0 ? playlistIdx : null;
        session.playlistCount = Array.isArray(playlistArr) ? playlistArr.length : null;
        updateVideoProgressDisplay(cur, dur, session.sourceType === 'playlist'
          ? { index: playlistIdx, count: session.playlistCount }
          : null);

        const nextAt = session.checkpointState ? session.checkpointState.nextCheckpointAt : null;
        if (nextAt && Date.now() >= nextAt && !waiting && session.status === STATES.ACTIVE) {
          askCheckpoint();
        }
        persist();
      } catch (_err) {}
    }

    function renderClock(leftMs) {
      $('#timer').textContent = formatTimer(leftMs);
      if (!session) return;
      const pct = engine ? engine.computeProgressPct(session, Date.now()) : 0;
      $('#progress').style.width = pct + '%';
    }

    function startClock() {
      clearInterval(interval);
      if (session) {
        const initialLeft = engine ? engine.computeRemainingMs(session, Date.now()) : Math.max(0, session.remainingMs || 0);
        session.remainingMs = initialLeft;
        renderClock(initialLeft);
      }
      interval = setInterval(function () {
        if (!session || session.status !== STATES.ACTIVE) return;
        const now = Date.now();
        const left = engine ? engine.computeRemainingMs(session, now) : Math.max(0, session.deadline - now);
        session.remainingMs = left;
        renderClock(left);
        const nextAt = session.checkpointState ? session.checkpointState.nextCheckpointAt : null;
        if (nextAt && now >= nextAt && !waiting) askCheckpoint();
        if (left === 0) finishCheck();
      }, 500);
    }

    function setStudyUiActive(isActive) {
      const confirming = Boolean(session && session.status === STATES.READY);
      const lockedActive = Boolean(isActive && !confirming);
      document.body.classList.toggle('session-active', lockedActive);
      $('#setupFields').classList.toggle('hidden', Boolean(isActive || confirming));
      if ($('#confirmPanel')) $('#confirmPanel').classList.toggle('hidden', !confirming);
      $('#active').classList.toggle('hidden', !lockedActive);
      $('#video').disabled = Boolean(isActive || confirming);
      if ($('#localFile')) $('#localFile').disabled = Boolean(isActive || confirming);
      if ($('#open')) $('#open').disabled = Boolean(isActive || confirming || !lastPreviewedResource || lastPreviewedResource.kind === 'local');
      updateSetupStateTag();
      updateMobileDashboard();
    }

    function validateBeforeSession() {
      analyze();
      const dur = Math.max(1, Math.min(240, Number($('#duration').value) || 25));
      const preview = previewDeclaredResource();
      if (!tasks.length) {
        alert('Enter your routine first.');
        return null;
      }
      if (!preview.ok) {
        alert(preview.error || 'Enter a valid YouTube video or playlist URL, or choose a local video.');
        return null;
      }
      const file = $('#localFile').files && $('#localFile').files[0];
      return {
        dur: dur,
        file: file || null,
        resource: preview.resource,
        source: file ? ('Local file: ' + file.name) : (preview.resource.canonicalUrl || $('#video').value.trim())
      };
    }

    function prepareStudyPlan() {
      if (session && session.status !== STATES.READY) {
        recordResourceTamperAttempt('Attempted to start/replace resource while a session is already locked');
        return false;
      }
      const validated = validateBeforeSession();
      if (!validated) return false;

      pendingLocalFile = validated.file;
      lockedURL = validated.source;
      session = engine.createSession({
        durationMinutes: validated.dur,
        source: lockedURL,
        sourceType: validated.resource.kind,
        declaredResourceId: validated.resource.id,
        yt: validated.resource.kind === 'local' ? null : validated.resource,
        task: tasks[0].title,
        ready: true
      }, Date.now());
      session.routineTasks = tasks.map(function (t) { return { title: t.title, mins: t.mins }; });
      session.taskIndex = 0;
      idx = 0;

      if ($('#confirmSummary')) {
        const freq = Math.max(1, Number($('#frequency').value) || 8);
        $('#confirmSummary').innerHTML =
          '<div class="item"><span>Task</span><strong>' + esc(session.task) + '</strong></div>' +
          '<div class="item"><span>Duration</span><strong>' + session.duration + ' min</strong></div>' +
          '<div class="item"><span>Declared ' + esc(session.sourceType) + '</span><strong>' + esc(session.declaredResourceId) + '</strong></div>' +
          '<div class="item"><span>Checkpoints</span><strong>Every ~' + freq + ' min</strong></div>';
      }
      setStudyUiActive(false);
      syncSessionUi();
      persist();
      if ($('#confirmPanel') && $('#confirmStart') && typeof $('#confirmStart').focus === 'function') {
        $('#confirmStart').focus();
      }
      return true;
    }

    function cancelConfirm() {
      if (!session || session.status !== STATES.READY) return;
      session = null;
      pendingLocalFile = null;
      setStudyUiActive(false);
      syncSessionUi();
      persist();
    }

    function startPreparedSession() {
      if (!session || session.status !== STATES.READY) return false;
      cleanupMedia();
      if ($('#lastOutcome')) $('#lastOutcome').classList.add('hidden');
      const now = Date.now();
      engine.startSession(session, now, randomGap());

      $('#locked').textContent = 'LOCKED · ' + session.source;
      $('#current').textContent = session.task;
      if ($('#videoProgress')) $('#videoProgress').textContent = '';
      if ($('#playerErrorNotice')) $('#playerErrorNotice').classList.add('hidden');
      setStudyUiActive(true);
      setMobileTab('study');

      const file = pendingLocalFile || ($('#localFile').files && $('#localFile').files[0]);
      if (session.sourceType === 'local' && file) {
        localObjectURL = URL.createObjectURL(file);
        $('#localPlayer').src = localObjectURL;
        $('#localPlayer').classList.remove('hidden');
        $('#player').classList.add('hidden');
        $('#playState').textContent = 'Local video · playback verifiable';
      } else if (session.yt) {
        ensureYouTubeApi();
        loadYT(session.yt);
        $('#playState').textContent = session.sourceType === 'playlist'
          ? 'YouTube embedded playlist · playback best effort'
          : 'YouTube embedded player · playback best effort';
      }
      pendingLocalFile = null;

      if (wakeMgr) {
        wakeMgr.setEnabled($('#awake').checked);
        wakeMgr.setSessionActive(true);
      }
      if (androidBridge) {
        androidBridge.startSessionMonitoring(session.id);
      }
      syncSessionUi();
      startClock();
      persist();
      if ($('#confirmPanel') && $('#confirmStart') && typeof $('#confirmStart').focus === 'function') {
        $('#confirmStart').focus();
      }
      return true;
    }

    function begin() {
      if (!prepareStudyPlan()) return false;
      return startPreparedSession();
    }

    function askCheckpoint() {
      if (!session || session.status !== STATES.ACTIVE) return;
      if ($('#checkpointsEnabled') && !$('#checkpointsEnabled').checked) return;
      pauseMedia();
      const askedPrompts = (session.answers || []).map(function (a) { return a.question; });
      if (checkpointsMod) {
        currentQuestionObj = checkpointsMod.pickQuestion({
          userText: $('#questionBank').value,
          reportedIds: db.reportedQuestions || [],
          askedPrompts: askedPrompts
        });
      } else {
        currentQuestionObj = { id: 'fallback', prompt: 'Write one key idea you just learned.', expected: null };
      }
      if ($('#checkpointFeedback')) $('#checkpointFeedback').textContent = '';
      engine.requireCheckpoint(session, currentQuestionObj.prompt, Date.now());
      syncSessionUi();
      if ($('#answer') && typeof $('#answer').focus === 'function') $('#answer').focus();
      persist();
    }

    function ensureCheckpointStateReady(now) {
      if (!session) return false;
      if (session.status === STATES.CHECKPOINT_REQUIRED) return true;
      if (session.status === STATES.INTERRUPTED && session.checkpointState && session.checkpointState.pending) {
        engine.resumeSession(session, now);
        return session.status === STATES.CHECKPOINT_REQUIRED;
      }
      return false;
    }

    function answer() {
      const now = Date.now();
      if (!ensureCheckpointStateReady(now)) return;
      const val = $('#answer').value.trim();
      if (checkpointsMod) {
        const evalRes = checkpointsMod.evaluateAnswer(currentQuestionObj || { prompt: $('#question').textContent }, val);
        if (!evalRes.ok) {
          if ($('#checkpointFeedback')) $('#checkpointFeedback').textContent = evalRes.feedback;
          if (evalRes.evaluation === 'unanswered') {
            session.events.push({ type: 'checkpoint-unanswered', at: now });
            strike('Unanswered checkpoint attempt');
          }
          return;
        }
        const res = engine.resolveCheckpoint(session, val, now, randomGap());
        if (!res.ok) return;
        const latest = session.answers[session.answers.length - 1];
        if (latest) {
          latest.evaluation = evalRes.evaluation;
          latest.feedback = evalRes.feedback;
        }
      } else {
        const res = engine.resolveCheckpoint(session, val, now, randomGap());
        if (!res.ok) {
          strike('Unanswered checkpoint attempt');
          return;
        }
      }
      currentQuestionObj = null;
      $('#answer').value = '';
      if ($('#checkpointFeedback')) $('#checkpointFeedback').textContent = '';
      syncSessionUi();
      resumeMedia();
      persist();
      if (engine.computeRemainingMs(session, Date.now()) === 0) finishCheck();
    }

    function reportCurrentQuestion() {
      const now = Date.now();
      if (!ensureCheckpointStateReady(now)) return;
      const promptText = $('#question').textContent || (currentQuestionObj && currentQuestionObj.prompt) || '';
      db.reportedQuestions = db.reportedQuestions || [];
      if (promptText && !db.reportedQuestions.includes(promptText)) {
        db.reportedQuestions.push(promptText);
      }
      session.reportedQuestions = session.reportedQuestions || [];
      session.reportedQuestions.push({
        id: currentQuestionObj ? currentQuestionObj.id : 'unknown',
        prompt: promptText,
        at: Date.now()
      });
      // Keep checkpoint reporting strictly separate from leave/strike interruptions.
      session.events.push({ type: 'checkpoint-reported', reason: promptText.slice(0, 80), at: Date.now() });
      if (checkpointsMod) {
        currentQuestionObj = checkpointsMod.pickQuestion({
          userText: $('#questionBank').value,
          reportedIds: db.reportedQuestions,
          askedPrompts: [promptText]
        });
        session.checkpointState.question = currentQuestionObj.prompt;
        $('#question').textContent = currentQuestionObj.prompt;
      }
      if ($('#checkpointFeedback')) {
        $('#checkpointFeedback').textContent = 'Previous question reported and replaced.';
      }
      syncSessionUi();
      persist();
    }

    function strike(reason) {
      if (!session) return;
      const rules = getCurrentRules();
      const penaltyMins = accountability
        ? accountability.calculatePenaltyForNextStrike(session, rules)
        : 2;
      engine.applyStrike(session, reason, penaltyMins, Date.now());
      if ($('#strikeBanner')) {
        $('#strikeBanner').textContent = 'Strike #' + session.strikeCount + ': ' + reason + ' (+' + penaltyMins + ' min added).';
        $('#strikeBanner').classList.remove('hidden');
      }
      syncSessionUi();
      renderClock(engine.computeRemainingMs(session, Date.now()));
      persist();
    }

    function finishCheck() {
      if (!session) return;
      if (waiting || session.status === STATES.CHECKPOINT_REQUIRED || (session.checkpointState && session.checkpointState.pending)) {
        $('#question').textContent = 'Session time ended. Answer this final checkpoint to complete: What did you study?';
        return;
      }
      finish(STATES.COMPLETED);
    }

    function finish(status, reason) {
      const finalStatus = status || STATES.COMPLETED;
      if (!session) return;
      const activeSessionId = session.id;
      const result = finalStatus === STATES.COMPLETED
        ? engine.completeSession(session, Date.now())
        : engine.abandonSession(session, reason || 'Ended early by user', Date.now());

      if (!result.ok) {
        if (result.reason === 'checkpoint-pending') {
          say('Answer the pending checkpoint before completing this session.');
        }
        return;
      }

      clearInterval(interval);
      cleanupMedia();
      if (leaveMonitor) leaveMonitor.clearGrace(false);
      if (androidBridge) androidBridge.stopSessionMonitoring(activeSessionId);

      db.history = db.history || [];
      db.history.unshift(JSON.parse(JSON.stringify(session)));
      db.history = db.history.slice(0, 50);

      const summaryText = 'Session ' + session.status + ' · ' + Math.round((session.elapsed || 0) / 60) + 'm elapsed · ' +
        (session.answers ? session.answers.length : 0) + ' checkpoints · ' +
        (session.strikeCount || 0) + ' strikes (+' + (session.penalty || 0) + 'm)';
      session = null;
      waiting = false;
      currentQuestionObj = null;
      if (wakeMgr) wakeMgr.setSessionActive(false);
      persist();
      drawHistory();
      setStudyUiActive(false);
      if ($('#graceNotice')) $('#graceNotice').classList.add('hidden');
      if ($('#strikeBanner')) $('#strikeBanner').classList.add('hidden');
      if ($('#lastOutcome')) {
        $('#lastOutcome').textContent = summaryText + ' (saved to local history).';
        $('#lastOutcome').classList.remove('hidden');
      }
      $('#current').textContent = finalStatus === STATES.COMPLETED ? 'Session complete' : 'Session ended';
      $('#timer').textContent = 'DONE';
      $('#checkpoint').style.display = 'none';
      $('#playState').textContent = 'Session saved to local history.';
      $('#locked').textContent = '';
      renderEventLog();
    }

    function drawHistory() {
      const h = db.history || [];
      if (analyticsMod) {
        const stats = analyticsMod.computeStudyAnalytics(h);
        if ($('#statCompleted')) $('#statCompleted').textContent = String(stats.completedSessions);
        if ($('#statTime')) $('#statTime').textContent = analyticsMod.formatStudyDuration(stats.totalStudySeconds);
        if ($('#statRate')) $('#statRate').textContent = stats.completionRatePct + '%';
        if ($('#statCheckpoints')) $('#statCheckpoints').textContent = String(stats.totalCheckpointsAnswered);
        if ($('#statStrikes')) $('#statStrikes').textContent = String(stats.totalStrikes);
        if ($('#statPenalty')) $('#statPenalty').textContent = stats.totalPenaltyMinutes + 'm';
        if ($('#analyticsResources')) {
          $('#analyticsResources').textContent = stats.declaredResources.length
            ? ('Declared resources studied: ' + stats.declaredResources.slice(0, 4).map(function (r) {
              return r.id + ' (' + r.completed + '/' + r.sessions + ' completed)';
            }).join(' · '))
            : 'No declared resources recorded yet.';
        }
      }

      const el = $('#history');
      if (!el) return;
      el.innerHTML = h.length
        ? h.slice(0, 10).map(function (x) {
          const mins = Math.round((x.elapsed || 0) / 60);
          const cpList = Array.isArray(x.answers) ? x.answers : [];
          const strikeList = Array.isArray(x.events) ? x.events.filter(function (e) { return e.type === 'strike'; }) : [];
          return '<details class="history-item">' +
            '<summary><span>' + esc(x.task || x.source || 'Study') + ' · ' + new Date(x.startedAt).toLocaleDateString() +
            '</span><span>' + esc(x.status) + ' · ' + mins + 'm · ' + (x.strikes || 0) + ' strikes</span></summary>' +
            '<div class="history-detail">' +
            '<div>Resource (' + esc(x.sourceType || 'video') + '): ' + esc(x.declaredResourceId || x.source || 'Unknown') + '</div>' +
            '<div>Target: ' + (x.duration || 0) + 'm · Added penalty: +' + (x.penalty || 0) + 'm · Checkpoints answered: ' + cpList.length + '</div>' +
            (strikeList.length ? ('<div>Strikes: ' + strikeList.map(function (s) { return esc(s.reason); }).join('; ') + '</div>') : '') +
            '</div></details>';
        }).join('')
        : '<div class="small">No completed sessions yet.</div>';
    }

    function away(reason) {
      if (!session || session.status !== 'ACTIVE' || Date.now() - lastAway < 12000) return;
      lastAway = Date.now();
      strike('Interruption: ' + reason);
    }

    const offTopicPattern = /\b(ideate|brainstorm|new app|new project|side quest|procrastinat|avoid studying|skip studying|make a game|build a website|what if)\b/i;

    function say(t) {
      const b = document.createElement('div');
      b.className = 'bubble';
      b.textContent = t;
      $('#chatlog').append(b);
      $('#chatlog').scrollTop = $('#chatlog').scrollHeight;
    }

    function send() {
      const s = $('#chat').value.trim();
      if (!s) return;
      const b = document.createElement('div');
      b.className = 'bubble user';
      b.textContent = s;
      $('#chatlog').append(b);
      $('#chat').value = '';
      const taskTitle = (tasks[idx] && tasks[idx].title) || 'your current study task';
      say(offTopicPattern.test(s)
        ? 'No side quest during this block. Park it for later. Return to: ' + taskTitle + '.'
        : 'Keep it tied to “' + taskTitle + '”. Ask about the specific concept or question.');
    }

    function renderAndroidStatus(status) {
      if (!status) return;
      if ($('#monitoringModeLabel')) {
        $('#monitoringModeLabel').textContent = status.nativeAvailable ? 'Android native' : 'Browser-only';
      }
      if ($('#nativePermissionMsg')) {
        $('#nativePermissionMsg').textContent = status.message;
      }
    }

    function renderAndroidChecklist() {
      const container = $('#androidChecklist');
      if (!container || !androidMod) return;
      db.androidChecklist = db.androidChecklist || {};
      container.innerHTML = androidMod.ANDROID_SETUP_GUIDES.map(function (guide) {
        const done = Boolean(db.androidChecklist[guide.id]);
        return '<div class="checklist-item">' +
          '<label class="check-row small" style="min-height:32px;margin:0">' +
          '<input type="checkbox" data-guide-id="' + esc(guide.id) + '" ' + (done ? 'checked' : '') + ' style="width:auto;min-width:18px;min-height:18px">' +
          '<strong>' + esc(guide.title) + '</strong></label>' +
          '<div class="small">' + esc(guide.summary) + '</div>' +
          '<details><summary class="small" style="cursor:pointer;margin-top:4px">Setup steps</summary>' +
          '<ol>' + guide.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
          '<div class="small">' + esc(guide.limitation) + '</div></details></div>';
      }).join('');

      $$('#androidChecklist input[data-guide-id]').forEach(function (box) {
        box.onchange = function () {
          const gid = box.getAttribute('data-guide-id');
          db.androidChecklist[gid] = Boolean(box.checked);
          persist();
        };
      });
    }

    const androidBridge = androidMod
      ? androidMod.createAndroidBridge({
        consentGranted: Boolean(db.settings && db.settings.nativeConsent),
        onStatusChange: renderAndroidStatus,
        onNativeEvent: function (ev) {
          if (!session) return;
          session.events.push(ev);
          if (ev.eventType === 'foreground-app-switch' || ev.eventType === 'screen-locked') {
            if (session.status === STATES.ACTIVE) {
              strike('Android native: ' + ev.eventType + ' (' + ev.appCategory + ')');
            }
          } else {
            syncSessionUi();
            persist();
          }
        }
      })
      : null;

    const leaveMonitor = accountability
      ? accountability.createLeaveMonitor({
        getRules: getCurrentRules,
        isSessionActive: function () { return Boolean(session && session.status === STATES.ACTIVE); },
        onGraceStart: function (info) {
          if ($('#graceNotice')) {
            $('#graceNotice').textContent = 'Away detected (' + info.reason + ') — return within ' + info.graceSeconds + 's to avoid a strike.';
            $('#graceNotice').classList.remove('hidden');
          }
        },
        onGraceCancel: function (reason) {
          if ($('#graceNotice')) $('#graceNotice').classList.add('hidden');
          if (session) {
            session.events.push({ type: 'interruption-cancelled-within-grace', reason: reason, at: Date.now() });
            syncSessionUi();
            persist();
          }
        },
        onConfirmedLeave: function (reason) {
          if ($('#graceNotice')) $('#graceNotice').classList.add('hidden');
          strike('Interruption: ' + reason);
        },
        onReturn: function () {
          if ($('#graceNotice')) $('#graceNotice').classList.add('hidden');
          if (session && $('#playState')) {
            $('#playState').textContent = 'Returned to study screen.';
          }
        }
      })
      : null;

    if (leaveMonitor) {
      leaveMonitor.bind();
    } else {
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) away('study page hidden');
      });
      window.addEventListener('pagehide', function () {
        if (session) {
          away('page closed or hidden');
          persist();
        }
      });
      window.addEventListener('blur', function () {
        if (document.visibilityState === 'visible') {
          setTimeout(function () {
            if (!document.hasFocus()) away('window focus lost');
          }, 2500);
        }
      });
    }
    window.addEventListener('beforeunload', function () {
      if (session) persist();
    });

    $('#awake').onchange = function () {
      if (wakeMgr) wakeMgr.setEnabled($('#awake').checked);
      persist();
    };

    $('#previewResource').onclick = previewDeclaredResource;
    if ($('#open')) {
      $('#open').onclick = function () {
        if (session) {
          recordResourceTamperAttempt('Blocked opening external link during locked session');
          return;
        }
        const res = previewDeclaredResource();
        if (res.ok && res.resource && res.resource.canonicalUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(res.resource.canonicalUrl, '_blank', 'noopener,noreferrer');
        }
      };
    }

    $('#analyse').onclick = analyze;
    $('#clear').onclick = function () {
      $('#routine').value = '';
      tasks = [];
      $('#tasks').innerHTML = '';
      $('#plan').textContent = '';
      updateMobileDashboard();
      persist();
    };
    $('#lock').onclick = prepareStudyPlan;
    if ($('#confirmStart')) $('#confirmStart').onclick = startPreparedSession;
    if ($('#confirmCancel')) $('#confirmCancel').onclick = cancelConfirm;
    if ($('#prevPlaylistItem')) {
      $('#prevPlaylistItem').onclick = function () {
        if (player && typeof player.previousVideo === 'function') player.previousVideo();
      };
    }
    if ($('#nextPlaylistItem')) {
      $('#nextPlaylistItem').onclick = function () {
        if (player && typeof player.nextVideo === 'function') player.nextVideo();
      };
    }

    $('#pause').onclick = function () {
      if (!session) return;
      const now = Date.now();
      if (session.status === STATES.ACTIVE) {
        if (checkpointsMod) checkpointsMod.pauseCheckpointSchedule(session.checkpointState, now);
        engine.pauseSession(session, now);
        clearInterval(interval);
        pauseMedia();
      } else if (session.status === STATES.READY) {
        engine.startSession(session, now, randomGap());
        startClock();
        resumeMedia();
      } else if (session.status === STATES.PAUSED || session.status === STATES.INTERRUPTED) {
        engine.resumeSession(session, now);
        if (session.status === STATES.ACTIVE) {
          if (checkpointsMod && (!session.checkpointState || !session.checkpointState.pending)) {
            if (!$('#checkpointsEnabled') || $('#checkpointsEnabled').checked) {
              checkpointsMod.resumeCheckpointSchedule(session.checkpointState, now, Number($('#frequency').value) || 8);
            }
          }
          startClock();
          resumeMedia();
        }
      }
      syncSessionUi();
      persist();
    };

    if ($('#nextTask')) {
      $('#nextTask').onclick = function () {
        if (!session || !Array.isArray(session.routineTasks)) return;
        const nextIdx = (Number(session.taskIndex) || 0) + 1;
        if (nextIdx >= session.routineTasks.length) return;
        const prevTask = session.task;
        session.taskIndex = nextIdx;
        session.task = session.routineTasks[nextIdx].title;
        idx = nextIdx;
        session.events.push({
          type: 'task-advanced',
          reason: prevTask + ' -> ' + session.task,
          at: Date.now()
        });
        syncSessionUi();
        persist();
      };
    }

    $('#done').onclick = function () {
      if (!session) return;
      if (waiting || session.status === STATES.CHECKPOINT_REQUIRED) {
        say('Answer the required checkpoint before completing. Confirm End Session below only if you want to abandon.');
      }
      if (confirm('End this session now? It will be saved as abandoned rather than completed.')) {
        finish(STATES.ABANDONED, 'Ended early by user');
      }
    };

    if ($('#reattachLocal')) {
      $('#reattachLocal').onchange = function () {
        const file = $('#reattachLocal').files && $('#reattachLocal').files[0];
        if (!file || !session) return;
        if (!file.type.startsWith('video/')) {
          alert('Choose a supported video file.');
          return;
        }
        if (localObjectURL) {
          try { URL.revokeObjectURL(localObjectURL); } catch (_err) {}
        }
        localObjectURL = URL.createObjectURL(file);
        $('#localPlayer').src = localObjectURL;
        $('#localPlayer').classList.remove('hidden');
        $('#player').classList.add('hidden');
        $('#playState').textContent = 'Local video re-attached · ' + file.name;
        syncSessionUi();
      };
    }

    $('#video').addEventListener('input', function () {
      if (session && session.status !== STATES.READY) {
        $('#video').value = session.sourceType === 'local' ? '' : session.source;
        recordResourceTamperAttempt('Blocked URL modification while session locked');
        return;
      }
      updateSetupStateTag();
    });
    if ($('#localFile')) {
      $('#localFile').addEventListener('change', function () {
        if (session && session.status !== STATES.READY) {
          recordResourceTamperAttempt('Blocked local file replacement while session locked');
          return;
        }
        previewDeclaredResource();
        updateSetupStateTag();
      });
    }
    $('#routine').addEventListener('input', updateSetupStateTag);

    $('#submitAnswer').onclick = answer;
    if ($('#answer')) {
      $('#answer').onkeydown = function (e) {
        if (e.key === 'Enter') answer();
      };
    }
    if ($('#reportQuestion')) $('#reportQuestion').onclick = reportCurrentQuestion;
    $('#send').onclick = send;
    $('#chat').onkeydown = function (e) {
      if (e.key === 'Enter') send();
    };

    if ($('#localRewind')) {
      $('#localRewind').onclick = function () {
        const lp = $('#localPlayer');
        if (lp) lp.currentTime = Math.max(0, (lp.currentTime || 0) - 10);
      };
    }
    if ($('#localForward')) {
      $('#localForward').onclick = function () {
        const lp = $('#localPlayer');
        if (lp) lp.currentTime = Math.min(lp.duration || Infinity, (lp.currentTime || 0) + 10);
      };
    }
    if ($('#localPlayPause')) {
      $('#localPlayPause').onclick = function () {
        const lp = $('#localPlayer');
        if (!lp) return;
        if (lp.paused) resumeMedia();
        else pauseMedia();
      };
    }
    $('#localPlayer').addEventListener('error', function () {
      const msg = 'Local video format error or unreadable file. Try MP4 (H.264) or WebM.';
      if ($('#playerErrorNotice')) {
        $('#playerErrorNotice').textContent = msg;
        $('#playerErrorNotice').classList.remove('hidden');
      }
      if ($('#playState')) $('#playState').textContent = msg;
      if (session) {
        session.events.push({ type: 'player-error', reason: msg, at: Date.now() });
        syncSessionUi();
        persist();
      }
    });

    if ($('#nativeConsent')) {
      $('#nativeConsent').onchange = function () {
        if (androidBridge) androidBridge.setConsent($('#nativeConsent').checked);
        persist();
      };
    }
    if ($('#openUsageSettings')) {
      $('#openUsageSettings').onclick = function () {
        if (!androidBridge) return;
        const res = androidBridge.requestUsageAccessSettings();
        if ($('#nativePermissionMsg')) $('#nativePermissionMsg').textContent = res.message;
      };
    }

    if ($('#exportData')) {
      $('#exportData').onclick = function () {
        const payload = securityMod ? securityMod.buildExportPayload(db) : db;
        const jsonStr = JSON.stringify(payload, null, 2);
        if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          const blob = new Blob([jsonStr], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'warden-study-export.json';
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
        }
      };
    }
    if ($('#deleteAllData')) {
      $('#deleteAllData').onclick = function () {
        if (session) {
          alert('Finish or end the active session before deleting local data.');
          return;
        }
        if (!confirm('Delete all Warden routines, settings, and study history from this browser?')) return;
        db = securityMod ? securityMod.sanitizeStorageDb({}) : { routine: '', history: [], settings: {} };
        tasks = [];
        $('#routine').value = '';
        $('#questionBank').value = '';
        if ($('#tasks')) $('#tasks').innerHTML = '';
        if ($('#plan')) $('#plan').textContent = 'Enter at least one task.';
        if ($('#lastOutcome')) $('#lastOutcome').classList.add('hidden');
        drawHistory();
        updateSetupStateTag();
        updateMobileDashboard();
        renderAndroidChecklist();
        try { localStorage.removeItem(STORE); } catch (_err) {}
      };
    }

    $('#localPlayer').addEventListener('ended', function () {
      if (session) {
        session.events.push({ type: 'local-video-ended', at: Date.now() });
        session.videoCompleted = true;
        persist();
      }
    });
    $('#localPlayer').addEventListener('timeupdate', function () {
      if (session) {
        const lp = $('#localPlayer');
        session.lastVideoTime = lp.currentTime;
        session.videoDuration = lp.duration || 0;
        updateVideoProgressDisplay(lp.currentTime, lp.duration, null);
      }
    });

    $('#themeToggle').onclick = function () {
      applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
      persist();
    };

    const navButtons = $$('.mobile-nav [data-tab]');
    navButtons.forEach(function (btn, btnIdx) {
      btn.onclick = function () {
        setMobileTab(btn.getAttribute('data-tab'));
      };
      btn.onkeydown = function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          const next = navButtons[(btnIdx + dir + navButtons.length) % navButtons.length];
          if (next) {
            setMobileTab(next.getAttribute('data-tab'));
            if (typeof next.focus === 'function') next.focus();
          }
        }
      };
    });

    $('#dashJump').onclick = function () {
      setMobileTab('study');
      const card = $('#studyCard');
      if (card && typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    async function handleInstallClick() {
      if (!pwaMgr) return;
      const result = await pwaMgr.promptInstall();
      if (!result.prompted) {
        const banner = $('#installBanner');
        if (banner && $('#installBannerText')) {
          $('#installBannerText').textContent = result.message;
          banner.classList.remove('hidden');
        } else {
          say(result.message);
        }
      }
    }

    $('#install').onclick = handleInstallClick;
    $('#installBannerBtn').onclick = handleInstallClick;
    $('#installDismiss').onclick = function () {
      installDismissed = true;
      $('#installBanner').classList.add('hidden');
    };
    $('#applyUpdate').onclick = function () {
      if (pwaMgr && pwaMgr.applyUpdate()) {
        window.location.reload();
      }
    };

    // Hydrate initial state (snapshot db.session before analyze() calls persist())
    const savedSession = db.session ? JSON.parse(JSON.stringify(db.session)) : null;
    $('#routine').value = db.routine || '';
    if (db.settings) {
      $('#frequency').value = db.settings.frequency || 8;
      $('#questionBank').value = db.settings.questions || '';
      $('#awake').checked = Boolean(db.settings.awake);
      if ($('#checkpointsEnabled')) $('#checkpointsEnabled').checked = db.settings.checkpointsEnabled !== false;
      if ($('#nativeConsent')) $('#nativeConsent').checked = Boolean(db.settings.nativeConsent);
      const r = db.settings.rules || {};
      if ($('#graceSeconds') && r.graceSeconds !== undefined) $('#graceSeconds').value = r.graceSeconds;
      if ($('#penaltyMinutes') && r.penaltyMinutes !== undefined) $('#penaltyMinutes').value = r.penaltyMinutes;
      if ($('#escalationThreshold') && r.escalationThreshold !== undefined) $('#escalationThreshold').value = r.escalationThreshold;
      if ($('#escalationPenaltyMinutes') && r.escalationPenaltyMinutes !== undefined) $('#escalationPenaltyMinutes').value = r.escalationPenaltyMinutes;
    }
    applyTheme(currentTheme);
    $('#strikes').textContent = '0';
    drawHistory();
    renderAndroidChecklist();
    if (androidBridge) androidBridge.queryStatus();
    analyze();
    ensureYouTubeApi();

    if (pwaMgr) {
      pwaMgr.init();
      pwaMgr.registerServiceWorker('./sw.js');
    }

    const restoredSession = savedSession && engine ? engine.restoreSession(savedSession, Date.now()) : null;
    if (restoredSession) {
      session = restoredSession;
      $('#locked').textContent = 'RESTORED · ' + session.source;
      $('#current').textContent = session.task || 'Study task';
      $('#playState').textContent = session.sourceType === 'local'
        ? 'Recovered local session after reload. Re-select your local video to continue playback.'
        : 'Recovered session after reload. Press Resume to continue timer and playback.';
      setStudyUiActive(true);
      setMobileTab('study');
      if (session.sourceType !== 'local' && session.yt) {
        ensureYouTubeApi();
        loadYT(session.yt);
      } else if (session.sourceType === 'local') {
        $('#player').classList.add('hidden');
      }
      if (wakeMgr) {
        wakeMgr.setEnabled($('#awake').checked);
        wakeMgr.setSessionActive(true);
      }
      syncSessionUi();
      startClock();
      persist();
    } else {
      if (db.session) {
        db.session = null;
        persist();
      }
      setStudyUiActive(false);
      setMobileTab('study');
    }

    return {
      getSession: function () { return session; },
      setMobileTab: setMobileTab,
      applyTheme: applyTheme,
      previewDeclaredResource: previewDeclaredResource,
      prepareStudyPlan: prepareStudyPlan,
      startPreparedSession: startPreparedSession,
      cancelConfirm: cancelConfirm,
      begin: begin,
      finish: finish,
      askCheckpoint: askCheckpoint,
      answer: answer,
      reportCurrentQuestion: reportCurrentQuestion,
      strike: strike,
      androidBridge: androidBridge,
      leaveMonitor: leaveMonitor,
      destroy: function () {
        clearInterval(interval);
        clearInterval(readInterval);
        if (leaveMonitor) leaveMonitor.destroy();
        if (wakeMgr) wakeMgr.destroy();
      }
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initBrowserApp);
    } else {
      initBrowserApp();
    }
  }

  return {
    STORE: STORE,
    MOBILE_TABS: MOBILE_TABS,
    esc: esc,
    parse: parse,
    getYT: getYT,
    formatTimer: formatTimer,
    resolveTheme: resolveTheme,
    initBrowserApp: initBrowserApp
  };
}));
