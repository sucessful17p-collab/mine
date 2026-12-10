(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenAndroidBridge = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const ANDROID_SETUP_GUIDES = Object.freeze([
    {
      id: 'screen_pinning',
      title: 'Android Screen Pinning',
      summary: 'Pin Warden or YouTube so leaving requires holding Back + Overview and entering your device PIN.',
      steps: [
        'Open Android Settings -> Security & privacy -> More security settings -> App pinning.',
        'Turn on App pinning and enable "Ask for PIN before unpinning".',
        'Open Recents, tap the app icon above Warden (or YouTube), and choose Pin.'
      ],
      limitation: 'Guided OS configuration; a web browser cannot enable Screen Pinning for you.'
    },
    {
      id: 'focus_mode',
      title: 'Digital Wellbeing Focus Mode',
      summary: 'Pause distracting apps during your study blocks.',
      steps: [
        'Open Android Settings -> Digital Wellbeing & parental controls -> Focus mode.',
        'Select distracting apps (social feeds, games, short-form video apps).',
        'Tap Turn on now or configure a study schedule.'
      ],
      limitation: 'Managed by Android Digital Wellbeing; Warden cannot toggle Focus Mode directly.'
    },
    {
      id: 'family_link',
      title: 'Google Family Link (Guardian Controls)',
      summary: 'Stronger app-limit enforcement held by a parent or guardian account.',
      steps: [
        'Install or open Google Family Link on the guardian device.',
        'Set daily app limits or bedtime downtime for distracting apps.',
        'Require guardian approval for new app installs.'
      ],
      limitation: 'Requires parent/guardian supervision setup outside Warden.'
    },
    {
      id: 'accountability_partner',
      title: 'Accountability Partner Arrangement',
      summary: 'Share session summaries or restriction passcodes with a trusted person.',
      steps: [
        'Agree on study blocks and acceptable resources before starting.',
        'Export or share your honest Warden session history after finishing.',
        'Never store your device PIN inside Warden.'
      ],
      limitation: 'Social accountability relies on honest review, not automated lockouts.'
    }
  ]);

  const NATIVE_STATES = Object.freeze({
    UNAVAILABLE: 'unavailable',
    CONSENT_REQUIRED: 'consent_required',
    PERMISSION_DENIED: 'permission_denied',
    PERMISSION_REVOKED: 'permission_revoked',
    BACKGROUND_RESTRICTED: 'background_restricted',
    ACTIVE: 'active'
  });

  function createAndroidBridge(options) {
    const opts = options || {};
    const win = opts.win !== undefined ? opts.win : (typeof window !== 'undefined' ? window : null);
    const onNativeEvent = typeof opts.onNativeEvent === 'function' ? opts.onNativeEvent : function () {};
    const onStatusChange = typeof opts.onStatusChange === 'function' ? opts.onStatusChange : function () {};

    let activeToken = null;
    let consentGranted = Boolean(opts.consentGranted);
    let lastStatus = null;

    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('warden-native-event', function (ev) {
        if (ev && ev.detail) {
          handleIncomingNativePayload(ev.detail);
        }
      });
    }

    function getNativeHost() {
      if (!win) return null;
      const host = win.WardenAndroidNative;
      if (host && typeof host.getUsageAccessState === 'function') {
        return host;
      }
      return null;
    }

    function queryStatus() {
      const host = getNativeHost();
      if (!host) {
        lastStatus = {
          nativeAvailable: false,
          mode: 'browser-only',
          state: NATIVE_STATES.UNAVAILABLE,
          usageAccessGranted: false,
          backgroundRestricted: false,
          message: 'Browser-only monitoring active. Native Android UsageStats companion is not connected.'
        };
        onStatusChange(lastStatus);
        return lastStatus;
      }

      try {
        const raw = host.getUsageAccessState();
        const stateObj = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
        let state = NATIVE_STATES.ACTIVE;
        let message = 'Native Android Usage Access ready.';

        if (!consentGranted) {
          state = NATIVE_STATES.CONSENT_REQUIRED;
          message = 'Explicit consent required before requesting Usage Access.';
        } else if (stateObj.revoked) {
          state = NATIVE_STATES.PERMISSION_REVOKED;
          message = 'Usage Access was revoked in Android Settings. Re-grant to resume app-switch monitoring.';
        } else if (!stateObj.granted) {
          state = NATIVE_STATES.PERMISSION_DENIED;
          message = 'Usage Access permission not granted. Browser-level leave detection remains active.';
        } else if (stateObj.backgroundRestricted) {
          state = NATIVE_STATES.BACKGROUND_RESTRICTED;
          message = 'Android battery optimization restricts background monitoring; disable battery restrictions for reliable alerts.';
        }

        lastStatus = {
          nativeAvailable: true,
          mode: 'android-native',
          state: state,
          usageAccessGranted: Boolean(stateObj.granted && !stateObj.revoked),
          backgroundRestricted: Boolean(stateObj.backgroundRestricted),
          message: message
        };
      } catch (_err) {
        lastStatus = {
          nativeAvailable: false,
          mode: 'browser-only',
          state: NATIVE_STATES.UNAVAILABLE,
          usageAccessGranted: false,
          backgroundRestricted: false,
          message: 'Native companion connection error; falling back to browser monitoring.'
        };
      }
      onStatusChange(lastStatus);
      return lastStatus;
    }

    function setConsent(granted) {
      consentGranted = Boolean(granted);
      return queryStatus();
    }

    function requestUsageAccessSettings() {
      const host = getNativeHost();
      if (!host || typeof host.openUsageAccessSettings !== 'function') {
        return {
          opened: false,
          message: 'Open Android Settings -> Apps -> Special app access -> Usage access manually (only available in the native companion).'
        };
      }
      if (!consentGranted) {
        return {
          opened: false,
          message: 'Confirm Usage Access consent before opening Android settings.'
        };
      }
      host.openUsageAccessSettings();
      return { opened: true, message: 'Opened Android Usage Access settings.' };
    }

    function startSessionMonitoring(sessionId) {
      const host = getNativeHost();
      activeToken = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : 'native-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);

      const status = queryStatus();
      if (!host || !status.usageAccessGranted || !consentGranted) {
        return { started: false, token: null, status: status };
      }
      if (typeof host.startSessionMonitoring === 'function') {
        host.startSessionMonitoring(sessionId, activeToken);
      }
      return { started: true, token: activeToken, status: status };
    }

    function stopSessionMonitoring(sessionId) {
      const host = getNativeHost();
      activeToken = null;
      if (host && typeof host.stopSessionMonitoring === 'function') {
        try { host.stopSessionMonitoring(sessionId); } catch (_err) {}
      }
    }

    function handleIncomingNativePayload(payload) {
      if (!payload || typeof payload !== 'object') return { accepted: false, reason: 'invalid-payload' };
      if (!activeToken || payload.token !== activeToken) {
        return { accepted: false, reason: 'token-mismatch' };
      }
      const allowedEvents = ['foreground-app-switch', 'screen-locked', 'usage-permission-revoked', 'companion-terminated'];
      if (!allowedEvents.includes(payload.eventType)) {
        return { accepted: false, reason: 'unsupported-event' };
      }
      const cleanEvent = {
        source: 'android-native',
        eventType: payload.eventType,
        appCategory: String(payload.appCategory || 'other-app').slice(0, 48),
        at: typeof payload.at === 'number' ? payload.at : Date.now()
      };
      if (payload.eventType === 'usage-permission-revoked') {
        queryStatus();
      }
      onNativeEvent(cleanEvent);
      return { accepted: true, event: cleanEvent };
    }

    return {
      queryStatus: queryStatus,
      setConsent: setConsent,
      requestUsageAccessSettings: requestUsageAccessSettings,
      startSessionMonitoring: startSessionMonitoring,
      stopSessionMonitoring: stopSessionMonitoring,
      handleIncomingNativePayload: handleIncomingNativePayload,
      getLastStatus: function () { return lastStatus || queryStatus(); }
    };
  }

  return {
    ANDROID_SETUP_GUIDES: ANDROID_SETUP_GUIDES,
    NATIVE_STATES: NATIVE_STATES,
    createAndroidBridge: createAndroidBridge
  };
}));
