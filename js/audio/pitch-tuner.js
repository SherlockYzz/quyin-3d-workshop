/**
 * Real-Time Microphone Pitch Detection Engine (3D Tuner & Acoustic Practice Bridge):
 * - Zero external dependencies: pure Web Audio `getUserMedia` + `AnalyserNode` + YIN autocorrelation
 * - Parabolic interpolation for sub-cent tuning precision (±50 cents meter, synced to concert A4)
 * - Debounced stable pitch detection feeds 3D stage highlight, Wait-Mode practice, and Ear Trainer
 * - Never routes mic stream to speakers (zero acoustic feedback) and releases tracks cleanly on stop()
 */

import { NOTE_NAMES } from '../constants.js';

export class MicPitchTuner {
  constructor({ getA4Hz, onPitch, onStableNoteOn, onStableNoteOff, onStateChange } = {}) {
    this.getA4Hz = getA4Hz || (() => 440);
    this.onPitch = onPitch || (() => {});
    this.onStableNoteOn = onStableNoteOn || (() => {});
    this.onStableNoteOff = onStableNoteOff || (() => {});
    this.onStateChange = onStateChange || (() => {});

    this.active = false;
    this.practiceBridge = true;
    this.stream = null;
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.buf = null;
    this.rafId = 0;

    // Debounce & median smoothing state
    this._recentMidis = [];
    this._candidateMidi = null;
    this._candidateSince = 0;
    this._activeMidi = null;
    this._silenceSince = 0;
  }

  static isSupported() {
    return !!(typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
  }

  setPracticeBridge(enabled) {
    this.practiceBridge = !!enabled;
    this.emitState();
  }

  async start() {
    if (this.active || this._starting) return true;
    if (!MicPitchTuner.isSupported()) {
      this.emitState('当前浏览器不支持麦克风权限');
      return false;
    }
    this._starting = true;
    const token = (this._startToken = (this._startToken || 0) + 1);
    let stream = null;
    let ctx = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        }
      });
      if (token !== this._startToken) {
        try { stream.getTracks().forEach(t => t.stop()); } catch {}
        return false;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') await ctx.resume();
      if (token !== this._startToken) {
        try { stream.getTracks().forEach(t => t.stop()); } catch {}
        try { ctx.close().catch(() => {}); } catch {}
        return false;
      }

      this.stream = stream;
      stream.getTracks().forEach(t => {
        t.onended = () => { if (this.active && this.stream === stream) this.stop(); };
      });
      this.ctx = ctx;
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0;
      this.source.connect(this.analyser); // Intentionally NOT connected to destination (zero feedback!)
      this.buf = new Float32Array(this.analyser.fftSize);
      this._cmndBuf = new Float32Array((this.analyser.fftSize >> 1) + 2);
      this._lastDetectAt = 0;

      this.active = true;
      this._starting = false;
      this._recentMidis = [];
      this._candidateMidi = null;
      this._activeMidi = null;
      this._silenceSince = 0;
      this.emitState();
      this._loop();
      return true;
    } catch (err) {
      this._starting = false;
      if (stream) { try { stream.getTracks().forEach(t => t.stop()); } catch {} }
      if (ctx) { try { ctx.close().catch(() => {}); } catch {} }
      this.stop();
      const msg = err?.name === 'NotAllowedError'
        ? '麦克风权限未授予，请在浏览器地址栏允许访问'
        : '无法启动麦克风监听，请检查输入设备';
      this.emitState(msg);
      return false;
    }
  }

  stop() {
    this._startToken = (this._startToken || 0) + 1;
    this._starting = false;
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
    if (this._activeMidi !== null) {
      const prev = this._activeMidi;
      this._activeMidi = null;
      this.onStableNoteOff(prev);
    }
    try { if (this.source) this.source.disconnect(); } catch {}
    try { if (this.analyser) this.analyser.disconnect(); } catch {}
    if (this.stream) {
      try { this.stream.getTracks().forEach(t => t.stop()); } catch {}
      this.stream = null;
    }
    if (this.ctx) {
      try { if (this.ctx.state !== 'closed') this.ctx.close().catch(() => {}); } catch {}
      this.ctx = null;
    }
    this.source = null;
    this.analyser = null;
    this.buf = null;
    this.active = false;
    this.onPitch(null);
    this.emitState();
  }

  async toggle() {
    if (this.active || this._starting) {
      this.stop();
      return false;
    }
    return this.start();
  }

  /**
   * YIN pitch estimator (de Cheveigné & Kawahara, 2002) with parabolic interpolation.
   * Returns `{ freq, clarity, rms }` or `null` when silent/unpitched.
   */
  _detectPitchYin(buf, sampleRate) {
    const N = buf.length;
    const half = N >> 1;

    // 1) RMS energy gate
    let rmsSum = 0;
    for (let i = 0; i < N; i++) rmsSum += buf[i] * buf[i];
    const rms = Math.sqrt(rmsSum / N);
    if (rms < 0.012) return { freq: 0, clarity: 0, rms };

    const minTau = Math.max(16, Math.floor(sampleRate / 1650)); // ~G6
    const maxTau = Math.min(half - 2, Math.floor(sampleRate / 62)); // ~B1
    if (maxTau <= minTau) return { freq: 0, clarity: 0, rms };

    // 2) Difference function + Cumulative Mean Normalized Difference (CMND) reusing preallocated buffer
    if (!this._cmndBuf || this._cmndBuf.length <= maxTau + 1) {
      this._cmndBuf = new Float32Array(maxTau + 2);
    }
    const cmnd = this._cmndBuf;
    cmnd[0] = 1;
    let runningSum = 0;
    let tauFound = -1;
    const threshold = 0.16;

    for (let tau = 1; tau <= maxTau; tau++) {
      let diff = 0;
      for (let i = 0; i < half; i++) {
        const d = buf[i] - buf[i + tau];
        diff += d * d;
      }
      runningSum += diff;
      const val = runningSum > 0 ? (diff * tau) / runningSum : 1;
      cmnd[tau] = val;

      if (tau >= minTau && val < threshold) {
        // Walk forward to the local valley minimum
        while (tau + 1 <= maxTau) {
          let nextDiff = 0;
          for (let i = 0; i < half; i++) {
            const d = buf[i] - buf[i + tau + 1];
            nextDiff += d * d;
          }
          runningSum += nextDiff;
          const nextVal = runningSum > 0 ? (nextDiff * (tau + 1)) / runningSum : 1;
          cmnd[tau + 1] = nextVal;
          if (nextVal < cmnd[tau]) tau++;
          else break;
        }
        tauFound = tau;
        break;
      }
    }

    if (tauFound < 0) return { freq: 0, clarity: 0, rms };
    const clarity = Math.max(0, Math.min(1, 1 - cmnd[tauFound]));

    // 3) Parabolic interpolation around tauFound for sub-sample frequency precision
    let betterTau = tauFound;
    if (tauFound > minTau && tauFound < maxTau) {
      const s0 = cmnd[tauFound - 1];
      const s1 = cmnd[tauFound];
      const s2 = cmnd[tauFound + 1];
      const denom = 2 * (2 * s1 - s2 - s0);
      if (Math.abs(denom) > 1e-9) {
        betterTau = tauFound + (s2 - s0) / denom;
      }
    }

    const freq = sampleRate / betterTau;
    if (!Number.isFinite(freq) || freq < 62 || freq > 1650) {
      return { freq: 0, clarity: 0, rms };
    }
    return { freq, clarity, rms };
  }

  _loop() {
    if (!this.active || !this.analyser || !this.buf || !this.ctx) return;
    const now = performance.now();
    // Throttle YIN autocorrelation to ~30Hz to avoid main-thread contention with WebGL
    if (now - (this._lastDetectAt || 0) < 32) {
      this.rafId = requestAnimationFrame(() => this._loop());
      return;
    }
    this._lastDetectAt = now;
    this.analyser.getFloatTimeDomainData(this.buf);
    const res = this._detectPitchYin(this.buf, this.ctx.sampleRate);

    if (res.freq > 0) {
      this._silenceSince = 0;
      const a4 = Math.max(400, Math.min(460, Number(this.getA4Hz()) || 440));
      const exactMidi = 69 + 12 * Math.log2(res.freq / a4);
      const midi = Math.max(21, Math.min(108, Math.round(exactMidi)));
      const cents = Math.max(-50, Math.min(50, Math.round((exactMidi - midi) * 100)));
      const noteName = `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

      // 3-frame median smoothing to prevent single-frame octave glitches
      this._recentMidis.push(midi);
      if (this._recentMidis.length > 3) this._recentMidis.shift();
      const sorted = [...this._recentMidis].sort((a, b) => a - b);
      const stableMidi = sorted[Math.floor(sorted.length / 2)];

      this.onPitch({
        freq: res.freq,
        midi: stableMidi,
        noteName: `${NOTE_NAMES[((stableMidi % 12) + 12) % 12]}${Math.floor(stableMidi / 12) - 1}`,
        rawNoteName: noteName,
        cents,
        clarity: res.clarity,
        rms: res.rms
      });

      if (stableMidi !== this._candidateMidi) {
        this._candidateMidi = stableMidi;
        this._candidateSince = now;
      } else if (now - this._candidateSince >= 75 && this._activeMidi !== stableMidi) {
        if (this._activeMidi !== null) this.onStableNoteOff(this._activeMidi);
        this._activeMidi = stableMidi;
        const vel = Math.max(0.45, Math.min(0.95, res.rms * 6.5));
        this.onStableNoteOn(stableMidi, vel);
      }
    } else {
      this.onPitch(null);
      if (!this._silenceSince) this._silenceSince = now;
      if (now - this._silenceSince >= 130) {
        if (this._activeMidi !== null) {
          const prev = this._activeMidi;
          this._activeMidi = null;
          this._candidateMidi = null;
          this._recentMidis = [];
          this.onStableNoteOff(prev);
        } else if (this._candidateMidi !== null || this._recentMidis.length > 0) {
          this._candidateMidi = null;
          this._recentMidis = [];
        }
      }
    }

    this.rafId = requestAnimationFrame(() => this._loop());
  }

  emitState(errorMsg = '') {
    this.onStateChange({
      active: this.active,
      practiceBridge: this.practiceBridge,
      errorMsg
    });
  }

  dispose() {
    this.stop();
  }
}
