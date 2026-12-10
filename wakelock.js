(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenWakeLock = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  /**
   * Creates a resilient Screen Wake Lock manager with graceful fallbacks when
   * the browser API is unsupported, blocked by permissions, or released by the OS.
   */
  function createWakeLockManager(options) {
    const opts = options || {};
    const nav = opts.nav !== undefined ? opts.nav : (typeof navigator !== 'undefined' ? navigator : null);
    const doc = opts.doc !== undefined ? opts.doc : (typeof document !== 'undefined' ? document : null);
    const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : function () {};

    let enabled = Boolean(opts.enabled);
    let sessionActive = Boolean(opts.sessionActive);
    let sentinel = null;
    let state = 'off';
    let message = 'Screen wake is off';

    function isSupported() {
      return Boolean(nav && 'wakeLock' in nav && nav.wakeLock && typeof nav.wakeLock.request === 'function');
    }

    function emit(nextState, nextMessage) {
      state = nextState;
      message = nextMessage;
      const snapshot = getState();
      onStatus(snapshot);
      return snapshot;
    }

    function getState() {
      return {
        supported: isSupported(),
        enabled: enabled,
        sessionActive: sessionActive,
        active: Boolean(sentinel),
        state: state,
        message: message
      };
    }

    async function release(silent) {
      const current = sentinel;
      sentinel = null;
      if (current && typeof current.release === 'function') {
        try {
          await current.release();
        } catch (_err) {
          // Ignore already-released sentinel errors.
        }
      }
      if (!silent) {
        return emit('off', 'Screen wake is off');
      }
      return getState();
    }

    async function acquire() {
      if (!enabled || !sessionActive) {
        return release(false);
      }
      if (!isSupported()) {
        return emit('unsupported', 'Screen wake not supported in this browser; device sleep settings still apply.');
      }
      if (doc && doc.visibilityState && doc.visibilityState !== 'visible') {
        return emit('waiting', 'Screen wake will resume when the study page is visible.');
      }
      if (sentinel && sentinel.released !== true) {
        return getState();
      }
      try {
        const nextSentinel = await nav.wakeLock.request('screen');
        sentinel = nextSentinel;
        if (nextSentinel && typeof nextSentinel.addEventListener === 'function') {
          nextSentinel.addEventListener('release', function () {
            if (sentinel === nextSentinel) {
              sentinel = null;
            }
            if (enabled && sessionActive) {
              emit('released', 'Screen wake released by browser or battery settings.');
            } else {
              emit('off', 'Screen wake is off');
            }
          });
        }
        return emit('active', 'Screen wake active · browser may release it under battery/system limits');
      } catch (_err) {
        sentinel = null;
        return emit('unavailable', 'Screen wake permission unavailable; timer still runs while page is open.');
      }
    }

    function setEnabled(nextEnabled) {
      enabled = Boolean(nextEnabled);
      if (!enabled) {
        return release(false);
      }
      if (sessionActive) {
        return acquire();
      }
      return emit('ready', isSupported()
        ? 'Screen wake armed · activates when study starts'
        : 'Screen wake not supported in this browser; device sleep settings still apply.');
    }

    function setSessionActive(nextActive) {
      sessionActive = Boolean(nextActive);
      if (!sessionActive) {
        return release(false);
      }
      if (enabled) {
        return acquire();
      }
      return emit('off', 'Screen wake is off');
    }

    function handleVisibilityChange() {
      if (!doc || doc.visibilityState === 'visible') {
        if (enabled && sessionActive && (!sentinel || sentinel.released === true)) {
          return acquire();
        }
      }
      return Promise.resolve(getState());
    }

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', handleVisibilityChange);
    }

    function destroy() {
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      return release(true);
    }

    return {
      isSupported: isSupported,
      acquire: acquire,
      release: release,
      setEnabled: setEnabled,
      setSessionActive: setSessionActive,
      handleVisibilityChange: handleVisibilityChange,
      getState: getState,
      destroy: destroy
    };
  }

  return {
    createWakeLockManager: createWakeLockManager
  };
}));
