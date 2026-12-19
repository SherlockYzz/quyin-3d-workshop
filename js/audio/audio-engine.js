/**
 * High-Performance Concert Web Audio Engine (v3 Plugin-Driven):
 * - Zero startup network flood! Strict on-demand lazy loading via Instrument Registry
 * - Exact Web Audio `when` lookahead scheduling for sub-ms MIDI playback & Multi-Track Looper
 * - Polyphony VoicePool (Voice Stealing) + Grand Piano High-Register No-Damper Ring (MIDI >= 90)
 * - Full 3-Pedal System: Sustain (CC64), Sostenuto (CC66), Una Corda Soft Pedal (CC67)
 * - Acoustic Tuning (440/432/415Hz + Equal / Pythagorean) + Real-Time Pitch Bend & Vibrato
 * - Monophonic Air-Column Physics (Dizi/Horn: 1-voice smooth choke + Top-Note Melody Priority) & Violin 2-voice cap
 * - Sustained sample loops (Violin/Dizi/Horn, level and phase matched), Cached Reverb IR, AudioWorklet WAV
 * - Pure recorded timbre: no synthetic breath/chiff noise layers on top of samples
 */

import {
  PYTHAGOREAN_CENTS,
  DRUM_PADS,
  PIANO_CORE_MIDIS,
  PIANO_RESONANCE_MIDIS,
  SAMPLE_CALIBRATION,
  SAMPLE_MIDIS_GUITAR,
  mapAnyMidiToDrumNote,
  midiToFreq
} from '../constants.js';
import { getInstCoreMidis, getInstExtMidis, getInstMidis, getInstrument, getInstrumentIds } from '../instruments/registry.js';
import { RECORDER_WORKLET_CODE, encodeStereoWav } from './recorders.js';

const DRUM_PAN_BY_MIDI = new Map(DRUM_PADS.map(p => [p.midi, p.pan]));

const CYMBALS = new Set([42, 46, 49, 51, 57]);

// Each pad keeps its own recorded onset. Harder strikes excite the ringing
// body differently for heads and metal. Repeated hits use bounded variations.
const DRUM_TOUCH = {
  kick:   { maxCents: 2,  softMs: 1.6, body: .89, decay: .045, cutoff: 1550 },
  snare:  { maxCents: 9,  softMs: 1.2, body: .65, decay: .052, cutoff: 4700 },
  tom:    { maxCents: 5,  softMs: 2.2, body: .80, decay: .105, cutoff: 2500 },
  hat:    { maxCents: 12, softMs: .8,  body: .57, decay: .056, cutoff: 9200 },
  cymbal: { maxCents: 7,  softMs: 2.8, body: .72, decay: .230, cutoff: 10800 }
};
const STRIKE_VARIATION = [0, -.72, .38, -.24, .81];
function drumTouch(midi) {
  if (midi === 36) return DRUM_TOUCH.kick;
  if (midi === 37 || midi === 38) return DRUM_TOUCH.snare;
  if (midi === 42 || midi === 46) return DRUM_TOUCH.hat;
  return CYMBALS.has(midi) ? DRUM_TOUCH.cymbal : DRUM_TOUCH.tom;
}

// Some zither takes have several seconds of digital silence. Check both
// channels once at decode and leave a safety margin beyond the last sample.
function trimSilentPadding(buf, decoder) {
  let last = 0;
  for (let channel = 0; channel < buf.numberOfChannels; channel++) {
    const data = buf.getChannelData(channel);
    let i = data.length - 1;
    while (i > last && Math.abs(data[i]) < .00001) i--;
    last = i;
  }
  const length = last + Math.ceil(buf.sampleRate * .08);
  if (!last || buf.length - length < buf.sampleRate * .25) return buf;
  const result = decoder.createBuffer(buf.numberOfChannels, length, buf.sampleRate);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    result.getChannelData(ch).set(buf.getChannelData(ch).subarray(0, length));
  }
  return result;
}

// Map iteration order depends on decode completion. Resolve equal distances
// toward the lower root so a note consistently uses the same take.
function closestTake(bank, target, layer, limit = Infinity) {
  if (!bank?.size) return null;
  let midi = null;
  for (const key of bank.keys()) {
    const distance = Math.abs(key - target);
    if (distance < limit || (distance === limit && (midi === null || key < midi))) {
      midi = key;
      limit = distance;
      if (!distance) break;
    }
  }
  return midi === null ? null : { midi, buffer: bank.get(midi), layer };
}

// Cold-start hits use the same pan, choke and cleanup path as decoded PCM.
function drumTransient(ctx, midi) {
  const metal = CYMBALS.has(midi);
  const kick = midi === 36;
  const noiseMix = metal ? .7 : (midi === 38 || midi === 37 ? .43 : .06);
  const duration = midi === 42 || midi === 37 ? .095 : (metal ? .52 : .29);
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
  const pcm = buffer.getChannelData(0);
  const hz = kick ? 48 : (midi === 37 ? 470 : (midi === 38 ? 184 : 100 + (midi-45)*16));
  let phase = 0, previous = 0;
  for (let i = 0; i < pcm.length; i++) {
    const t = i / ctx.sampleRate;
    const noise = Math.random() - .5;
    phase += 2*Math.PI*hz*(1 + (kick ? 2.8 : .34)*Math.exp(-t*42)) / ctx.sampleRate;
    const body = metal ? 0 : .43*Math.sin(phase);
    pcm[i] = (body + noiseMix*(noise-previous)) * Math.exp(-8*t/duration);
    previous = noise;
  }
  return buffer;
}

// One filter shapes both the initial pluck/breath and the sustained spectrum.
function voiceCutoff(profile, velocity, brightness, layer, fundamental, pad) {
  const floor = pad?.cutoff ?? Math.max(profile.minFreq, fundamental * 1.85);
  const tilt = Math.pow(2, (brightness - .72)*.44);
  const amount = Math.min(1, velocity / .91) ** (profile.exponent ?? 1.12);
  const cutoff = floor * (profile.maxFreq/floor) ** amount * tilt;
  return Math.min(profile.maxFreq, cutoff * (layer === 'pp' ? 1.32 : 1));
}

// Match level on both sides of the splice before searching for phase.
// Evaluate only short windows during decode, never scan the whole recording.
function matchLoopEnd(channels, start, end, width) {
  const energy = pos => {
    let sum = 1e-12;
    for (const pcm of channels) {
      for (let i = pos-width; i < pos+width; i += 4) sum += pcm[i]*pcm[i];
    }
    return sum;
  };
  const reference = energy(start);
  let best = end, cost = Infinity;
  for (let k = -6; k <= 6; k++) {
    const pos = end + Math.round(k*width/2);
    if (pos-width <= start+width || pos+width >= channels[0].length) continue;
    const score = Math.abs(Math.log(energy(pos)/reference)) + Math.abs(k)*.014;
    if (score < cost) { best = pos; cost = score; }
  }
  return best;
}

function pianoLayer(vel) {
  return vel < 0.38 ? 'pp' : (vel > 0.76 ? 'ff' : 'mf');
}

// Keep a gentle piano stretch around A4. Target the played key, so that
// moving from a cached neighbor to the real recording never retunes a key.
function pianoStretch(midi) {
  const distance = Math.max(-48, Math.min(39, midi - 69));
  return distance * Math.abs(distance) * (distance < 0 ? .007 : .014);
}

function pianoKeyNoise(midi) {
  return midi < 48 ? 'key_low' : (midi < 72 ? 'key_mid' : 'key_high');
}

function clampFinite(val, fallback, min = -Infinity, max = Infinity) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

/**
 * Push non-urgent background work off the current turn using Prioritized Task Scheduling
 * (`scheduler.postTask` with `priority: 'background'`), degrading cleanly to `setTimeout(fn, 0)`.
 */
function yieldBackgroundTurn(signal) {
  if (signal?.aborted) return Promise.resolve();
  if (typeof globalThis !== 'undefined' && globalThis.scheduler && typeof globalThis.scheduler.postTask === 'function') {
    return globalThis.scheduler.postTask(() => {}, { priority: 'background', signal }).catch(() => {});
  }
  return new Promise(resolve => setTimeout(resolve, 0));
}

export { encodeStereoWav };

export class ConcertAudioEngine {
  constructor({ abortSignal, onStatus, onMetroBeat, onRecTick } = {}) {
    this.abortSignal = abortSignal;
    this.onStatus = onStatus || (() => {});
    this.onMetroBeat = onMetroBeat || (() => {});
    this.onRecTick = onRecTick || (() => {});

    this.isClosing = false;
    this.audioCtx = null;
    this.dcBlocker = null;
    this.masterGain = null;
    this.masterLimiter = null;
    this.softClipper = null;
    this.masterOutput = null;
    this.metroGain = null;
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.guitarAmpIn = null;
    this.guitarAmpNodes = [];
    this.instBuses = new Map();
    this.analyser = null;
    this.freqData = null;
    this.mediaStreamDest = null;
    this.oceanGain = null;
    this.oceanFilter = null;
    this.oceanSource = null;
    this.oceanBuffer = null;
    this.irCache = new Map();

    this.currentInst = 'piano';
    this.ensembleInsts = ['piano'];
    this.ensembleVolumes = {};
    this.ensembleStagePans = {};
    this.layerInst = 'none';
    this.layerMix = 0.38;
    this.currentSpace = 'hall';
    this.transpose = 0;
    this.brightness = 0.72;
    this.reverbWet = 0.16;
    this.masterVolume = 1.20;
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
    this.pianoExtraBanks = { pp: new Map(), ff: new Map(), rel: new Map() };
    this.pianoMechBank = new Map();
    this.guitarSoftBank = new Map();
    this._guitarSoftPromise = null;
    this.pianoDetails = new Set();
    this.pianoQueue = new Map();
    this.pianoDecoders = 0;
    this.pianoCache = new Map();
    this.pianoCacheBytes = 0;
    this.pianoRetryAfter = new Map();
    this._lastPedalMechAt = -Infinity;
    this.rawByteCache = new Map();       // sample key -> shared fetch, consumed once by the decoder
    this.loopBufferCache = new WeakMap(); // prepared AudioBuffer -> loop points
    this.ksCache = new Map();
    this.drumTransients = new Map();
    this.drumLayers = {pp:new Map(),rr:new Map()};
    this.expression={};
    this.pedalDepth=0;
    this.priorityDecodeQueue = new Map();    // inst -> Array<number> (nearest sample MIDIs decoded first)
    this.decodingSamplePromises = new Map(); // `${inst}/${midi}` -> in-flight Promise<AudioBuffer|null>
    this.prefetchPromises = new Map();       // inst -> Promise<void>
    this.fallbackWaveCache = new Map();      // inst -> cached warm PeriodicWave

    // Polyphony management (VoicePool) + active held/sustained maps (keyed by `${inst}:${rawMidi}`)
    const isMobile = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820);
    this.isMobile = isMobile;
    this.maxGlobalVoices = isMobile ? 26 : 42;
    this.baseMaxVoices = this.maxGlobalVoices;
    this.maxVoices = this.maxGlobalVoices;
    this.activeVoices = [];
    this.fadingVoices = new Set();
    this.heldNotes = new Map();
    this.sustainedNotes = new Set();
    this.sostenutoNotes = new Set();
    this.pendingResumeNotes = new Map();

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
    if (this.audioCtx) return;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    this.audioCtx = new AudioCtx();

    // Clean mastering chain: dry/wet -> 26Hz Butterworth DC/subsonic blocker -> masterGain (up to 1.8x)
    // -> protective brickwall limiter (guarantees zero digital clipping at 180% volume & full chords) -> destination
    const dcBlocker = this.audioCtx.createBiquadFilter();
    dcBlocker.type = 'highpass';
    dcBlocker.frequency.value = 26;
    dcBlocker.Q.value = 0.707;
    this.dcBlocker = dcBlocker;

    this.masterGain = this.audioCtx.createGain();
    this.masterGain.gain.value = this.isMuted ? 0 : this.masterVolume;

    const limiter = this.audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -3.0;
    limiter.knee.value = 6;
    limiter.ratio.value = 14;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.14;
    this.masterLimiter = limiter;

    // Zero-latency transparent soft-knee safety ceiling (handles up to +6dBFS chord overshoots):
    // 100% linear unity gain below 0.88 (-1.1 dBFS), C1-smooth tanh saturation asymptotically
    // bounded at 0.985 (-0.13 dBFS) -> strictly 0 digital clips even on 10-note chords at 180% volume!
    const shaperPre = this.audioCtx.createGain();
    shaperPre.gain.value = 0.5;
    const softClipper = this.audioCtx.createWaveShaper();
    const curveLen = 8192;
    const curve = new Float32Array(curveLen);
    const kneeStart = 0.88;
    const headroom = 0.105; // ceiling = 0.985 (-0.13 dBFS)
    for (let i = 0; i < curveLen; i++) {
      const xReal = ((i * 2) / (curveLen - 1) - 1) * 2.0; // [-2.0 .. +2.0] real input range
      const ax = Math.abs(xReal);
      if (ax <= kneeStart) {
        curve[i] = xReal;
      } else {
        const excess = (ax - kneeStart) / headroom;
        curve[i] = Math.sign(xReal) * (kneeStart + headroom * Math.tanh(excess));
      }
    }
    softClipper.curve = curve;
    softClipper.oversample = '2x';
    this.softClipper = softClipper;
    this.masterOutput = softClipper;

    // Dedicated Metronome bus straight to destination so woodblock clicks never pollute WAV/WebM recordings
    this.metroGain = this.audioCtx.createGain();
    this.metroGain.gain.value = this.isMuted ? 0 : Math.min(1.2, this.masterVolume);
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

    this.dryGain.connect(dcBlocker);
    this.convolver.connect(this.wetGain).connect(dcBlocker);
    dcBlocker.connect(this.masterGain);
    this.masterGain.connect(limiter);
    limiter.connect(shaperPre);
    shaperPre.connect(softClipper);
    softClipper.connect(this.analyser);
    this.analyser.connect(this.audioCtx.destination);

    this._initGuitarAmpBus();
    this._updateMasterDynamics();

    if (this.currentSpace === 'beach') this.syncOceanBed(true);

    for (const id of this.ensembleInsts) {
      this.loadInstrumentSamples(id);
    }
    if (this.ensembleInsts.length <= 1 && this.layerInst !== 'none') {
      this.loadInstrumentSamples(this.layerInst);
    }
  }

  _initGuitarAmpBus() {
    if (!this.audioCtx || !this.dryGain || !this.convolver) return;
    const gAc = getInstrument('guitar')?.acoustics || {};
    const bus = gAc.cabBus || gAc.tubeAmp || {};

    // 100% LINEAR studio guitar bus (ZERO shared WaveShaper distortion -> ZERO chord Intermodulation Distortion!).
    // Authentic Marshall JCM800 tube crunch & 4x12 Celestion V30 speaker response are baked cleanly per note
    // into each FlameStudios Gibson Les Paul studio recording so chords & Lead+Rhythm blend crystal-clear.
    const hpf = this.audioCtx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = bus.hpfFreq ?? 90;
    hpf.Q.value = 0.707;

    // Gentle linear Les Paul presence polish + smooth upper air ceiling (prevents pitch-shifted fizz)
    const midPeak = this.audioCtx.createBiquadFilter();
    midPeak.type = 'peaking';
    midPeak.frequency.value = bus.midFreq ?? 1850;
    midPeak.Q.value = bus.midQ ?? 0.90;
    midPeak.gain.value = bus.midGain ?? 1.2;

    const cabLp = this.audioCtx.createBiquadFilter();
    cabLp.type = 'lowpass';
    cabLp.frequency.value = bus.cabLpFreq ?? 7800;
    cabLp.Q.value = bus.cabLpQ ?? 0.707;

    const ampOut = this.audioCtx.createGain();
    ampOut.gain.value = bus.outGain ?? 0.98;

    // Tight live-house studio room reverb send so J-Rock Lead + Rhythm stay wide, focused & punchy
    const revSend = this.audioCtx.createGain();
    revSend.gain.value = gAc.reverbScale ?? 0.34;

    hpf.connect(midPeak);
    midPeak.connect(cabLp);
    cabLp.connect(ampOut);
    ampOut.connect(this.dryGain);
    ampOut.connect(revSend);
    revSend.connect(this.convolver);

    this.guitarAmpIn = hpf;
    this.guitarAmpNodes = [hpf, midPeak, cabLp, ampOut, revSend];
    this.guitarAmpEqRef = { midPeak, cabLp, baseMidGain: bus.midGain ?? 1.2, baseLpFreq: bus.cabLpFreq ?? 7800 };
    this._updateGuitarAmpBrightness();
  }

  _updateGuitarAmpBrightness() {
    if (!this.audioCtx || this.audioCtx.state === 'closed' || !this.guitarAmpEqRef) return;
    const now = this.audioCtx.currentTime;
    const { midPeak, cabLp, baseMidGain, baseLpFreq } = this.guitarAmpEqRef;
    const delta = (this.brightness - 0.72);
    const nextMid = clampFinite(baseMidGain + delta * 3.0, baseMidGain, -4, 6);
    const nextLp = clampFinite(baseLpFreq * (1 + delta * 0.35), baseLpFreq, 4200, 12500);
    try {
      midPeak.gain.setTargetAtTime(nextMid, now, 0.02);
      cabLp.frequency.setTargetAtTime(nextLp, now, 0.02);
    } catch {}
  }

  _computeInstBusEqGainDb(eqCfg) {
    const eq = eqCfg || { type: 'highshelf', freq: 3400, brightBase: 0.72, brightGain: 4.0 };
    if (eq.type === 'peaking') {
      return clampFinite((eq.brightScale ?? 1.8) * this.brightness, 0, -12, 12);
    }
    return clampFinite((this.brightness - (eq.brightBase ?? 0.72)) * (eq.brightGain ?? 4.0), 0, -12, 12);
  }

  _getOrCreateInstBus(inst, ac) {
    if (!this.audioCtx || !this.dryGain || !this.convolver) return null;
    if (inst === 'guitar' && this.guitarAmpIn) return this.guitarAmpIn;
    const existing = this.instBuses.get(inst);
    if (existing) return existing.inGain;

    const eqCfg = ac?.eq || { type: 'highshelf', freq: 3400, brightBase: 0.72, brightGain: 4.0 };
    const inGain = this.audioCtx.createGain();
    inGain.gain.value = 1.0;

    const eqNode = this.audioCtx.createBiquadFilter();
    eqNode.type = eqCfg.type || 'highshelf';
    eqNode.frequency.value = clampFinite(eqCfg.freq, 3400, 80, 18000);
    if (eqCfg.Q) eqNode.Q.value = clampFinite(eqCfg.Q, 1.0, 0.1, 18);
    eqNode.gain.value = this._computeInstBusEqGainDb(eqCfg);

    inGain.connect(eqNode);
    eqNode.connect(this.dryGain);

    let revSend = null;
    if (typeof ac?.reverbScale === 'number' && ac.reverbScale < 0.99) {
      revSend = this.audioCtx.createGain();
      revSend.gain.value = clampFinite(ac.reverbScale, 0.5, 0, 1);
      eqNode.connect(revSend);
      revSend.connect(this.convolver);
    } else {
      eqNode.connect(this.convolver);
    }

    this.instBuses.set(inst, { inGain, eqNode, revSend, eqCfg });
    return inGain;
  }

  _updateAllInstBuses() {
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;
    const now = this.audioCtx.currentTime;
    for (const bus of this.instBuses.values()) {
      const db = this._computeInstBusEqGainDb(bus.eqCfg);
      try { bus.eqNode.gain.setTargetAtTime(db, now, 0.02); } catch {}
    }
    this._updateGuitarAmpBrightness();
  }

  _routeVoiceOutput(inst, panNode, ac) {
    const busIn = this._getOrCreateInstBus(inst, ac);
    if (busIn) {
      panNode.connect(busIn);
      return;
    }
    panNode.connect(this.dryGain);
    panNode.connect(this.convolver);
  }

  _foldPlayableMidi(inst, midi) {
    const ac = getInstrument(inst)?.acoustics;
    if (!ac) return midi;
    if (ac.isPercussion) return mapAnyMidiToDrumNote(midi);
    let m = midi;
    if (typeof ac.minPlayableMidi === 'number') {
      while (m < ac.minPlayableMidi) m += 12;
    }
    if (typeof ac.maxPlayableMidi === 'number') {
      while (m > ac.maxPlayableMidi) m -= 12;
    }
    return m;
  }

  getSampleRate() {
    return this.audioCtx ? this.audioCtx.sampleRate : 48000;
  }

  getMediaStream() {
    this.unlock();
    const tapNode = this.masterOutput || this.masterGain;
    if (!this.audioCtx || !tapNode || typeof this.audioCtx.createMediaStreamDestination !== 'function') return null;
    if (!this.mediaStreamDest) {
      this.mediaStreamDest = this.audioCtx.createMediaStreamDestination();
      tapNode.connect(this.mediaStreamDest);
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
        gain.gain.value = 0;
        gain.gain.setTargetAtTime(0.14, this.audioCtx.currentTime, 0.25);
        ocean.connect(olp).connect(gain).connect(this.masterGain);
        ocean.start();
        this.oceanSource = ocean;
        this.oceanFilter = olp;
        this.oceanGain = gain;
      } catch {}
    } else if (this.oceanSource) {
      const src = this.oceanSource;
      const olp = this.oceanFilter;
      const gain = this.oceanGain;
      this.oceanSource = null;
      this.oceanFilter = null;
      this.oceanGain = null;
      try {
        const now = this.audioCtx.currentTime;
        if (gain) {
          this.safeHoldGain(gain.gain, now);
          gain.gain.setTargetAtTime(0, now, 0.055);
        }
        src.onended = () => {
          try { src.disconnect(); } catch {}
          try { olp?.disconnect(); } catch {}
          try { gain?.disconnect(); } catch {}
        };
        src.stop(now + 0.48);
      } catch {}
    }
  }

  createSafePanner(panVal = 0) {
    const safePan = clampFinite(panVal, 0, -1, 1);
    if (this.audioCtx && typeof this.audioCtx.createStereoPanner === 'function') {
      try {
        const pan = this.audioCtx.createStereoPanner();
        pan.pan.value = safePan;
        return pan;
      } catch {}
    }
    return this.audioCtx.createGain();
  }

  safeHoldGain(gainParam, t) {
    // Cancel any future scheduled events while preserving the exact audio-thread value at `t`.
    // Callers MUST follow with `setTargetAtTime(...)` (which starts seamlessly from the live value at `t`),
    // never bare `exponentialRampToValueAtTime` without a `setValueAtTime` anchor (which causes Chromium
    // to ramp backwards from the attack-end timestamp and produce a 1-sample release cliff pop).
    try {
      if (typeof gainParam.cancelAndHoldAtTime === 'function') {
        gainParam.cancelAndHoldAtTime(t);
        return;
      }
    } catch {}
    try {
      gainParam.cancelScheduledValues(t);
    } catch {}
  }

  decodeAudioSafe(arrayBuffer, ctx = this.audioCtx) {
    return new Promise((resolve, reject) => {
      if (!ctx || ctx.state === 'closed') {
        reject(new Error('AudioContext closed'));
        return;
      }
      let settled = false;
      const done = (buf) => { if (!settled) { settled = true; resolve(buf); } };
      const fail = (err) => { if (!settled) { settled = true; reject(err); } };
      try {
        const p = ctx.decodeAudioData(arrayBuffer, done, fail);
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
    let resuming;
    if (needsResume) {
      try { resuming = this.audioCtx.resume().catch(() => {}); } catch {}
    }
    if (!this._iosUnlocked || needsResume) {
      try {
        const now = this.audioCtx.currentTime;
        const silentBuf = this.audioCtx.createBuffer(1, 1, this.audioCtx.sampleRate);
        const src = this.audioCtx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(this.audioCtx.destination);
        src.onended = () => { try { src.disconnect(); } catch {} };
        src.start(now);

        if (this.audioCtx.state === 'running') this._iosUnlocked = true;
      } catch {}
    }
    return resuming;
  }

  async setupRecorderWorklet() {
    if (!this.audioCtx || !this.audioCtx.audioWorklet) return;
    let url = null;
    try {
      const blob = new Blob([RECORDER_WORKLET_CODE], { type: 'application/javascript' });
      url = URL.createObjectURL(blob);
      await this.audioCtx.audioWorklet.addModule(url);
      if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return;
      this.workletNode = new AudioWorkletNode(this.audioCtx, 'stereo-wav-recorder', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 2,
        channelCountMode: 'explicit'
      });
      this.workletNode.port.onmessage = (e) => {
        if (!e.data) return;
        if (e.data.flushed) {
          if (typeof this._recFlushResolve === 'function') {
            const fn = this._recFlushResolve;
            this._recFlushResolve = null;
            fn();
          }
          return;
        }
        if ((!this.isRecording && !this._recFlushing) || !e.data.left) return;
        this.recChunksL.push(e.data.left);
        this.recChunksR.push(e.data.right);
      };
      (this.masterOutput || this.masterGain).connect(this.workletNode);
      this.workletReady = true;
    } catch {
      this.workletReady = false;
    } finally {
      if (url) { try { URL.revokeObjectURL(url); } catch {} }
    }
  }

  buildIR(type) {
    const cfg = {
      hall:   { dur: 1.52, decay: 3.0, lp: 5200, hp: 165, pre: 0.011, erGain: 0.38 },
      studio: { dur: 0.72, decay: 4.1, lp: 6000, hp: 205, pre: 0.005, erGain: 0.32 },
      beach:  { dur: 1.15, decay: 3.5, lp: 6000, hp: 175, pre: 0.009, erGain: 0.24 }
    }[type] || { dur: 1.52, decay: 3.0, lp: 5200, hp: 165, pre: 0.011, erGain: 0.36 };

    const sr = this.audioCtx.sampleRate;
    const len = Math.floor(sr * cfg.dur);
    const buf = this.audioCtx.createBuffer(2, len, sr);
    const preS = Math.floor(sr * cfg.pre);
    const fadeInS = Math.floor(sr * 0.016);
    const erSpread = Math.max(16, Math.floor(sr * 0.0028));

    const tapsL = [[11, 0.34], [17, -0.28], [24, 0.24], [33, -0.19], [43, 0.14], [55, -0.10]];
    const tapsR = [[12.5, -0.32], [19, 0.27], [26.5, -0.22], [35, 0.18], [46, -0.13], [58, 0.09]];

    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      const taps = ch === 0 ? tapsL : tapsR;
      // Smooth diffused early reflection micro-clusters instead of raw single-sample Dirac impulses
      taps.forEach(([ms, amp]) => {
        const center = Math.floor((ms * 0.001) * sr);
        const half = Math.floor(erSpread * 0.5);
        for (let k = -half; k <= half; k++) {
          const idx = center + k;
          if (idx >= 0 && idx < len) {
            const win = 0.5 + 0.5 * Math.cos((k / (half + 1)) * Math.PI);
            d[idx] += (Math.random() * 2 - 1) * amp * cfg.erGain * win * 0.22;
          }
        }
      });

      for (let i = preS; i < len; i++) {
        const rel = i - preS;
        const fadeIn = rel < fadeInS ? (0.5 - 0.5 * Math.cos((rel / fadeInS) * Math.PI)) : 1.0;
        const env = Math.pow(1 - rel / (len - preS), cfg.decay) * fadeIn;
        d[i] += (Math.random() * 2 - 1) * env * 0.42;
      }

      // Band-limit the entire IR (early reflections + diffuse tail) and remove any residual DC mean
      let lp = 0, hpPrevX = 0, hpPrevY = 0;
      const aLp = Math.min(0.95, (2 * Math.PI * cfg.lp) / sr);
      const rcHp = 1 / (2 * Math.PI * cfg.hp);
      const aHp = rcHp / (rcHp + 1 / sr);
      let mean = 0;
      for (let i = 0; i < len; i++) {
        lp += aLp * (d[i] - lp);
        const hpOut = aHp * (hpPrevY + lp - hpPrevX);
        hpPrevX = lp;
        hpPrevY = hpOut;
        d[i] = hpOut;
        mean += hpOut;
      }
      mean /= Math.max(1, len);
      for (let i = 0; i < len; i++) d[i] -= mean;
    }
    return buf;
  }

  updateMix() {
    if (!this.dryGain || !this.wetGain || !this.audioCtx) return;
    const wet = clampFinite(this.reverbWet, 0.16, 0, 1);
    this.dryGain.gain.setTargetAtTime(1 - wet * 0.18, this.audioCtx.currentTime, 0.02);
    this.wetGain.gain.setTargetAtTime(wet * 0.92, this.audioCtx.currentTime, 0.02);
  }

  setReverbWet(val) { this.reverbWet = clampFinite(val, this.reverbWet, 0, 1); this.updateMix(); }
  setBrightness(val) { this.brightness = clampFinite(val, this.brightness, 0, 1.5); this._updateAllInstBuses(); }
  setTranspose(val) { this.transpose = Math.round(clampFinite(val, 0, -24, 24)); }
  setLayerMix(val) { this.layerMix = clampFinite(val, this.layerMix, 0, 1); }
  setTuningA4(hz) { this.tuningA4 = clampFinite(hz, 440, 400, 460); }
  setTemperament(mode) { this.temperament = mode === 'pythagorean' ? 'pythagorean' : 'equal'; }
  setVibratoScale(val) {
    this.vibratoScale = clampFinite(val, 1.0, 0, 2.2);
    for (const v of this.activeVoices) v.setVibrato?.(this.vibratoScale);
  }

  // The virtual keyboard uses untracked manual entries. A gesture must
  // never change an accompanying MIDI track playing the same pitch.
  _manualEntry(midi) {
    const id = this.ensembleInsts.length > 1 ? '__ensemble__' : this.currentInst;
    const entry = this.heldNotes.get(this._noteKey(id, midi));
    return entry?.keyReleased ? null : entry;
  }

  hasExpressiveVoice(midi) {
    return this._manualEntry(midi)?.voices.some(v => !!v.setExpression) ?? false;
  }

  setNoteExpression(midi, level) {
    const entry = this._manualEntry(midi);
    if (!entry) return;
    const velocity = clampFinite(level, .7, .08, 1);
    for (const v of entry.voices) v.setExpression?.(v.isLayer ? velocity * .85 : velocity);
  }

  setPitchBend(cents) {
    this.pitchBendCents = clampFinite(cents, 0, -250, 250);
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;
    const now = this.audioCtx.currentTime;
    for (const v of this.activeVoices) {
      if (v.setBend) v.setBend(this.pitchBendCents, now);
    }
  }

  setMasterVolume(val) {
    this.masterVolume = clampFinite(val, this.masterVolume, 0, 1.8);
    if (this.audioCtx && !this.isMuted) {
      if (this.masterGain) this.masterGain.gain.setTargetAtTime(this.masterVolume, this.audioCtx.currentTime, 0.02);
      if (this.metroGain) this.metroGain.gain.setTargetAtTime(Math.min(1.2, this.masterVolume), this.audioCtx.currentTime, 0.02);
    }
  }

  setMuted(muted) {
    this.isMuted = !!muted;
    if (this.audioCtx) {
      const target = this.isMuted ? 0 : this.masterVolume;
      if (this.masterGain) this.masterGain.gain.setTargetAtTime(target, this.audioCtx.currentTime, 0.02);
      if (this.metroGain) this.metroGain.gain.setTargetAtTime(this.isMuted ? 0 : Math.min(1.2, this.masterVolume), this.audioCtx.currentTime, 0.02);
    }
  }

  setSpace(sp) {
    if (!sp) return;
    const sameSpace = sp === this.currentSpace;
    this.currentSpace = sp;
    if (this.audioCtx && this.convolver) {
      if (sameSpace && this.convolver.buffer) return;
      this.convolver.buffer = this.getOrBuildIR(sp);
      this.syncOceanBed(sp === 'beach');
    }
  }

  setInstrument(inst) {
    const prevInsts = [...this.ensembleInsts];
    this.currentInst = inst;
    this.ensembleInsts = [inst];
    this.ensembleStagePans = {};
    this.maxVoices = this.maxGlobalVoices;
    for (const oldId of prevInsts) {
      if (oldId !== inst) this.releaseInstrumentVoices(oldId, { fast: true });
    }
    if (this.audioCtx) this.loadInstrumentSamples(inst);
    this._updateMasterDynamics();
  }

  _updateMasterDynamics() {
    if (!this.audioCtx || !this.masterLimiter || this.audioCtx.state === 'closed') return;
    const isSolo = this.ensembleInsts.length <= 1;
    const isPiano = this.currentInst === 'piano';
    const now = this.audioCtx.currentTime;
    try {
      // OpenPiano-style transparent high-headroom mastering for all solo instruments;
      // gentle cohesive leveling in multi-instrument ensembles without harsh brickwall pumping.
      const thresh = isSolo ? (isPiano ? -0.4 : -0.6) : -2.0;
      const knee   = isSolo ? (isPiano ? 12.0 : 10.0) : 8.0;
      const ratio  = isSolo ? (isPiano ? 1.6 : 1.9) : 4.5;
      this.masterLimiter.threshold.setTargetAtTime(thresh, now, 0.03);
      this.masterLimiter.knee.setTargetAtTime(knee, now, 0.03);
      this.masterLimiter.ratio.setTargetAtTime(ratio, now, 0.03);
      this.masterLimiter.release.setTargetAtTime(isSolo ? 0.12 : 0.14, now, 0.03);
    } catch {}
  }

  setEnsembleInstruments(instList, { primaryInst = null, stagePans = null } = {}) {
    const prevList = [...this.ensembleInsts];
    const unique = [...new Set((instList || []).filter(Boolean))];
    if (!unique.length) unique.push('piano');
    this.ensembleInsts = unique;
    this.currentInst = (primaryInst && unique.includes(primaryInst)) ? primaryInst : unique[0];
    if (stagePans && typeof stagePans === 'object') {
      this.ensembleStagePans = { ...stagePans };
    } else if (unique.length <= 1) {
      this.ensembleStagePans = {};
    }
    // Enforce strict global voice ceiling regardless of ensemble count so Chromium's 2.67ms audio quantum never starves
    this.maxVoices = this.maxGlobalVoices;
    const nextSet = new Set(unique);
    for (const oldId of prevList) {
      if (!nextSet.has(oldId)) this.releaseInstrumentVoices(oldId, { fast: true });
    }
    for (const id of unique) {
      if (this.audioCtx) this.loadInstrumentSamples(id);
      else this.prefetchCoreBytes(id);
    }
    this._updateMasterDynamics();
  }

  setEnsembleStagePans(stagePans = {}) {
    this.ensembleStagePans = { ...(stagePans || {}) };
  }

  setEnsembleVolume(instId, vol) {
    if (!instId) return;
    const clamped = clampFinite(vol, 1.0, 0, 1.4);
    this.ensembleVolumes[instId] = clamped;
  }

  getEnsembleVolume(instId) {
    const v = this.ensembleVolumes[instId];
    return typeof v === 'number' ? v : 1.0;
  }

  getEnsembleGainScale(instId) {
    const n = this.ensembleInsts.length;
    if (n <= 1) return 1.0;
    const comp = Math.max(0.36, 1 / Math.sqrt(n));
    return comp * this.getEnsembleVolume(instId);
  }

  _computeVoicePan(inst, midi, ac, voiceOpts = null) {
    if (typeof voiceOpts?.panOverride === 'number' && Number.isFinite(voiceOpts.panOverride)) {
      return Math.max(-0.85, Math.min(0.85, voiceOpts.panOverride));
    }
    let notePan;
    if (ac?.isPercussion) {
      notePan = DRUM_PAN_BY_MIDI.get(midi) ?? 0;
    } else {
      const panWidth = ac?.panWidth ?? 0.34;
      const panSpread = ac?.panSpread ?? 32;
      notePan = panWidth === 0 ? 0 : Math.max(-panWidth, Math.min(panWidth, (midi - 60) / panSpread));
    }
    const useStagePan = (voiceOpts?.isEnsemble || this.ensembleInsts.length > 1)
      && typeof this.ensembleStagePans[inst] === 'number';
    if (useStagePan) {
      return Math.max(-0.82, Math.min(0.82, this.ensembleStagePans[inst] * 0.72 + notePan * 0.35));
    }
    if (ac?.twinGuitar && (voiceOpts?.guitarRole || voiceOpts?.trackKey)) {
      const tg = ac.twinGuitar;
      const role = voiceOpts.guitarRole
        || (voiceOpts.trackKey === tg.leadTrackKey ? 'lead' : (voiceOpts.trackKey === tg.rhythmTrackKey ? 'rhythm' : null));
      if (role === 'lead' && typeof tg.leadPan === 'number') {
        return tg.leadPan;
      }
      if (role === 'rhythm' && typeof tg.rhythmPan === 'number') {
        return tg.rhythmPan;
      }
    }
    return notePan;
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

  // A single compressed bank per instrument on Pages, identical MP3s on disk.
  // Keep slices independent: decodeAudioData transfers and detaches its input.
  async _packedSample(key, lowPriority) {
    const banks = typeof __QUYIN_BANKS__ === 'undefined' ? null : __QUYIN_BANKS__;
    const bank = banks?.[key.split('/')[0]];
    const bounds = bank?.offsets[key];
    if (!bounds) return null;
    this.bankBytes ??= new Map();
    let stream = this.bankBytes.get(bank.url);
    if (!stream) {
      stream = { data:new Uint8Array(bank.size), received:0, waiting:new Set() };
      this.bankBytes.set(bank.url,stream);
      void this._streamBank(bank,stream,lowPriority);
    }
    const [start,end] = bounds;
    if (stream.received < end) {
      await new Promise(resolve => stream.waiting.add({end,resolve}));
    }
    return stream.received >= end ? stream.data.buffer.slice(start,end) : null;
  }

  async _streamBank(bank, stream, lowPriority) {
    // Release each complete MP3 as soon as its last byte arrives. A truncated
    // download falls back to the original files for any missing recordings.
    let reader;
    try {
      const res = await fetch(bank.url, { signal:this.abortSignal, priority:lowPriority ? 'low' : 'high' });
      if (!res.ok || !res.body?.getReader) return;
      reader = res.body.getReader();
      while (stream.received < bank.size) {
        const {done,value} = await reader.read();
        if (done) break;
        stream.data.set(value,stream.received);
        stream.received += value.byteLength;
        for (const job of stream.waiting) {
          if (job.end > stream.received) continue;
          stream.waiting.delete(job);
          job.resolve();
        }
      }
    } catch {
      // The caller will try the original recording.
    } finally {
      reader?.releaseLock();
      if (stream.received < bank.size) this.bankBytes.delete(bank.url);
      for (const job of stream.waiting) job.resolve();
      stream.waiting.clear();
    }
  }

  // Hover, first-key priority and background decode can all request the same
  // recording before fetch resolves. Keep one promise until decode takes it.
  _sampleBytes(key, lowPriority) {
    const existing = this.rawByteCache.get(key);
    if (existing) return existing;
    const opts = { signal: this.abortSignal };
    if (lowPriority) opts.priority = 'low';
    const pending = this._packedSample(key, lowPriority).then(async bytes => {
        if (bytes || this.isClosing) return bytes;
        const resp = await fetch(`./assets/samples/${key}.mp3`, opts);
        return resp.ok ? resp.arrayBuffer() : null;
      })
      .catch(() => null)
      .then(bytes => {
        if (!bytes) this.rawByteCache.delete(key);
        return bytes;
      });
    this.rawByteCache.set(key, pending);
    return pending;
  }

  /**
   * Silently pre-fetch compressed sample bytes BEFORE the first user click (no AudioContext needed!).
   * Uses `priority: 'low'` so speculative prefetching never contends with active user-initiated loads.
   */
  prefetchCoreBytes(inst = 'piano', { lowPriority = true } = {}) {
    if (this.isClosing || !inst || inst === 'none') return Promise.resolve();
    if (this.prefetchPromises.has(inst)) return this.prefetchPromises.get(inst);
    const midis = [...getInstCoreMidis(inst)].sort((a, b) => Math.abs(a - 60) - Math.abs(b - 60));
    // Offline decoding warms the boot instrument without opening an output device.
    let decoder = null;
    if ((inst === 'piano' || inst === 'guitar') && !lowPriority && !this.audioCtx) {
      const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
      if (OfflineCtx) {
        try { decoder = new OfflineCtx(2, 1, 44100); } catch {}
      }
    }
    const CONCURRENCY = lowPriority ? 4 : 6;
    let cursor = 0;
    const worker = async () => {
      while (cursor < midis.length) {
        const m = midis[cursor++];
        if (this.isClosing) return;
        const cacheKey = `${inst}/${m}`;
        if (this.sampleBanks[inst]?.has(m)) continue;
        if (decoder) {
          await this._decodeSingleSample(inst, m, { decoder });
        } else if (!this.decodingSamplePromises.has(cacheKey)) {
          await this._sampleBytes(cacheKey, lowPriority);
        }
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

  async _decodeSingleSample(inst, midi, { lowPriority = false, decoder = this.audioCtx, layer = 'mf' } = {}) {
    if (this.isClosing || !decoder || decoder.state === 'closed') return null;
    const bank = layer === 'mf' ? this._ensureSampleBank(inst)
      : inst === 'drums' ? this.drumLayers[layer]
      : inst === 'guitar' ? this.guitarSoftBank
      : (layer === 'mech' ? this.pianoMechBank : this.pianoExtraBanks[layer]);
    if (bank.has(midi)) return bank.get(midi);
    const cacheKey = layer === 'mf' ? `${inst}/${midi}` : `${inst}/${layer}/${midi}`;
    if (this.decodingSamplePromises.has(cacheKey)) {
      return this.decodingSamplePromises.get(cacheKey);
    }
    const p = (async () => {
      try {
        const ab = await this._sampleBytes(cacheKey, lowPriority);
        if (!ab) return null;
        if (lowPriority) await yieldBackgroundTurn(this.abortSignal);
        if (this.isClosing || decoder.state === 'closed') return null;
        // decodingSamplePromises serializes consumers. Transfer the buffer
        // directly and never cache detached bytes, even when decoding fails.
        this.rawByteCache.delete(cacheKey);
        const decoded = await this.decodeAudioSafe(ab, decoder);
        if (this.isClosing || decoder.state === 'closed') return null;
        const buf = inst === 'guzheng' ? trimSilentPadding(decoded, decoder) : decoded;
        this._prepareSampleBuffer(buf);
        // Sustained instruments always play the prepared loop. Retain only
        // that buffer; the unused source and its post-loop tail can be freed.
        const loopCfg = getInstrument(inst)?.acoustics?.sustainLoop;
        const prepared = (loopCfg && this.getSeamlessLoopBuffer(buf, loopCfg)?.buffer) || buf;
        bank.set(midi, prepared);
        if (inst === 'piano' && (layer !== 'mf' || !PIANO_CORE_MIDIS.includes(midi))) {
          this._cachePianoSample(cacheKey, bank, midi, prepared);
        }
        return prepared;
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
    if (this.decodingSamplePromises.has(cacheKey)) return this.decodingSamplePromises.get(cacheKey);
    return this._sampleBytes(cacheKey, false).then(() => null);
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

  // Clean decoded MP3 buffers once on decode:
  // 1) Subtract residual DC offset (e.g. Horn -0.00088 DC),
  // 2) Apply a 2ms raised-cosine head fade when sample starts non-zero (prevents Guzheng/Harp onset step),
  // 3) Apply a 25ms raised-cosine tail fade (prevents Harp EOF residual click).
  _prepareSampleBuffer(buf) {
    if (!buf || typeof buf.getChannelData !== 'function') return;
    const tailN = Math.min(Math.floor(buf.sampleRate * 0.025), Math.floor(buf.length * 0.1));
    const headN = Math.min(Math.floor(buf.sampleRate * 0.002), Math.floor(buf.length * 0.02));
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const d = buf.getChannelData(ch);
      const len = d.length;
      if (len < 32) continue;
      let sum = 0;
      for (let i = 0; i < len; i++) {
        const s = d[i];
        if (!Number.isFinite(s)) { d[i] = 0; }
        else { sum += s; }
      }
      const dc = sum / len;
      if (Math.abs(dc) > 1e-6) {
        for (let i = 0; i < len; i++) d[i] -= dc;
      }
      if (headN >= 8 && Math.abs(d[0]) > 0.0005) {
        for (let i = 0; i < headN; i++) d[i] *= 0.5 - 0.5 * Math.cos((i / (headN - 1)) * Math.PI);
      }
      if (tailN >= 16) {
        const base = len - tailN;
        for (let i = 0; i < tailN; i++) d[base + i] *= 0.5 + 0.5 * Math.cos((i / (tailN - 1)) * Math.PI);
      }
    }
  }

  getSeamlessLoopBuffer(rawBuf, loopCfg) {
    if (this.loopBufferCache.has(rawBuf)) return this.loopBufferCache.get(rawBuf);
    if (!this.audioCtx || !rawBuf || !loopCfg || rawBuf.duration <= 1.2) return null;
    try {
      const sr = rawBuf.sampleRate;
      const nominalStart = Math.floor(rawBuf.length * (loopCfg.startRatio ?? 0.26));
      const nominalEnd = Math.floor(rawBuf.length * (loopCfg.endRatio ?? .72));
      const channels = Array.from({ length: rawBuf.numberOfChannels }, (_, i) => rawBuf.getChannelData(i));
      const endSample = matchLoopEnd(channels, nominalStart, nominalEnd, Math.round(sr*.034));
      const targetXfade = Math.floor(sr * 0.055);
      const win = Math.min(2048, targetXfade, Math.floor((endSample - nominalStart) * 0.2));
      const search = Math.min(Math.floor(sr * 0.015), Math.floor(nominalStart * 0.1));
      let startSample = nominalStart;
      let bestR = -2;
      if (win >= 64) {
        const scoreAt = (s, step) => {
          let num = 0, ea = 0, eb = 0;
          for (const ref of channels) {
            for (let k = 0; k < win; k += step) {
              const a = ref[endSample - win + k];
              const b = ref[s - win + k];
              num += a * b; ea += a * a; eb += b * b;
            }
          }
          return num / Math.sqrt(ea * eb + 1e-12);
        };
        const coarseStep = 8;
        let coarseBest = nominalStart;
        let coarseR = -2;
        for (let s = nominalStart - search; s <= nominalStart + search; s += coarseStep) {
          const r = scoreAt(s, channels.length * 4);
          if (r > coarseR) { coarseR = r; coarseBest = s; }
        }
        const fineLo = Math.max(nominalStart - search, coarseBest - coarseStep);
        const fineHi = Math.min(nominalStart + search, coarseBest + coarseStep);
        for (let s = fineLo; s <= fineHi; s++) {
          const r = scoreAt(s, 2);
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
          const p = i / (xfade-1);
          const wOut = Math.cos(p * Math.PI * 0.5) * (1 - linMix) + (1 - p) * linMix;
          const wIn = Math.sin(p * Math.PI * 0.5) * (1 - linMix) + p * linMix;
          dstData[endSample - xfade + i] = srcData[endSample - xfade + i] * wOut + srcData[startSample - xfade + i] * wIn;
        }
      }
      const entry = { buffer: outBuf, loopStart: startSample / sr, loopEnd: endSample / sr };
      this.loopBufferCache.set(rawBuf, entry);
      this.loopBufferCache.set(outBuf, entry);
      return entry;
    } catch {
      return null;
    }
  }

  async fetchAndDecodeBatch(inst, midis, { lowPriority = false } = {}) {
    const bank = this._ensureSampleBank(inst);
    const CONCURRENCY = lowPriority ? 3 : 6;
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
        await this._decodeSingleSample(inst, m, { lowPriority });
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, midis.length + 1) }, worker));
  }

  loadCoreSamples(inst, timeoutMs = 1500) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return Promise.resolve();
    const bank = this._ensureSampleBank(inst);
    const coreMidis = getInstCoreMidis(inst);
    const extMidis = getInstExtMidis(inst);
    const hasAllCore = coreMidis.every(m => bank.has(m));
    // A predecoded guitar still needs its intermediate frets and soft bank.
    if (hasAllCore && (!['guitar','drums'].includes(inst) || this.corePromises?.has(inst))) return Promise.resolve();

    if (!this.corePromises) this.corePromises = new Map();
    let coreP = this.corePromises.get(inst);
    if (!coreP) {
      coreP = (async () => {
        await this.fetchAndDecodeBatch(inst, coreMidis, { lowPriority: false });
        const info = getInstrument(inst);
        const coreLoaded = coreMidis.filter(m => bank.has(m)).length;
        if (!this.isClosing && coreLoaded < coreMidis.length) {
          // Allow clean retry on subsequent calls if a transient network glitch dropped any anchor note
          this.corePromises.delete(inst);
        }
        if(inst==='drums' && !this.isClosing && coreLoaded>0) {
          void this._loadDrumLayers([...coreMidis,...extMidis]);
        }
        if (inst === 'guitar' && !this.isClosing && coreLoaded > 0) {
          this._loadGuitarSoftBank();
        }
        if (inst !== 'piano' && extMidis.length > 0 && !this.isClosing && coreLoaded > 0) {
          // Fill remaining intermediate pitches gently in low-priority background tasks
          this.fetchAndDecodeBatch(inst, extMidis, { lowPriority: true }).catch(() => {});
        } else if (!this.isClosing && coreLoaded > 0 && this.currentInst === inst) {
          this.onStatus(`实录音源就绪 (${info?.sampleLabel || inst} · ${bank.size}点)`);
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

  // Warm the actual first phrase alongside the core bank. A distant anchor
  // shifts the recorded pick transient and cabinet resonances along with the note.
  async prepareGuitarOpening(events, trackIndex, timeoutMs = 650) {
    const pending = new Map();
    for (const ev of events) {
      if (ev.timeMs > 3000 || pending.size >= 6) break;
      if (ev.type !== 'on' || ev.trackIndex !== trackIndex) continue;
      const note = this._foldPlayableMidi('guitar', ev.note + this.transpose);
      const root = this._findNearestSampleMidi('guitar', note);
      const layer = ev.vel < 0.48 ? 'pp' : 'mf';
      const key = `${layer}/${root}`;
      if (!pending.has(key)) pending.set(key, this._decodeSingleSample('guitar', root, { layer }));
    }
    await Promise.race([Promise.all(pending.values()), new Promise(resolve => setTimeout(resolve, timeoutMs))]);
  }

  async _loadDrumLayers(notes) {
    for (const midi of new Set(notes)) for (const layer of ['pp','rr']) {
      if(this.isClosing)return;
      await this._decodeSingleSample('drums',midi,{layer,lowPriority:true});
    }
  }

  _loadGuitarSoftBank() {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return Promise.resolve();
    if (this._guitarSoftPromise) return this._guitarSoftPromise;
    this._guitarSoftPromise = (async () => {
      let idx = 0;
      const items = [...SAMPLE_MIDIS_GUITAR];
      const worker = async () => {
        while (!this.isClosing && this.audioCtx && this.audioCtx.state !== 'closed' && idx < items.length) {
          const m = items[idx++];
          await this._decodeSingleSample('guitar', m, { layer: 'pp', lowPriority: true });
        }
      };
      await Promise.all(Array.from({ length: 2 }, worker));
    })().catch(() => { this._guitarSoftPromise = null; });
    return this._guitarSoftPromise;
  }

  // Pin core samples. Evict only optional buffers; playing sources retain their own references.
  _cachePianoSample(key, bank, midi, buf) {
    const bytes = buf.length * buf.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
    this.pianoCache.set(key, { bank, midi, bytes });
    this.pianoCacheBytes += bytes;
    const budget = (this.isMobile ? 32 : 64) * 1024 * 1024;
    while (this.pianoCacheBytes > budget && this.pianoCache.size) {
      const [oldKey, oldest] = this.pianoCache.entries().next().value;
      this.pianoCache.delete(oldKey);
      oldest.bank.delete(oldest.midi);
      this.pianoCacheBytes -= oldest.bytes;
    }
  }

  _requestPianoSample(layer, midi, urgent = false) {
    if (layer === 'mf' && PIANO_CORE_MIDIS.includes(midi) && this.sampleBanks.piano.has(midi)) return;
    const key = layer === 'mf' ? `piano/${midi}` : `piano/${layer}/${midi}`;
    const hit = this.pianoCache.get(key);
    if (hit) {
      this.pianoCache.delete(key);
      this.pianoCache.set(key, hit);
      return;
    }
    if (this.decodingSamplePromises.has(key) || this.pianoRetryAfter.get(key) > performance.now()) return;
    const queued = this.pianoQueue.get(key);
    if (queued) {
      if (urgent) queued.urgent = true;
      return;
    }
    this.pianoQueue.set(key, { layer, midi, urgent });
    this._drainPianoQueue();
  }

  _drainPianoQueue() {
    while (!this.isClosing && this.pianoQueue.size && this.pianoDecoders < (this.isMobile ? 1 : 2)) {
      // Attacks take priority over speculative warmup and release noises.
      let key;
      for (const [id, job] of this.pianoQueue) {
        key ??= id;
        if (job.urgent) { key = id; break; }
      }
      const { layer, midi } = this.pianoQueue.get(key);
      this.pianoQueue.delete(key);
      this.pianoDecoders++;
      this._decodeSingleSample('piano', midi, { layer, lowPriority: true }).then(buf => {
        this.pianoDecoders--;
        if (this.isClosing) return;
        if (buf) this.pianoRetryAfter.delete(key);
        else this.pianoRetryAfter.set(key, performance.now() + 15000);
        this._drainPianoQueue();
      });
    }
  }

  warmPianoAttack(note, velocity) {
    if (!this.audioCtx || this.isClosing || this.pianoQueue.size >= (this.isMobile ? 2 : 5)) return;
    const target = this._findNearestSampleMidi('piano', note + this.transpose);
    const layer = pianoLayer(this.unaCordaOn ? velocity * .68 : velocity);
    this._requestPianoSample(layer, target);
  }

  async loadInstrumentSamples(inst) {
    return this.loadCoreSamples(inst, 0);
  }

  _getCalibratedPianoRelease(midi) {
    // Shorter felt contact tails in the middle register keep detached
    // notes distinct. Ease back into the undamped top register above E6.
    if (midi < 48) return .39 + (48 - midi) * .015;
    if (midi < 76) return .39 - (midi - 48) * .005;
    return .25 + (midi - 76) * .026;
  }

  getNearestSample(inst, targetMidi, vel = 0.75) {
    const bank = this.sampleBanks[inst];
    if (getInstrument(inst).acoustics?.isPercussion) return closestTake(bank, targetMidi, 'mf', 0);
    if (inst === 'piano') {
      const layer = pianoLayer(vel);
      const take = closestTake(this.pianoExtraBanks[layer], targetMidi, layer, 2);
      if (take) return take;
      const main = closestTake(bank, targetMidi, 'mf');
      if (main && Math.abs(main.midi - targetMidi) <= 3) return main;
      // A local sample from another dynamic beats stretching a distant
      // core recording by an octave or more during a cache miss.
      return closestTake(this.pianoExtraBanks.pp, targetMidi, 'pp', 2)
        || closestTake(this.pianoExtraBanks.ff, targetMidi, 'ff', 2) || main;
    }
    if (inst === 'guitar' && vel < .48) {
      const take = closestTake(this.guitarSoftBank, targetMidi, 'pp', 3);
      if (take) return take;
    }
    return closestTake(bank, targetMidi, 'mf');
  }

  getPluckBuffer(inst, midi, bright) {
    const brightnessStep = Math.round(bright * 10);
    bright = brightnessStep / 10;
    const key = `${inst}_${midi}_${brightnessStep}_${this.tuningA4}_${this.temperament}`;
    if (this.ksCache.has(key)) return this.ksCache.get(key);
    const freq = midiToFreq(midi, this.tuningA4, this.temperament);
    const sr = this.audioCtx.sampleRate;
    const isGz = inst === 'guzheng';
    const len = Math.floor(sr * (isGz ? 2.4 : 2.1));
    const buf = this.audioCtx.createBuffer(2, len, sr);
    // Subtract the damping filter delay and interpolate backwards in time.
    // Reading the next cell instead makes short strings play sharp.
    const lag = .5 - bright * .22;
    const period = Math.max(2, sr / freq - lag);
    const dLen = Math.max(2, Math.floor(period));
    const frac = period - dLen;
    const decay = (isGz ? 0.9968 : 0.9958) - Math.max(0, (midi - 60) * 0.0002);
    const pickPos = isGz ? 0.13 : 0.28;
    const bC = 0.20 + bright * (isGz ? 0.42 : 0.32);

    for (let ch = 0; ch < 2; ch++) {
      const out = buf.getChannelData(ch);
      const ring = new Float32Array(dLen);
      const exc = new Float32Array(dLen);
      let lp = 0;
      const combShift = Math.max(1, Math.floor(dLen * pickPos));
      for (let i = 0; i < dLen; i++) { lp = lp * (1 - bC) + (Math.random() * 2 - 1) * bC; exc[i] = lp; }
      for (let i = 0; i < dLen; i++) ring[i] = (exc[i] - exc[(i + combShift) % dLen] * 0.65) * 0.85;

      let ptr = 0, prev = 0, last = ring[dLen-1], by1 = 0, by2 = 0;
      const r = .96;
      const feedback = 2*r*Math.cos(2*Math.PI*(isGz ? 410 : 280)/sr);
      for (let i = 0; i < len; i++) {
        const i0 = ptr, i1 = (ptr + 1) % dLen;
        const cur = ring[i0] * (1-frac) + last * frac;
        last = ring[i0];
        const filt = (cur * (1-lag) + prev * lag) * decay;
        prev = cur; ring[i0] = filt; ptr = i1;
        const body = cur * 0.12 + feedback * by1 - r * r * by2;
        by2 = by1; by1 = body;
        const env = i > len * 0.82 ? (len - i) / (len * 0.18) : 1;
        out[i] = Math.max(-1, Math.min(1, (cur * 0.86 + body * 0.18) * env * (ch ? 0.96 : 1.0)));
      }
    }
    // These stereo fallback buffers can approach 1 MB each at 48 kHz.
    if (this.ksCache.size >= (this.isMobile ? 8 : 16)) this.ksCache.delete(this.ksCache.keys().next().value);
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

  _enforceFadingCeiling(maxOverride = null) {
    const maxFading = maxOverride !== null ? maxOverride : (this.isMobile ? 4 : 6);
    if (this.fadingVoices.size <= maxFading) return;
    const now = this.audioCtx ? this.audioCtx.currentTime : Infinity;
    let excess = this.fadingVoices.size - maxFading;
    // First immediately clean up any fading voice whose fade has already reached silence
    for (const v of [...this.fadingVoices]) {
      if (excess <= 0) break;
      if (!v._fadeEndTime || now >= v._fadeEndTime) {
        try { v.forceKillNow?.(); } catch { this.fadingVoices.delete(v); }
        excess--;
      }
    }
    for (const v of [...this.fadingVoices]) {
      if (excess <= 0) break;
      try {
        if (typeof v.forceKillNow === 'function') v.forceKillNow();
        else this.fadingVoices.delete(v);
      } catch {
        this.fadingVoices.delete(v);
      }
      excess--;
    }
  }

  _enforceVoiceLimit() {
    const cap = Math.max(8, this.maxVoices || this.maxGlobalVoices);
    // Clean up any already-faded voices first before counting total live audio-thread sources
    if (this.fadingVoices.size > 0 && this.audioCtx) {
      const now = this.audioCtx.currentTime;
      for (const v of [...this.fadingVoices]) {
        if (v._fadeEndTime && now >= v._fadeEndTime) {
          try { v.forceKillNow?.(); } catch { this.fadingVoices.delete(v); }
        }
      }
    }
    const maxActiveTarget = Math.max(8, cap - Math.min(this.fadingVoices.size, this.isMobile ? 3 : 5));
    while (this.activeVoices.length >= maxActiveTarget) {
      let victimIdx = this.activeVoices.findIndex(v => v.released);
      if (victimIdx < 0) victimIdx = this.activeVoices.findIndex(v => v._sustained);
      if (victimIdx < 0) victimIdx = this.activeVoices.findIndex(v => v.isLayer);
      if (victimIdx < 0 && this.ensembleInsts.length > 1) {
        // Steal oldest voice from the instrument holding the most live slots so no single instrument starves others
        const counts = new Map();
        let topInst = null;
        let topCount = 0;
        for (let i = 0; i < this.activeVoices.length; i++) {
          const id = this.activeVoices[i].inst;
          const c = (counts.get(id) || 0) + 1;
          counts.set(id, c);
          if (c > topCount) { topCount = c; topInst = id; }
        }
        if (topInst && topCount >= 3) {
          victimIdx = this.activeVoices.findIndex(v => v.inst === topInst);
        }
      }
      if (victimIdx < 0) victimIdx = 0;
      const [victim] = this.activeVoices.splice(victimIdx, 1);
      try {
        if (typeof victim.choke === 'function') victim.choke(null, 0.014);
        else victim.stop(true);
      } catch {}
    }
    // Reserve a slot for the incoming attack before admitting any cosmetic sounds.
    const spare = cap - this.activeVoices.length - 1;
    this._enforceFadingCeiling(spare);
    while (this.pianoDetails.size + this.fadingVoices.size > spare && this.pianoDetails.size) {
      this.pianoDetails.values().next().value();
    }
  }

  _registerVoice(voiceObj, isLayer) {
    voiceObj.released = false;
    voiceObj._sustained = false;
    voiceObj.isLayer = isLayer;
    this.activeVoices.push(voiceObj);
    return voiceObj;
  }

  _markVoiceFading(voiceObj) {
    const idx = this.activeVoices.indexOf(voiceObj);
    if (idx >= 0) this.activeVoices.splice(idx, 1);
    if (!voiceObj._cleaned) this.fadingVoices.add(voiceObj);
  }

  _unregisterVoice(voiceObj) {
    const idx = this.activeVoices.indexOf(voiceObj);
    if (idx >= 0) this.activeVoices.splice(idx, 1);
    this.fadingVoices.delete(voiceObj);
  }

  _pruneChokedHeldNotes(chokedVoice) {
    for (const [k, entry] of this.heldNotes.entries()) {
      if (entry.voices.includes(chokedVoice) && entry.voices.every(v => v._choked || v._cleaned)) {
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
      guitar: [0, 1.0, 0.26, 0.40, 0.14, 0.16, 0.06, 0.05],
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

  _applyPluckedCrossDamping(inst, midi, whenSec, ac = {}, trackKey = null, voiceOpts = null) {
    if (inst !== 'guzheng' && inst !== 'guitar' && inst !== 'harp') return;
    const ensCount = this.ensembleInsts.length;
    const dampSec = ac.crossDampSec ?? (inst === 'harp' ? 0.12 : 0.072);
    const tgRole = voiceOpts?.guitarRole
      || (ac.twinGuitar && trackKey === ac.twinGuitar.leadTrackKey ? 'lead'
        : (ac.twinGuitar && trackKey === ac.twinGuitar.rhythmTrackKey ? 'rhythm' : null));
    const isTwinTrack = !!(ac.twinGuitar && tgRole);
    let maxRing;
    if (isTwinTrack) {
      maxRing = tgRole === 'rhythm' ? (ac.twinGuitar.rhythmMaxPoly ?? 2) + 1 : 2;
    } else if (ensCount >= 2) {
      if (inst === 'guitar') maxRing = ensCount >= 4 ? 3 : 4;
      else maxRing = ensCount >= 4 ? (this.isMobile ? 4 : 5) : (this.isMobile ? 5 : 7);
    } else {
      maxRing = ac.crossDampMaxRing ?? (inst === 'guitar' ? 8 : (inst === 'harp' ? 10 : 12));
    }
    // 1) Gentle same-pitch/same-string cross-damping on rapid repeated plucks or strums (scoped per guitarist track in Twin-Guitar mode)
    const ringingSameInst = [];
    for (const v of this.activeVoices) {
      if (v.inst !== inst || v._crossDamped || v._choked) continue;
      if (isTwinTrack && v.trackKey !== trackKey) continue;
      if (v.midi === midi && typeof v.crossDamp === 'function') {
        v.crossDamp(whenSec, dampSec);
      } else {
        ringingSameInst.push(v);
      }
    }
    // 2) Keep rapid glissandos, harp arpeggios & fast guitar strums crisp by softly trimming oldest excess ringing tails
    if (ringingSameInst.length >= maxRing) {
      const excess = ringingSameInst.length - maxRing + 1;
      const trimSec = ensCount >= 2 ? (inst === 'guitar' ? 0.05 : 0.11) : (inst === 'guitar' ? 0.08 : 0.18);
      for (let i = 0; i < excess; i++) {
        if (typeof ringingSameInst[i].crossDamp === 'function') {
          ringingSameInst[i].crossDamp(whenSec, trimSec);
        }
      }
    }
  }

  /**
   * Enforce physical acoustic polyphony limits:
   * - Monophonic wind/brass (Dizi, Horn): strictly 1 active voice per tube; simultaneous notes within 15ms
   *   obey Top-Note Melody Priority (higher pitch wins, lower chord notes suppressed); sequential notes
   *   smoothly choke any sounding or releasing tail over monoChokeSec (~24ms) with zero click.
   * - Twin-Guitar stage tracks (Lead midi_0 / Rhythm midi_1): Lead smoothly chokes sequential single-note
   *   runs (eliminates distorted semitone bleed!) without choking Rhythm power chords; Rhythm gets its own
   *   clean 2-voice power-chord lane so chord transitions snap crisply.
   * - Bounded-polyphony instruments (e.g. Violin maxPolyphony: 2) & dynamic ensemble per-instrument budgets
   *   so 5-8 simultaneous instruments never saturate the global voice ceiling.
   * Returns true if the incoming note should be suppressed.
   */
  _enforceInstrumentPolyphony(inst, midi, whenSec, isLayer, ac, trackKey = null, voiceOpts = null, connected = null) {
    const CHORD_WINDOW_SEC = 0.015;
    const ensCount = this.ensembleInsts.length;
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
        if (typeof v.choke === 'function') v.choke(whenSec, v === connected ? ac.slur.fadeMs * .004 : fadeSec);
        else v.stop(true, whenSec);
      }
      return false;
    }

    // A released key can still have a long damper tail. On a re-strike
    // reunite that string with the new attack without silencing other tracks.
    if (inst === 'piano') {
      for (const v of samePool) {
        if (v.midi === midi && v.released && v.trackKey === trackKey && v.startTime < whenSec) {
          v.choke?.(whenSec, midi < 48 ? .085 : .055);
        }
      }
    }

    // Percussion overlap control: max 2 simultaneous hits on identical drum pad + ensemble drum voice cap
    if (ac.isPercussion) {
      const samePad = samePool.filter(v => v.midi === midi);
      if (samePad.length >= 2) {
        const oldest = samePad[0];
        if (typeof oldest.choke === 'function') oldest.choke(whenSec, 0.025);
        else oldest.stop(true, whenSec);
      }
      const drumCap = ensCount >= 4 ? (this.isMobile ? 5 : 6) : (ensCount >= 2 ? 8 : 14);
      const liveDrums = samePool.filter(v => !v._choked);
      if (liveDrums.length >= drumCap) {
        const excess = liveDrums.length - drumCap + 1;
        for (let i = 0; i < excess && i < liveDrums.length; i++) {
          if (typeof liveDrums[i].choke === 'function') liveDrums[i].choke(whenSec, 0.025);
          else liveDrums[i].stop(true, whenSec);
        }
      }
      return false;
    }

    // Twin-Guitar per-track articulation: Lead runs choke prior sequential Lead notes (zero A5+G#5 clash!)
    // while keeping Rhythm power chords untouched on their own independent 2-voice lane.
    if (ac.twinGuitar && (trackKey || voiceOpts?.guitarRole)) {
      const tg = ac.twinGuitar;
      const role = voiceOpts?.guitarRole
        || (trackKey === tg.leadTrackKey ? 'lead' : (trackKey === tg.rhythmTrackKey ? 'rhythm' : null));
      const sameTrack = samePool.filter(v => v.trackKey === trackKey);
      if (role === 'lead') {
        const leadFade = Math.max(0.014, tg.leadMonoChokeSec ?? 0.018);
        for (const v of sameTrack) {
          if (whenSec - v.startTime > 0.018) {
            if (typeof v.choke === 'function') v.choke(whenSec, leadFade);
            else v.stop(true, whenSec);
          }
        }
      } else if (role === 'rhythm') {
        const rMax = Math.max(2, tg.rhythmMaxPoly ?? 2);
        const rFade = Math.max(0.016, ac.polyChokeSec ?? 0.020);
        // If a new power chord starts after >25ms, choke older ringing chord notes so transitions stay tight
        const olderChord = sameTrack.filter(v => (whenSec - v.startTime) > 0.025);
        for (const v of olderChord) {
          if (typeof v.choke === 'function') v.choke(whenSec, rFade);
          else v.stop(true, whenSec);
        }
        const liveTrack = sameTrack.filter(v => !v._choked);
        if (liveTrack.length >= rMax) {
          const excess = liveTrack.length - rMax + 1;
          for (let i = 0; i < excess && i < liveTrack.length; i++) {
            if (typeof liveTrack[i].choke === 'function') liveTrack[i].choke(whenSec, rFade);
            else liveTrack[i].stop(true, whenSec);
          }
        }
      }
    }

    const livePool = samePool.filter(v => !v._choked);
    let effMaxPoly = (typeof ac.maxPolyphony === 'number' && ac.maxPolyphony > 0) ? ac.maxPolyphony : null;
    if (ensCount >= 2) {
      if (inst === 'guitar') {
        effMaxPoly = Math.min(effMaxPoly ?? 4, ensCount >= 4 ? 3 : 4);
      } else if (inst === 'piano') {
        const pianoBudget = Math.max(8, Math.floor(this.maxGlobalVoices * (ensCount >= 4 ? 0.38 : 0.50)));
        effMaxPoly = effMaxPoly ? Math.min(effMaxPoly, pianoBudget) : pianoBudget;
      } else if (inst === 'harp' || inst === 'guzheng') {
        const pluckBudget = ensCount >= 4 ? (this.isMobile ? 4 : 6) : (this.isMobile ? 6 : 8);
        effMaxPoly = effMaxPoly ? Math.min(effMaxPoly, pluckBudget) : pluckBudget;
      }
    }

    if (effMaxPoly && effMaxPoly > 0) {
      const fadeSec = ensCount >= 2
        ? Math.min(0.020, Math.max(0.014, ac.polyChokeSec ?? 0.018))
        : Math.max(0.015, ac.polyChokeSec ?? (inst === 'piano' ? 0.018 : 0.028));
      const isHardPoly = typeof ac.maxPolyphony === 'number' && ac.maxPolyphony > 0 && ac.maxPolyphony <= 4;
      if (isHardPoly) {
        const simulHigher = livePool.filter(
          v => !v.released && Math.abs(whenSec - v.startTime) <= CHORD_WINDOW_SEC && v.midi > midi
        );
        if (simulHigher.length >= effMaxPoly) {
          return true;
        }
      }
      if (livePool.length >= effMaxPoly) {
        // Prefer choking already-releasing / sustained tails first, then lowest simultaneous chord notes, then oldest
        const victims = [...livePool].sort((a, b) => {
          if (!!a.released !== !!b.released) return a.released ? -1 : 1;
          if (!!a._sustained !== !!b._sustained) return a._sustained ? -1 : 1;
          const aSim = Math.abs(whenSec - a.startTime) <= CHORD_WINDOW_SEC;
          const bSim = Math.abs(whenSec - b.startTime) <= CHORD_WINDOW_SEC;
          if (aSim && bSim) return a.midi - b.midi;
          return a.startTime - b.startTime;
        });
        const needChoke = livePool.length - effMaxPoly + 1;
        for (let i = 0; i < needChoke && i < victims.length; i++) {
          if (typeof victims[i].choke === 'function') victims[i].choke(whenSec, fadeSec);
          else victims[i].stop(true, whenSec);
        }
      }
    }
    return false;
  }

  _connectedVoice(inst, midi, when, vel, isLayer, trackKey, ac) {
    if (!ac.slur || vel >= .94) return null;
    // Look at audio-clock release times, not the wall-clock order of MIDI
    // callbacks. A held violin note may be an intentional double stop.
    for (let i = this.activeVoices.length - 1; i >= 0; i--) {
      const v = this.activeVoices[i];
      if (v.inst !== inst || v.trackKey !== trackKey || v.isLayer !== isLayer || v._choked || v.startTime > when) continue;
      const interval = Math.abs(v.midi - midi);
      if (!interval || interval > ac.slur.maxStep || when - v.startTime < .035) return null;
      if (vel > v.vel + .21 || (!ac.monophonic && !v.released)) return null;
      if (v.released && (!Number.isFinite(v.releaseTime) || Math.abs(when - v.releaseTime) > ac.slur.gapMs / 1000)) return null;
      return v;
    }
    return null;
  }

  _strikeIndex(inst, midi, when, isLayer, trackKey) {
    for (let i = this.activeVoices.length - 1; i >= 0; i--) {
      const v = this.activeVoices[i];
      if (v.inst !== inst || v.midi !== midi || v.trackKey !== trackKey || v.isLayer !== isLayer || v._choked) continue;
      const gap = when - v.startTime;
      if (gap >= .016 && gap <= .42) return ((v.strike ?? 0) + 1) % STRIKE_VARIATION.length;
    }
    return 0;
  }

  createVoiceForInst(inst, rawMidi, vel, gainScale = 1.0, startTime = null, trackKey = null, voiceOpts = null) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return null;
    const def = getInstrument(inst);
    const ac = def.acoustics || {};
    const safeRawMidi = clampFinite(rawMidi, 60, 0, 127);
    const safeVel = clampFinite(vel, 0.8, 0.01, 1.0);
    const safeGainScale = clampFinite(gainScale, 1.0, 0, 2.0);
    const midi = this._foldPlayableMidi(inst, safeRawMidi);
    const ensCount = this.ensembleInsts.length;
    const isEnsembleCtx = !!(voiceOpts?.isEnsemble || ensCount >= 2);
    const isLayer = voiceOpts?.isLayer !== undefined
      ? !!voiceOpts.isLayer
      : (safeGainScale < 0.8 && !voiceOpts?.isEnsemble && ensCount <= 1);
    const ctxNow = this.audioCtx.currentTime;
    const safeStartTime = (startTime !== null && Number.isFinite(startTime)) ? startTime : null;
    const preNow = safeStartTime !== null ? Math.max(ctxNow, safeStartTime) : (ctxNow + 0.003);

    // A quiet, close step in a fast lead run is a hammer-on/pull-off. Read
    // the previous voice before choking it, and keep repeated notes picked.
    const connected = this._connectedVoice(inst, midi, preNow, safeVel, isLayer, trackKey, ac);
    const amount=clampFinite((this.expression?.[inst]??(inst==='drums'?65:0))/100,0,0,1);
    const strike = ac.isPercussion || ac.pluck || inst==='piano' ? this._strikeIndex(inst, midi, preNow, isLayer, trackKey) : 0;
    const variation = STRIKE_VARIATION[strike]*(ac.isPercussion?amount:1);
    const legato = inst === 'guitar' && voiceOpts?.guitarRole === 'lead' && safeVel < 0.72
      && this.activeVoices.some(v => v.inst === inst && v.trackKey === trackKey && !v._choked
        && v.isLayer === isLayer && preNow - v.startTime > 0.025 && preNow - v.startTime < 0.18
        && (!v.released || preNow - v.releaseTime < .022)
        && v.midi !== midi && Math.abs(v.midi - midi) <= 3);
    if (this._enforceInstrumentPolyphony(inst, midi, preNow, isLayer, ac, trackKey, voiceOpts, connected)) {
      return null;
    }
    this._enforceVoiceLimit();

    const freq = clampFinite(midiToFreq(midi, this.tuningA4, this.temperament), 440, 20, 16000);
    const unaActive = this.unaCordaOn && ac.unaCorda;
    const touch = inst === 'piano' && unaActive ? safeVel * .68 : safeVel;
    const palm=inst==='guitar'?clampFinite(this.expression?.palm/100,0,0,1):0;
    const stringBend=inst==='guitar'?clampFinite(this.expression?.stringBend/100,0,0,1):0;
    let smp = this.getNearestSample(inst, midi, inst==='guitar'?Math.min(1,touch+amount*.48):touch);
    if(ac.isPercussion) {
      const layer=touch<.51?'pp':amount>0 && strike%2?'rr':null;
      const buffer=this.drumLayers[layer]?.get(midi);
      if(buffer)smp={midi,layer,buffer};
    }
    if(inst==='piano' && strike && smp && Math.abs(smp.midi-midi)===1 && variation<0) {
      const other=smp.midi+Math.sign(midi-smp.midi)*3;
      const alt=(smp.layer==='mf'?this.sampleBanks.piano:this.pianoExtraBanks[smp.layer])?.get(other);
      if(alt)smp={...smp,midi:other,buffer:alt};
    }
    // Alternate adjacent recorded plucks only between two roots. Never
    // change layer, stretch by more than two semitones or fetch an extra file.
    if (ac.pluck && !legato && variation < 0 && smp && Math.abs(smp.midi - midi) === 1) {
      const other = smp.midi + Math.sign(midi - smp.midi) * 3;
      const bank = smp.layer === 'pp' ? this.guitarSoftBank : this.sampleBanks[inst];
      if (bank.has(other)) smp = { midi: other, layer: smp.layer, buffer: bank.get(other) };
    }
    if (!smp && ac.isPercussion) {
      if (!this.drumTransients.has(midi)) {
        this.drumTransients.set(midi, drumTransient(this.audioCtx, midi));
      }
      smp = { midi, layer: 'fallback', buffer: this.drumTransients.get(midi) };
    }
    if (inst === 'piano') {
      // Sound this attack immediately. Warm only the register and velocity being played.
      const target = this._findNearestSampleMidi(inst, midi);
      this._requestPianoSample(pianoLayer(touch), target, true);
      if (!isLayer) {
        this._requestPianoSample('mech', pianoKeyNoise(midi));
      }
      if (!isLayer && midi < ac.noDamperAboveMidi && !unaActive) {
        const rel = PIANO_RESONANCE_MIDIS.reduce((a, b) => Math.abs(b - midi) < Math.abs(a - midi) ? b : a);
        this._requestPianoSample('rel', rel);
      }
    }

    if (inst === 'guzheng' || inst === 'guitar' || inst === 'harp') {
      this._applyPluckedCrossDamping(inst, midi, preNow, ac, trackKey, voiceOpts);
    }

    // Twin-Guitar live-stage balancing & alternate-picking stroke realism
    let effVel = safeVel;
    let effGainScale = safeGainScale;
    if (ac.twinGuitar) {
      const tg = ac.twinGuitar;
      if (!legato) {
        this._guitarPickAlt = (this._guitarPickAlt || 0) ^ 1;
        effGainScale *= this._guitarPickAlt ? 0.98 : 1.015;
      }
      if (voiceOpts?.guitarRole === 'rhythm' || (!voiceOpts?.guitarRole && trackKey === tg.rhythmTrackKey)) {
        effVel = Math.max(tg.rhythmVelMin ?? 0.30, Math.min(0.76, safeVel * (tg.rhythmVelBoost ?? 0.96)));
        effGainScale *= (tg.rhythmGainScale ?? 0.72);
      }
    }
    const resolvedVoiceOpts = trackKey ? { ...(voiceOpts || {}), trackKey } : voiceOpts;

    // Physical Acoustic Drum Kit Hi-Hat Choke: Closed Hi-Hat (42) smoothly silences ringing Open Hi-Hat (46)
    if (ac.isPercussion && midi === 42) {
      for (const v of [...this.activeVoices]) {
        if (v.inst === inst && v.midi === 46 && !v._choked) {
          if (typeof v.choke === 'function') v.choke(preNow, 0.028);
          else v.stop(true, preNow);
        }
      }
    }

    if (smp) {
      const seamlessLoop = ac.sustainLoop ? this.getSeamlessLoopBuffer(smp.buffer, ac.sustainLoop) : null;
      // Re-sample audioCtx.currentTime AFTER any synchronous buffer preparation so the attack ramp
      // ALWAYS begins cleanly from 0 before the first rendered audio quantum (never skipped!).
      const now = safeStartTime !== null ? Math.max(this.audioCtx.currentTime, safeStartTime) : (this.audioCtx.currentTime + 0.003);

      const src = this.audioCtx.createBufferSource();
      if (seamlessLoop) {
        src.buffer = seamlessLoop.buffer;
        src.loop = true;
        src.loopStart = seamlessLoop.loopStart;
        src.loopEnd = seamlessLoop.loopEnd;
      } else {
        src.buffer = smp.buffer;
      }
      const calibration = SAMPLE_CALIBRATION[smp.layer === 'mf' ? inst : `${inst}/${smp.layer}`];
      const index = calibration ? (smp.midi - calibration.first) / 3 : -1;
      const stretch = inst === 'piano' && this.temperament === 'equal' ? pianoStretch(midi) : 0;
      const tuningCents = ac.isPercussion ? 0 : this._computeTuningCents(midi) + stretch;
      const baseDetune = tuningCents - (calibration?.cents[index] ?? 0);
      const pad = ac.isPercussion ? drumTouch(midi) : null;
      if (pad) {
        src.playbackRate.value = 1.0;
        src.detune.setValueAtTime(variation * pad.maxCents, now);
      } else {
        const rate = clampFinite(Math.pow(2, (midi - smp.midi) / 12), 1.0, 0.125, 8.0);
        src.playbackRate.value = rate;
        const initDetune = clampFinite(baseDetune + this.pitchBendCents, 0, -1200, 1200);
        if(Array.isArray(voiceOpts?.bend) && voiceOpts.bend.length && ['dizi','violin','guitar','horn','guzheng'].includes(inst)){
          src.detune.setValueAtTime(initDetune,now);
          for(const point of voiceOpts.bend) {
            if(!Array.isArray(point) || !Number.isFinite(point[0]) || point[0]<0 || point[0]>25000)continue;
            const shift=clampFinite(point[1],0,-80,80);
            src.detune.linearRampToValueAtTime(initDetune+shift,now+point[0]/1000/(voiceOpts.speed||1));
          }
        } else if(inst==='violin' && connected && amount>0) {
          const slide=Math.max(-160,Math.min(160,(connected.midi-midi)*100))*amount;
          src.detune.setValueAtTime(initDetune+slide,now);
          src.detune.linearRampToValueAtTime(initDetune,now+.035+.09*amount);
        } else {
          src.detune.setValueAtTime(initDetune, now);
          if(stringBend>0 && voiceOpts?.guitarRole!=='rhythm') {
            src.detune.setValueAtTime(initDetune,now+.09);
            src.detune.linearRampToValueAtTime(initDetune+stringBend*200,now+.25);
            src.detune.setTargetAtTime(initDetune,now+.38,.08);
          }
          if(inst==='guzheng' && amount>0) {
            src.detune.setValueAtTime(initDetune,now+.07);
            src.detune.linearRampToValueAtTime(initDetune+amount*95,now+.21);
            src.detune.setTargetAtTime(initDetune,now+.26,.085);
          }
        }
      }

      const dynCurve = ac.isPercussion ? 1.18 : (inst === 'piano' ? 1.44 : 1.32);
      const dynGain = Math.pow(Math.max(0.06, Math.min(1.0, effVel)), dynCurve) * effGainScale * (unaActive ? ac.unaCorda.gainScale : 1.0);
      const gainBoost = clampFinite(ac.gainBoost, 1.0, 0.1, 2.5);
      const trim = calibration?.trimDb ? 10 ** ((calibration.trimDb[index] ?? 0) / 20) : 1;
      const peakAmp = clampFinite(dynGain * gainBoost * trim, 0.5, 0, 2.4);
      const softness = (1-effVel) * (ac.velLowpass?.softAttack ?? 0);
      const entryMs = connected && seamlessLoop ? calibration?.slurMs?.[index] : 0;
      let attackDur = clampFinite(ac.attack, .006, .001, .5) * (1+softness);
      if (legato) attackDur = .011;
      else if (entryMs) attackDur = ac.slur.fadeMs / 1000;
      else if (ac.pluck) attackDur += (ac.pluck.softMs * (1-effVel) + ac.pluck.repeatMs * variation) / 1000;
      else if (pad) attackDur += (pad.softMs * (1-effVel) + .65 * variation) / 1000;
      const ng = this.audioCtx.createGain();
      ng.gain.value = 0;
      ng.gain.setValueAtTime(0, now);
      if (entryMs) {
        ng.gain.linearRampToValueAtTime(.71 * peakAmp, now + attackDur * .5);
      } else if (inst === 'guitar' || ac.sustainLoop) {
        // Ease both ends of the ramp, especially when starting inside a
        // vibrating string for a hammer-on rather than at the pick transient.
        ng.gain.linearRampToValueAtTime(0.15 * peakAmp, now + attackDur * 0.25);
        ng.gain.linearRampToValueAtTime(0.85 * peakAmp, now + attackDur * 0.75);
      }
      ng.gain.linearRampToValueAtTime(peakAmp, now + attackDur);
      let envelope=ng, flutter;
      if(palm>0) {
        envelope=this.audioCtx.createGain();
        ng.connect(envelope);
        envelope.gain.setTargetAtTime((1-palm)**3,now+attackDur+.012,.022+.12*(1-palm));
      }
      if(inst==='dizi' && amount>0) {
        const osc=this.audioCtx.createOscillator(), depth=this.audioCtx.createGain();
        osc.frequency.value=23+4*effVel;
        depth.gain.setValueAtTime(0,now);
        envelope=this.audioCtx.createGain();
        ng.connect(envelope);
        depth.gain.linearRampToValueAtTime(.18*amount,now+attackDur+.04);
        osc.connect(depth).connect(envelope.gain);osc.start(now);
        flutter=()=>{osc.stop();osc.disconnect();depth.disconnect();};
      }
      if (pad) {
        const body = pad.body + (1 - pad.body) * effVel;
        ng.gain.setTargetAtTime(peakAmp * body, now + .012, pad.decay);
      }

      const panValue = this._computeVoicePan(inst, midi, ac, resolvedVoiceOpts);
      const pan = this.createSafePanner(panValue);

      // Bow and wind voices keep a live modulation input even at zero depth.
      let vibOsc = null;
      let vibDepthNode = null;
      let vibStartSec = now;
      let vibStopped = false;
      let fullDepth = 0;
      const allowVib = !voiceOpts?.bend && ac.vibrato && (ac.sustainLoop || this.vibratoScale > 0.02)
        && (typeof ac.vibrato.minMidi !== 'number' || midi >= ac.vibrato.minMidi)
        && !(inst === 'guitar' && voiceOpts?.guitarRole === 'rhythm')
        && !(isEnsembleCtx && ensCount >= 3 && inst === 'guitar');
      if (allowVib) {
        vibOsc = this.audioCtx.createOscillator();
        vibDepthNode = this.audioCtx.createGain();
        vibDepthNode.gain.value = 0;
        vibOsc.frequency.value = clampFinite(ac.vibrato.rate + (Math.random() - 0.5) * 0.25, 5.2, 0.5, 20);
        const vibDelay = Math.max(0, clampFinite(ac.vibrato.delaySec, 0, 0, 2.0));
        const vibRamp = Math.max(0.02, clampFinite(ac.vibrato.rampSec, 0.25, 0.02, 2.0));
        const expression = ac.sustainLoop ? .5 + .5 * effVel : 1;
        fullDepth = ac.vibrato.depthCents * expression;
        const vibDepth = clampFinite(fullDepth * this.vibratoScale, 6, 0, 60);
        vibStartSec = now + vibDelay;
        vibDepthNode.gain.setValueAtTime(0.0, now);
        if (vibDelay > 0.005) {
          vibDepthNode.gain.setValueAtTime(0.0, vibStartSec);
        }
        vibDepthNode.gain.linearRampToValueAtTime(vibDepth, vibStartSec + vibRamp);
        vibOsc.connect(vibDepthNode).connect(src.detune);
        vibOsc.start(vibStartSec);
      }

      // Physical velocity-sensitive acoustic warmth (shared per-instrument bus handles EQ + reverb send!)
      // In multi-instrument ensemble mode skip redundant per-voice BiquadFilter on non-piano secondary voices.
      let softLp = null;
      let lpCutoff = Infinity;
      const wantPerVoiceLp = palm>0 || !isEnsembleCtx || unaActive || ac.sustainLoop
        || (inst === 'piano' && effVel < 0.58 && this.activeVoices.length < 24);
      const profile = ac.velLowpass;
      if (wantPerVoiceLp && profile) {
        lpCutoff = voiceCutoff(profile, effVel, this.brightness, smp.layer, freq, pad);
        if(inst==='horn') lpCutoff*=1+.78*amount*effVel;
        if(inst==='guitar') lpCutoff*=(1+.22*amount)*(1-.74*palm);
      }
      const softLimit = unaActive ? Math.max(freq * 1.6, ac.unaCorda.lowpassFreq ?? 3100) : 20000;
      const ceiling = Math.min(this.audioCtx.sampleRate * .47, softLimit);
      if (unaActive || ac.sustainLoop || lpCutoff < 14800) {
        const target = Math.min(ceiling, lpCutoff);
        const edge = entryMs ? 0 : (profile?.attackOctaves ?? 0) * (1-effVel*.55) + variation * .16;
        const onset = Math.min(ceiling, target * 2 ** edge);
        softLp = this.audioCtx.createBiquadFilter();
        softLp.type = 'lowpass';
        // Web Audio lowpass Q is in dB. Avoid a resonant peak at cutoff.
        softLp.Q.value = -3;
        softLp.frequency.setValueAtTime(onset, now);
        if (onset !== target) softLp.frequency.exponentialRampToValueAtTime(target, now + profile.settleMs/1000);
        if (ac.pluck) {
          const body = Math.max(freq * 1.9, target * ac.pluck.bodyRatio);
          // End automation early so the filter can run with constant
          // coefficients throughout the rest of a multi-second ring.
          softLp.frequency.exponentialRampToValueAtTime(Math.min(body, target),
            now + (profile.settleMs + ac.pluck.bodyMs) / 1000);
        }
        src.connect(softLp).connect(ng);
      } else {
        src.connect(ng);
      }
      envelope.connect(pan);
      this._routeVoiceOutput(inst, pan, ac);
      src.start(now, legato ? .045 : (entryMs || calibration?.skipMs?.[index] || 0) / 1000);

      const ctxRef = this.audioCtx;
      const engineRef = this;
      const isNaturalRing = !!ac.isPercussion || (!!ac.naturalRing && !(inst==='harp' && amount>0)) || (typeof ac.noDamperAboveMidi === 'number' && midi >= ac.noDamperAboveMidi);
      const baseRelease = inst === 'piano' ? this._getCalibratedPianoRelease(midi) : clampFinite(ac.release, 0.34, 0.04, 2.5);
      const rawReleaseDur = clampFinite(baseRelease, 0.34, 0.04, 2.5);
      const releaseDur = (isEnsembleCtx && inst === 'piano') ? (rawReleaseDur * 0.72) : rawReleaseDur;
      const damperTwoStage = !!ac.damperTwoStage;
      const minManualRing = ac.minManualRingSec || 0;
      const attackEnd = now + attackDur + 0.004;
      let stopped = false;
      let ended = false;
      let srcStopTime = Infinity;
      let ceilingTimer = null;
      let chokeTimer = null;

      const teardownVib = (stopSec = null) => {
        if (!vibOsc) return;
        if (!vibStopped) {
          vibStopped = true;
          try {
            if (vibDepthNode && (stopSec === null || stopSec <= vibStartSec)) {
              vibDepthNode.gain.cancelScheduledValues(0);
              vibDepthNode.gain.setValueAtTime(0, ctxRef ? ctxRef.currentTime : 0);
              try { vibOsc.disconnect(); } catch {}
              try { vibDepthNode.disconnect(); } catch {}
            }
            if (stopSec !== null && stopSec > vibStartSec) {
              vibOsc.stop(stopSec + 0.004);
            } else {
              vibOsc.stop(Math.max(ctxRef ? ctxRef.currentTime : 0, vibStartSec + 0.001));
            }
          } catch {}
        }
      };

      const scheduleStop = (stopSec) => {
        const safeStop = clampFinite(stopSec, (ctxRef ? ctxRef.currentTime : now) + 0.05, now + 0.001, (ctxRef ? ctxRef.currentTime : now) + 25);
        teardownVib(safeStop);
        // A stolen voice must replace its long damper tail with the earlier stop.
        if (safeStop >= srcStopTime) return;
        srcStopTime = safeStop;
        try { src.stop(safeStop); } catch {}
      };

      const cleanupNodes = () => {
        if (voiceObj._cleaned) return;
        voiceObj._cleaned = true;
        ended = true;
        stopped = true;
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        if (chokeTimer) { clearTimeout(chokeTimer); chokeTimer = null; }
        flutter?.();
        if(envelope!==ng) envelope.disconnect();
        engineRef._unregisterVoice(voiceObj);
        engineRef._pruneChokedHeldNotes(voiceObj);
        if (vibOsc) {
          if (!vibStopped) {
            vibStopped = true;
            try { vibOsc.stop(); } catch {}
          }
          try { vibOsc.disconnect(); } catch {}
        }
        if (vibDepthNode) { try { vibDepthNode.disconnect(); } catch {} }
        src.onended = null;
        try { src.stop(); } catch {}
        try { src.disconnect(); } catch {}
        try { if (softLp) softLp.disconnect(); } catch {}
        try { ng.disconnect(); } catch {}
        try { pan.disconnect(); } catch {}
      };

      if (vibOsc) {
        vibOsc.onended = () => {
          try { vibOsc.disconnect(); } catch {}
          try { vibDepthNode?.disconnect(); } catch {}
        };
      }

      const voiceObj = {
        inst,
        midi,
        vel: effVel,
        strike,
        panValue,
        detailGain: effGainScale * (unaActive ? ac.unaCorda.gainScale : 1),
        softPedal: !!unaActive,
        tuningCents,
        isLayer,
        startTime: now,
        trackKey,
        isNaturalRing,
        _crossDamped: false,
        _choked: false,
        _cleaned: false,
        _sustained: false,
        setExpression: ac.slur && softLp ? (level) => {
          if (stopped || ended || voiceObj._choked || ctxRef.state === 'closed') return;
          const t = Math.max(ctxRef.currentTime, attackEnd);
          const tau = inst === 'horn' ? .055 : .032;
          const amplitude = Math.min(2.4, level ** dynCurve * effGainScale * gainBoost * trim);
          lpCutoff = Math.min(ceiling, voiceCutoff(profile, level, engineRef.brightness, smp.layer, freq, null));
          engineRef.safeHoldGain(ng.gain, t);
          engineRef.safeHoldGain(softLp.frequency, t);
          ng.gain.setTargetAtTime(amplitude, t, tau);
          softLp.frequency.setTargetAtTime(lpCutoff, t, tau);
          voiceObj.vel = level;
          fullDepth = ac.vibrato.depthCents * (.5 + .5 * level);
          voiceObj.setVibrato(engineRef.vibratoScale);
        } : null,
        setVibrato(scale) {
          if (!vibDepthNode || vibStopped || stopped || ended) return;
          const t = Math.max(vibStartSec, ctxRef.currentTime);
          engineRef.safeHoldGain(vibDepthNode.gain, t);
          vibDepthNode.gain.setTargetAtTime(fullDepth * scale, t, .055);
        },
        setBend(cents, t) {
          if (ac.isPercussion || stopped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          const safeCents = clampFinite(cents, 0, -250, 250);
          try { src.detune.setTargetAtTime(baseDetune + safeCents, clampFinite(t, ctxRef.currentTime, 0), 0.015); } catch {}
        },
        chokeNow(fadeSec = 0.012) {
          if (ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
          const curT = ctxRef.currentTime;
          if (voiceObj._fadeEndTime && voiceObj._fadeEndTime <= curT + 0.025) return;
          voiceObj._choked = true;
          voiceObj.released = true;
          stopped = true;
          if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
          if (chokeTimer) { clearTimeout(chokeTimer); chokeTimer = null; }
          try {
            if (curT < now) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, curT);
              scheduleStop(now + 0.001);
              cleanupNodes();
              return;
            }
            const dur = clampFinite(fadeSec, 0.012, 0.008, 0.05);
            const tau = dur / 4.2;
            const stopAt = curT + tau * 5.6 + 0.006;
            voiceObj._fadeEndTime = stopAt;
            engineRef.safeHoldGain(ng.gain, curT);
            ng.gain.setTargetAtTime(0, curT, tau);
            scheduleStop(stopAt);
            // The audio clock can lag behind wall time. Guitar tails finish
            // on the source's ended event, never by disconnecting mid-wave.
            if (inst !== 'guitar') chokeTimer = setTimeout(cleanupNodes, Math.max(14, Math.ceil((stopAt - curT) * 1000) + 10));
          } catch {
            cleanupNodes();
          }
        },
        forceKillNow() {
          voiceObj._choked = true;
          voiceObj.released = true;
          try {
            if (ctxRef && ctxRef.state !== 'closed') {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, ctxRef.currentTime);
            }
          } catch {}
          cleanupNodes();
        },
        choke(chokeAt = null, fadeSec = 0.015) {
          if (voiceObj._choked || ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._choked = true;
          voiceObj.released = true;
          stopped = true;
          if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
          engineRef._markVoiceFading(voiceObj);
          engineRef._pruneChokedHeldNotes(voiceObj);
          try {
            const curT = ctxRef.currentTime;
            const rawT = (chokeAt !== null && Number.isFinite(chokeAt)) ? Math.max(curT, chokeAt) : curT;
            // If lookahead-scheduled voice hasn't started yet and is choked at/before onset, silence & detach immediately
            if (curT < now && rawT <= now + 0.002) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, curT);
              scheduleStop(now + 0.001);
              cleanupNodes();
              return;
            }
            const t = Math.max(curT, rawT);
            const dur = clampFinite(fadeSec, 0.015, inst === 'guitar' ? 0.024 : 0.010, 0.12);
            const tau = dur / 4.2;
            const stopAt = t + tau * 5.6 + 0.006;
            voiceObj._fadeEndTime = stopAt;
            engineRef.safeHoldGain(ng.gain, t);
            ng.gain.setTargetAtTime(0, t, tau);
            scheduleStop(stopAt);
            const waitMs = Math.max(16, Math.ceil((stopAt - curT) * 1000) + 10);
            if (inst !== 'guitar') chokeTimer = setTimeout(cleanupNodes, waitMs);
          } catch {
            cleanupNodes();
          }
        },
        crossDamp(dampAt = null, fadeSec = 0.072) {
          if (stopped || voiceObj._crossDamped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._crossDamped = true;
          voiceObj.released = true;
          stopped = true;
          try {
            const curT = ctxRef.currentTime;
            const rawT = (dampAt !== null && Number.isFinite(dampAt)) ? Math.max(curT, dampAt) : curT;
            const t = Math.max(rawT, attackEnd);
            const tau = Math.max(0.008, clampFinite(fadeSec, 0.072, 0.02, 0.4) / 4.5);
            const stopAt = t + tau * 7.5 + 0.012;
            engineRef.safeHoldGain(ng.gain, t);
            ng.gain.setTargetAtTime(0, t, tau);
            scheduleStop(stopAt);
          } catch {}
        },
        stop(fast, stopAt = null) {
          if (ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
          if (fast) {
            voiceObj.choke(stopAt, 0.016);
            return;
          }
          if (stopped || voiceObj._choked) return;
          stopped = true;
          if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
          try {
            const curT = ctxRef.currentTime;
            const rawT = (stopAt !== null && Number.isFinite(stopAt)) ? Math.max(curT, stopAt) : curT;
            // Never cancel a lookahead note's attack ramp before it begins; for manual piano clicks keep natural minimum ring
            const floorT = (stopAt === null && minManualRing > 0)
              ? Math.max(attackEnd, now + minManualRing)
              : attackEnd;
            const t = Math.max(rawT, floorT);
            voiceObj.releaseTime = t;
            if (softLp && ac.slur) {
              engineRef.safeHoldGain(softLp.frequency, t);
              const endHz = Math.min(lpCutoff, Math.max(ac.slur.releaseHz, freq * 1.7));
              softLp.frequency.setTargetAtTime(endHz, t, releaseDur * .14);
            }
            engineRef.safeHoldGain(ng.gain, t);
            if (damperTwoStage) {
              const detached = t - now < .16 && !voiceObj._sustained;
              const partial=Math.max(amount,engineRef.pedalDepth||0);
              const stage1Dur = Math.max(.038, releaseDur * (detached ? .22 : .30))*(1+partial*2.4);
              const tau1 = stage1Dur * 0.45;
              const tau2 = Math.max(.032, releaseDur * (detached ? .16 : .21))*(1+partial*2);
              ng.gain.setTargetAtTime(peakAmp * (.09 + .11 * effVel), t, tau1);
              ng.gain.setTargetAtTime(0, t + stage1Dur, tau2);
              scheduleStop(t + stage1Dur + tau2 * 7.5 + 0.025);
            } else {
              const tau = inst==='harp' && amount>0 ? .024+.29*(1-amount) : inst === 'guitar' && t - now < 0.22 ? 0.016 : Math.max(0.022, releaseDur / 4.5);
              ng.gain.setTargetAtTime(0, t, tau);
              scheduleStop(t + tau * 7.5 + 0.02);
            }
          } catch {}
        }
      };
      if (src.loop) {
        const ceilingMs = isEnsembleCtx ? 12000 : 16000;
        ceilingTimer = setTimeout(() => voiceObj.choke(null, 0.03), ceilingMs);
      }
      src.onended = cleanupNodes;
      return this._registerVoice(voiceObj, isLayer);
    }

    // Immediate zero-latency Karplus-Strong fallback for plucked strings (only if samples not yet decoded)
    if (ac.pluckFallback) {
      const pluckBuf = this.getPluckBuffer(inst, midi, this.brightness);
      const now = safeStartTime !== null ? Math.max(this.audioCtx.currentTime, safeStartTime) : (this.audioCtx.currentTime + 0.003);
      const src = this.audioCtx.createBufferSource();
      src.buffer = pluckBuf;
      src.detune.setValueAtTime(this.pitchBendCents, now);
      const peakAmp = clampFinite(safeVel * 0.90 * safeGainScale, 0.5, 0, 2.0);
      const attackDur = Math.max(0.006, clampFinite(ac.attack, 0.006, 0.002, 0.3));
      const ng = this.audioCtx.createGain();
      ng.gain.value = 0;
      ng.gain.setValueAtTime(0, now);
      ng.gain.linearRampToValueAtTime(peakAmp, now + attackDur);
      const pan = this.createSafePanner(this._computeVoicePan(inst, midi, { panWidth: 0.45, panSpread: 30 }, resolvedVoiceOpts));
      src.connect(ng).connect(pan);
      this._routeVoiceOutput(inst, pan, ac);
      src.start(now);
      const ctxRef = this.audioCtx;
      const engineRef = this;
      const attackEnd = now + attackDur + 0.004;
      let stopped = false;
      let ended = false;
      let srcStopScheduled = false;
      let chokeTimer = null;
      const scheduleStopOnce = (stopSec) => {
        if (srcStopScheduled) return;
        srcStopScheduled = true;
        try { src.stop(stopSec); } catch {}
      };
      const cleanupNodes = () => {
        if (voiceObj._cleaned) return;
        voiceObj._cleaned = true;
        ended = true;
        stopped = true;
        if (chokeTimer) { clearTimeout(chokeTimer); chokeTimer = null; }
        engineRef._unregisterVoice(voiceObj);
        engineRef._pruneChokedHeldNotes(voiceObj);
        if (!srcStopScheduled) { srcStopScheduled = true; try { src.stop(); } catch {} }
        try { src.disconnect(); } catch {}
        try { ng.disconnect(); } catch {}
        try { pan.disconnect(); } catch {}
      };
      const voiceObj = {
        inst,
        midi,
        vel: effVel,
        isLayer,
        startTime: now,
        trackKey,
        isNaturalRing: true,
        _crossDamped: false,
        _choked: false,
        _cleaned: false,
        _sustained: false,
        setBend(cents, t) {
          if (ended || voiceObj._choked) return;
          src.detune.setTargetAtTime(clampFinite(cents, 0, -250, 250), Math.max(now, t), .015);
        },
        chokeNow(fadeSec = 0.012) {
          if (ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
          const curT = ctxRef.currentTime;
          if (voiceObj._fadeEndTime && voiceObj._fadeEndTime <= curT + 0.025) return;
          voiceObj._choked = true;
          voiceObj.released = true;
          stopped = true;
          if (chokeTimer) { clearTimeout(chokeTimer); chokeTimer = null; }
          try {
            if (curT < now) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, curT);
              scheduleStopOnce(now + 0.001);
              cleanupNodes();
              return;
            }
            const tau = clampFinite(fadeSec, 0.012, 0.008, 0.05) / 4.2;
            const stopAt = curT + tau * 6.0 + 0.006;
            voiceObj._fadeEndTime = stopAt;
            engineRef.safeHoldGain(ng.gain, curT);
            ng.gain.setTargetAtTime(0, curT, tau);
            scheduleStopOnce(stopAt);
            chokeTimer = setTimeout(cleanupNodes, Math.max(14, Math.ceil((stopAt - curT) * 1000) + 10));
          } catch {
            cleanupNodes();
          }
        },
        forceKillNow() {
          voiceObj._choked = true;
          voiceObj.released = true;
          try { if (ctxRef && ctxRef.state !== 'closed') { ng.gain.cancelScheduledValues(0); ng.gain.setValueAtTime(0, ctxRef.currentTime); } } catch {}
          cleanupNodes();
        },
        choke(chokeAt = null, fadeSec = 0.015) {
          if (voiceObj._choked || ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._choked = true;
          voiceObj.released = true;
          stopped = true;
          engineRef._markVoiceFading(voiceObj);
          engineRef._pruneChokedHeldNotes(voiceObj);
          try {
            const curT = ctxRef.currentTime;
            const rawT = (chokeAt !== null && Number.isFinite(chokeAt)) ? Math.max(curT, chokeAt) : curT;
            if (curT < now && rawT <= now + 0.002) {
              ng.gain.cancelScheduledValues(0);
              ng.gain.setValueAtTime(0, curT);
              scheduleStopOnce(now + 0.001);
              cleanupNodes();
              return;
            }
            const t = Math.max(curT, rawT);
            const dur = clampFinite(fadeSec, 0.015, 0.010, 0.12);
            const tau = dur / 4.2;
            const stopAt = t + tau * 6.5 + 0.008;
            voiceObj._fadeEndTime = stopAt;
            engineRef.safeHoldGain(ng.gain, t);
            ng.gain.setTargetAtTime(0, t, tau);
            scheduleStopOnce(stopAt);
            chokeTimer = setTimeout(cleanupNodes, Math.max(18, Math.ceil((stopAt - curT) * 1000) + 14));
          } catch {
            cleanupNodes();
          }
        },
        crossDamp(dampAt = null, fadeSec = 0.072) {
          if (stopped || voiceObj._crossDamped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
          voiceObj._crossDamped = true;
          voiceObj.released = true;
          stopped = true;
          try {
            const curT = ctxRef.currentTime;
            const rawT = (dampAt !== null && Number.isFinite(dampAt)) ? Math.max(curT, dampAt) : curT;
            const t = Math.max(rawT, attackEnd);
            const tau = Math.max(0.008, clampFinite(fadeSec, 0.072, 0.02, 0.4) / 4.5);
            engineRef.safeHoldGain(ng.gain, t);
            ng.gain.setTargetAtTime(0, t, tau);
            scheduleStopOnce(t + tau * 7.5 + 0.012);
          } catch {}
        },
        stop(fast, stopAt = null) {
          if (ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
          if (fast) { voiceObj.choke(stopAt, 0.016); return; }
          if (stopped || voiceObj._choked) return;
          stopped = true;
          try {
            const curT = ctxRef.currentTime;
            const rawT = (stopAt !== null && Number.isFinite(stopAt)) ? Math.max(curT, stopAt) : curT;
            const t = Math.max(rawT, attackEnd);
            const tau = 0.16;
            engineRef.safeHoldGain(ng.gain, t);
            ng.gain.setTargetAtTime(0, t, tau);
            scheduleStopOnce(t + tau * 7.5 + 0.02);
          } catch {}
        }
      };
      src.onended = cleanupNodes;
      return this._registerVoice(voiceObj, isLayer);
    }

    // Warm, filtered multi-harmonic acoustic fallback synth during brief ms decode window (never overlaps decoded samples)
    const now = safeStartTime !== null ? Math.max(this.audioCtx.currentTime, safeStartTime) : (this.audioCtx.currentTime + 0.003);
    const bus = this.audioCtx.createGain();
    bus.gain.value = 0;
    const fallbackGain = inst === 'guitar' ? 0.21 : 0.50;
    const peakGain = clampFinite(safeVel * fallbackGain * safeGainScale * (unaActive ? 0.78 : 1.0), 0.35, 0.08, 0.60);
    const attackDur = inst === 'violin' ? 0.042 : (inst === 'dizi' ? 0.024 : 0.008);
    bus.gain.setValueAtTime(0, now);
    bus.gain.linearRampToValueAtTime(peakGain, now + attackDur);
    if (inst === 'piano') {
      bus.gain.setTargetAtTime(0, now + attackDur, 0.55);
    } else if (inst === 'guitar') {
      // A quiet, pitched fallback while decoding, without a random noise burst.
      bus.gain.setTargetAtTime(0, now + attackDur, 0.95);
    }

    const wave = this._getFallbackPeriodicWave(inst);
    const o1 = this.audioCtx.createOscillator();
    if (wave) o1.setPeriodicWave(wave);
    else o1.type = 'sine';
    o1.frequency.value = freq;
    o1.detune.setValueAtTime(clampFinite(this.pitchBendCents - (inst === 'piano' ? 0.7 : 0), 0, -600, 600), now);

    // Subtle detuned unison/body harmonic pair for acoustic piano warmth (zero harsh triangle buzz)
    const o2 = this.audioCtx.createOscillator();
    if (inst === 'piano' && wave) o2.setPeriodicWave(wave);
    else o2.type = 'sine';
    o2.frequency.value = clampFinite(inst === 'piano' ? freq : freq * 2, 440, 20, 18000);
    o2.detune.setValueAtTime(clampFinite(this.pitchBendCents + (inst === 'piano' ? 1.3 : 0), 0, -600, 600), now);
    const o2g = this.audioCtx.createGain();
    o2g.gain.value = inst === 'piano' ? 0.36 : 0.14;

    const lp = this.audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = inst === 'piano' ? 0.72 : 0.65;
    if (inst === 'piano') {
      const startCut = clampFinite(freq * (2.6 + safeVel * 2.8 + this.brightness * 1.4), 2400, 900, 5400);
      const tailCut = clampFinite(freq * 1.85, 1100, 480, 1850);
      lp.frequency.setValueAtTime(unaActive ? startCut * 0.72 : startCut, now);
      lp.frequency.exponentialRampToValueAtTime(unaActive ? tailCut * 0.78 : tailCut, now + 0.50);
    } else {
      lp.frequency.value = clampFinite(freq * (3.2 + this.brightness * 1.2), 2200, 700, 4800);
    }

    const pan = this.createSafePanner(this._computeVoicePan(inst, midi, ac, resolvedVoiceOpts));

    o1.connect(lp);
    o2.connect(o2g).connect(lp);
    lp.connect(bus).connect(pan);
    this._routeVoiceOutput(inst, pan, ac);
    o1.start(now);
    o2.start(now);
    const maxFallbackDur = inst === 'piano' ? 3.2 : 8.0;

    const ctxRef = this.audioCtx;
    const engineRef = this;
    const attackEnd = now + attackDur + 0.004;
    let stopped = false;
    let ended = false;
    let oscStopScheduled = false;
    let ceilingTimer = null;
    let chokeTimer = null;
    const scheduleStopOnce = (stopSec) => {
      if (oscStopScheduled) return;
      oscStopScheduled = true;
      try { o1.stop(stopSec); } catch {}
      try { o2.stop(stopSec); } catch {}
    };
    const cleanupNodes = () => {
      if (voiceObj._cleaned) return;
      voiceObj._cleaned = true;
      ended = true;
      stopped = true;
      if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
      if (chokeTimer) { clearTimeout(chokeTimer); chokeTimer = null; }
      engineRef._unregisterVoice(voiceObj);
      engineRef._pruneChokedHeldNotes(voiceObj);
      if (!oscStopScheduled) {
        oscStopScheduled = true;
        try { o1.stop(); } catch {}
        try { o2.stop(); } catch {}
      }
      try { o1.disconnect(); } catch {}
      try { o2.disconnect(); } catch {}
      try { o2g.disconnect(); } catch {}
      try { lp.disconnect(); } catch {}
      try { bus.disconnect(); } catch {}
      try { pan.disconnect(); } catch {}
    };
    const voiceObj = {
      inst,
      midi,
      startTime: now,
      trackKey,
      isNaturalRing: false,
      _choked: false,
      _cleaned: false,
      _sustained: false,
      setBend(cents, t) {
        if (stopped || voiceObj._choked || ended || !ctxRef || ctxRef.state === 'closed') return;
        const safeCents = clampFinite(cents, 0, -250, 250);
        const safeT = clampFinite(t, ctxRef.currentTime, 0);
        try {
          o1.detune.setTargetAtTime(safeCents - (inst === 'piano' ? 0.7 : 0), safeT, 0.015);
          o2.detune.setTargetAtTime(safeCents + (inst === 'piano' ? 1.3 : 0), safeT, 0.015);
        } catch {}
      },
      chokeNow(fadeSec = 0.012) {
        if (ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
        const curT = ctxRef.currentTime;
        if (voiceObj._fadeEndTime && voiceObj._fadeEndTime <= curT + 0.025) return;
        voiceObj._choked = true;
        voiceObj.released = true;
        stopped = true;
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        if (chokeTimer) { clearTimeout(chokeTimer); chokeTimer = null; }
        try {
          if (curT < now) {
            bus.gain.cancelScheduledValues(0);
            bus.gain.setValueAtTime(0, curT);
            scheduleStopOnce(now + 0.001);
            cleanupNodes();
            return;
          }
          const tau = clampFinite(fadeSec, 0.012, 0.008, 0.05) / 4.2;
          const stopAt = curT + tau * 6.0 + 0.006;
          voiceObj._fadeEndTime = stopAt;
          engineRef.safeHoldGain(bus.gain, curT);
          bus.gain.setTargetAtTime(0, curT, tau);
          scheduleStopOnce(stopAt);
          chokeTimer = setTimeout(cleanupNodes, Math.max(14, Math.ceil((stopAt - curT) * 1000) + 10));
        } catch {
          cleanupNodes();
        }
      },
      forceKillNow() {
        voiceObj._choked = true;
        voiceObj.released = true;
        try { if (ctxRef && ctxRef.state !== 'closed') { bus.gain.cancelScheduledValues(0); bus.gain.setValueAtTime(0, ctxRef.currentTime); } } catch {}
        cleanupNodes();
      },
      choke(chokeAt = null, fadeSec = 0.015) {
        if (voiceObj._choked || ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
        voiceObj._choked = true;
        voiceObj.released = true;
        stopped = true;
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        engineRef._markVoiceFading(voiceObj);
        engineRef._pruneChokedHeldNotes(voiceObj);
        try {
          const curT = ctxRef.currentTime;
          const rawT = (chokeAt !== null && Number.isFinite(chokeAt)) ? Math.max(curT, chokeAt) : curT;
          if (curT < now && rawT <= now + 0.002) {
            bus.gain.cancelScheduledValues(0);
            bus.gain.setValueAtTime(0, curT);
            scheduleStopOnce(now + 0.001);
            cleanupNodes();
            return;
          }
          const t = Math.max(curT, rawT);
          const dur = clampFinite(fadeSec, 0.015, 0.010, 0.12);
          const tau = dur / 4.2;
          const stopAt = t + tau * 6.5 + 0.008;
          voiceObj._fadeEndTime = stopAt;
          engineRef.safeHoldGain(bus.gain, t);
          bus.gain.setTargetAtTime(0, t, tau);
          scheduleStopOnce(stopAt);
          chokeTimer = setTimeout(cleanupNodes, Math.max(18, Math.ceil((stopAt - curT) * 1000) + 14));
        } catch {
          cleanupNodes();
        }
      },
      stop(fast, stopAt = null) {
        if (ended || voiceObj._cleaned || !ctxRef || ctxRef.state === 'closed') return;
        if (fast) { voiceObj.choke(stopAt, 0.016); return; }
        if (stopped || voiceObj._choked) return;
        stopped = true;
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        try {
          const curT = ctxRef.currentTime;
          const rawT = (stopAt !== null && Number.isFinite(stopAt)) ? Math.max(curT, stopAt) : curT;
          const t = Math.max(rawT, attackEnd);
          const tau = inst === 'piano' ? 0.085 : 0.06;
          engineRef.safeHoldGain(bus.gain, t);
          bus.gain.setTargetAtTime(0, t, tau);
          scheduleStopOnce(t + tau * 7.5 + 0.02);
        } catch {}
      }
    };
    ceilingTimer = setTimeout(() => voiceObj.choke(null, 0.025), Math.round(maxFallbackDur * 1000));
    o1.onended = cleanupNodes;
    return this._registerVoice(voiceObj, isLayer);
  }

  _noteKey(inst, rawMidi, trackKey = null) {
    if (trackKey !== null && trackKey !== undefined) {
      return `${inst}:t${trackKey}:${rawMidi}`;
    }
    return `${inst}:${rawMidi}`;
  }

  _startVoices(rawMidi, vel, { when = null, instOverride = null, instrumentId = null, trackKey = null, gainScale = null, isEnsemble = false, pan = null, guitarRole = null, bend=null, speed=1 } = {}) {
    if (this.isClosing || !this.audioCtx || this.audioCtx.state === 'closed') return null;
    const explicitInst = instrumentId || instOverride || null;
    const multiManual = !explicitInst && this.ensembleInsts.length > 1;
    const inst = explicitInst || (multiManual ? '__ensemble__' : this.currentInst);
    const key = this._noteKey(inst, rawMidi, trackKey);
    const midiForInst = (targetId) => {
      const targetAc = getInstrument(targetId)?.acoustics;
      return (targetAc?.ignoreTranspose || targetAc?.isPercussion) ? rawMidi : (rawMidi + this.transpose);
    };

    this.sustainedNotes.delete(key);
    this.sostenutoNotes.delete(key);
    if (this.heldNotes.has(key)) {
      const prevEntry = this.heldNotes.get(key);
      if (prevEntry?.voices) {
        prevEntry.voices.forEach(v => {
          v.released = true;
          // The drum overlap cap and plucked-string damper below manage
          // the ringing tail, even when a controller omits its note-off.
          if (v.isNaturalRing && v.inst !== 'piano') return;
          try {
            // Re-strike the vibrating string without clipping its previous tail.
            if (typeof v.choke === 'function') v.choke(when, v.inst === 'piano' ? .058 : .015);
            else v.stop(true, when);
          } catch {}
        });
      }
      this.heldNotes.delete(key);
    }

    // Preserve velocity-layer boundaries, including manual ensemble voices.
    const humanVel = clampFinite(vel, .8, .08, 1);
    const voices = [];
    if (multiManual) {
      for (let i = 0; i < this.ensembleInsts.length; i++) {
        const ensId = this.ensembleInsts[i];
        const gScale = this.getEnsembleGainScale(ensId);
        if (gScale <= 0.01) continue;
        const v = this.createVoiceForInst(ensId, midiForInst(ensId), humanVel, gScale, when, trackKey, {
          isEnsemble: true,
          isLayer: false,
          panOverride: pan,
          bend, speed,
          guitarRole
        });
        if (v) voices.push(v);
      }
    } else {
      const useEnsScale = isEnsemble || (explicitInst && this.ensembleInsts.length > 1 && this.ensembleInsts.includes(explicitInst));
      const baseScale = typeof gainScale === 'number'
        ? gainScale
        : (useEnsScale ? this.getEnsembleGainScale(inst) : 1.0);
      if (baseScale > 0.01) {
        const primaryVoice = this.createVoiceForInst(inst, midiForInst(inst), humanVel, baseScale, when, trackKey, {
          isEnsemble: !!useEnsScale,
          isLayer: false,
          panOverride: pan,
          bend, speed,
          guitarRole
        });
        if (primaryVoice) voices.push(primaryVoice);
      }
      if (!explicitInst && this.layerInst !== 'none' && this.layerInst !== inst && this.layerMix > 0.01) {
        const layerVoice = this.createVoiceForInst(this.layerInst, midiForInst(this.layerInst), humanVel * 0.85, this.layerMix, when, trackKey, {
          isEnsemble: false,
          isLayer: true,
          panOverride: pan,
          bend, speed,
          guitarRole
        });
        if (layerVoice) voices.push(layerVoice);
      }
    }

    if (!voices.length) return null;

    const entry = {
      rawMidi,
      inst,
      trackKey,
      voices,
      keyReleased: false,
      stop(fast, respectNaturalRing = false, stopAt = null) {
        entry.voices.forEach(v => {
          if (respectNaturalRing && v.isNaturalRing) return;
          v.stop(fast, stopAt);
        });
      }
    };
    this.heldNotes.set(key, entry);
    return entry;
  }

  playNote(rawMidi, vel = 0.85, opts = {}) {
    if (this.isClosing) return;
    const explicitInst = opts.instrumentId || opts.instOverride || null;
    const multiManual = !explicitInst && this.ensembleInsts.length > 1;
    const inst = explicitInst || (multiManual ? '__ensemble__' : this.currentInst);
    const soundingMidi = rawMidi + this.transpose;

    const targetInsts = multiManual ? this.ensembleInsts : [explicitInst || this.currentInst];
    const needDecodeList = [];
    for (let i = 0; i < targetInsts.length; i++) {
      const id = targetInsts[i];
      if (id === 'piano') continue; // Velocity-specific loading happens in createVoiceForInst.
      const ac = getInstrument(id)?.acoustics;
      const targetMidi = this._foldPlayableMidi(id, ac?.ignoreTranspose || ac?.isPercussion ? rawMidi : soundingMidi);
      const nearestMidi = this._findNearestSampleMidi(id, targetMidi);
      if (nearestMidi !== null && !this.sampleBanks[id]?.has(nearestMidi)) {
        needDecodeList.push({ id, targetMidi });
        // Queue pressed note's nearest sample #1 BEFORE init() launches batch decode
        this.prioritizeNoteDecode(id, targetMidi);
      }
    }

    const resuming = this.unlock();
    if (!this.audioCtx || this.audioCtx.state === 'closed') return;

    for (let i = 0; i < needDecodeList.length; i++) {
      this.prioritizeNoteDecode(needDecodeList[i].id, needDecodeList[i].targetMidi);
    }
    if (explicitInst) this.loadInstrumentSamples(explicitInst);

    const key = this._noteKey(inst, rawMidi, opts.trackKey ?? null);
    this.pendingResumeNotes.delete(key);
    if (this.audioCtx.state !== 'running') {
      if (!resuming) return;
      const ctx = this.audioCtx;
      // A later gesture can unlock audio even if the previous resume promise stalled.
      const pending = { released: false };
      this.pendingResumeNotes.set(key, pending);
      resuming.then(() => {
        if (this.pendingResumeNotes.get(key) !== pending) return;
        this.pendingResumeNotes.delete(key);
        if (this.isClosing || this.audioCtx !== ctx || ctx.state !== 'running') return;
        this._iosUnlocked = true;
        const createdEntry = this._startVoices(rawMidi, vel, opts);
        if (pending.released && createdEntry) {
          this.releaseNote(rawMidi, { instOverride: explicitInst, trackKey: opts.trackKey ?? null });
        }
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
    const multiManual = !explicitInst && this.ensembleInsts.length > 1;
    const inst = explicitInst || (multiManual ? '__ensemble__' : this.currentInst);
    let key = this._noteKey(inst, rawMidi, opts.trackKey ?? null);
    if (!this.heldNotes.has(key) && !this.pendingResumeNotes.has(key) && !explicitInst) {
      // Fallback when ensemble mode or primary instrument changed while a manual note was still held
      const candidates = [multiManual ? this.currentInst : '__ensemble__', ...this.ensembleInsts];
      for (let i = 0; i < candidates.length; i++) {
        const altKey = this._noteKey(candidates[i], rawMidi, opts.trackKey ?? null);
        if (this.heldNotes.has(altKey) || this.pendingResumeNotes.has(altKey)) {
          key = altKey;
          break;
        }
      }
    }
    if (this.pendingResumeNotes.has(key)) {
      this.pendingResumeNotes.get(key).released = true;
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

    // Finger lift always moves the action, even with the dampers held up.
    if (!opts.fast && !entry.keyReleased) {
      for (const v of entry.voices) this._pianoDetail(v, opts.when, true);
    }
    // Partition per-voice sustain & sostenuto eligibility so wind/brass/guitar/drums never drone
    const isVoiceHoldEligible = (v) => {
      const ac = getInstrument(v.inst)?.acoustics;
      return !(ac?.monophonic || ac?.ignoreSustain);
    };
    const canVoiceSustain = (v) => {
      if (!this.sustainOn || !isVoiceHoldEligible(v)) return false;
      return !explicitInst || (opts.respectSustain && v.inst === 'piano');
    };

    if (this.sustainOn) {
      const keepSustained = [];
      const stopNow = [];
      for (let i = 0; i < entry.voices.length; i++) {
        const v = entry.voices[i];
        if (canVoiceSustain(v) || (this.sostenutoNotes.has(key) && isVoiceHoldEligible(v))) keepSustained.push(v);
        else stopNow.push(v);
      }
      stopNow.forEach(v => {
        v.released = true;
        if (!opts.fast) this._pianoDetail(v, opts.when);
        if (!v.isNaturalRing) v.stop(!!opts.fast, opts.when ?? null);
      });
      if (keepSustained.length > 0) {
        entry.keyReleased = true;
        keepSustained.forEach(v => { v._sustained = true; });
        entry.voices = keepSustained;
        this.sustainedNotes.add(key);
        // In multi-instrument ensemble mode, bound sustained piano tail retention so sustain pedal * N never explodes
        const maxSustained = this.ensembleInsts.length >= 2 ? (this.isMobile ? 8 : 14) : (this.isMobile ? 16 : 28);
        while (this.sustainedNotes.size > maxSustained) {
          const oldestKey = this.sustainedNotes.values().next().value;
          if (!oldestKey || oldestKey === key) break;
          this.sustainedNotes.delete(oldestKey);
          this.sostenutoNotes.delete(oldestKey);
          const oldEntry = this.heldNotes.get(oldestKey);
          this.heldNotes.delete(oldestKey);
          if (oldEntry?.voices) {
            oldEntry.voices.forEach(v => {
              v.released = true;
              try {
                if (typeof v.choke === 'function') v.choke(opts.when ?? null, 0.032);
                else v.stop(true, opts.when ?? null);
              } catch {}
            });
          }
        }
        return;
      }
      this.sostenutoNotes.delete(key);
      this.heldNotes.delete(key);
      return;
    }

    if (this.sostenutoNotes.has(key)) {
      const keepSost = [];
      const stopNow = [];
      for (let i = 0; i < entry.voices.length; i++) {
        const v = entry.voices[i];
        if (isVoiceHoldEligible(v)) keepSost.push(v);
        else stopNow.push(v);
      }
      stopNow.forEach(v => {
        v.released = true;
        if (!v.isNaturalRing) v.stop(!!opts.fast, opts.when ?? null);
      });
      if (keepSost.length > 0) {
        entry.voices = keepSost;
        entry.keyReleased = true;
        return;
      }
      this.sostenutoNotes.delete(key);
      this.heldNotes.delete(key);
      return;
    }
    entry.voices.forEach(v => {
      v.released = true;
      if (!opts.fast) this._pianoDetail(v, opts.when);
    });
    entry.stop(!!opts.fast, true, opts.when ?? null);
    this.heldNotes.delete(key);
  }

  _playOneShotBuffer(buf, gainVal, rate = 1.0, panVal = 0, whenSec = null, fadeOutSec = 0) {
    if (!buf || this.isClosing || !this.audioCtx || this.audioCtx.state !== 'running') return;
    if (this.pianoDetails.size >= (this.isMobile ? 4 : 8)) return;
    if (this.activeVoices.length + this.fadingVoices.size + this.pianoDetails.size >= this.maxVoices) return;
    try {
      const ctx = this.audioCtx;
      const now = (whenSec !== null && Number.isFinite(whenSec)) ? Math.max(ctx.currentTime, whenSec) : ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = clampFinite(rate, 1.0, 0.5, 2.0);
      const g = ctx.createGain();
      const amp = clampFinite(gainVal, 0.02, 0, 0.5);
      g.gain.setValueAtTime(amp, now);
      if (fadeOutSec > 0.05 && buf.duration > fadeOutSec) {
        g.gain.setTargetAtTime(0, now + fadeOutSec * 0.35, fadeOutSec * 0.28);
      }
      const pan = this.createSafePanner(panVal);
      src.connect(g).connect(pan).connect(this.dryGain || this.masterGain);
      const cleanup = () => {
        this.pianoDetails.delete(cleanup);
        src.onended = null;
        try { src.stop(); } catch {}
        try { src.disconnect(); } catch {}
        try { g.disconnect(); } catch {}
        try { pan.disconnect(); } catch {}
      };
      src.onended = cleanup;
      src.start(now);
      this.pianoDetails.add(cleanup);
    } catch {}
  }

  _pianoDetail(v, whenSec = null, keyLift = false) {
    if (!v || v.inst !== 'piano' || v._choked || v._cleaned || v.isLayer) return;
    if (this.ensembleInsts.length > 1 && this.activeVoices.length > 20) return;
    const ctx = this.audioCtx;
    if (!ctx || ctx.state !== 'running') return;
    const relAt = (whenSec !== null && Number.isFinite(whenSec)) ? Math.max(ctx.currentTime, whenSec) : ctx.currentTime;
    const heldSec = relAt - (v.startTime ?? relAt);
    if (heldSec < .025) return;
    const vel = clampFinite(v.vel, 0.75, 0.05, 1.0);
    const pan = v.panValue ?? 0;
    const gain = v.detailGain ?? 1;
    if (keyLift) {
      const mech = this.pianoMechBank.get(pianoKeyNoise(v.midi));
      if (mech) this._playOneShotBuffer(mech, .015 * Math.sqrt(vel) * gain, 1, pan, relAt);
      return;
    }
    if (v.isNaturalRing || v.softPedal) return;
    const take = closestTake(this.pianoExtraBanks.rel, v.midi, 'rel', 5);
    if (!take) return;
    const decayDbPerSec = 5 + Math.max(0, v.midi - 36) * .105;
    const atten = 10 ** (-decayDbPerSec * heldSec / 20);
    if (atten < .02) return;
    const rate = 2 ** ((v.midi - take.midi + (v.tuningCents ?? 0) / 100) / 12);
    this._playOneShotBuffer(take.buffer, .048 * (.15 + .85 * vel) * atten * gain, rate, pan, relAt, 1.3);
  }

  noteOff(rawMidi, opts = {}) {
    return this.releaseNote(rawMidi, opts);
  }

  /**
   * Immediately silences all held, sustained, and ringing voices belonging to a specific instrument id
   * (used when removing an instrument from an active multi-instrument ensemble mid-playback).
   */
  releaseInstrumentVoices(instId, { fast = true, when = null } = {}) {
    if (!instId) return;
    for (const [key, entry] of [...this.heldNotes.entries()]) {
      const remaining = [];
      let touched = false;
      for (let i = 0; i < entry.voices.length; i++) {
        const v = entry.voices[i];
        if (v.inst === instId) {
          touched = true;
          v.released = true;
          try {
            if (fast && typeof v.choke === 'function') v.choke(when, 0.015);
            else v.stop(fast, when);
          } catch {}
        } else {
          remaining.push(v);
        }
      }
      if (touched) {
        if (remaining.length > 0) {
          entry.voices = remaining;
        } else {
          this.sustainedNotes.delete(key);
          this.sostenutoNotes.delete(key);
          this.heldNotes.delete(key);
        }
      }
    }
    for (const v of [...this.activeVoices]) {
      if (v.inst === instId) {
        v.released = true;
        try {
          if (fast && typeof v.choke === 'function') v.choke(when, 0.015);
          else v.stop(fast, when);
        } catch {}
      }
    }
    if (fast) {
      for (const v of [...this.fadingVoices]) {
        if (v.inst === instId) {
          try {
            if (v.inst === 'guitar' && v.chokeNow) v.chokeNow(0.018);
            else v.forceKillNow?.();
          } catch {}
        }
      }
    }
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
        if (entry) {
          entry.voices.forEach(v => {
            v.released = true;
            try {
              if (fast && typeof v.choke === 'function') v.choke(when, 0.015);
              else v.stop(fast, when);
            } catch {}
          });
        }
        this.heldNotes.delete(key);
      }
    }
    for (const v of [...this.activeVoices]) {
      if (v.trackKey === trackKey) {
        v.released = true;
        try {
          if (fast && typeof v.choke === 'function') v.choke(when, 0.015);
          else v.stop(fast, when);
        } catch {}
      }
    }
    if (fast) {
      for (const v of [...this.fadingVoices]) {
        if (v.trackKey === trackKey) {
          try { v.chokeNow ? v.chokeNow(0.012) : v.forceKillNow?.(); } catch {}
        }
      }
    }
  }

  setSustain(on, when = null, value = 0) {
    this.pedalDepth=!on && value>0 ? Math.min(1,value/63) : 0;
    const next = !!on;
    const changed = next !== this.sustainOn;
    this.sustainOn = next;
    if (changed && (this.currentInst === 'piano' || this.ensembleInsts.includes('piano')) && this.audioCtx?.state === 'running') {
      this._requestPianoSample('mech', 'pedal_down');
      this._requestPianoSample('mech', 'pedal_up');
      const nowMs = Math.max(this.audioCtx.currentTime, when ?? 0) * 1000;
      if (nowMs - this._lastPedalMechAt > 45) {
        this._lastPedalMechAt = nowMs;
        const mBuf = this.pianoMechBank.get(next ? 'pedal_down' : 'pedal_up');
        if (mBuf) this._playOneShotBuffer(mBuf, next ? 0.016 : 0.022, 1.0, 0, when);
      }
    }
    if (!next) {
      this.sustainedNotes.forEach(key => {
        if (this.sostenutoNotes.has(key)) return;
        const entry = this.heldNotes.get(key);
        if (entry) {
          entry.voices.forEach(v => {
            v.released = true;
            this._pianoDetail(v, when);
          });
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
        const entry = this.heldNotes.get(key);
        if (!entry || !entry.keyReleased) return; // Still physically held by finger — do NOT cut!
        if (this.sustainOn) {
          this.sustainedNotes.add(key);
          return;
        }
        entry.voices.forEach(v => {
          v.released = true;
          this._pianoDetail(v);
        });
        entry.stop(false, true);
        this.heldNotes.delete(key);
      });
      this.sostenutoNotes.clear();
    }
    this.sostenutoOn = next;
  }

  setUnaCorda(on) {
    this.unaCordaOn = !!on;
  }

  stopAllNotes() {
    for (const cleanup of this.pianoDetails) cleanup();
    for (const h of this.heldNotes.values()) {
      h.voices?.forEach(v => {
        v.released = true;
        try {
          if (typeof v.choke === 'function') v.choke(null, 0.015);
          else v.stop(true);
        } catch {}
      });
    }
    this.heldNotes.clear();
    this.sustainedNotes.clear();
    this.sostenutoNotes.clear();
    this.pendingResumeNotes.clear();
    for (const v of [...this.activeVoices]) {
      try {
        if (typeof v.choke === 'function') v.choke(null, 0.015);
        else v.stop(true);
      } catch {}
    }
    this.activeVoices.length = 0;
    for (const v of [...this.fadingVoices]) {
      try { v.chokeNow ? v.chokeNow(0.012) : v.choke?.(null, 0.015); } catch {}
    }
  }

  getVoiceStats() {
    return {
      activeVoices: this.activeVoices.length,
      fadingVoices: this.fadingVoices.size,
      pianoDetails: this.pianoDetails.size,
      heldNotes: this.heldNotes.size,
      sustainedNotes: this.sustainedNotes.size,
      maxGlobalVoices: this.maxGlobalVoices,
      instBuses: this.instBuses.size
    };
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
    if (this.isRecording) return false;
    this.unlock();
    if (!this.audioCtx) return false;
    if (!this.workletInitPromise) this.workletInitPromise = this.setupRecorderWorklet();
    if (!this.workletReady && this.workletInitPromise) {
      await Promise.race([this.workletInitPromise, new Promise(r => setTimeout(r, 450))]);
    }
    if (this.isClosing || this.isRecording || !this.audioCtx || this.audioCtx.state === 'closed') return false;

    this.recChunksL = [];
    this.recChunksR = [];
    this.recordedBlob = null;
    this.isRecording = true;
    this._recUsedWorklet = false;
    this.recStartTime = performance.now();

    if (this.workletReady && this.workletNode) {
      this._recUsedWorklet = true;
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
      (this.masterOutput || this.masterGain).connect(this.fallbackRecNode);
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

  async stopRecording() {
    if (!this.isRecording) return this.recordedBlob;
    this.isRecording = false;
    const usedWorklet = !!this._recUsedWorklet;
    this._recUsedWorklet = false;
    if (this.recTimerId) { clearInterval(this.recTimerId); this.recTimerId = null; }
    if (usedWorklet && this.workletReady && this.workletNode) {
      this._recFlushing = true;
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          this._recFlushResolve = null;
          resolve();
        }, 160);
        this._recFlushResolve = () => {
          clearTimeout(timer);
          resolve();
        };
        try { this.workletNode.port.postMessage({ recording: false }); } catch { clearTimeout(timer); resolve(); }
      });
      this._recFlushing = false;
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
    osc.onended = () => {
      try { osc.disconnect(); } catch {}
      try { gain.disconnect(); } catch {}
    };
    osc.start(time);
    osc.stop(time + 0.055);
  }

  startMetronome() {
    this.unlock();
    if (!this.audioCtx || this.metroRunning) return;
    this.metroRunning = true;
    this._metroSession = (this._metroSession || 0) + 1;
    this.metroCurrentBeat = 0;
    this.metroNextNoteTime = this.audioCtx.currentTime + 0.04;
    this.metroTimerId = setInterval(() => this.scheduleMetronome(), 25);
  }

  stopMetronome() {
    this.metroRunning = false;
    this._metroSession = (this._metroSession || 0) + 1;
    if (this.metroTimerId) { clearInterval(this.metroTimerId); this.metroTimerId = null; }
    this.onMetroBeat(-1, this.metroBeatsPerBar);
  }

  scheduleMetronome() {
    if (!this.metroRunning || !this.audioCtx || this.audioCtx.state !== 'running') return;
    const now = this.audioCtx.currentTime;
    const lookahead = 0.12;
    const secPerBeat = 60.0 / this.metroBpm;
    const sessionId = this._metroSession;
    // Prevent burst after tab sleep/background throttling
    if (this.metroNextNoteTime < now - 0.25) {
      const skipped = Math.floor((now - this.metroNextNoteTime) / secPerBeat);
      this.metroCurrentBeat = (this.metroCurrentBeat + Math.max(0, skipped)) % this.metroBeatsPerBar;
      this.metroNextNoteTime = now + 0.02;
    }
    while (this.metroNextNoteTime < now + lookahead) {
      const beat = this.metroCurrentBeat;
      const isAccent = beat === 0;
      const schedTime = this.metroNextNoteTime;
      this.playWoodblockClick(schedTime, isAccent);

      const delayMs = Math.max(0, (schedTime - now) * 1000);
      setTimeout(() => {
        if (this.metroRunning && this._metroSession === sessionId) this.onMetroBeat(beat, this.metroBeatsPerBar);
      }, delayMs);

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
    for (const v of [...this.fadingVoices]) {
      try { v.forceKillNow?.(); } catch {}
    }
    this.fadingVoices.clear();
    this.irCache.clear();
    this.ksCache.clear();
    this.drumTransients.clear();
    this.drumLayers.pp.clear(); this.drumLayers.rr.clear();
    this.fallbackWaveCache.clear();
    this.pianoQueue.clear();
    this.pianoCache.clear();
    this.pianoCacheBytes = 0;
    this.pianoRetryAfter.clear();
    this.pianoMechBank.clear();
    this.guitarSoftBank?.clear?.();
    this._guitarSoftPromise = null;
    Object.values(this.pianoExtraBanks).forEach(bank => bank.clear());
    this.priorityDecodeQueue.clear();
    this.decodingSamplePromises.clear();
    this.prefetchPromises.clear();
    this.bankBytes?.clear();
    this.rawByteCache?.clear?.();
    this.corePromises?.clear?.();
    if (this.sampleBanks) {
      Object.values(this.sampleBanks).forEach(b => b?.clear?.());
    }
    this.guitarAmpEqRef = null;
    for (const bus of this.instBuses.values()) {
      try { bus.inGain?.disconnect(); } catch {}
      try { bus.eqNode?.disconnect(); } catch {}
      try { bus.revSend?.disconnect(); } catch {}
    }
    this.instBuses.clear();
    try { if (this.workletNode) { this.workletNode.port.onmessage = null; this.workletNode.disconnect(); this.workletNode = null; } } catch {}
    try { if (this.mediaStreamDest) { this.mediaStreamDest.disconnect(); this.mediaStreamDest = null; } } catch {}
    try { if (this.metroGain) { this.metroGain.disconnect(); this.metroGain = null; } } catch {}
    if (Array.isArray(this.guitarAmpNodes)) {
      this.guitarAmpNodes.forEach(n => { try { n.disconnect(); } catch {} });
      this.guitarAmpNodes = [];
      this.guitarAmpIn = null;
    }
    try { if (this.audioCtx && this.audioCtx.state !== 'closed') this.audioCtx.close().catch(() => {}); } catch {}
  }
}
