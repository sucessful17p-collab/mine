import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const accountability = require(path.join(rootDir, 'accountability.js'));
const engine = require(path.join(rootDir, 'sessionEngine.js'));

test('Accountability rules normalize bounds and escalate repeated interruptions', () => {
  const rules = accountability.normalizeRules({
    graceSeconds: 10,
    cooldownSeconds: 15,
    penaltyMinutes: 2,
    escalationThreshold: 3,
    escalationPenaltyMinutes: 5
  });
  assert.equal(rules.graceSeconds, 10);
  assert.equal(rules.penaltyMinutes, 2);
  assert.equal(rules.escalationPenaltyMinutes, 5);

  const sess = engine.createSession({ durationMinutes: 25, declaredResourceId: 'vid1' }, 1000);
  engine.startSession(sess, 1000);
  assert.equal(accountability.calculatePenaltyForNextStrike(sess, rules), 2);
  engine.applyStrike(sess, 'First leave', 2, 2000);
  assert.equal(accountability.calculatePenaltyForNextStrike(sess, rules), 2);
  engine.applyStrike(sess, 'Second leave', 2, 3000);
  // 3rd strike reaches escalationThreshold -> 5 min penalty
  assert.equal(accountability.calculatePenaltyForNextStrike(sess, rules), 5);
  engine.applyStrike(sess, 'Third leave', 5, 4000);
  assert.equal(sess.penalty, 9);
  assert.equal(accountability.getStrikeHistory(sess).length, 3);
});

test('LeaveMonitor ignores iframe focus blur, cancels within grace, and confirms prolonged leave', async () => {
  const events = [];
  const docListeners = {};
  const winListeners = {};
  const fakeDoc = {
    hidden: false,
    visibilityState: 'visible',
    activeElement: { tagName: 'IFRAME' },
    hasFocus: () => false,
    addEventListener(t, fn) { docListeners[t] = fn; },
    removeEventListener(t) { delete docListeners[t]; }
  };
  const fakeWin = {
    addEventListener(t, fn) { winListeners[t] = fn; },
    removeEventListener(t) { delete winListeners[t]; }
  };

  let clock = 100_000;
  const monitor = accountability.createLeaveMonitor({
    doc: fakeDoc,
    win: fakeWin,
    now: () => clock,
    getRules: () => ({ graceSeconds: 1, cooldownSeconds: 3, penaltyMinutes: 2 }),
    isSessionActive: () => true,
    onGraceStart: (i) => events.push({ kind: 'grace-start', i }),
    onGraceCancel: (r) => events.push({ kind: 'grace-cancel', r }),
    onConfirmedLeave: (r) => events.push({ kind: 'strike', r })
  });
  monitor.bind();

  // 1. Blur while clicking YouTube IFRAME must NOT start grace or trigger strike
  winListeners.blur();
  assert.equal(monitor.isGracePending(), false);
  assert.equal(events.length, 0);

  // 2. Hidden tab starts grace, returning before grace expires cancels strike
  fakeDoc.hidden = true;
  fakeDoc.visibilityState = 'hidden';
  fakeDoc.activeElement = { tagName: 'BODY' };
  docListeners.visibilitychange();
  assert.equal(monitor.isGracePending(), true);
  fakeDoc.hidden = false;
  fakeDoc.visibilityState = 'visible';
  docListeners.visibilitychange();
  assert.equal(monitor.isGracePending(), false);
  assert.ok(events.some((e) => e.kind === 'grace-cancel'));
  assert.equal(events.some((e) => e.kind === 'strike'), false);

  // 3. Real prolonged leave beyond 1s grace triggers confirmed strike
  fakeDoc.hidden = true;
  fakeDoc.visibilityState = 'hidden';
  docListeners.visibilitychange();
  await new Promise((r) => setTimeout(r, 1100));
  assert.ok(events.some((e) => e.kind === 'strike'));

  // 4. pagehide confirms immediately after cooldown
  clock += 10_000;
  winListeners.pagehide();
  assert.equal(events.filter((e) => e.kind === 'strike').length, 2);
  monitor.destroy();
});
