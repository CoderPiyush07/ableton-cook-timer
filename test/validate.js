'use strict';
/** Headless unit tests for tracker / ableton matching / discord IPC. */
const assert = require('assert');
const {
  Tracker, formatHMS, formatShort, buildDailySeries, summarizeHistory, dateKey,
} = require('../lib/tracker');
const { isAbletonProcessName, parsePollJson } = require('../lib/ableton');
const {
  OPCODES, encodePacket, PacketDecoder, handshakePayload,
  setActivityPayload, buildActivity, sanitizeAssetKey, DEFAULT_ASSET_KEY,
  LEGACY_DEFAULT_ASSET_KEY, resolveDiscordAssetKey,
  DEFAULT_DISCORD_CLIENT_ID, resolveDiscordClientId, ipcPaths,
  BUILT_IN_LOGO_URL, discordAppIconUrl, resolveBuiltInLogoUrl,
} = require('../lib/discord');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}
// Local-time helper: build timestamps without timezone surprises.
const T = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();
const SEC = 1000;

// ---------- process-name matching ----------
check('matches Ableton variants', () => {
  for (const n of [
    'Ableton Live 12 Suite', 'Ableton Live 11 Standard', 'Ableton Live 12 Intro',
    'Ableton Live 10 Lite', 'Ableton Live 12', 'Ableton Live 12 Suite.exe',
    'ableton live 12 suite', '  Ableton Live 12 Suite  ',
  ]) assert.strictEqual(isAbletonProcessName(n), true, n);
});
check('rejects non-Ableton processes', () => {
  for (const n of ['AbletonPush', 'Live', 'chrome', 'Discord', 'Ableton', '', null, 42,
    'My Ableton Live clone']) {
    assert.strictEqual(isAbletonProcessName(n), false, String(n));
  }
});
check('parsePollJson: focused / paused / closed / garbage', () => {
  assert.deepStrictEqual(
    parsePollJson('{"fg":"Ableton Live 12 Suite","ableton":["Ableton Live 12 Suite"],"chrome":true,"abletonHwnd":4242}'),
    { abletonOpen: true, focused: true, foreground: 'Ableton Live 12 Suite', abletonHwnd: 4242 });
  assert.deepStrictEqual(
    parsePollJson('{"fg":"chrome","ableton":["Ableton Live 12 Suite"],"chrome":true,"abletonHwnd":4242}'),
    { abletonOpen: true, focused: false, foreground: 'chrome', abletonHwnd: 4242 });
  assert.deepStrictEqual(
    parsePollJson('{"fg":"chrome","ableton":[],"chrome":true,"abletonHwnd":0}'),
    { abletonOpen: false, focused: false, foreground: 'chrome', abletonHwnd: 0 });
  // PowerShell 1-item array unwrapped to a string; old helper output
  // without the Focus Mode fields still parses with safe defaults.
  assert.deepStrictEqual(
    parsePollJson('{"fg":"Ableton Live 11 Standard","ableton":"Ableton Live 11 Standard"}'),
    { abletonOpen: true, focused: true, foreground: 'Ableton Live 11 Standard', abletonHwnd: 0 });
  // A stale/invalid hwnd is dropped when Ableton isn't open.
  assert.strictEqual(
    parsePollJson('{"fg":"Discord","ableton":[],"chrome":false,"abletonHwnd":"x"}').abletonHwnd, 0);
  assert.strictEqual(parsePollJson('not json'), null);
  assert.strictEqual(parsePollJson(''), null);
});

// ---------- formatting ----------
check('formatHMS / formatShort', () => {
  assert.strictEqual(formatHMS(0), '00:00:00');
  assert.strictEqual(formatHMS(3723000), '01:02:03');
  assert.strictEqual(formatHMS(27 * 3600 * SEC), '27:00:00');
  assert.strictEqual(formatShort(2 * 3600 * SEC + 14 * 60 * SEC), '2h 14m');
  assert.strictEqual(formatShort(25 * 60 * SEC), '25m');
  assert.strictEqual(formatShort(45000), '45s');
  assert.strictEqual(formatShort(0), '0m');
});

// ---------- focused-mode accumulation ----------
check('focused only: alt-tab pauses, return resumes', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  const step = (sample, secs) => { for (let i = 0; i < secs; i++) { t += SEC; tr.update(sample, t); } };
  tr.update({ abletonOpen: true, focused: true }, t);
  step({ abletonOpen: true, focused: true }, 60);   // 60s cooking
  step({ abletonOpen: true, focused: false }, 120); // 2m alt-tabbed: no count
  // +1s: the interval ending at the first "paused" sample was still focused
  // when it began — inherent 1s poll granularity, symmetric on resume.
  assert.strictEqual(tr.snapshot().sessionMs, 61000);
  assert.strictEqual(tr.snapshot().status, 'paused');
  step({ abletonOpen: true, focused: true }, 30);   // back: resumes
  const s = tr.snapshot();
  assert.strictEqual(s.sessionMs, 90000);
  assert.strictEqual(s.todayMs, 90000);
  assert.strictEqual(s.weekMs, 90000);
  assert.strictEqual(s.allTimeMs, 90000);
  assert.strictEqual(s.status, 'cooking');
});
check('session resets when Ableton closes; totals keep', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 45; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  t += SEC; tr.update({ abletonOpen: false, focused: false }, t);
  const s = tr.snapshot();
  assert.strictEqual(s.sessionMs, 0);
  assert.strictEqual(s.todayMs, 46000); // incl. the final second before close seen
  assert.strictEqual(s.status, 'closed');
});
check('open mode counts while alt-tabbed', () => {
  const tr = new Tracker({ mode: 'open' }, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  tr.update({ abletonOpen: true, focused: false }, t);
  for (let i = 0; i < 90; i++) { t += SEC; tr.update({ abletonOpen: true, focused: false }, t); }
  assert.strictEqual(tr.snapshot().sessionMs, 90000);
  assert.strictEqual(tr.snapshot().status, 'cooking');
});
check('mode switch settles accrued time correctly', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  tr.update({ abletonOpen: true, focused: false }, t);
  for (let i = 0; i < 10; i++) { t += SEC; tr.update({ abletonOpen: true, focused: false }, t); }
  assert.strictEqual(tr.snapshot().sessionMs, 0); // focused mode, not focused
  tr.setMode('open', t);
  for (let i = 0; i < 10; i++) { t += SEC; tr.update({ abletonOpen: true, focused: false }, t); }
  assert.strictEqual(tr.snapshot().sessionMs, 10000);
});
check('sleep/stall gap is capped, not fully credited', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 12) });
  const t0 = T(2026, 12, 19, 12);
  tr.update({ abletonOpen: true, focused: true }, t0);
  tr.update({ abletonOpen: true, focused: true }, t0 + 3600 * SEC); // 1h gap
  assert.strictEqual(tr.snapshot().sessionMs, 10000); // cap
});
check('pauseUnknown freezes without resetting session', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 20; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  for (let i = 0; i < 60; i++) { t += SEC; tr.pauseUnknown(t); }
  // 20000 + 1s interval that was still cooking when detection dropped.
  assert.strictEqual(tr.snapshot().sessionMs, 21000);
  assert.strictEqual(tr.snapshot().status, 'unknown');
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 5; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  assert.strictEqual(tr.snapshot().sessionMs, 26000);
});

// ---------- day / week rollover ----------
check('midnight split: today resets, all-time keeps both sides', () => {
  // Sat 2026-12-19 23:59:30 -> Sun 2026-12-20 00:00:30, cooking throughout.
  const tr = new Tracker({}, { now: T(2026, 12, 19, 23, 59, 30) });
  let t = T(2026, 12, 19, 23, 59, 30);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 60; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  const s = tr.snapshot();
  assert.strictEqual(s.todayMs, 30000);   // only the post-midnight half
  assert.strictEqual(s.allTimeMs, 60000);
  assert.strictEqual(s.sessionMs, 60000); // session survives midnight
});
check('week rollover on Monday', () => {
  // Sun 2026-12-20 23:59:30 -> Mon 2026-12-21 00:00:30.
  const tr = new Tracker(
    { weekMs: 5 * 3600 * SEC, todayMs: 3600 * SEC, allTimeMs: 9 * 3600 * SEC,
      todayDate: '2026-12-20', weekStart: '2026-12-14' },
    { now: T(2026, 12, 20, 23, 59, 30) });
  let t = T(2026, 12, 20, 23, 59, 30);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 60; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  const s = tr.snapshot();
  assert.strictEqual(s.weekMs, 30000); // new week: only post-midnight part
  assert.strictEqual(s.todayMs, 30000);
});
check('restored state: stale today/week reset on load', () => {
  const tr = new Tracker(
    { todayMs: 123000, weekMs: 456000, allTimeMs: 789000, sessionMs: 60000,
      todayDate: '2026-12-01', weekStart: '2026-11-30' },
    { now: T(2026, 12, 19, 12) });
  const s = tr.snapshot();
  assert.strictEqual(s.todayMs, 0);
  assert.strictEqual(s.weekMs, 0);
  assert.strictEqual(s.allTimeMs, 789000);
});
check('restored session clears if Ableton closed while app was away', () => {
  const tr = new Tracker({ sessionMs: 600000 }, { now: T(2026, 12, 19, 12) });
  tr.update({ abletonOpen: false, focused: false }, T(2026, 12, 19, 12));
  assert.strictEqual(tr.snapshot().sessionMs, 0);
});
check('resetSession / resetAll', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 30; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  tr.resetSession(t);
  assert.strictEqual(tr.snapshot().sessionMs, 0);
  assert.strictEqual(tr.snapshot().todayMs, 30000);
  tr.resetAll(t);
  const s = tr.snapshot();
  assert.deepStrictEqual([s.sessionMs, s.todayMs, s.weekMs, s.allTimeMs], [0, 0, 0, 0]);
});
check('serialize round-trips', () => {
  const a = new Tracker({ mode: 'open' }, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  a.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 12; i++) { t += SEC; a.update({ abletonOpen: true, focused: true }, t); }
  const b = new Tracker(a.serialize(), { now: t });
  assert.strictEqual(b.snapshot().sessionMs, 12000);
  assert.strictEqual(b.snapshot().mode, 'open');
});

// ---------- daily / hourly history + graph stats ----------
check('history + hourly accumulate; midnight splits across days and hours', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 23, 59, 30) });
  let t = T(2026, 12, 19, 23, 59, 30);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 60; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  const s = tr.snapshot();
  assert.strictEqual(Math.round(s.history['2026-12-19']), 30000);
  assert.strictEqual(Math.round(s.history['2026-12-20']), 30000);
  assert.strictEqual(Math.round(s.hourlyToday[0]), 30000); // post-midnight hour
  assert.strictEqual(s.hourlyToday.reduce((a, b) => a + b, 0), 30000);
});
check('hourly buckets split on the hour', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 14, 59, 30) });
  let t = T(2026, 12, 19, 14, 59, 30);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 60; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  const s = tr.snapshot();
  assert.strictEqual(Math.round(s.hourlyToday[14]), 30000);
  assert.strictEqual(Math.round(s.hourlyToday[15]), 30000);
  assert.strictEqual(Math.round(s.history['2026-12-19']), 60000);
});
check('migration: old save without history seeds from today, totals kept', () => {
  const tr = new Tracker(
    { todayMs: 3600 * SEC, weekMs: 5 * 3600 * SEC, allTimeMs: 9 * 3600 * SEC,
      todayDate: '2026-12-19', weekStart: '2026-12-14' },
    { now: T(2026, 12, 19, 12) });
  const s = tr.snapshot();
  assert.strictEqual(s.history['2026-12-19'], 3600 * SEC);
  assert.strictEqual(s.todayMs, 3600 * SEC);
  assert.strictEqual(s.weekMs, 5 * 3600 * SEC);
  assert.strictEqual(s.allTimeMs, 9 * 3600 * SEC);
});
check('migration: stale today seeds its own date, today resets', () => {
  const tr = new Tracker(
    { todayMs: 1800 * SEC, allTimeMs: 1800 * SEC, todayDate: '2026-12-17', weekStart: '2026-12-14' },
    { now: T(2026, 12, 19, 12) });
  const s = tr.snapshot();
  assert.strictEqual(s.history['2026-12-17'], 1800 * SEC);
  assert.strictEqual(s.todayMs, 0);
  assert.strictEqual(s.allTimeMs, 1800 * SEC);
});
check('buildDailySeries: missing days are 0, today flagged, order oldest->newest', () => {
  const now = T(2026, 12, 19, 12); // Saturday
  const series = buildDailySeries(
    { '2026-12-19': 3600000, '2026-12-17': 1800000, '2026-12-01': 999000, junk: 5 }, now, 7);
  assert.strictEqual(series.length, 7);
  assert.strictEqual(series[0].date, '2026-12-13');
  assert.deepStrictEqual(series.map((d) => d.ms), [0, 0, 0, 0, 1800000, 0, 3600000]);
  assert.strictEqual(series[6].isToday, true);
  assert.strictEqual(series[5].isToday, false);
  const s14 = buildDailySeries({}, now, 14);
  assert.strictEqual(s14.length, 14);
  assert.strictEqual(s14[13].date, dateKey(new Date(now)));
});
check('summarizeHistory: last7, average, best day, streak', () => {
  const now = T(2026, 12, 19, 12);
  const sum = summarizeHistory({
    '2026-12-19': 3600000, '2026-12-18': 7200000, '2026-12-17': 1800000,
    '2026-12-15': 900000, '2026-11-01': 10800000,
  }, now);
  assert.strictEqual(sum.last7Ms, 3600000 + 7200000 + 1800000 + 900000);
  assert.strictEqual(sum.dailyAverageMs, Math.round(sum.last7Ms / 7));
  assert.strictEqual(sum.activeDays, 4);
  assert.deepStrictEqual(sum.bestDay, { date: '2026-11-01', ms: 10800000 });
  assert.strictEqual(sum.streak, 3);
  // Today not started yet: streak still counts back from yesterday.
  const sum2 = summarizeHistory({ '2026-12-18': 1000, '2026-12-17': 1000 }, now);
  assert.strictEqual(sum2.streak, 2);
  assert.strictEqual(summarizeHistory({}, now).streak, 0);
  assert.strictEqual(summarizeHistory({}, now).bestDay, null);
});
check('resetAll clears history; serialize round-trips history', () => {
  const tr = new Tracker({}, { now: T(2026, 12, 19, 12) });
  let t = T(2026, 12, 19, 12);
  tr.update({ abletonOpen: true, focused: true }, t);
  for (let i = 0; i < 30; i++) { t += SEC; tr.update({ abletonOpen: true, focused: true }, t); }
  const restored = new Tracker(tr.serialize(), { now: t });
  assert.strictEqual(Math.round(restored.snapshot().history['2026-12-19']), 30000);
  assert.strictEqual(Math.round(restored.snapshot().hourlyToday[12]), 30000);
  tr.resetAll(t);
  assert.deepStrictEqual(tr.snapshot().history, {});
  assert.strictEqual(tr.snapshot().hourlyToday.reduce((a, b) => a + b, 0), 0);
});

// ---------- discord IPC ----------
check('packet encode/decode round-trip, incl. split chunks', () => {
  const payload = handshakePayload('123456789012345678');
  const buf = encodePacket(OPCODES.HANDSHAKE, payload);
  assert.strictEqual(buf.readInt32LE(0), 0);
  assert.strictEqual(buf.readInt32LE(4), buf.length - 8);
  const dec = new PacketDecoder();
  assert.deepStrictEqual(dec.push(buf.subarray(0, 5)), []); // partial header
  const out = dec.push(buf.subarray(5));
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].op, OPCODES.HANDSHAKE);
  assert.deepStrictEqual(out[0].payload, { v: 1, client_id: '123456789012345678' });
});
check('two packets in one chunk decode both', () => {
  const dec = new PacketDecoder();
  const both = Buffer.concat([
    encodePacket(OPCODES.FRAME, { cmd: 'A' }),
    encodePacket(OPCODES.FRAME, { cmd: 'B' }),
  ]);
  const out = dec.push(both);
  assert.deepStrictEqual(out.map((p) => p.payload.cmd), ['A', 'B']);
});
check('SET_ACTIVITY payload shape', () => {
  const p = setActivityPayload(4242, { details: 'x' });
  assert.strictEqual(p.cmd, 'SET_ACTIVITY');
  assert.strictEqual(p.args.pid, 4242);
  assert.deepStrictEqual(p.args.activity, { details: 'x' });
  assert.ok(typeof p.nonce === 'string' && p.nonce.length > 0);
  const clear = setActivityPayload(4242, null);
  assert.strictEqual(clear.args.activity, null);
});
check('buildActivity: cooking has elapsed start, paused has none, closed clears', () => {
  const now = T(2026, 12, 19, 14);
  const cooking = buildActivity(
    { abletonOpen: true, counting: true, sessionMs: 30 * 60 * SEC, todayMs: 2 * 3600 * SEC + 14 * 60 * SEC }, now);
  assert.match(cooking.details, /Cooking in Ableton Live/);
  assert.match(cooking.state, /Today: 2h 14m/);
  assert.strictEqual(cooking.timestamps.start, Math.floor((now - 30 * 60 * SEC) / 1000));
  const paused = buildActivity(
    { abletonOpen: true, counting: false, sessionMs: 30 * 60 * SEC, todayMs: 3600 * SEC }, now);
  assert.match(paused.details, /paused/);
  assert.strictEqual(paused.timestamps, undefined);
  assert.strictEqual(buildActivity({ abletonOpen: false, counting: false, sessionMs: 0, todayMs: 0 }, now), null);
});
check('buildActivity: default sends built-in logo URL (cooking + paused)', () => {
  const now = T(2026, 12, 19, 14);
  // External HTTPS URL of the shared Discord app's icon. Omitting assets
  // showed a question-mark placeholder on a real client, and the shared
  // app has no uploaded art assets, so the URL is sent directly.
  assert.strictEqual(
    BUILT_IN_LOGO_URL,
    'https://cdn.discordapp.com/app-icons/1583751344966078528/c43900d785858a1414a1552c1cf1f404.png?size=1024');
  const cooking = buildActivity(
    { abletonOpen: true, counting: true, sessionMs: 60000, todayMs: 3600000 }, now);
  assert.deepStrictEqual(cooking.assets,
    { large_image: BUILT_IN_LOGO_URL, large_text: 'Ableton Live' });
  const paused = buildActivity(
    { abletonOpen: true, counting: false, sessionMs: 60000, todayMs: 3600000 }, now);
  assert.deepStrictEqual(paused.assets,
    { large_image: BUILT_IN_LOGO_URL, large_text: 'Ableton Live' });
  // A runtime-resolved current icon URL replaces the hardcoded fallback.
  const fresh = 'https://cdn.discordapp.com/app-icons/1583751344966078528/abc123.png?size=1024';
  assert.strictEqual(
    buildActivity({ abletonOpen: true, counting: true, sessionMs: 1, todayMs: 1 }, now, '', fresh)
      .assets.large_image, fresh);
  assert.strictEqual(DEFAULT_ASSET_KEY, '');
  assert.strictEqual(sanitizeAssetKey(undefined), '');
  assert.strictEqual(resolveDiscordAssetKey(undefined), '');
  assert.strictEqual(resolveDiscordAssetKey(null), '');
  assert.strictEqual(resolveDiscordAssetKey(''), '');
});
check('asset key migration: saved legacy "ableton" becomes empty, custom respected', () => {
  assert.strictEqual(LEGACY_DEFAULT_ASSET_KEY, 'ableton');
  // v1.1/v1.2.0 saved this automatically; it points at a non-existent art
  // asset and blanks the logo, so it migrates to the built-in logo URL.
  assert.strictEqual(resolveDiscordAssetKey('ableton'), '');
  assert.strictEqual(resolveDiscordAssetKey('  Ableton '), '');
  // Explicitly saved by this version (Advanced field) is respected.
  assert.strictEqual(resolveDiscordAssetKey('ableton', true), 'ableton');
  // Other custom keys are always respected.
  assert.strictEqual(resolveDiscordAssetKey('my_icon-2'), 'my_icon-2');
  // And a migrated-empty key produces the built-in logo URL.
  const now = T(2026, 12, 19, 14);
  const snap = { abletonOpen: true, counting: true, sessionMs: 60000, todayMs: 3600000 };
  assert.strictEqual(
    buildActivity(snap, now, resolveDiscordAssetKey('ableton')).assets.large_image,
    BUILT_IN_LOGO_URL);
  // Saved image URLs survive migration untouched.
  const url = 'https://cdn.example.com/icons/My-Logo.PNG?size=512&v=2';
  assert.strictEqual(resolveDiscordAssetKey(`  ${url}  `), url);
});
check('buildActivity: custom asset key is used and sanitised', () => {
  const now = T(2026, 12, 19, 14);
  const snap = { abletonOpen: true, counting: true, sessionMs: 60000, todayMs: 3600000 };
  assert.strictEqual(buildActivity(snap, now, 'my_icon-2').assets.large_image, 'my_icon-2');
  assert.strictEqual(buildActivity(snap, now, '  My Icon! ').assets.large_image, 'my_icon');
  assert.strictEqual(sanitizeAssetKey('Ableton Logo.PNG'), 'ableton_logopng');
});
check('buildActivity: custom image URL override passes through unmangled', () => {
  const now = T(2026, 12, 19, 14);
  const snap = { abletonOpen: true, counting: false, sessionMs: 60000, todayMs: 3600000 };
  const url = 'https://cdn.example.com/icons/My-Logo.PNG?size=512&v=2';
  assert.strictEqual(sanitizeAssetKey(`  ${url}  `), url);
  assert.strictEqual(buildActivity(snap, now, `  ${url}  `).assets.large_image, url);
  assert.strictEqual(
    sanitizeAssetKey('http://example.com/a_b-c.png'), 'http://example.com/a_b-c.png');
});
check('buildActivity: empty asset key uses built-in logo URL', () => {
  const now = T(2026, 12, 19, 14);
  const snap = { abletonOpen: true, counting: true, sessionMs: 60000, todayMs: 3600000 };
  assert.strictEqual(buildActivity(snap, now, '').assets.large_image, BUILT_IN_LOGO_URL);
  assert.strictEqual(buildActivity(snap, now, '   ').assets.large_image, BUILT_IN_LOGO_URL);
  assert.strictEqual(buildActivity(snap, now, null).assets.large_image, BUILT_IN_LOGO_URL);
  assert.strictEqual(sanitizeAssetKey(''), '');
});
check('embedded Discord ID: used when no custom ID saved (incl. migrated empty)', () => {
  assert.match(DEFAULT_DISCORD_CLIENT_ID, /^\d{17,20}$/);
  assert.strictEqual(resolveDiscordClientId(undefined), DEFAULT_DISCORD_CLIENT_ID);
  assert.strictEqual(resolveDiscordClientId(null), DEFAULT_DISCORD_CLIENT_ID);
  // Existing installs saved an empty ID before the embedded default existed:
  // that must mean "automatic", never "disabled".
  assert.strictEqual(resolveDiscordClientId(''), DEFAULT_DISCORD_CLIENT_ID);
  assert.strictEqual(resolveDiscordClientId('   '), DEFAULT_DISCORD_CLIENT_ID);
});
check('custom Discord ID is respected; reset-to-default returns to embedded', () => {
  const custom = '123456789012345678';
  assert.strictEqual(resolveDiscordClientId(custom), custom);
  assert.strictEqual(resolveDiscordClientId(`  ${custom}  `), custom);
  // "Reset to default" clears the saved custom ID back to empty.
  assert.strictEqual(resolveDiscordClientId(''), DEFAULT_DISCORD_CLIENT_ID);
});
check('ipc pipe paths', () => {
  const win = ipcPaths('win32', {});
  assert.strictEqual(win.length, 10);
  assert.strictEqual(win[0], '\\\\.\\pipe\\discord-ipc-0');
  assert.strictEqual(win[9], '\\\\.\\pipe\\discord-ipc-9');
});

// Async: built-in logo resolver (mocked fetch, no network in tests).
(async () => {
  // Resolver timeout timers are unref'd (app must not be kept alive by
  // them); hold the test process open until the async checks finish.
  const keepAlive = setInterval(() => {}, 1000);
  const freshHash = '0123456789abcdef0123456789abcdef';
  let requestedUrl = '';
  const okFetch = async (url) => {
    requestedUrl = url;
    return { ok: true, json: async () => ({ id: DEFAULT_DISCORD_CLIENT_ID, icon: freshHash }) };
  };
  assert.strictEqual(
    await resolveBuiltInLogoUrl({ fetchImpl: okFetch }),
    `https://cdn.discordapp.com/app-icons/${DEFAULT_DISCORD_CLIENT_ID}/${freshHash}.png?size=1024`);
  assert.strictEqual(
    requestedUrl,
    `https://discord.com/api/v10/applications/${DEFAULT_DISCORD_CLIENT_ID}/rpc`);
  // Every failure mode falls back to the hardcoded logo, never throws.
  assert.strictEqual(
    await resolveBuiltInLogoUrl({ fetchImpl: async () => ({ ok: false, json: async () => ({}) }) }),
    BUILT_IN_LOGO_URL);
  assert.strictEqual(
    await resolveBuiltInLogoUrl({ fetchImpl: async () => { throw new Error('offline'); } }),
    BUILT_IN_LOGO_URL);
  assert.strictEqual(
    await resolveBuiltInLogoUrl({ fetchImpl: async () => ({ ok: true, json: async () => ({ icon: null }) }) }),
    BUILT_IN_LOGO_URL);
  assert.strictEqual(
    await resolveBuiltInLogoUrl({ fetchImpl: async () => ({ ok: true, json: async () => ({ icon: '../evil' }) }) }),
    BUILT_IN_LOGO_URL);
  assert.strictEqual(await resolveBuiltInLogoUrl({ fetchImpl: null }), BUILT_IN_LOGO_URL);
  // Timeout: a fetch that only settles on abort still resolves to fallback.
  const hangingFetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  assert.strictEqual(
    await resolveBuiltInLogoUrl({ fetchImpl: hangingFetch, timeoutMs: 20 }),
    BUILT_IN_LOGO_URL);
  assert.strictEqual(discordAppIconUrl('not-an-id', freshHash), '');
  assert.strictEqual(discordAppIconUrl(DEFAULT_DISCORD_CLIENT_ID, ''), '');
  clearInterval(keepAlive);
  passed += 1;
  console.log(`ok ${passed} - built-in logo resolver: current icon, fallback on any failure`);
  console.log(`\nAll ${passed} checks passed.`);
})().catch((err) => { console.error(err); process.exit(1); });
