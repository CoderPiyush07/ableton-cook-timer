'use strict';
/**
 * Plugin search overlay (v1.6.0, public build).
 * Ableton has no external API to search/open plugins, so this finds a
 * plugin by name (scanned VST folders + built-in stock device list),
 * copies the name, and optionally pastes it into Ableton's browser
 * search (Ctrl+F, Ctrl+V) via synthetic keystrokes, then optionally
 * Down+Enter to load the first result. Experimental.
 */
const fs = require('fs');
const path = require('path');

const PLUGIN_SHORTCUT = 'CommandOrControl+Shift+Space';
const PLUGIN_SHORTCUT_LABEL = 'Ctrl+Shift+Space';

// Common Windows VST locations. %CommonProgramFiles% etc resolved by caller env.
function defaultScanDirs(env = process.env) {
  const cpf = env.CommonProgramFiles || 'C:\\Program Files\\Common Files';
  const cpf86 = env['CommonProgramFiles(x86)'] || 'C:\\Program Files (x86)\\Common Files';
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const home = env.USERPROFILE || '';
  const local = env.LOCALAPPDATA || (home ? path.win32.join(home, 'AppData', 'Local') : '');
  const dirs = [
    path.win32.join(cpf, 'VST3'),
    path.win32.join(cpf86, 'VST3'),
    path.win32.join(pf, 'VST3'),
    path.win32.join(pf86, 'VST3'),
    path.win32.join(pf, 'Common Files', 'VST3'),
    path.win32.join(pf, 'VSTPlugins'),
    path.win32.join(pf, 'Steinberg', 'VSTPlugins'),
    path.win32.join(pf, 'Steinberg', 'Plugins'),
    path.win32.join(pf86, 'VSTPlugins'),
    path.win32.join(pf86, 'Steinberg', 'VSTPlugins'),
    path.win32.join(pf86, 'Steinberg', 'Plugins'),
    'C:\\VSTPlugins', 'C:\\VST3',
  ];
  if (local) dirs.push(path.win32.join(local, 'Programs', 'Common', 'VST3'));
  if (home) {
    dirs.push(
      path.win32.join(home, '.vst3'),
      path.win32.join(home, 'VST3'),
      path.win32.join(home, 'VSTPlugins'),
      path.win32.join(home, 'Documents', 'VST3'),
      path.win32.join(home, 'Documents', 'VSTPlugins'),
    );
  }
  return [...new Set(dirs)];
}

// Ableton stock devices (common ones; not exhaustive across editions).
const STOCK_DEVICES = [
  'Operator','Wavetable','Simpler','Sampler','Drift','Meld','Analog','Collision',
  'Electric','Tension','Impulse','Drum Rack','Instrument Rack','External Instrument',
  'EQ Eight','Compressor','Glue Compressor','Limiter','Gate','Multiband Dynamics',
  'Saturator','Overdrive','Redux','Erosion','Vinyl Distortion','Pedal','Roar',
  'Reverb','Hybrid Reverb','Delay','Echo','Filter Delay','Grain Delay','Chorus-Ensemble',
  'Phaser-Flanger','Auto Filter','Auto Pan','Tremolo','Vocoder','Spectral Resonator',
  'Spectral Time','Beat Repeat','Looper','Utility','Tuner','Spectrum','Arpeggiator',
  'Chord','Scale','Note Length','Pitch','Random','Velocity','MIDI Effect Rack',
  'Audio Effect Rack','Shifter','Frequency Shifter','Resonators','Corpus','Cabinet',
  'Amp','Dynamic Tube','Drum Buss','Echo','Delay','Ping Pong Delay','Simple Delay',
].filter((v, i, a) => a.indexOf(v) === i).map(name => ({ name, type: 'Ableton stock', source: 'stock' }));

const PLUGIN_EXTS = new Set(['.vst3', '.dll', '.vst']);

/**
 * Human plugin name for display AND for the text pasted into Ableton
 * search. VST filenames glue words/version numbers together
 * ("DUNE3.vst3") but Ableton shows "DUNE 3", and its search does not
 * match the glued form (boss PC, 2026-12-22). General rules for every
 * user, not per-plugin hacks:
 *  - space before a trailing version number: DUNE3 -> DUNE 3,
 *    Serum2 -> Serum 2, Kontakt7 -> Kontakt 7, RX11 -> RX 11
 *  - split CamelCase: PhasePlant -> Phase Plant,
 *    VocalSynth2 -> Vocal Synth 2, MassiveX -> Massive X
 *  - underscores become spaces; extra spaces collapse
 *  - brands keep their spelling: FabFilter, iZotope, Soundtoys
 *  - known glued products stay glued: Sylenth1, FM8, BFD3, RC-20,
 *    Pro-Q 3 (hyphen kept), Valhalla range gets its spaces back
 * Idempotent: displayName(displayName(x)) === displayName(x), so it is
 * safe to apply at scan time, in the overlay, and again on clipboard.
 * Matching stays normalized/compact, so spacing never hides a plugin.
 */
const WHOLE_NAME = {
  valhallavintageverb: 'Valhalla Vintage Verb',
  valhallaroom: 'Valhalla Room',
  valhallashimmer: 'Valhalla Shimmer',
  valhallaplate: 'Valhalla Plate',
  valhalladelay: 'Valhalla Delay',
  valhallaubermod: 'Valhalla UberMod',
  valhallafreqecho: 'Valhalla Freq Echo',
  valhallasupermassive: 'Valhalla Supermassive',
  sylenth1: 'Sylenth1',
  fm8: 'FM8',
  bfd3: 'BFD3',
  ssd5: 'SSD5',
  ott: 'OTT',
};
const BRAND_TOKEN = {
  fabfilter: 'FabFilter',
  izotope: 'iZotope',
  soundtoys: 'Soundtoys',
  valhalla: 'Valhalla',
  kilohearts: 'Kilohearts',
  arturia: 'Arturia',
  ableton: 'Ableton',
};
// Glued brand prefixes inside one token: "FabFilterProQ3" etc.
const BRAND_PREFIX = [
  [/^fabfilter/i, 'FabFilter'],
  [/^izotope/i, 'iZotope'],
  [/^valhalla/i, 'Valhalla'],
];

function displayToken(token) {
  if (!token) return token;
  const lower = token.toLowerCase();
  if (WHOLE_NAME[lower]) return WHOLE_NAME[lower];
  if (BRAND_TOKEN[lower]) return BRAND_TOKEN[lower];
  // FabFilter Pro series: ProQ3 -> Pro-Q 3, ProMB -> Pro-MB, ProL2 -> Pro-L 2
  const pro = token.match(/^Pro([A-Z]{1,2})(\d+)?$/);
  if (pro) return `Pro-${pro[1]}${pro[2] ? ' ' + pro[2] : ''}`;
  // Hyphenated names keep the hyphen (Pro-Q, RC-20, CLA-2A); only the
  // part before the hyphen gets CamelCase treatment.
  if (token.includes('-')) {
    const [head, ...rest] = token.split('-');
    return [displayToken(head), ...rest].join('-');
  }
  // Brand prefix glued to the product: FabFilterSaturn2 -> FabFilter Saturn 2
  for (const [re, brand] of BRAND_PREFIX) {
    const m = token.match(re);
    if (m && token.length > m[0].length) {
      return `${brand} ${displayToken(token.slice(m[0].length))}`;
    }
  }
  let t = token
    .replace(/([a-z])([A-Z])/g, '$1 $2')          // CamelCase
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');  // EQEight -> EQ Eight
  // Space before trailing version number, per word: DUNE3, Serum2,
  // Kontakt7, RX11. Short acronym+single digit stays (FM8, MK2, V2):
  // split only with 3+ letters, or 2 letters + 2-digit version.
  t = t.split(' ').map(w => {
    const m = w.match(/^([A-Za-z]+)(\d+(?:\.\d+)?)$/);
    if (!m) return w;
    const [, letters, digits] = m;
    if (letters.length >= 3 || (letters.length === 2 && digits.replace('.', '').length >= 2)) {
      return `${letters} ${digits}`;
    }
    return w;
  }).join(' ');
  return t;
}

function displayName(value) {
  const raw = String(value || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return raw;
  const whole = WHOLE_NAME[raw.replace(/ /g, '').toLowerCase()];
  if (whole && !raw.includes(' ')) return whole;
  return raw.split(' ').map(displayToken).join(' ').replace(/\s+/g, ' ').trim();
}

// "Serum_x64.dll" -> "Serum", "DUNE3.vst3" -> "DUNE 3",
// "FabFilter Pro-Q 3.vst3" -> "FabFilter Pro-Q 3"
function pluginNameFromFile(file) {
  let base = path.basename(String(file));
  base = base.replace(/\.(vst3|dll|vst)$/i, '');
  base = base.replace(/[ _-]?(x64|x86|64bit|32bit)$/i, '').trim();
  return displayName(base);
}

function scanDir(dir, fsImpl = fs, depth = 0, out = []) {
  if (depth > 4) return out;
  let entries;
  try { entries = fsImpl.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      // A .vst3 bundle is a folder on Windows — treat as one plugin.
      if (/\.vst3$/i.test(e.name)) out.push({ name: pluginNameFromFile(e.name), type: 'VST3', source: full });
      else scanDir(full, fsImpl, depth + 1, out);
    } else if (PLUGIN_EXTS.has(path.extname(e.name).toLowerCase())) {
      const ext = path.extname(e.name).toLowerCase();
      out.push({ name: pluginNameFromFile(e.name), type: ext === '.vst3' ? 'VST3' : 'VST2', source: full });
    }
  }
  return out;
}

function scanPlugins(dirs = defaultScanDirs(), fsImpl = fs) {
  const seen = new Map();
  for (const d of dirs) for (const p of scanDir(d, fsImpl)) {
    const key = p.name.toLowerCase() + '|' + p.type;
    if (p.name && !seen.has(key)) seen.set(key, p);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Search normalization: case, extra spaces and punctuation must never
// hide a plugin. "  SERUM " / "pro q3" / "fab-filter" / "eqeight" all
// have to find Serum / FabFilter Pro-Q 3 / EQ Eight.
// CamelCase is split ("FabFilter" -> "fab filter", "VintageVerb" ->
// "vintage verb") and a compact (space-free) form is matched too, so
// spacing differences in either direction still hit.
function normalizeName(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function compactName(value) {
  return normalizeName(value).replace(/ /g, '');
}

// Fuzzy score on normalized forms: exact/prefix/substring/compact wins,
// then per-token prefix, then subsequence with boundary bonuses.
function fuzzyScore(query, name) {
  const q = normalizeName(query);
  const n = normalizeName(name);
  if (!q) return 1;
  if (!n) return -1;
  const qc = q.replace(/ /g, '');
  const nc = n.replace(/ /g, '');
  if (n === q || nc === qc) return 1000;
  if (n.startsWith(q) || nc.startsWith(qc)) return 800 - n.length;
  const idx = n.indexOf(q);
  if (idx >= 0) return 600 - idx * 4 - n.length;
  const cidx = nc.indexOf(qc);
  if (cidx >= 0) return 580 - cidx * 4 - n.length;
  // Every query token is a prefix of some name token ("fab pro" etc).
  const qTokens = q.split(' ');
  const nTokens = n.split(' ');
  if (qTokens.every(t => nTokens.some(nt => nt.startsWith(t)))) {
    return 500 - n.length;
  }
  let qi = 0, score = 0, prev = -2;
  for (let i = 0; i < nc.length && qi < qc.length; i++) {
    if (nc[i] === qc[qi]) {
      score += 10;
      if (i === prev + 1) score += 15;
      prev = i; qi++;
    }
  }
  return qi === qc.length ? score : -1;
}

function searchPlugins(plugins, query, favourites = [], limit = 30) {
  // Compact keys: an old favourite saved as "DUNE3" still matches the
  // display name "DUNE 3".
  const fav = new Set(favourites.map(f => compactName(f)));
  return plugins
    .map(p => ({ ...p, name: displayName(p.name), favourite: fav.has(compactName(p.name)), score: fuzzyScore(query, p.name) }))
    .filter(p => p.score >= 0)
    .sort((a, b) => (b.favourite - a.favourite) || (b.score - a.score) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

// One row per plugin: scanned VST3 beats VST2 beats stock, so duplicate
// installs don't crowd real results out of the visible list.
function mergePlugins(scanned = [], stock = []) {
  const rank = (p) => (p.type === 'VST3' ? 0 : p.type === 'VST2' ? 1 : 2);
  const byKey = new Map();
  for (const p of [...scanned, ...stock]) {
    if (!p || !p.name) continue;
    const key = compactName(p.name);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev || rank(p) < rank(prev)) byKey.set(key, { ...p, name: displayName(p.name) });
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function toggleFavourite(favourites, name) {
  const list = [...favourites];
  const i = list.findIndex(f => compactName(f) === compactName(name));
  if (i >= 0) list.splice(i, 1); else list.push(displayName(name));
  return list;
}

// Boss rule: the Ctrl+Shift+Space shortcut shows the overlay ONLY
// when Ableton is the foreground app. A deliberate click on the
// topbar Plugins pill (manual) always opens it — choosing a plugin
// then brings Ableton forward for the paste, or just copies the name
// if Ableton is closed.
function shouldShowOverlay(sample, simulation = false, manual = false) {
  if (manual || simulation) return true;
  return !!(sample && sample.abletonOpen && sample.focused);
}

/**
 * PowerShell: bring Ableton forward WITHOUT changing its window state,
 * Ctrl+F (browser search), Ctrl+V (paste copied name), and optionally
 * Down+Enter to load the first search result.
 *
 * Boss PC bug (2026-12-22): unconditional ShowWindow(hwnd, 9) is
 * SW_RESTORE, which un-maximizes a maximized Ableton -> it "zoomed out /
 * went windowed" on every search. Restore ONLY when minimized
 * (IsIconic); otherwise just BringWindowToTop + SetForegroundWindow.
 * Keystrokes are sent only after verifying Ableton really is the
 * foreground window, so a failed focus can never type into another app.
 * Paste, not typing, so plugin names need no escaping.
 * EXPERIMENTAL: depends on Ableton browser-search shortcut + timing;
 * auto-open loads whatever Ableton ranks first for the pasted name.
 */
function psPasteIntoAbletonCommand(hwnd, options = {}) {
  const h = Number(hwnd);
  if (!Number.isSafeInteger(h) || h <= 0) return null;
  const autoOpen = !!(options && options.autoOpen);
  const lines = [
    'try {',
    `$h=[IntPtr]${h}`,
    'if ([CookTimerWin]::IsIconic($h)) { [CookTimerWin]::ShowWindow($h,9)|Out-Null }',
    '[CookTimerWin]::BringWindowToTop($h)|Out-Null',
    '[CookTimerWin]::SetForegroundWindow($h)|Out-Null',
    'Start-Sleep -Milliseconds 250',
    'if ([CookTimerWin]::GetForegroundWindow() -ne $h) {',
    // Foreground lock refused the first try: attach to the foreground
    // thread (same trick as Focus Mode) and retry once.
    '  $fg=[CookTimerWin]::GetForegroundWindow()',
    '  $fgPid=[uint32]0; $fgThread=[CookTimerWin]::GetWindowThreadProcessId($fg,[ref]$fgPid)',
    '  $curThread=[CookTimerWin]::GetCurrentThreadId()',
    '  if ($fgThread -ne 0 -and $fgThread -ne $curThread) { [CookTimerWin]::AttachThreadInput($curThread,$fgThread,$true)|Out-Null }',
    '  [CookTimerWin]::BringWindowToTop($h)|Out-Null',
    '  [CookTimerWin]::SetForegroundWindow($h)|Out-Null',
    '  if ($fgThread -ne 0 -and $fgThread -ne $curThread) { [CookTimerWin]::AttachThreadInput($curThread,$fgThread,$false)|Out-Null }',
    '  Start-Sleep -Milliseconds 200',
    '}',
    // Never send keystrokes anywhere except Ableton itself.
    'if ([CookTimerWin]::GetForegroundWindow() -eq $h) {',
    '  Add-Type -AssemblyName System.Windows.Forms',
    "  [System.Windows.Forms.SendKeys]::SendWait('^f')",
    '  Start-Sleep -Milliseconds 250',
    "  [System.Windows.Forms.SendKeys]::SendWait('^a')",
    "  [System.Windows.Forms.SendKeys]::SendWait('^v')",
  ];
  if (autoOpen) {
    lines.push(
      '  Start-Sleep -Milliseconds 650',
      // Re-verify: the paste must not have handed focus elsewhere.
      '  if ([CookTimerWin]::GetForegroundWindow() -eq $h) {',
      "    [System.Windows.Forms.SendKeys]::SendWait('{DOWN}')",
      '    Start-Sleep -Milliseconds 200',
      "    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')",
      '  }',
    );
  }
  lines.push('}', '} catch {}');
  return lines.join('; ');
}

module.exports = {
  PLUGIN_SHORTCUT, PLUGIN_SHORTCUT_LABEL, STOCK_DEVICES, defaultScanDirs,
  pluginNameFromFile, displayName, scanDir, scanPlugins, normalizeName, compactName,
  fuzzyScore, searchPlugins, mergePlugins,
  toggleFavourite, shouldShowOverlay, psPasteIntoAbletonCommand,
};
