'use strict';
const assert = require('assert');
const {
  compareVersions, isNewerVersion, normalizeReleaseNotes,
  initialUpdateState, reduceUpdateState, UPDATE_FEED_URL, isStoreBuild,
} = require('../lib/updater');

let checks = 0;
function eq(actual, expected, label) {
  assert.deepStrictEqual(actual, expected, label);
  checks += 1;
}

// Version comparison
eq(compareVersions('1.3.0', '1.2.2'), 1, 'minor bump is newer');
eq(compareVersions('1.2.2', '1.3.0'), -1, 'older is not newer');
eq(compareVersions('1.3.0', '1.3.0'), 0, 'equal versions');
eq(compareVersions('v1.3.1', '1.3.0'), 1, 'leading v tolerated');
eq(compareVersions('1.10.0', '1.9.9'), 1, 'numeric, not lexicographic');
eq(compareVersions('2.0', '2.0.0'), 0, 'missing patch = 0');
eq(compareVersions('1.3.0-beta.1', '1.2.2'), 1, 'prerelease suffix ignored');
eq(isNewerVersion('1.3.0', '1.3.0'), false, 'same version not an update');
eq(isNewerVersion('', '1.3.0'), false, 'empty candidate not an update');

// Release notes normalisation
eq(normalizeReleaseNotes('Fixed <b>Discord</b> logo'), 'Fixed Discord logo', 'HTML stripped');
eq(normalizeReleaseNotes([{ version: '1.3.0', note: 'Auto-updates!' }]), 'Auto-updates!', 'array notes');
eq(normalizeReleaseNotes(null), '', 'null notes');
eq(normalizeReleaseNotes('x'.repeat(400)).length, 280, 'notes truncated');

// State machine: happy path check -> available -> downloading -> downloaded
let s = initialUpdateState('1.3.0');
eq(s.status, 'idle', 'starts idle');
s = reduceUpdateState(s, { type: 'checking', manual: false });
eq(s.status, 'checking', 'auto check');
eq(s.manual, false, 'auto check not manual');
s = reduceUpdateState(s, { type: 'available', version: '1.3.1', notes: 'Bug fixes' });
eq(s.status, 'available', 'update available');
eq(s.version, '1.3.1', 'version recorded');
s = reduceUpdateState(s, { type: 'downloading', percent: 42.6 });
eq(s.percent, 43, 'percent rounded');
s = reduceUpdateState(s, { type: 'downloading', percent: 140 });
eq(s.percent, 100, 'percent clamped');
s = reduceUpdateState(s, { type: 'downloaded', version: '1.3.1' });
eq(s.status, 'downloaded', 'downloaded');
s = reduceUpdateState(s, { type: 'error', message: 'network' });
eq(s.status, 'downloaded', 'error after download keeps downloaded state');

// Up-to-date + dismiss + error paths
let t = initialUpdateState('1.3.0');
t = reduceUpdateState(t, { type: 'checking', manual: true });
t = reduceUpdateState(t, { type: 'not-available' });
eq(t.status, 'up-to-date', 'up to date');
eq(t.manual, true, 'manual flag kept for feedback');
t = reduceUpdateState(t, { type: 'dismissed' });
eq(t.status, 'idle', 'dismiss returns to idle');

let e = initialUpdateState('1.3.0');
e = reduceUpdateState(e, { type: 'error', message: 'offline' });
eq(e.status, 'error', 'error state');
eq(e.message, 'offline', 'error message kept');

eq(initialUpdateState('1.3.0', false).status, 'unsupported', 'dev mode unsupported');
eq(UPDATE_FEED_URL, 'https://cookwithableton.web.app/updates/', 'feed URL');

// Microsoft Store build: detection + terminal 'store' state
eq(isStoreBuild({ windowsStore: true }), true, 'windowsStore detected');
eq(isStoreBuild({}), false, 'NSIS build is not a Store build');
eq(isStoreBuild(null), false, 'null process tolerated');
eq(initialUpdateState('1.4.1', true, true).status, 'store', 'store build starts in store state');
eq(initialUpdateState('1.4.1', false, true).status, 'store', 'store state wins over unsupported');
eq(initialUpdateState('1.4.1', true, false).status, 'idle', 'NSIS build unchanged');
let st = initialUpdateState('1.4.1', true, true);
st = reduceUpdateState(st, { type: 'checking', manual: true });
eq(st.status, 'store', 'store state ignores checking');
st = reduceUpdateState(st, { type: 'available', version: '9.9.9' });
eq(st.status, 'store', 'store state ignores available');
eq(st.version, null, 'store state never records a version');

console.log(`updater: ${checks} checks passed`);
