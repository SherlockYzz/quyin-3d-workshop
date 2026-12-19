/**
 * Dual-Mode Audio-to-MIDI Transcriber & Persistent User Library (V10.0)
 *
 * Mode A (Pure Browser · GitHub Pages / Offline PWA Zero-Backend):
 *   - Lazy-loads offline vendored TensorFlow.js (`vendor/basic-pitch/tf.es2017.min.js`)
 *     + Spotify Basic Pitch neural model (`vendor/basic-pitch/model/model.json`, Apache-2.0)
 *   - Decodes .mp3 / .wav / .flac / .ogg / .m4a / .webm via Web Audio API + OfflineAudioContext (22.05 kHz mono)
 *   - Runs chunked zero-leak (`tf.tidy`) WebGL/CPU inference yielding every window so 3D stage stays smooth
 *   - Includes pure-JS onset-based BPM estimator, Krumhansl-Schmuckler key detector & optional percussive drum extractor
 *
 * Mode B (Local Server Acceleration via `serve_workshop.py`):
 *   - Auto-probes `/api/transcribe/capabilities` (silent 4s fallback on static hosts)
 *   - Supports native C++ ONNX Runtime Basic Pitch, Librosa HPSS Melody+Drums separation,
 *     and optional piano pedal detection when installed locally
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
const HOP_SIZE = (ANNOT_N_FRAMES - N_OVERLAPPING_FRAMES) * FFT_HOP;
const MIDI_OFFSET = 21;

const MAJOR_KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_KEYS = ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'];
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export const TRANSCRIBE_PRESETS = {
  balanced: { label: '标准均衡（自适应推荐）', onset: 0.50, frame: 0.30, minMs: 65 },
  detailed: { label: '精细多音（自适应防杂乱）', onset: 0.40, frame: 0.24, minMs: 52 },
  clean:    { label: '保守识别（减少弱音）', onset: 0.62, frame: 0.38, minMs: 85 }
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
  if ((_cachedCaps?.available || Date.now() < (_cachedCaps?.retryAt || 0)) && !force) return _cachedCaps;
  if (_capsPromise && !force) return _capsPromise;

  _capsPromise = (async () => {
    const fallback = { retryAt: Date.now()+10000, available: false, engines: [], gpu: null, cuda: false, defaultEngine: null };
    if (typeof window === 'undefined' || location.protocol === 'file:' || location.hostname.endsWith('.github.io')) {
      fallback.retryAt=Infinity;
      _cachedCaps = fallback;
      return fallback;
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tid = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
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

async function decodeAndResampleTo22kMono(arrayBuffer, maxSec = 360, stereo = false, separate = false) {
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
  const channels = stereo && decoded.numberOfChannels === 2 ? 2 : 1;
  const rate = separate ? 44100 : AUDIO_SAMPLE_RATE;
  const offline = new OfflineCtx(channels, Math.ceil(durSec * rate), rate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0, 0, durSec);
  const rendered = await offline.startRendering();
  const mono = rendered.getChannelData(0);
  if (separate) {
    const right = channels === 2 ? rendered.getChannelData(1) : null;
    // Copy out of Web Audio before transferring the buffers to the worker.
    return { left: mono.slice(), right: right?.slice(), durationSec: durSec };
  }

  if (channels === 2) {
    const side = rendered.getChannelData(1);
    let a = 0, b = 0;
    for (let i = 0; i < mono.length; i++) {
      const left = mono[i], right = side[i];
      mono[i] = (left + right) * .5;
      side[i] = (left - right) * .5;
      a += mono[i] ** 2;
      b += side[i] ** 2;
    }
    if (a < b * .002) return { pcm: side, side: null, durationSec: durSec };
    return { pcm: mono, side: b > .0009*a ? side : null, durationSec: durSec };
  }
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

function halfRate(samples, right) {
  const output = new Float32Array(Math.ceil(samples.length / 2));
  const filter = new Float64Array(33);
  let sum = 0;
  for (let k = -16; k <= 16; k++) {
    const sinc = k ? Math.sin(.46*Math.PI*k)/(.46*Math.PI*k) : 1;
    sum += filter[k+16] = sinc * (.5+.5*Math.cos(Math.PI*k/16));
  }
  for (let i=0; i<output.length; i++) {
    let s = 0;
    for (let j=Math.max(0,16-2*i); j<33 && 2*i+j-16<samples.length; j++) {
      const k = 2*i+j-16;
      s += (right ? (samples[k]+right[k])*.5 : samples[k])*filter[j];
    }
    output[i] = s/sum;
  }
  return output;
}

async function singingNotes(voice, signal, onProgress, multiple) {
  const worker = new Worker(new URL('../../workers/singing.js', import.meta.url), {type:'module'});
  let cancel;
  try {
    return await new Promise((resolve,reject)=>{
      cancel=()=>reject(new DOMException('已取消音频转谱','AbortError'));
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort',cancel,{once:true});
      worker.onerror=e=>reject(new Error(e.message || '无法启动歌声识别'));
      worker.onmessage=({data})=>{
        if (data.error) reject(new Error(data.error));
        else if (data.notes) resolve(data.notes);
        else onProgress?.({percent:61+Math.round((multiple?16:33)*data.fraction),text:'GAME 正在识别歌声音高和节奏…'});
      };
      onProgress?.({percent:61,text:'加载 GAME 歌声转 MIDI 模型（首次约 51 MB）…'});
      worker.postMessage(voice,[voice.buffer]);
    });
  } finally {
    worker.terminate();
    signal?.removeEventListener('abort',cancel);
  }
}

async function separateVoice(left, right, signal, onProgress, cleanStems) {
  const worker = new Worker(new URL('../../workers/vocals.js', import.meta.url), { type: 'module' });
  let cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(new DOMException('已取消音频转谱','AbortError'));
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      worker.onerror = () => reject(new Error('无法启动人声分离，请检查模型缓存或使用本地服务'));
      worker.onmessage = ({ data }) => {
        if (data.error) reject(new Error('人声分离失败：'+data.error));
        else if (data.voice) resolve(data);
        else onProgress?.({percent: 6 + Math.round(data.fraction*54),
          text: data.cpu ? '正在用 CPU 分离歌声，耗时可能超过曲长…' : '正在分离歌声与乐器…'});
      };
      onProgress?.({percent: 6, text: '加载人声分离模型与运行库（首次约 89 MB）…'});
      worker.postMessage({ left, right, cleanStems }, right ? [left.buffer, right.buffer] : [left.buffer]);
    });
  } finally {
    worker.terminate();
    signal?.removeEventListener('abort', cancel);
  }
}

function modelFrameToSec(frame) {
  return frame * FFT_HOP / AUDIO_SAMPLE_RATE;
}

function percentileFloat32(arr, p, len = arr.length) {
  if (!len) return 0;
  const copy = new Float32Array(len);
  for (let i = 0; i < len; i++) copy[i] = arr[i];
  copy.sort();
  if (len === 1) return copy[0];
  const pos = Math.max(0, Math.min(len - 1, (p / 100) * (len - 1)));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return copy[lo];
  const frac = pos - lo;
  return copy[lo] * (1 - frac) + copy[hi] * frac;
}

function movingAvg1D(arr, halfWin) {
  const n = arr.length;
  const out = new Float32Array(n);
  if (!n) return out;
  if (halfWin <= 0) { out.set(arr); return out; }
  const k = 2 * halfWin + 1;
  const cs = new Float64Array(n + 2 * halfWin + 1);
  let acc = 0;
  for (let i = 0; i < n + 2 * halfWin; i++) {
    const srcIdx = Math.max(0, Math.min(n - 1, i - halfWin));
    acc += arr[srcIdx];
    cs[i + 1] = acc;
  }
  const invK = 1 / k;
  for (let i = 0; i < n; i++) {
    out[i] = (cs[i + k] - cs[i]) * invK;
  }
  return out;
}

function computeFrameRms(y, nFrames, hop = FFT_HOP, win = 512) {
  const out = new Float32Array(nFrames);
  const nY = y.length;
  if (!nY || !nFrames) return out;
  const cs = new Float64Array(nY + 1);
  let acc = 0;
  for (let i = 0; i < nY; i++) {
    const v = y[i];
    acc += v * v;
    cs[i + 1] = acc;
  }
  const half = win >> 1;
  for (let f = 0; f < nFrames; f++) {
    const c = f * hop;
    const a = Math.max(0, c - half);
    const b = Math.min(nY, c + half);
    if (b > a) out[f] = Math.sqrt((cs[b] - cs[a]) / (b - a));
  }
  return out;
}

/**
 * Gentle silence-gated local AGC before Basic Pitch inference (1:1 parity with Python `_soft_level_audio`).
 * Lifts quiet/sparse passages (-14..-26 dB) cleanly into the neural model's sweet spot without boosting silence.
 */
export function softLevelAudioJs(y, sr = AUDIO_SAMPLE_RATE, hop = FFT_HOP) {
  const n = y.length;
  if (n < 2048) {
    return {
      pcmLeveled: new Float32Array(y),
      rmsSmooth: new Float32Array(Math.max(1, Math.ceil(n / hop))),
      noiseFloor: 1.8e-3
    };
  }
  let peakAbs = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(y[i]);
    if (a > peakAbs) peakAbs = a;
  }
  if (peakAbs < 1e-6) {
    return {
      pcmLeveled: new Float32Array(y),
      rmsSmooth: new Float32Array(Math.max(1, Math.ceil(n / hop))),
      noiseFloor: 1.8e-3
    };
  }

  const yUnit = new Float32Array(n);
  const invPeak = 1 / peakAbs;
  for (let i = 0; i < n; i++) yUnit[i] = y[i] * invPeak;

  const nFrames = Math.max(1, Math.ceil(n / hop));
  const origRms = computeFrameRms(yUnit, nFrames, hop, 512);
  const rmsSmooth = movingAvg1D(origRms, 4);
  const rmsSlow = movingAvg1D(origRms, 60);

  let peakRms = 1e-4;
  for (let i = 0; i < nFrames; i++) {
    if (rmsSmooth[i] > peakRms) peakRms = rmsSmooth[i];
  }
  const activeSlow = new Float32Array(nFrames);
  let activeLen = 0;
  const slowCut = peakRms * 0.015;
  for (let i = 0; i < nFrames; i++) {
    if (rmsSlow[i] > slowCut) activeSlow[activeLen++] = rmsSlow[i];
  }
  const refRms = activeLen > 10 ? percentileFloat32(activeSlow, 82, activeLen) : Math.max(peakRms * 0.5, 1e-4);

  const p10 = percentileFloat32(rmsSmooth, 10, nFrames);
  const noiseFloor = Math.max(1.8e-3, Math.min(peakRms * 0.035, p10 * 1.50));

  const gainFrames = new Float32Array(nFrames);
  const gateFloor = Math.max(refRms * 0.060, noiseFloor * 1.4) + 1e-8;
  const minSlow = refRms * 0.18;
  for (let i = 0; i < nFrames; i++) {
    const s = rmsSlow[i];
    const gate = s / (s + gateFloor);
    const rawGain = Math.max(0.85, Math.min(3.1, refRms / Math.max(s, minSlow)));
    gainFrames[i] = 1.0 + (rawGain - 1.0) * gate;
  }

  const yLeveled = new Float32Array(n);
  const fSpan = nFrames - 1;
  for (let i = 0; i < n; i++) {
    const fp = i / hop;
    const f0 = Math.floor(fp);
    const f1 = Math.min(fSpan, f0 + 1);
    const frac = fp - f0;
    const g = gainFrames[f0] * (1 - frac) + gainFrames[f1] * frac;
    yLeveled[i] = yUnit[i] * g;
  }

  // Approximate p99.9 ceiling without allocating a full-length abs buffer (stride sample up to 65k points)
  const stride = Math.max(1, Math.floor(n / 65536));
  const subLen = Math.ceil(n / stride);
  const subAbs = new Float32Array(subLen);
  for (let i = 0, k = 0; i < n; i += stride, k++) subAbs[k] = Math.abs(yLeveled[i]);
  const p999 = percentileFloat32(subAbs, 99.9, subLen);
  const scaleCap = Math.max(1.0, p999 * 1.04);
  const invCap = 1 / scaleCap;
  const tanhNorm = 1 / Math.tanh(1.06);
  for (let i = 0; i < n; i++) {
    yLeveled[i] = Math.tanh(yLeveled[i] * invCap * 1.06) * tanhNorm;
  }
  return { pcmLeveled: yLeveled, rmsSmooth, noiseFloor };
}

function resolvePresetName(preset, onsetThresh) {
  if (preset === 'balanced' || preset === 'detailed' || preset === 'clean') return preset;
  if (onsetThresh <= 0.44) return 'detailed';
  if (onsetThresh >= 0.58) return 'clean';
  return 'balanced';
}

const HARMONIC_UP_SET = new Set([12, 19, 24, 28, 31, 34, 36]);
const HARMONIC_TAIL_SET = new Set([12, 19, 24, 28]);

/**
 * Density-Adaptive & Harmonic-Clean Float32 Polyphonic Note Decoder (v4.3.1, 1:1 parity with Python backend).
 */
export function extractPolyNotesFromMatrices(frames, onsets, nFrames, {
  onsetThresh = 0.50,
  frameThresh = 0.30,
  minNoteFrames = 5,
  minMidi = 21,
  maxMidi = 108,
  melodiaTrick = true,
  energyTolerance = 11,
  origRms = null,
  noiseFloor = 1.8e-3,
  preset = null
} = {}) {
  const BINS = 88;
  if (nFrames < 3) return [];

  const presetName = resolvePresetName(preset, onsetThresh);
  const totalCells = nFrames * BINS;
  const fMat = new Float32Array(totalCells);
  const rawOnsets = new Float32Array(totalCells);
  fMat.set(frames.subarray ? frames.subarray(0, totalCells) : frames.slice(0, totalCells));
  rawOnsets.set(onsets.subarray ? onsets.subarray(0, totalCells) : onsets.slice(0, totalCells));

  const loIdx = Math.max(0, minMidi - MIDI_OFFSET);
  const hiIdx = Math.min(BINS, maxMidi - MIDI_OFFSET + 1);
  if (loIdx > 0 || hiIdx < BINS) {
    for (let r = 0; r < nFrames; r++) {
      const base = r * BINS;
      for (let c = 0; c < loIdx; c++) { fMat[base + c] = 0; rawOnsets[base + c] = 0; }
      for (let c = hiIdx; c < BINS; c++) { fMat[base + c] = 0; rawOnsets[base + c] = 0; }
    }
  }

  let origRmsArr;
  let effNoiseFloor;
  if (!origRms || origRms.length < nFrames) {
    origRmsArr = new Float32Array(nFrames);
    origRmsArr.fill(0.2);
    effNoiseFloor = 0.0;
  } else {
    origRmsArr = origRms.subarray ? origRms.subarray(0, nFrames) : Float32Array.from(origRms.slice(0, nFrames));
    effNoiseFloor = Number(noiseFloor) || 0;
  }
  const refRms = Math.max(percentileFloat32(origRmsArr, 90, nFrames), 1e-4);

  // 1. Contrast-gated & raw-onset-deconflicted slope onsets
  const gatedDiff = new Float32Array(totalCells);
  for (let r = 2; r < nFrames; r++) {
    const base = r * BINS;
    const p1 = (r - 1) * BINS;
    const p2 = (r - 2) * BINS;
    const p3 = r >= 3 ? (r - 3) * BINS : p2;
    for (let c = 0; c < BINS; c++) {
      const fv = fMat[base + c];
      const d1 = fv - fMat[p1 + c];
      const d2 = fv - fMat[p2 + c];
      const fd = Math.max(0, Math.min(d1, d2));
      if (fd <= 0) continue;
      let prevFloor = Math.min(fMat[p1 + c], fMat[p2 + c]);
      if (r >= 3) prevFloor = Math.min(prevFloor, fMat[p3 + c]);
      const contrast = Math.max(0, Math.min(1, 1.0 - prevFloor / 0.36));
      gatedDiff[base + c] = fd * contrast;
    }
  }

  // Suppress synthetic slope peaks near any real neural onset peak (+-5 frames)
  const posDiffList = [];
  const posOnList = [];
  for (let r = 0; r < nFrames; r++) {
    const base = r * BINS;
    const rLo = Math.max(0, r - 5);
    const rHi = Math.min(nFrames - 1, r + 5);
    for (let c = 0; c < BINS; c++) {
      const rv = rawOnsets[base + c];
      if (rv > 0.05) posOnList.push(rv);
      if (gatedDiff[base + c] > 0) {
        let nearRaw = 0;
        for (let rr = rLo; rr <= rHi; rr++) {
          const v = rawOnsets[rr * BINS + c];
          if (v > nearRaw) nearRaw = v;
        }
        if (nearRaw >= 0.30) {
          gatedDiff[base + c] = 0;
        } else if (gatedDiff[base + c] > 0.03) {
          posDiffList.push(gatedDiff[base + c]);
        }
      }
    }
  }

  const fdRef = Math.max(posDiffList.length > 8 ? percentileFloat32(Float32Array.from(posDiffList), 99) : 0.44, 0.36);
  const onRef = Math.max(posOnList.length > 8 ? percentileFloat32(Float32Array.from(posOnList), 99.5) : 0.85, 0.55);
  const slopeGain = (onRef / fdRef) * 0.80;
  const inferred = new Float32Array(totalCells);
  for (let i = 0; i < totalCells; i++) {
    const sl = Math.min(0.82, Math.max(0, gatedDiff[i] * slopeGain));
    inferred[i] = Math.max(rawOnsets[i], sl);
  }

  // 2. Local Polyphonic Density Curve `busy[t] in [0, 1]`
  const instPoly = new Float32Array(nFrames);
  const instBurst = new Float32Array(nFrames);
  for (let r = 0; r < nFrames; r++) {
    const base = r * BINS;
    let pSum = 0;
    let bSum = 0;
    for (let c = 0; c < BINS; c++) {
      const f = fMat[base + c];
      if (f > 0.25) pSum += Math.min(1.0, (f - 0.25) / 0.50);
      if (inferred[base + c] > 0.44) bSum += 1;
    }
    instPoly[r] = pSum;
    instBurst[r] = bSum;
  }
  const localPoly = movingAvg1D(instPoly, 18);
  const localBurst = movingAvg1D(instBurst, 18);
  const busy = new Float32Array(nFrames);
  for (let r = 0; r < nFrames; r++) {
    const v = 0.70 * ((localPoly[r] - 0.95) / 2.65) + 0.30 * ((localBurst[r] - 0.12) / 0.48);
    busy[r] = Math.max(0, Math.min(1, v));
  }

  let sparseRelaxOn, denseTightOn, sparseRelaxFr, denseTightFr, maxPolyCap, minBodyBase;
  if (presetName === 'detailed') {
    sparseRelaxOn = 0.05; denseTightOn = 0.16;
    sparseRelaxFr = 0.03; denseTightFr = 0.10;
    maxPolyCap = 8; minBodyBase = 0.24;
  } else if (presetName === 'clean') {
    sparseRelaxOn = 0.08; denseTightOn = 0.04;
    sparseRelaxFr = 0.05; denseTightFr = 0.03;
    maxPolyCap = 5; minBodyBase = 0.34;
  } else {
    sparseRelaxOn = 0.06; denseTightOn = 0.11;
    sparseRelaxFr = 0.03; denseTightFr = 0.08;
    maxPolyCap = 7; minBodyBase = 0.29;
  }

  const onsetEff = new Float32Array(nFrames);
  const frameEff = new Float32Array(nFrames);
  for (let r = 0; r < nFrames; r++) {
    const b = busy[r];
    onsetEff[r] = Math.max(0.30, Math.min(0.74, onsetThresh - sparseRelaxOn * (1 - b) + denseTightOn * b));
    frameEff[r] = Math.max(0.19, Math.min(0.58, frameThresh - sparseRelaxFr * (1 - b) + denseTightFr * b));
  }

  // 3. +-3 Frame Temporal NMS on inferred
  const peakRows = [];
  const peakCols = [];
  const rmsGate = effNoiseFloor * 0.90;
  for (let r = 0; r < nFrames; r++) {
    if (origRmsArr[r] <= rmsGate) continue;
    const base = r * BINS;
    const thr = onsetEff[r];
    const loR = Math.max(0, r - 3);
    const hiR = Math.min(nFrames - 1, r + 3);
    for (let c = 0; c < BINS; c++) {
      const val = inferred[base + c];
      if (val <= thr) {
        if (presetName === 'clean' || rawOnsets[base + c] <= thr - .14) continue;
        let floor = 1, body = 0;
        for (let k = loR; k < r; k++) floor = Math.min(floor, fMat[k * BINS + c]);
        for (let k = r + 2; k < Math.min(nFrames, r + 10); k++) body += fMat[k * BINS + c];
        if (floor >= .21 || body / 8 <= Math.max(.32, frameEff[r])) continue;
      }
      if (r + 1 < nFrames && !(val > inferred[(r + 1) * BINS + c])) continue;
      let ok = true;
      for (let rr = loR; rr <= hiR; rr++) {
        if (rr === r) continue;
        if (inferred[rr * BINS + c] > val + 1e-7) { ok = false; break; }
      }
      if (ok) {
        peakRows.push(r);
        peakCols.push(c);
      }
    }
  }

  const remaining = new Float32Array(fMat);
  const rawNotes = [];
  const baseTol = Math.max(6, Math.min(12, Math.floor(energyTolerance) - 1));

  const trackForward = (startF, col) => {
    const tol = Math.max(4, Math.round(baseTol - 4.0 * busy[startF]));
    let i = startF + 1;
    let k = 0;
    while (i < nFrames && k < tol) {
      if (remaining[i * BINS + col] < frameEff[i]) k++;
      else k = 0;
      i++;
    }
    return Math.max(startF + 1, i - k);
  };

  // Pass A: Onset-guided tracking (reverse time order)
  for (let idx = peakRows.length - 1; idx >= 0; idx--) {
    const startF = peakRows[idx];
    const col = peakCols[idx];
    if (startF >= nFrames - 1) continue;

    const infVal = inferred[startF * BINS + col];
    const tLo = Math.max(0, startF - 1);
    const tHi = Math.min(nFrames, startF + 2);
    let rawOn = 0;
    for (let r = tLo; r < tHi; r++) {
      const v = rawOnsets[r * BINS + col];
      if (v > rawOn) rawOn = v;
    }

    // Reject cross-pitch hammer-thud bleed on an already-sustaining pitch
    if (startF >= 5) {
      let preSum = 0;
      for (let r = startF - 5; r < startF - 1; r++) preSum += fMat[r * BINS + col];
      const preAvg = preSum / 4;
      let preMin = Infinity;
      for (let r = startF - 4; r < startF; r++) {
        const v = fMat[r * BINS + col];
        if (v < preMin) preMin = v;
      }
      let postPk = 0;
      const pEnd = Math.min(nFrames, startF + 6);
      for (let r = startF; r < pEnd; r++) {
        const v = fMat[r * BINS + col];
        if (v > postPk) postPk = v;
      }
      if (preAvg >= 0.44 && preMin >= 0.36 && rawOn < 0.72 && (postPk - preAvg) < 0.14) continue;
    }

    // Suppress adjacent-semitone CQT peak bleed
    let nbrMax = 0;
    let nbrFrMax = 0;
    const frHi = Math.min(nFrames, startF + 6);
    if (col > 0) {
      for (let r = tLo; r < tHi; r++) { const v = inferred[r * BINS + col - 1]; if (v > nbrMax) nbrMax = v; }
      for (let r = startF; r < frHi; r++) { const v = fMat[r * BINS + col - 1]; if (v > nbrFrMax) nbrFrMax = v; }
    }
    if (col < BINS - 1) {
      for (let r = tLo; r < tHi; r++) { const v = inferred[r * BINS + col + 1]; if (v > nbrMax) nbrMax = v; }
      for (let r = startF; r < frHi; r++) { const v = fMat[r * BINS + col + 1]; if (v > nbrFrMax) nbrFrMax = v; }
    }
    if (nbrMax > infVal * 1.45 && rawOn < 0.48) continue;

    // Suppress unpitched low-frequency kick-drum thump bleed
    const midiVal = col + MIDI_OFFSET;
    let postLocalPk = 0;
    const locEnd = Math.min(nFrames, startF + 10);
    for (let r = startF; r < locEnd; r++) {
      const v = fMat[r * BINS + col];
      if (v > postLocalPk) postLocalPk = v;
    }
    if (midiVal <= 45 && postLocalPk < 0.40 && nbrFrMax >= postLocalPk * 0.74 && rawOn < 0.62) continue;

    const endF = trackForward(startF, col);
    const bLoc = busy[startF];
    const minFLoc = Math.max(3, Math.round(minNoteFrames - 1.5 * (1 - bLoc) + 0.8 * bLoc));
    if (endF - startF < minFLoc) continue;

    let peakF = 0;
    let sumF = 0;
    for (let r = startF; r < endF; r++) {
      const v = fMat[r * BINS + col];
      sumF += v;
      if (v > peakF) peakF = v;
    }
    const meanF = sumF / (endF - startF);
    const bodyFloor = minBodyBase + 0.06 * bLoc;
    let effBodyReq = Math.max(frameEff[startF] * 0.90, bodyFloor * (bLoc < 0.15 ? 0.85 : 1.0));
    if (rawOn >= 0.72 && (endF - startF) >= 8) effBodyReq = Math.min(effBodyReq, 0.28);
    if (peakF < effBodyReq) continue;

    for (let r = startF; r < endF; r++) remaining[r * BINS + col] = 0;
    let segRms = 0;
    const rEnd = Math.min(nFrames, startF + 8);
    for (let r = startF; r < rEnd; r++) if (origRmsArr[r] > segRms) segRms = origRmsArr[r];

    rawNotes.push({
      startFrame: startF,
      endFrame: endF,
      midi: midiVal,
      amp: meanF,
      peakFrame: peakF,
      rawOnset: rawOn,
      infOnset: infVal,
      busy: bLoc,
      onsetEff: onsetEff[startF],
      frameEff: frameEff[startF],
      segRms,
      source: 'onset'
    });
  }

  // Pass B: Fresh-Attack Melodia Residual Rescue
  if (melodiaTrick) {
    const melThresh = new Float32Array(nFrames);
    for (let r = 0; r < nFrames; r++) melThresh[r] = frameEff[r] + 0.05 + 0.11 * busy[r];
    // Rank once; subsequent passes only clear already-consumed bins.
    const candidates = [];
    const excess = i => remaining[i] - melThresh[Math.floor(i / BINS)];
    for (let i = 0; i < totalCells; i++) if (excess(i) > 0) candidates.push(i);
    candidates.sort((a, b) => excess(b) - excess(a));
    for (const bestIdx of candidates) {
      if (!remaining[bestIdx]) continue;
      const iMid = Math.floor(bestIdx / BINS);
      const col = bestIdx - iMid * BINS;
      if (origRmsArr[iMid] <= effNoiseFloor * 1.25) {
        remaining[bestIdx] = 0;
        continue;
      }

      const bMid = busy[iMid];
      const tol = Math.max(4, Math.round(9.0 - 4.0 * bMid));
      remaining[bestIdx] = 0;

      let i = iMid + 1;
      let k = 0;
      while (i < nFrames && k < tol) {
        const idx2 = i * BINS + col;
        if (remaining[idx2] < frameEff[i]) k++;
        else k = 0;
        remaining[idx2] = 0;
        i++;
      }
      const iEnd = Math.max(iMid + 1, i - k);

      i = iMid - 1;
      k = 0;
      while (i >= 0 && k < tol) {
        const idx2 = i * BINS + col;
        if (remaining[idx2] < frameEff[i]) k++;
        else k = 0;
        remaining[idx2] = 0;
        i--;
      }
      const iStart = Math.min(iMid, i + 1 + k);

      const minFLoc = Math.max(5, Math.round(minNoteFrames + 2.0 * bMid));
      if (iEnd - iStart < minFLoc) continue;

      let preAvg = 0;
      if (iStart >= 2) {
        const pLo = Math.max(0, iStart - 4);
        let ps = 0;
        for (let r = pLo; r < iStart; r++) ps += fMat[r * BINS + col];
        preAvg = ps / (iStart - pLo);
      }
      if (preAvg >= 0.28) continue;

      let peakF = 0;
      let sumF = 0;
      for (let r = iStart; r < iEnd; r++) {
        const v = fMat[r * BINS + col];
        sumF += v;
        if (v > peakF) peakF = v;
      }
      if (peakF - preAvg < 0.24) continue;

      const tLo = Math.max(0, iStart - 2);
      const tHi = Math.min(nFrames, iStart + 3);
      let rawOn = 0;
      let infOn = 0;
      for (let r = tLo; r < tHi; r++) {
        const ro = rawOnsets[r * BINS + col];
        const io = inferred[r * BINS + col];
        if (ro > rawOn) rawOn = ro;
        if (io > infOn) infOn = io;
      }
      if (bMid > 0.35 && preAvg > 0.16 && rawOn < 0.26 && peakF < frameEff[iStart] + 0.18) continue;

      const midiVal = col + MIDI_OFFSET;
      let nbrFrMax = 0;
      if (col > 0) {
        for (let r = iStart; r < iEnd; r++) { const v = fMat[r * BINS + col - 1]; if (v > nbrFrMax) nbrFrMax = v; }
      }
      if (col < BINS - 1) {
        for (let r = iStart; r < iEnd; r++) { const v = fMat[r * BINS + col + 1]; if (v > nbrFrMax) nbrFrMax = v; }
      }
      if (midiVal <= 45 && peakF < 0.42 && nbrFrMax >= peakF * 0.72) continue;

      let segRms = 0;
      const rEnd = Math.min(nFrames, iStart + 8);
      for (let r = iStart; r < rEnd; r++) if (origRmsArr[r] > segRms) segRms = origRmsArr[r];

      rawNotes.push({
        startFrame: iStart,
        endFrame: iEnd,
        midi: midiVal,
        amp: sumF / (iEnd - iStart),
        peakFrame: peakF,
        rawOnset: rawOn,
        infOnset: infOn,
        busy: busy[iStart],
        onsetEff: onsetEff[iStart],
        frameEff: frameEff[iStart],
        segRms,
        source: 'melodia'
      });
    }
  }

  // Pass C: Sparse-Gap Salience Rescue (zero effect where notes already exist)
  const activeCnt = new Int32Array(nFrames);
  const activePitch = new Uint8Array(totalCells);
  for (const n of rawNotes) {
    for (let r = n.startFrame; r < n.endFrame; r++) activeCnt[r]++;
    const cN = n.midi - MIDI_OFFSET;
    if (cN >= 0 && cN < BINS) {
      const r0 = Math.max(0, n.startFrame - 8);
      const r1 = Math.min(nFrames, n.endFrame + 10);
      for (let r = r0; r < r1; r++) activePitch[r * BINS + cN] = 1;
    }
  }

  const rescueFloor = presetName === 'detailed' ? 0.165 : (presetName === 'clean' ? 0.225 : 0.18);
  const rowBuf = new Float32Array(BINS);
  let fIdx = 0;
  while (fIdx < nFrames - 4) {
    if (activeCnt[fIdx] > 0 || origRmsArr[fIdx] <= effNoiseFloor * 1.40) {
      fIdx++;
      continue;
    }
    const gStart = fIdx;
    while (fIdx < nFrames && activeCnt[fIdx] === 0 && origRmsArr[fIdx] > effNoiseFloor * 1.25) fIdx++;
    const gEnd = fIdx;
    if (gEnd - gStart < 6) continue;

    for (let iter = 0; iter < 3; iter++) {
      let bestSal = 0;
      let bestR = -1;
      let bestC = -1;
      for (let r = gStart; r < gEnd; r++) {
        const base = r * BINS;
        for (let c = 0; c < BINS; c++) {
          const fv = remaining[base + c];
          if (fv < 0.16) continue;
          const sal = Math.max(fv, rawOnsets[base + c] * 0.48);
          if (sal > bestSal) {
            bestSal = sal;
            bestR = r;
            bestC = c;
          }
        }
      }
      if (bestR < 0 || bestSal < rescueFloor) break;

      const pk = remaining[bestR * BINS + bestC];
      const midiVal = bestC + MIDI_OFFSET;
      if (activePitch[bestR * BINS + bestC]) {
        for (let r = gStart; r < gEnd; r++) remaining[r * BINS + bestC] = 0;
        continue;
      }

      const rowBase = bestR * BINS;
      for (let c = 0; c < BINS; c++) rowBuf[c] = fMat[rowBase + c];
      const rowP75 = percentileFloat32(rowBuf, 75, BINS);
      if (pk < rowP75 * 2.6 + 0.06) {
        for (let r = gStart; r < gEnd; r++) remaining[r * BINS + bestC] = 0;
        continue;
      }

      let nbrPk = 0;
      if (bestC > 0) nbrPk = Math.max(nbrPk, fMat[rowBase + bestC - 1]);
      if (bestC < BINS - 1) nbrPk = Math.max(nbrPk, fMat[rowBase + bestC + 1]);
      if (midiVal <= 46 && nbrPk >= pk * 0.65) {
        for (let r = gStart; r < gEnd; r++) remaining[r * BINS + bestC] = 0;
        continue;
      }

      const thrLoc = Math.max(0.13, Math.min(pk * 0.72, rescueFloor * 0.76));
      let sF = bestR;
      while (sF > gStart && remaining[(sF - 1) * BINS + bestC] >= thrLoc) sF--;
      let eF = bestR + 1;
      while (eF < gEnd && remaining[eF * BINS + bestC] >= thrLoc) eF++;
      for (let r = sF; r < eF; r++) remaining[r * BINS + bestC] = 0;

      let touchesActive = false;
      for (let r = sF; r < eF; r++) {
        if (activePitch[r * BINS + bestC]) { touchesActive = true; break; }
      }
      if (touchesActive) continue;

      const tLo = Math.max(0, sF - 2);
      const tHi = Math.min(nFrames, sF + 3);
      let rawOn = 0;
      let infOn = 0;
      for (let r = tLo; r < tHi; r++) {
        const ro = rawOnsets[r * BINS + bestC];
        const io = inferred[r * BINS + bestC];
        if (ro > rawOn) rawOn = ro;
        if (io > infOn) infOn = io;
      }
      const minGapF = rawOn >= 0.36 ? 3 : 4;
      if (eF - sF < minGapF) continue;

      if (sF >= 4) {
        let ps = 0;
        for (let r = sF - 4; r < sF; r++) ps += fMat[r * BINS + bestC];
        if (ps / 4 >= 0.22) continue;
      }
      if (rawOn < 0.22 && infOn < 0.25 && pk < rescueFloor + 0.07) continue;

      let sumF = 0;
      let maxSegF = pk;
      for (let r = sF; r < eF; r++) {
        const v = fMat[r * BINS + bestC];
        sumF += v;
        if (v > maxSegF) maxSegF = v;
      }
      let segRms = 0;
      const rEnd = Math.min(nFrames, sF + 8);
      for (let r = sF; r < rEnd; r++) if (origRmsArr[r] > segRms) segRms = origRmsArr[r];

      rawNotes.push({
        startFrame: sF,
        endFrame: eF,
        midi: midiVal,
        amp: sumF / (eF - sF),
        peakFrame: maxSegF,
        rawOnset: rawOn,
        infOnset: infOn,
        busy: busy[sF],
        onsetEff: onsetEff[sF],
        frameEff: frameEff[sF],
        segRms,
        source: 'sparse_rescue'
      });
      for (let r = sF; r < eF; r++) activeCnt[r]++;
      const p0 = Math.max(0, sF - 8);
      const p1 = Math.min(nFrames, eF + 10);
      for (let r = p0; r < p1; r++) activePitch[r * BINS + bestC] = 1;
    }
  }

  // Convert to ms records with authentic dynamic velocity
  if (effNoiseFloor > 0) {
    for (const n of rawNotes) {
      const gate = effNoiseFloor * .65;
      while (n.startFrame < n.endFrame && origRmsArr[n.startFrame] <= gate) n.startFrame++;
      while (n.endFrame > n.startFrame && origRmsArr[n.endFrame - 1] <= gate) n.endFrame--;
    }
  }
  const notes = rawNotes.filter(n => n.endFrame - n.startFrame >= 3).map(n => {
    const startMs = Math.max(0, modelFrameToSec(n.startFrame) * 1000);
    const endMs = Math.max(startMs + 50, modelFrameToSec(n.endFrame) * 1000);
    const durMs = endMs - startMs;
    const conf = 0.44 * n.rawOnset + 0.44 * n.peakFrame + 0.12 * Math.min(1, durMs / 220);
    const rmsRatio = Math.min(1, n.segRms / refRms);
    const dynTerm = 0.28 + 0.72 * Math.pow(rmsRatio, 0.55);
    const vel = Math.max(0.24, Math.min(0.98, (0.30 + 0.68 * n.amp) * (0.45 + 0.55 * dynTerm)));
    return {
      midi: n.midi,
      startMs,
      endMs,
      vel,
      rawOnset: n.rawOnset,
      infOnset: n.infOnset,
      peakFrame: n.peakFrame,
      busy: n.busy,
      onsetEff: n.onsetEff,
      frameEff: n.frameEff,
      conf,
      source: n.source
    };
  });

  // 4a. Same-Pitch Double-Trigger Stub & Tail-Retrigger Merge
  const byPitch = new Map();
  for (const n of notes) {
    let arr = byPitch.get(n.midi);
    if (!arr) { arr = []; byPitch.set(n.midi, arr); }
    arr.push(n);
  }
  const merged = [];
  for (const pnotes of byPitch.values()) {
    pnotes.sort((a, b) => a.startMs - b.startMs);
    const kept = [];
    for (const cur of pnotes) {
      if (!kept.length) { kept.push(cur); continue; }
      const prev = kept[kept.length - 1];
      const gap = cur.startMs - prev.endMs;
      const ioi = cur.startMs - prev.startMs;
      const prevDur = prev.endMs - prev.startMs;
      const curDur = cur.endMs - cur.startMs;

      let separate = false;
      const weaker = Math.min(prev.rawOnset, cur.rawOnset);
      if (ioi >= 58 && ioi < 82 && weaker >= .68) {
        const lo = Math.round(prev.startMs * AUDIO_SAMPLE_RATE / (1000 * FFT_HOP));
        const hi = Math.round(cur.startMs * AUDIO_SAMPLE_RATE / (1000 * FFT_HOP));
        for (let f = lo + 1; f < hi; f++) {
          if (rawOnsets[f * BINS + cur.midi - MIDI_OFFSET] < .58 * weaker) { separate = true; break; }
        }
      }
      if (ioi < 82.0 && !separate && (gap < 30.0 || prevDur < 80.0)) {
        if (prevDur < 85.0 && curDur >= prevDur * 1.8 && (cur.rawOnset > prev.rawOnset * 1.15 || cur.peakFrame > prev.peakFrame * 1.10)) {
          prev.startMs = cur.startMs;
        }
        prev.endMs = Math.max(prev.endMs, cur.endMs);
        prev.peakFrame = Math.max(prev.peakFrame, cur.peakFrame);
        prev.rawOnset = Math.max(prev.rawOnset, cur.rawOnset);
        prev.conf = Math.max(prev.conf, cur.conf);
        continue;
      }

      const isWeakRetrigger = (
        (gap < 85.0 && cur.rawOnset < Math.max(0.46, cur.onsetEff * 0.85)) ||
        (gap < 165.0 && cur.source === 'melodia' && cur.rawOnset < 0.34) ||
        (gap < 48.0 && curDur < 105.0 && cur.peakFrame < prev.peakFrame * 0.62 && cur.rawOnset < 0.70) ||
        (gap < 115.0 && cur.peakFrame < 0.40 && cur.rawOnset < 0.58)
      );
      if (isWeakRetrigger) {
        prev.endMs = Math.max(prev.endMs, cur.endMs);
        prev.peakFrame = Math.max(prev.peakFrame, cur.peakFrame);
        prev.conf = Math.max(prev.conf, cur.conf);
      } else {
        if (prev.endMs > cur.startMs - 12.0) {
          prev.endMs = Math.max(prev.startMs + 45.0, cur.startMs - 12.0);
        }
        kept.push(cur);
      }
    }
    for (const k of kept) merged.push(k);
  }
  merged.sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);

  // 4b. Octave-Safe Harmonic Overtone & Transient-Click Pruning
  const nTot = merged.length;
  const drop = new Uint8Array(nTot);
  let earliest = 0;
  for (let i = 0; i < nTot; i++) {
    const q = merged[i];
    const qDur = q.endMs - q.startMs;
    if (q.rawOnset >= 0.68 && q.peakFrame >= 0.31 && qDur >= 150.0) continue;
    while (earliest < i && merged[earliest].endMs + 220 < q.startMs) earliest++;
    for (let j = earliest; j < nTot; j++) {
      if (i === j || drop[j]) continue;
      const p = merged[j];
      if (p.startMs > q.startMs + 65.0) break;
      if (p.endMs + 220.0 < q.startMs) continue;

      const diff = q.midi - p.midi;
      const dt = q.startMs - p.startMs;

      if (dt >= -35.0 && dt <= 65.0 && HARMONIC_UP_SET.has(diff)) {
        const isUpper = diff >= 19;
        if (qDur < 135.0 && p.peakFrame >= 0.50 && q.peakFrame < p.peakFrame * (isUpper ? 0.66 : 0.58) && q.peakFrame < (isUpper ? 0.48 : 0.42)) {
          drop[i] = 1; break;
        }
        if (p.peakFrame >= 0.55 && q.peakFrame < Math.min(0.31, p.peakFrame * 0.52)) {
          drop[i] = 1; break;
        }
        if (
          q.rawOnset < (isUpper ? 0.62 : 0.56) &&
          p.peakFrame >= 0.52 &&
          q.peakFrame < p.peakFrame * (isUpper ? 0.72 : 0.62) &&
          q.peakFrame < (isUpper ? 0.50 : 0.46)
        ) {
          drop[i] = 1; break;
        }
        if (q.source === 'melodia' && q.rawOnset < 0.34 && q.peakFrame < p.peakFrame * 0.82) {
          drop[i] = 1; break;
        }
      }

      if (dt > 65.0 && q.startMs <= p.endMs + 220.0 && HARMONIC_TAIL_SET.has(diff)) {
        if (q.peakFrame < Math.min(0.44, p.peakFrame * 0.62) || (q.rawOnset < Math.max(0.48, q.onsetEff * 0.86) && q.peakFrame < p.peakFrame * 0.80)) {
          drop[i] = 1; break;
        }
      }

      if (dt >= -35.0 && dt <= 55.0 && diff === -12) {
        if (q.rawOnset < 0.42 && q.peakFrame < p.peakFrame * 0.62 && p.conf > q.conf * 1.25) {
          drop[i] = 1; break;
        }
      }

      if (Math.abs(dt) <= 45.0 && Math.abs(diff) === 1) {
        if (p.peakFrame > q.peakFrame * 1.32 && q.peakFrame < 0.48 && q.rawOnset < p.rawOnset * 0.80) {
          drop[i] = 1; break;
        }
      }

      if (Math.abs(dt) <= 38.0 && qDur < 105.0 && p.peakFrame >= 0.68 && q.peakFrame < p.peakFrame * 0.48 && q.peakFrame < 0.38) {
        drop[i] = 1; break;
      }
    }
  }

  // 4c. Dense-Passage Micro-Glitch Filter & Onset-Cluster Polyphony Cap
  const filtered = [];
  for (let i = 0; i < nTot; i++) {
    if (drop[i]) continue;
    const n = merged[i];
    const dur = n.endMs - n.startMs;
    if (n.busy > 0.38 && dur < 85.0 && n.rawOnset < 0.65 && n.peakFrame < n.frameEff * 1.15) continue;
    filtered.push(n);
  }

  filtered.sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);
  const finalNotes = [];
  let idx = 0;
  while (idx < filtered.length) {
    let j = idx + 1;
    while (j < filtered.length && filtered[j].startMs - filtered[idx].startMs <= 38.0) j++;
    let cluster = filtered.slice(idx, j);
    if (cluster.length > maxPolyCap) {
      let hiM = -1, loM = 128;
      for (const c of cluster) {
        if (c.midi > hiM) hiM = c.midi;
        if (c.midi < loM) loM = c.midi;
      }
      cluster.sort((a, b) => {
        const sa = a.conf + ((a.midi === hiM || a.midi === loM) ? 0.12 : 0);
        const sb = b.conf + ((b.midi === hiM || b.midi === loM) ? 0.12 : 0);
        return sb - sa;
      });
      cluster = cluster.slice(0, maxPolyCap);
      cluster.sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);
    }
    for (const c of cluster) finalNotes.push(c);
    idx = j;
  }

  const out = finalNotes.map(n => ({
    midi: n.midi,
    startMs: Math.round(n.startMs * 10) / 10,
    endMs: Math.round(n.endMs * 10) / 10,
    vel: Math.round(n.vel * 1000) / 1000
  }));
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

// Sample the same spectral bands as the local detector. Reuse FFT buffers;
// taking median power in the noise bands rejects isolated pitched harmonics.
function extractBrowserDrumTrack(pcm, sr = AUDIO_SAMPLE_RATE) {
  const size = 1024, hop = 128;
  const nFrames = Math.ceil(pcm.length / hop);
  if (nFrames < 12) return [];
  const [total, low, body, mid, high] = Array.from({ length: 5 }, () => new Float32Array(nFrames));
  const [re, im, cos, sin] = Array.from({ length: 4 }, () => new Float32Array(size));
  const rev = new Uint16Array(size);
  for (let i = 0; i < size; i++) {
    rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << 9);
    cos[i] = Math.cos(2 * Math.PI * i / size);
    sin[i] = -Math.sin(2 * Math.PI * i / size);
  }
  const power = new Float32Array(size / 2);
  const midBins = power.subarray(35, 214), highBins = power.subarray(251, 483);
  let peak = 0;
  for (let f = 0; f < nFrames; f++) {
    const start = f * hop - size / 2;
    im.fill(0);
    for (let i = 0; i < size; i++) re[rev[i]] = (pcm[start + i] || 0) * (.5 - .5 * cos[i]);
    for (let half = 1; half < size; half *= 2) {
      const step = size / (2 * half);
      for (let base = 0; base < size; base += half * 2) {
        for (let a = base, k = 0; a < base + half; a++, k += step) {
          const b = a + half;
          const x = re[b] * cos[k] - im[b] * sin[k];
          const y = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - x; im[b] = im[a] - y;
          re[a] += x; im[a] += y;
        }
      }
    }
    let sum = 0;
    for (let k = 0; k < power.length; k++) sum += (power[k] = re[k] ** 2 + im[k] ** 2);
    total[f] = sum;
    peak = Math.max(peak, sum);
    for (let k = 2; k <= 5; k++) low[f] += power[k];
    for (let k = 7; k <= 13; k++) body[f] += power[k];
    mid[f] = midBins.sort()[midBins.length >> 1] * midBins.length;
    high[f] = highBins.sort()[highBins.length >> 1] * highBins.length;
  }
  const maxNear = (env, i, radius) => {
    let v = 0;
    for (let k = Math.max(0, i - radius); k <= Math.min(nFrames - 1, i + radius); k++) v = Math.max(v, env[k]);
    return v;
  };
  const pickBand = (env, midi, floor, spacing, duration) => {
    const smooth = new Float32Array(nFrames);
    for (let i = 1; i < nFrames - 1; i++) smooth[i] = (env[i-1] + env[i] + env[i+1]) / 3;
    const mean = (lo, hi) => {
      lo = Math.max(0, lo); hi = Math.min(nFrames, hi);
      let sum = 0;
      for (let i = lo; i < hi; i++) sum += smooth[i];
      return sum / Math.max(1, hi - lo);
    };
    const hits = [];
    for (let i = 1; i + 12 < nFrames; i++) {
      const a = smooth[i];
      if (a <= smooth[i-1] || a < smooth[i+1] || a < maxNear(smooth, i, spacing - 1)) continue;
      const ref = Math.max(peak * .06, maxNear(total, i, 172)) + 1e-10;
      if (a < ref * floor || a < 2.8 * mean(i-12, i-5)) continue;
      const decay = a / (mean(i+12, i+20) + 1e-10);
      if (midi === 36 && (decay < 2.9 || a < total[i] * .23)) continue;
      if (midi === 38) {
        const top = maxNear(high, i, 5);
        if (decay < 2.6 || maxNear(body, i, 5) < ref * .012 || a < top * 1.45) continue;
        if (top < ref * .00012 && a < ref * .014) continue;
      }
      if (midi === 42 && (decay < 1.38 || a < maxNear(mid, i, 5) * .13)) continue;
      let start = i;
      while (start > Math.max(0, i - 7) && smooth[start-1] > a * .16) start--;
      const startMs = Math.round(start * hop * 10000 / sr) / 10;
      const vel = Math.min(.84, .29 + .17 * Math.sqrt(a / (ref * floor)));
      hits.push({ midi, startMs, endMs: startMs + duration, vel });
    }
    return hits.filter((hit, i) => {
      for (let j = Math.max(0, i - 2); j <= i && j + 2 < hits.length; j++) {
        if (hits[j+2].startMs - hits[j].startMs <= 3800) return true;
      }
      return false;
    });
  };
  const out = [...pickBand(low, 36, .055, 21, 125), ...pickBand(mid, 38, .003, 19, 100), ...pickBand(high, 42, .00048, 12, 63)];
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
      events.push({ timeMs: st, track: idx, trackIndex: idx, channel: ch, isDrum, program, type: 'on', note: n.midi, vel, ...(n.bend?{bend:n.bend}:{}) });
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

  const TYPE_ORDER = { off: 0, sustain: 1, on: 2 };
  events.sort((a, b) => a.timeMs - b.timeMs || (TYPE_ORDER[a.type] ?? 1) - (TYPE_ORDER[b.type] ?? 1));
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
      includeDrums: tracks.some(t => t.isDrum),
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

// Decode the foreground before polyphonic thresholds can erase a soft
// syllable. State 56 represents silence. This mirrors _vocal_path in Python.
export function vocalPath(frames, onsets, rms, floor, preset = 'balanced', isolated = false) {
  const count = Math.floor(frames.length / 88), rest = 56, width = rest+1;
  const threshold = (preset === 'clean' ? .38 : preset === 'detailed' ? .265 : .315) - (isolated ? .085 : 0);
  const minFrames = Math.max(5,(preset === 'clean' ? 9 : preset === 'detailed' ? 5 : 7) - Number(isolated));
  if (count < minFrames) return [];
  const gate = Math.max(floor*1.2, percentileFloat32(rms, 92)*.035);
  const cost = new Float32Array(width*width);
  const penalty = new Float32Array(width);
  for (let k=0; k<width; k++) {
    penalty[k] = Math.max(0, 12-k, k-43)*.017;
    for (let j=0; j<width; j++) {
      const d = Math.abs(k-j);
      cost[k*width+j] = !d ? 0 : k===rest || j===rest ? 1.6 : 1.12+.145*Math.min(14,d)+(d===12 ? .85 : 0);
      if (isolated && k!==rest && j!==rest) cost[k*width+j] *= .73;
    }
  }
  const back = new Uint8Array(count*width);
  let prev = new Float64Array(width).fill(-1.6), next = new Float64Array(width);
  prev[rest] = 0;
  for (let i=0; i<count; i++) {
    for (let k=0; k<width; k++) {
      let best = -Infinity, from = rest;
      for (let j=0; j<width; j++) {
        const candidate = prev[j]-cost[k*width+j];
        if (candidate>best) { best=candidate; from=j; }
      }
      const idx = i*88 + 36-MIDI_OFFSET+k;
      const neighbors = isolated ? .18*((k ? frames[idx-1] : 0)+(k<rest-1 ? frames[idx+1] : 0)) : 0;
      const evidence = frames[idx] + neighbors + .10*Math.max(0,onsets[idx]-.36) - threshold - penalty[k];
      next[k] = best + (k===rest ? 0 : rms[i]<gate ? -1 : evidence);
      back[i*width+k] = from;
    }
    const swap = prev; prev = next; next = swap;
  }
  const path = new Uint8Array(count);
  let state = prev.indexOf(Math.max(...prev));
  for (let i=count-1; i>=0; i--) {
    path[i] = state;
    state = back[i*width+state];
  }
  // Check ambiguous phrase starts against both sides of the transition.
  // A real bass-to-lead handoff should not have both pitches sustained.
  for (let a=0, b; a<count; a=b) {
    const low=path[a];
    b=a+1;
    while (b<count && path[b]===low) b++;
    const high=path[b];
    if (low>=12 || high===rest || high-low<3 || b-a>28 || b+32>count || (a && path[a-1]!==rest)) continue;
    let first=b, onset=0, lowSum=0, highSum=0;
    for (let i=a; i<Math.min(a+8,b); i++) {
      const idx=i*88+36-MIDI_OFFSET+high;
      onset=Math.max(onset,onsets[idx]);
      if (frames[idx]>=.20 && first===b) first=i;
    }
    if (first===b || onset<.35) continue;
    let held=0;
    for (; held<32 && path[b+held]===high; held++) {
      const idx=(b+held)*88+36-MIDI_OFFSET;
      if (held<10) lowSum+=frames[idx+low];
      if (held<28) highSum+=frames[idx+high];
    }
    if (held===32 && lowSum>=4.2 && highSum>=14) {
      path.fill(rest,a,first);
      path.fill(high,first,b);
    }
  }
  const notes = [];
  for (let start=0, end; start<count; start=end) {
    const k = path[start];
    end = start+1;
    while (end<count && path[end]===k) end++;
    if (k===rest || end-start<minFrames) continue;
    const midi = 36+k, at = i => i*88+midi-MIDI_OFFSET;
    let lo = start;
    for (let i=start+minFrames; i<=end; i++) {
      if (i!==end) {
        if (end-i<minFrames || i-lo<minFrames || onsets[at(i)]<.69) continue;
        let maxOn=0, valley=1, body=1;
        for (let j=i-3; j<=i+3; j++) maxOn=Math.max(maxOn,onsets[at(j)]);
        for (let j=i-6; j<i; j++) {
          valley=Math.min(valley,onsets[at(j)]);
          body=Math.min(body,frames[at(j)]);
        }
        const syllable = isolated && i-lo>=13 && end-i>=13 && onsets[at(i)]>=.74 && valley<.21;
        if (onsets[at(i)]<maxOn || valley>=.36 || (!syllable && body>=.36 &&
            Math.max(...rms.subarray(i,i+5))<=1.18*Math.min(...rms.subarray(i-6,i)))) continue;
      }
      let sum=0, peak=0, firstOn=0;
      for (let j=lo; j<i; j++) {
        sum+=frames[at(j)]; peak=Math.max(peak,frames[at(j)]);
        if (j-lo<4) firstOn=Math.max(firstOn,onsets[at(j)]);
      }
      const strength=sum/(i-lo);
      if (strength>=threshold && peak>=threshold+.06) {
        const startMs=Math.round(modelFrameToSec(lo)*10000)/10, endMs=Math.round(modelFrameToSec(i)*10000)/10;
        const last=notes.at(-1);
        if (last?.midi===midi && startMs>last.endMs && startMs-last.endMs<68 && firstOn<.52) last.endMs=endMs;
        else notes.push({midi,startMs,endMs,vel:Math.min(.94,.34+.60*strength)});
      }
      lo=i;
    }
  }
  return notes;
}

// Trace a single line through overlapping detections, including a rest state.
// States refer to observed notes. No pitch is synthesized to bridge a gap.
export function traceSongLead(notes, instrumental = false) {
  const hop = 25;
  const pool = notes.filter(n => (instrumental || (n.midi >= 36 && n.midi <= 91)) && n.endMs-n.startMs >= 55)
    .sort((a,b) => a.startMs-b.startMs);
  if (!pool.length) return [];
  // Follow the register of nearby attacks across rests. This prevents a
  // ringing bass from taking over between every pair of upper notes, while
  // still allowing a genuine low-register solo when the texture changes.
  const registerPenalty = new Map();
  let lo = 0, hi = 0;
  for (const n of pool) {
    while (pool[lo].startMs < n.startMs-950) lo++;
    while (hi < pool.length && pool[hi].startMs <= n.startMs+950) hi++;
    const pitches = pool.slice(lo,hi).filter(x => x.vel >= .43 && x.endMs-x.startMs >= 90)
      .map(x => x.midi).sort((a,b) => a-b);
    const top = pitches[Math.floor(.75*pitches.length)];
    registerPenalty.set(n, pitches.length < 3 ? 0 : Math.min(.85, Math.max(0,top-n.midi-5)*.094));
  }
  const buckets = [];
  for (const n of pool) {
    const first = Math.round(n.startMs / hop), end = Math.round(n.endMs / hop);
    for (let i = first; i < end; i++) (buckets[i] ??= []).push(n);
  }
  let prev = [{ note: null, score: 0 }];
  const history = [];
  for (let i = 0; i < buckets.length; i++) {
    const active = buckets[i] || [];
    const states = [null, ...active].map(note => {
      let score = -Infinity, from = 0;
      for (let j = 0; j < prev.length; j++) {
        const before = prev[j].note;
        let cost = 0;
        if (before !== note) {
          if (!before || !note) cost = .64;
          else {
            const step = Math.abs(note.midi-before.midi);
            cost = .25 + Math.min(1.6, step * .085);
            if (step === 12) cost += .46;
          }
          // Don't suddenly select the middle of a long backing note.
          if (note && i*hop - note.startMs > 70) cost += 1.3;
        }
        if (prev[j].score - cost > score) { score = prev[j].score - cost; from = j; }
      }
      if (note) {
        const register = Math.max(0, 49-note.midi, note.midi-83);
        const age = i*hop - note.startMs;
        const competition = active.some(n => n !== note && n.midi >= 49 && n.midi <= 83);
        const rangeCost = Math.min(competition ? .58 : .24, register*.048);
        const support = note.support || 0;
        score += note.sung ? 1.45 : (note.vel-.29)*1.55 + .32*support
          - (rangeCost + registerPenalty.get(note))*(1-support);
        if (!note.sung && competition) score -= Math.min(.35,Math.max(0,age-550)/2100);
        if (age < 40) score += .18;
        if (active.some(n => n !== note && n.midi > note.midi && n.vel >= note.vel-.14)) score -= .16;
        if (active.some(n => note.midi-n.midi === 12 && n.vel > note.vel+.18 && Math.abs(n.startMs-note.startMs)<42)) score -= .3;
      }
      return { note, score, from };
    });
    history.push(states);
    prev = states;
  }
  const path = new Array(history.length);
  let state = 0;
  for (let j = 1; j < prev.length; j++) if (prev[j].score > prev[state].score) state = j;
  for (let i = history.length-1; i >= 0; i--) {
    const cell = history[i][state];
    path[i] = cell.note;
    state = cell.from;
  }
  const result = [];
  for (let i = 0; i < path.length;) {
    const n = path[i];
    let end = i+1;
    while (end < path.length && path[end] === n) end++;
    if (n && end-i >= 2) {
      const startMs = Math.max(n.startMs, i*hop-12);
      const endMs = Math.min(n.endMs, end*hop+12);
      const last = result.at(-1);
      if (endMs-startMs >= 50 && (endMs-startMs >= 85 || n.vel >= .55)) {
        if (last) last.endMs = Math.min(last.endMs, startMs);
        result.push({ ...n, startMs, endMs });
      }
    }
    i = end;
  }
  return result;
}

// Cross-check body and onset confidence against waveform periodicity.
// Restrict repairs to weak upper-register passages. A loud bass under an
// already clear melody must not become a second melody candidate.
function supportMelody(mix, upper, period, dominant) {
  if (!upper?.length || !period?.length || !dominant?.length) return {mix, upper};
  const base=traceSongLead(mix,true);
  const trouble=new Uint8Array(upper.length);
  for(let k=1; k<base.length; k++) {
    const a=base[k-1], b=base[k];
    if (b.startMs-a.endMs<380 && Math.abs(b.midi-a.midi)<12) continue;
    trouble.fill(1,Math.max(0,Math.floor((a.startMs-1100)/frameMs)),Math.ceil((b.endMs+1100)/frameMs));
  }
  const strong=new Int32Array(upper.length+1);
  for (let i=0; i<upper.length; i++) strong[i+1]=strong[i]+(upper[i]%100>=45 ? 1 : 0);
  function weak(i) {
    const l=Math.max(0,i-125), r=Math.min(upper.length,i+125);
    return trouble[i] && strong[r]-strong[l] < .18*(r-l);
  }
  upper=upper.slice();
  const notes=mix.map((n,k)=>{
    const i=Math.round(n.startMs/frameMs);
    if (!weak(i)) return {...n};
    const end=Math.min(Math.round(n.endMs/frameMs),i+16);
    let stable=0;
    for (let j=i; j<end; j++) if (Math.abs(period[j]-n.midi*10)<=6) stable++;
    if (stable<4) return {...n};
    // Only challenge a competing upper voice when it looks like an octave
    // duplicate or the measured attacks form a low-register phrase.
    const near=mix.slice(Math.max(0,k-10),k+11).filter(p=>Math.abs(p.startMs-n.startMs)<900);
    const competing=near.filter(p=>p.midi>=n.midi+7 && p.vel>=.55);
    const octave=competing.some(p=>p.midi===n.midi+12 && Math.abs(p.startMs-n.startMs)<60);
    const supported=competing.length<2 || (stable>=(end-i)*.60 && (octave || competing.length<=near.length*.3));
    return supported ? {...n,support:1} : {...n};
  });
  let cursor=0, last=-Infinity;
  for (let i=3; i+10<dominant.length; i++) {
    if (!weak(i)) continue;
    const v=dominant[i], midi=Math.floor(v/10000), onset=v%100;
    if (upper[i]%100<42) upper[i]=0;
    if (onset<58 || onset<dominant[i-1]%100 || onset<=dominant[i+1]%100) continue;
    let stable=0, peak=0;
    for (let j=i; j<i+10; j++) {
      if (Math.floor(dominant[j]/10000)!==midi) continue;
      peak=Math.max(peak,Math.floor(dominant[j]/100)%100);
      if (Math.abs(period[j]-10*midi)<=6) stable++;
    }
    if (stable<4 || peak<30) continue;
    const startMs=i*frameMs;
    if (startMs-last<90) continue;
    while (cursor<mix.length && mix[cursor].startMs<startMs-85) cursor++;
    if (mix[cursor]?.startMs<=startMs+85) continue;
    const previous=notes[cursor-1];
    if (!previous || previous.midi!==midi) continue;
    previous.support=1;
    previous.endMs=Math.min(previous.endMs,startMs);
    let end=i+6;
    while (end<i+20 && end<dominant.length && Math.abs(period[end]-10*midi)<=7) end++;
    notes.push({midi,startMs,endMs:end*frameMs,vel:.62,support:1});
    last=startMs;
  }
  return {mix:notes.sort((a,b)=>a.startMs-b.startMs),upper};
}

// Recover sustained upper peaks near jumps and short holes in the decoded line.

function recoverInstrumentalLine(mix, upper) {
  if (!upper?.length || !mix.length) return mix;
  const peaks=[];
  for (let i=0; i<upper.length;) {
    const midi=Math.floor(upper[i]/100);
    let j=i, strength=0;
    while (j<upper.length && Math.floor(upper[j]/100)===midi) strength+=upper[j++]%100;
    const avg=strength/(j-i);
    if (j-i>=6 && avg>=21) {
      const prev=peaks.at(-1), startMs=i*frameMs, endMs=j*frameMs;
      if (prev?.midi===midi && startMs-prev.endMs<100) prev.endMs=endMs;
      else peaks.push({midi,startMs,endMs,vel:Math.min(.83,.52+avg*.006)});
    }
    i=j;
  }
  const unstable = new Uint8Array(upper.length);
  const base = traceSongLead(mix,true);
  for (let i=1; i<base.length; i++) {
    const a=base[i-1], b=base[i];
    const gap=b.startMs-a.endMs;
    if (gap>=180 && gap<=650 && Math.abs(a.midi-b.midi)<=7) {
      for (let j=Math.round(a.endMs/frameMs); j<Math.round(b.startMs/frameMs); j++) {
        if (Math.abs(Math.floor(upper[j]/100)-a.midi)<=7) unstable[j]=1;
      }
    }
    if (Math.abs(a.midi-b.midi)<11 || b.startMs-a.endMs>480) continue;
    unstable.fill(1,Math.max(0,Math.floor((a.startMs-700)/frameMs)),Math.ceil((b.endMs+700)/frameMs));
  }
  const extra=peaks.filter(n=>unstable[Math.round(n.startMs/frameMs)]);
  if (!extra.length) return mix;
  const kept=[];
  let cursor=0;
  for (const n of mix) {
    while (cursor<extra.length && extra[cursor].endMs<n.startMs-340) cursor++;
    let high=0, duplicate=false;
    for (let j=cursor; j<extra.length && extra[j].startMs<n.endMs+340; j++) {
      const p=extra[j];
      if (p.midi===n.midi && p.startMs<n.endMs && p.endMs>n.startMs) duplicate=true;
      if (p.midi>=n.midi+11) high+=Math.min(300,p.endMs-p.startMs);
    }
    if (n.support>.55 || (!duplicate && high<220)) kept.push(n);
  }
  return [...kept,...extra].sort((a,b)=>a.startMs-b.startMs);
}

// A loud bass can hide a quieter riff during a vocal break. Collect stable
// mid-register peaks before chord pruning, allowing two frames of jitter.
function instrumentalPhrases(mix, upper) {
  const peaks=[];
  for (let i=0; i<upper.length; i++) {
    if (upper[i]%100<20) continue;
    const midi=Math.floor(upper[i]/100);
    let last=i, count=1, sum=upper[i]%100;
    for (let j=i+1; j<upper.length && j-last<=3; j++) {
      if (Math.floor(upper[j]/100)!==midi || upper[j]%100<16) continue;
      last=j;
      count++;
      sum+=upper[j]%100;
    }
    if (count<8 || sum/count<21) continue;
    const prev=peaks.at(-1), startMs=i*frameMs, endMs=(last+1)*frameMs;
    if (prev?.midi===midi && startMs-prev.endMs<95) prev.endMs=endMs;
    else peaks.push({midi,startMs,endMs,vel:Math.min(.85,.42+.007*sum/count),support:1});
    i=last;
  }
  let cursor=0;
  const kept=[];
  for (const n of mix) {
    while (cursor<peaks.length && peaks[cursor].endMs<n.startMs-420) cursor++;
    let nearby=0, matched=false;
    for (let j=cursor; j<peaks.length && peaks[j].startMs<n.endMs+420; j++) {
      const p=peaks[j];
      if (p.midi===n.midi && p.startMs<n.endMs && p.endMs>n.startMs) {
        // A long posterior can span several distinct attacks. Prefer the
        // decoded notes in that case so repetitions stay separate.
        (p.attacks??=[]).push(n);
        matched=true;
        break;
      }
      if (p.midi-n.midi>=10) nearby+=p.endMs-p.startMs;
    }
    if (!matched && (n.midi>=52 || nearby<160)) kept.push(n);
  }
  const extra=peaks.filter((p,i)=>{
    if (p.attacks) {
      const attacks=p.attacks.map(n=>({...n,support:1}));
      attacks[0].startMs=Math.min(p.startMs,attacks[0].startMs);
      attacks.at(-1).endMs=Math.max(p.endMs,attacks.at(-1).endMs);
      kept.push(...attacks);
      return false;
    }
    const a=peaks[i-1], b=peaks[i+1];
    return !(a && b && Math.abs(a.midi-b.midi)<=3 && Math.abs(p.midi-a.midi)>=10 &&
      b.startMs-a.endMs<450);
  });
  return kept.concat(extra).sort((a,b)=>a.startMs-b.startMs);
}

// One path through the whole song. Give actual vocal attacks priority, but
// allow the next instrument to pick up the phrase inside even a short gap.
function smartMelody(lead, mix, upper, singing) {
  const candidates = lead.map(n => ({ ...n, sung: true }));
  let cursor = 0;
  const instruments=singing && upper?.length ? instrumentalPhrases(mix,upper) : recoverInstrumentalLine(mix,upper);
  for (const n of instruments) {
    while (cursor < lead.length && lead[cursor].endMs <= n.startMs) cursor++;
    const before = lead[cursor-1], next = lead[cursor];
    if (next && n.startMs >= next.startMs - 45) continue;
    if (singing && before && next && next.startMs-before.endMs<850) continue;
    if (next && next.midi === n.midi && next.startMs-n.startMs < 180 && n.endMs > next.startMs+45) {
      // Two estimates of the same held note can have different attack times.
      candidates[cursor].startMs = Math.min(candidates[cursor].startMs, n.startMs);
      continue;
    }
    const endMs = Math.min(n.endMs, next?.startMs ?? Infinity);
    if (endMs-n.startMs < 58) continue;
    // Do not insert a bass strike or a short echo into a singer's breath.
    if (before && next && next.startMs-before.endMs < 520) {
      if (next.startMs-before.endMs < 300) continue;
      const distance = Math.min(Math.abs(n.midi-before.midi), Math.abs(n.midi-next.midi));
      if (distance > 7 || n.vel < .46 || endMs-n.startMs < 85) continue;
    }
    candidates.push({ ...n, endMs });
  }
  const line = traceSongLead(candidates, true).filter(n=>n.endMs-n.startMs>=55);
  for (let i=0; i<line.length; i++) {
    const n = line[i], next = line[i+1];
    // A brief harmonic often wins over the fundamental in a loud band.
    // Fold it only if the surrounding phrase supports the lower octave.
    if (upper && !n.sung && n.midi>=81 && n.endMs-n.startMs<460) {
      const near=line.slice(Math.max(0,i-5),i+6).filter(p=>Math.abs(p.startMs-n.startMs)<1300);
      if (near.some(p=>p.midi===n.midi-12) && near.filter(p=>p.midi<=n.midi-7).length>=3) n.midi-=12;
    }
    // Round off short detector dropouts without bridging a phrase rest.
    if (next && n.midi !== next.midi) {
      const connected=singing && !n.sung && !next.sung && Math.abs(n.midi-next.midi)<=7;
      if (next.startMs-n.endMs < (connected ? 165 : 88)) n.endMs = next.startMs;
    }
    n.vel = Math.min(.95, .21+.81*n.vel);
  }
  return line;
}

// In a full mix a second harmonic can be decoded as a separate key even
// when the fundamental and its octave share the same attack and decay.
export function cleanHarmony(notes, preset = 'balanced', fullScore = false) {
  if (preset === 'detailed') return notes;
  const clean = preset === 'clean';
  let left = 0;
  return notes.filter(n => {
    const duration = n.endMs-n.startMs;
    const short = duration < (clean ? 195 : 150) && n.vel < .7;
    if (!short && (!fullScore || duration > 360 || n.vel >= .75)) return true;
    while (notes[left].startMs < n.startMs-62) left++;
    let louder = 0, peak = 0, harmonic = false;
    let lower = null, upper = null;
    for (let j=left; j<notes.length && notes[j].startMs<=n.startMs+62; j++) {
      const m = notes[j];
      if (m === n || m.vel <= n.vel) continue;
      if (fullScore && Math.abs(m.startMs-n.startMs) <= 38 && m.endMs >= n.endMs-90) {
        if (m.midi === n.midi-12) lower = m;
        if (m.midi === n.midi+12) upper = m;
      }
      peak = Math.max(peak,m.vel);
      if (m.vel > n.vel+.06) louder++;
      if ([12,19,24].includes(n.midi-m.midi) && m.vel > n.vel+.12) harmonic = true;
    }
    if (lower && upper && Math.min(lower.vel,upper.vel) > n.vel+.055) return false;
    if (lower && n.vel < .64 && lower.vel > n.vel+.16 && duration <= 270) return false;
    if (!short) return true;
    if (harmonic || (louder >= 2 && peak-n.vel > (clean ? .1 : .15))) return false;
    return !louder || duration >= (clean ? 115 : 90) || peak-n.vel < .1;
  });
}

// Match _pitch_guide in the local engine. An independent period estimate
// distinguishes a sung note from the octave and fifth of a loud harmonic.
export async function pitchGuide(samples, signal) {
  const result = [], x = new Float64Array(256), r = new Float64Array(82);
  for (let i=0; i<=samples.length; i+=FFT_HOP) {
    if (i%(512*FFT_HOP)===0) {
      if (signal?.aborted) throw new DOMException('已取消音频转谱','AbortError');
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    let mean=0, power=0;
    for (let j=0, k=i-512; j<256; j++, k+=4) {
      mean += x[j]=((samples[k]||0)+(samples[k+1]||0)+(samples[k+2]||0)+(samples[k+3]||0))*.25;
    }
    for (let j=0; j<256; j++) { x[j]-=mean/256; power+=x[j]*x[j]; }
    let denom=power*2, peak=.56;
    for (let lag=1; lag<=81; lag++) {
      denom -= x[lag-1]**2+x[256-lag]**2;
      if (lag<6) continue;
      let sum=0;
      for (let j=lag; j<256; j++) sum+=x[j]*x[j-lag];
      r[lag]=2*sum/Math.max(1e-10,denom);
      if (lag>=8 && r[lag-1]>r[lag-2] && r[lag-1]>=r[lag]) peak=Math.max(peak,.9*r[lag-1]);
    }
    let pitch=0;
    for (let k=7; k<=80; k++) {
      if (r[k]<peak || r[k]<=r[k-1] || r[k]<r[k+1]) continue;
      const period=k+.5*(r[k+1]-r[k-1])/Math.max(1e-9,2*r[k]-r[k-1]-r[k+1]);
      pitch=Math.round(10*(69+12*Math.log2(AUDIO_SAMPLE_RATE/4/440/period)));
      break;
    }
    result.push(pitch,Math.round(10*Math.log10(Math.max(1e-10,power/256))));
  }
  return result;
}

const frameMs = 1000*FFT_HOP/AUDIO_SAMPLE_RATE;

// Only quantize when attacks throughout the recording agree on a pulse.
// Use subdivisions too, so a syncopated bass need not hit every downbeat.
function songPulse(notes) {
  if (notes.length<40 || notes.at(-1).startMs-notes[0].startMs<8000) return null;
  const times = notes.map(n=>n.startMs*Math.PI/30000);
  function phase(freq) {
    let x=0,y=0;
    for (const t of times) { x+=Math.cos(t*freq); y+=Math.sin(t*freq); }
    return {strength:Math.hypot(x,y)/times.length, angle:Math.atan2(y,x)};
  }
  let best=0, bpm=0;
  for (let i=76; i<=168; i++) {
    const value = phase(2*i).strength + phase(4*i).strength + .35*phase(i).strength;
    if (value>best) { best=value; bpm=i; }
  }
  if (best<.44) return null;
  const step=15000/bpm, p=phase(4*bpm), eighth=phase(2*bpm);
  let origin=step*p.angle/(2*Math.PI);
  if (Math.cos(eighth.angle-Math.PI*origin/step)<0) origin+=step;
  const index=ms=>Math.round((ms-origin)/step);
  const time=i=>Math.max(0,Math.round(origin+step*i));
  return {bpm,step,index,time};
}

// Gather several cycles of evidence per syllable. Octave-equivalent
// measurements vote together, then select a register along the whole phrase.
function refineSinging(lead, guide, pulse) {
  if (!guide?.length || !lead.length) return lead;
  const line=[];
  for (const n of lead) {
    const duration=n.endMs-n.startMs;
    const parts=Math.max(1,Math.round(duration/(pulse?.step || 135)));
    let last=null;
    for (let j=0; j<parts; j++) {
      const a=n.startMs+duration*j/parts, b=n.startMs+duration*(j+1)/parts;
      const votes=new Float32Array(12);
      let count=0, level=-100, valley=0;
      for (let f=Math.round(a/frameMs); f<Math.round(b/frameMs) && 2*f<guide.length; f++) {
        const pitchMidi=guide[2*f]/10, db=guide[2*f+1];
        level=Math.max(level,db);
        if (f*frameMs<a+38) valley=Math.min(valley,db);
        if (!pitchMidi || db< -49) continue;
        const pitch=Math.round(pitchMidi);
        votes[pitch%12]+=1-Math.abs(pitch-pitchMidi)*.6;
        count++;
      }
      const peak=Math.max(...votes), pc=votes.indexOf(peak);
      let midi=n.midi;
      if (peak>=3 && peak>=count*.53 && votes[midi%12]<peak*.55) {
        midi+=(pc-midi%12+18)%12-6;
      }
      const repeat=last && a-last.startMs>140 && level-valley>=9 && last.level-valley>=7;
      if (last && last.midi===midi && !repeat) {
        last.endMs=b; last.level=level;
      } else {
        last={midi,startMs:a,endMs:b,vel:n.vel,level};
        line.push(last);
      }
    }
  }
  const states=[];
  for (let i=0; i<line.length; i++) {
    const n=line[i], prev=line[i-1];
    const local=line.slice(Math.max(0,i-7),i+8).filter(m=>Math.abs(m.startMs-n.startMs)<2300)
      .map(m=>m.midi).sort((a,b)=>a-b);
    const center=local[local.length>>1];
    states.push([-12,0,12].map(delta=>{
      const midi=n.midi+delta;
      let cost=0, from=1;
      if (prev) {
        cost=Infinity;
        for (const [j,p] of states[i-1].entries()) {
          const distance=Math.abs(midi-p.midi);
          const penalty=n.startMs-prev.endMs>370 ? 0 : Math.max(0,distance-4)*.46+distance*.055;
          if (p.cost+penalty<cost) {cost=p.cost+penalty; from=j;}
        }
      }
      cost+=Math.max(0,Math.abs(midi-center)-5)*.29+(delta ? 2.1 : 0);
      return {midi,cost,from};
    }));
  }
  let k=states.at(-1).map(s=>s.cost).indexOf(Math.min(...states.at(-1).map(s=>s.cost)));
  for (let i=line.length-1; i>=0; i--) {
    const state=states[i][k];
    line[i].midi=state.midi; k=state.from;
    delete line[i].level;
  }
  // Avoid turning a short scoop into a separate struck piano key.
  const result=[];
  for (const n of line) {
    const last=result.at(-1);
    if (last && n.startMs-last.endMs<28 && Math.abs(n.midi-last.midi)===1 &&
        last.endMs-last.startMs<136 && n.endMs-n.startMs>155 && last.vel<=n.vel+.035) {
      last.endMs=n.endMs;
      last.midi=n.midi;
      last.vel=n.vel;
    } else result.push(n);
  }
  return result;
}

// GAME already segments syllables. Only join a rapid repeated key if the
// waveform stays voiced at that pitch without a dip across the boundary.
function joinSustainedNotes(lead, guide) {
  if (!guide?.length) return lead;
  const line=[];
  for (const n of lead) {
    const prev=line.at(-1);
    if (prev?.midi===n.midi && n.startMs-prev.endMs<=20 &&
        Math.min(prev.endMs-prev.startMs,n.endMs-n.startMs)<165) {
      const center=Math.round(n.startMs/frameMs);
      let stable=0, low=0, high=-100;
      for (let i=center-5; i<=center+5; i++) {
        if (Math.abs(guide[2*i]-10*n.midi)<=7) stable++;
        low=Math.min(low,guide[2*i+1]);
        high=Math.max(high,guide[2*i+1]);
      }
      if (stable>=8 && high-low<9) {
        prev.endMs=n.endMs;
        continue;
      }
    }
    line.push({...n});
  }
  return line;
}

function pianoParts(lead, backing, upper, pulse, split) {
  const {time,index,step}=pulse;
  const melody=[], bass=[], chords=[];
  const notes=backing.filter(n=>n.midi>=25 && n.midi<=88);
  const lows=notes.filter(n=>n.midi<48);
  const make=(midi,i,length,vel)=>({midi,startMs:time(i),endMs:time(i+length),vel});
  const high=lead.map(n=>n.midi).sort((a,b)=>a-b);
  const lift=high.length && high[high.length>>1]<65 ? 12 : 0;
  for (const n of lead) {
    const i=index(n.startMs), end=Math.max(i+1,index(n.endMs));
    const prev=melody.at(-1);
    const note=make(n.midi+lift,i,end-i-.06,Math.min(.95,.25+.86*n.vel+(i%2===0 ? .065 : 0)));
    if (prev && prev.startMs===note.startMs) {
      if (prev.vel>note.vel) continue;
      melody.pop();
    }
    if (melody.length) melody.at(-1).endMs=Math.min(melody.at(-1).endMs,note.startMs);
    melody.push(note);
  }

  // Find which of the two eighths starts the beat from low note attacks.
  const phase=[0,0,0,0];
  for (const n of lows) phase[(index(n.startMs)+4)%4]+=n.vel*Math.min(400,n.endMs-n.startMs);
  const first=phase[0]>=phase[2] ? 0 : 2;
  const limit=index(Math.max(notes.at(-1)?.endMs||0,lead.at(-1)?.endMs||0));
  let cursor=0, previous=null, run=0, vocal=0, harmony=0;
  const rhythm=[];
  for (let i=first; !split && i<=limit; i+=4) {
    while (cursor<lows.length && lows[cursor].endMs<time(i)-step) cursor++;
    const weights=new Map();
    for (let j=cursor; j<lows.length && lows[j].startMs<time(i+5); j++) {
      const n=lows[j], start=index(n.startMs);
      const root=n.midi<29 ? n.midi+12 : n.midi>=41 ? n.midi-12 : n.midi;
      const dur=Math.min(4,(n.endMs-n.startMs)/step);
      const w=n.vel*dur*(n.midi>=41 ? .58 : 1)*(start===i ? 1.55 : start>=i+4 ? .26 : start<i ? .66 : 1);
      weights.set(root,(weights.get(root)||0)+w);
    }
    const root=[...weights].sort((a,b)=>b[1]-a[1])[0]?.[0];
    rhythm.push({i,root});
  }
  for (const [j,beat] of rhythm.entries()) {
    const i=beat.i;
    let root=beat.root;
    if (previous && rhythm[j+1]?.root===previous) root=previous;
    if (!root) { previous=null; continue; }
    run=root===previous ? run+1 : 0;
    previous=root;
    const anchor=root+12;
    // Use a third only when it is present in this passage. Keep open
    // fifths for ambiguous major/minor chords and vary the accompaniment.
    while (harmony<notes.length && notes[harmony].startMs<time(i-3)) harmony++;
    let third=0;
    for (let k=harmony; k<notes.length && notes[k].startMs<time(i+5); k++) {
      const diff=(notes[k].midi-root+24)%12;
      if (notes[k].midi>=45 && (diff===3 || diff===4)) third=diff;
    }
    const quiet=run>=4;
    const accent=quiet ? .39 : run ? .53 : .66;
    bass.push(make(root,i,run%2 ? 1.55 : 2.65,accent));
    if (!run) chords.push(make(anchor,i,1.85,.49));
    if (run%4===2 || quiet) {
      chords.push(make(anchor,i+1,2.4,.4),make(anchor+7,i+2,1.7,.46),
        make(anchor+12,i+3,.94,.41));
    } else {
      chords.push(make(anchor+7,i+2,1.55,.44),make(anchor+12,i+2,1.62,.5));
      if (third) chords.push(make(anchor+third,i+2,1.5,.38));
      if (run%2 && rhythm[j+1]?.root) bass.push(make(root+7,i+3,.86,.4));
    }
  }
  // Exposed instrumental riffs may be too weak for full chord decoding.
  // Require sustained activation, not an isolated high-frequency peak.
  const fills=[];
  for (let i=0; i<=limit; i++) {
    while (vocal<melody.length && melody[vocal].endMs<=time(i)) vocal++;
    if (melody[vocal]?.startMs<time(i+1) ||
        (vocal && melody[vocal] && melody[vocal].startMs-melody[vocal-1].endMs<820)) continue;
    const bins=new Map();
    for (let f=Math.round(time(i)/frameMs); f<Math.round(time(i+1)/frameMs); f++) {
      const v=upper[f]||0, m=Math.floor(v/100);
      if (v%100>=20) bins.set(m,(bins.get(m)||0)+(v%100));
    }
    const top=[...bins].sort((a,b)=>b[1]-a[1])[0];
    if (!top || top[1]<step/frameMs*13) continue;
    const m=top[0]+(top[0]<65 ? 12 : 0);
    const prev=fills.at(-1);
    if (prev?.midi===m && time(i)-prev.endMs<step*.5) prev.endMs=time(i+.93);
    else fills.push(make(m,i,.93,Math.min(.82,.55+.00065*top[1])));
  }
  if (split) {
    // Retain detected pitches on separate tracks, without the generated
    // left hand. Do not play a recovered instrumental attack twice.
    let pos=0;
    for (const n of backing) {
      while (pos<fills.length && fills[pos].endMs<n.startMs-55) pos++;
      if (n.midi>=54 && fills[pos]?.startMs<n.endMs && (fills[pos].midi-n.midi)%12===0) continue;
      const low=n.midi<48;
      (low ? bass : chords).push({...n,vel:Math.min(low ? .57 : .5,n.vel*(low ? .89 : .8))});
    }
  }
  return { melody, bass, chords, fills };
}


// Additional band passes may reveal a quieter part, but cannot displace a
// measured key or double an existing attack. Keep the bass register sparse.
function mergeBackingLayers(notes, candidates, preset) {
  if (!candidates?.length || preset==='clean') return notes;
  const byPitch=Array.from({length:128},()=>[]);
  for (const n of notes) byPitch[n.midi].push(n);
  const result=notes.slice();
  const detailed=preset==='detailed';
  for (const n of [...candidates].sort((a,b)=>b.vel-a.vel)) {
    if (n.endMs-n.startMs<(detailed ? 75 : 95) || n.vel<(detailed ? .46 : .51)) continue;
    const radius=n.midi<48 ? 4 : 1;
    let conflict=false;
    for (let k=n.midi-radius; k<=n.midi+radius && !conflict; k++) {
      conflict=byPitch[k].some(p=>p.startMs<n.endMs+48 && p.endMs>n.startMs-48);
    }
    if (conflict) continue;
    byPitch[n.midi].push(n);
    result.push({...n,vel:n.vel*.81});
  }
  return result.sort((a,b)=>a.startMs-b.startMs || a.midi-b.midi);
}

function backingDrums(drums) {
  // An acoustic guitar can light up both the kick and the hi-hat bands.
  // Look for a recurring snare transient before accepting a kit.
  if (drums.filter(n=>n.midi===38).length<3) return [];
  const hats=drums.filter(n=>n.midi===42);
  let j=0;
  return drums.map(n=>{
    while (j<hats.length && hats[j].startMs<n.startMs-35) j++;
    const cymbal=n.midi===38 && hats[j]?.startMs<=n.startMs+35;
    const level=n.midi===36 ? .85 : n.midi===42 ? .52 : cymbal ? .43 : .65;
    return {...n,vel:n.vel*level};
  });
}

export function centerSignal(mid, side) {
  let ss=0, mm=0, sm=0;
  for(let i=0; i<mid.length; i++) {
    ss+=side[i]*side[i]; mm+=mid[i]*mid[i]; sm+=mid[i]*side[i];
  }
  if (ss<Math.max(1e-8,.001*mm) || ss>.32*mm) return null;
  const ratio=sm*sm/(ss*mm), gain=sm/ss;
  if (ratio<.11 || ratio>.78 || Math.abs(gain)>12) return null;
  return mid.map((v,i)=>v-gain*side[i]);
}

// A clean centre line is useful evidence even below the accompaniment.
// Require sustained coverage and little chord overlap after overtone removal.
function centerLine(notes, original, durationSec) {
  if (!notes || notes.length<8 || !durationSec) return original;
  const line=[];
  let overlap=0, sounding=0;
  for (const n of notes.slice().sort((a,b)=>a.startMs-b.startMs || a.midi-b.midi)) {
    if (n.endMs-n.startMs<55) continue;
    const prev=line.at(-1);
    if (prev && n.startMs-prev.startMs<42) {
      const octave=Math.abs(n.midi-prev.midi)===12;
      if (!octave) overlap+=Math.min(n.endMs,prev.endMs)-n.startMs;
      const bonus = octave && n.midi>prev.midi ? .045 : 0;
      if (n.vel>prev.vel+bonus) line[line.length-1]={...n};
      continue;
    }
    if (prev && prev.endMs>n.startMs) {
      overlap+=Math.min(n.endMs,prev.endMs)-n.startMs;
      prev.endMs=n.startMs;
    }
    line.push({...n});
  }
  for(const n of line) sounding+=n.endMs-n.startMs;
  if(sounding<durationSec*575 || overlap>sounding*.22 || line.length<original.length*.74) return original;
  const median=line.map(n=>n.midi).sort((a,b)=>a-b)[line.length>>1];
  if (median<43) return original;
  // Keep the mix in genuine gaps, including intros where the centre is silent.
  const merged=line.slice();
  let i=0;
  for (const n of original) {
    while(i<line.length && line[i].endMs<=n.startMs) i++;
    if ((line[i]?.startMs ?? durationSec*1000)-(line[i-1]?.endMs ?? 0)>650 &&
        n.endMs<=(line[i]?.startMs ?? Infinity)) merged.push(n);
  }
  return merged.sort((a,b)=>a.startMs-b.startMs);
}

// Assign complete attacks to editable parts without moving the notes onto a grid.
// These are musical roles, not instrument classifications.
export function accompanimentParts(notes) {
  const bass=[],chords=[],picked=[];
  for(let i=0;i<notes.length;) {
    let j=i+1;
    while(j<notes.length && notes[j].startMs-notes[i].startMs<=48) j++;
    const upper=notes.slice(i,j).filter(n=>n.midi>=48);
    for(let k=i;k<j;k++) {
      const n=notes[k];
      const bucket=n.midi<48?bass:upper.length>1?chords:picked;
      bucket.push(n);
    }
    i=j;
  }
  return {bass,chords,picked};
}

// Retain measured small bends only around a stable, voiced pitch.
// No synthetic vibrato is inserted into an uncertain or unvoiced frame.
function pitchExpression(n,guide) {
  if(!guide?.length || n.endMs-n.startMs<140) return n;
  const points=[];
  for(let t=0;t<n.endMs-n.startMs-15;t+=35){
    const i=Math.round((n.startMs+t)/frameMs)*2;
    const cents=(guide[i]-n.midi*10)*10;
    if(guide[i+1]>-47 && Math.abs(cents)<=115)points.push([t,cents]);
  }
  if(points.length<4 || points.length*35<.62*(n.endMs-n.startMs))return n;
  const center=points.map(p=>p[1]).sort((a,b)=>a-b)[points.length>>1];
  if(Math.abs(center)>50)return n;
  const bend=points.map(([t,v])=>[t,Math.max(-80,Math.min(80,v-center))]);
  return bend.some(p=>Math.abs(p[1])>=20)?{...n,bend}:n;
}

export function songTracks(lead, other, mode, inst, drums = [], preset = 'balanced', guides = {}) {
  const singing = guides.singingModel==='GAME' || guides.meta?.separator?.includes('GAME');
  if (singing && lead.length>=32) {
    // Discard isolated out-of-range stem leakage far from a sung phrase.
    const sorted=lead.map(n=>n.midi).sort((a,b)=>a-b);
    const low=sorted[Math.floor(.1*sorted.length)]-7, high=sorted[Math.floor(.9*sorted.length)]+7;
    lead=lead.filter((n,i)=> (n.midi>=low && n.midi<=high) ||
      (i && n.startMs-lead[i-1].endMs<700) ||
      (i+1<lead.length && lead[i+1].startMs-n.endMs<700));
  }
  const faithful = mode==='backing' || mode==='original';
  const piano = inst==='piano' && ['arrange','split'].includes(mode);
  if (faithful) other=mergeBackingLayers(other,guides.backingCandidates,preset);
  const pulse = piano ? songPulse([...lead,...other].sort((a,b)=>a.startMs-b.startMs)) : null;
  lead = singing ? joinSustainedNotes(lead,guides.pitchGuide) : refineSinging(lead,guides.pitchGuide,pulse);
  if(!faithful && guides.pitchGuide?.length)lead=lead.map(n=>pitchExpression(n,guides.pitchGuide));
  const specs = [];
  const program = { piano: 0, harp: 46, violin: 40, dizi: 73, guitar: 29, guzheng: 107, horn: 60 }[inst] ?? 0;
  const add = (name, notes) => {
    if (notes.length) specs.push({ name, notes, program, suggestedInstrument: inst });
  };
  if (mode === 'smart') {
    const {mix,upper}=singing ? {mix:other,upper:guides.upperGuide}
      : supportMelody(other,guides.upperGuide,guides.periodGuide,guides.dominantGuide);
    const line=smartMelody(lead,mix,upper,singing);
    add('主旋律',centerLine(guides.centerNotes,line,guides.meta?.durationSec ?? guides.durationSec));
  } else if (mode === 'lead') {
    // No original recording to synchronize in this mode. Avoid waiting
    // through a long, silent instrumental introduction on playback.
    const offset = lead[0]?.startMs>2000 ? lead[0].startMs-300 : 0;
    guides.leadOffsetMs=offset;
    add('歌唱旋律', offset ? lead.map(n=>({...n,startMs:n.startMs-offset,endMs:n.endMs-offset})) : lead);
  } else {
    let cursor = 0;
    const backing = cleanHarmony(other, preset).filter(n => {
      if (n.endMs-n.startMs < 80 && n.vel < .62) return false;
      while (cursor < lead.length && lead[cursor].endMs < n.startMs-30) cursor++;
      for (let j = cursor; j < lead.length && lead[j].startMs < n.endMs; j++) {
        const v = lead[j];
        const distance = n.midi-v.midi;
        const overlap = Math.min(n.endMs, v.endMs) - Math.max(n.startMs, v.startMs);
        if (distance === 0 && (Math.abs(n.startMs-v.startMs) < 75 ||
            overlap >= .70 * (n.endMs-n.startMs)) && n.vel <= v.vel+.08) return false;
        if ((distance === 12 || distance === 19) && Math.abs(n.startMs-v.startMs) < 42 &&
            n.vel < v.vel-.12 && n.endMs-n.startMs < 190) return false;
      }
      return true;
    });
    if (faithful) {
      // Both accompaniment modes play the same score. Only the vocal
      // recording differs. Never replace rests or syncopation with a pattern.
      const measured=backing.map(n=>({...n,vel:Math.min(.96,n.vel*(n.midi<48 ? 1.02 : 1.14))}));
      const {bass,chords,picked}=accompanimentParts(measured);
      if(measured.length>=32 && bass.length>=4 && picked.length+chords.length>=8) {
        add('和弦',chords);
        add('分解伴奏',picked);
        add('低音',bass);
      } else add('伴奏',measured);
      const hits=backingDrums(drums);
      if (hits.length) specs.push({name:'鼓组',notes:hits,isDrum:true,suggestedInstrument:'drums'});
    } else if (piano && pulse && guides.upperGuide && lead.length>=12 && backing.filter(n=>n.midi<48).length>=12) {
      const {melody, bass, chords, fills}=pianoParts(lead,backing,guides.upperGuide,pulse,mode==='split');
      const sorted=notes=>notes.sort((a,b)=>a.startMs-b.startMs);
      add('主旋律',sorted([...melody,...fills]));
      add('伴奏',sorted(chords));
      add('低音',bass);
      if (mode==='split' && drums.length) specs.push({name:'鼓组', notes:drums.map(n=>({...n,vel:n.vel*.54})), isDrum:true, suggestedInstrument:'drums'});
      guides.bpm=pulse.bpm;
    } else if (mode === 'arrange') {
      if (lead.length) add('主旋律',lead);
      add('伴奏',backing);
    } else if (mode === 'split') {
      add('主旋律', lead);
      add('伴奏', backing.filter(n => n.midi >= 48));
      add('低音', backing.filter(n => n.midi < 48));
      if (drums.length) specs.push({name: '鼓组', notes: drums, isDrum: true, suggestedInstrument: 'drums'});
    }
  }
  if (!specs.length) throw new Error('没有提取到可靠的目标声部，请换用更清晰的片段或完整乐谱识别');
  return specs;
}

function finalizeSong(specs, meta, mode, method, voiceBlob = null) {
  const result = buildParsedMidiFromTrackSpecs(specs, meta);
  const durationSec = mode==='lead' ? result.notes.at(-1).endMs/1000 : meta.durationSec;
  Object.assign(result.meta, { songMode: mode, songMethod: method, durationSec, leadOffsetMs: meta.leadOffsetMs || 0 });
  if (voiceBlob) result.meta.voiceBlob = voiceBlob;
  return result;
}

// One local WAV blob per original-vocal import. Blob storage avoids retaining
// decoded PCM or a base64 copy for every entry in the IndexedDB library.
function vocalWav(pcm, rate = AUDIO_SAMPLE_RATE) {
  const bytes = new Uint8Array(44);
  const dv = new DataView(bytes.buffer);
  function tag(at, s) { for (let i = 0; i < s.length; i++) bytes[at+i] = s.charCodeAt(i); }
  tag(0, 'RIFF'); tag(8, 'WAVEfmt '); tag(36, 'data');
  for (const [i, v] of [[4, pcm.byteLength+36], [16,16], [24,rate],
      [28,rate*2], [40,pcm.byteLength]]) dv.setUint32(i,v,true);
  for (const [i, v] of [[20,1], [22,1], [32,2], [34,16]]) dv.setUint16(i,v,true);
  return new Blob([bytes, pcm], {type: 'audio/wav'});
}

// Pack mid and side in one complex FFT. The inverse uses only the estimated
// center spectrum. Keep the original for timing and the complementary mask.
export async function browserForeground(mid, side, signal, onProgress) {
  const size = 2048, hop = 512, half = size/2;
  const [re, im, win, cos, sin, bed] = Array.from({length:6}, () => new Float32Array(size));
  const rev = new Uint16Array(size);
  for (let i=0; i<size; i++) {
    rev[i] = (rev[i>>1] >> 1) | ((i&1)<<10);
    cos[i] = Math.cos(2*Math.PI*i/size);
    sin[i] = Math.sin(2*Math.PI*i/size);
    win[i] = .5-.5*cos[i];
  }
  function fft(direction) {
    for (let span=1; span<size; span*=2) {
      const step = size/(2*span);
      for (let base=0; base<size; base+=span*2) {
        for (let a=base,k=0; a<base+span; a++,k+=step) {
          const b=a+span, s=direction*sin[k];
          const x=re[b]*cos[k]-im[b]*s, y=re[b]*s+im[b]*cos[k];
          re[b]=re[a]-x; im[b]=im[a]-y;
          re[a]+=x; im[a]+=y;
        }
      }
    }
  }
  const out = new Float32Array(mid.length);
  for (let pos=-size+hop; pos<mid.length; pos+=hop) {
    if ((pos+size-hop) % (hop*128) === 0) {
      if (signal?.aborted) throw new DOMException('已取消音频转谱','AbortError');
      onProgress?.({percent: 5 + Math.round(8*Math.max(0,pos)/mid.length),text:'正在分析声像与持续频谱…'});
      await new Promise(r=>setTimeout(r,0));
    }
    for (let i=0; i<size; i++) {
      re[rev[i]]=(mid[pos+i]||0)*win[i];
      im[rev[i]]=(side?.[pos+i]||0)*win[i];
    }
    fft(-1);
    re[0]=im[0]=re[half]=im[half]=0;
    for (let k=1; k<half; k++) {
      const j=size-k, x=(re[k]+re[j])*.5, y=(im[k]-im[j])*.5;
      const sx=(im[k]+im[j])*.5, sy=(re[j]-re[k])*.5;
      const p=x*x+y*y, mag=Math.sqrt(p);
      const freq=k*AUDIO_SAMPLE_RATE/size;
      const band=Math.max(0,Math.min(1,(freq-72)/72,(7200-freq)/3200));
      const sustained=Math.min(1,bed[k]/(mag+1e-7));
      bed[k]+=(mag-bed[k])*(mag>bed[k] ? .019 : .08);
      const mask=band*(side ? (1-.32*sustained)*p/(p+12*(sx*sx+sy*sy)+1e-12) : .85-.48*sustained);
      re[k]=re[j]=x*mask; im[k]=y*mask; im[j]=-im[k];
    }
    for (let i=0; i<size; i++) {
      const j=rev[i];
      if (j<=i) continue;
      const x=re[j], y=im[j]; re[j]=re[i]; im[j]=im[i]; re[i]=x; im[i]=y;
    }
    fft(1);
    for (let i=Math.max(0,-pos); i<Math.min(size,mid.length-pos); i++) out[pos+i]+=re[i]*win[i]/(size*1.5);
  }
  return out;
}


// Forward and reverse Butterworth sections keep the band passes aligned
// with the unfiltered note attacks, including on long recordings.
export function backingBand(samples, bass) {
  const k=Math.tan(Math.PI*(bass ? 165 : 230)/AUDIO_SAMPLE_RATE);
  const output=samples.slice();
  for (const q of (bass ? [.5411961,1.306563] : [Math.SQRT1_2])) {
    const norm=1/(1+k/q+k*k);
    const b=(bass ? k*k : 1)*norm, a1=2*(k*k-1)*norm, a2=(1-k/q+k*k)*norm;
    for (const dir of [1,-1]) {
      const start=dir===1 ? 0 : output.length-1;
      let x1=output[start], x2=x1, y1=bass ? x1 : 0, y2=y1;
      for (let i=start; i>=0 && i<output.length; i+=dir) {
        const x=output[i];
        const y=b*(x+(bass ? 2 : -2)*x1+x2)-a1*y1-a2*y2;
        output[i]=y;
        x2=x1; x1=x; y2=y1; y1=y;
      }
    }
  }
  return output;
}

async function transcribeInBrowser(file, {
  songMode = 'full',
  fast = false,
  bandMode = false,
  includeDrums = false,
  targetInst = 'piano',
  preset = 'balanced',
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

  onProgress?.({ stage: 'decode', percent: 4, text: '正在解码音频…' });
  const ab = await file.arrayBuffer();
  checkAbort();
  const isolated = songMode !== 'full' && !fast;
  const decoded = await decodeAndResampleTo22kMono(ab, 360, songMode !== 'full', isolated);
  const { side, durationSec } = decoded;
  const pcm = isolated ? halfRate(decoded.left, decoded.right) : decoded.pcm;
  const begin = isolated ? 61 : 15;
  const progress = fraction => begin + Math.round(fraction * (94-begin));
  checkAbort();
  const guides = {durationSec};
  const cleanStems = songMode === 'original' || songMode === 'backing';
  const reviewBands = cleanStems && preset !== 'clean';
  async function analyze(samples, label, pass=0, passes=1, vocal=false, layer=null) {
    // Apply silence-gated soft leveling so quiet sparse passages are never crushed by loud choruses
    const { pcmLeveled, rmsSmooth, noiseFloor } = softLevelAudioJs(samples, AUDIO_SAMPLE_RATE);

    const { tf, model } = await ensureBasicPitchModel(isolated ? null : onProgress);
    checkAbort();

    const origLen = pcmLeveled.length;
    const nOrigFrames = Math.ceil(origLen / FFT_HOP);
    if (nOrigFrames < 4) throw new Error('音频时长过短，无法提取音符');

    const padLeft = Math.floor(OVERLAP_LEN / 2);
    const padded = new Float32Array(padLeft + origLen);
    padded.set(pcmLeveled, padLeft);

    const winStarts = [];
    for (let pos = 0; pos < origLen; pos += HOP_SIZE) {
      winStarts.push(pos);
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

      // Zero-leak tf.tidy around every chunk inference with guaranteed disposal on reject/abort
      const [noteTensor, onsetTensor] = tf.tidy(() => {
        const inp = tf.tensor3d(chunkBuf, [1, AUDIO_N_SAMPLES, 1]);
        const res = model.execute(inp, ['Identity_1', 'Identity_2']);
        const nOut = res[0].slice([0, N_OVERLAP_HALF, 0], [1, res[0].shape[1] - 2 * N_OVERLAP_HALF, BINS]).reshape([-1, BINS]);
        const oOut = res[1].slice([0, N_OVERLAP_HALF, 0], [1, res[1].shape[1] - 2 * N_OVERLAP_HALF, BINS]).reshape([-1, BINS]);
        return [nOut, oOut];
      });

      let noteData;
      let onsetData;
      const chunkFrames = noteTensor.shape[0];
      try {
        [noteData, onsetData] = await Promise.all([noteTensor.data(), onsetTensor.data()]);
      } finally {
        noteTensor.dispose();
        onsetTensor.dispose();
      }

      const takeFrames = Math.min(chunkFrames, nOrigFrames - writtenFrames);
      if (takeFrames > 0) {
        allFrames.set(noteData.subarray(0, takeFrames * BINS), writtenFrames * BINS);
        allOnsets.set(onsetData.subarray(0, takeFrames * BINS), writtenFrames * BINS);
        writtenFrames += takeFrames;
      }

      const pct = progress((pass+(wi+1)/winStarts.length)/passes);
      const activeBackend = String(tf.getBackend?.() || 'cpu').toUpperCase();
      onProgress?.({
        stage: 'infer',
        percent: pct,
        text: `${label} (${wi + 1}/${winStarts.length} 段 · ${activeBackend})…`
      });
      // Yield to browser paint loop so 3D canvas & Cancel button stay responsive
      await new Promise(r => setTimeout(r, 0));
    }

    checkAbort();
    onProgress?.({ stage: 'post', percent: progress((pass+1)/passes), text: '正在提取音符、测算 BPM 与调性…' });
    await new Promise(r => setTimeout(r, 0));

    checkAbort();
    if (vocal) {
      if (isolated || side) {
        const energy = movingAvg1D(computeFrameRms(samples, writtenFrames), 4);
        const mix = movingAvg1D(computeFrameRms(pcm, writtenFrames), 4);
        for (let i=0; i<writtenFrames; i++) {
          const ratio = Math.min(1, energy[i]/((isolated ? .12 : .32)*mix[i]+1e-7));
          if (ratio<1) for (let j=0; j<88; j++) allFrames[i*88+j]*=ratio;
        }
      }
      return vocalPath(allFrames, allOnsets, rmsSmooth, noiseFloor, preset, isolated);
    }
    if (songMode==='smart' && !guides.singingModel) {
      const guide=await pitchGuide(samples,signal);
      guides.periodGuide=new Int16Array(writtenFrames);
      guides.dominantGuide=new Uint32Array(writtenFrames);
      for (let i=0;i<writtenFrames;i++) {
        guides.periodGuide[i]=guide[2*i]||0;
        let k=i*88+36-MIDI_OFFSET;
        for (let j=k+1;j<i*88+89-MIDI_OFFSET;j++) if(allFrames[j]>allFrames[k]) k=j;
        guides.dominantGuide[i]=(k%88+MIDI_OFFSET)*10000+
          Math.round(100*allFrames[k])*100+Math.min(99,Math.round(100*allOnsets[k]));
      }
    }
    if (songMode==='smart' || (targetInst==='piano' && ['arrange','split'].includes(songMode))) {
      guides.upperGuide=new Uint16Array(writtenFrames);
      const low=songMode==='smart' ? (guides.singingModel ? 52 : 64) : 54, high=82;
      for (let i=0; i<writtenFrames; i++) {
        let top=low;
        for (let m=low+1; m<=high; m++) if (allFrames[i*88+m-MIDI_OFFSET]>allFrames[i*88+top-MIDI_OFFSET]) top=m;
        guides.upperGuide[i]=top*100+Math.min(99,Math.round(100*allFrames[i*88+top-MIDI_OFFSET]));
      }
    }
    const minNoteFrames = Math.max(3, Math.round((minNoteMs / 1000) * ANNOTATIONS_FPS));
    const polyNotes = extractPolyNotesFromMatrices(allFrames, allOnsets, writtenFrames, {
      onsetThresh,
      frameThresh,
      minNoteFrames,
      origRms: layer?.rmsSmooth ?? rmsSmooth,
      noiseFloor: layer?.noiseFloor ?? noiseFloor,
      preset
    });
    if (!layer && reviewBands) {
      guides.backingCandidates=[];
      for (const bass of [true,false]) {
        checkAbort();
        const band=backingBand(samples,bass);
        let power=0, total=0;
        for (let i=0; i<band.length; i++) { power+=band[i]**2; total+=samples[i]**2; }
        if (power<=.0025*total) continue;
        const extra=await analyze(band,bass ? '复核低音' : '复核和弦',bass ? 2 : 3,4,false,{rmsSmooth,noiseFloor});
        for (const n of extra) {
          if (bass ? n.midi<26 || n.midi>47 : n.midi<50 || n.midi>89) continue;
          let peak=0;
          const end=Math.min(writtenFrames,Math.round(n.endMs/frameMs));
          for (let f=Math.round(n.startMs/frameMs); f<end; f++) {
            peak=Math.max(peak,allFrames[f*88+n.midi-MIDI_OFFSET]);
          }
          if (peak>=.215 || n.vel>=.68) guides.backingCandidates.push(n);
        }
      }
    }
    return polyNotes;
  }
  if (songMode !== 'full') {
    let center;
    if (songMode==='smart' && (decoded.right || side)) {
      const diff = side || halfRate(decoded.left.map((v,i)=>(v-decoded.right[i])*.5));
      center = centerSignal(pcm,diff);
    }
    const {voice, backing} = isolated
      ? await separateVoice(decoded.left, decoded.right, signal, onProgress, cleanStems) : {};
    const front = voice ? halfRate(voice) : await browserForeground(pcm, side, signal, onProgress);
    checkAbort();
    let vocalEnergy = 0, mixEnergy = 0, vocalPeak = 0, mixPeak = 0;
    for (let i=0; i<pcm.length; i++) {
      vocalEnergy += front[i]**2;
      mixEnergy += pcm[i]**2;
      vocalPeak = Math.max(vocalPeak, Math.abs(front[i]));
      mixPeak = Math.max(mixPeak, Math.abs(pcm[i]));
    }
    // Reject faint instrumental leakage before loading a singing model.
    const minimum = ['smart','arrange','split'].includes(songMode) ? .01 : .0009;
    const hasFront = vocalEnergy > minimum*mixEnergy && vocalPeak >= Math.max(1e-6,.015*mixPeak);
    if (!hasFront && ['original','lead'].includes(songMode)) throw new Error('未检测到清晰歌声，请尝试纯音乐演奏');
    const multiple = songMode !== 'lead';
    let lead = [];
    if (voice && hasFront && ['smart','lead','arrange','split'].includes(songMode)) {
      try {
        lead = await singingNotes(voice,signal,onProgress,multiple);
        guides.singingModel = lead.length ? 'GAME' : null;
      } catch (error) {
        checkAbort();
        console.warn('GAME 歌声识别不可用，改用 Basic Pitch',error);
      }
    }
    const passes=reviewBands ? 4 : multiple ? 2 : 1;
    if (hasFront && !lead.length) lead = await analyze(front, 'Basic Pitch 追踪主旋律', 0, passes, true);
    let other = [];
    let drums = [];
    if (multiple) {
      let source = pcm;
      if (songMode !== 'smart' && hasFront) {
        source = backing ? halfRate(backing) : pcm.map((v,i)=>v-front[i]);
      }
      if (center) guides.centerNotes = await analyze(center,'复核中央声部',1,3);
      other = await analyze(source, songMode === 'smart' ? '核对器乐段' : '分析伴奏', center ? 2 : 1, center ? 3 : passes);
      if (includeDrums && (songMode==='split' || cleanStems)) drums=extractBrowserDrumTrack(cleanStems ? source : pcm);
    }
    checkAbort();
    if (isolated && lead.length && !cleanStems) guides.pitchGuide=await pitchGuide(front,signal);
    const specs = songTracks(lead, other, songMode, targetInst, drums, preset, guides);
    const timing = estimateBpmAndKeyJs(other.length ? other : lead, durationSec);
    timing.leadOffsetMs=guides.leadOffsetMs;
    if (guides.bpm) timing.bpm=guides.bpm;
    let voiceBlob = null;
    if (songMode === 'original') {
      const data = new Int16Array(voice.length);
      for (let i=0; i<voice.length; i++) data[i] = Math.max(-32767,Math.min(32767,voice[i]*32767));
      voiceBlob = vocalWav(data, 44100);
    }
    onProgress?.({stage:'done',percent:100,text:'歌曲分析完成'});
    const method = isolated ? 'Kim Vocal 2 + '+(guides.singingModel || 'Basic Pitch') : '快速声像分析';
    return finalizeSong(specs, {...timing, engineId:'browser_song',engineLabel:'浏览器 · '+method,
      elapsedSec:(performance.now()-t0)/1000}, songMode, method, voiceBlob);
  }
  const polyNotes = cleanHarmony(await analyze(pcm, '识别完整乐谱'), preset, true);
  const { bpm, keySig } = estimateBpmAndKeyJs(polyNotes, durationSec);
  const trackSpecs = polyNotes.length ? splitTargetTracks(polyNotes, targetInst) : [];
  if (bandMode && includeDrums) {
    const drumNotes = extractBrowserDrumTrack(pcm, AUDIO_SAMPLE_RATE);
    if (drumNotes.length) {
      trackSpecs.push({
        name: 'AI 鼓组 · 实测瞬态',
        notes: drumNotes,
        isDrum: true,
        program: 128,
        suggestedInstrument: 'drums'
      });
    }
  }

  if (!trackSpecs.length) throw new Error('未识别到有效音符，请尝试「精细多音」或更清晰的音频');
  const backend = (window.tf?.getBackend?.() || 'webgl').toUpperCase();
  onProgress?.({ stage: 'done', percent: 100, text: 'AI 扒谱完成！' });
  const result = buildParsedMidiFromTrackSpecs(trackSpecs, {
    bpm,
    keySig,
    engineId: bandMode ? 'browser_tfjs_band' : 'browser_tfjs',
    engineLabel: `浏览器端密度自适应 AI (${backend}${trackSpecs.some(t => t.isDrum) ? ' + 鼓点' : ''})`,
    elapsedSec: (performance.now() - t0) / 1000
  });
  return result;
}

/**
 * Unified Dual-Mode Transcriber Entry:
 * Automatically routes to local Python engine (ONNX / HPSS / CUDA GPU) when selected & available,
 * or falls back seamlessly to pure-browser Basic Pitch TF.js.
 */
export async function transcribeAudioFile(file, {
  songMode = 'smart',
  engine = 'auto', // 'auto' | 'local_onnx' | 'local_hpss_band' | 'piano_pedal' | 'browser_solo' | 'browser_band'
  includeDrums = false,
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
  if (!['arrange', 'smart', 'lead', 'backing', 'original', 'split', 'full'].includes(songMode)) throw new Error('未知的识谱模式');
  if (!['full','split','original','backing'].includes(songMode)) includeDrums = false;
  const caps = await probeLocalTranscriber();

  const wantsBrowser = engine?.startsWith('browser');
  const useLocal = !wantsBrowser && caps.available && (
    engine === 'auto' || caps.engines.some(e => e.id === engine)
  );

  if (useLocal && (songMode !== 'arrange' || caps.pianoArrangement) &&
      (songMode === 'full' || (caps.songAnalysis && caps.vocalSeparation))) {
    const chosenMode = songMode !== 'full' ? 'local_onnx' : engine === 'auto' ? (caps.defaultEngine || 'local_onnx') : engine;
    onProgress?.({
      stage: 'upload',
      percent: caps.jobProgress ? 1 : 22,
      text: songMode !== 'full' ? '正在本机分析前景与伴奏，跟踪音高…' : `正在调用本地引擎 (${chosenMode === 'local_hpss_band' ? '原声与分离音交叉识别' : chosenMode}) 扒谱…`
    });
    const qs = new URLSearchParams({
      mode: chosenMode,
      song: songMode,
      drums: (songMode !== 'full' || chosenMode === 'local_hpss_band') && includeDrums ? '1' : '0',
      inst: targetInst,
      preset,
      onset: String(pCfg.onset),
      frame: String(pCfg.frame),
      minMs: String(pCfg.minMs),
      filename: file.name || 'audio.mp3'
    });
    let timer;
    const job = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
    const stop = () => fetch('./api/transcribe/cancel?job=' + job, {method:'POST',keepalive:true}).catch(()=>{});
    let polling = false;
    if (caps.jobProgress) {
      qs.set('job',job);
      signal?.addEventListener('abort', stop, {once:true});
      timer = setInterval(async () => {
        if (polling || signal?.aborted) return;
        polling = true;
        try {
          const state = await (await fetch('./api/transcribe/progress?job='+job, {cache:'no-store',signal})).json();
          if (timer && state.percent && !signal?.aborted) onProgress?.(state);
        } catch {} finally { polling = false; }
      }, 650);
    }
    let resp, data;
    try {
      resp = await fetch(`./api/transcribe?${qs.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name || 'audio.mp3')
        },
        body: file,
        signal
      });
      data = await resp.json().catch(() => null);
      signal?.throwIfAborted();
    } finally {
      clearInterval(timer);
      timer = null;
      signal?.removeEventListener('abort',stop);
    }
    if (!resp.ok || !data || data.error) {
      throw new Error(data?.error || `本地转谱请求失败 (HTTP ${resp.status})`);
    }
    if (!data.events || !data.events.some(e => e.type === 'on')) {
      throw new Error('未能从该音频中识别到有效音符，请尝试切换「精细多音」灵敏度');
    }
    onProgress?.({ stage: 'done', percent: 100, text: '本地极速扒谱完成！' });
    if (songMode !== 'full') {
      const { songCandidates: roles, ...meta } = data.meta;
      if (!roles) throw new Error('本地服务版本较旧，请重新启动工坊或选择浏览器分析');
      const group = role => data.notes.filter(n => roles[n.trackIndex] === role);
      const specs = songTracks(group('lead'), group('backing'), songMode, targetInst, group('drums'), preset, data);
      meta.leadOffsetMs=data.leadOffsetMs;
      if (data.bpm) meta.bpm=data.bpm;
      const method = meta.separator;
      let blob = null;
      if (songMode === 'original') {
        if (!data.voicePCM) throw new Error('未提取到原唱音频');
        const raw = atob(data.voicePCM);
        const bytes = new Uint8Array(raw.length);
        for (let i=0; i<raw.length; i++) bytes[i]=raw.charCodeAt(i);
        blob = vocalWav(bytes, meta.voiceRate);
      }
      return finalizeSong(specs, meta, songMode, method, blob);
    }
    if (chosenMode !== 'piano_pedal' && preset !== 'detailed') {
      const pitched = data.notes.filter(n => n.channel !== 9);
      const keep = new Set(cleanHarmony(pitched, preset, true));
      if (keep.size < pitched.length) {
        const specs = data.tracks.map(t => ({
          ...t, notes: data.notes.filter(n => n.trackIndex === t.index && (t.isDrum || keep.has(n)))
        })).filter(t => t.notes.length);
        return buildParsedMidiFromTrackSpecs(specs, data.meta);
      }
    }
    return data;
  }

  return transcribeInBrowser(file, {
    songMode,
    fast: engine === 'browser_fast' && songMode === 'smart',
    bandMode: engine === 'browser_band' || engine === 'local_hpss_band',
    includeDrums,
    targetInst,
    preset,
    onsetThresh: pCfg.onset,
    frameThresh: pCfg.frame,
    minNoteMs: pCfg.minMs,
    signal,
    onProgress
  });
}

// ============================================================
// 3. PERSISTENT USER LIBRARY ("我的导入" — IndexedDB, Cached & Resilient)
// ============================================================
const DB_NAME = 'quyin-user-library-v1';
const STORE_NAME = 'pieces';
let _libDbPromise = null;

function openLibraryDb() {
  if (_libDbPromise) return _libDbPromise;
  _libDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      _libDbPromise = null;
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
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try { db.close(); } catch {}
        _libDbPromise = null;
      };
      db.onclose = () => { _libDbPromise = null; };
      resolve(db);
    };
    req.onerror = () => {
      _libDbPromise = null;
      reject(req.error || new Error('IndexedDB open failed'));
    };
    req.onblocked = () => {
      _libDbPromise = null;
      reject(new Error('IndexedDB open blocked'));
    };
  });
  return _libDbPromise;
}

// Stream one score at a time so a large library never clones every note and
// recording into the UI at once. Keep the existing database format.
export async function listUserLibrary({ summaries = false } = {}) {
  try {
    const db = await openLibraryDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).openCursor();
      const items = [];
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const r = cursor.value;
        if (!summaries) items.push(r);
        else {
          const {id,title,sourceType,engineLabel,inst,noteCount,hasDrums,createdAt} = r;
          const {parentId,includeDrums,originalName,originalFile} = r.meta || {};
          items.push({id,title,sourceType,engineLabel,inst,noteCount,hasDrums,createdAt,
            meta:{parentId,includeDrums,originalName,originalFile:!!originalFile}});
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(items.sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0)));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
    });
  } catch {
    return [];
  }
}

export async function getUserLibraryItem(id) {
  const db = await openLibraryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
  });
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

    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.add(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
    });
    return record;
  } catch {
    return null;
  }
}

export async function renameUserLibraryItem(id, nextTitle) {
  const cleanTitle = String(nextTitle || '').trim().slice(0, 80);
  if (!id || !cleanTitle) return null;
  try {
    const db = await openLibraryDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      let updated = null;
      getReq.onsuccess = () => {
        const rec = getReq.result;
        if (!rec) return;
        updated = { ...rec, title: cleanTitle };
        store.put(updated);
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB rename aborted'));
    });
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
      tx.onabort = () => reject(tx.error || new Error('IndexedDB delete aborted'));
    });
    return true;
  } catch {
    return false;
  }
}
