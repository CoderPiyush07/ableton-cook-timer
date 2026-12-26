'use strict';
/** Session intention prototype tests. */
const assert = require('assert');
const { Tracker, cleanIntention } = require('../lib/tracker');

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
const T0 = new Date(2026, 11, 21, 10, 0, 0).getTime();
const MIN = 60000;

check('cleanIntention trims, single-lines, caps', () => {
  assert.strictEqual(cleanIntention('  finish\n chorus   drums '), 'finish chorus drums');
  assert.strictEqual(cleanIntention('x'.repeat(200)).length, 120);
  assert.strictEqual(cleanIntention(null), '');
});

check('draft intention adopted when session starts, pending outcome on close', () => {
  const t = new Tracker({}, { now: T0 });
  t.setIntention('finish chorus drums', T0);
  assert.strictEqual(t.snapshot().intention, 'finish chorus drums');
  t.update({ abletonOpen: true, focused: true }, T0 + MIN);
  // accrue in capped steps
  for (let i = 1; i <= 30; i++) t.update({ abletonOpen: true, focused: true }, T0 + MIN + i * 10000);
  t.update({ abletonOpen: false, focused: false }, T0 + 7 * MIN);
  const s = t.snapshot();
  assert.strictEqual(s.sessionMs, 0);
  assert.strictEqual(s.sessionsToday.length, 1);
  assert.strictEqual(s.sessionsToday[0].intention, 'finish chorus drums');
  assert.ok(s.sessionsToday[0].ms >= 290000, `ms=${s.sessionsToday[0].ms}`);
  assert.strictEqual(s.pendingOutcome.intention, 'finish chorus drums');
  t.setOutcome(s.pendingOutcome.id, 'kept');
  assert.strictEqual(t.snapshot().pendingOutcome, null);
  assert.strictEqual(t.snapshot().sessionsToday[0].outcome, 'kept');
});

check('skipping intention never blocks timer; short no-intention session dropped', () => {
  const t = new Tracker({}, { now: T0 });
  t.update({ abletonOpen: true, focused: true }, T0);
  t.update({ abletonOpen: true, focused: true }, T0 + 10000);
  t.update({ abletonOpen: false, focused: false }, T0 + 20000);
  assert.strictEqual(t.snapshot().sessionsToday.length, 0);
  assert.strictEqual(t.snapshot().pendingOutcome, null);
});

check('short session with an intention is kept and prompts for an outcome', () => {
  const t = new Tracker({}, { now: T0 });
  t.setIntention('check the routing', T0);
  t.update({ abletonOpen: true, focused: true }, T0 + 1000);
  t.update({ abletonOpen: false, focused: false }, T0 + 2000);
  const s = t.snapshot();
  assert.strictEqual(s.sessionsToday.length, 1);
  assert.strictEqual(s.sessionsToday[0].intention, 'check the routing');
  assert.ok(s.sessionsToday[0].ms < MIN);
  assert.ok(s.pendingOutcome);
  assert.strictEqual(s.pendingOutcome.intention, 'check the routing');
});

check('long no-intention session kept in history, no outcome prompt', () => {
  const t = new Tracker({}, { now: T0 });
  t.update({ abletonOpen: true, focused: true }, T0);
  for (let i = 1; i <= 12; i++) t.update({ abletonOpen: true, focused: true }, T0 + i * 10000);
  t.update({ abletonOpen: false, focused: false }, T0 + 130000);
  const s = t.snapshot();
  assert.strictEqual(s.sessionsToday.length, 1);
  assert.strictEqual(s.pendingOutcome, null);
});

check('outcome can change/clear; invalid outcome ignored to null', () => {
  const t = new Tracker({
    sessions: [{ id: 'a', date: '2026-12-21', intention: 'x', outcome: 'kept', startedAt: T0, endedAt: T0 + MIN, ms: MIN }],
  }, { now: T0 });
  t.setOutcome('a', 'revisit');
  assert.strictEqual(t.snapshot().sessionsToday[0].outcome, 'revisit');
  t.setOutcome('a', 'bogus');
  assert.strictEqual(t.snapshot().sessionsToday[0].outcome, null);
  t.setOutcome('missing', 'kept'); // no throw
});

check('serialize/restore round-trips sessions + draft', () => {
  const t = new Tracker({}, { now: T0 });
  t.setIntention('next idea', T0);
  const t2 = new Tracker(JSON.parse(JSON.stringify(t.serialize())), { now: T0 });
  assert.strictEqual(t2.snapshot().intention, 'next idea');
});

check('resetAll clears sessions', () => {
  const t = new Tracker({
    sessions: [{ id: 'a', date: '2026-12-21', intention: 'x', outcome: null, startedAt: T0, endedAt: T0, ms: MIN }],
  }, { now: T0 });
  t.resetAll(T0);
  assert.strictEqual(t.snapshot().sessionsToday.length, 0);
});

console.log(`\n${passed} intention checks passed`);
