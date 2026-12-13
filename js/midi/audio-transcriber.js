/**
 * Dual-Mode Audio-to-MIDI Transcriber & Persistent User Library (V07.21)
 *
 * Mode A (Pure Browser · GitHub Pages / Offline PWA Zero-Backend):
 *   - Lazy-loads offline vendored TensorFlow.js (`vendor/basic-pitch/tf.es2017.min.js`)
 *     + Spotify Basic Pitch neural model (`vendor/basic-pitch/model/model.json`, Apache-2.0)
 *   - Decodes .mp3 / .wav / .flac / .ogg / .m4a / .webm via Web Audio API + OfflineAudioContext (22.05 kHz mono)
 *   - Runs chunked zero-leak (`tf.tidy`) WebGL/CPU inference yielding every window so 3D stage stays smooth
 *   - Includes pure-JS onset-based BPM estimator, Krumhansl-Schmuckler key detector & optional percussive drum extractor
 *
 * Mode B (Local Server Acceleration via `serve_workshop.py`):
 *   - Auto-probes `/api/transcribe/capabilities` (silent 900ms fallback on static hosts)
 *   - Supports native C++ ONNX Runtime Basic Pitch, Librosa HPSS Melody+Drums separation,
 *     and optional CUDA GPU engines (ByteDance Piano Pedal / HTDemucs) when installed locally
 *
 * Persistent User Library ("我的导入"):
 *   - IndexedDB store (`quyin-user-library-v1`) persists both imported `.mid` and transcribed audio scores
 */

const AUDIO_EXT_RE = /\.(?:mp3|wav|flac|ogg|m4a|aac|webm|opus)$/i;
const MIDI_EXT_RE = /\.midi?$/i;

const AUDIO_SAMPLE_RATE = 22050;
const FFT_HOP = 256;
const ANNOTATIONS_FPS = Math.floor(AUDIO_SAMPLE_RATE / FFT_HOP); // 86
const AUDIO_WINDOW_LENGTH = 2;
const ANNOT_N_FRAMES = ANNOTATIONS_FPS * AUDIO_WINDOW_LENGTH; // 172
const AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH - FFT_HOP; // 43844
const N_OVERLAPPING_FRAMES = 30;
const N_OVERLAP_HALF = Math.floor(N_OVERLAPPING_FRAMES / 2); // 15
const OVERLAP_LEN = N_OVERLAPPING_FRAMES * FFT_HOP; // 7680
const HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LEN; // 36164
const WINDOW_OFFSET = (FFT_HOP / AUDIO_SAMPLE_RATE) * (ANNOT_N_FRAMES - AUDIO_N_SAMPLES / FFT_HOP) + 0.0018;
const MIDI_OFFSET = 21;

const MAJOR_KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_KEYS = ['Am', 'Bbm', 'Bm', 'Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m'];
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export const TRANSCRIBE_PRESETS = {
  balanced: { label: '标准均衡（推荐）', onset: 0.50, frame: 0.30, minMs: 65 },
  detailed: { label: '精细多音（密织体/钢琴）', onset: 0.40, frame: 0.24, minMs: 52 },
  clean:    { label: '纯净主旋律（过滤杂音）', onset: 0.62, frame: 0.38, minMs: 85 }
};

export function isSupportedMidiFile(file) {
  if (!file) return false;
  if (MIDI_EXT_RE.test(file.name || '')) return true;
  return typeof file.type === 'string' && /^audio\/(?:x-)?midi?$/i.test(file.type);
}

export function isSupportedAudioFile(file) {
  if (!file || isSupportedMidiFile(file)) return false;
  if (AUDIO_EXT_RE.test(file.name || '')) return true;
  return typeof file.type === 'string' && file.type.startsWith('audio/');
}

export function stripAudioExtension(filename) {
  return String(filename || '音频转谱')
    .replace(/\.(?:mp3|wav|flac|ogg|m4a|aac|webm|opus|midi?)$/i, '')
    .trim() || '音频转谱';
}

// ============================================================
// 1. LOCAL SERVER CAPABILITY PROBE (CACHED)
// ============================================================
let _capsPromise = null;
let _cachedCaps = null;

export async function probeLocalTranscriber({ force = false } = {}) {
  if (_cachedCaps && !force) return _cachedCaps;
  if (_capsPromise && !force) return _capsPromise;

  _capsPromise = (async () => {
    const fallback = { available: false, engines: [], gpu: null, cuda: false, defaultEngine: null };
    if (typeof window === 'undefined' || location.protocol === 'file:') {
      _cachedCaps = fallback;
      return fallback;
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tid = ctrl ? setTimeout(() => ctrl.abort(), 900) : null;
    try {
      const resp = await fetch('./api/transcribe/capabilities', {
        cache: 'no-store',
        signal: ctrl?.signal
      });
      if (!resp.ok) throw new Error('not available');
      const ct = resp.headers.get('content-type') || '';
      if (!ct.includes('application/json')) throw new Error('not json');
      const data = await resp.json();
      _cachedCaps = (data && typeof data === 'object' && Array.isArray(data.engines)) ? data : fallback;
      return _cachedCaps;
    } catch {
      _cachedCaps = fallback;
      return fallback;
    } finally {
      if (tid) clearTimeout(tid);
      _capsPromise = null;
    }
  })();

  return _capsPromise;
}

// ============================================================
// 2. PURE-BROWSER SPOTIFY BASIC PITCH (TF.JS LAZY LOADER)
// ============================================================
let _tfLoadPromise = null;
let _bpModelPromise = null;

async function ensureTfLoaded() {
  if (typeof window !== 'undefined' && window.tf) return window.tf;
  if (_tfLoadPromise) return _tfLoadPromise;

  _tfLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = './vendor/basic-pitch/tf.es2017.min.js';
    script.async = true;
    script.onload = () => {
      if (window.tf) resolve(window.tf);
      else reject(new Error('TensorFlow.js 加载成功但未暴露全局 tf'));
    };
    script.onerror = () => {
      _tfLoadPromise = null;
      reject(new Error('无法加载离线 AI 推理库 vendor/basic-pitch/tf.es2017.min.js'));
    };
    document.head.appendChild(script);
  });
  return _tfLoadPromise;
}

async function ensureBasicPitchModel(onProgress) {
  const tf = await ensureTfLoaded();
  if (_bpModelPromise) return { tf, model: await _bpModelPromise };

  onProgress?.({ stage: 'model', percent: 8, text: '首次加载离线 Basic Pitch AI 神经网络 (0.9 MB)…' });
  try {
    // Prefer WebGL GPU backend in browser; fall back cleanly to CPU if WebGL context is constrained
    await tf.ready();
  } catch {}
  _bpModelPromise = tf.loadGraphModel('./vendor/basic-pitch/model/model.json').catch(err => {
    _bpModelPromise = null;
    throw err;
  });
  const model = await _bpModelPromise;
  return { tf, model };
}

async function decodeAndResampleTo22kMono(arrayBuffer, maxSec = 360) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AudioCtx || !OfflineCtx) {
    throw new Error('当前浏览器不支持 Web Audio 解码/重采样');
  }
  const decCtx = new AudioCtx();
  let decoded;
  try {
    decoded = await decCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    try { await decCtx.close(); } catch {}
  }

  const durSec = Math.min(decoded.duration, maxSec);
  const outSamples = Math.max(1, Math.ceil(durSec * AUDIO_SAMPLE_RATE));
  const offline = new OfflineCtx(1, outSamples, AUDIO_SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0, 0, durSec);
  const rendered = await offline.startRendering();
  const mono = rendered.getChannelData(0);

  // Peak normalize to [-1, 1]
  let peak = 0;
  for (let i = 0; i < mono.length; i++) {
    const a = Math.abs(mono[i]);
    if (a > peak) peak = a;
  }
  const out = new Float32Array(mono.length);
  if (peak > 1e-6) {
    const inv = 1 / peak;
    for (let i = 0; i < mono.length; i++) out[i] = mono[i] * inv;
  }
  return { pcm: out, durationSec: durSec };
}

function modelFrameToSec(frame) {
  return (frame * FFT_HOP) / AUDIO_SAMPLE_RATE - WINDOW_OFFSET * Math.floor(frame / ANNOT_N_FRAMES);
}

/**
 * Memory-efficient Float32 polyphonic note tracker faithful to Spotify Basic Pitch's `outputToNotesPoly`.
 */
function extractPolyNotesFromMatrices(frames, onsets, nFrames, {
  onsetThresh = 0.50,
  frameThresh = 0.30,
  minNoteFrames = 5,
  minMidi = 24,
  maxMidi = 104,
  melodiaTrick = true,
  energyTolerance = 11
} = {}) {
  const BINS = 88;
  if (nFrames < 2) return [];

  const fMat = new Float32Array(frames);
  const oMat = new Float32Array(onsets);
  const loIdx = Math.max(0, minMidi - MIDI_OFFSET);
  const hiIdx = Math.min(BINS, maxMidi - MIDI_OFFSET + 1);
  if (loIdx > 0 || hiIdx < BINS) {
    for (let r = 0; r < nFrames; r++) {
      const base = r * BINS;
      for (let c = 0; c < loIdx; c++) { fMat[base + c] = 0; oMat[base + c] = 0; }
      for (let c = hiIdx; c < BINS; c++) { fMat[base + c] = 0; oMat[base + c] = 0; }
    }
  }

  // Infer onsets from positive frame energy jumps (nDiff = 2)
  const inferred = new Float32Array(nFrames * BINS);
  let onsetMax = 0;
  let diffMax = 0;
  for (let i = 0; i < oMat.length; i++) {
    if (oMat[i] > onsetMax) onsetMax = oMat[i];
  }
  const fDiff = new Float32Array(nFrames * BINS);
  for (let r = 2; r < nFrames; r++) {
    const base = r * BINS;
    const prev1 = (r - 1) * BINS;
    const prev2 = (r - 2) * BINS;
    for (let c = 0; c < BINS; c++) {
      const d1 = fMat[base + c] - fMat[prev1 + c];
      const d2 = fMat[base + c] - fMat[prev2 + c];
      const v = Math.max(0, Math.min(d1, d2));
      fDiff[base + c] = v;
      if (v > diffMax) diffMax = v;
    }
  }
  const scale = (diffMax > 1e-6 && onsetMax > 1e-6) ? (onsetMax / diffMax) : 0;
  for (let i = 0; i < inferred.length; i++) {
    inferred[i] = Math.max(oMat[i], fDiff[i] * scale);
  }

  // Find local temporal maxima above onsetThresh
  const peakRows = [];
  const peakCols = [];
  for (let r = 0; r < nFrames; r++) {
    const base = r * BINS;
    const up = r > 0 ? (r - 1) * BINS : -1;
    const dn = r + 1 < nFrames ? (r + 1) * BINS : -1;
    for (let c = 0; c < BINS; c++) {
      const val = inferred[base + c];
      if (val <= onsetThresh) continue;
      if (up >= 0 && val <= inferred[up + c]) continue;
      if (dn >= 0 && val <= inferred[dn + c]) continue;
      peakRows.push(r);
      peakCols.push(c);
    }
  }

  const remaining = new Float32Array(fMat);
  const rawNotes = [];

  for (let idx = peakRows.length - 1; idx >= 0; idx--) {
    const startF = peakRows[idx];
    const col = peakCols[idx];
    if (startF >= nFrames - 1) continue;
    let i = startF + 1;
    let k = 0;
    while (i < nFrames - 1 && k < energyTolerance) {
      if (remaining[i * BINS + col] < frameThresh) k++;
      else k = 0;
      i++;
    }
    const endF = i - k;
    if (endF - startF <= minNoteFrames) continue;

    let ampSum = 0;
    for (let j = startF; j < endF; j++) {
      const b = j * BINS;
      ampSum += fMat[b + col];
      remaining[b + col] = 0;
      if (col + 1 < BINS) remaining[b + col + 1] = 0;
      if (col > 0) remaining[b + col - 1] = 0;
    }
    rawNotes.push({
      startFrame: startF,
      endFrame: endF,
      midi: col + MIDI_OFFSET,
      amp: ampSum / (endF - startF)
    });
  }

  if (melodiaTrick) {
    for (let iter = 0; iter < 1400; iter++) {
      let bestIdx = -1;
      let bestVal = frameThresh;
      for (let i = 0; i < remaining.length; i++) {
        if (remaining[i] > bestVal) {
          bestVal = remaining[i];
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;

      const iMid = Math.floor(bestIdx / BINS);
      const col = bestIdx - iMid * BINS;
      remaining[bestIdx] = 0;

      let i = iMid + 1;
      let k = 0;
      while (i < nFrames - 1 && k < energyTolerance) {
        const b = i * BINS;
        if (remaining[b + col] < frameThresh) k++;
        else k = 0;
        remaining[b + col] = 0;
        if (col + 1 < BINS) remaining[b + col + 1] = 0;
        if (col > 0) remaining[b + col - 1] = 0;
        i++;
      }
      const iEnd = i - 1 - k;

      i = iMid - 1;
      k = 0;
      while (i > 0 && k < energyTolerance) {
        const b = i * BINS;
        if (remaining[b + col] < frameThresh) k++;
        else k = 0;
        remaining[b + col] = 0;
        if (col + 1 < BINS) remaining[b + col + 1] = 0;
        if (col > 0) remaining[b + col - 1] = 0;
        i--;
      }
      const iStart = i + 1 + k;

      if (iEnd - iStart <= minNoteFrames) continue;
      let ampSum = 0;
      for (let j = iStart; j < iEnd; j++) ampSum += fMat[j * BINS + col];
      rawNotes.push({
        startFrame: iStart,
        endFrame: iEnd,
        midi: col + MIDI_OFFSET,
        amp: ampSum / (iEnd - iStart)
      });
    }
  }

  const out = rawNotes.map(n => {
    const startMs = Math.max(0, modelFrameToSec(n.startFrame) * 1000);
    const endMs = Math.max(startMs + 55, modelFrameToSec(n.endFrame) * 1000);
    const vel = Math.max(0.28, Math.min(0.98, 0.25 + n.amp * 0.85));
    return {
      midi: n.midi,
      startMs: Math.round(startMs * 10) / 10,
      endMs: Math.round(endMs * 10) / 10,
      vel: Math.round(vel * 1000) / 1000
    };
  });
  out.sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);
  return out;
}

/**
 * Pure-JS lightweight tempo & key signature estimator for browser-side transcription.
 */
function estimateBpmAndKeyJs(notes, durationSec) {
  // 1) Inter-Onset Interval (IOI) histogram autocorrelation for BPM (60..180)
  let bpm = 108;
  if (notes.length >= 12) {
    const onsets = [];
    for (let i = 0; i < notes.length; i++) {
      if (!onsets.length || notes[i].startMs - onsets[onsets.length - 1] > 45) {
        onsets.push(notes[i].startMs);
      }
    }
    const scores = new Float32Array(121); // 60..180 BPM
    for (let i = 0; i < onsets.length; i++) {
      for (let j = i + 1; j < Math.min(onsets.length, i + 10); j++) {
        const dt = onsets[j] - onsets[i];
        if (dt < 240 || dt > 2200) continue;
        let candBpm = 60000 / dt;
        while (candBpm < 65) candBpm *= 2;
        while (candBpm > 175) candBpm *= 0.5;
        const idx = Math.round(candBpm) - 60;
        if (idx >= 0 && idx < scores.length) {
          scores[idx] += 1;
          if (idx > 0) scores[idx - 1] += 0.45;
          if (idx + 1 < scores.length) scores[idx + 1] += 0.45;
        }
      }
    }
    let bestIdx = 48;
    let bestScore = -1;
    for (let i = 0; i < scores.length; i++) {
      // Mild perceptual prior centering around 90..130 BPM
      const prior = 1.0 - Math.abs((i + 60) - 112) * 0.0025;
      const s = scores[i] * prior;
      if (s > bestScore) { bestScore = s; bestIdx = i; }
    }
    if (bestScore > 2) bpm = bestIdx + 60;
  }

  // 2) Krumhansl-Schmuckler tonal correlation
  const hist = new Float64Array(12);
  let totalW = 0;
  for (const n of notes) {
    const w = Math.max(50, n.endMs - n.startMs) * (n.vel || 0.75);
    hist[n.midi % 12] += w;
    totalW += w;
  }
  let keySig = 'C';
  if (totalW > 1) {
    const corr = (a, b) => {
      let ma = 0, mb = 0;
      for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
      ma /= 12; mb /= 12;
      let num = 0, da = 0, db = 0;
      for (let i = 0; i < 12; i++) {
        const x = a[i] - ma, y = b[i] - mb;
        num += x * y; da += x * x; db += y * y;
      }
      return (da > 0 && db > 0) ? num / Math.sqrt(da * db) : -1;
    };
    let best = -2;
    const rot = new Float64Array(12);
    for (let shift = 0; shift < 12; shift++) {
      for (let i = 0; i < 12; i++) rot[i] = hist[(i + shift) % 12];
      const sm = corr(rot, KS_MAJOR);
      if (sm > best) { best = sm; keySig = MAJOR_KEYS[shift]; }
      const sn = corr(rot, KS_MINOR);
      if (sn > best) { best = sn; keySig = MINOR_KEYS[shift]; }
    }
  }
  return { bpm: Math.max(48, Math.min(200, bpm)), keySig, durationSec };
}

/**
 * Lightweight browser-side 2-band percussive onset detector (Low Kick 36 + High Hi-Hat/Snare 38/42)
 * used when user chooses "Band (Melody + Drums)" without local Python server.
 */
function extractBrowserDrumTrack(pcm, sr = AUDIO_SAMPLE_RATE) {
  const hop = 256;
  const nFrames = Math.floor(pcm.length / hop);
  if (nFrames < 12) return [];
  const lowEnv = new Float32Array(nFrames);
  const highEnv = new Float32Array(nFrames);
  let lp = 0;
  let hp = 0;
  let prevX = 0;
  const alphaLp = 0.045; // ~160 Hz lowpass
  const alphaHp = 0.85;  // >3.5 kHz highpass

  for (let f = 0; f < nFrames; f++) {
    let eLo = 0, eHi = 0;
    const base = f * hop;
    for (let i = 0; i < hop; i++) {
      const x = pcm[base + i];
      lp += alphaLp * (x - lp);
      hp = alphaHp * (hp + x - prevX);
      prevX = x;
      eLo += lp * lp;
      eHi += hp * hp;
    }
    lowEnv[f] = Math.sqrt(eLo / hop);
    highEnv[f] = Math.sqrt(eHi / hop);
  }

  const pickBand = (env, midi, mult, minGapFrames, durMs) => {
    const flux = new Float32Array(nFrames);
    let maxF = 0;
    for (let i = 1; i < nFrames; i++) {
      const d = Math.max(0, env[i] - env[i - 1]);
      flux[i] = d;
      if (d > maxF) maxF = d;
    }
    if (maxF < 1e-4) return [];
    const hits = [];
    let lastPick = -minGapFrames;
    for (let i = 3; i < nFrames - 2; i++) {
      if (i - lastPick < minGapFrames) continue;
      let localAvg = 0;
      for (let k = Math.max(0, i - 6); k <= Math.min(nFrames - 1, i + 6); k++) localAvg += flux[k];
      localAvg /= 13;
      const v = flux[i];
      if (v > Math.max(maxF * 0.16, localAvg * mult) && v >= flux[i - 1] && v > flux[i + 1]) {
        lastPick = i;
        const stMs = (i * hop / sr) * 1000;
        const vel = Math.max(0.35, Math.min(0.92, 0.32 + (v / maxF) * 0.58));
        hits.push({ midi, startMs: Math.round(stMs * 10) / 10, endMs: Math.round((stMs + durMs) * 10) / 10, vel: Math.round(vel * 1000) / 1000 });
      }
    }
    return hits;
  };

  const kicks = pickBand(lowEnv, 36, 2.35, 11, 140);
  const hats = pickBand(highEnv, 42, 2.20, 7, 85);
  // Promote every 2nd strong high transient aligned off-kick to Snare (38)
  const out = [...kicks];
  let snFlip = 0;
  for (const h of hats) {
    const nearKick = kicks.some(k => Math.abs(k.startMs - h.startMs) < 55);
    if (!nearKick && h.vel > 0.58 && (snFlip++ % 2 === 1)) {
      out.push({ ...h, midi: 38, endMs: h.startMs + 135 });
    } else {
      out.push(h);
    }
  }
  out.sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);
  return out;
}

export function buildParsedMidiFromTrackSpecs(trackSpecs, {
  bpm = 108,
  keySig = 'C',
  engineId = 'browser_tfjs',
  engineLabel = '浏览器端 Basic Pitch AI',
  elapsedSec = 0
} = {}) {
  const events = [];
  const notes = [];
  const tracks = [];

  trackSpecs.forEach((spec, idx) => {
    const trNotes = spec.notes || [];
    if (!trNotes.length) return;
    const isDrum = !!spec.isDrum;
    const ch = isDrum ? 9 : (idx < 9 ? idx : idx + 1);
    const program = isDrum ? 128 : (spec.program ?? 0);
    const suggestedInstrument = spec.suggestedInstrument || (isDrum ? 'drums' : 'piano');

    let minM = 127, maxM = 0, sumM = 0;
    for (const n of trNotes) {
      if (n.midi < minM) minM = n.midi;
      if (n.midi > maxM) maxM = n.midi;
      sumM += n.midi;
      const st = Number(n.startMs) || 0;
      const ed = Math.max(st + 45, Number(n.endMs) || st + 120);
      const vel = Math.max(0.2, Math.min(1.0, Number(n.vel) || 0.8));
      events.push({ timeMs: st, track: idx, trackIndex: idx, channel: ch, isDrum, program, type: 'on', note: n.midi, vel });
      events.push({ timeMs: ed, track: idx, trackIndex: idx, channel: ch, isDrum, program, type: 'off', note: n.midi });
      notes.push({ midi: n.midi, note: n.midi, startMs: st, endMs: ed, timeMs: st, vel, trackIndex: idx, track: idx, channel: ch, program });
    }
    tracks.push({
      index: idx,
      track: idx,
      name: spec.name || `AI 音轨 ${idx + 1}`,
      noteCount: trNotes.length,
      minMidi: minM,
      maxMidi: maxM,
      avgMidi: Math.round(sumM / trNotes.length),
      channel: ch,
      isDrum,
      program,
      suggestedInstrument
    });
  });

  events.sort((a, b) => a.timeMs - b.timeMs || (a.type === 'off' ? -1 : 1));
  notes.sort((a, b) => a.startMs - b.startMs);

  return {
    events,
    notes,
    tracks,
    meta: {
      format: 1,
      bpm,
      beatsPerBar: 4,
      beatUnit: 4,
      hasTimeSig: true,
      keySig,
      tempoMap: [{ tick: 0, timeMs: 0, uspb: Math.round(60_000_000 / Math.max(40, bpm)), bpm }],
      tracks,
      source: 'audio_transcribe',
      engineId,
      engineLabel,
      elapsedSec: Math.round(elapsedSec * 100) / 100
    }
  };
}

function splitTargetTracks(notes, targetInst = 'piano') {
  const progByInst = { piano: 0, harp: 46, violin: 40, dizi: 73, guitar: 29, guzheng: 107, horn: 60 };
  if (targetInst === 'piano' && notes.length >= 20) {
    const rh = notes.filter(n => n.midi >= 60);
    const lh = notes.filter(n => n.midi < 60);
    if (rh.length >= 8 && lh.length >= 8) {
      return [
        { name: 'AI 识别 · 右手旋律', notes: rh, program: 0, suggestedInstrument: 'piano' },
        { name: 'AI 识别 · 左手伴奏', notes: lh, program: 0, suggestedInstrument: 'piano' }
      ];
    }
  }
  const inst = progByInst[targetInst] !== undefined ? targetInst : 'piano';
  return [{ name: 'AI 识别主音轨', notes, program: progByInst[inst] ?? 0, suggestedInstrument: inst }];
}

async function transcribeInBrowser(file, {
  bandMode = false,
  targetInst = 'piano',
  onsetThresh = 0.50,
  frameThresh = 0.30,
  minNoteMs = 65,
  signal = null,
  onProgress = null
} = {}) {
  const t0 = performance.now();
  const checkAbort = () => {
    if (signal?.aborted) throw new DOMException('已取消音频转谱', 'AbortError');
  };

  onProgress?.({ stage: 'decode', percent: 4, text: '正在解码音频并重采样至 22.05 kHz…' });
  const ab = await file.arrayBuffer();
  checkAbort();
  const { pcm, durationSec } = await decodeAndResampleTo22kMono(ab, 360);
  checkAbort();

  const { tf, model } = await ensureBasicPitchModel(onProgress);
  checkAbort();

  const origLen = pcm.length;
  const nOrigFrames = Math.floor(origLen * (ANNOTATIONS_FPS / AUDIO_SAMPLE_RATE));
  if (nOrigFrames < 4) throw new Error('音频时长过短，无法提取音符');

  const padLeft = Math.floor(OVERLAP_LEN / 2);
  const padded = new Float32Array(padLeft + origLen);
  padded.set(pcm, padLeft);

  const winStarts = [];
  for (let pos = 0; pos < padded.length; pos += HOP_SIZE) {
    winStarts.push(pos);
    if (pos + AUDIO_N_SAMPLES >= padded.length) break;
  }

  const BINS = 88;
  const allFrames = new Float32Array(nOrigFrames * BINS);
  const allOnsets = new Float32Array(nOrigFrames * BINS);
  const chunkBuf = new Float32Array(AUDIO_N_SAMPLES);
  let writtenFrames = 0;

  for (let wi = 0; wi < winStarts.length; wi++) {
    checkAbort();
    const pos = winStarts[wi];
    chunkBuf.fill(0);
    const slice = padded.subarray(pos, Math.min(padded.length, pos + AUDIO_N_SAMPLES));
    chunkBuf.set(slice, 0);

    // Zero-leak tf.tidy around every chunk inference
    const [noteTensor, onsetTensor] = tf.tidy(() => {
      const inp = tf.tensor3d(chunkBuf, [1, AUDIO_N_SAMPLES, 1]);
      const res = model.execute(inp, ['Identity_1', 'Identity_2']);
      const nOut = res[0].slice([0, N_OVERLAP_HALF, 0], [1, res[0].shape[1] - 2 * N_OVERLAP_HALF, BINS]).reshape([-1, BINS]);
      const oOut = res[1].slice([0, N_OVERLAP_HALF, 0], [1, res[1].shape[1] - 2 * N_OVERLAP_HALF, BINS]).reshape([-1, BINS]);
      return [nOut, oOut];
    });

    const [noteData, onsetData] = await Promise.all([noteTensor.data(), onsetTensor.data()]);
    const chunkFrames = noteTensor.shape[0];
    noteTensor.dispose();
    onsetTensor.dispose();

    const takeFrames = Math.min(chunkFrames, nOrigFrames - writtenFrames);
    if (takeFrames > 0) {
      allFrames.set(noteData.subarray(0, takeFrames * BINS), writtenFrames * BINS);
      allOnsets.set(onsetData.subarray(0, takeFrames * BINS), writtenFrames * BINS);
      writtenFrames += takeFrames;
    }

    const pct = 15 + Math.round(((wi + 1) / winStarts.length) * 73);
    onProgress?.({
      stage: 'infer',
      percent: pct,
      text: `浏览器端 AI 神经网络分析中 (${wi + 1}/${winStarts.length} 段 · ${tf.getBackend().toUpperCase()})…`
    });
    // Yield to browser paint loop so 3D canvas & Cancel button stay responsive
    await new Promise(r => setTimeout(r, 0));
  }

  checkAbort();
  onProgress?.({ stage: 'post', percent: 92, text: '正在提取复音音符、测算 BPM 与调性…' });
  await new Promise(r => setTimeout(r, 0));

  const minNoteFrames = Math.max(3, Math.round((minNoteMs / 1000) * ANNOTATIONS_FPS));
  const polyNotes = extractPolyNotesFromMatrices(allFrames, allOnsets, writtenFrames, {
    onsetThresh,
    frameThresh,
    minNoteFrames
  });
  if (!polyNotes.length) {
    throw new Error('未能从该音频中识别到清晰音高（可尝试调低灵敏度或更换旋律更清晰的音频）');
  }

  const { bpm, keySig } = estimateBpmAndKeyJs(polyNotes, durationSec);
  const trackSpecs = splitTargetTracks(polyNotes, targetInst);
  if (bandMode) {
    const drumNotes = extractBrowserDrumTrack(pcm, AUDIO_SAMPLE_RATE);
    if (drumNotes.length >= 6) {
      trackSpecs.push({
        name: 'AI 鼓组律动 (浏览器双频检测)',
        notes: drumNotes,
        isDrum: true,
        program: 128,
        suggestedInstrument: 'drums'
      });
    }
  }

  const backend = (window.tf?.getBackend?.() || 'webgl').toUpperCase();
  onProgress?.({ stage: 'done', percent: 100, text: 'AI 扒谱完成！' });
  return buildParsedMidiFromTrackSpecs(trackSpecs, {
    bpm,
    keySig,
    engineId: bandMode ? 'browser_tfjs_band' : 'browser_tfjs',
    engineLabel: `浏览器端 Basic Pitch AI (${backend}${bandMode ? ' + 鼓点' : ''})`,
    elapsedSec: (performance.now() - t0) / 1000
  });
}

/**
 * Unified Dual-Mode Transcriber Entry:
 * Automatically routes to local Python engine (ONNX / HPSS / CUDA GPU) when selected & available,
 * or falls back seamlessly to pure-browser Basic Pitch TF.js.
 */
export async function transcribeAudioFile(file, {
  engine = 'auto', // 'auto' | 'local_onnx' | 'local_hpss_band' | 'piano_pedal' | 'browser_solo' | 'browser_band'
  preset = 'balanced',
  targetInst = 'piano',
  signal = null,
  onProgress = null
} = {}) {
  if (!file) throw new Error('未选择音频文件');
  if (file.size > 35 * 1024 * 1024) {
    throw new Error('音频文件超过 35 MB 上限，请使用更短音频或 MP3 压缩格式');
  }
  const pCfg = TRANSCRIBE_PRESETS[preset] || TRANSCRIBE_PRESETS.balanced;
  const caps = await probeLocalTranscriber();

  const wantsBrowser = engine === 'browser_solo' || engine === 'browser_band';
  const useLocal = !wantsBrowser && caps.available && (
    engine === 'auto' || caps.engines.some(e => e.id === engine)
  );

  if (useLocal) {
    const chosenMode = engine === 'auto' ? (caps.defaultEngine || 'local_onnx') : engine;
    onProgress?.({
      stage: 'upload',
      percent: 22,
      text: `正在调用本地引擎 (${chosenMode === 'local_hpss_band' ? 'ONNX 和声 + HPSS 鼓点分离' : chosenMode}) 极速扒谱…`
    });
    const qs = new URLSearchParams({
      mode: chosenMode,
      inst: targetInst,
      onset: String(pCfg.onset),
      frame: String(pCfg.frame),
      minMs: String(pCfg.minMs),
      filename: file.name || 'audio.mp3'
    });
    const resp = await fetch(`./api/transcribe?${qs.toString()}`, {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name || 'audio.mp3')
      },
      body: file,
      signal
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || data.error) {
      throw new Error(data?.error || `本地转谱请求失败 (HTTP ${resp.status})`);
    }
    if (!data.events || !data.events.some(e => e.type === 'on')) {
      throw new Error('未能从该音频中识别到有效音符，请尝试切换「精细多音」灵敏度');
    }
    onProgress?.({ stage: 'done', percent: 100, text: '本地极速扒谱完成！' });
    return data;
  }

  return transcribeInBrowser(file, {
    bandMode: engine === 'browser_band',
    targetInst,
    onsetThresh: pCfg.onset,
    frameThresh: pCfg.frame,
    minNoteMs: pCfg.minMs,
    signal,
    onProgress
  });
}

// ============================================================
// 3. PERSISTENT USER LIBRARY ("我的导入" — IndexedDB)
// ============================================================
const DB_NAME = 'quyin-user-library-v1';
const STORE_NAME = 'pieces';
const MAX_SAVED_PIECES = 40;

function openLibraryDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function listUserLibrary() {
  try {
    const db = await openLibraryDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const items = (req.result || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveUserLibraryItem(item) {
  try {
    const db = await openLibraryDb();
    const record = {
      id: item.id || `user_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: String(item.title || '未命名曲目').slice(0, 80),
      sourceType: item.sourceType === 'audio' ? 'audio' : 'midi',
      engineLabel: item.engineLabel || '',
      inst: item.inst || 'piano',
      bpm: item.meta?.bpm || 108,
      keySig: item.meta?.keySig || 'C',
      noteCount: item.noteCount || (item.events ? item.events.filter(e => e.type === 'on').length : 0),
      trackCount: Array.isArray(item.tracks) ? item.tracks.length : 1,
      hasDrums: !!(item.tracks && item.tracks.some(t => t.isDrum)),
      createdAt: item.createdAt || Date.now(),
      events: item.events || [],
      tracks: item.tracks || null,
      meta: item.meta || { bpm: 108, beatsPerBar: 4, beatUnit: 4, keySig: 'C' }
    };

    const existing = await listUserLibrary();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      if (existing.length >= MAX_SAVED_PIECES) {
        const toDrop = existing.slice(MAX_SAVED_PIECES - 1);
        toDrop.forEach(old => { if (old.id !== record.id) store.delete(old.id); });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return record;
  } catch {
    return null;
  }
}

export async function deleteUserLibraryItem(id) {
  try {
    const db = await openLibraryDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}
