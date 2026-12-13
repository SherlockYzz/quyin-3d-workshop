/**
 * High-Performance Concert Web Audio Engine (v3 Plugin-Driven):
 * - Zero startup network flood! Strict on-demand lazy loading via Instrument Registry
 * - Exact Web Audio `when` lookahead scheduling for sub-ms MIDI playback & Multi-Track Looper
 * - Polyphony VoicePool (Voice Stealing) + Grand Piano High-Register No-Damper Ring (MIDI >= 90)
 * - Full 3-Pedal System: Sustain (CC64), Sostenuto (CC66), Una Corda Soft Pedal (CC67)
 * - Acoustic Tuning (440/432/415Hz + Equal / Pythagorean) + Real-Time Pitch Bend & Vibrato
 * - Monophonic Air-Column Physics (Dizi/Horn: 1-voice smooth choke + Top-Note Melody Priority) & Violin 2-voice cap
 * - Sustained sample loops (Violin/Horn, phase-aligned seam), Cached Reverb IR, AudioWorklet WAV
 * - Pure recorded timbre: no synthetic breath/chiff noise layers on top of samples
 */

import { PYTHAGOREAN_CENTS, midiToFreq } from '../constants.js';
import { getInstCoreMidis, getInstExtMidis, getInstMidis, getInstrument, getInstrumentIds } from '../instruments/registry.js';
import { RECORDER_WORKLET_CODE, encodeStereoWav } from './recorders.js';

export { encodeStereoWav };

export class ConcertAudioEngine {
  constructor({ abortSignal, onStatus, onMetroBeat, onRecTick } = {}) {
    this.abortSignal = abortSignal;
    this.onStatus = onStatus || (() => {});
    this.onMetroBeat = onMetroBeat || (() => {});
    this.onRecTick = onRecTick || (() => {});

    this.isClosing = false;
    this.audioCtx = null;
    this.masterGain = null;
    this.metroGain = null;
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.analyser = null;
    this.freqData = null;
    this.mediaStreamDest = null;
    this.oceanGain = null;
    this.oceanSource = null;
    this.oceanBuffer = null;
    this.irCache = new Map();

    this.currentInst = 'piano';
    this.layerInst = 'none';
    this.layerMix = 0.38;
    this.currentSpace = 'hall';
    this.transpose = 0;
    this.brightness = 0.72;
    this.reverbWet = 0.16;
    this.masterVolume = 0.92;
    this.isMuted = false;

    // 3-Pedal State
    this.sustainOn = false;
    this.sostenutoOn = false;
    this.unaCordaOn = false;

    // Expressive & Acoustic Tuning State
    this.tuningA4 = 440;
    this.temperament = 'equal'; // 'equal' | 'pythagorean'
    this.vibratoScale = 1.0;    // 0.0 .. 2.0
    this.pitchBendCents = 0;    // -200 .. +200 cents (Web MIDI pitch wheel or Guzheng bend)

    this.sampleBanks = Object.fromEntries(getInstrumentIds().map(i => [i, new Map()]));
    this.rawByteCache = new Map();       // `${inst}/${midi}` -> ArrayBuffer (pre-fetched before AudioContext unlock)
    this.loopBufferCache = new WeakMap(); // AudioBuffer -> seamless equal-power looped AudioBuffer
    this.ksCache = new Map();
    this.priorityDecodeQueue = new Map();    // inst -> Array<number> (nearest sample MIDIs decoded first)
    this.decodingSamplePromises = new Map(); // `${inst}/${midi}` -> in-flight Promise<AudioBuffer|null>
    this.prefetchPromises = new Map();       // inst -> Promise<void>
    this.fallbackWaveCache = new Map();      // inst -> cached warm PeriodicWave

    // Polyphony management (VoicePool) + active held/sustained maps (keyed by `${inst}:${rawMidi}`)
    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820);
    this.maxVoices = isMobile ? 36 : 64;
    this.activeVoices = [];
    this.heldNotes = new Map();
    this.sustainedNotes = new Set();
    this.sostenutoNotes = new Set();
    this.pendingResumeNotes = new Set();
    this.releasedBeforeResume = new Set();

    // Recording state
    this.isRecording = false;
    this.workletReady = false;
    this.workletInitPromise = null;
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

  _ensureSampleBank(inst) {
    if (!this.sampleBanks[inst]) this.sampleBanks[inst] = new Map();
    return this.sampleBanks[inst];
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
    this.audioCtx = new AudioCtx();

    const limiter = this.audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 14;
    limiter.ratio.value = 4;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.18;

    this.masterGain = this.audioCtx.createGain();
    this.masterGain.gain.value = this.isMuted ? 0 : this.masterVolume;

    // Dedicated Metronome bus straight to destination so woodblock clicks never pollute WAV/WebM recordings
    this.metroGain = this.audioCtx.createGain();
    this.metroGain.gain.value = this.isMuted ? 0 : this.masterVolume;
    this.metroGain.connect(this.audioCtx.destination);

    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = 0.78;
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

    this.dryGain = this.audioCtx.createGain();
    this.wetGain = this.audioCtx.createGain();
    this.convolver = this.audioCtx.createConvolver();
    try { this.convolver.buffer = this.getOrBuildIR(this.currentSpace); } catch {}
    this.updateMix();

    this.dryGain.connect(limiter);
    this.convolver.connect(this.wetGain).connect(limiter);
    limiter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.audioCtx.destination);

    if (this.currentSpace === 'beach') this.syncOceanBed(true);

    this.workletInitPromise = this.setupRecorderWorklet();
    this.loadInstrumentSamples(this.currentInst);
    if (this.layerInst !== 'none') this.loadInstrumentSamples(this.layerInst);
  }

  getSampleRate() {
    return this.audioCtx ? this.audioCtx.sampleRate : 48000;
  }

  getMediaStream() {
    this.init();
    if (!this.audioCtx || !this.masterGain || typeof this.audioCtx.createMediaStreamDestination !== 'function') return null;
    if (!this.mediaStreamDest) {
      this.mediaStreamDest = this.audioCtx.createMediaStreamDestination();
      this.masterGain.connect(this.mediaStreamDest);
    }
    return this.mediaStreamDest.stream;
  }

  getOrBuildIR(type) {
    if (this.irCache.has(type)) return this.irCache.get(type);
    const buf = this.buildIR(type);
    this.irCache.set(type, buf);
    return buf;
  }

  syncOceanBed(active) {
    if (!this.audioCtx || this.audioCtx.state === 'closed' || !this.masterGain) return;
    if (active) {
      if (this.oceanSource) {
        if (this.oceanGain) this.oceanGain.gain.setTargetAtTime(0.14, this.audioCtx.currentTime, 0.25);
        return;
      }
      try {
        if (!this.oceanBuffer) {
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
          this.oceanBuffer = wBuf;
        }
        const ocean = this.audioCtx.createBufferSource();
        ocean.buffer = this.oceanBuffer;
        ocean.loop = true;
        const olp = this.audioCtx.createBiquadFilter();
        olp.type = 'lowpass';
        olp.frequency.value = 460;
        const gain = this.audioCtx.createGain();
        gain.gain.setValueAtTime(0.0001, this.audioCtx.currentTime);
        gain.gain.setTargetAtTime(0.14, this.audioCtx.currentTime, 0.25);
        ocean.connect(olp).connect(gain).connect(this.masterGain);
        ocean.start();
        this.oceanSource = ocean;
        this.oceanGain = gain;
      } catch {}
    } else if (this.oceanSource) {
      const src = this.oceanSource;
      const gain = this.oceanGain;
      this.oceanSource = null;
      this.oceanGain = null;
      try {
        const now = this.audioCtx.currentTime;
        if (gain) {
          this.safeHoldGain(gain.gain, now);
          gain.gain.linearRampToValueAtTime(0, now + 0.22);
        }
        src.onended = () => { try { gain?.disconnect(); } catch {} };
        src.stop(now + 0.25);
      } catch {}
    }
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

  safeHoldGain(gainParam, t, fallbackVal = null) {
    try {
      if (typeof gainParam.cancelAndHoldAtTime === 'function') {
        gainParam.cancelAndHoldAtTime(t);
        return;
      }
    } catch {}
    try {
      const v = (fallbackVal !== null && this.audioCtx && t > this.audioCtx.currentTime + 0.002)
        ? fallbackVal
        : gainParam.value;
      gainParam.cancelScheduledValues(t);
      gainParam.setValueAtTime(Math.max(0.0001, v), t);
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
      hall:   { dur: 1.75, decay: 2.75, lp: 4600, hp: 135, pre: 0.013, erGain: 0.52 },
      studio: { dur: 0.85, decay: 3.8,  lp: 5400, hp: 180, pre: 0.005, erGain: 0.42 },
      beach:  { dur: 1.15, decay: 3.5,  lp: 6000, hp: 170, pre: 0.008, erGain: 0.35 }
    }[type] || { dur: 1.70, decay: 2.8, lp: 4600, hp: 140, pre: 0.012, erGain: 0.50 };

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
  setLayerMix(val) { this.layerMix = Math.max(0, Math.min(1, val)); }
  setTuningA4(hz) { this.tuningA4 = Math.max(400, Math.min(460, Number(hz) || 440)); }
  setTemperament(mode) { this.temperament = mode === 'pythagorean' ? 'pythagorean' : 'equal'; }
  setVibratoScale(val) { this.vibratoScale = Math.max(0, Math.min(2.2, val)); }

  setPitchBend(cents) {
    this.pitchBendCents = Math.max(-250, Math.min(250, cents));
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;
    const now = this.audioCtx.currentTime;
    for (const v of this.activeVoices) {
      if (v.setBend) v.setBend(this.pitchBendCents, now);
    }
  }

  setMasterVolume(val) {
    this.masterVolume = Math.max(0, Math.min(1.2, val));
    if (this.audioCtx && !this.isMuted) {
      if (this.masterGain) this.masterGain.gain.setTargetAtTime(this.masterVolume, this.audioCtx.currentTime, 0.02);
      if (this.metroGain) this.metroGain.gain.setTargetAtTime(this.masterVolume, this.audioCtx.currentTime, 0.02);
    }
  }

  setMuted(muted) {
    this.isMuted = !!muted;
    if (this.audioCtx) {
      const target = this.isMuted ? 0 : this.masterVolume;
      if (this.masterGain) this.masterGain.gain.setTargetAtTime(target, this.audioCtx.currentTime, 0.02);
      if (this.metroGain) this.metroGain.gain.setTargetAtTime(target, this.audioCtx.currentTime, 0.02);
    }
  }

  setSpace(sp) {
    this.currentSpace = sp;
    if (this.audioCtx && this.convolver) {
      this.convolver.buffer = this.getOrBuildIR(sp);
      this.syncOceanBed(sp === 'beach');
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

  _findNearestSampleMidi(inst, targetMidi) {
    const all = getInstMidis(inst);
    if (!all || !all.length) return null;
    let best = all[0];
    let bestDist = Math.abs(all[0] - targetMidi);
    for (let i = 1; i < all.length; i++) {
      const d = Math.abs(all[i] - targetMidi);
      if (d < bestDist) { bestDist = d; best = all[i]; }
    }
    return best;
  }

  /**
   * Silently pre-fetch compressed sample bytes BEFORE the first user click (no AudioContext needed!).
   * Orders core samples outward from middle C (60) so the first clicked keys hit RAM immediately.
   */
  prefetchCoreBytes(inst = 'piano') {
    if (this.isClosing || !inst || inst === 'none') return Promise.resolve();
    if (this.prefetchPromises.has(inst)) return this.prefetchPromises.get(inst);
    const midis = [...getInstCoreMidis(inst)].sort((a, b) => Math.abs(a - 60) - Math.abs(b - 60));
    const CONCURRENCY = 4;
    let cursor = 0;
    const worker = async () => {
      while (cursor < midis.length) {
        const m = midis[cursor++];
        if (this.isClosing) return;
        const cacheKey = `${inst}/${m}`;
        if (this.rawByteCache.has(cacheKey) || this.sampleBanks[inst]?.has(m)) continue;
        try {
          const resp = await fetch(`./assets/samples/${inst}/${m}.mp3`, { signal: this.abortSignal });
          if (!resp.ok) continue;
          const ab = await resp.arrayBuffer();
          if (!this.isClosing) this.rawByteCache.set(cacheKey, ab);
        } catch {}
      }
    };
    const p = Promise.all(Array.from({ length: Math.min(CONCURRENCY, midis.length) }, worker))
      .catch(() => {})
      .finally(() => {
        if (this.prefetchPromises.get(inst) === p) this.prefetchPromises.delete(inst);
      });
    this.prefetchPromises.set(inst, p);
    return p;
  }

  async _decodeSingleSample(inst, midi) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return null;
    const bank = this._ensureSampleBank(inst);
    if (bank.has(midi)) return bank.get(midi);
    const cacheKey = `${inst}/${midi}`;
    if (this.decodingSamplePromises.has(cacheKey)) {
      return this.decodingSamplePromises.get(cacheKey);
    }
    const p = (async () => {
      try {
        let ab = this.rawByteCache.get(cacheKey);
        if (ab) {
          ab = ab.slice(0); // Copy before decodeAudioData detaches the ArrayBuffer
        } else {
          const resp = await fetch(`./assets/samples/${inst}/${midi}.mp3`, { signal: this.abortSignal });
          if (!resp.ok) return null;
          ab = await resp.arrayBuffer();
        }
        if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return null;
        const buf = await this.decodeAudioSafe(ab);
        this._fadeSampleTail(buf);
        bank.set(midi, buf);
        this.rawByteCache.delete(cacheKey);
        return buf;
      } catch {
        return null;
      } finally {
        this.decodingSamplePromises.delete(cacheKey);
      }
    })();
    this.decodingSamplePromises.set(cacheKey, p);
    return p;
  }

  /**
   * Jump the pressed note's nearest sample to #1 in the decode queue for zero-wait first-key attack.
   */
  prioritizeNoteDecode(instId = this.currentInst, midi = 60) {
    if (this.isClosing) return Promise.resolve(null);
    const inst = instId || this.currentInst;
    const targetMidi = this._findNearestSampleMidi(inst, midi);
    if (targetMidi === null) return Promise.resolve(null);
    const bank = this._ensureSampleBank(inst);
    if (bank.has(targetMidi)) return Promise.resolve(bank.get(targetMidi));

    let q = this.priorityDecodeQueue.get(inst);
    if (!q) { q = []; this.priorityDecodeQueue.set(inst, q); }
    const existingIdx = q.indexOf(targetMidi);
    if (existingIdx >= 0) q.splice(existingIdx, 1);
    q.unshift(targetMidi);

    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      return this._decodeSingleSample(inst, targetMidi);
    }
    const cacheKey = `${inst}/${targetMidi}`;
    if (!this.rawByteCache.has(cacheKey)) {
      return fetch(`./assets/samples/${inst}/${targetMidi}.mp3`, { signal: this.abortSignal })
        .then(resp => (resp.ok ? resp.arrayBuffer() : null))
        .then(ab => {
          if (ab && !this.isClosing) this.rawByteCache.set(cacheKey, ab);
          return null;
        })
        .catch(() => null);
    }
    return Promise.resolve(null);
  }

  /**
   * Async helper for multi-track mixer / ensemble: preloads an assigned instrument without switching activeInst.
   */
  async preloadInstrument(instId, timeoutMs = 4500) {
    if (this.isClosing || !instId || instId === 'none') return false;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      await this.prefetchCoreBytes(instId);
      return true;
    }
    await this.loadCoreSamples(instId, timeoutMs);
    return (this.sampleBanks[instId]?.size || 0) > 0;
  }

  // Some recorded MP3s end before their tail fully decays (harp ~2.6% residual): a short raised-cosine
  // fade on the last 25ms prevents an end-of-buffer click when a note rings to the sample's end.
  _fadeSampleTail(buf) {
    if (!buf || typeof buf.getChannelData !== 'function') return;
    const n = Math.min(Math.floor(buf.sampleRate * 0.025), Math.floor(buf.length * 0.1));
    if (n < 16) return;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const d = buf.getChannelData(ch);
      const base = d.length - n;
      for (let i = 0; i < n; i++) d[base + i] *= 0.5 + 0.5 * Math.cos((i / (n - 1)) * Math.PI);
    }
  }

  getSeamlessLoopBuffer(rawBuf, loopCfg) {
    if (!this.audioCtx || !rawBuf || !loopCfg || rawBuf.duration <= 1.2) return null;
    if (this.loopBufferCache.has(rawBuf)) return this.loopBufferCache.get(rawBuf);
    try {
      const sr = rawBuf.sampleRate;
      const nominalStart = Math.floor(rawBuf.length * (loopCfg.startRatio ?? 0.26));
      const endSample = Math.floor(rawBuf.length * (loopCfg.endRatio ?? 0.72));
      // Phase-align the loop start to the loop end (max normalized correlation) so the seam
      // neither cancels (dip) nor sums (+3dB swell) — either one is heard as a periodic "puff".
      const ref = rawBuf.getChannelData(0);
      const targetXfade = Math.floor(sr * 0.055);
      const win = Math.min(2048, targetXfade, Math.floor((endSample - nominalStart) * 0.2));
      const search = Math.min(Math.floor(sr * 0.015), Math.floor(nominalStart * 0.1));
      let startSample = nominalStart;
      let bestR = -2;
      if (win >= 64) {
        let ea = 0;
        for (let k = 0; k < win; k++) { const a = ref[endSample - win + k]; ea += a * a; }
        for (let s = nominalStart - search; s <= nominalStart + search; s++) {
          let num = 0, eb = 0;
          for (let k = 0; k < win; k++) {
            const b = ref[s - win + k];
            num += ref[endSample - win + k] * b;
            eb += b * b;
          }
          const r = num / Math.sqrt(ea * eb + 1e-12);
          if (r > bestR) { bestR = r; startSample = s; }
        }
      }
      const xfade = Math.min(targetXfade, Math.floor((endSample - startSample) * 0.25), Math.floor(startSample * 0.8));
      if (xfade < 128 || endSample <= startSample + xfade) return null;
      // Correlated (phase-aligned) material wants equal-gain; uncorrelated wants equal-power.
      const linMix = Math.max(0, Math.min(1, bestR));
      const outBuf = this.audioCtx.createBuffer(rawBuf.numberOfChannels, endSample, sr);
      for (let ch = 0; ch < rawBuf.numberOfChannels; ch++) {
        const srcData = rawBuf.getChannelData(ch);
        const dstData = outBuf.getChannelData(ch);
        dstData.set(srcData.subarray(0, endSample));
        for (let i = 0; i < xfade; i++) {
          const p = i / xfade;
          const wOut = Math.cos(p * Math.PI * 0.5) * (1 - linMix) + (1 - p) * linMix;
          const wIn = Math.sin(p * Math.PI * 0.5) * (1 - linMix) + p * linMix;
          dstData[endSample - xfade + i] = srcData[endSample - xfade + i] * wOut + srcData[startSample - xfade + i] * wIn;
        }
      }
      const entry = { buffer: outBuf, loopStart: startSample / sr, loopEnd: endSample / sr };
      this.loopBufferCache.set(rawBuf, entry);
      return entry;
    } catch {
      return null;
    }
  }

  async fetchAndDecodeBatch(inst, midis) {
    const bank = this._ensureSampleBank(inst);
    const CONCURRENCY = 6;
    let cursor = 0;
    const takeNextMidi = () => {
      const pq = this.priorityDecodeQueue.get(inst);
      while (pq && pq.length > 0) {
        const pm = pq.shift();
        if (!bank.has(pm)) return pm;
      }
      while (cursor < midis.length) {
        const m = midis[cursor++];
        if (!bank.has(m)) return m;
      }
      return null;
    };
    const worker = async () => {
      while (!this.isClosing && this.audioCtx && this.audioCtx.state !== 'closed') {
        const m = takeNextMidi();
        if (m === null) return;
        await this._decodeSingleSample(inst, m);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, midis.length + 1) }, worker));
  }

  loadCoreSamples(inst, timeoutMs = 3500) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return Promise.resolve();
    const bank = this._ensureSampleBank(inst);
    const coreMidis = getInstCoreMidis(inst);
    const extMidis = getInstExtMidis(inst);
    if (bank.size >= coreMidis.length) return Promise.resolve();

    if (!this.corePromises) this.corePromises = new Map();
    let coreP = this.corePromises.get(inst);
    if (!coreP) {
      coreP = (async () => {
        await this.fetchAndDecodeBatch(inst, coreMidis);
        const info = getInstrument(inst);
        if (!this.isClosing && bank.size > 0 && this.currentInst === inst) {
          if (extMidis.length > 0) {
            this.onStatus(`${info?.label || inst}核心音色已就绪 (${bank.size}点) · 后台补全全音域...`);
          } else {
            this.onStatus(`实录音源就绪 (${info?.sampleLabel || inst} · ${bank.size}点)`);
          }
        } else if (!this.isClosing && bank.size === 0) {
          this.corePromises.delete(inst);
        }
        if (extMidis.length > 0 && !this.isClosing) {
          this.fetchAndDecodeBatch(inst, extMidis).then(() => {
            if (!this.isClosing && bank.size > 0 && this.currentInst === inst) {
              this.onStatus(`实录音源就绪 (${info?.sampleLabel || inst} · ${bank.size}点)`);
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
    const key = `${inst}_${midi}_${Math.round(bright * 10)}_${this.tuningA4}`;
    if (this.ksCache.has(key)) return this.ksCache.get(key);
    const freq = midiToFreq(midi, this.tuningA4, this.temperament);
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

  _computeTuningCents(midi) {
    let cents = 1200 * Math.log2(this.tuningA4 / 440);
    if (this.temperament === 'pythagorean') {
      cents += PYTHAGOREAN_CENTS[((midi % 12) + 12) % 12] || 0;
    }
    return cents;
  }

  _enforceVoiceLimit() {
    while (this.activeVoices.length >= this.maxVoices) {
      let victimIdx = this.activeVoices.findIndex(v => v.released);
      if (victimIdx < 0) victimIdx = this.activeVoices.findIndex(v => v.isLayer);
      if (victimIdx < 0) victimIdx = 0;
      const [victim] = this.activeVoices.splice(victimIdx, 1);
      try { victim.stop(true); } catch {}
    }
  }

  _registerVoice(voiceObj, isLayer) {
    voiceObj.released = false;
    voiceObj.isLayer = isLayer;
    this.activeVoices.push(voiceObj);
    return voiceObj;
  }

  _unregisterVoice(voiceObj) {
    const idx = this.activeVoices.indexOf(voiceObj);
    if (idx >= 0) this.activeVoices.splice(idx, 1);
  }

  _pruneChokedHeldNotes(chokedVoice) {
    for (const [k, entry] of this.heldNotes.entries()) {
      if (entry.voices.includes(chokedVoice) && entry.voices.every(v => v._choked)) {
        this.heldNotes.delete(k);
        this.sustainedNotes.delete(k);
        this.sostenutoNotes.delete(k);
      }
    }
  }

  _getFallbackPeriodicWave(inst) {
    if (!this.audioCtx || typeof this.audioCtx.createPeriodicWave !== 'function') return null;
    const key = inst || 'piano';
    if (this.fallbackWaveCache.has(key)) return this.fallbackWaveCache.get(key);
    // Warm multi-harmonic acoustic spectra (eliminates harsh raw triangle/sawtooth buzz)
    const harmonics = {
      piano:  [0, 1.0, 0.44, 0.21, 0.10, 0.048, 0.022, 0.010, 0.004],
      violin: [0, 1.0, 0.52, 0.28, 0.14, 0.06, 0.025],
      dizi:   [0, 1.0, 0.28, 0.09, 0.025],
      horn:   [0, 1.0, 0.62, 0.34, 0.16, 0.06]
    }[key] || [0, 1.0, 0.42, 0.18, 0.08, 0.035, 0.014];
    try {
      const real = new Float32Array(harmonics.length);
      const imag = new Float32Array(harmonics);
      const wave = this.audioCtx.createPeriodicWave(real, imag, { disableNormalization: false });
      this.fallbackWaveCache.set(key, wave);
      return wave;
    } catch {
      return null;
    }
  }

  _applyGuzhengCrossDamping(inst, midi, whenSec) {
    if (inst !== 'guzheng') return;
    // 1) Gentle same-pitch/same-string cross-damping on rapid repeated plucks or back-and-forth glissando
    const ringingSameInst = [];
    for (const v of this.activeVoices) {
      if (v.inst !== 'guzheng' || v._crossDamped) continue;
      if (v.midi === midi && typeof v.crossDamp === 'function') {
        v.crossDamp(whenSec, 0.072);
      } else {
        ringingSameInst.push(v);
      }
    }
    // 2) Keep rapid 21-string 2D glissandos airy & clear by softly trimming oldest excess ringing tails
    const MAX_GUZHENG_RING = 12;
    if (ringingSameInst.length >= MAX_GUZHENG_RING) {
      const excess = ringingSameInst.length - MAX_GUZHENG_RING + 1;
      for (let i = 0; i < excess; i++) {
        if (typeof ringingSameInst[i].crossDamp === 'function') {
          ringingSameInst[i].crossDamp(whenSec, 0.20);
        }
      }
    }
  }

  /**
   * Enforce physical acoustic polyphony limits:
   * - Monophonic wind/brass (Dizi, Horn): strictly 1 active voice per tube; simultaneous notes within 15ms
   *   obey Top-Note Melody Priority (higher pitch wins, lower chord notes suppressed); sequential notes
   *   smoothly choke any sounding or releasing tail over monoChokeSec (~24ms) with zero click.
   * - Bounded-polyphony instruments (e.g. Violin maxPolyphony: 2): preserve double-stops while keeping top
   *   melody/harmony lines clean instead of stacking 5-note piano chords.
   * Returns true if the incoming note should be suppressed.
   */
  _enforceInstrumentPolyphony(inst, midi, whenSec, isLayer, ac) {
    const CHORD_WINDOW_SEC = 0.015;
    const samePool = this.activeVoices.filter(v => v.inst === inst && !!v.isLayer === isLayer && !v._choked);

    if (ac.monophonic) {
      const fadeSec = Math.max(0.012, ac.monoChokeSec ?? 0.024);
      // Top-Note Melody Priority within simultaneous chord window
      for (const v of samePool) {
        if (!v.released && Math.abs(whenSec - v.startTime) <= CHORD_WINDOW_SEC && v.midi > midi) {
          return true;
        }
      }
      for (const v of samePool) {
        if (typeof v.choke === 'function') v.choke(whenSec, fadeSec);
        else v.stop(true, whenSec);
      }
      return false;
    }

    if (typeof ac.maxPolyphony === 'number' && ac.maxPolyphony > 0) {
      const fadeSec = Math.max(0.016, ac.polyChokeSec ?? 0.036);
      const simulHigher = samePool.filter(
        v => !v.released && Math.abs(whenSec - v.startTime) <= CHORD_WINDOW_SEC && v.midi > midi
      );
      if (simulHigher.length >= ac.maxPolyphony) {
        return true;
      }
      if (samePool.length >= ac.maxPolyphony) {
        // Prefer choking already-releasing tails first, then lowest simultaneous chord notes, then oldest
        const victims = [...samePool].sort((a, b) => {
          if (!!a.released !== !!b.released) return a.released ? -1 : 1;
          const aSim = Math.abs(whenSec - a.startTime) <= CHORD_WINDOW_SEC;
          const bSim = Math.abs(whenSec - b.startTime) <= CHORD_WINDOW_SEC;
          if (aSim && bSim) return a.midi - b.midi;
          return a.startTime - b.startTime;
        });
        const needChoke = samePool.length - ac.maxPolyphony + 1;
        for (let i = 0; i < needChoke && i < victims.length; i++) {
          if (typeof victims[i].choke === 'function') victims[i].choke(whenSec, fadeSec);
          else victims[i].stop(true, whenSec);
        }
      }
    }
    return false;
  }

  createVoiceForInst(inst, midi, vel, gainScale = 1.0, startTime = null, trackKey = null) {
    const def = getInstrument(inst);
    const ac = def.acoustics || {};
    const isLayer = gainScale < 0.8;
    const now = startTime !== null ? Math.max(this.audioCtx.currentTime, startTime) : this.audioCtx.currentTime;

    if (this._enforceInstrumentPolyphony(inst, midi, now, isLayer, ac)) {
      return null;
    }
    this._enforceVoiceLimit();

    const freq = midiToFreq(midi, this.tuningA4, this.temperament);
    const smp = this.getNearestSample(inst, midi);
    const unaActive = this.unaCordaOn && ac.unaCorda;

    if (inst === 'guzheng') {
      this._applyGuzhengCrossDamping(inst, midi, now);
    }

    if (smp) {
      const src = this.audioCtx.createBufferSource();
      const seamlessLoop = ac.sustainLoop ? this.getSeamlessLoopBuffer(smp.buffer, ac.sustainLoop) : null;
      if (seamlessLoop) {
        src.buffer = seamlessLoop.buffer;
        src.loop = true;
        src.loopStart = seamlessLoop.loopStart;
        src.loopEnd = seamlessLoop.loopEnd;
      } else {
        src.buffer = smp.buffer;
      }
      src.playbackRate.value = Math.pow(2, (midi - smp.midi) / 12);

      const microDetune = (Math.random() - 0.5) * (inst === 'piano' ? 1.8 : 1.4);
      const baseDetune = microDetune + this._computeTuningCents(midi);
      src.detune.setValueAtTime(baseDetune + this.pitchBendCents, now);

      const eqNode = this.audioCtx.createBiquadFilter();
      const eq = ac.eq || { type: 'highshelf', freq: 3400, brightBase: 0.72, brightGain: 4.0, velGain: 3.0 };
      eqNode.type = eq.type;
      eqNode.frequency.value = eq.freq;
      if (eq.Q) eqNode.Q.value = eq.Q;
      if (eq.type === 'peaking') {
        eqNode.gain.value = (eq.brightScale ?? 1.8) * this.brightness + (vel - 0.6) * (eq.velGain ?? 1.4);
      } else {
        eqNode.gain.value = (this.brightness - (eq.brightBase ?? 0.72)) * (eq.brightGain ?? 4.0) + (vel - 0.65) * (eq.velGain ?? 3.0);
      }

      const dynGain = Math.pow(Math.max(0.08, Math.min(1.0, vel)), 1.32) * gainScale * (unaActive ? ac.unaCorda.gainScale : 1.0);
      const gainBoost = ac.gainBoost ?? 1.0;
      const peakAmp = dynGain * gainBoost;
      const attackDur = Math.max(0.006, ac.attack ?? 0.006);
      const ng = this.audioCtx.createGain();
      ng.gain.setValueAtTime(0.0001, now);
      ng.gain.linearRampToValueAtTime(peakAmp, now + attackDur);

      const panWidth = ac.panWidth ?? 0.34;
      const panSpread = ac.panSpread ?? 32;
      const pan = this.createSafePanner(Math.max(-panWidth, Math.min(panWidth, (midi - 60) / panSpread)));

      let vibOsc = null;
      if (ac.vibrato && this.vibratoScale > 0.02) {
        vibOsc = this.audioCtx.createOscillator();
        const vibDepth = this.audioCtx.createGain();
        vibOsc.frequency.value = ac.vibrato.rate + (Math.random() - 0.5) * 0.25;
        vibDepth.gain.setValueAtTime(0.0, now);
        vibDepth.gain.linearRampToValueAtTime(ac.vibrato.depthCents * this.vibratoScale, now + ac.vibrato.rampSec);
        vibOsc.connect(vibDepth).connect(src.detune);
        vibOsc.start(now);
      }

      if (unaActive) {
        const softLp = this.audioCtx.createBiquadFilter();
        softLp.type = 'lowpass';
        softLp.frequency.value = ac.unaCorda.lowpassFreq || 3100;
        src.connect(eqNode).connect(softLp).connect(ng).connect(pan);
      } else {
        src.connect(eqNode).connect(ng).connect(pan);
      }
      pan.connect(this.dryGain);
      pan.connect(this.convolver);
      src.start(now);

      const ctxRef = this.audioCtx;
      const engineRef = this;
      const isNaturalRing = !!ac.naturalRing || (typeof ac.noDamperAboveMidi === 'number' && midi >= ac.noDamperAboveMidi);
      const releaseDur = ac.release ?? 0.34;
      const damperTwoStage = !!ac.damperTwoStage;
      const minManualRing = ac.minManualRingSec || 0;
      const attackEnd = now + attackDur + 0.004;
      let stopped = false;
      let ended = false;
      let srcStopScheduled = false;
      const scheduleStopOnce = (stopSec) => {
        if (srcStopScheduled) return;
        srcStopScheduled = true;
        try { src.stop(stopSec); } catch {}
        try { if (vibOsc) vibOsc.stop(stopSec + 0.005); } catch {}
      };
      // Safety ceiling for looped voices in case a note-off event is dropped (fades out cleanly, never hard-cuts)
      let ceilingTimer = null;
      const voiceObj = {
        inst,
        midi,
        startTime: now,
        trackKey,
        isNaturalRing,
        _crossDamped: false,
        _choked: false,
        setBend(cents, t) {
          if (stopped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          try { src.detune.setTargetAtTime(baseDetune + cents, t, 0.015); } catch {}
        },
        choke(chokeAt = null, fadeSec = 0.024) {
          if (voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._choked = true;
          voiceObj.released = true;
          stopped = true;
          if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
          engineRef._unregisterVoice(voiceObj);
          engineRef._pruneChokedHeldNotes(voiceObj);
          try {
            const rawT = chokeAt !== null ? Math.max(ctxRef.currentTime, chokeAt) : ctxRef.currentTime;
            // If lookahead-scheduled voice hasn't started yet and is choked at/before onset, silence with zero blip
            if (ctxRef.currentTime < now && rawT <= now + 0.002) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, ctxRef.currentTime);
              scheduleStopOnce(now + 0.001);
              return;
            }
            const t = Math.max(ctxRef.currentTime, rawT);
            const dur = Math.max(0.012, fadeSec);
            engineRef.safeHoldGain(ng.gain, t, peakAmp);
            ng.gain.linearRampToValueAtTime(0, t + dur);
            scheduleStopOnce(t + dur + 0.015);
          } catch {}
        },
        crossDamp(dampAt = null, fadeSec = 0.072) {
          if (stopped || voiceObj._crossDamped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._crossDamped = true;
          voiceObj.released = true;
          stopped = true;
          try {
            const rawT = dampAt !== null ? Math.max(ctxRef.currentTime, dampAt) : ctxRef.currentTime;
            const t = Math.max(rawT, attackEnd);
            engineRef.safeHoldGain(ng.gain, t, peakAmp);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + fadeSec);
            ng.gain.linearRampToValueAtTime(0, t + fadeSec + 0.014);
            scheduleStopOnce(t + fadeSec + 0.028);
          } catch {}
        },
        stop(fast, stopAt = null) {
          if (stopped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          stopped = true;
          if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
          try {
            // If cancelling a lookahead-scheduled voice that has not even started yet, silence cleanly with zero blip
            if (fast && stopAt === null && ctxRef.currentTime < now) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, ctxRef.currentTime);
              scheduleStopOnce(now + 0.001);
              return;
            }
            const rawT = stopAt !== null ? Math.max(ctxRef.currentTime, stopAt) : ctxRef.currentTime;
            // Never cancel a lookahead note's attack ramp before it begins; for manual piano clicks keep natural minimum ring
            const floorT = (!fast && stopAt === null && minManualRing > 0)
              ? Math.max(attackEnd, now + minManualRing)
              : attackEnd;
            const t = Math.max(rawT, floorT);

            engineRef.safeHoldGain(ng.gain, t, peakAmp);
            if (fast) {
              const rel = 0.045;
              ng.gain.exponentialRampToValueAtTime(0.0001, t + rel);
              ng.gain.linearRampToValueAtTime(0, t + rel + 0.012);
              scheduleStopOnce(t + rel + 0.025);
            } else if (damperTwoStage) {
              // Authentic concert grand felt-damper release: gentle initial damping + lingering soundboard warmth
              const stage1 = Math.max(0.14, releaseDur * 0.32);
              const curRef = Math.max(0.002, stopAt === null ? ng.gain.value : peakAmp);
              ng.gain.exponentialRampToValueAtTime(Math.max(0.0004, curRef * 0.28), t + stage1);
              ng.gain.exponentialRampToValueAtTime(0.0001, t + releaseDur);
              ng.gain.linearRampToValueAtTime(0, t + releaseDur + 0.020);
              scheduleStopOnce(t + releaseDur + 0.035);
            } else {
              ng.gain.exponentialRampToValueAtTime(0.0001, t + releaseDur);
              ng.gain.linearRampToValueAtTime(0, t + releaseDur + 0.015);
              scheduleStopOnce(t + releaseDur + 0.03);
            }
          } catch {}
        }
      };
      if (src.loop) {
        ceilingTimer = setTimeout(() => voiceObj.stop(true), 18000);
      }
      src.onended = () => {
        ended = true;
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        engineRef._unregisterVoice(voiceObj);
        engineRef._pruneChokedHeldNotes(voiceObj);
        try { if (vibOsc) vibOsc.stop(); } catch {}
        try { pan.disconnect(); } catch {}
      };
      return this._registerVoice(voiceObj, isLayer);
    }

    // Immediate zero-latency Karplus-Strong fallback for plucked strings (only if samples not yet decoded)
    if (ac.pluckFallback) {
      const src = this.audioCtx.createBufferSource();
      src.buffer = this.getPluckBuffer(inst, midi, this.brightness);
      const peakAmp = vel * 0.90 * gainScale;
      const attackDur = Math.max(0.006, ac.attack ?? 0.006);
      const ng = this.audioCtx.createGain();
      ng.gain.setValueAtTime(0.0001, now);
      ng.gain.linearRampToValueAtTime(peakAmp, now + attackDur);
      const pan = this.createSafePanner(Math.max(-0.45, Math.min(0.45, (midi - 60) / 30)));
      src.connect(ng).connect(pan);
      pan.connect(this.dryGain); pan.connect(this.convolver);
      src.start(now);
      const ctxRef = this.audioCtx;
      const engineRef = this;
      const attackEnd = now + attackDur + 0.004;
      let stopped = false;
      let ended = false;
      let srcStopScheduled = false;
      const scheduleStopOnce = (stopSec) => {
        if (srcStopScheduled) return;
        srcStopScheduled = true;
        try { src.stop(stopSec); } catch {}
      };
      const voiceObj = {
        inst,
        midi,
        startTime: now,
        trackKey,
        isNaturalRing: true,
        _crossDamped: false,
        _choked: false,
        choke(chokeAt = null, fadeSec = 0.024) {
          if (voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._choked = true;
          voiceObj.released = true;
          stopped = true;
          engineRef._unregisterVoice(voiceObj);
          engineRef._pruneChokedHeldNotes(voiceObj);
          try {
            const rawT = chokeAt !== null ? Math.max(ctxRef.currentTime, chokeAt) : ctxRef.currentTime;
            if (ctxRef.currentTime < now && rawT <= now + 0.002) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, ctxRef.currentTime);
              scheduleStopOnce(now + 0.001);
              return;
            }
            const t = Math.max(ctxRef.currentTime, rawT);
            const dur = Math.max(0.012, fadeSec);
            engineRef.safeHoldGain(ng.gain, t, peakAmp);
            ng.gain.linearRampToValueAtTime(0, t + dur);
            scheduleStopOnce(t + dur + 0.015);
          } catch {}
        },
        crossDamp(dampAt = null, fadeSec = 0.072) {
          if (stopped || voiceObj._crossDamped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._crossDamped = true;
          voiceObj.released = true;
          stopped = true;
          try {
            const rawT = dampAt !== null ? Math.max(ctxRef.currentTime, dampAt) : ctxRef.currentTime;
            const t = Math.max(rawT, attackEnd);
            engineRef.safeHoldGain(ng.gain, t, peakAmp);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + fadeSec);
            ng.gain.linearRampToValueAtTime(0, t + fadeSec + 0.012);
            scheduleStopOnce(t + fadeSec + 0.024);
          } catch {}
        },
        stop(fast, stopAt = null) {
          if (stopped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          stopped = true;
          try {
            if (fast && stopAt === null && ctxRef.currentTime < now) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, ctxRef.currentTime);
              scheduleStopOnce(now + 0.001);
              return;
            }
            const rawT = stopAt !== null ? Math.max(ctxRef.currentTime, stopAt) : ctxRef.currentTime;
            const t = Math.max(rawT, attackEnd);
            const rel = fast ? 0.04 : 0.80;
            engineRef.safeHoldGain(ng.gain, t, peakAmp);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + rel);
            ng.gain.linearRampToValueAtTime(0, t + rel + 0.012);
            scheduleStopOnce(t + rel + 0.02);
          } catch {}
        }
      };
      src.onended = () => {
        ended = true;
        engineRef._unregisterVoice(voiceObj);
        try { pan.disconnect(); } catch {}
      };
      return this._registerVoice(voiceObj, isLayer);
    }

    // Warm, filtered multi-harmonic acoustic fallback synth during brief ms decode window (never overlaps decoded samples)
    const bus = this.audioCtx.createGain();
    const peakGain = Math.max(0.16, Math.min(0.60, vel * 0.50 * gainScale * (unaActive ? 0.78 : 1.0)));
    const attackDur = inst === 'violin' ? 0.042 : (inst === 'dizi' ? 0.024 : 0.008);
    bus.gain.setValueAtTime(0.0001, now);
    bus.gain.linearRampToValueAtTime(peakGain, now + attackDur);
    if (inst === 'piano') {
      bus.gain.exponentialRampToValueAtTime(Math.max(0.001, peakGain * 0.42), now + 0.55);
      bus.gain.exponentialRampToValueAtTime(0.0008, now + 2.85);
    }

    const wave = this._getFallbackPeriodicWave(inst);
    const o1 = this.audioCtx.createOscillator();
    if (wave) o1.setPeriodicWave(wave);
    else o1.type = 'sine';
    o1.frequency.value = freq;
    o1.detune.setValueAtTime(this.pitchBendCents - (inst === 'piano' ? 0.7 : 0), now);

    // Subtle detuned unison/body harmonic pair for acoustic piano warmth (zero harsh triangle buzz)
    const o2 = this.audioCtx.createOscillator();
    if (inst === 'piano' && wave) o2.setPeriodicWave(wave);
    else o2.type = 'sine';
    o2.frequency.value = inst === 'piano' ? freq : freq * 2;
    o2.detune.setValueAtTime(this.pitchBendCents + (inst === 'piano' ? 1.3 : 0), now);
    const o2g = this.audioCtx.createGain();
    o2g.gain.value = inst === 'piano' ? 0.36 : 0.14;

    const lp = this.audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = inst === 'piano' ? 0.72 : 0.65;
    if (inst === 'piano') {
      const startCut = Math.min(5400, Math.max(900, freq * (2.6 + vel * 2.8 + this.brightness * 1.4)));
      const tailCut = Math.min(1850, Math.max(480, freq * 1.85));
      lp.frequency.setValueAtTime(unaActive ? startCut * 0.72 : startCut, now);
      lp.frequency.exponentialRampToValueAtTime(unaActive ? tailCut * 0.78 : tailCut, now + 0.50);
    } else {
      lp.frequency.value = Math.min(4800, Math.max(700, freq * (3.2 + this.brightness * 1.2)));
    }

    const panWidth = ac.panWidth ?? 0.34;
    const panSpread = ac.panSpread ?? 32;
    const pan = this.createSafePanner(Math.max(-panWidth, Math.min(panWidth, (midi - 60) / panSpread)));

    o1.connect(lp);
    o2.connect(o2g).connect(lp);
    lp.connect(bus).connect(pan);
    pan.connect(this.dryGain);
    pan.connect(this.convolver);
    o1.start(now);
    o2.start(now);
    const maxFallbackDur = inst === 'piano' ? 3.2 : 10.0;

    const ctxRef = this.audioCtx;
    const engineRef = this;
    const attackEnd = now + attackDur + 0.004;
    let stopped = false;
    let ended = false;
    let oscStopScheduled = false;
    const scheduleStopOnce = (stopSec) => {
      if (oscStopScheduled) return;
      oscStopScheduled = true;
      try { o1.stop(stopSec); } catch {}
      try { o2.stop(stopSec); } catch {}
    };
    let ceilingTimer = null;
    const voiceObj = {
      inst,
      midi,
      startTime: now,
      trackKey,
      isNaturalRing: false,
      _choked: false,
      setBend(cents, t) {
        if (stopped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
        try {
          o1.detune.setTargetAtTime(cents - (inst === 'piano' ? 0.7 : 0), t, 0.015);
          o2.detune.setTargetAtTime(cents + (inst === 'piano' ? 1.3 : 0), t, 0.015);
        } catch {}
      },
      choke(chokeAt = null, fadeSec = 0.024) {
        if (voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
        voiceObj._choked = true;
        voiceObj.released = true;
        stopped = true;
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        engineRef._unregisterVoice(voiceObj);
        engineRef._pruneChokedHeldNotes(voiceObj);
        try {
          const rawT = chokeAt !== null ? Math.max(ctxRef.currentTime, chokeAt) : ctxRef.currentTime;
          if (ctxRef.currentTime < now && rawT <= now + 0.002) {
            bus.gain.cancelScheduledValues(0);
            bus.gain.setValueAtTime(0, ctxRef.currentTime);
            scheduleStopOnce(now + 0.001);
            return;
          }
          const t = Math.max(ctxRef.currentTime, rawT);
          const dur = Math.max(0.012, fadeSec);
          engineRef.safeHoldGain(bus.gain, t, peakGain);
          bus.gain.linearRampToValueAtTime(0, t + dur);
          scheduleStopOnce(t + dur + 0.015);
        } catch {}
      },
      stop(fast, stopAt = null) {
        if (stopped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
        stopped = true;
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        try {
          if (fast && stopAt === null && ctxRef.currentTime < now) {
            bus.gain.cancelScheduledValues(0);
            bus.gain.setValueAtTime(0, ctxRef.currentTime);
            scheduleStopOnce(now + 0.001);
            return;
          }
          const rawT = stopAt !== null ? Math.max(ctxRef.currentTime, stopAt) : ctxRef.currentTime;
          const t = Math.max(rawT, attackEnd);
          const rel = fast ? 0.042 : (inst === 'piano' ? 0.38 : 0.26);
          engineRef.safeHoldGain(bus.gain, t, peakGain);
          bus.gain.exponentialRampToValueAtTime(0.0001, t + rel);
          bus.gain.linearRampToValueAtTime(0, t + rel + 0.014);
          scheduleStopOnce(t + rel + 0.028);
        } catch {}
      }
    };
    ceilingTimer = setTimeout(() => voiceObj.stop(true), Math.round(maxFallbackDur * 1000));
    o1.onended = () => {
      ended = true;
      if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
      engineRef._unregisterVoice(voiceObj);
      try { o2.stop(); } catch {}
      try { pan.disconnect(); } catch {}
    };
    return this._registerVoice(voiceObj, isLayer);
  }

  _noteKey(inst, rawMidi, trackKey = null) {
    if (trackKey !== null && trackKey !== undefined) {
      return `${inst}:t${trackKey}:${rawMidi}`;
    }
    return `${inst}:${rawMidi}`;
  }

  _startVoices(rawMidi, vel, { when = null, instOverride = null, instrumentId = null, trackKey = null } = {}) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return;
    const explicitInst = instrumentId || instOverride || null;
    const inst = explicitInst || this.currentInst;
    const key = this._noteKey(inst, rawMidi, trackKey);
    const midi = rawMidi + this.transpose;

    this.sustainedNotes.delete(key);
    this.sostenutoNotes.delete(key);
    if (this.heldNotes.has(key)) {
      this.heldNotes.get(key).stop(true, false, when);
      this.heldNotes.delete(key);
    }

    const humanVel = Math.max(0.08, Math.min(1.0, vel * (0.975 + Math.random() * 0.05)));
    const voices = [];
    const primaryVoice = this.createVoiceForInst(inst, midi, humanVel, 1.0, when, trackKey);
    if (primaryVoice) voices.push(primaryVoice);
    if (!explicitInst && this.layerInst !== 'none' && this.layerInst !== inst && this.layerMix > 0.01) {
      const layerVoice = this.createVoiceForInst(this.layerInst, midi, humanVel * 0.85, this.layerMix, when, trackKey);
      if (layerVoice) voices.push(layerVoice);
    }

    if (!voices.length) return;

    this.heldNotes.set(key, {
      rawMidi,
      inst,
      trackKey,
      voices,
      stop(fast, respectNaturalRing = false, stopAt = null) {
        voices.forEach(v => {
          if (respectNaturalRing && v.isNaturalRing) return;
          v.stop(fast, stopAt);
        });
      }
    });
  }

  playNote(rawMidi, vel = 0.85, opts = {}) {
    if (this.isClosing) return;
    const explicitInst = opts.instrumentId || opts.instOverride || null;
    const inst = explicitInst || this.currentInst;
    const soundingMidi = rawMidi + this.transpose;
    const nearestMidi = this._findNearestSampleMidi(inst, soundingMidi);
    const needsPriorityDecode = nearestMidi !== null && !this.sampleBanks[inst]?.has(nearestMidi);
    // Queue pressed note's nearest sample #1 BEFORE init() launches batch decode
    if (needsPriorityDecode) this.prioritizeNoteDecode(inst, soundingMidi);

    this.unlock();
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;

    if (needsPriorityDecode) this.prioritizeNoteDecode(inst, soundingMidi);
    if (explicitInst) this.loadInstrumentSamples(explicitInst);

    if (this.audioCtx.state !== 'running') {
      const ctx = this.audioCtx;
      const key = this._noteKey(inst, rawMidi, opts.trackKey ?? null);
      this.pendingResumeNotes.add(key);
      this.releasedBeforeResume.delete(key);
      ctx.resume().then(() => {
        this.pendingResumeNotes.delete(key);
        if (this.isClosing || this.audioCtx !== ctx || ctx.state !== 'running') return;
        this._iosUnlocked = true;
        this._startVoices(rawMidi, vel, opts);
        if (this.releasedBeforeResume.has(key)) {
          this.releasedBeforeResume.delete(key);
          setTimeout(() => {
            if (this.heldNotes.has(key) && !this.sustainOn) {
              this.releaseNote(rawMidi, { instOverride: explicitInst, trackKey: opts.trackKey ?? null });
            }
          }, 260);
        }
      }).catch(() => {
        this.pendingResumeNotes.delete(key);
        this.releasedBeforeResume.delete(key);
      });
      return;
    }

    this._startVoices(rawMidi, vel, opts);
  }

  noteOn(rawMidi, vel = 0.85, opts = {}) {
    return this.playNote(rawMidi, vel, opts);
  }

  releaseNote(rawMidi, opts = {}) {
    const explicitInst = opts.instrumentId || opts.instOverride || null;
    const inst = explicitInst || this.currentInst;
    const key = this._noteKey(inst, rawMidi, opts.trackKey ?? null);
    if (this.pendingResumeNotes.has(key)) {
      this.releasedBeforeResume.add(key);
      if (opts.force) this.pendingResumeNotes.delete(key);
      return;
    }
    const entry = this.heldNotes.get(key);
    if (!entry) return;
    if (opts.force) {
      this.sustainedNotes.delete(key);
      this.sostenutoNotes.delete(key);
      entry.voices.forEach(v => { v.released = true; });
      entry.stop(opts.fast !== false, false, opts.when ?? null);
      this.heldNotes.delete(key);
      return;
    }
    const def = getInstrument(inst);
    const isMono = !!def?.acoustics?.monophonic;
    const useSustain = !isMono && this.sustainOn && (!explicitInst || (opts.respectSustain && inst === 'piano'));
    if (useSustain) {
      this.sustainedNotes.add(key);
      return;
    }
    if (!isMono && this.sostenutoNotes.has(key)) return;
    entry.voices.forEach(v => { v.released = true; });
    entry.stop(!!opts.fast, true, opts.when ?? null);
    this.heldNotes.delete(key);
  }

  noteOff(rawMidi, opts = {}) {
    return this.releaseNote(rawMidi, opts);
  }

  /**
   * Immediately silences all held, sustained, and ringing voices belonging to a specific mixer/looper trackKey.
   */
  releaseTrackVoices(trackKey, { fast = true, when = null } = {}) {
    if (trackKey === null || trackKey === undefined) return;
    const tag = `:t${trackKey}:`;
    for (const key of [...this.heldNotes.keys()]) {
      if (key.includes(tag)) {
        const entry = this.heldNotes.get(key);
        this.sustainedNotes.delete(key);
        this.sostenutoNotes.delete(key);
        this.pendingResumeNotes.delete(key);
        this.releasedBeforeResume.delete(key);
        if (entry) {
          entry.voices.forEach(v => { v.released = true; });
          try { entry.stop(fast, false, when); } catch {}
        }
        this.heldNotes.delete(key);
      }
    }
    for (const v of [...this.activeVoices]) {
      if (v.trackKey === trackKey) {
        v.released = true;
        try { v.stop(fast, when); } catch {}
      }
    }
  }

  setSustain(on, when = null) {
    this.sustainOn = !!on;
    if (!on) {
      this.sustainedNotes.forEach(key => {
        if (this.sostenutoNotes.has(key)) return;
        const entry = this.heldNotes.get(key);
        if (entry) {
          entry.voices.forEach(v => { v.released = true; });
          entry.stop(false, true, when);
          this.heldNotes.delete(key);
        }
      });
      this.sustainedNotes.clear();
    }
  }

  setSostenuto(on) {
    const next = !!on;
    if (next && !this.sostenutoOn) {
      this.sostenutoNotes.clear();
      this.heldNotes.forEach((_, key) => {
        if (!this.sustainedNotes.has(key)) this.sostenutoNotes.add(key);
      });
    } else if (!next && this.sostenutoOn) {
      this.sostenutoNotes.forEach(key => {
        if (this.sustainOn) {
          this.sustainedNotes.add(key);
          return;
        }
        const entry = this.heldNotes.get(key);
        if (entry) {
          entry.voices.forEach(v => { v.released = true; });
          entry.stop(false, true);
          this.heldNotes.delete(key);
        }
      });
      this.sostenutoNotes.clear();
    }
    this.sostenutoOn = next;
  }

  setUnaCorda(on) {
    this.unaCordaOn = !!on;
  }

  stopAllNotes() {
    this.heldNotes.forEach(h => { try { h.stop(true); } catch {} });
    this.heldNotes.clear();
    this.sustainedNotes.clear();
    this.sostenutoNotes.clear();
    this.activeVoices.splice(0).forEach(v => { try { v.stop(true); } catch {} });
  }

  getActiveSoundingMidis(displayNotesSet) {
    const set = new Set();
    displayNotesSet.forEach(m => set.add(m + this.transpose));
    this.sustainedNotes.forEach(key => {
      const m = parseInt(key.split(':').pop(), 10);
      if (!Number.isNaN(m)) set.add(m + this.transpose);
    });
    this.sostenutoNotes.forEach(key => {
      const m = parseInt(key.split(':').pop(), 10);
      if (!Number.isNaN(m)) set.add(m + this.transpose);
    });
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
    return sum / (n * 255);
  }

  // ---- AudioWorklet Stereo WAV Recording ----
  async startRecording() {
    this.unlock();
    if (!this.audioCtx) return false;
    if (!this.workletReady && this.workletInitPromise) {
      await Promise.race([this.workletInitPromise, new Promise(r => setTimeout(r, 450))]);
    }
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return false;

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
    this.recChunksL = [];
    this.recChunksR = [];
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
    gain.connect(this.metroGain || this.audioCtx.destination);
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
    this.syncOceanBed(false);
    this.stopAllNotes();
    this.irCache.clear();
    this.ksCache.clear();
    this.fallbackWaveCache.clear();
    this.priorityDecodeQueue.clear();
    this.decodingSamplePromises.clear();
    this.prefetchPromises.clear();
    try { if (this.workletNode) { this.workletNode.disconnect(); this.workletNode = null; } } catch {}
    try { if (this.metroGain) { this.metroGain.disconnect(); this.metroGain = null; } } catch {}
    try { if (this.audioCtx && this.audioCtx.state !== 'closed') this.audioCtx.close().catch(() => {}); } catch {}
  }
}
