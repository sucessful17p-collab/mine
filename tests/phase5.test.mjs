import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const checkpoints = require(path.join(rootDir, 'checkpoints.js'));
const engine = require(path.join(rootDir, 'sessionEngine.js'));

test('Checkpoint bank parses user questions, built-in fallback, and excludes reported questions', () => {
  const fallback = checkpoints.parseQuestionBank('');
  assert.equal(fallback.length, checkpoints.DEFAULT_QUESTION_BANK.length);

  const custom = checkpoints.parseQuestionBank('What is O(1)? | constant time\nSummarize the proof');
  assert.equal(custom.length, 2);
  assert.equal(custom[0].expected, 'constant time');
  assert.equal(custom[1].expected, null);

  const picked = checkpoints.pickQuestion({
    userText: 'Q1\nQ2',
    reportedIds: ['user-1'],
    random: () => 0
  });
  assert.equal(picked.prompt, 'Q2');
});

test('Checkpoint answer evaluation handles empty, too-short, keyword match, and mismatch', () => {
  assert.equal(checkpoints.evaluateAnswer({ prompt: 'Q' }, '').evaluation, 'unanswered');
  assert.equal(checkpoints.evaluateAnswer({ prompt: 'Q' }, 'ok').evaluation, 'too-short');
  assert.equal(checkpoints.evaluateAnswer({ prompt: 'Q' }, 'Memoization avoids recomputation').evaluation, 'recorded');

  const kwCorrect = checkpoints.evaluateAnswer({ prompt: 'Q', expected: 'constant time; O(1)' }, 'It runs in constant time');
  assert.equal(kwCorrect.ok, true);
  assert.equal(kwCorrect.evaluation, 'correct');

  const kwWrong = checkpoints.evaluateAnswer({ prompt: 'Q', expected: 'constant time' }, 'linear scan');
  assert.equal(kwWrong.ok, true);
  assert.equal(kwWrong.evaluation, 'incorrect');
});

test('Checkpoint scheduler pauses/resumes remaining delay and keeps checkpoint events separate from strikes', () => {
  const t0 = 1_700_000_000_000;
  const session = engine.createSession({ durationMinutes: 15, declaredResourceId: 'vid1' }, t0);
  const nextAt = checkpoints.computeNextCheckpointAt(t0, 5, () => 0.5);
  engine.startSession(session, t0, nextAt);

  // Pause after 1 minute, resume 10 minutes later — remaining checkpoint delay must be preserved
  checkpoints.pauseCheckpointSchedule(session.checkpointState, t0 + 60_000);
  engine.pauseSession(session, t0 + 60_000);
  engine.resumeSession(session, t0 + 660_000);
  const resumedNext = checkpoints.resumeCheckpointSchedule(session.checkpointState, t0 + 660_000, 5);
  assert.equal(resumedNext - (t0 + 660_000), nextAt - (t0 + 60_000));

  // Trigger and answer checkpoint, verify completion allowed only after resolution
  engine.requireCheckpoint(session, 'Main idea?', t0 + 700_000);
  assert.equal(engine.completeSession(session, t0 + 710_000).ok, false);
  assert.equal(engine.resolveCheckpoint(session, 'Key takeaway recorded', t0 + 710_000).ok, true);
  assert.equal(engine.completeSession(session, t0 + 900_000).ok, true);
});
