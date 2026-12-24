'use strict';
/* Headless validation: synthesize tracks with known BPM/key, run the exact
 * engine shipped in the app, and check the results. */
const engine = require('../src/keybpm-engine.js');

const SR = 44100;
const midiFreq = m => 440 * Math.pow(2, (m - 69) / 12);

function synthTrack({ bpm, tonicPc, mode, detuneCents = 0, bars = 12, busyHats = false }) {
  const beat = 60 / bpm;
  const duration = bars * 4 * beat + 0.5;
  const out = new Float32Array(Math.ceil(duration * SR));
  let seed = 987654321;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const detune = Math.pow(2, detuneCents / 1200);

  function tone(startSec, midi, durSec, amp, harmonics, decay) {
    const start = Math.floor(startSec * SR), len = Math.floor(durSec * SR);
    const freq = midiFreq(midi) * detune;
    for (let i = 0; i < len && start + i < out.length; i++) {
      const t = i / SR;
      const env = Math.exp(-t * decay) * Math.min(1, t * 200);
      let v = 0;
      harmonics.forEach((h, idx) => { v += h * Math.sin(2 * Math.PI * freq * (idx + 1) * t); });
      out[start + i] += amp * env * v;
    }
  }
  function kick(startSec) {
    const start = Math.floor(startSec * SR), len = Math.floor(0.28 * SR);
    let phase = 0;
    for (let i = 0; i < len && start + i < out.length; i++) {
      const t = i / SR;
      phase += 2 * Math.PI * (45 + 85 * Math.exp(-t * 30)) / SR;
      out[start + i] += 0.9 * Math.exp(-t * 11) * Math.sin(phase);
    }
  }
  function noise(startSec, durSec, amp, decay, hp) {
    const start = Math.floor(startSec * SR), len = Math.floor(durSec * SR);
    let prev = 0;
    for (let i = 0; i < len && start + i < out.length; i++) {
      const t = i / SR, white = rand() * 2 - 1;
      const v = hp ? white - prev : white; prev = white;
      out[start + i] += amp * Math.exp(-t * decay) * v;
    }
  }

  // Progressions as [rootOffsetSemitones, chordQuality] from the tonic.
  const prog = mode === 'major'
    ? [[0, 'maj'], [7, 'maj'], [9, 'min'], [5, 'maj']]   // I V vi IV
    : [[0, 'min'], [8, 'maj'], [3, 'maj'], [10, 'maj']]; // i VI III VII
  const scaleSteps = mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
  const tonicMidi = 57 + ((tonicPc - 9 + 12) % 12); // around A3..G#4
  const melodyIdx = [0, 2, 4, 3, 2, 1, 2, 4, 5, 4, 2, 1, 0, 1, 2, 0];

  for (let bar = 0; bar < bars; bar++) {
    const [rootOff, quality] = prog[bar % 4];
    const rootMidi = tonicMidi - 24 + rootOff;
    const third = quality === 'maj' ? 4 : 3;
    const chordNotes = [rootMidi + 24, rootMidi + 24 + third, rootMidi + 31];
    const barStart = bar * 4 * beat;
    for (let b = 0; b < 4; b++) {
      const t = barStart + b * beat;
      kick(t);
      if (b === 1 || b === 3) { noise(t, 0.16, 0.3, 22, false); tone(t, 50, 0.1, 0.1, [1], 40); }
      noise(t + beat / 2, 0.05, 0.15, 90, true);
      if (busyHats) { noise(t + beat / 4, 0.03, 0.06, 120, true); noise(t + 3 * beat / 4, 0.03, 0.06, 120, true); }
    }
    for (let e = 0; e < 8; e++) {
      tone(barStart + e * beat / 2, rootMidi + 12 + (e % 4 === 3 ? 12 : 0), beat / 2, 0.32, [1, 0.35, 0.1], 7);
    }
    [0, 2].forEach(b => chordNotes.forEach(n => tone(barStart + b * beat, n, beat * 1.8, 0.12, [1, 0.5, 0.22, 0.08], 2.6)));
    for (let m = 0; m < 4; m++) {
      const idx = melodyIdx[(bar * 4 + m) % melodyIdx.length];
      tone(barStart + m * beat, tonicMidi + 12 + scaleSteps[idx], beat * 0.95, 0.15, [1, 0.4, 0.12], 5);
    }
  }
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = peak > 0 ? 0.92 / peak : 1;
  for (let i = 0; i < out.length; i++) out[i] *= g;
  return out;
}

const cases = [
  { label: 'C major @ 96', bpm: 96, tonicPc: 0, mode: 'major', expectKey: 'C major' },
  { label: 'E\u266d major @ 124', bpm: 124, tonicPc: 3, mode: 'major', expectKey: 'E\u266d major' },
  { label: 'G major @ 140', bpm: 140, tonicPc: 7, mode: 'major', expectKey: 'G major' },
  { label: 'B\u266d major @ 174 (busy hats)', bpm: 174, tonicPc: 10, mode: 'major', expectKey: 'B\u266d major', busyHats: true },
  { label: 'D minor @ 96', bpm: 96, tonicPc: 2, mode: 'minor', expectKey: 'D minor' },
  { label: 'E minor @ 140', bpm: 140, tonicPc: 4, mode: 'minor', expectKey: 'E minor' },
  { label: 'F\u266f minor @ 174', bpm: 174, tonicPc: 6, mode: 'minor', expectKey: 'F\u266f minor' },
  { label: 'A minor @ 124 detuned +35c', bpm: 124, tonicPc: 9, mode: 'minor', expectKey: 'A minor', detuneCents: 35 },
  { label: 'F major @ 85', bpm: 85, tonicPc: 5, mode: 'major', expectKey: 'F major' },
  { label: 'A major @ 128', bpm: 128, tonicPc: 9, mode: 'major', expectKey: 'A major' },
  { label: 'D major @ 150 busy', bpm: 150, tonicPc: 2, mode: 'major', expectKey: 'D major', busyHats: true },
  { label: 'C minor @ 90', bpm: 90, tonicPc: 0, mode: 'minor', expectKey: 'C minor' },
  { label: 'G minor @ 122', bpm: 122, tonicPc: 7, mode: 'minor', expectKey: 'G minor' },
  { label: 'B minor @ 160', bpm: 160, tonicPc: 11, mode: 'minor', expectKey: 'B minor' },
  { label: 'E major @ 132 detuned -25c', bpm: 132, tonicPc: 4, mode: 'major', expectKey: 'E major', detuneCents: -25 },
  { label: 'A\u266d major @ 110', bpm: 110, tonicPc: 8, mode: 'major', expectKey: 'A\u266d major' },
];

let bpmPass = 0, keyPass = 0;
console.log('case | expected | detected BPM (conf) | detected key (conf) | tuning | runner-up key');
for (const c of cases) {
  const samples = synthTrack(c);
  const t0 = Date.now();
  const r = engine.analyze(samples, SR);
  const ms = Date.now() - t0;
  const bpmOk = Math.abs(r.bpm - c.bpm) <= 0.5;
  const keyOk = r.key.name === c.expectKey;
  if (bpmOk) bpmPass++;
  if (keyOk) keyPass++;
  console.log(
    `${c.label} | ${c.bpm} BPM ${c.expectKey} | ${r.bpm} (${r.bpmConfidence}%) ${bpmOk ? 'OK' : 'MISS'} | ` +
    `${r.key.name} ${r.key.camelot} (${r.key.confidence}%) ${keyOk ? 'OK' : 'MISS'} | ${r.tuningCents}c | ` +
    `${r.keyCandidates[1].name} corr ${r.key.corr.toFixed(3)}/${r.keyCandidates[1].corr.toFixed(3)} | chroma ${r.chroma.map(x=>x.toFixed(2)).join(' ')} | intro ${JSON.stringify(r.introRoot)} | tempos ${r.tempoCandidates.map(c => c.bpm + ':' + c.score.toFixed(2)).join(',')} | ${ms}ms`
  );
}

// Built-in demo track check
const demo = engine.generateDemo(SR);
const rd = engine.analyze(demo.samples, demo.sampleRate);
const demoBpmOk = Math.abs(rd.bpm - 124) <= 0.5;
const demoKeyOk = rd.key.name === 'A minor';
console.log(`DEMO | 124 BPM A minor | ${rd.bpm} (${rd.bpmConfidence}%) ${demoBpmOk ? 'OK' : 'MISS'} | ${rd.key.name} ${rd.key.camelot} (${rd.key.confidence}%) ${demoKeyOk ? 'OK' : 'MISS'}`);

console.log(`\nBPM: ${bpmPass}/${cases.length} within 0.5 | Key: ${keyPass}/${cases.length} correct | Demo: ${demoBpmOk && demoKeyOk ? 'PASS' : 'FAIL'}`);
if (bpmPass < cases.length - 2 || keyPass < cases.length - 3 || !demoBpmOk || !demoKeyOk) {
  console.log('VALIDATION BELOW BAR');
  process.exit(1);
}
console.log('VALIDATION PASS');
