(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenAccountability = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DEFAULT_RULES = Object.freeze({
    graceSeconds: 5,
    cooldownSeconds: 12,
    penaltyMinutes: 2,
    escalationThreshold: 3,
    escalationPenaltyMinutes: 4,
    strikeOnResourceAttempt: true
  });

  function normalizeRules(input) {
    const raw = input || {};
    const grace = clampInt(raw.graceSeconds, 0, 60, DEFAULT_RULES.graceSeconds);
    const cooldown = clampInt(raw.cooldownSeconds, 3, 120, DEFAULT_RULES.cooldownSeconds);
    const penalty = clampInt(raw.penaltyMinutes, 0, 15, DEFAULT_RULES.penaltyMinutes);
    const threshold = clampInt(raw.escalationThreshold, 2, 20, DEFAULT_RULES.escalationThreshold);
    const escalationPenalty = clampInt(raw.escalationPenaltyMinutes, penalty, 30, Math.max(penalty, DEFAULT_RULES.escalationPenaltyMinutes));
    return {
      graceSeconds: grace,
      cooldownSeconds: cooldown,
      penaltyMinutes: penalty,
      escalationThreshold: threshold,
      escalationPenaltyMinutes: escalationPenalty,
      strikeOnResourceAttempt: raw.strikeOnResourceAttempt !== false
    };
  }

  function clampInt(val, min, max, fallback) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.round(num)));
  }

  function calculatePenaltyForNextStrike(session, rules) {
    const r = normalizeRules(rules);
    const currentStrikes = Number(session && (session.strikeCount ?? session.strikes)) || 0;
    const nextNumber = currentStrikes + 1;
    if (nextNumber >= r.escalationThreshold) {
      return r.escalationPenaltyMinutes;
    }
    return r.penaltyMinutes;
  }

  function getStrikeHistory(session) {
    if (!session || !Array.isArray(session.events)) return [];
    return session.events.filter(function (ev) {
      return ev && ev.type === 'strike';
    });
  }

  /**
   * Monitors browser leave events (visibilitychange, pagehide, blur, focus)
   * with a grace period and iframe-focus protection to reduce false strikes.
   */
  function createLeaveMonitor(options) {
    const opts = options || {};
    const doc = opts.doc !== undefined ? opts.doc : (typeof document !== 'undefined' ? document : null);
    const win = opts.win !== undefined ? opts.win : (typeof window !== 'undefined' ? window : null);
    const getRules = typeof opts.getRules === 'function' ? opts.getRules : function () { return DEFAULT_RULES; };
    const isSessionActive = typeof opts.isSessionActive === 'function' ? opts.isSessionActive : function () { return false; };
    const onGraceStart = typeof opts.onGraceStart === 'function' ? opts.onGraceStart : function () {};
    const onGraceCancel = typeof opts.onGraceCancel === 'function' ? opts.onGraceCancel : function () {};
    const onConfirmedLeave = typeof opts.onConfirmedLeave === 'function' ? opts.onConfirmedLeave : function () {};
    const onReturn = typeof opts.onReturn === 'function' ? opts.onReturn : function () {};
    const nowFn = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };

    let graceTimer = null;
    let pendingReason = null;
    let lastStrikeAt = 0;

    function clearGrace(cancelled) {
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (pendingReason && cancelled) {
        onGraceCancel(pendingReason);
      }
      pendingReason = null;
    }

    function confirmStrike(reason, immediate) {
      if (!isSessionActive()) {
        clearGrace(false);
        return false;
      }
      const rules = normalizeRules(getRules());
      const now = nowFn();
      if (!immediate && now - lastStrikeAt < rules.cooldownSeconds * 1000) {
        clearGrace(false);
        return false;
      }
      if (immediate && now - lastStrikeAt < 2000) {
        clearGrace(false);
        return false;
      }
      lastStrikeAt = now;
      clearGrace(false);
      onConfirmedLeave(reason, rules);
      return true;
    }

    function scheduleLeave(reason) {
      if (!isSessionActive()) return false;
      const rules = normalizeRules(getRules());
      const now = nowFn();
      if (now - lastStrikeAt < rules.cooldownSeconds * 1000) {
        return false;
      }
      if (rules.graceSeconds <= 0) {
        return confirmStrike(reason, false);
      }
      if (pendingReason) return true;
      pendingReason = reason;
      onGraceStart({ reason: reason, graceSeconds: rules.graceSeconds });
      graceTimer = setTimeout(function () {
        graceTimer = null;
        const r = pendingReason || reason;
        pendingReason = null;
        // Double-check at expiry whether document is genuinely still away.
        if (!isSessionActive()) return;
        const stillHidden = doc && doc.hidden === true;
        const stillBlurred = doc && typeof doc.hasFocus === 'function' ? !doc.hasFocus() : true;
        const activeIsIframe = doc && doc.activeElement && doc.activeElement.tagName === 'IFRAME';
        if (!stillHidden && activeIsIframe) {
          onGraceCancel(r);
          return;
        }
        if (stillHidden || stillBlurred) {
          confirmStrike(r, false);
        } else {
          onGraceCancel(r);
        }
      }, rules.graceSeconds * 1000);
      return true;
    }

    function handleVisibilityChange() {
      if (!doc) return;
      if (doc.hidden) {
        scheduleLeave('Study tab or browser backgrounded');
      } else {
        const hadPending = Boolean(pendingReason);
        clearGrace(true);
        if (isSessionActive()) {
          onReturn({ recoveredWithinGrace: hadPending });
        }
      }
    }

    function handlePageHide() {
      if (!isSessionActive()) return;
      confirmStrike('Study page closed or navigated away', true);
    }

    function handleBlur() {
      if (!isSessionActive() || !doc) return;
      // Clicking into the embedded YouTube iframe triggers window blur while document stays visible.
      if (doc.visibilityState === 'visible' && doc.activeElement && doc.activeElement.tagName === 'IFRAME') {
        return;
      }
      if (doc.visibilityState === 'visible') {
        scheduleLeave('Browser window lost focus');
      }
    }

    function handleFocus() {
      const hadPending = Boolean(pendingReason);
      clearGrace(true);
      if (isSessionActive() && hadPending) {
        onReturn({ recoveredWithinGrace: true });
      }
    }

    function bind() {
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', handleVisibilityChange);
      }
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('pagehide', handlePageHide);
        win.addEventListener('blur', handleBlur);
        win.addEventListener('focus', handleFocus);
      }
    }

    function destroy() {
      clearGrace(false);
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('pagehide', handlePageHide);
        win.removeEventListener('blur', handleBlur);
        win.removeEventListener('focus', handleFocus);
      }
    }

    return {
      bind: bind,
      destroy: destroy,
      handleVisibilityChange: handleVisibilityChange,
      handlePageHide: handlePageHide,
      handleBlur: handleBlur,
      handleFocus: handleFocus,
      clearGrace: clearGrace,
      isGracePending: function () { return Boolean(pendingReason); }
    };
  }

  return {
    DEFAULT_RULES: DEFAULT_RULES,
    normalizeRules: normalizeRules,
    calculatePenaltyForNextStrike: calculatePenaltyForNextStrike,
    getStrikeHistory: getStrikeHistory,
    createLeaveMonitor: createLeaveMonitor
  };
}));
