(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenCheckpoints = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DEFAULT_QUESTION_BANK = Object.freeze([
    { id: 'builtin-1', prompt: 'What is the main concept explained in the last few minutes?', expected: null, source: 'builtin' },
    { id: 'builtin-2', prompt: 'Name one key term, formula, or rule you want to remember.', expected: null, source: 'builtin' },
    { id: 'builtin-3', prompt: 'Summarize the previous explanation in one clear sentence.', expected: null, source: 'builtin' },
    { id: 'builtin-4', prompt: 'Give one concrete example or application of what you just watched.', expected: null, source: 'builtin' },
    { id: 'builtin-5', prompt: 'What mistake or edge case should you avoid based on this section?', expected: null, source: 'builtin' },
    { id: 'builtin-6', prompt: 'Write one question you could test yourself with later from this segment.', expected: null, source: 'builtin' }
  ]);

  function parseQuestionBank(userText) {
    const lines = String(userText || '')
      .split(/\n/)
      .map(function (line) { return line.trim(); })
      .filter(Boolean);

    const userQuestions = lines.map(function (line, index) {
      const pipeIdx = line.indexOf('|');
      if (pipeIdx > 0) {
        const prompt = line.slice(0, pipeIdx).trim();
        const expected = line.slice(pipeIdx + 1).trim();
        return {
          id: 'user-' + (index + 1),
          prompt: prompt || line,
          expected: expected || null,
          source: 'user'
        };
      }
      return {
        id: 'user-' + (index + 1),
        prompt: line,
        expected: null,
        source: 'user'
      };
    });

    return userQuestions.length ? userQuestions : DEFAULT_QUESTION_BANK.slice();
  }

  function pickQuestion(opts) {
    const o = opts || {};
    const bank = parseQuestionBank(o.userText);
    const reportedSet = new Set(Array.isArray(o.reportedIds) ? o.reportedIds : []);
    const askedPrompts = new Set(Array.isArray(o.askedPrompts) ? o.askedPrompts : []);
    const rand = typeof o.random === 'function' ? o.random : Math.random;

    let pool = bank.filter(function (q) { return !reportedSet.has(q.id) && !reportedSet.has(q.prompt); });
    if (!pool.length) {
      pool = DEFAULT_QUESTION_BANK.filter(function (q) { return !reportedSet.has(q.id); });
    }
    if (!pool.length) {
      pool = DEFAULT_QUESTION_BANK.slice();
    }

    const unseen = pool.filter(function (q) { return !askedPrompts.has(q.prompt); });
    const candidates = unseen.length ? unseen : pool;
    const idx = Math.floor(rand() * candidates.length);
    return candidates[Math.max(0, Math.min(candidates.length - 1, idx))];
  }

  function evaluateAnswer(questionObj, rawAnswer) {
    const answer = String(rawAnswer || '').trim();
    if (!answer) {
      return {
        ok: false,
        evaluation: 'unanswered',
        feedback: 'Enter an answer before resuming playback.'
      };
    }

    const expected = questionObj && questionObj.expected ? String(questionObj.expected).trim() : '';
    if (expected) {
      const acceptedTokens = expected.split(/[;,]/).map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean);
      const lowerAns = answer.toLowerCase();
      const matched = acceptedTokens.some(function (tok) { return lowerAns.includes(tok); });
      return {
        ok: true,
        evaluation: matched ? 'correct' : 'incorrect',
        matched: matched,
        expected: expected,
        feedback: matched
          ? 'Answer matched expected key term.'
          : 'Recorded (expected keyword: ' + expected + '). Review this point if unsure.'
      };
    }

    if (answer.length < 3) {
      return {
        ok: false,
        evaluation: 'too-short',
        feedback: 'Write at least a few characters summarizing what you learned.'
      };
    }

    return {
      ok: true,
      evaluation: 'recorded',
      matched: null,
      expected: null,
      feedback: 'Checkpoint response recorded.'
    };
  }

  function computeNextCheckpointAt(now, frequencyMinutes, randomFn) {
    const ts = typeof now === 'number' ? now : Date.now();
    const mins = Math.max(1, Math.min(60, Number(frequencyMinutes) || 8));
    const rand = typeof randomFn === 'function' ? randomFn : Math.random;
    const jitter = 0.65 + rand() * 0.7;
    return ts + Math.round(mins * 60000 * jitter);
  }

  function pauseCheckpointSchedule(checkpointState, now) {
    if (!checkpointState || typeof checkpointState.nextCheckpointAt !== 'number') return;
    const ts = typeof now === 'number' ? now : Date.now();
    checkpointState.remainingCheckpointMs = Math.max(1000, checkpointState.nextCheckpointAt - ts);
  }

  function resumeCheckpointSchedule(checkpointState, now, frequencyMinutes) {
    if (!checkpointState) return null;
    const ts = typeof now === 'number' ? now : Date.now();
    if (typeof checkpointState.remainingCheckpointMs === 'number' && checkpointState.remainingCheckpointMs > 0) {
      checkpointState.nextCheckpointAt = ts + checkpointState.remainingCheckpointMs;
      checkpointState.remainingCheckpointMs = null;
    } else {
      checkpointState.nextCheckpointAt = computeNextCheckpointAt(ts, frequencyMinutes);
    }
    return checkpointState.nextCheckpointAt;
  }

  return {
    DEFAULT_QUESTION_BANK: DEFAULT_QUESTION_BANK,
    parseQuestionBank: parseQuestionBank,
    pickQuestion: pickQuestion,
    evaluateAnswer: evaluateAnswer,
    computeNextCheckpointAt: computeNextCheckpointAt,
    pauseCheckpointSchedule: pauseCheckpointSchedule,
    resumeCheckpointSchedule: resumeCheckpointSchedule
  };
}));
