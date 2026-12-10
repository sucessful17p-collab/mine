(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenSessionEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SESSION_STATES = Object.freeze({
    IDLE: 'IDLE',
    CONFIGURING: 'CONFIGURING',
    READY: 'READY',
    ACTIVE: 'ACTIVE',
    CHECKPOINT_REQUIRED: 'CHECKPOINT_REQUIRED',
    PAUSED: 'PAUSED',
    INTERRUPTED: 'INTERRUPTED',
    COMPLETED: 'COMPLETED',
    ABANDONED: 'ABANDONED'
  });

  const TERMINAL_STATES = new Set([SESSION_STATES.COMPLETED, SESSION_STATES.ABANDONED]);

  const TRANSITIONS = Object.freeze({
    [SESSION_STATES.IDLE]: [
      SESSION_STATES.CONFIGURING,
      SESSION_STATES.READY
    ],
    [SESSION_STATES.CONFIGURING]: [
      SESSION_STATES.IDLE,
      SESSION_STATES.READY,
      SESSION_STATES.ABANDONED
    ],
    [SESSION_STATES.READY]: [
      SESSION_STATES.CONFIGURING,
      SESSION_STATES.ACTIVE,
      SESSION_STATES.ABANDONED
    ],
    [SESSION_STATES.ACTIVE]: [
      SESSION_STATES.CHECKPOINT_REQUIRED,
      SESSION_STATES.PAUSED,
      SESSION_STATES.INTERRUPTED,
      SESSION_STATES.COMPLETED,
      SESSION_STATES.ABANDONED
    ],
    [SESSION_STATES.CHECKPOINT_REQUIRED]: [
      SESSION_STATES.ACTIVE,
      SESSION_STATES.PAUSED,
      SESSION_STATES.INTERRUPTED,
      SESSION_STATES.ABANDONED
    ],
    [SESSION_STATES.PAUSED]: [
      SESSION_STATES.ACTIVE,
      SESSION_STATES.INTERRUPTED,
      SESSION_STATES.ABANDONED
    ],
    [SESSION_STATES.INTERRUPTED]: [
      SESSION_STATES.ACTIVE,
      SESSION_STATES.CHECKPOINT_REQUIRED,
      SESSION_STATES.PAUSED,
      SESSION_STATES.ABANDONED
    ],
    [SESSION_STATES.COMPLETED]: [],
    [SESSION_STATES.ABANDONED]: []
  });

  function isValidState(state) {
    return Object.prototype.hasOwnProperty.call(SESSION_STATES, state);
  }

  function canTransition(fromState, toState) {
    if (!isValidState(fromState) || !isValidState(toState)) return false;
    return TRANSITIONS[fromState].includes(toState);
  }

  function assertTransition(fromState, toState) {
    if (!canTransition(fromState, toState)) {
      throw new Error('Invalid session state transition: ' + fromState + ' -> ' + toState);
    }
  }

  function generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  }

  function cloneSession(session) {
    return session ? JSON.parse(JSON.stringify(session)) : null;
  }

  function appendEvent(session, type, details, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    session.events = session.events || [];
    const entry = Object.assign({
      id: session.events.length + 1,
      type: type,
      at: ts
    }, details || {});
    session.events.push(entry);
    return entry;
  }

  function transitionState(session, nextState, eventType, details, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    const prevState = session.status;
    assertTransition(prevState, nextState);
    session.status = nextState;
    appendEvent(session, eventType || ('state:' + nextState), Object.assign({
      fromStatus: prevState,
      toStatus: nextState
    }, details || {}), ts);
    return session;
  }

  function computeRemainingMs(session, now) {
    if (!session) return 0;
    if (TERMINAL_STATES.has(session.status)) return 0;
    const ts = typeof now === 'number' ? now : Date.now();
    if (session.status === SESSION_STATES.ACTIVE && typeof session.deadline === 'number') {
      return Math.max(0, session.deadline - ts);
    }
    return Math.max(0, Number(session.remainingMs) || 0);
  }

  function computeProgressPct(session, now) {
    if (!session) return 0;
    const totalMs = Math.max(1, (Number(session.targetDurationMs) || (Number(session.duration) || 1) * 60000) + (Number(session.penaltyMs) || 0));
    const left = computeRemainingMs(session, now);
    return Math.min(100, Math.max(0, 100 * (1 - left / totalMs)));
  }

  function createSession(config, now) {
    const cfg = config || {};
    const ts = typeof now === 'number' ? now : Date.now();
    const durationMinutes = Math.max(1, Math.min(240, Math.round(Number(cfg.durationMinutes) || 25)));
    const targetDurationMs = durationMinutes * 60000;
    const initialStatus = cfg.ready === false ? SESSION_STATES.CONFIGURING : SESSION_STATES.READY;

    const session = {
      id: cfg.id || generateId(),
      status: initialStatus,
      createdAt: ts,
      startedAt: null,
      completedAt: null,
      duration: durationMinutes,
      targetDurationMs: targetDurationMs,
      remainingMs: targetDurationMs,
      activeSince: null,
      deadline: null,
      source: String(cfg.source || ''),
      sourceType: cfg.sourceType || 'video',
      declaredResourceId: String(cfg.declaredResourceId || cfg.source || ''),
      yt: cfg.yt || null,
      task: String(cfg.task || 'Study block'),
      checkpointState: {
        pending: false,
        question: null,
        triggeredAt: null,
        requiredCount: 0,
        answeredCount: 0,
        nextCheckpointAt: null
      },
      required: [],
      answers: [],
      strikeCount: 0,
      strikes: 0,
      penalty: 0,
      penaltyMs: 0,
      events: [],
      lastVideoTime: 0,
      videoCompleted: false
    };

    appendEvent(session, 'session-created', {
      toStatus: initialStatus,
      durationMinutes: durationMinutes,
      declaredResourceId: session.declaredResourceId
    }, ts);

    return session;
  }

  function markReady(session, updates, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (updates) {
      if (updates.durationMinutes !== undefined) {
        const dur = Math.max(1, Math.min(240, Math.round(Number(updates.durationMinutes) || 25)));
        session.duration = dur;
        session.targetDurationMs = dur * 60000;
        session.remainingMs = dur * 60000;
      }
      if (updates.source !== undefined) session.source = String(updates.source);
      if (updates.sourceType !== undefined) session.sourceType = updates.sourceType;
      if (updates.declaredResourceId !== undefined) session.declaredResourceId = String(updates.declaredResourceId);
      if (updates.yt !== undefined) session.yt = updates.yt;
      if (updates.task !== undefined) session.task = String(updates.task);
    }
    if (session.status === SESSION_STATES.READY) return session;
    return transitionState(session, SESSION_STATES.READY, 'session-ready', {
      declaredResourceId: session.declaredResourceId
    }, ts);
  }

  function startSession(session, now, nextCheckpointAt) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) throw new Error('Session is required to start.');
    if (session.status === SESSION_STATES.CONFIGURING) {
      transitionState(session, SESSION_STATES.READY, 'session-ready', {}, ts);
    }
    transitionState(session, SESSION_STATES.ACTIVE, 'session-started', {
      remainingMs: session.remainingMs
    }, ts);
    if (!session.startedAt) session.startedAt = ts;
    session.activeSince = ts;
    session.deadline = ts + Math.max(0, Number(session.remainingMs) || 0);
    if (typeof nextCheckpointAt === 'number') {
      session.checkpointState.nextCheckpointAt = nextCheckpointAt;
    }
    return session;
  }

  function pauseSession(session, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) throw new Error('Session is required to pause.');
    const left = computeRemainingMs(session, ts);
    session.remainingMs = left;
    session.activeSince = null;
    session.deadline = null;
    return transitionState(session, SESSION_STATES.PAUSED, 'session-paused', {
      remainingMs: left
    }, ts);
  }

  function resumeSession(session, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) throw new Error('Session is required to resume.');
    const left = Math.max(0, Number(session.remainingMs) || 0);
    if (session.checkpointState && session.checkpointState.pending) {
      session.activeSince = null;
      session.deadline = null;
      return transitionState(session, SESSION_STATES.CHECKPOINT_REQUIRED, 'session-resumed-to-checkpoint', {
        remainingMs: left
      }, ts);
    }
    transitionState(session, SESSION_STATES.ACTIVE, 'session-resumed', {
      remainingMs: left
    }, ts);
    session.activeSince = ts;
    session.deadline = ts + left;
    return session;
  }

  function interruptSession(session, reason, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) throw new Error('Session is required to interrupt.');
    if (TERMINAL_STATES.has(session.status)) return session;
    const left = computeRemainingMs(session, ts);
    session.remainingMs = left;
    session.activeSince = null;
    session.deadline = null;
    if (session.status === SESSION_STATES.INTERRUPTED) {
      appendEvent(session, 'interruption', { reason: reason || 'Interrupted', remainingMs: left }, ts);
      return session;
    }
    return transitionState(session, SESSION_STATES.INTERRUPTED, 'session-interrupted', {
      reason: reason || 'Interrupted',
      remainingMs: left
    }, ts);
  }

  function requireCheckpoint(session, question, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) throw new Error('Session is required for checkpoint.');
    const left = computeRemainingMs(session, ts);
    session.remainingMs = left;
    session.activeSince = null;
    session.deadline = null;
    session.checkpointState = session.checkpointState || {};
    session.checkpointState.pending = true;
    session.checkpointState.question = String(question || 'Write one key idea you just learned.');
    session.checkpointState.triggeredAt = ts;
    session.checkpointState.requiredCount = (session.checkpointState.requiredCount || 0) + 1;
    session.required = session.required || [];
    session.required.push(ts);
    return transitionState(session, SESSION_STATES.CHECKPOINT_REQUIRED, 'checkpoint-required', {
      question: session.checkpointState.question,
      remainingMs: left
    }, ts);
  }

  function resolveCheckpoint(session, answerText, now, nextCheckpointAt) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) throw new Error('Session is required to resolve checkpoint.');
    const trimmed = String(answerText || '').trim();
    if (!trimmed) {
      return { ok: false, reason: 'empty-answer' };
    }
    session.answers = session.answers || [];
    session.answers.push({
      question: session.checkpointState ? session.checkpointState.question : '',
      answer: trimmed,
      at: ts
    });
    if (Array.isArray(session.required) && session.required.length) {
      session.required.pop();
    }
    session.checkpointState = session.checkpointState || {};
    session.checkpointState.pending = false;
    session.checkpointState.answeredCount = (session.checkpointState.answeredCount || 0) + 1;
    session.checkpointState.question = null;
    if (typeof nextCheckpointAt === 'number') {
      session.checkpointState.nextCheckpointAt = nextCheckpointAt;
    }
    const left = Math.max(0, Number(session.remainingMs) || 0);
    transitionState(session, SESSION_STATES.ACTIVE, 'checkpoint-answered', {
      remainingMs: left
    }, ts);
    session.activeSince = ts;
    session.deadline = ts + left;
    return { ok: true, session: session };
  }

  function applyStrike(session, reason, penaltyMinutes, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session || TERMINAL_STATES.has(session.status)) return session;
    const mins = Math.max(0, Number(penaltyMinutes) || 0);
    const deltaMs = mins * 60000;
    session.strikeCount = (session.strikeCount || 0) + 1;
    session.strikes = session.strikeCount;
    session.penalty = (session.penalty || 0) + mins;
    session.penaltyMs = (session.penaltyMs || 0) + deltaMs;
    if (session.status === SESSION_STATES.ACTIVE && typeof session.deadline === 'number') {
      session.deadline += deltaMs;
      session.remainingMs = Math.max(0, session.deadline - ts);
    } else {
      session.remainingMs = Math.max(0, (Number(session.remainingMs) || 0) + deltaMs);
    }
    appendEvent(session, 'strike', {
      reason: String(reason || 'Policy interruption'),
      penaltyMinutes: mins,
      strikeCount: session.strikeCount,
      remainingMs: session.remainingMs
    }, ts);
    return session;
  }

  function completeSession(session, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) return { ok: false, reason: 'missing-session' };
    if (TERMINAL_STATES.has(session.status) || session.completedAt) {
      return { ok: false, reason: 'already-finished' };
    }
    if ((session.checkpointState && session.checkpointState.pending) || session.status === SESSION_STATES.CHECKPOINT_REQUIRED) {
      return { ok: false, reason: 'checkpoint-pending' };
    }
    if (!canTransition(session.status, SESSION_STATES.COMPLETED)) {
      return { ok: false, reason: 'invalid-transition' };
    }
    session.remainingMs = 0;
    session.activeSince = null;
    session.deadline = null;
    session.completedAt = ts;
    session.elapsed = session.startedAt ? Math.max(0, Math.floor((ts - session.startedAt) / 1000)) : 0;
    session.strikes = session.strikeCount || 0;
    session.videoCompleted = (session.events || []).some(function (e) {
      return e.type === 'video-ended' || e.type === 'local-video-ended';
    });
    transitionState(session, SESSION_STATES.COMPLETED, 'session-completed', {
      elapsed: session.elapsed,
      strikeCount: session.strikeCount
    }, ts);
    return { ok: true, session: session };
  }

  function abandonSession(session, reason, now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!session) return { ok: false, reason: 'missing-session' };
    if (TERMINAL_STATES.has(session.status) || session.completedAt) {
      return { ok: false, reason: 'already-finished' };
    }
    const left = computeRemainingMs(session, ts);
    session.remainingMs = left;
    session.activeSince = null;
    session.deadline = null;
    session.completedAt = ts;
    session.elapsed = session.startedAt ? Math.max(0, Math.floor((ts - session.startedAt) / 1000)) : 0;
    session.strikes = session.strikeCount || 0;
    session.videoCompleted = (session.events || []).some(function (e) {
      return e.type === 'video-ended' || e.type === 'local-video-ended';
    });
    transitionState(session, SESSION_STATES.ABANDONED, 'session-abandoned', {
      reason: String(reason || 'Ended early by user'),
      remainingMs: left,
      elapsed: session.elapsed
    }, ts);
    return { ok: true, session: session };
  }

  function restoreSession(saved, now) {
    if (!saved || !isValidState(saved.status)) return null;
    if (saved.status === SESSION_STATES.IDLE || TERMINAL_STATES.has(saved.status) || saved.completedAt) {
      return null;
    }

    const ts = typeof now === 'number' ? now : Date.now();
    const restored = cloneSession(saved);
    restored.events = restored.events || [];
    restored.checkpointState = restored.checkpointState || {
      pending: false,
      question: null,
      triggeredAt: null,
      requiredCount: 0,
      answeredCount: 0,
      nextCheckpointAt: null
    };
    restored.strikeCount = Number(restored.strikeCount ?? restored.strikes ?? 0);
    restored.strikes = restored.strikeCount;
    restored.penalty = Number(restored.penalty || 0);
    restored.penaltyMs = Number(restored.penaltyMs ?? restored.penalty * 60000);
    restored.targetDurationMs = Number(restored.targetDurationMs ?? (Number(restored.duration) || 25) * 60000);

    if (restored.status === SESSION_STATES.ACTIVE) {
      const left = typeof restored.deadline === 'number'
        ? Math.max(0, restored.deadline - ts)
        : Math.max(0, Number(restored.remainingMs) || 0);
      restored.remainingMs = left;
      restored.activeSince = null;
      restored.deadline = null;
      transitionState(restored, SESSION_STATES.INTERRUPTED, 'session-restored', {
        reason: 'Session restored after page reload',
        remainingMs: left
      }, ts);
    } else if (restored.status === SESSION_STATES.CHECKPOINT_REQUIRED) {
      restored.remainingMs = Math.max(0, Number(restored.remainingMs) || 0);
      restored.activeSince = null;
      restored.deadline = null;
      restored.checkpointState.pending = true;
      transitionState(restored, SESSION_STATES.INTERRUPTED, 'session-restored', {
        reason: 'Checkpoint session restored after reload',
        remainingMs: restored.remainingMs
      }, ts);
    } else {
      // PAUSED, INTERRUPTED, READY, CONFIGURING keep their exact status and frozen remainingMs.
      restored.remainingMs = Math.max(0, Number(restored.remainingMs) || 0);
      restored.activeSince = null;
      restored.deadline = null;
      appendEvent(restored, 'session-restored', {
        fromStatus: restored.status,
        toStatus: restored.status,
        reason: 'Session state restored after reload',
        remainingMs: restored.remainingMs
      }, ts);
    }

    return restored;
  }

  return {
    SESSION_STATES: SESSION_STATES,
    TERMINAL_STATES: TERMINAL_STATES,
    TRANSITIONS: TRANSITIONS,
    isValidState: isValidState,
    canTransition: canTransition,
    assertTransition: assertTransition,
    computeRemainingMs: computeRemainingMs,
    computeProgressPct: computeProgressPct,
    createSession: createSession,
    markReady: markReady,
    startSession: startSession,
    pauseSession: pauseSession,
    resumeSession: resumeSession,
    interruptSession: interruptSession,
    requireCheckpoint: requireCheckpoint,
    resolveCheckpoint: resolveCheckpoint,
    applyStrike: applyStrike,
    completeSession: completeSession,
    abandonSession: abandonSession,
    restoreSession: restoreSession
  };
}));
