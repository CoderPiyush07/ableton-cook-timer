'use strict';
/* Key & BPM tab (v1.4.0): same approved analysis engine as the standalone
 * Song Key and BPM Finder (keybpm-engine.js, copied verbatim), adapted UI.
 * File / mic / demo intake, playback with beat markers, metronome, tap
 * tempo, copy result. Offline only — no network, no paste-a-link. */
(function () {
let kbActive = false;
const tabTimer = document.getElementById('tabTimer');
const tabKeyBpm = document.getElementById('tabKeyBpm');
function showView(view) {
  if (view === true) view = 'kb'; else if (!view) view = 'timer';
  kbActive = view === 'kb';
  document.getElementById('timerView').classList.toggle('hidden', view !== 'timer');
  document.getElementById('keyBpmView').classList.toggle('hidden', view !== 'kb');
  document.getElementById('bottomBar').classList.toggle('hidden', view !== 'timer');
  for (const [tab, name] of [[tabTimer, 'timer'], [tabKeyBpm, 'kb']]) {
    tab.classList.toggle('active', view === name);
    tab.setAttribute('aria-selected', String(view === name));
  }
  if (kbActive) { drawWaveform(currentTime()); drawChromagram(); }
}
tabTimer.addEventListener('click', () => showView('timer'));
tabKeyBpm.addEventListener('click', () => showView('kb'));
window.__kbShowView = showView; // dev screenshot hook
'use strict';
/* Renderer: file / mic / demo intake, playback with beat markers,
 * metronome, tap tempo, and result display. Analysis lives in engine.js.
 * No network calls anywhere in this app. */

const $ = (id) => document.getElementById(id);
const els = {
  dropOverlay: $('kbDropOverlay'), dropZone: $('kbDropZone'), fileInput: $('kbFileInput'),
  recordBtn: $('kbRecordBtn'), demoBtn: $('kbDemoBtn'), status: $('kbStatus'), errorBox: $('kbError'),
  trackName: $('kbTrackName'), trackMeta: $('kbTrackMeta'), waveform: $('kbWaveform'),
  playBtn: $('kbPlayBtn'), timeLabel: $('kbTimeLabel'), beatLight: $('kbBeatLight'),
  metroBtn: $('kbMetroBtn'), metroLabel: $('kbMetroLabel'), tapBtn: $('kbTapBtn'), tapLabel: $('kbTapLabel'),
  copyBtn: $('kbCopyBtn'), copyLabel: $('kbCopyLabel'),
  bpmValue: $('kbBpmValue'), bpmBadge: $('kbBpmBadge'),
  bpmConfidenceBar: $('kbBpmConfBar'), bpmConfidenceLabel: $('kbBpmConfLabel'),
  halfBtn: $('kbHalfBtn'), doubleBtn: $('kbDoubleBtn'), tempoCandidates: $('kbTempoCandidates'),
  keyValue: $('kbKeyValue'), camelotBadge: $('kbCamelotBadge'),
  keyConfidenceBar: $('kbKeyConfBar'), keyConfidenceLabel: $('kbKeyConfLabel'),
  keyMeta: $('kbKeyMeta'), keyCandidates: $('kbKeyCandidates'),
  chromagram: $('kbChromagram'), tuningLabel: $('kbTuningLabel')
};

const state = {
  ctx: null,
  buffer: null,          // AudioBuffer for playback
  mono: null,            // Float32Array mono mix (waveform + analysis)
  trackName: '',
  result: null,          // engine result
  displayBpm: null,
  displayKey: null,
  beatTimes: [],
  playing: false,
  source: null,
  startedAt: 0,          // ctx time when playback (re)started
  offset: 0,             // seconds into the track at startedAt
  raf: null,
  lastBeatIndex: -1,
  metroOn: false,
  metroTimer: null,
  metroNextTime: 0,
  metroBeatCount: 0,
  taps: [],
  recording: null        // { recorder, stream, chunks, startedAt, timer }
};

function audioCtx() {
  if (!state.ctx) state.ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (state.ctx.state === 'suspended') state.ctx.resume();
  return state.ctx;
}

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}
function setStatus(msg) { els.status.textContent = msg || ''; }
function showError(msg) {
  els.errorBox.classList.toggle('hidden', !msg);
  els.errorBox.textContent = msg || '';
}

// --------------------------------------------------------------- intake
async function loadFile(file) {
  if (!file) return;
  showError('');
  setStatus('Reading ' + file.name + ' …');
  try {
    const arrayBuffer = await file.arrayBuffer();
    await decodeAndAnalyze(arrayBuffer, file.name);
  } catch (err) {
    setStatus('');
    showError('Could not read that file. It may be corrupted or in a format this app cannot decode. ' +
      'MP3, WAV, M4A, OGG and FLAC usually work best.');
  }
}

async function decodeAndAnalyze(arrayBuffer, name) {
  const ctx = audioCtx();
  let buffer;
  try {
    buffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } catch (err) {
    setStatus('');
    showError('That file could not be decoded as audio. Try an MP3, WAV, M4A, OGG or FLAC file.');
    return;
  }
  const mono = downmix(buffer);
  setTrack(buffer, mono, name);
  runAnalysis(mono, buffer.sampleRate);
}

function downmix(buffer) {
  const len = buffer.length;
  const mono = new Float32Array(len);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < len; i++) mono[i] += data[i] / buffer.numberOfChannels;
  }
  return mono;
}

function setTrack(buffer, mono, name) {
  stopPlayback();
  state.buffer = buffer;
  state.mono = mono;
  state.trackName = name;
  state.offset = 0;
  state.result = null;
  state.beatTimes = [];
  els.trackName.textContent = name;
  els.trackMeta.textContent = fmtTime(buffer.duration) + ' · ' +
    (buffer.numberOfChannels === 1 ? 'mono' : 'stereo') + ' · ' +
    Math.round(buffer.sampleRate / 100) / 10 + ' kHz';
  els.playBtn.disabled = false;
  els.playBtn.textContent = '▶ Play';
  updateTimeLabel(0);
  drawWaveform(0);
}

function runAnalysis(mono, sampleRate) {
  setStatus('Analysing tempo and key …');
  // Let the status paint before the (synchronous) analysis runs.
  setTimeout(() => {
    try {
      const result = window.SongEngine.analyze(mono, sampleRate);
      state.result = result;
      state.displayBpm = result.bpm;
      state.displayKey = result.key;
      state.beatTimes = result.beatTimes.slice();
      renderResult();
      drawWaveform(currentTime());
      setStatus('Done — measured from the audio on this PC.');
    } catch (err) {
      setStatus('');
      showError(err && err.message ? err.message : 'Analysis failed for that audio.');
    }
  }, 30);
}

// ---------------------------------------------------------------- demo
els.demoBtn.addEventListener('click', () => {
  showError('');
  const ctx = audioCtx();
  const demo = window.SongEngine.generateDemo(ctx.sampleRate);
  const buffer = ctx.createBuffer(1, demo.samples.length, demo.sampleRate);
  buffer.copyToChannel(demo.samples, 0);
  setTrack(buffer, demo.samples, 'Demo track (generated in-app · 124 BPM · A minor)');
  runAnalysis(demo.samples, demo.sampleRate);
});

// ----------------------------------------------------------------- mic
els.recordBtn.addEventListener('click', async () => {
  if (state.recording) { stopRecording(); return; }
  showError('');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showError('Microphone recording is not available in this build. You can still drop an audio file in.');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      const arrayBuffer = await blob.arrayBuffer();
      await decodeAndAnalyze(arrayBuffer, 'Microphone recording');
    };
    state.recording = { recorder, stream, chunks, startedAt: Date.now() };
    recorder.start();
    els.recordBtn.textContent = '■ Stop recording';
    els.recordBtn.classList.add('kb-recording');
    setStatus('Recording … play or sing at least 15–20 seconds, then stop. (Auto-stops at 60 s.)');
    state.recording.timer = setTimeout(() => { if (state.recording) stopRecording(); }, 60000);
  } catch (err) {
    showError('Microphone access was denied or no microphone was found. ' +
      'Check Windows Settings → Privacy → Microphone, or just drop an audio file in instead.');
  }
});

function stopRecording() {
  if (!state.recording) return;
  clearTimeout(state.recording.timer);
  const { recorder } = state.recording;
  state.recording = null;
  els.recordBtn.textContent = '● Record from mic';
  els.recordBtn.classList.remove('kb-recording');
  setStatus('Processing recording …');
  recorder.stop();
}

// ------------------------------------------------------------ file input
els.dropZone.addEventListener('click', () => els.fileInput.click());
els.dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
});
els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files && els.fileInput.files[0]) loadFile(els.fileInput.files[0]);
  els.fileInput.value = '';
});
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  els.dropOverlay.classList.remove('hidden');
});
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.dropOverlay.classList.add('hidden');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.add('hidden');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) { showView(true); loadFile(file); }
});

// -------------------------------------------------------------- playback
function currentTime() {
  if (!state.buffer) return 0;
  if (!state.playing) return state.offset;
  return Math.min(state.buffer.duration, state.offset + (audioCtx().currentTime - state.startedAt));
}
function updateTimeLabel(t) {
  els.timeLabel.textContent = fmtTime(t) + ' / ' + fmtTime(state.buffer ? state.buffer.duration : 0);
}
function play(fromOffset) {
  if (!state.buffer) return;
  const ctx = audioCtx();
  stopSource();
  const source = ctx.createBufferSource();
  source.buffer = state.buffer;
  const gain = ctx.createGain();
  gain.gain.value = 0.95;
  source.connect(gain).connect(ctx.destination);
  state.offset = Math.max(0, Math.min(fromOffset || 0, state.buffer.duration - 0.05));
  state.startedAt = ctx.currentTime;
  state.source = source;
  state.playing = true;
  state.lastBeatIndex = -1;
  source.onended = () => {
    if (state.source === source && state.playing) {
      state.playing = false;
      state.offset = 0;
      els.playBtn.textContent = '▶ Play';
      updateTimeLabel(0);
      drawWaveform(0);
      cancelAnimationFrame(state.raf);
    }
  };
  source.start(0, state.offset);
  els.playBtn.textContent = '❚❚ Pause';
  tick();
}
function stopSource() {
  if (state.source) {
    state.source.onended = null;
    try { state.source.stop(); } catch (e) { /* already stopped */ }
    state.source = null;
  }
}
function pausePlayback() {
  state.offset = currentTime();
  state.playing = false;
  stopSource();
  els.playBtn.textContent = '▶ Play';
  cancelAnimationFrame(state.raf);
  drawWaveform(state.offset);
}
function stopPlayback() {
  state.playing = false;
  stopSource();
  cancelAnimationFrame(state.raf);
  els.beatLight.classList.remove('on');
}
els.playBtn.addEventListener('click', () => {
  if (!state.buffer) return;
  if (state.playing) pausePlayback();
  else play(state.offset >= state.buffer.duration - 0.1 ? 0 : state.offset);
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && kbActive && state.buffer && !/INPUT|BUTTON/.test(document.activeElement.tagName)) {
    e.preventDefault();
    els.playBtn.click();
  }
});
els.waveform.addEventListener('click', (e) => {
  if (!state.buffer) return;
  const rect = els.waveform.getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const t = frac * state.buffer.duration;
  if (state.playing) play(t);
  else { state.offset = t; updateTimeLabel(t); drawWaveform(t); }
});

function tick() {
  if (!state.playing) return;
  const t = currentTime();
  updateTimeLabel(t);
  drawWaveform(t);
  // beat light
  let idx = -1;
  for (let i = 0; i < state.beatTimes.length; i++) {
    if (state.beatTimes[i] <= t) idx = i; else break;
  }
  if (idx !== state.lastBeatIndex && idx >= 0) {
    state.lastBeatIndex = idx;
    els.beatLight.classList.add('on');
    setTimeout(() => els.beatLight.classList.remove('on'), 110);
  }
  state.raf = requestAnimationFrame(tick);
}

// -------------------------------------------------------------- waveform
function drawWaveform(playheadSec) {
  const canvas = els.waveform;
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 600;
  const height = 104;
  if (canvas.width !== width * dpr) { canvas.width = width * dpr; canvas.height = height * dpr; }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);
  const mid = height / 2;
  if (!state.mono || !state.buffer) {
    g.strokeStyle = '#2c2c31';
    g.beginPath(); g.moveTo(0, mid); g.lineTo(width, mid); g.stroke();
    g.fillStyle = '#55555e';
    g.font = '14px "Segoe UI", sans-serif';
    g.textAlign = 'center';
    g.fillText('Waveform will appear here', width / 2, mid - 12);
    return;
  }
  const mono = state.mono;
  const duration = state.buffer.duration;
  const samplesPerPx = mono.length / width;
  g.fillStyle = '#b8e62e';
  for (let x = 0; x < width; x++) {
    const start = Math.floor(x * samplesPerPx);
    const end = Math.min(mono.length, Math.floor((x + 1) * samplesPerPx));
    let peak = 0;
    const step = Math.max(1, Math.floor((end - start) / 64));
    for (let i = start; i < end; i += step) peak = Math.max(peak, Math.abs(mono[i]));
    const h = Math.max(1.5, peak * (mid - 6));
    g.fillRect(x, mid - h, 1, h * 2);
  }
  // beat markers
  g.strokeStyle = 'rgba(255,255,255,0.55)';
  g.lineWidth = 1;
  state.beatTimes.forEach((bt) => {
    const x = (bt / duration) * width;
    g.beginPath(); g.moveTo(x, 6); g.lineTo(x, 22); g.stroke();
    g.beginPath(); g.moveTo(x, height - 22); g.lineTo(x, height - 6); g.stroke();
  });
  // playhead
  if (playheadSec > 0) {
    const x = (playheadSec / duration) * width;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, height); g.stroke();
  }
}
window.addEventListener('resize', () => { drawWaveform(currentTime()); drawChromagram(); });

// --------------------------------------------------------------- results
function confidenceWord(pct) {
  return pct >= 85 ? 'high confidence' : pct >= 65 ? 'good confidence' : pct >= 45 ? 'moderate confidence' : 'low confidence';
}

function renderResult() {
  const r = state.result;
  if (!r) return;
  renderBpm();
  renderKey();
  drawChromagram();
  els.tuningLabel.textContent = 'tuning ' + (r.tuningCents > 0 ? '+' : '') + r.tuningCents + ' cents';
  els.copyBtn.disabled = false;
  els.metroBtn.disabled = false;
}

function renderBpm() {
  const r = state.result;
  els.bpmValue.textContent = state.displayBpm.toFixed(1);
  const isOverride = Math.abs(state.displayBpm - r.bpm) > 0.05;
  els.bpmBadge.textContent = isOverride ? 'Adjusted by you' : confidenceWord(r.bpmConfidence);
  els.bpmConfidenceBar.style.width = r.bpmConfidence + '%';
  els.bpmConfidenceLabel.textContent = r.bpmConfidence + '% · ' + confidenceWord(r.bpmConfidence);
  els.halfBtn.disabled = state.displayBpm / 2 < 30;
  els.doubleBtn.disabled = state.displayBpm * 2 > 300;
  els.metroLabel.textContent = state.displayBpm.toFixed(1) + ' BPM';
  els.tempoCandidates.innerHTML = '';
  els.tempoCandidates.classList.toggle('low-conf', r.bpmConfidence < 70);
  r.tempoCandidates.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'kb-candidate' + (Math.abs(c.bpm - state.displayBpm) < 0.05 ? ' active' : '');
    btn.textContent = c.bpm.toFixed(1) + ' BPM · ' + c.confidence + '%';
    btn.addEventListener('click', () => setBpm(c.bpm));
    els.tempoCandidates.appendChild(btn);
  });
}

function renderKey() {
  const r = state.result;
  const k = state.displayKey;
  els.keyValue.textContent = k.name;
  els.camelotBadge.textContent = 'Camelot ' + k.camelot;
  els.keyConfidenceBar.style.width = k.confidence + '%';
  els.keyConfidenceLabel.textContent = k.confidence + '% · ' + confidenceWord(k.confidence);
  els.keyMeta.innerHTML =
    'Relative key: <strong></strong><br>Scale notes: <strong></strong>';
  els.keyMeta.querySelectorAll('strong')[0].textContent = k.relative;
  els.keyMeta.querySelectorAll('strong')[1].textContent = k.scaleNotes.join(' · ');
  els.keyCandidates.innerHTML = '';
  els.keyCandidates.classList.toggle('low-conf', k.confidence < 70);
  r.keyCandidates.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'kb-candidate' + (c.name === k.name ? ' active' : '');
    btn.textContent = c.name + ' ' + c.camelot + ' · ' + c.confidence + '%';
    btn.addEventListener('click', () => { state.displayKey = c; renderKey(); drawChromagram(); });
    els.keyCandidates.appendChild(btn);
  });
}

function setBpm(bpm) {
  state.displayBpm = Math.round(bpm * 10) / 10;
  // Rebuild the beat grid at the new tempo, keeping the detected phase.
  if (state.buffer && state.result && state.result.beatTimes.length) {
    const period = 60 / state.displayBpm;
    let anchor = state.result.beatTimes[0] % period;
    const beats = [];
    for (let t = anchor; t <= state.buffer.duration; t += period) beats.push(t);
    state.beatTimes = beats;
    state.lastBeatIndex = -1;
  }
  renderBpm();
  drawWaveform(currentTime());
  if (state.metroOn) restartMetronome();
}
els.halfBtn.addEventListener('click', () => setBpm(state.displayBpm / 2));
els.doubleBtn.addEventListener('click', () => setBpm(state.displayBpm * 2));

// ------------------------------------------------------------ chromagram
const NOTE_LABELS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
function drawChromagram() {
  const canvas = els.chromagram;
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 420;
  const height = 92;
  if (canvas.width !== width * dpr) { canvas.width = width * dpr; canvas.height = height * dpr; }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);
  const chroma = state.result ? state.result.chroma : new Array(12).fill(0);
  const max = Math.max.apply(null, chroma.concat([0.001]));
  const tonicPc = state.displayKey ? state.displayKey.pc : -1;
  const barW = width / 12;
  for (let i = 0; i < 12; i++) {
    const h = (chroma[i] / max) * (height - 34);
    g.fillStyle = i === tonicPc ? '#b8e62e' : '#3d3d44';
    const x = i * barW + 3;
    g.beginPath();
    g.roundRect(x, height - 24 - h, barW - 6, Math.max(2, h), 4);
    g.fill();
    g.fillStyle = i === tonicPc ? '#f4f4f5' : '#8b8b93';
    g.font = (i === tonicPc ? '700 ' : '') + '12px "Segoe UI", sans-serif';
    g.textAlign = 'center';
    g.fillText(NOTE_LABELS[i], i * barW + barW / 2, height - 6);
  }
}

// ------------------------------------------------------------- metronome
function metroClick(time, accent) {
  const ctx = audioCtx();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1560 : 1040;
  gain.gain.setValueAtTime(accent ? 0.5 : 0.32, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.07);
  osc.connect(gain).connect(ctx.destination);
  osc.start(time);
  osc.stop(time + 0.09);
  const delayMs = Math.max(0, (time - ctx.currentTime) * 1000);
  setTimeout(() => {
    els.beatLight.classList.add('on');
    setTimeout(() => els.beatLight.classList.remove('on'), 110);
  }, delayMs);
}
function metroScheduler() {
  const ctx = audioCtx();
  while (state.metroNextTime < ctx.currentTime + 0.18) {
    metroClick(state.metroNextTime, state.metroBeatCount % 4 === 0);
    state.metroNextTime += 60 / state.displayBpm;
    state.metroBeatCount++;
  }
}
function startMetronome() {
  if (!state.displayBpm) return;
  const ctx = audioCtx();
  state.metroOn = true;
  state.metroBeatCount = 0;
  state.metroNextTime = ctx.currentTime + 0.06;
  state.metroTimer = setInterval(metroScheduler, 40);
  metroScheduler();
  els.metroBtn.textContent = 'Stop';
}
function stopMetronome() {
  state.metroOn = false;
  clearInterval(state.metroTimer);
  els.metroBtn.textContent = 'Start';
}
function restartMetronome() { stopMetronome(); startMetronome(); }
els.metroBtn.addEventListener('click', () => {
  if (state.metroOn) stopMetronome(); else startMetronome();
});

// -------------------------------------------------------------- tap tempo
els.tapBtn.addEventListener('click', () => {
  const now = performance.now();
  if (state.taps.length && now - state.taps[state.taps.length - 1] > 2200) state.taps = [];
  state.taps.push(now);
  if (state.taps.length > 9) state.taps.shift();
  if (state.taps.length < 2) { els.tapLabel.textContent = 'keep tapping…'; return; }
  const intervals = [];
  for (let i = 1; i < state.taps.length; i++) intervals.push(state.taps[i] - state.taps[i - 1]);
  const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  const bpm = Math.round((60000 / avg) * 10) / 10;
  els.tapLabel.textContent = bpm.toFixed(1) + ' BPM (' + state.taps.length + ' taps)';
  if (state.result && state.taps.length >= 4) setBpm(bpm);
});

// ------------------------------------------------------------------- copy
els.copyBtn.addEventListener('click', async () => {
  if (!state.result) return;
  const r = state.result, k = state.displayKey;
  const text =
    state.trackName + '\n' +
    'Tempo: ' + state.displayBpm.toFixed(1) + ' BPM (' + r.bpmConfidence + '% confidence)\n' +
    'Key: ' + k.name + ' · Camelot ' + k.camelot + ' (' + k.confidence + '% confidence)\n' +
    'Relative key: ' + k.relative + '\n' +
    'Scale: ' + k.scaleNotes.join(' ') + '\n' +
    'Tuning: ' + (r.tuningCents > 0 ? '+' : '') + r.tuningCents + ' cents\n' +
    'Measured offline with Cook with Ableton.';
  try {
    if (window.cook && window.cook.copyText) await window.desktop.copyText(text);
    else await navigator.clipboard.writeText(text);
    els.copyLabel.textContent = 'Copied ✓';
  } catch (err) {
    els.copyLabel.textContent = 'Copy failed';
  }
  setTimeout(() => { els.copyLabel.textContent = ''; }, 2500);
});

// initial paint
drawWaveform(0);
drawChromagram();

})();
