/**
 * High-Performance Concert Web Audio Engine:
 * - Zero startup network flood! Strict on-demand lazy loading (Core-First for Piano)
 * - Dual-Layer Symphonic Ensemble (layer Violin/Harp/Dizi/Piano smoothly under lead)
 * - Early-reflection stereo convolution reverb (Hall / Studio / Beach)
 * - AudioWorklet 48kHz stereo WAV recorder + Precision lookahead Metronome
 * - Real-time AnalyserNode for spectrum & 3D audio-reactive stage halo
 */

import {
  SAMPLE_RATE, INSTRUMENTS, INST_INFO, PIANO_CORE_MIDIS, PIANO_EXT_MIDIS, getInstMidis, midiToFreq
} from './constants.js';

const RECORDER_WORKLET_CODE = `
class StereoWavRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.recording === 'boolean') {
        this.recording = e.data.recording;
      }
    };
  }
  process(inputs) {
    if (!this.recording) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const chL = input[0];
    const chR = input[1] || input[0];
    if (chL && chL.length > 0) {
      this.port.postMessage({
        left: new Float32Array(chL),
        right: new Float32Array(chR)
      });
    }
    return true;
  }
}
registerProcessor('stereo-wav-recorder', StereoWavRecorderProcessor);
`;

export function encodeStereoWav(chunksL, chunksR, sr) {
  const len = chunksL.reduce((a, b) => a + b.length, 0);
  if (len === 0) return null;
  const ab = new ArrayBuffer(44 + len * 4);
  const v = new DataView(ab);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + len * 4, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true);
  v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, len * 4, true);

  let off = 44;
  for (let c = 0; c < chunksL.length; c++) {
    const cL = chunksL[c];
    const cR = chunksR[c];
    for (let i = 0; i < cL.length; i++) {
      const l = Math.max(-1, Math.min(1, cL[i]));
      const r = Math.max(-1, Math.min(1, cR[i]));
      v.setInt16(off, l < 0 ? l * 0x8000 : l * 0x7FFF, true); off += 2;
      v.setInt16(off, r < 0 ? r * 0x8000 : r * 0x7FFF, true); off += 2;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

export class ConcertAudioEngine {
  constructor({ abortSignal, onStatus, onSampleProgress, onMetroBeat, onRecTick } = {}) {
    this.abortSignal = abortSignal;
    this.onStatus = onStatus || (() => {});
    this.onSampleProgress = onSampleProgress || (() => {});
    this.onMetroBeat = onMetroBeat || (() => {});
    this.onRecTick = onRecTick || (() => {});

    this.isClosing = false;
    this.audioCtx = null;
    this.masterGain = null;
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.analyser = null;
    this.freqData = null;
    this.oceanGain = null;

    this.currentInst = 'piano';
    this.layerInst = 'none';
    this.layerMix = 0.38;
    this.currentSpace = 'hall';
    this.transpose = 0;
    this.brightness = 0.90;
    this.reverbWet = 0.11;
    this.masterVolume = 0.92;
    this.isMuted = false;
    this.sustainOn = false;

    this.sampleBanks = Object.fromEntries(INSTRUMENTS.map(i => [i, new Map()]));
    this.loadingPromises = new Map();
    this.ksCache = new Map();

    this.heldNotes = new Map();
    this.sustainedNotes = new Set();
    this.pendingResumeNotes = new Set();
    this.releasedBeforeResume = new Set();

    // Recording state
    this.isRecording = false;
    this.workletReady = false;
    this.workletNode = null;
    this.fallbackRecNode = null;
    this.fallbackSilentGain = null;
    this.recChunksL = [];
    this.recChunksR = [];
    this.recStartTime = 0;
    this.recTimerId = null;
    this.recordedBlob = null;

    // Metronome state
    this.metroRunning = false;
    this.metroBpm = 100;
    this.metroBeatsPerBar = 4;
    this.metroCurrentBeat = 0;
    this.metroNextNoteTime = 0;
    this.metroTimerId = null;
  }

  init() {
    if (this.isClosing) return;
    if (this.audioCtx) {
      if (this.audioCtx.state !== 'running' && this.audioCtx.state !== 'closed') {
        this.audioCtx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    // Use native hardware sample rate so mobile devices & Bluetooth headsets never stall
    this.audioCtx = new AudioCtx();

    const limiter = this.audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -4.0;
    limiter.knee.value = 8;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;

    this.masterGain = this.audioCtx.createGain();
    this.masterGain.gain.value = this.isMuted ? 0 : this.masterVolume;

    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = 0.78;
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

    this.dryGain = this.audioCtx.createGain();
    this.wetGain = this.audioCtx.createGain();
    this.convolver = this.audioCtx.createConvolver();
    try { this.convolver.buffer = this.buildIR(this.currentSpace); } catch {}
    this.updateMix();

    this.dryGain.connect(limiter);
    this.convolver.connect(this.wetGain).connect(limiter);
    limiter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.audioCtx.destination);

    // Gentle Seaside Wave Bed (only active in 'beach' preset)
    try {
      const wLen = Math.floor(this.audioCtx.sampleRate * 5);
      const wBuf = this.audioCtx.createBuffer(2, wLen, this.audioCtx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = wBuf.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < wLen; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + w * 0.029;
          b1 = 0.985 * b1 + w * 0.032;
          b2 = 0.95 * b2 + w * 0.048;
          d[i] = (b0 + b1 + b2) * 0.13 * (0.55 + 0.45 * Math.sin((i / wLen) * Math.PI * 2));
        }
      }
      const ocean = this.audioCtx.createBufferSource();
      ocean.buffer = wBuf;
      ocean.loop = true;
      const olp = this.audioCtx.createBiquadFilter();
      olp.type = 'lowpass';
      olp.frequency.value = 460;
      this.oceanGain = this.audioCtx.createGain();
      this.oceanGain.gain.value = this.currentSpace === 'beach' ? 0.14 : 0.0;
      ocean.connect(olp).connect(this.oceanGain).connect(this.masterGain);
      ocean.start();
    } catch {}

    this.setupRecorderWorklet();
    // Strictly load ONLY current instrument (and active layer if any) — zero wasted bandwidth!
    this.loadInstrumentSamples(this.currentInst);
    if (this.layerInst !== 'none') this.loadInstrumentSamples(this.layerInst);
  }

  createSafePanner(panVal = 0) {
    if (this.audioCtx && typeof this.audioCtx.createStereoPanner === 'function') {
      try {
        const pan = this.audioCtx.createStereoPanner();
        pan.pan.value = panVal;
        return pan;
      } catch {}
    }
    return this.audioCtx.createGain();
  }

  safeHoldGain(gainParam, t) {
    try {
      if (typeof gainParam.cancelAndHoldAtTime === 'function') {
        gainParam.cancelAndHoldAtTime(t);
        return;
      }
    } catch {}
    try {
      gainParam.cancelScheduledValues(t);
      gainParam.setValueAtTime(Math.max(0.0001, gainParam.value), t);
    } catch {}
  }

  decodeAudioSafe(arrayBuffer) {
    return new Promise((resolve, reject) => {
      if (!this.audioCtx || this.audioCtx.state === 'closed') {
        reject(new Error('AudioContext closed'));
        return;
      }
      let settled = false;
      const done = (buf) => { if (!settled) { settled = true; resolve(buf); } };
      const fail = (err) => { if (!settled) { settled = true; reject(err); } };
      try {
        const p = this.audioCtx.decodeAudioData(arrayBuffer, done, fail);
        if (p && typeof p.then === 'function') p.then(done, fail);
      } catch (err) {
        fail(err);
      }
    });
  }

  unlock() {
    if (this.isClosing) return;
    this.init();
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;
    const needsResume = this.audioCtx.state !== 'running';
    if (needsResume) {
      try { this.audioCtx.resume().catch(() => {}); } catch {}
    }
    if (!this._iosUnlocked || needsResume) {
      try {
        // 1-sample silent buffer + silent oscillator nudge directly inside user gesture stack (iOS Safari & WeChat WebView)
        const now = this.audioCtx.currentTime;
        const silentBuf = this.audioCtx.createBuffer(1, 1, this.audioCtx.sampleRate);
        const src = this.audioCtx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(this.audioCtx.destination);
        src.start(now);

        const osc = this.audioCtx.createOscillator();
        const g = this.audioCtx.createGain();
        g.gain.setValueAtTime(0.00001, now);
        osc.connect(g).connect(this.audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.01);
        osc.onended = () => { try { g.disconnect(); } catch {} };

        if (this.audioCtx.state === 'running') this._iosUnlocked = true;
      } catch {}
    }
  }

  async setupRecorderWorklet() {
    if (!this.audioCtx || !this.audioCtx.audioWorklet) return;
    try {
      const blob = new Blob([RECORDER_WORKLET_CODE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      await this.audioCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return;
      this.workletNode = new AudioWorkletNode(this.audioCtx, 'stereo-wav-recorder', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 2,
        channelCountMode: 'explicit'
      });
      this.workletNode.port.onmessage = (e) => {
        if (!this.isRecording || !e.data) return;
        this.recChunksL.push(e.data.left);
        this.recChunksR.push(e.data.right);
      };
      this.masterGain.connect(this.workletNode);
      this.workletReady = true;
    } catch {
      this.workletReady = false;
    }
  }

  buildIR(type) {
    const cfg = {
      hall:   { dur: 1.45, decay: 3.1, lp: 5200, hp: 165, pre: 0.011, erGain: 0.55 },
      studio: { dur: 0.80, decay: 4.0, lp: 5800, hp: 200, pre: 0.005, erGain: 0.42 },
      beach:  { dur: 1.10, decay: 3.6, lp: 6400, hp: 185, pre: 0.007, erGain: 0.35 }
    }[type] || { dur: 1.40, decay: 3.2, lp: 5200, hp: 165, pre: 0.010, erGain: 0.50 };

    const sr = this.audioCtx.sampleRate;
    const len = Math.floor(sr * cfg.dur);
    const buf = this.audioCtx.createBuffer(2, len, sr);
    const preS = Math.floor(sr * cfg.pre);

    const tapsL = [[9, 0.38], [14, -0.32], [21, 0.28], [29, -0.22], [38, 0.17], [49, -0.12]];
    const tapsR = [[10.5, -0.36], [16, 0.31], [23.5, -0.26], [31, 0.21], [41, -0.16], [53, 0.11]];

    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      const taps = ch === 0 ? tapsL : tapsR;
      taps.forEach(([ms, amp]) => {
        const idx = Math.floor((ms * 0.001) * sr);
        if (idx < len) d[idx] += amp * cfg.erGain;
      });

      let lp = 0, hpPrevX = 0, hpPrevY = 0;
      const aLp = Math.min(0.95, (2 * Math.PI * cfg.lp) / sr);
      const rcHp = 1 / (2 * Math.PI * cfg.hp);
      const aHp = rcHp / (rcHp + 1 / sr);

      for (let i = preS; i < len; i++) {
        const env = Math.pow(1 - (i - preS) / (len - preS), cfg.decay);
        const w = Math.random() * 2 - 1;
        lp += aLp * (w - lp);
        const hpOut = aHp * (hpPrevY + lp - hpPrevX);
        hpPrevX = lp;
        hpPrevY = hpOut;
        d[i] += hpOut * env * 0.42;
      }
    }
    return buf;
  }

  updateMix() {
    if (!this.dryGain || !this.wetGain || !this.audioCtx) return;
    this.dryGain.gain.setTargetAtTime(1 - this.reverbWet * 0.18, this.audioCtx.currentTime, 0.02);
    this.wetGain.gain.setTargetAtTime(this.reverbWet * 0.92, this.audioCtx.currentTime, 0.02);
  }

  setReverbWet(val) { this.reverbWet = val; this.updateMix(); }
  setBrightness(val) { this.brightness = val; }
  setTranspose(val) { this.transpose = val; }

  setMasterVolume(val) {
    this.masterVolume = Math.max(0, Math.min(1.2, val));
    if (this.masterGain && this.audioCtx && !this.isMuted) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.audioCtx.currentTime, 0.02);
    }
  }

  setMuted(muted) {
    this.isMuted = !!muted;
    if (this.masterGain && this.audioCtx) {
      this.masterGain.gain.setTargetAtTime(this.isMuted ? 0 : this.masterVolume, this.audioCtx.currentTime, 0.02);
    }
  }

  setSpace(sp) {
    this.currentSpace = sp;
    if (this.audioCtx && this.convolver) {
      this.convolver.buffer = this.buildIR(sp);
      if (this.oceanGain) {
        this.oceanGain.gain.setTargetAtTime(sp === 'beach' ? 0.14 : 0.0, this.audioCtx.currentTime, 0.25);
      }
    }
  }

  setInstrument(inst) {
    this.currentInst = inst;
    if (this.audioCtx) this.loadInstrumentSamples(inst);
  }

  setLayerInstrument(inst) {
    this.layerInst = inst || 'none';
    if (this.layerInst !== 'none' && this.audioCtx) {
      this.loadInstrumentSamples(this.layerInst);
    }
  }

  async fetchAndDecodeBatch(inst, midis) {
    const bank = this.sampleBanks[inst];
    // Concurrency-limited batching (max 6 concurrent fetches so mobile networks never choke!)
    const CONCURRENCY = 6;
    let cursor = 0;
    const worker = async () => {
      while (cursor < midis.length) {
        const m = midis[cursor++];
        if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return;
        if (bank.has(m)) continue;
        try {
          const resp = await fetch(`./assets/samples/${inst}/${m}.mp3`, { signal: this.abortSignal });
          if (!resp.ok) continue;
          const ab = await resp.arrayBuffer();
          if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return;
          const buf = await this.decodeAudioSafe(ab);
          bank.set(m, buf);
        } catch {}
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, midis.length) }, worker));
  }

  loadCoreSamples(inst, timeoutMs = 3500) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return Promise.resolve();
    const bank = this.sampleBanks[inst];
    const targetMidis = inst === 'piano' ? PIANO_CORE_MIDIS : getInstMidis(inst);
    if (bank.size >= targetMidis.length) return Promise.resolve();

    if (!this.corePromises) this.corePromises = new Map();
    let coreP = this.corePromises.get(inst);
    if (!coreP) {
      coreP = (async () => {
        await this.fetchAndDecodeBatch(inst, targetMidis);
        if (!this.isClosing && bank.size > 0 && this.currentInst === inst) {
          if (inst === 'piano') {
            this.onStatus(`钢琴核心音色已就绪 (${bank.size}点) · 后台补全88键高低音...`);
          } else {
            const info = INST_INFO[inst];
            this.onStatus(`实录音源就绪 (${info?.sampleLabel || inst} · ${bank.size}点)`);
          }
        } else if (!this.isClosing && bank.size === 0) {
          this.corePromises.delete(inst);
        }
        // Silently load extended 88-key piano octaves in background without ever blocking playback
        if (inst === 'piano' && !this.isClosing) {
          this.fetchAndDecodeBatch('piano', PIANO_EXT_MIDIS).then(() => {
            if (!this.isClosing && bank.size > 0 && this.currentInst === 'piano') {
              const info = INST_INFO.piano;
              this.onStatus(`实录音源就绪 (${info?.sampleLabel || 'piano'} · ${bank.size}点)`);
            }
          }).catch(() => {});
        }
      })();
      this.corePromises.set(inst, coreP);
    }

    if (!timeoutMs || timeoutMs <= 0) return coreP;
    return Promise.race([
      coreP,
      new Promise(resolve => setTimeout(resolve, timeoutMs))
    ]);
  }

  async loadInstrumentSamples(inst) {
    return this.loadCoreSamples(inst, 0);
  }

  getNearestSample(inst, targetMidi) {
    const bank = this.sampleBanks[inst];
    if (!bank || bank.size === 0) return null;
    let bestMidi = null, bestDist = 999;
    bank.forEach((_, m) => {
      const d = Math.abs(m - targetMidi);
      if (d < bestDist) { bestDist = d; bestMidi = m; }
    });
    return bestMidi !== null ? { midi: bestMidi, buffer: bank.get(bestMidi) } : null;
  }

  getPluckBuffer(inst, midi, bright) {
    const key = `${inst}_${midi}_${Math.round(bright * 10)}`;
    if (this.ksCache.has(key)) return this.ksCache.get(key);
    const freq = midiToFreq(midi);
    const sr = this.audioCtx.sampleRate;
    const isGz = inst === 'guzheng';
    const len = Math.floor(sr * (isGz ? 2.4 : 2.1));
    const buf = this.audioCtx.createBuffer(2, len, sr);
    const period = sr / freq;
    const dLen = Math.max(2, Math.floor(period));
    const frac = period - dLen;
    const decay = (isGz ? 0.9968 : 0.9958) - Math.max(0, (midi - 60) * 0.0002);
    const pickPos = isGz ? 0.13 : 0.28;
    const bC = 0.20 + bright * (isGz ? 0.42 : 0.32);

    for (let ch = 0; ch < 2; ch++) {
      const out = buf.getChannelData(ch);
      const ring = new Float32Array(dLen + 2);
      const exc = new Float32Array(dLen);
      let lp = 0;
      const combShift = Math.max(1, Math.floor(dLen * pickPos));
      for (let i = 0; i < dLen; i++) { lp = lp * (1 - bC) + (Math.random() * 2 - 1) * bC; exc[i] = lp; }
      for (let i = 0; i < dLen; i++) ring[i] = (exc[i] - exc[(i + combShift) % dLen] * 0.65) * 0.85;

      let ptr = 0, prev = 0, by1 = 0, by2 = 0;
      const w0 = (2 * Math.PI * (isGz ? 410 : 280)) / sr, r = 0.96;
      for (let i = 0; i < len; i++) {
        const i0 = ptr, i1 = (ptr + 1) % dLen;
        const cur = ring[i0] * (1 - frac) + ring[i1] * frac;
        const filt = (cur * (0.5 + bright * 0.22) + prev * (0.5 - bright * 0.22)) * decay;
        prev = cur; ring[i0] = filt; ptr = i1;
        const body = cur * 0.12 + 2 * r * Math.cos(w0) * by1 - r * r * by2;
        by2 = by1; by1 = body;
        const env = i > len * 0.82 ? (len - i) / (len * 0.18) : 1;
        out[i] = Math.max(-1, Math.min(1, (cur * 0.86 + body * 0.18) * env * (ch ? 0.96 : 1.0)));
      }
    }
    if (this.ksCache.size > 140) this.ksCache.clear();
    this.ksCache.set(key, buf);
    return buf;
  }

  createVoiceForInst(inst, midi, vel, gainScale = 1.0) {
    const now = this.audioCtx.currentTime;
    const freq = midiToFreq(midi);
    const smp = this.getNearestSample(inst, midi);

    if (smp) {
      const src = this.audioCtx.createBufferSource();
      src.buffer = smp.buffer;
      src.playbackRate.value = Math.pow(2, (midi - smp.midi) / 12);
      // Subtle analog warmth micro-detune (±1.1 cents) prevents sterile phase-locking on chords
      const microDetune = (Math.random() - 0.5) * (inst === 'piano' ? 2.2 : 1.6);
      src.detune.setValueAtTime(microDetune, now);

      const eqNode = this.audioCtx.createBiquadFilter();
      if (inst === 'violin') {
        eqNode.type = 'highshelf';
        eqNode.frequency.value = 3100;
        eqNode.gain.value = (this.brightness - 0.5) * 4.5 + (vel - 0.65) * 3.5;
      } else if (inst === 'dizi') {
        eqNode.type = 'peaking';
        eqNode.frequency.value = 3100;
        eqNode.Q.value = 1.5;
        eqNode.gain.value = 2.4 * this.brightness + (vel - 0.6) * 2.0;
      } else {
        eqNode.type = 'highshelf';
        eqNode.frequency.value = 3200;
        eqNode.gain.value = (this.brightness - 0.52) * 5.2 + (vel - 0.65) * 4.5;
      }

      const dynGain = Math.pow(Math.max(0.08, Math.min(1.0, vel)), 1.36) * gainScale;
      const boostMap = { piano: 1.04, violin: 1.02, dizi: 1.0, harp: 0.98, guzheng: 0.98, horn: 0.84 };
      const gainBoost = boostMap[inst] ?? 1.0;
      const attackDur = inst === 'violin' ? 0.046 : (inst === 'dizi' ? 0.022 : 0.003);
      const ng = this.audioCtx.createGain();
      ng.gain.setValueAtTime(0.0001, now);
      ng.gain.linearRampToValueAtTime(dynGain * gainBoost, now + attackDur);

      const pan = this.createSafePanner(
        inst === 'piano'
          ? Math.max(-0.58, Math.min(0.58, (midi - 60) / 34))
          : Math.max(-0.32, Math.min(0.32, (midi - 60) / 32))
      );

      let vibOsc = null;
      if (inst === 'violin' || inst === 'dizi') {
        vibOsc = this.audioCtx.createOscillator();
        const vibDepth = this.audioCtx.createGain();
        vibOsc.frequency.value = (inst === 'violin' ? 5.4 : 5.0) + (Math.random() - 0.5) * 0.25;
        vibDepth.gain.setValueAtTime(0.0, now);
        vibDepth.gain.linearRampToValueAtTime(inst === 'violin' ? 7.5 : 5.0, now + 0.28);
        vibOsc.connect(vibDepth).connect(src.detune);
        vibOsc.start(now);
      }

      if (inst === 'dizi' && gainScale > 0.6) {
        const nLen = Math.floor(this.audioCtx.sampleRate * 0.028);
        const nBuf = this.audioCtx.createBuffer(1, nLen, this.audioCtx.sampleRate);
        const nd = nBuf.getChannelData(0);
        for (let i = 0; i < nLen; i++) nd[i] = (Math.random() * 2 - 1) * Math.sin((i / nLen) * Math.PI);
        const nSrc = this.audioCtx.createBufferSource();
        nSrc.buffer = nBuf;
        const bp = this.audioCtx.createBiquadFilter();
        bp.type = 'bandpass'; bp.frequency.value = Math.min(6000, freq * 3.8); bp.Q.value = 1.8;
        const ngB = this.audioCtx.createGain(); ngB.gain.value = 0.032 * dynGain;
        nSrc.connect(bp).connect(ngB).connect(pan);
        nSrc.onended = () => { try { ngB.disconnect(); } catch {} };
        nSrc.start(now);
      }

      src.connect(eqNode).connect(ng).connect(pan);
      pan.connect(this.dryGain);
      pan.connect(this.convolver);
      src.start(now);
      src.onended = () => {
        try { if (vibOsc) vibOsc.stop(); } catch {}
        try { pan.disconnect(); } catch {}
      };

      const ctxRef = this.audioCtx;
      const engineRef = this;
      const isNaturalRing = inst === 'harp' || inst === 'guzheng';
      let stopped = false;
      return {
        isNaturalRing,
        stop(fast) {
          if (stopped || !ctxRef || ctxRef.state === 'closed') return;
          stopped = true;
          try {
            const t = ctxRef.currentTime;
            const relMap = { piano: 0.26, violin: 0.30, dizi: 0.17, horn: 0.26, harp: 0.85, guzheng: 0.85 };
            const rel = fast ? 0.036 : (relMap[inst] ?? 0.26);
            engineRef.safeHoldGain(ng.gain, t);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + rel);
            ng.gain.linearRampToValueAtTime(0, t + rel + 0.012);
            src.stop(t + rel + 0.025);
            if (vibOsc) vibOsc.stop(t + rel + 0.03);
          } catch {}
        }
      };
    }

    // Immediate zero-latency fallback synthesis while sample decodes
    if (inst === 'harp' || inst === 'guzheng') {
      const src = this.audioCtx.createBufferSource();
      src.buffer = this.getPluckBuffer(inst, midi, this.brightness);
      const ng = this.audioCtx.createGain(); ng.gain.value = vel * 0.90 * gainScale;
      const pan = this.createSafePanner(Math.max(-0.45, Math.min(0.45, (midi - 60) / 30)));
      src.connect(ng).connect(pan);
      pan.connect(this.dryGain); pan.connect(this.convolver);
      src.onended = () => { try { pan.disconnect(); } catch {} };
      src.start(now);
      const ctxRef = this.audioCtx;
      const engineRef = this;
      let stopped = false;
      return {
        isNaturalRing: true,
        stop(fast) {
          if (stopped || !ctxRef || ctxRef.state === 'closed') return;
          stopped = true;
          try {
            const t = ctxRef.currentTime, rel = fast ? 0.04 : 0.80;
            engineRef.safeHoldGain(ng.gain, t);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + rel);
            ng.gain.linearRampToValueAtTime(0, t + rel + 0.012);
            src.stop(t + rel + 0.02);
          } catch {}
        }
      };
    }

    // Warm, audible piano/orchestral fallback synth so very first mobile tap always rings clearly
    const bus = this.audioCtx.createGain();
    const peakGain = Math.max(0.18, Math.min(0.65, vel * 0.54 * gainScale));
    bus.gain.setValueAtTime(0.0001, now);
    bus.gain.linearRampToValueAtTime(peakGain, now + (inst === 'violin' ? 0.038 : 0.005));
    if (inst === 'piano') {
      bus.gain.exponentialRampToValueAtTime(peakGain * 0.32, now + 0.85);
      bus.gain.exponentialRampToValueAtTime(0.001, now + 2.8);
    }

    const o = this.audioCtx.createOscillator();
    o.type = inst === 'horn' ? 'sawtooth' : 'triangle';
    o.frequency.value = freq;

    const o2 = this.audioCtx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = freq * 2;
    const o2g = this.audioCtx.createGain();
    o2g.gain.value = inst === 'piano' ? 0.24 : 0.14;

    const lp = this.audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(7200, freq * (inst === 'piano' ? 4.5 : 5.2));
    o.connect(lp);
    o2.connect(o2g).connect(lp);
    lp.connect(bus);
    bus.connect(this.dryGain);
    bus.connect(this.convolver);
    o.onended = () => { try { o2.stop(); } catch {} try { bus.disconnect(); } catch {} };
    o.start(now);
    o2.start(now);
    const ctxRef = this.audioCtx;
    const engineRef = this;
    let stopped = false;
    return {
      isNaturalRing: false,
      stop(fast) {
        if (stopped || !ctxRef || ctxRef.state === 'closed') return;
        stopped = true;
        try {
          const t = ctxRef.currentTime, rel = fast ? 0.04 : 0.26;
          engineRef.safeHoldGain(bus.gain, t);
          bus.gain.exponentialRampToValueAtTime(0.0001, t + rel);
          bus.gain.linearRampToValueAtTime(0, t + rel + 0.012);
          o.stop(t + rel + 0.025);
          o2.stop(t + rel + 0.025);
        } catch {}
      }
    };
  }

  _startVoices(rawMidi, vel) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return;
    const midi = rawMidi + this.transpose;
    this.sustainedNotes.delete(rawMidi);
    if (this.heldNotes.has(rawMidi)) {
      this.heldNotes.get(rawMidi).stop(true);
      this.heldNotes.delete(rawMidi);
    }

    // Subtle velocity humanization (±2.5%) for organic musical touch
    const humanVel = Math.max(0.08, Math.min(1.0, vel * (0.975 + Math.random() * 0.05)));
    const voices = [this.createVoiceForInst(this.currentInst, midi, humanVel, 1.0)];
    if (this.layerInst !== 'none' && this.layerInst !== this.currentInst) {
      voices.push(this.createVoiceForInst(this.layerInst, midi, humanVel * 0.85, this.layerMix));
    }

    this.heldNotes.set(rawMidi, {
      voices,
      stop(fast, respectNaturalRing = false) {
        voices.forEach(v => {
          if (respectNaturalRing && v.isNaturalRing) return;
          v.stop(fast);
        });
      }
    });
  }

  playNote(rawMidi, vel = 0.85) {
    if (this.isClosing) return;
    this.unlock();
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;

    // If AudioContext is still resuming on first mobile tap, trigger right after resume so first note rings!
    if (this.audioCtx.state !== 'running') {
      const ctx = this.audioCtx;
      this.pendingResumeNotes.add(rawMidi);
      this.releasedBeforeResume.delete(rawMidi);
      ctx.resume().then(() => {
        this.pendingResumeNotes.delete(rawMidi);
        if (this.isClosing || this.audioCtx !== ctx || ctx.state !== 'running') return;
        this._iosUnlocked = true;
        this._startVoices(rawMidi, vel);
        if (this.releasedBeforeResume.has(rawMidi)) {
          this.releasedBeforeResume.delete(rawMidi);
          setTimeout(() => {
            if (this.heldNotes.has(rawMidi) && !this.sustainOn) {
              this.releaseNote(rawMidi);
            }
          }, 260);
        }
      }).catch(() => {
        this.pendingResumeNotes.delete(rawMidi);
        this.releasedBeforeResume.delete(rawMidi);
      });
      return;
    }

    this._startVoices(rawMidi, vel);
  }

  releaseNote(rawMidi) {
    if (this.pendingResumeNotes.has(rawMidi)) {
      this.releasedBeforeResume.add(rawMidi);
      return;
    }
    const entry = this.heldNotes.get(rawMidi);
    if (!entry) return;
    if (this.sustainOn) {
      this.sustainedNotes.add(rawMidi);
      return;
    }
    entry.stop(false, true);
    const hasNaturalRing = entry.voices.some(v => v.isNaturalRing);
    if (!hasNaturalRing) {
      this.heldNotes.delete(rawMidi);
    }
  }

  setSustain(on) {
    this.sustainOn = on;
    if (!on) {
      this.sustainedNotes.forEach(m => {
        const entry = this.heldNotes.get(m);
        if (entry) {
          entry.stop(false, true);
          if (!entry.voices.some(v => v.isNaturalRing)) {
            this.heldNotes.delete(m);
          }
        }
      });
      this.sustainedNotes.clear();
    }
  }

  stopAllNotes() {
    this.heldNotes.forEach(h => { try { h.stop(true); } catch {} });
    this.heldNotes.clear();
    this.sustainedNotes.clear();
  }

  getActiveSoundingMidis(displayNotesSet) {
    const set = new Set();
    displayNotesSet.forEach(m => set.add(m + this.transpose));
    this.sustainedNotes.forEach(m => set.add(m + this.transpose));
    return [...set];
  }

  getSpectrumData() {
    if (!this.analyser || !this.freqData) return null;
    this.analyser.getByteFrequencyData(this.freqData);
    return this.freqData;
  }

  getAudioEnergy(preFetchedSpec = null) {
    const spec = preFetchedSpec || this.getSpectrumData();
    if (!spec) return 0;
    let sum = 0;
    const n = Math.min(28, spec.length);
    for (let i = 0; i < n; i++) sum += spec[i];
    return (sum / (n * 255));
  }

  // ---- AudioWorklet Stereo WAV Recording ----
  startRecording() {
    this.init();
    if (!this.audioCtx) return false;
    this.recChunksL = [];
    this.recChunksR = [];
    this.recordedBlob = null;
    this.isRecording = true;
    this.recStartTime = performance.now();

    if (this.workletReady && this.workletNode) {
      this.workletNode.port.postMessage({ recording: true });
    } else {
      this.fallbackRecNode = this.audioCtx.createScriptProcessor(4096, 2, 2);
      this.fallbackRecNode.onaudioprocess = e => {
        if (!this.isRecording) return;
        this.recChunksL.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        this.recChunksR.push(new Float32Array(e.inputBuffer.getChannelData(1)));
      };
      this.fallbackSilentGain = this.audioCtx.createGain();
      this.fallbackSilentGain.gain.value = 0;
      this.masterGain.connect(this.fallbackRecNode);
      this.fallbackRecNode.connect(this.fallbackSilentGain);
      this.fallbackSilentGain.connect(this.audioCtx.destination);
    }

    this.onRecTick(0);
    this.recTimerId = setInterval(() => {
      if (!this.isRecording) return;
      this.onRecTick(performance.now() - this.recStartTime);
    }, 250);
    return true;
  }

  stopRecording() {
    this.isRecording = false;
    if (this.recTimerId) { clearInterval(this.recTimerId); this.recTimerId = null; }
    if (this.workletReady && this.workletNode) {
      try { this.workletNode.port.postMessage({ recording: false }); } catch {}
    }
    if (this.fallbackRecNode) {
      try {
        this.fallbackRecNode.onaudioprocess = null;
        this.fallbackRecNode.disconnect();
      } catch {}
      this.fallbackRecNode = null;
    }
    if (this.fallbackSilentGain) {
      try { this.fallbackSilentGain.disconnect(); } catch {}
      this.fallbackSilentGain = null;
    }
    if (this.audioCtx && this.recChunksL.length > 0) {
      this.recordedBlob = encodeStereoWav(this.recChunksL, this.recChunksR, this.audioCtx.sampleRate);
    }
    return this.recordedBlob;
  }

  // ---- Precision Concert Metronome ----
  playWoodblockClick(time, isAccent) {
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isAccent ? 1320 : 880, time);
    osc.frequency.exponentialRampToValueAtTime(isAccent ? 760 : 520, time + 0.032);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(isAccent ? 0.34 : 0.20, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.048);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => { try { gain.disconnect(); } catch {} };
    osc.start(time);
    osc.stop(time + 0.055);
  }

  startMetronome() {
    this.init();
    if (!this.audioCtx || this.metroRunning) return;
    this.metroRunning = true;
    this.metroCurrentBeat = 0;
    this.metroNextNoteTime = this.audioCtx.currentTime + 0.04;
    this.metroTimerId = setInterval(() => this.scheduleMetronome(), 25);
  }

  stopMetronome() {
    this.metroRunning = false;
    if (this.metroTimerId) { clearInterval(this.metroTimerId); this.metroTimerId = null; }
    this.onMetroBeat(-1, this.metroBeatsPerBar);
  }

  scheduleMetronome() {
    if (!this.metroRunning || !this.audioCtx) return;
    const lookahead = 0.12;
    while (this.metroNextNoteTime < this.audioCtx.currentTime + lookahead) {
      const beat = this.metroCurrentBeat;
      const isAccent = beat === 0;
      const schedTime = this.metroNextNoteTime;
      this.playWoodblockClick(schedTime, isAccent);

      const delayMs = Math.max(0, (schedTime - this.audioCtx.currentTime) * 1000);
      setTimeout(() => {
        if (this.metroRunning) this.onMetroBeat(beat, this.metroBeatsPerBar);
      }, delayMs);

      const secPerBeat = 60.0 / this.metroBpm;
      this.metroNextNoteTime += secPerBeat;
      this.metroCurrentBeat = (this.metroCurrentBeat + 1) % this.metroBeatsPerBar;
    }
  }

  setMetronomeBpm(bpm) { this.metroBpm = Math.max(40, Math.min(220, Math.round(bpm))); }
  setMetronomeSignature(beats) { this.metroBeatsPerBar = Math.max(2, Math.min(8, beats)); this.metroCurrentBeat = 0; }

  dispose() {
    this.isClosing = true;
    this.stopMetronome();
    if (this.isRecording) this.stopRecording();
    this.stopAllNotes();
    try { if (this.workletNode) { this.workletNode.disconnect(); this.workletNode = null; } } catch {}
    try { if (this.audioCtx && this.audioCtx.state !== 'closed') this.audioCtx.close().catch(() => {}); } catch {}
  }
}
