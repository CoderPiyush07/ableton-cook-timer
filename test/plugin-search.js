'use strict';
const assert = require('assert');
const {
  STOCK_DEVICES, defaultScanDirs, pluginNameFromFile, displayName, scanPlugins,
  normalizeName, fuzzyScore, searchPlugins, mergePlugins,
  toggleFavourite, shouldShowOverlay,
  psPasteIntoAbletonCommand,
} = require('../lib/plugin-search');

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// names
ok(pluginNameFromFile('Serum_x64.dll') === 'Serum', 'strip x64');
ok(pluginNameFromFile('FabFilter Pro-Q 3.vst3') === 'FabFilter Pro-Q 3', 'vst3 name');
ok(STOCK_DEVICES.some(d => d.name === 'EQ Eight'), 'stock EQ Eight');
ok(defaultScanDirs({}).some(d => d.includes('VST3')), 'scan dirs include VST3');

// scan with fake fs
const tree = {
  'C:\\VST': [
    { name: 'Serum.vst3', isDirectory: () => true },
    { name: 'OTT.dll', isDirectory: () => false },
    { name: 'readme.txt', isDirectory: () => false },
    { name: 'sub', isDirectory: () => true },
  ],
  'C:\\VST\\sub': [{ name: 'Sylenth1_x64.dll', isDirectory: () => false }],
};
const fakeFs = { readdirSync: (d) => { if (tree[d]) return tree[d]; throw new Error('no'); } };
// path.join on linux uses / — normalise keys by also accepting joined form
const origJoin = require('path').join;
tree[origJoin('C:\\VST', 'sub')] = tree['C:\\VST\\sub'];
const found = scanPlugins(['C:\\VST', 'C:\\missing'], fakeFs);
ok(found.length === 3, `scan found 3, got ${found.length}`);
ok(found.find(p => p.name === 'Serum').type === 'VST3', 'bundle is VST3');
ok(found.find(p => p.name === 'Sylenth1').type === 'VST2', 'dll is VST2');

// fuzzy + search + favourites first
ok(fuzzyScore('ser', 'Serum') > fuzzyScore('ser', 'User Sample'), 'prefix wins');
ok(fuzzyScore('pq3', 'FabFilter Pro-Q 3') >= 0, 'subsequence');
ok(fuzzyScore('zzz', 'Serum') === -1, 'no match');
const all = [...found, ...STOCK_DEVICES];
ok(searchPlugins(all, 'eq')[0].name === 'EQ Eight', 'search eq');
ok(searchPlugins(all, '', ['OTT'])[0].name === 'OTT', 'favourite first');
ok(toggleFavourite(['OTT'], 'OTT').length === 0, 'unfavourite');
ok(toggleFavourite([], 'Serum')[0] === 'Serum', 'favourite');

// Ableton-foreground gate (boss rule)
ok(shouldShowOverlay({ abletonOpen: true, focused: true }) === true, 'ableton fg shows');
ok(shouldShowOverlay({ abletonOpen: true, focused: false }) === false, 'ableton bg hides');
ok(shouldShowOverlay(null) === false, 'no sample hides');
ok(shouldShowOverlay(null, true) === true, 'simulation shows');
ok(shouldShowOverlay(null, false, true) === true, 'manual topbar click shows');
ok(shouldShowOverlay({ abletonOpen: true, focused: false }, false, true) === true, 'manual click shows with ableton bg');

// normalization: case / extra spaces / punctuation never hide a plugin
ok(normalizeName('  FabFilter   Pro-Q 3 ') === 'fab filter pro q 3', 'normalize camel+punct+spaces');
const searchable = mergePlugins(
  [{ name: 'Serum', type: 'VST2' }, { name: 'Serum', type: 'VST3' },
   { name: 'FabFilter Pro-Q 3', type: 'VST3' },
   { name: 'ValhallaVintageVerb', type: 'VST3' }], STOCK_DEVICES);
ok(searchable.filter(p => p.name === 'Serum').length === 1, 'dedupe one Serum row');
ok(searchable.find(p => p.name === 'Serum').type === 'VST3', 'dedupe prefers VST3');
ok(searchPlugins(searchable, '  SERUM ')[0].name === 'Serum', 'caps+spaces find Serum');
ok(searchPlugins(searchable, 'pro q3')[0].name === 'FabFilter Pro-Q 3', 'spaced pro q3');
ok(searchPlugins(searchable, 'proq3')[0].name === 'FabFilter Pro-Q 3', 'compact proq3');
ok(searchPlugins(searchable, 'fab-filter')[0].name === 'FabFilter Pro-Q 3', 'hyphen fab-filter');
ok(searchPlugins(searchable, 'eqeight')[0].name === 'EQ Eight', 'compact eqeight');
ok(searchPlugins(searchable, 'vintage verb')[0].name === 'Valhalla Vintage Verb', 'camel split vintage verb');
ok(searchPlugins(searchable, '  glue   compressor ')[0].name === 'Glue Compressor', 'extra spaces glue');
ok(defaultScanDirs({ USERPROFILE: 'C:\\Users\\boss' })
  .some(d => d.includes('boss')), 'scan dirs include user profile');


// display/paste spacing: glued VST filenames -> Ableton human names.
// Boss case DUNE3 -> DUNE 3, general rules for every user.
const spacing = [
  ['DUNE3', 'DUNE 3'], ['DUNE 3', 'DUNE 3'], ['dune3', 'dune 3'],
  ['Serum2', 'Serum 2'], ['Serum', 'Serum'], ['Kontakt7', 'Kontakt 7'],
  ['Kontakt 7', 'Kontakt 7'], ['Hive2', 'Hive 2'], ['Zebra2', 'Zebra 2'],
  ['MassiveX', 'Massive X'], ['Massive', 'Massive'], ['FM8', 'FM8'],
  ['Sylenth1', 'Sylenth1'],
  ['PhasePlant', 'Phase Plant'], ['VocalSynth2', 'Vocal Synth 2'],
  ['FabFilter Pro-Q 3', 'FabFilter Pro-Q 3'], ['ProQ3', 'Pro-Q 3'],
  ['ProMB', 'Pro-MB'], ['ProL2', 'Pro-L 2'], ['FabFilterSaturn2', 'FabFilter Saturn 2'],
  ['iZotope RX 11', 'iZotope RX 11'], ['RX11', 'RX 11'], ['Ozone11', 'Ozone 11'],
  ['Neutron4', 'Neutron 4'], ['ValhallaVintageVerb', 'Valhalla Vintage Verb'],
  ['ValhallaRoom', 'Valhalla Room'], ['ValhallaSupermassive', 'Valhalla Supermassive'],
  ['RC-20', 'RC-20'], ['CLA-2A', 'CLA-2A'], ['OTT', 'OTT'],
  ['EQ Eight', 'EQ Eight'], ['EQEight', 'EQ Eight'],
  ['Glue Compressor', 'Glue Compressor'], ['AnalogLabV', 'Analog Lab V'],
  ['Pigments5', 'Pigments 5'], ['BFD3', 'BFD3'], ['MK2', 'MK2'],
  ['Valhalla_VintageVerb', 'Valhalla Vintage Verb'],
  ['  DUNE3  ', 'DUNE 3'], ['GuitarRig7', 'Guitar Rig 7'],
  ['Reaktor6', 'Reaktor 6'], ['Absynth5', 'Absynth 5'],
  ['Soundtoys Decapitator', 'Soundtoys Decapitator'],
  ['Omnisphere2', 'Omnisphere 2'], ['Soothe2', 'Soothe 2'],
  ['Melodyne5', 'Melodyne 5'], ['AddictiveDrums2', 'Addictive Drums 2'],
  ['TR-808', 'TR-808'],
];
for (const [input, want] of spacing) {
  ok(displayName(input) === want, `displayName ${input} -> ${displayName(input)} want ${want}`);
  ok(displayName(want) === want, `displayName idempotent ${want}`);
}
ok(pluginNameFromFile('DUNE3.vst3') === 'DUNE 3', 'file DUNE3 spaced');
ok(pluginNameFromFile('Serum2_x64.vst3') === 'Serum 2', 'file Serum2 spaced');
ok(pluginNameFromFile('Sylenth1.dll') === 'Sylenth1', 'file Sylenth1 glued');
// matching still finds spaced names from glued queries and vice versa
const spaced = mergePlugins([{ name: 'DUNE3', type: 'VST3' }, { name: 'Serum2', type: 'VST3' }], []);
ok(spaced[0].name === 'DUNE 3', 'merge displays DUNE 3');
ok(searchPlugins(spaced, 'dune3')[0].name === 'DUNE 3', 'glued query finds spaced');
ok(searchPlugins(spaced, 'dune 3')[0].name === 'DUNE 3', 'spaced query finds spaced');
ok(searchPlugins(spaced, 'dune', ['DUNE3'])[0].favourite === true, 'old glued favourite matches');
ok(toggleFavourite(['DUNE3'], 'DUNE 3').length === 0, 'toggle old glued favourite off');

// paste command safety + boss windowed-mode bug: SW_RESTORE (9) must be
// conditional on IsIconic, never unconditional (it un-maximizes Ableton)
const cmd = psPasteIntoAbletonCommand(12345);
ok(cmd.includes("'^f'"), 'ctrl+f');
ok(cmd.includes("'^v'"), 'ctrl+v paste');
ok(cmd.includes('IsIconic($h)) { [CookTimerWin]::ShowWindow($h,9)'), 'restore only if minimized');
ok(!/; \[CookTimerWin\]::ShowWindow/.test(cmd), 'no unconditional ShowWindow');
ok(cmd.includes('GetForegroundWindow() -eq $h'), 'keystrokes only if Ableton foreground');
ok(!cmd.includes('{DOWN}') && !cmd.includes('{ENTER}'), 'no auto-open by default');
const openCmd = psPasteIntoAbletonCommand(12345, { autoOpen: true });
ok(openCmd.includes("'{DOWN}'") && openCmd.includes("'{ENTER}'"), 'auto-open Down+Enter');
ok(openCmd.indexOf("'^v'") < openCmd.indexOf('{DOWN}'), 'paste before auto-open');
ok(psPasteIntoAbletonCommand('1; evil') === null, 'reject bad hwnd');
ok(psPasteIntoAbletonCommand(0) === null, 'reject 0 hwnd');

console.log(`plugin-search: ${n}/${n} passed`);
