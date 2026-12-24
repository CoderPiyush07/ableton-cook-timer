/*
 * Song Key and BPM Finder — analysis engine.
 * Pure JavaScript, no dependencies, no network. Runs in the Electron
 * renderer and in Node (for the headless validation tests).
 *
 * Tempo: spectral-flux onset envelope -> autocorrelation tempogram with
 *        harmonic summation + a mild tempo prior -> dynamic-programming
 *        beat tracking -> linear-regression refinement of the period.
 * Key:   FFT chromagram (tuning-offset aware, bass-weighted) correlated
 *        against Krumhansl-Schmuckler major/minor key profiles (24 keys).
 */
(function (global) {
  'use strict';

  // ---------------------------------------------------------------- utils
  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function median(arr) {
    if (!arr.length) return 0;
    var s = Array.prototype.slice.call(arr).sort(function (a, b) { return a - b; });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function percentile(arr, p) {
    if (!arr.length) return 0;
    var s = Array.prototype.slice.call(arr).sort(function (a, b) { return a - b; });
    return s[clamp(Math.floor(p * s.length), 0, s.length - 1)];
  }
  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  // ---------------------------------------------------------------- FFT
  function fft(re, im) {
    var n = re.length;
    for (var i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len;
      var wr = Math.cos(ang), wi = Math.sin(ang);
      for (var i2 = 0; i2 < n; i2 += len) {
        var cwr = 1, cwi = 0;
        var half = len >> 1;
        for (var k = 0; k < half; k++) {
          var ur = re[i2 + k], ui = im[i2 + k];
          var vr = re[i2 + k + half] * cwr - im[i2 + k + half] * cwi;
          var vi = re[i2 + k + half] * cwi + im[i2 + k + half] * cwr;
          re[i2 + k] = ur + vr; im[i2 + k] = ui + vi;
          re[i2 + k + half] = ur - vr; im[i2 + k + half] = ui - vi;
          var nwr = cwr * wr - cwi * wi;
          cwi = cwr * wi + cwi * wr; cwr = nwr;
        }
      }
    }
  }

  var hannCache = {};
  function hann(n) {
    if (!hannCache[n]) {
      var w = new Float32Array(n);
      for (var i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
      hannCache[n] = w;
    }
    return hannCache[n];
  }

  // Magnitude STFT. Returns { mags: [Float32Array(half)], frameRate }
  function stft(samples, sampleRate, frameSize, hop) {
    var win = hann(frameSize);
    var half = frameSize >> 1;
    var frames = Math.max(0, Math.floor((samples.length - frameSize) / hop) + 1);
    var mags = new Array(frames);
    var re = new Float32Array(frameSize), im = new Float32Array(frameSize);
    for (var f = 0; f < frames; f++) {
      var off = f * hop;
      for (var i = 0; i < frameSize; i++) { re[i] = samples[off + i] * win[i]; im[i] = 0; }
      fft(re, im);
      var mag = new Float32Array(half);
      for (var b = 0; b < half; b++) mag[b] = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
      mags[f] = mag;
    }
    return { mags: mags, frameRate: sampleRate / hop, frameSize: frameSize, hop: hop };
  }

  // ------------------------------------------------------------ preparation
  function downsample(samples, sampleRate, target) {
    var factor = Math.max(1, Math.round(sampleRate / target));
    if (factor === 1) return { samples: samples, sampleRate: sampleRate };
    var outLen = Math.floor(samples.length / factor);
    var out = new Float32Array(outLen);
    for (var i = 0; i < outLen; i++) {
      var sum = 0, base = i * factor;
      for (var k = 0; k < factor; k++) sum += samples[base + k];
      out[i] = sum / factor;
    }
    return { samples: out, sampleRate: sampleRate / factor };
  }

  // For very long files analyse the loudest ~150 s window.
  function selectSegment(samples, sampleRate, maxSec) {
    var maxLen = Math.floor(maxSec * sampleRate);
    if (samples.length <= maxLen) return { samples: samples, offsetSec: 0 };
    var block = sampleRate; // 1 s blocks
    var nBlocks = Math.floor(samples.length / block);
    var energy = new Float64Array(nBlocks);
    for (var b = 0; b < nBlocks; b++) {
      var sum = 0, base = b * block;
      for (var i = 0; i < block; i += 16) { var v = samples[base + i]; sum += v * v; }
      energy[b] = sum;
    }
    var winBlocks = Math.floor(maxSec);
    var best = 0, bestSum = -1, run = 0;
    for (var s = 0; s < nBlocks; s++) {
      run += energy[s];
      if (s >= winBlocks) run -= energy[s - winBlocks];
      if (s >= winBlocks - 1 && run > bestSum) { bestSum = run; best = s - winBlocks + 1; }
    }
    var start = best * block;
    return { samples: samples.subarray(start, start + maxLen), offsetSec: best };
  }

  // ---------------------------------------------------------------- tuning
  function estimateTuningCents(spec, sampleRate) {
    var binHz = sampleRate / spec.frameSize;
    var hist = new Float64Array(21); // -50..+50 cents, 5-cent bins
    var total = 0;
    for (var f = 0; f < spec.mags.length; f++) {
      var mag = spec.mags[f];
      var frameMax = 0;
      for (var b = 2; b < mag.length; b++) if (mag[b] > frameMax) frameMax = mag[b];
      if (frameMax <= 0) continue;
      var thresh = frameMax * 0.12;
      for (var b2 = 3; b2 < mag.length - 1; b2++) {
        var freq = b2 * binHz;
        if (freq < 60 || freq > 2500) continue;
        var m = mag[b2];
        if (m < thresh || m <= mag[b2 - 1] || m < mag[b2 + 1]) continue;
        // parabolic interpolation on log magnitude
        var a = Math.log(mag[b2 - 1] + 1e-9), c = Math.log(m + 1e-9), d = Math.log(mag[b2 + 1] + 1e-9);
        var denom = a - 2 * c + d;
        var delta = denom !== 0 ? clamp(0.5 * (a - d) / denom, -0.5, 0.5) : 0;
        var peakFreq = (b2 + delta) * binHz;
        var midiFloat = 69 + 12 * Math.log2(peakFreq / 440);
        var dev = (midiFloat - Math.round(midiFloat)) * 100; // -50..50
        var weight = Math.sqrt(m / frameMax);
        var pos = (dev + 50) / 5; // 0..20
        var lo = Math.floor(pos), frac = pos - lo;
        hist[lo % 21] += weight * (1 - frac);
        hist[(lo + 1) % 21] += weight * frac;
        total += weight;
      }
    }
    if (total < 5) return 0;
    // circular smoothing
    var smooth = new Float64Array(21);
    var kernel = [1, 2, 3, 2, 1];
    for (var i = 0; i < 21; i++) {
      var acc = 0;
      for (var k = -2; k <= 2; k++) acc += kernel[k + 2] * hist[(i + k + 21) % 21];
      smooth[i] = acc;
    }
    var peak = 0;
    for (var j = 1; j < 21; j++) if (smooth[j] > smooth[peak]) peak = j;
    // centroid around the peak (circular, in cents relative to peak bin)
    var wSum = 0, cSum = 0;
    for (var o = -2; o <= 2; o++) {
      var w = smooth[(peak + o + 21) % 21];
      wSum += w; cSum += w * o * 5;
    }
    var cents = peak * 5 - 50 + (wSum > 0 ? cSum / wSum : 0);
    if (cents > 50) cents -= 100;
    if (cents < -50) cents += 100;
    return clamp(cents, -50, 50);
  }

  // ----------------------------------------------------------------- chroma
  // Weight for bass-root estimation: favour true bass fundamentals
  // (65-180 Hz), taper kick-drum lows and chord-note highs.
  function bassWeight(freq) {
    if (freq < 60) return 0.25;
    if (freq > 180) return Math.max(0.25, 1 - (freq - 180) / 160);
    return 1;
  }

  function computeChroma(spec, sampleRate, tuningCents, weightIntro) {
    var binHz = sampleRate / spec.frameSize;
    var frameSums = new Float64Array(spec.mags.length);
    for (var f = 0; f < spec.mags.length; f++) {
      var mag = spec.mags[f], s = 0;
      for (var b = 1; b < mag.length; b++) s += mag[b];
      frameSums[f] = s;
    }
    var med = median(frameSums) || 1;
    var chroma = new Float64Array(12);
    var bass = new Float64Array(12);
    var tuningSemi = tuningCents / 100;

    for (var f2 = 0; f2 < spec.mags.length; f2++) {
      if (frameSums[f2] < med * 0.22) continue; // skip near-silent frames
      var mag2 = spec.mags[f2];
      var frameChroma = new Float64Array(12);
      var frameBass = new Float64Array(12);
      for (var b2 = 1; b2 < mag2.length; b2++) {
        var freq = b2 * binHz;
        if (freq < 50 || freq > 6000) continue;
        var midiFloat = 69 + 12 * Math.log2(freq / 440) - tuningSemi;
        var nearest = Math.round(midiFloat);
        var dist = midiFloat - nearest;
        var gauss = Math.exp(-(dist * dist) / (2 * 0.32 * 0.32));
        if (gauss < 0.02) continue;
        var pc = ((nearest % 12) + 12) % 12;
        var weight = Math.sqrt(mag2[b2]) * gauss;
        // frequency weighting: emphasise fundamentals, taper extremes
        var fw = 1;
        if (freq > 1200) fw = Math.max(0.3, 1 - 0.45 * Math.log2(freq / 1200));
        if (freq < 90) fw = 0.55 + 0.45 * (freq - 50) / 40;
        frameChroma[pc] += weight * fw;
        if (freq >= 50 && freq <= 260) frameBass[pc] += weight * bassWeight(freq);
      }
      var sumC = 0, sumB = 0;
      for (var p = 0; p < 12; p++) { sumC += frameChroma[p]; sumB += frameBass[p]; }
      if (sumC <= 0) continue;
      var frameWeight = clamp(frameSums[f2] / med, 0.25, 1);
      if (weightIntro) {
        // Songs usually open on or near the tonic; weight the opening
        // seconds extra. This is what separates a minor key from its
        // relative major when the pitch-class totals are near-identical.
        var tSec = f2 * spec.hop / sampleRate;
        if (tSec < 2.5) frameWeight *= 1.8;
        else if (tSec < 5) frameWeight *= 1.3;
      }
      for (var p2 = 0; p2 < 12; p2++) {
        chroma[p2] += (frameChroma[p2] / sumC) * frameWeight;
        if (sumB > 0) bass[p2] += (frameBass[p2] / sumB) * frameWeight;
      }
    }
    var norm = function (arr) {
      var s = 0; for (var i = 0; i < 12; i++) s += arr[i];
      if (s <= 0) return arr;
      for (var j = 0; j < 12; j++) arr[j] /= s;
      return arr;
    };
    // Sharpen: emphasise dominant pitch classes, suppress harmonic spill.
    for (var sh = 0; sh < 12; sh++) { chroma[sh] = chroma[sh]; bass[sh] = bass[sh]; }
    norm(chroma); norm(bass);
    var blended = new Float64Array(12);
    for (var q = 0; q < 12; q++) blended[q] = 0.78 * chroma[q] + 0.22 * bass[q];
    return blended;
  }

  // -------------------------------------------------------------------- key
  // Ensemble of published key profiles: Krumhansl-Schmuckler, Temperley,
  // and Albrecht-Shanahan (Edma, trained on real corpora). KS alone is
  // notorious for relative major/minor confusion on pop music.
  var KEY_PROFILES = [
    { w: 0.55,
      major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
      minor: [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] },
    { w: 0.20,
      major: [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0],
      minor: [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0] },
    { w: 0.25,
      major: [0.142, 0.060, 0.082, 0.060, 0.096, 0.104, 0.057, 0.124, 0.059, 0.087, 0.057, 0.072],
      minor: [0.142, 0.057, 0.094, 0.104, 0.060, 0.089, 0.057, 0.124, 0.087, 0.060, 0.072, 0.081] }
  ];
  var MAJOR_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  var MINOR_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];
  var MAJOR_CAMELOT = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
  var MINOR_CAMELOT = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];
  var NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

  function keyInfo(pc, mode) {
    var name = (mode === 'major' ? MAJOR_NAMES[pc] : MINOR_NAMES[pc]) + ' ' + mode;
    var relPc = mode === 'major' ? (pc + 9) % 12 : (pc + 3) % 12;
    var relMode = mode === 'major' ? 'minor' : 'major';
    var steps = mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
    return {
      pc: pc, mode: mode, name: name,
      camelot: mode === 'major' ? MAJOR_CAMELOT[pc] : MINOR_CAMELOT[pc],
      relative: (relMode === 'major' ? MAJOR_NAMES[relPc] : MINOR_NAMES[relPc]) + ' ' + relMode,
      scaleNotes: steps.map(function (s) { return NOTE_NAMES[(pc + s) % 12]; })
    };
  }

  function correlate(chroma, profile, tonic) {
    var n = 12, mc = 0, mp = 0;
    for (var i = 0; i < n; i++) { mc += chroma[i]; mp += profile[i]; }
    mc /= n; mp /= n;
    var num = 0, dc = 0, dp = 0;
    for (var j = 0; j < n; j++) {
      var c = chroma[(tonic + j) % 12] - mc;
      var p = profile[j] - mp;
      num += c * p; dc += c * c; dp += p * p;
    }
    return dc > 0 && dp > 0 ? num / Math.sqrt(dc * dp) : 0;
  }


  // Bass pitch-class profile of the opening bar. Songs usually open on
  // the tonic chord, so its bass root is a useful tonic prior — this is
  // the cue that separates a minor key from its relative major when the
  // overall pitch-class totals are almost identical.
  function introBassRoot(spec, sampleRate, tuningCents, introSec) {
    var binHz = sampleRate / spec.frameSize;
    var chroma = new Float64Array(12);
    var fullChroma = new Float64Array(12);
    var tuningSemi = tuningCents / 100;
    for (var f = 0; f < spec.mags.length; f++) {
      var tSec = f * spec.hop / sampleRate;
      if (tSec >= introSec) break;
      var mag = spec.mags[f];
      var frame = new Float64Array(12);
      var frameFull = new Float64Array(12);
      for (var b = 1; b < mag.length; b++) {
        var freq = b * binHz;
        if (freq < 45 || freq > 4000) continue;
        var midiFloat = 69 + 12 * Math.log2(freq / 440) - tuningSemi;
        var nearest = Math.round(midiFloat);
        var dist = midiFloat - nearest;
        var gauss = Math.exp(-(dist * dist) / (2 * 0.32 * 0.32));
        if (gauss < 0.02) continue;
        var pcIdx = ((nearest % 12) + 12) % 12;
        frameFull[pcIdx] += Math.sqrt(mag[b]) * gauss;
        if (freq <= 300) frame[pcIdx] += Math.sqrt(mag[b]) * gauss * bassWeight(freq);
      }
      var sum = 0, sumFull = 0;
      for (var p = 0; p < 12; p++) { sum += frame[p]; sumFull += frameFull[p]; }
      if (sum <= 0) continue;
      for (var p2 = 0; p2 < 12; p2++) {
        chroma[p2] += frame[p2] / sum;
        if (sumFull > 0) fullChroma[p2] += frameFull[p2] / sumFull;
      }
    }
    var total = 0;
    for (var q = 0; q < 12; q++) total += chroma[q];
    if (total <= 0) return null;
    var bestPc = 0;
    for (var r = 1; r < 12; r++) if (chroma[r] > chroma[bestPc]) bestPc = r;
    var fullTotal = 0;
    for (var u = 0; u < 12; u++) fullTotal += fullChroma[u];
    var introChroma = new Float64Array(12);
    if (fullTotal > 0) for (var v = 0; v < 12; v++) introChroma[v] = fullChroma[v] / fullTotal;
    return { pc: bestPc, share: chroma[bestPc] / total, introChroma: introChroma };
  }

  function detectKey(chroma, introBass) {
    var results = [];
    for (var pc = 0; pc < 12; pc++) {
      results.push({
        pc: pc, mode: 'major',
        corr: KEY_PROFILES.reduce(function (a, pr) { return a + pr.w * correlate(chroma, pr.major, pc); }, 0)
      });
      results.push({
        pc: pc, mode: 'minor',
        corr: KEY_PROFILES.reduce(function (a, pr) { return a + pr.w * correlate(chroma, pr.minor, pc); }, 0)
      });
    }
    if (introBass) {
      // Only boost a key that is already a close contender on the raw
      // correlation, so an opening IV/V chord cannot hijack the result.
      var ranked = results.slice().sort(function (a, b) { return b.corr - a.corr; });
      var contender = ranked.slice(0, 4).some(function (r) { return r.pc === introBass.pc; });
      if (contender) {
        var strength = clamp((introBass.share - 0.10) / 0.18, 0, 1);
        // Opening chord quality (minor vs major third above the bass
        // root) says which mode the tonic hypothesis should favour.
        var introMode = null;
        if (introBass.introChroma) {
          var minorThird = introBass.introChroma[(introBass.pc + 3) % 12];
          var majorThird = introBass.introChroma[(introBass.pc + 4) % 12];
          introMode = minorThird > majorThird ? 'minor' : 'major';
        }
        results.forEach(function (r) {
          if (r.pc !== introBass.pc) return;
          r.corr += (introMode && r.mode === introMode ? 0.30 : 0.06) * strength;
        });
      }
    }
    results.sort(function (a, b) { return b.corr - a.corr; });
    var top = results[0], second = results[1];
    var margin = top.corr - second.corr;
    var confidence = Math.round(clamp(38 + top.corr * 38 + margin * 110, 28, 97));
    var candidates = results.slice(0, 5).map(function (r) {
      var info = keyInfo(r.pc, r.mode);
      info.corr = r.corr;
      info.confidence = Math.round(clamp(confidence * Math.exp(-(top.corr - r.corr) / 0.14), 4, 97));
      return info;
    });
    var best = keyInfo(top.pc, top.mode);
    best.corr = top.corr;
    best.confidence = confidence;
    return { best: best, candidates: candidates };
  }

  // ------------------------------------------------------------------ tempo
  function normalizeEnvelope(env, frameRate) {
    var n = env.length;
    var win = Math.max(5, Math.round(frameRate * 0.6));
    var out = new Float32Array(n);
    var runSum = 0;
    var baseline = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      runSum += env[i];
      if (i >= win) runSum -= env[i - win];
      baseline[i] = runSum / Math.min(i + 1, win);
    }
    for (var j = 0; j < n; j++) out[j] = Math.max(0, env[j] - baseline[j]);
    var p95 = percentile(out, 0.95) || 1;
    for (var k = 0; k < n; k++) out[k] = Math.min(1.6, Math.sqrt(out[k] / p95));
    return out;
  }

  // Full-band spectral-flux envelope plus a low-band (kick-drum) envelope.
  // The low band is what separates real beats from eighth-note subdivisions
  // when deciding half- vs double-time.
  function onsetEnvelopes(spec, sampleRate) {
    var binHz = sampleRate / spec.frameSize;
    var n = spec.mags.length;
    var env = new Float32Array(n);
    var low = new Float32Array(n);
    var prev = null;
    for (var f = 0; f < n; f++) {
      var mag = spec.mags[f];
      if (prev) {
        var flux = 0, lowFlux = 0;
        for (var b = 1; b < mag.length; b++) {
          var freq = b * binHz;
          if (freq < 30 || freq > 10000) continue;
          var diff = Math.sqrt(mag[b]) - Math.sqrt(prev[b]);
          if (diff <= 0) continue;
          var w = freq < 150 ? 1.6 : freq < 2000 ? 1.0 : 0.65;
          flux += diff * w;
          if (freq < 160) lowFlux += diff;
        }
        env[f] = flux;
        low[f] = lowFlux;
      }
      prev = mag;
    }
    return {
      env: normalizeEnvelope(env, spec.frameRate),
      lowEnv: normalizeEnvelope(low, spec.frameRate)
    };
  }

  function onsetEnvelope(spec, sampleRate) {
    return onsetEnvelopes(spec, sampleRate).env;
  }

  function autocorrelate(env, maxLag) {
    var n = env.length;
    var mean = 0;
    for (var i = 0; i < n; i++) mean += env[i];
    mean /= Math.max(1, n);
    var x = new Float32Array(n);
    var energy = 0;
    for (var j = 0; j < n; j++) { x[j] = env[j] - mean; energy += x[j] * x[j]; }
    var variance = energy / Math.max(1, n);
    var r = new Float64Array(maxLag + 1);
    for (var lag = 0; lag <= maxLag; lag++) {
      var sum = 0, count = n - lag;
      if (count <= 0) { r[lag] = 0; continue; }
      for (var t = 0; t < count; t++) sum += x[t] * x[t + lag];
      r[lag] = variance > 0 ? (sum / count) / variance : 0;
    }
    return r;
  }

  function interp(arr, x) {
    if (x <= 0) return arr[0];
    if (x >= arr.length - 1) return arr[arr.length - 1];
    var lo = Math.floor(x), frac = x - lo;
    return arr[lo] * (1 - frac) + arr[lo + 1] * frac;
  }

  function tempoScore(bpm, r, frameRate) {
    var lag = frameRate * 60 / bpm;
    var score = interp(r, lag) + 0.45 * interp(r, lag * 2) + 0.25 * interp(r, lag * 3);
    var prior = Math.exp(-0.5 * Math.pow(Math.log(bpm / 118) / 0.5, 2));
    return score + 0.15 * prior;
  }

  // Ellis-style dynamic programming beat tracker.
  function trackBeats(env, frameRate, bpm) {
    var period = frameRate * 60 / bpm;
    var n = env.length;
    var minTau = Math.max(2, Math.round(period * 0.5));
    var maxTau = Math.round(period * 2);
    var cum = new Float64Array(n);
    var back = new Int32Array(n).fill(-1);
    var tightness = 7;
    for (var i = 0; i < n; i++) {
      var bestVal = -Infinity, bestTau = -1;
      var lo = Math.max(minTau, 1), hi = Math.min(maxTau, i);
      for (var tau = lo; tau <= hi; tau++) {
        var penalty = tightness * Math.pow(Math.log(tau / period), 2);
        var val = cum[i - tau] - penalty;
        if (val > bestVal) { bestVal = val; bestTau = tau; }
      }
      if (bestTau === -1) { cum[i] = env[i]; }
      else { cum[i] = env[i] + bestVal; back[i] = i - bestTau; }
    }
    // best endpoint in the last period
    var end = n - 1, bestEnd = -Infinity;
    var searchFrom = Math.max(0, n - Math.round(period * 2));
    for (var e = searchFrom; e < n; e++) {
      if (cum[e] > bestEnd) { bestEnd = cum[e]; end = e; }
    }
    var beats = [];
    var cur = end, guard = 0;
    while (cur >= 0 && guard++ < 100000) {
      beats.push(cur);
      cur = back[cur];
    }
    beats.reverse();
    // drop a weak first beat if it is far below the rest
    return beats.map(function (f) { return f / frameRate; });
  }

  function refineTempo(beatTimes, fallbackBpm) {
    if (beatTimes.length < 6) return fallbackBpm;
    var intervals = [];
    for (var i = 1; i < beatTimes.length; i++) intervals.push(beatTimes[i] - beatTimes[i - 1]);
    var med = median(intervals);
    var xs = [], ys = [];
    for (var j = 0; j < beatTimes.length; j++) { xs.push(j); ys.push(beatTimes[j]); }
    // keep only beats consistent with the median interval (index by position
    // in the filtered sequence is wrong if we drop beats, so instead do a
    // robust fit: two-pass least squares with outlier rejection on residuals)
    var fit = function (pts) {
      var n = pts.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
      pts.forEach(function (p) { sx += p[0]; sy += p[1]; sxx += p[0] * p[0]; sxy += p[0] * p[1]; });
      var denom = n * sxx - sx * sx;
      if (denom === 0) return null;
      var slope = (n * sxy - sx * sy) / denom;
      var intercept = (sy - slope * sx) / n;
      return { slope: slope, intercept: intercept };
    };
    var pts = xs.map(function (x, idx) { return [x, ys[idx]]; });
    var f1 = fit(pts);
    if (!f1 || f1.slope <= 0) return fallbackBpm;
    var kept = pts.filter(function (p) {
      return Math.abs(p[1] - (f1.intercept + f1.slope * p[0])) < med * 0.35;
    });
    var f2 = kept.length >= 6 ? fit(kept) : f1;
    if (!f2 || f2.slope <= 0) return fallbackBpm;
    var bpm = 60 / f2.slope;
    if (Math.abs(bpm - fallbackBpm) / fallbackBpm > 0.04) return fallbackBpm;
    return bpm;
  }

  // How strong are onsets halfway between beats at this tempo, relative to
  // onsets on the beats? Phase-fold the envelope over one beat period.
  // If the midpoint is nearly as strong as the beat, the true tempo is
  // very likely double (the "beats" are every other real beat).
  function subdivisionRatio(env, frameRate, bpm) {
    var periodFrames = frameRate * 60 / bpm;
    var bins = 36;
    var profile = new Float64Array(bins);
    var counts = new Float64Array(bins);
    for (var i = 0; i < env.length; i++) {
      var phase = (i / periodFrames) % 1;
      var bin = Math.floor(phase * bins) % bins;
      profile[bin] += env[i] * env[i];
      counts[bin]++;
    }
    for (var b = 0; b < bins; b++) profile[b] /= Math.max(1, counts[b]);
    var smooth = new Float64Array(bins);
    for (var s = 0; s < bins; s++) {
      smooth[s] = (profile[(s - 1 + bins) % bins] + 2 * profile[s] + profile[(s + 1) % bins]) / 4;
    }
    var beatBin = 0;
    for (var j = 1; j < bins; j++) if (smooth[j] > smooth[beatBin]) beatBin = j;
    var midBin = (beatBin + bins / 2) % bins;
    if (smooth[beatBin] <= 0) return 0;
    return Math.sqrt(smooth[midBin] / smooth[beatBin]);
  }

  function detectTempo(env, frameRate, lowEnv) {
    var maxLag = Math.ceil(frameRate * 60 / 18); // allow 3x harmonic of 54 BPM
    var r = autocorrelate(env, Math.min(maxLag, env.length - 1));
    var grid = [];
    for (var bpm = 40; bpm <= 220.001; bpm += 0.25) {
      grid.push({ bpm: bpm, score: tempoScore(bpm, r, frameRate) });
    }
    var peaks = [];
    for (var i = 1; i < grid.length - 1; i++) {
      if (grid[i].score >= grid[i - 1].score && grid[i].score >= grid[i + 1].score) peaks.push(grid[i]);
    }
    peaks.sort(function (a, b) { return b.score - a.score; });
    var chosen = [];
    for (var p = 0; p < peaks.length && chosen.length < 6; p++) {
      var cand = peaks[p];
      var tooClose = chosen.some(function (c) { return Math.abs(c.bpm - cand.bpm) / cand.bpm < 0.035; });
      if (!tooClose) chosen.push(cand);
    }
    if (!chosen.length) chosen = [grid[0]];
    // refine each candidate on a fine grid
    chosen = chosen.map(function (c) {
      var bestBpm = c.bpm, bestScore = c.score;
      for (var b = c.bpm - 1.2; b <= c.bpm + 1.2; b += 0.02) {
        if (b < 40 || b > 220) continue;
        var s = tempoScore(b, r, frameRate);
        if (s > bestScore) { bestScore = s; bestBpm = b; }
      }
      return { bpm: bestBpm, score: bestScore };
    });
    chosen.sort(function (a, b) { return b.score - a.score; });

    // Octave correction, both directions. Autocorrelation happily picks
    // double-time on trap/hip-hop (16th hats, half-time snare) and
    // half-time on four-on-the-floor. Decide the metrical level from
    // onset evidence, not just autocorrelation height:
    //  - subdivision: strong onsets midway between beats -> tempo is
    //    really double the candidate.
    //  - alternation: odd beats much weaker than even beats -> candidate
    //    is double the true tempo (its "beats" include weak subdivisions).
    function alternationRatio(envIn, bpm) {
      // strength of odd vs even beats, phase-folded over 2 beat periods
      var periodFrames = frameRate * 60 / bpm;
      var bins = 48, profile = new Float64Array(bins), counts = new Float64Array(bins);
      for (var i = 0; i < envIn.length; i++) {
        var phase = (i / (periodFrames * 2)) % 1;
        var bin = Math.floor(phase * bins) % bins;
        profile[bin] += envIn[i] * envIn[i]; counts[bin]++;
      }
      for (var b = 0; b < bins; b++) profile[b] /= Math.max(1, counts[b]);
      var smooth = new Float64Array(bins);
      for (var q = 0; q < bins; q++)
        smooth[q] = (profile[(q - 1 + bins) % bins] + 2 * profile[q] + profile[(q + 1) % bins]) / 4;
      var beatBin = 0;
      for (var j = 1; j < bins / 2; j++) if (smooth[j] > smooth[beatBin]) beatBin = j;
      var even = smooth[beatBin], odd = smooth[(beatBin + bins / 2) % bins];
      var hi = Math.max(even, odd), lo = Math.min(even, odd);
      return hi > 0 ? Math.sqrt(lo / hi) : 1;
    }
    var base = chosen[0].bpm, adjusted = base;
    // Double-time trap/hip-hop: candidate >125, almost no low onsets
    // between its beats, but clear low pattern at half tempo.
    if (base > 125 && base / 2 >= 60) {
      var subLowB = subdivisionRatio(lowEnv || env, frameRate, base);
      var subLowH = subdivisionRatio(lowEnv || env, frameRate, base / 2);
      var subFullH = subdivisionRatio(env, frameRate, base / 2);
      if (subLowB < 0.35 && subLowH > 0.35 && subLowH < 0.82 && subFullH > 0.55) adjusted = base / 2;
    }
    // Half-time reading of a normal-tempo song: very strong onsets
    // midway between the candidate's beats in the full band.
    if (adjusted === base && base < 90 && base * 2 <= 220) {
      var subL = subdivisionRatio(lowEnv || env, frameRate, base);
      var subF = subdivisionRatio(env, frameRate, base);
      if ((base < 70 && Math.max(subL, subF) > 0.74) || (base >= 70 && subL > 0.62)) adjusted = base * 2;
    }
    if (adjusted !== base) {
      chosen = chosen.filter(function (c) { return Math.abs(c.bpm - adjusted) / adjusted > 0.035; });
      chosen.unshift({ bpm: adjusted, score: tempoScore(adjusted, r, frameRate) });
    }

    var top = chosen[0];
    var beatTimes = trackBeats(env, frameRate, top.bpm);
    var refined = refineTempo(beatTimes, top.bpm);
    if (Math.abs(refined - top.bpm) > 0.05) {
      beatTimes = trackBeats(env, frameRate, refined);
      refined = refineTempo(beatTimes, refined);
    }
    var lagTop = frameRate * 60 / refined;
    var rTop = interp(r, lagTop);
    var margin = chosen.length > 1 ? top.score - chosen[1].score : top.score;
    var confidence = Math.round(clamp(34 + rTop * 52 + margin * 55, 25, 98));
    // busy slow songs can read double-time: cap confidence in that zone
    if (refined > 118 && refined < 152) {
      var halfScore = tempoScore(refined / 2, r, frameRate);
      if (halfScore > top.score * 0.82) confidence = Math.min(confidence, 85);
    }
    var candidates = chosen.slice(0, 5).map(function (c, idx) {
      return {
        bpm: Math.round(c.bpm * 10) / 10,
        score: c.score,
        // never show an alternative as more confident than the chosen tempo
        confidence: Math.round(clamp(
          confidence * Math.exp(-(top.score - c.score) / 0.22), 3,
          idx === 0 ? 98 : Math.max(3, confidence - 2)))
      };
    });
    // Always offer the half/double alternative explicitly.
    [refined / 2, refined * 2].forEach(function (alt) {
      if (alt < 40 || alt > 220) return;
      if (!candidates.some(function (c) { return Math.abs(c.bpm - alt) / alt < 0.03; })) {
        candidates.push({ bpm: Math.round(alt * 10) / 10, score: tempoScore(alt, r, frameRate),
          confidence: Math.max(3, confidence - 25) });
      }
    });
    candidates = candidates.slice(0, 6);
    candidates[0].bpm = Math.round(refined * 10) / 10;
    candidates[0].confidence = confidence;
    return {
      bpm: Math.round(refined * 10) / 10,
      confidence: confidence,
      candidates: candidates,
      beatTimes: beatTimes
    };
  }

  // ---------------------------------------------------------------- analyse
  function analyze(samplesIn, sampleRateIn) {
    if (!samplesIn || samplesIn.length < sampleRateIn * 2) {
      throw new Error('That audio is too short to analyse (needs at least a few seconds).');
    }
    var duration = samplesIn.length / sampleRateIn;
    // peak-normalise a copy
    var peak = 0;
    for (var i = 0; i < samplesIn.length; i += 4) {
      var a = Math.abs(samplesIn[i]);
      if (a > peak) peak = a;
    }
    if (peak < 1e-4) throw new Error('That audio appears to be silent.');
    var gain = 0.95 / peak;
    var norm = new Float32Array(samplesIn.length);
    for (var j = 0; j < samplesIn.length; j++) norm[j] = samplesIn[j] * gain;

    var ds = downsample(norm, sampleRateIn, 22050);
    var seg = selectSegment(ds.samples, ds.sampleRate, 150);
    var samples = seg.samples, sr = ds.sampleRate;

    // tempo first: the bar length sets the opening-bar window for key
    var onsetSpec = stft(samples, sr, 1024, 256);
    var envs = onsetEnvelopes(onsetSpec, sr);
    var tempo = detectTempo(envs.env, onsetSpec.frameRate, envs.lowEnv);

    // key
    var chromaSpec = stft(samples, sr, 4096, 2048);
    var tuning = estimateTuningCents(chromaSpec, sr);
    var chroma = computeChroma(chromaSpec, sr, tuning, seg.offsetSec === 0);
    var introBass = null;
    if (seg.offsetSec === 0) {
      var barSec = clamp(4 * 60 / tempo.bpm, 1.2, 4);
      introBass = introBassRoot(chromaSpec, sr, tuning, barSec);
    }
    var key = detectKey(chroma, introBass);

    // extend beat grid across the whole file
    var period = 60 / tempo.bpm;
    var beats = tempo.beatTimes.map(function (t) { return t + seg.offsetSec; });
    if (beats.length) {
      var first = beats[0];
      while (first - period >= 0) { first -= period; beats.unshift(first); }
      var last = beats[beats.length - 1];
      while (last + period <= duration) { last += period; beats.push(last); }
    }

    return {
      bpm: tempo.bpm,
      bpmConfidence: tempo.confidence,
      tempoCandidates: tempo.candidates,
      beatTimes: beats,
      key: key.best,
      keyCandidates: key.candidates,
      chroma: Array.prototype.slice.call(chroma),
      tuningCents: Math.round(tuning),
      introRoot: introBass ? { pc: introBass.pc, share: Math.round(introBass.share * 100) / 100 } : null,
      duration: duration,
      analyzedDuration: samples.length / sr
    };
  }

  // ------------------------------------------------------------- demo track
  // Deterministic 124 BPM A-minor demo: Am – F – C – G, kick/hats/snare,
  // eighth-note bass, chord plucks and a pentatonic melody.
  function generateDemo(sampleRate) {
    sampleRate = sampleRate || 44100;
    var bpm = 124, beat = 60 / bpm, bars = 16;
    var duration = bars * 4 * beat + 0.5;
    var out = new Float32Array(Math.ceil(duration * sampleRate));
    var seed = 1234567;
    var rand = function () { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

    function addTone(startSec, midi, durSec, amp, harmonics, decay) {
      var start = Math.floor(startSec * sampleRate);
      var len = Math.floor(durSec * sampleRate);
      var freq = midiToFreq(midi);
      for (var i = 0; i < len && start + i < out.length; i++) {
        var t = i / sampleRate;
        var env = Math.exp(-t * decay) * Math.min(1, t * 200);
        var v = 0;
        for (var h = 0; h < harmonics.length; h++) {
          v += harmonics[h] * Math.sin(2 * Math.PI * freq * (h + 1) * t);
        }
        out[start + i] += amp * env * v;
      }
    }
    function addKick(startSec) {
      var start = Math.floor(startSec * sampleRate);
      var len = Math.floor(0.28 * sampleRate);
      var phase = 0;
      for (var i = 0; i < len && start + i < out.length; i++) {
        var t = i / sampleRate;
        var freq = 45 + 85 * Math.exp(-t * 30);
        phase += 2 * Math.PI * freq / sampleRate;
        out[start + i] += 0.9 * Math.exp(-t * 11) * Math.sin(phase);
      }
    }
    function addNoise(startSec, durSec, amp, decay, highpass) {
      var start = Math.floor(startSec * sampleRate);
      var len = Math.floor(durSec * sampleRate);
      var prev = 0;
      for (var i = 0; i < len && start + i < out.length; i++) {
        var t = i / sampleRate;
        var white = rand() * 2 - 1;
        var v = highpass ? white - prev : white;
        prev = white;
        out[start + i] += amp * Math.exp(-t * decay) * v;
      }
    }

    var chords = [
      { root: 33, notes: [57, 60, 64] }, // Am
      { root: 29, notes: [53, 57, 60] }, // F
      { root: 36, notes: [55, 60, 64] }, // C
      { root: 31, notes: [55, 59, 62] }  // G
    ];
    var melody = [69, 72, 76, 74, 72, 69, 67, 69, 65, 69, 72, 69, 67, 64, 67, 69];
    for (var bar = 0; bar < bars; bar++) {
      var chord = chords[bar % 4];
      var barStart = bar * 4 * beat;
      for (var b = 0; b < 4; b++) {
        var t = barStart + b * beat;
        addKick(t);
        if (b === 1 || b === 3) { addNoise(t, 0.16, 0.32, 22, false); addTone(t, 50, 0.1, 0.12, [1], 40); }
        addNoise(t + beat / 2, 0.05, 0.16, 90, true); // offbeat hat
        addNoise(t, 0.03, 0.07, 120, true);           // on-beat hat
      }
      for (var e = 0; e < 8; e++) {
        var bassNote = chord.root + 12 + (e % 4 === 3 ? 12 : 0);
        addTone(barStart + e * beat / 2, bassNote, beat / 2, 0.34, [1, 0.35, 0.1], 7);
      }
      [0, 2].forEach(function (b2) {
        chord.notes.forEach(function (n) {
          addTone(barStart + b2 * beat, n, beat * 1.8, 0.13, [1, 0.5, 0.22, 0.08], 2.6);
        });
      });
      for (var m = 0; m < 4; m++) {
        var note = melody[(bar * 4 + m) % melody.length];
        addTone(barStart + m * beat, note, beat * 0.95, 0.16, [1, 0.4, 0.12], 5);
      }
    }
    var peak = 0;
    for (var i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    var g = peak > 0 ? 0.92 / peak : 1;
    for (var j = 0; j < out.length; j++) out[j] *= g;
    return { samples: out, sampleRate: sampleRate, bpm: bpm, keyName: 'A minor' };
  }

  var api = {
    analyze: analyze,
    generateDemo: generateDemo,
    keyInfo: keyInfo,
    _internals: { stft: stft, onsetEnvelope: onsetEnvelope, onsetEnvelopes: onsetEnvelopes, detectTempo: detectTempo, subdivisionRatio: subdivisionRatio, computeChroma: computeChroma, estimateTuningCents: estimateTuningCents }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.SongEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
