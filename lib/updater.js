'use strict';

// ---------------------------------------------------------------------------
// Auto-update configuration — the ONE place to change where updates come from.
//
// Today: generic provider hosted on the Firebase site. electron-updater
// fetches <UPDATE_FEED_URL>latest.yml, compares its version with the running
// app, and downloads the installer named in that file from the same folder.
//
// To switch to GitHub Releases later (recommended at scale — Firebase's free
// tier is ~360 MB/day of transfer and the installer is ~80 MB): change the
// publish config in package.json to the github provider and delete/ignore
// this URL. Nothing else in the app needs to change.
// ---------------------------------------------------------------------------
const UPDATE_FEED_URL = 'https://cookwithableton.web.app/updates/';

// Compare two semver-ish version strings. Returns 1 if a > b, -1 if a < b,
// 0 if equal. Pre-release/build suffixes are ignored (we ship plain x.y.z).
function compareVersions(a, b) {
  const parse = (v) => String(v == null ? '' : v)
    .trim().replace(/^v/i, '').split(/[-+]/)[0]
    .split('.').map((n) => {
      const num = parseInt(n, 10);
      return Number.isFinite(num) ? num : 0;
    });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) > 0;
}

// Release notes arrive from latest.yml as a string, or from some providers
// as an array of { version, note }. Normalise to short plain text for the
// banner (never inject raw HTML into the renderer).
function normalizeReleaseNotes(notes, maxLen = 280) {
  let text = '';
  if (typeof notes === 'string') {
    text = notes;
  } else if (Array.isArray(notes)) {
    text = notes.map((n) => (n && typeof n === 'object' ? n.note : n))
      .filter(Boolean).join('\n');
  }
  text = text
    .replace(/<[^>]*>/g, ' ') // strip any HTML tags
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > maxLen) text = `${text.slice(0, maxLen - 1).trimEnd()}…`;
  return text;
}

// Microsoft Store (AppX/MSIX) builds: Electron sets process.windowsStore
// when the app was installed from the Store. The Store delivers updates
// itself, so electron-updater must never initialise there — two updaters
// would conflict, and the NSIS installer it downloads cannot replace a
// Store package. Pure helper so it can be unit-tested without Electron.
function isStoreBuild(proc = process) {
  return !!(proc && proc.windowsStore);
}

// Pure update-state machine, kept separate from electron-updater so it can
// be unit-tested without Electron. States:
//   idle | checking | available | downloading | downloaded |
//   up-to-date | error | unsupported | store
// 'store' is terminal: the Microsoft Store handles updates, so no update
// event may move the state out of it (defence in depth — main.js also
// never wires electron-updater up in a Store build).
function initialUpdateState(currentVersion, supported = true, storeBuild = false) {
  return {
    status: storeBuild ? 'store' : supported ? 'idle' : 'unsupported',
    currentVersion: String(currentVersion || ''),
    version: null, // newer version, when one is known
    notes: '',
    percent: 0,
    manual: false, // was the last check user-initiated?
    message: '',
  };
}

function reduceUpdateState(state, event) {
  if (state && state.status === 'store') return { ...state };
  const s = { ...state };
  switch (event.type) {
    case 'checking':
      s.status = 'checking';
      s.manual = !!event.manual;
      s.message = '';
      break;
    case 'available':
      s.status = 'available';
      s.version = event.version || null;
      s.notes = normalizeReleaseNotes(event.notes);
      s.percent = 0;
      s.message = '';
      break;
    case 'not-available':
      s.status = 'up-to-date';
      s.version = null;
      s.notes = '';
      s.percent = 0;
      break;
    case 'downloading':
      s.status = 'downloading';
      s.percent = Math.max(0, Math.min(100, Math.round(event.percent || 0)));
      break;
    case 'downloaded':
      s.status = 'downloaded';
      if (event.version) s.version = event.version;
      s.percent = 100;
      s.message = '';
      break;
    case 'error':
      // Never lose a downloaded update because a later check hiccuped.
      if (s.status === 'downloaded') break;
      s.status = 'error';
      s.message = event.message || 'Could not check for updates.';
      break;
    case 'dismissed':
      // Hide the banner but remember the version so a manual check can
      // bring it back instantly.
      if (s.status === 'available' || s.status === 'up-to-date' || s.status === 'error') {
        s.status = 'idle';
        s.message = '';
      }
      break;
    default:
      break;
  }
  return s;
}

module.exports = {
  UPDATE_FEED_URL,
  isStoreBuild,
  compareVersions,
  isNewerVersion,
  normalizeReleaseNotes,
  initialUpdateState,
  reduceUpdateState,
};
