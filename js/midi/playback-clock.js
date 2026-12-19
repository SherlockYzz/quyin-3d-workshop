/**
 * Concert-Grade Web Audio Lookahead MIDI Playback Clock:
 * - Decoupled from rAF frame rate (`audioCtx.currentTime` master clock + 75ms lookahead)
 * - Zero timing drift on frame drops or background tabs
 * - A-B Phrase Looping + Split-Hand Wait Mode (Right-Hand Practice w/ Auto Left-Hand Accompaniment!)
 * - Multi-Track Chamber Ensemble (route Left-Hand / Accompaniment to a second 3D instrument)
 * - Practice Accuracy, Combo, Miss Tracking & End-of-Piece Score Summary
 */

import { prepareMidiPerformance } from './smf-parser.js';
import { getInstrument } from '../instruments/registry.js';
import { mapAnyMidiToDrumNote } from '../constants.js';

export class MidiPlaybackClock {
  constructor(audioEngine, {
    onVisualNoteOn,
    onVisualNoteOff,
    onSustain,
    onStateChange,
    onPracticeUpdate,
    onPracticeComplete,
    onStopCleanup,
    onPieceEnded
  } = {}) {
    this.audio = audioEngine;
    this.onVisualNoteOn = onVisualNoteOn || (() => {});
    this.onVisualNoteOff = onVisualNoteOff || (() => {});
    this.onSustain = onSustain || (() => {});
    this.onStateChange = onStateChange || (() => {});
    this.onPracticeUpdate = onPracticeUpdate || (() => {});
    this.onPracticeComplete = onPracticeComplete || (() => {});
    this.onStopCleanup = onStopCleanup || (() => {});
    this.onPieceEnded = onPieceEnded || (() => {});

    this.activeKey = null;
    this.title = '';
    this.rawEvents = [];
    this.inst = 'piano';
    this.events = [];
    this.notesSpan = [];
    this.tracks = [];
    this.tracksMeta = null;
    this.maxNoteDurMs = 1000;
    this.durationMs = 0;
    this.hasNativePedal = false;

    this.isPlaying = false;
    this.speed = 1.0;
    this.vocal = null;
    this.vocalLevel = .55;
    this.vocalOffset = 0;
    this.loopA = null;
    this.loopB = null;

    // Web Audio lookahead clock anchor
    this.basePlayheadMs = 0;
    this.baseAudioSec = 0;
    this._lastKnownPlayheadMs = 0;
    this.cursorIdx = 0;
    this.schedulerId = null;
    this.pendingTimers = new Set(); // Set<{ tid, trackIndex, instId, essential }>

    // Multi-Track Chamber Ensemble & F4 Per-Track Mixer + Symphonic Multi-Instrument Ensemble state
    this.ensembleInsts = ['piano'];
    this.ensemblePlayStyle = 'symphony'; // 'symphony' | 'unison'
    this.ensembleRoles = new Map();      // Map<instId, roleLabel>
    this._ensemblePlan = new Map();      // Map<evIdx, Array<{ instId, note, velScale }>>
    this._soloDrumPlan = new Map();      // Map<evIdx, Array<{ note, velScale }>> for non-drum songs played solo on drums
    this.ensembleAccompInst = 'none';
    this.trackConfigs = new Map();       // Map<trackIndex, { trackIndex, muted, solo, instrument }>
    this._hasSolo = false;
    this.activeTrackNotes = new Map();   // Map<trackIndex, Map<`${instKey}:${note}`, { count, instOverride, note, showVisual, visualInst }>>
    this._monoPlan = {
      skippedIdx: new Set(),             // Event indices skipped by lead-track isolation / voice-continuity filter (solo mode)
      shiftByIdx: new Map(),             // Whole-piece consistent octave shift (in semitones) per event index (solo mode)
      leadTrackByInst: new Map(),        // Isolated lead track index per monophonic instrument
      octaveShiftByInst: new Map()       // Applied whole-piece octave shift per monophonic instrument
    };

    // Split-Hand Wait Mode & Practice Analytics
    this.practice = {
      waitMode: false,
      handMode: 'rh', // 'rh' (右手跟弹/左手伴奏) | 'lh' | 'both'
      waiting: false,
      pendingNotes: new Set(),
      combo: 0,
      maxCombo: 0,
      hits: 0,
      misses: 0,
      missTimestamps: [],
      lastFeedback: '' // 'hit' | 'miss' | ''
    };
  }

  get playheadMs() {
    if (!this.isPlaying || this.practice.waiting) return this.basePlayheadMs;
    const ctx = this.audio.audioCtx;
    if (!ctx || ctx.state !== 'running') return this.basePlayheadMs;
    const elapsedMs = Math.max(0, (ctx.currentTime - this.baseAudioSec) * 1000 * this.speed);
    return Math.min(this.durationMs, this.basePlayheadMs + elapsedMs);
  }

  _reanchorNow(ms = this.playheadMs) {
    this.basePlayheadMs = Math.max(0, Math.min(this.durationMs, ms));
    this._lastKnownPlayheadMs = this.basePlayheadMs;
    this.baseAudioSec = this.audio.audioCtx ? this.audio.audioCtx.currentTime : 0;
    this._syncVocal(true);
  }

  _setVocal(blob) {
    if (this.vocal) {
      const { player, url, source, gain } = this.vocal;
      this.vocal = null;
      player.pause();
      source.disconnect();
      gain.disconnect();
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(url);
    }
    if (!blob) return;
    const ctx = this.audio.audioCtx;
    const player = new Audio();
    player.preload = 'auto';
    player.preservesPitch = true;
    const source = ctx.createMediaElementSource(player);
    const gain = ctx.createGain();
    gain.gain.value = this.vocalLevel;
    source.connect(gain).connect(this.audio.masterGain);
    const url = URL.createObjectURL(blob);
    this.vocal = { player, source, gain, url, pending: false, checkAt: 0 };
    player.addEventListener('loadedmetadata', () => {
      if (this.vocal?.player === player) this._syncVocal(true);
    }, { once: true });
    player.src = url;
  }

  setVocalMix(level, offset) {
    this.vocalLevel = Math.min(1.5, Math.max(0, level));
    const changed = this.vocalOffset !== offset;
    this.vocalOffset = offset;
    if (this.vocal) {
      this.vocal.gain.gain.setTargetAtTime(this.vocalLevel, this.audio.audioCtx.currentTime, .015);
      if (changed) this._syncVocal(true);
    }
  }

  _syncVocal(force = false) {
    const v = this.vocal;
    if (!v) return;
    const { player } = v;
    const ctx = this.audio.audioCtx;
    const pos = (this.playheadMs - this.vocalOffset) / 1000;
    if (!this.isPlaying || this.practice.waiting || ctx.state !== 'running' || pos < 0 || pos >= player.duration) {
      if (!player.paused || v.pending) player.pause();
      return;
    }
    if (!force && !player.paused && ctx.currentTime < v.checkAt) return;
    v.checkAt = ctx.currentTime + .35;
    if (player.playbackRate !== this.speed) player.playbackRate = this.speed;
    if (player.readyState && (force || (!player.seeking && Math.abs(player.currentTime - pos) > .085))) {
      player.currentTime = pos;
    }
    if (player.paused && !v.pending && (!v.blocked || force)) {
      v.blocked = false;
      v.pending = true;
      player.play().catch(error => {
        if (this.vocal !== v || error.name === 'AbortError') return;
        v.blocked = true;
        this.audio.onStatus('原唱播放受阻，请暂停后重新播放');
      }).finally(() => { v.pending = false; });
    }
  }

  _clearPendingVisualTimers(trackIndex = null, instFilter = null) {
    for (const rec of [...this.pendingTimers]) {
      const matchTrack = trackIndex === null || rec.trackIndex === trackIndex;
      const matchInst = instFilter === null || rec.instId === instFilter;
      if (matchTrack && matchInst) {
        clearTimeout(rec.tid);
        this.pendingTimers.delete(rec);
      }
    }
  }

  _scheduleVisual(delayMs, fn, trackIndex = null, instId = null, essential = false) {
    if (delayMs <= 6 && this.pendingTimers.size === 0) {
      if (trackIndex === null || this.isTrackAudible(trackIndex)) fn();
      return;
    }
    if (this.pendingTimers.size > 240 && !essential) {
      // Only evict oldest non-essential (note-on) visual timer; NEVER drop note-off/sustain timers!
      for (const candidate of this.pendingTimers) {
        if (!candidate.essential) {
          clearTimeout(candidate.tid);
          this.pendingTimers.delete(candidate);
          break;
        }
      }
    }
    const rec = { tid: null, trackIndex, instId, essential };
    rec.tid = setTimeout(() => {
      this.pendingTimers.delete(rec);
      if (!this.isPlaying && !essential) return;
      if (!essential && trackIndex !== null && !this.isTrackAudible(trackIndex)) return;
      fn();
    }, Math.max(0, Math.round(delayMs)));
    this.pendingTimers.add(rec);
  }

  _trackVoiceKey(trackIndex) {
    return `midi_${trackIndex}`;
  }

  _activeNoteKey(instKey, note) {
    return `${instKey || 'default'}:${note}`;
  }

  _isNoteVisuallyHeldByOtherTrack(excludeTrackIndex, note, visualInst = null) {
    for (const [tIdx, noteMap] of this.activeTrackNotes.entries()) {
      if (tIdx === excludeTrackIndex || !this.isTrackAudible(tIdx)) continue;
      for (const info of noteMap.values()) {
        if (info.note === note && info.visualInst === visualInst && info.showVisual && info.count > 0) {
          return true;
        }
      }
    }
    return false;
  }

  _releaseTrackVoices(trackIndex, { forceVisualOff = false } = {}) {
    const idx = Number(trackIndex);
    this._clearPendingVisualTimers(idx);
    if (typeof this.audio.releaseTrackVoices === 'function') {
      this.audio.releaseTrackVoices(this._trackVoiceKey(idx), { fast: true });
    }
    const noteMap = this.activeTrackNotes.get(idx);
    if (noteMap) {
      for (const info of noteMap.values()) {
        if (typeof this.audio.releaseTrackVoices !== 'function') {
          this.audio.releaseNote(info.note, { instOverride: info.instOverride, trackKey: this._trackVoiceKey(idx), force: true, fast: true });
        }
        if (info.showVisual && (forceVisualOff || !this._isNoteVisuallyHeldByOtherTrack(idx, info.note, info.visualInst))) {
          this.onVisualNoteOff(info.note, info.visualInst);
        }
      }
      this.activeTrackNotes.delete(idx);
    }
  }

  _releaseInstrumentTrackVoices(instId) {
    if (!instId) return;
    this._clearPendingVisualTimers(null, instId);
    if (typeof this.audio.releaseInstrumentVoices === 'function') {
      this.audio.releaseInstrumentVoices(instId, { fast: true });
    }
    for (const [tIdx, noteMap] of [...this.activeTrackNotes.entries()]) {
      for (const [aKey, info] of [...noteMap.entries()]) {
        if (info.instOverride === instId || info.visualInst === instId) {
          noteMap.delete(aKey);
          if (info.showVisual) {
            this.onVisualNoteOff(info.note, info.visualInst);
          }
        }
      }
      if (noteMap.size === 0) this.activeTrackNotes.delete(tIdx);
    }
  }

  _releaseAllTrackVoices() {
    const allIndices = new Set();
    this.tracks.forEach(t => allIndices.add(t.index));
    this.trackConfigs.forEach((_, idx) => allIndices.add(idx));
    this.activeTrackNotes.forEach((_, idx) => allIndices.add(idx));
    allIndices.forEach(idx => this._releaseTrackVoices(idx, { forceVisualOff: true }));
    this.activeTrackNotes.clear();
  }

  _initDefaultTrackConfigs(soloTrack = null) {
    this.trackConfigs.clear();
    this._hasSolo = false;
    for (const t of this.tracks) {
      if (t.index === soloTrack) this._hasSolo = true;
      this.trackConfigs.set(t.index, {
        trackIndex: t.index,
        muted: false,
        solo: t.index === soloTrack,
        instrument: null
      });
    }
  }

  getTracks() {
    return this.tracks.map(t => ({ ...t }));
  }

  isTrackAudible(trackIndex) {
    // Called per event and per visible waterfall note. Scan only on mixer edits.
    const cfg = this.trackConfigs.get(Number(trackIndex));
    return !cfg?.muted && (!this._hasSolo || !!cfg?.solo);
  }

  getTrackConfig(trackIndex) {
    const idx = Number(trackIndex);
    const cfg = this.trackConfigs.get(idx);
    return {
      trackIndex: idx,
      muted: !!cfg?.muted,
      solo: !!cfg?.solo,
      instrument: cfg?.instrument ?? null,
      audible: this.isTrackAudible(idx)
    };
  }

  getTrackConfigs() {
    const seen = new Set();
    const out = this.tracks.map(t => {
      seen.add(t.index);
      const cfg = this.trackConfigs.get(t.index);
      return {
        ...t,
        trackIndex: t.index,
        muted: !!cfg?.muted,
        solo: !!cfg?.solo,
        instrument: cfg?.instrument ?? null,
        audible: this.isTrackAudible(t.index)
      };
    });
    this.trackConfigs.forEach((cfg, idx) => {
      if (seen.has(idx)) return;
      out.push({
        index: idx,
        track: idx,
        trackIndex: idx,
        name: `音轨 ${idx + 1}`,
        noteCount: 0,
        minMidi: 60,
        maxMidi: 60,
        avgMidi: 60,
        channel: 0,
        program: null,
        suggestedInstrument: this.inst,
        muted: !!cfg.muted,
        solo: !!cfg.solo,
        instrument: cfg.instrument ?? null,
        audible: this.isTrackAudible(idx)
      });
    });
    return out;
  }

  setTrackConfig(trackIndex, { muted, solo, instrument } = {}) {
    const idx = Number(trackIndex);
    const knownIndices = new Set([idx]);
    this.tracks.forEach(t => knownIndices.add(t.index));
    this.trackConfigs.forEach((_, k) => knownIndices.add(k));
    this.activeTrackNotes.forEach((_, k) => knownIndices.add(k));

    const prevAudible = new Map();
    knownIndices.forEach(k => prevAudible.set(k, this.isTrackAudible(k)));

    const cfg = this.trackConfigs.get(idx) || {
      trackIndex: idx,
      muted: false,
      solo: false,
      instrument: null
    };
    const prevInst = cfg.instrument;
    if (typeof muted === 'boolean') cfg.muted = muted;
    if (typeof solo === 'boolean') cfg.solo = solo;
    if (instrument !== undefined) {
      cfg.instrument = (!instrument || instrument === 'default' || instrument === 'auto' || instrument === 'none')
        ? null
        : String(instrument);
      if (cfg.instrument) {
        if (typeof this.audio.preloadInstrument === 'function') {
          this.audio.preloadInstrument(cfg.instrument).catch(() => {});
        } else {
          this.audio.loadInstrumentSamples(cfg.instrument);
        }
      }
    }
    this.trackConfigs.set(idx, cfg);
    if (typeof solo === 'boolean') {
      this._hasSolo = Array.from(this.trackConfigs.values()).some(track => track.solo);
    }

    // Immediately silence any newly muted/non-soloed tracks or old-instrument voices mid-playback
    const instChanged = prevInst !== cfg.instrument;
    knownIndices.forEach(k => {
      const wasAudible = prevAudible.get(k) ?? true;
      const nowAudible = this.isTrackAudible(k);
      if ((wasAudible && !nowAudible) || (k === idx && instChanged)) {
        this._releaseTrackVoices(k);
      }
    });

    this._rebuildMonophonicPlan();
    this.onStateChange();
    return this.getTrackConfig(idx);
  }

  resetTrackConfigs() {
    if (this.isPlaying || this.activeTrackNotes.size > 0) {
      this._releaseAllTrackVoices();
    }
    this._initDefaultTrackConfigs();
    this._rebuildMonophonicPlan();
    this.onStateChange();
  }

  load(rawEvents, { key = null, title = '', inst = 'piano', autoPedal = true, voiceBal = true, autoPlay = true, tracks = null, soloTrack = null, transcribed = false, songMode = null, voiceBlob = null, durationSec = 0 } = {}) {
    this.stop(false);
    this._setVocal(voiceBlob);
    this.songMode = songMode;
    this.vocalLength = voiceBlob ? durationSec * 1000 + 500 : 0;
    this.transcribed = transcribed;
    this.activeKey = key;
    this.title = title;
    this.rawEvents = rawEvents || [];
    this.inst = inst;
    this.tracksMeta = Array.isArray(tracks) ? tracks : null;

    const prepInst = this.ensembleInsts.includes('piano') ? 'piano' : inst;
    const prep = prepareMidiPerformance(this.rawEvents, prepInst, { autoPedal: autoPedal && !this.songMode, voiceBal, tracksMeta: this.tracksMeta });
    this.events = prep.events;
    this.notesSpan = prep.spans;
    this.tracks = prep.tracks || [];
    this.maxNoteDurMs = prep.maxNoteDurMs;
    this.durationMs = Math.max(prep.durationMs, this.vocalLength);
    this.hasNativePedal = prep.hasNativePedal;
    this._initDefaultTrackConfigs(soloTrack);

    this.basePlayheadMs = 0;
    this.cursorIdx = 0;
    this.loopA = null;
    this.loopB = null;
    this._rebuildMonophonicPlan();
    this.resetPracticeStats();

    if (autoPlay) this.play();
    else this.onStateChange();
    return prep;
  }

  reprepare({ inst = this.inst, autoPedal = true, voiceBal = true } = {}) {
    if (!this.rawEvents.length) return null;
    const curMs = this.playheadMs;
    const wasPlaying = this.isPlaying;
    this.inst = inst;
    const prepInst = this.ensembleInsts.includes('piano') ? 'piano' : inst;
    const prep = prepareMidiPerformance(this.rawEvents, prepInst, { autoPedal: autoPedal && !this.songMode, voiceBal, tracksMeta: this.tracksMeta });
    this.events = prep.events;
    this.notesSpan = prep.spans;
    this.tracks = prep.tracks || [];
    this.maxNoteDurMs = prep.maxNoteDurMs;
    this.durationMs = Math.max(prep.durationMs, this.vocalLength || 0);
    this.hasNativePedal = prep.hasNativePedal;
    for (const t of this.tracks) {
      if (!this.trackConfigs.has(t.index)) {
        this.trackConfigs.set(t.index, { trackIndex: t.index, muted: false, solo: false, instrument: null });
      }
    }
    this._rebuildMonophonicPlan();
    this.seek(curMs);
    if (wasPlaying && !this.isPlaying) this.play();
    return prep;
  }

  /**
   * Flush lookahead timers, active track notes, and monophonic melody plan when switching
   * between any two instruments mid-playback (including non-piano -> non-piano like Violin -> Dizi).
   */
  _resolveGuitarRole(trackIdx) {
    if (!Array.isArray(this.tracks) || this.tracks.length < 2) return null;
    const pos = this.tracks.findIndex(t => (t.index ?? t.track) === trackIdx);
    if (pos === 0) return 'lead';
    if (pos === 1) return 'rhythm';
    return null;
  }

  play() {
    if (!this.events.length) return;
    this.audio.unlock();
    if (this.basePlayheadMs >= this.durationMs - 100) this.seek(0);
    if (!this.isPlaying) this._restorePedal();
    this.isPlaying = true;
    this._reanchorNow(this.basePlayheadMs);
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    this.schedulerId = setInterval(() => this._tickLookahead(), 25);
    this._tickLookahead();
    this.onStateChange();
  }

  pause() {
    if (!this.isPlaying) return;
    const ms = this.playheadMs;
    this.isPlaying = false;
    this._reanchorNow(ms);
    // Cancelling scheduled voices also cancels attacks in the lookahead window.
    // Keep any chord currently awaiting player input intact.
    if (!this.practice.waiting) {
      while (this.cursorIdx>0 && this.events[this.cursorIdx-1].timeMs>ms) this.cursorIdx--;
    }
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    this._clearPendingVisualTimers();
    this._releaseAllTrackVoices();
    this.onStopCleanup();
    this.onStateChange();
  }

  stop(clearSpans = false) {
    this.practice.timed=null;
    this.isPlaying = false;
    this._syncVocal(true);
    if (clearSpans) this._setVocal(null);
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    this._clearPendingVisualTimers();
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();
    this._releaseAllTrackVoices();
    this.onStopCleanup();
    this.basePlayheadMs = 0;
    this.cursorIdx = 0;
    if (clearSpans) {
      this.notesSpan = [];
      this.events = [];
      this.rawEvents = [];
      this.tracks = [];
      this.tracksMeta = null;
      this.trackConfigs.clear();
      this._hasSolo = false;
      this._resetMonoPlan();
    }
    this.onPracticeUpdate();
    this.onStateChange();
  }

  _restorePedal() {
    if (!this.cursorIdx || !this._hasAnyPolyphonicAudibleTarget()) return;
    for (let i=this.cursorIdx-1; i>=0; --i) {
      const ev=this.events[i];
      if (ev.type!=='sustain') continue;
      this.audio.setSustain(!!ev.on, null, ev.value);
      this.onSustain(!!ev.on);
      break;
    }
  }

  seek(targetMs) {
    const wasPlaying = this.isPlaying;
    this._clearPendingVisualTimers();
    this._releaseAllTrackVoices();
    this.onStopCleanup();
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();

    const clamped = Math.max(0, Math.min(this.durationMs, targetMs));
    if(this.practice.timed && Math.abs(this.playheadMs-clamped)>120) this.resetPracticeStats();
    this._reanchorNow(clamped);

    let lo=0, hi=this.events.length;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(this.events[mid].timeMs<clamped) lo=mid+1;
      else hi=mid;
    }
    this.cursorIdx=lo;
    if (wasPlaying) this._restorePedal();
    this.onPracticeUpdate();
    this.onStateChange();
  }

  setSpeed(nextSpeed) {
    const curMs = this.playheadMs;
    this.speed = Math.max(0.5, Math.min(1.5, nextSpeed));
    this._reanchorNow(curMs);
  }

  setEnsembleAccomp(inst) {
    const prevInst = this.ensembleAccompInst;
    const nextInst = inst || 'none';
    if (prevInst !== nextInst && prevInst && prevInst !== 'none') {
      this._releaseInstrumentTrackVoices(prevInst);
    }
    this.ensembleAccompInst = nextInst;
    if (this.ensembleAccompInst !== 'none') {
      this.audio.loadInstrumentSamples(this.ensembleAccompInst);
    }
    this._rebuildMonophonicPlan();
  }

  setEnsembleInstruments(instList, { primaryInst = null } = {}) {
    const prevList = [...this.ensembleInsts];
    const unique = [...new Set((instList || []).filter(Boolean))];
    if (!unique.length) unique.push('piano');
    this.ensembleInsts = unique;
    this.inst = (primaryInst && unique.includes(primaryInst)) ? primaryInst : unique[0];

    const nextSet = new Set(unique);
    const removed = prevList.filter(id => !nextSet.has(id));
    const wasEnsemble = prevList.length > 1;
    const isEnsemble = unique.length > 1;

    if (wasEnsemble !== isEnsemble) {
      // Switching cleanly between Solo and Multi-Instrument Ensemble mid-playback
      const curMs = this.playheadMs;
      const wasPlaying = this.isPlaying;
      this._clearPendingVisualTimers();
      this._releaseAllTrackVoices();
      this.audio.stopAllNotes?.();
      this._rebuildMonophonicPlan();
      if (this.events.length > 0) {
        this.seek(curMs);
        if (wasPlaying && !this.isPlaying) this.play();
      }
    } else {
      const curMs = this.playheadMs;
      const wasPlaying = this.isPlaying;
      removed.forEach(id => this._releaseInstrumentTrackVoices(id));
      // Also release monophonic instruments whose octave shift / lead track may change when ensemble members change
      if (isEnsemble && this.isPlaying) {
        for (const id of unique) {
          if (getInstrument(id)?.acoustics?.monophonic) this._releaseInstrumentTrackVoices(id);
        }
      }
      this._rebuildMonophonicPlan();
      if (isEnsemble && this.events.length > 0 && wasPlaying) {
        this.seek(curMs);
      }
    }
    this.onStateChange();
  }

  setEnsemblePlayStyle(style) {
    const next = style === 'unison' ? 'unison' : 'symphony';
    if (next === this.ensemblePlayStyle) return;
    this.ensemblePlayStyle = next;
    if (this.ensembleInsts.length > 1) {
      const curMs = this.playheadMs;
      const wasPlaying = this.isPlaying;
      this._clearPendingVisualTimers();
      this._releaseAllTrackVoices();
      this._rebuildMonophonicPlan();
      if (this.events.length > 0) {
        this.seek(curMs);
        if (wasPlaying && !this.isPlaying) this.play();
      }
    }
    this.onStateChange();
  }

  getEnsembleRoles() {
    return Object.fromEntries(this.ensembleRoles);
  }

  setWaitMode(enabled) {
    const curMs = this.playheadMs;
    this.practice.waitMode = !!enabled;
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();
    this.resetPracticeStats();
    this._reanchorNow(curMs);
    this.onPracticeUpdate();
  }

  setPracticeHandMode(mode) {
    const curMs = this.playheadMs;
    if (this.practice.timed) this.resetPracticeStats();
    this.practice.handMode = ['rh', 'lh', 'both'].includes(mode) ? mode : 'rh';
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();
    this._reanchorNow(curMs);
    this.onPracticeUpdate();
  }

  startTimed() {
    this.resetPracticeStats();
    this.practice.waitMode=false;
    const targets=[], lastByNote=new Map();
    this.events.forEach((ev,i)=>{
      if(this._practiceEvent(ev) && this.isTrackAudible(this._getEventTrackIndex(ev)) && !this._monoPlan.skippedIdx.has(i)){
        for (const note of this._collectWaitTargetNotes(ev,i)) {
          // Unison layers on different tracks need only one physical key press.
          if (ev.timeMs-(lastByNote.get(note)??-Infinity)<=8) continue;
          targets.push({note,ms:ev.timeMs});
          lastByNote.set(note,ev.timeMs);
        }
      }
    });
    if(!targets.length) return false;
    this.practice.timed={targets,cursor:0,good:0};
    this.onPracticeUpdate();
    return true;
  }

  _markMistake(note,ms) {
    const p=this.practice;
    p.combo=0;p.misses++;p.missTimestamps.push(ms);
    if(note!=null) p.wrong[note]=(p.wrong[note]||0)+1;
  }

  _advanceTimed(ms) {
    const t=this.practice.timed;
    if(!t)return;
    const before=t.cursor;
    while(t.cursor<t.targets.length && t.targets[t.cursor].ms<ms-220*this.speed){
      const n=t.targets[t.cursor++];
      if(!n.hit)this._markMistake(n.note,n.ms);
    }
    if(t.cursor!==before)this.onPracticeUpdate();
  }

  _timedInput(midi,visible) {
    const p=this.practice,t=p.timed,ms=this.playheadMs;
    this._advanceTimed(ms);
    let best,delta=Infinity;
    for(let j=t.cursor;j<t.targets.length && t.targets[j].ms<=ms+220*this.speed;j++) {
      const n=t.targets[j],d=Math.abs(ms-n.ms)/this.speed;
      if(n.hit && n.note===midi && Math.abs(ms-n.hitMs)<42*this.speed) {
        this._markMistake(null,ms);
        return 'miss';
      }
      if(!n.hit && d<delta && (midi===n.note || (visible && !visible(n.note) && (midi-n.note)%12===0))) {
        best=n;delta=d;
      }
    }
    if(!best){this._markMistake(null,ms);return 'miss';}
    best.hit=true;best.hitMs=ms;p.hits++;p.combo++;p.maxCombo=Math.max(p.maxCombo,p.combo);
    if(delta<=100)t.good++;
    return 'hit';
  }

  resetPracticeStats() {
    this.practice.timed=null;
    this.practice.wrong={};
    this.practice.combo = 0;
    this.practice.maxCombo = 0;
    this.practice.hits = 0;
    this.practice.misses = 0;
    this.practice.missTimestamps = [];
    this.practice.lastFeedback = '';
  }

  _shouldWaitForEvent(ev) {
    return this.practice.waitMode && this._practiceEvent(ev);
  }

  _practiceEvent(ev) {
    if(ev.type!=='on')return false;
    const isSoloDrums = this.ensembleInsts.length <= 1 && this._isInstPercussion(this.inst);
    if (this._isEventDrum(ev)) return isSoloDrums;
    if (this.practice.handMode === 'both') return true;
    return ev.hand === this.practice.handMode;
  }

  _collectWaitTargetNotes(ev, evIdx) {
    const isSoloDrums = this.ensembleInsts.length <= 1 && this._isInstPercussion(this.inst);
    if (isSoloDrums) {
      const hits = evIdx >= 0 ? this._soloDrumPlan.get(evIdx) : null;
      if (hits && hits.length > 0) return hits.map(h => h.note);
      return [mapAnyMidiToDrumNote(this._getEventEffectiveNote(ev, evIdx))];
    }
    return [this._getEventEffectiveNote(ev, evIdx)];
  }

  _getEventTrackIndex(ev) {
    return ev.trackIndex ?? ev.track ?? 0;
  }

  _resolveEventInst(ev) {
    const trackIdx = this._getEventTrackIndex(ev);
    const cfg = this.trackConfigs.get(trackIdx);
    if (cfg && cfg.instrument) {
      return cfg.instrument;
    }
    if (!this.transcribed && this.ensembleAccompInst !== 'none' && this.ensembleAccompInst !== this.audio.currentInst && ev.hand === 'lh') {
      return this.ensembleAccompInst;
    }
    return null; // null = current primary/active instrument
  }

  _getEffectiveInst(ev) {
    return this._resolveEventInst(ev) || this.audio?.currentInst || this.inst || 'piano';
  }

  _isInstMonophonic(instId) {
    return !!getInstrument(instId || 'piano')?.acoustics?.monophonic;
  }

  _isInstPercussion(instId) {
    return !!getInstrument(instId || 'piano')?.acoustics?.isPercussion;
  }

  _isEventDrum(ev) {
    if (!ev) return false;
    if (ev.isDrum || ev.channel === 9) return true;
    const tIdx = this._getEventTrackIndex(ev);
    const meta = this.tracks.find(t => t.index === tIdx);
    return !!(meta && (meta.isDrum || meta.channel === 9));
  }

  _buildSyntheticDrumGroove(melodicPairs) {
    // Converts melodic/harmonic onsets into a musical acoustic drum groove when playing a drumless MIDI on Drums
    const map = new Map(); // evIdx -> Array<{ note, velScale }>
    if (!melodicPairs || !melodicPairs.length) return map;

    const sorted = [...melodicPairs].sort((a, b) => a.startMs - b.startMs);
    const clusters = [];
    for (const rec of sorted) {
      const last = clusters[clusters.length - 1];
      if (!last || rec.startMs - last.startMs > 125) {
        clusters.push({
          onIdx: rec.onIdx,
          offIdx: rec.offIdx,
          startMs: rec.startMs,
          minNote: rec.note,
          maxNote: rec.note,
          count: 1,
          hasLh: rec.hand === 'lh'
        });
      } else {
        if (rec.note < last.minNote) last.minNote = rec.note;
        if (rec.note > last.maxNote) last.maxNote = rec.note;
        if (rec.hand === 'lh') last.hasLh = true;
        last.count++;
      }
    }

    const addHit = (idx, note, velScale) => {
      if (idx < 0) return;
      let arr = map.get(idx);
      if (!arr) { arr = []; map.set(idx, arr); }
      arr.push({ note, velScale });
    };

    let step = 0;
    let lastHitMs = -9999;
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      const gap = c.startMs - lastHitMs;
      if (gap < 155) continue;
      lastHitMs = c.startMs;

      const phase = step % 8;
      if (step === 0 || (step % 32 === 0 && c.count >= 2)) {
        addHit(c.onIdx, 36, 0.92);
        addHit(c.onIdx, 49, 0.72);
      } else if (phase === 0) {
        addHit(c.onIdx, 36, 0.90);
        addHit(c.onIdx, 42, 0.62);
      } else if (phase === 2 || phase === 6) {
        addHit(c.onIdx, 38, 0.86);
        addHit(c.onIdx, 42, 0.58);
      } else if (phase === 4) {
        addHit(c.onIdx, 36, 0.82);
        addHit(c.onIdx, 42, 0.60);
      } else if (phase === 7 && step % 16 === 15) {
        addHit(c.onIdx, 47, 0.78);
        addHit(c.onIdx, 46, 0.62);
      } else {
        addHit(c.onIdx, c.hasLh && c.minNote < 52 ? 36 : 42, 0.55);
      }
      step++;
    }
    return map;
  }

  _instAcceptsSustain(instId) {
    const ac = getInstrument(instId || 'piano')?.acoustics;
    return !ac?.monophonic && !ac?.ignoreSustain;
  }

  _hasAnyPolyphonicAudibleTarget() {
    if (this.ensembleInsts.length > 1) {
      if (this.ensembleInsts.some(id => this._instAcceptsSustain(id))) return true;
    } else {
      const primaryInst = this.audio?.currentInst || this.inst || 'piano';
      if (this._instAcceptsSustain(primaryInst)) return true;
    }
    if (this.ensembleAccompInst !== 'none' && this._instAcceptsSustain(this.ensembleAccompInst)) {
      return true;
    }
    for (const [tIdx, cfg] of this.trackConfigs.entries()) {
      if (this.isTrackAudible(tIdx) && cfg.instrument && this._instAcceptsSustain(cfg.instrument)) {
        return true;
      }
    }
    return false;
  }

  _resetMonoPlan() {
    this._monoPlan.skippedIdx.clear();
    this._monoPlan.shiftByIdx.clear();
    this._monoPlan.leadTrackByInst.clear();
    this._monoPlan.octaveShiftByInst.clear();
    this._ensemblePlan.clear();
    this._soloDrumPlan.clear();
    this.ensembleRoles.clear();
  }

  /**
   * Reusable monophonic melody extraction planner for a single wind/brass instrument:
   * returns { accepted, skipped, bestShift, leadTrackIdx }.
   */
  _planMonophonicNotes(allNotes, effInst, trackMetaMap, sweetSpotOverride = null) {
    const SWEET_SPOTS = {
      dizi: { min: 67, max: 91, center: 78, hardMin: 52, hardMax: 96 }, // G4–G6 (C-key Qudi sweet spot)
      horn: { min: 48, max: 79, center: 63, hardMin: 36, hardMax: 84 }  // C3–G5 (F French Horn sweet spot)
    };
    const LEAD_NAME_RE = /melody|lead|vocal|main|flute|dizi|violin|soprano|rh\b|right|右手|主旋律|旋律|笛/i;
    const ACCOMP_NAME_RE = /bass|lh\b|left|accomp|chord|pad|rhythm|左手|伴奏|低音|和弦/i;

    if (!allNotes || !allNotes.length) {
      return { accepted: [], skipped: [], bestShift: 0, leadTrackIdx: null };
    }

    const byTrack = new Map();
    let songMinMs = Infinity;
    let songMaxMs = -Infinity;
    for (const n of allNotes) {
      let list = byTrack.get(n.trackIdx);
      if (!list) { list = []; byTrack.set(n.trackIdx, list); }
      list.push(n);
      if (n.startMs < songMinMs) songMinMs = n.startMs;
      if (n.startMs > songMaxMs) songMaxMs = n.startMs;
    }
    const songSpanMs = Math.max(1, songMaxMs - songMinMs);

    let leadTrackIdx = null;
    if (byTrack.size > 1) {
      let bestScore = -Infinity;
      for (const [tIdx, list] of byTrack.entries()) {
        const pitches = list.map(n => n.note).sort((a, b) => a - b);
        const avgMidi = pitches.reduce((s, v) => s + v, 0) / pitches.length;
        const p75Midi = pitches[Math.min(pitches.length - 1, Math.floor(pitches.length * 0.75))];
        const melodyShare = pitches.filter(v => v >= 58).length / pitches.length;

        let simultaneous = 0;
        for (let k = 1; k < list.length; k++) {
          if (list[k].startMs - list[k - 1].startMs <= 30) simultaneous++;
        }
        const monoRatio = 1 - (simultaneous / Math.max(1, list.length));
        const coverage = (list[list.length - 1].startMs - list[0].startMs) / songSpanMs;
        const densityFactor = Math.min(1, list.length / Math.max(10, allNotes.length * 0.16));

        const meta = trackMetaMap.get(tIdx);
        const name = meta?.name || '';
        const prog = meta?.program;
        let nameBonus = 0;
        if (LEAD_NAME_RE.test(name)) nameBonus += 14;
        if (ACCOMP_NAME_RE.test(name)) nameBonus -= 18;
        let progBonus = 0;
        if (typeof prog === 'number') {
          if ((prog >= 71 && prog <= 79) || prog === 40 || prog === 41 || prog === 80 || prog === 81) progBonus += 8;
          else if (prog >= 32 && prog <= 39) progBonus -= 20;
        }

        const score = (p75Midi * 0.65 + avgMidi * 0.35)
          + melodyShare * 18
          + monoRatio * 10
          + coverage * 12
          + densityFactor * 10
          + nameBonus
          + progBonus;
        if (score > bestScore) {
          bestScore = score;
          leadTrackIdx = tIdx;
        }
      }
    } else {
      leadTrackIdx = allNotes[0].trackIdx;
    }

    const skipped = [];
    const candidates = [];
    for (const n of allNotes) {
      if (leadTrackIdx !== null && n.trackIdx !== leadTrackIdx) skipped.push(n);
      else candidates.push(n);
    }
    if (!candidates.length) return { accepted: [], skipped, bestShift: 0, leadTrackIdx };

    candidates.sort((a, b) => a.startMs - b.startMs || b.note - a.note || (b.endMs - b.startMs) - (a.endMs - a.startMs));
    const CLUSTER_MS = 35;
    const skyline = [];
    let ci = 0;
    while (ci < candidates.length) {
      const anchorMs = candidates[ci].startMs;
      let best = candidates[ci];
      const cluster = [candidates[ci]];
      ci++;
      while (ci < candidates.length && candidates[ci].startMs - anchorMs <= CLUSTER_MS) {
        const item = candidates[ci];
        cluster.push(item);
        if (item.note > best.note || (item.note === best.note && (item.endMs - item.startMs) > (best.endMs - best.startMs))) {
          best = item;
        }
        ci++;
      }
      for (const item of cluster) {
        if (item !== best) skipped.push(item);
      }
      skyline.push(best);
    }

    const skyPitches = skyline.map(n => n.note).sort((a, b) => a - b);
    const upperPitches = skyPitches.filter(v => v >= 55);
    const seedPool = upperPitches.length >= Math.max(4, skyPitches.length * 0.35) ? upperPitches : skyPitches;
    let melodyAnchor = seedPool[Math.min(seedPool.length - 1, Math.floor(seedPool.length * 0.62))];

    const spot = sweetSpotOverride || SWEET_SPOTS[effInst] || { min: 60, max: 84, center: 72, hardMin: 48, hardMax: 96 };
    const bassAccompFloor = effInst === 'dizi' ? 50 : (effInst === 'horn' ? 34 : 40);
    const accepted = [];

    for (let i = 0; i < skyline.length; i++) {
      const cand = skyline[i];
      const last = accepted.length ? accepted[accepted.length - 1] : null;

      if (cand.note < bassAccompFloor && melodyAnchor - cand.note >= 14) {
        skipped.push(cand);
        continue;
      }

      let nextHi = null;
      for (let j = i + 1; j < skyline.length; j++) {
        if (skyline[j].startMs - cand.startMs > 550) break;
        if (!nextHi || skyline[j].note > nextHi.note) nextHi = skyline[j];
      }

      if (last && (cand.startMs - last.startMs) < 45) {
        if (cand.note > last.note) skipped.push(accepted.pop());
        else { skipped.push(cand); continue; }
      }

      const prev = accepted.length ? accepted[accepted.length - 1] : null;
      const dropFromAnchor = melodyAnchor - cand.note;
      const dropFromPrev = prev ? (prev.note - cand.note) : 0;
      const gapAfterPrevEnd = prev ? (cand.startMs - prev.endMs) : 9999;

      if (prev && cand.startMs < prev.endMs - 80 && cand.note < prev.note) {
        if (dropFromPrev >= 6 || dropFromAnchor >= 7) { skipped.push(cand); continue; }
      }
      if (prev && gapAfterPrevEnd <= 480 && dropFromAnchor >= 9 && cand.note < 60) {
        skipped.push(cand); continue;
      }
      if (
        (dropFromAnchor >= 9 || dropFromPrev >= 10) &&
        nextHi &&
        (nextHi.note - cand.note >= 8) &&
        Math.abs(nextHi.note - melodyAnchor) <= 7 &&
        (!prev || (cand.startMs - prev.startMs) <= 680)
      ) {
        skipped.push(cand); continue;
      }
      if (!prev && dropFromAnchor >= 10 && cand.note < 60 && nextHi && (nextHi.note - cand.note >= 9)) {
        skipped.push(cand); continue;
      }

      accepted.push(cand);
      const clampedDelta = Math.max(-6, Math.min(6, cand.note - melodyAnchor));
      melodyAnchor += clampedDelta * 0.28;
    }

    if (!accepted.length) return { accepted, skipped, bestShift: 0, leadTrackIdx };

    const accPitches = accepted.map(n => n.note).sort((a, b) => a - b);
    const med = accPitches[Math.floor(accPitches.length * 0.5)];
    const rawInSpot = accPitches.filter(p => p >= spot.min && p <= spot.max).length / accPitches.length;

    let bestShift = 0;
    if (!(rawInSpot >= 0.85 && med >= spot.min + 3 && med <= spot.max - 3)) {
      let bestScore = -Infinity;
      for (const shift of [-24, -12, 0, 12, 24]) {
        let inSpot = 0;
        let outHard = 0;
        for (const p of accPitches) {
          const sp = p + shift;
          if (sp >= spot.min && sp <= spot.max) inSpot++;
          if (sp < spot.hardMin || sp > spot.hardMax) outHard++;
        }
        const inSpotRatio = inSpot / accPitches.length;
        const outHardRatio = outHard / accPitches.length;
        const distPenalty = Math.abs((med + shift) - spot.center) * 0.018;
        const shiftBias = shift === 0 ? 0.03 : (Math.abs(shift) === 12 ? 0 : -0.08);
        const score = inSpotRatio - outHardRatio * 1.5 - distPenalty + shiftBias;
        if (score > bestScore) {
          bestScore = score;
          bestShift = shift;
        }
      }
    }

    return { accepted, skipped, bestShift, leadTrackIdx };
  }

  _rebuildEnsemblePlan() {
    this._ensemblePlan.clear();
    this.ensembleRoles.clear();
    const ens = this.ensembleInsts;
    if (ens.length <= 1) return;

    const isSymphony = this.ensemblePlayStyle === 'symphony';
    const hasPiano = ens.includes('piano');
    const hasHarmonic = hasPiano || ens.includes('harp') || ens.includes('guzheng') || ens.includes('guitar');
    const hasHighLead = ens.includes('violin') || ens.includes('dizi');
    const hasAnyLead = hasHighLead || ens.includes('guitar');
    const hasOtherHarmonic = hasPiano || ens.includes('harp') || ens.includes('guzheng');

    // Assign human-readable orchestral roles (also shown even before a piece is loaded)
    for (const id of ens) {
      if (!isSymphony) {
        this.ensembleRoles.set(id, this._isInstMonophonic(id) ? '旋律齐奏' : '全员齐奏');
      } else if (id === 'piano') {
        this.ensembleRoles.set(id, '全声部基底');
      } else if (id === 'violin') {
        this.ensembleRoles.set(id, hasHarmonic ? '弦乐主旋律' : '弦乐重奏');
      } else if (id === 'harp') {
        this.ensembleRoles.set(id, hasPiano ? '和声琶音' : '交响琶音');
      } else if (id === 'guzheng') {
        this.ensembleRoles.set(id, hasPiano ? '丝竹织体' : '古筝主伴奏');
      } else if (id === 'guitar') {
        this.ensembleRoles.set(id, hasOtherHarmonic ? '电声主奏' : '电吉他伴奏');
      } else if (id === 'dizi') {
        this.ensembleRoles.set(id, '竹笛领奏');
      } else if (id === 'horn') {
        this.ensembleRoles.set(id, hasHighLead ? '铜管和鸣' : '圆号领奏');
      } else if (id === 'drums') {
        this.ensembleRoles.set(id, '打击乐律动');
      } else {
        this.ensembleRoles.set(id, '合奏声部');
      }
    }

    if (!this.events.length) return;

    // Pair every audible note-on with its matching note-off, separating GM percussion (Ch 10) from melodic tracks
    const pendingByKey = new Map();
    const sharedPairs = [];
    const drumPairs = [];
    const customTrackPairsByInst = new Map();

    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.type !== 'on' && ev.type !== 'off') continue;
      const trackIdx = this._getEventTrackIndex(ev);
      if (!this.isTrackAudible(trackIdx)) continue;
      const cfg = this.trackConfigs.get(trackIdx);
      const customInst = cfg?.instrument || null;
      const isDrumEv = this._isEventDrum(ev);
      const ch = ev.channel ?? (isDrumEv ? 9 : 0);
      const pKey = `${trackIdx}:${ch}:${ev.note}`;

      if (ev.type === 'on') {
        const rec = {
          onIdx: i,
          offIdx: -1,
          startMs: ev.timeMs,
          endMs: ev.timeMs + 420,
          note: ev.note,
          vel: ev.vel ?? 0.8,
          trackIdx,
          hand: ev.hand || 'rh',
          isDrum: isDrumEv,
          customInst
        };
        let q = pendingByKey.get(pKey);
        if (!q) { q = []; pendingByKey.set(pKey, q); }
        q.push(rec);
        if (customInst) {
          let arr = customTrackPairsByInst.get(customInst);
          if (!arr) { arr = []; customTrackPairsByInst.set(customInst, arr); }
          arr.push(rec);
        } else if (isDrumEv) {
          drumPairs.push(rec);
        } else {
          sharedPairs.push(rec);
        }
      } else {
        const q = pendingByKey.get(pKey);
        const rec = q?.shift();
        if (rec) {
          rec.offIdx = i;
          rec.endMs = Math.max(rec.startMs + 45, ev.timeMs);
        }
      }
    }

    const pushPlan = (evIdx, entry) => {
      if (evIdx < 0) return;
      let list = this._ensemblePlan.get(evIdx);
      if (!list) { list = []; this._ensemblePlan.set(evIdx, list); }
      for (let k = 0; k < list.length; k++) {
        if (list[k].instId === entry.instId && list[k].note === entry.note) return;
      }
      list.push(entry);
    };

    const trackMetaMap = new Map(this.tracks.map(t => [t.index, t]));

    // 1) Explicit Track Mixer overrides keep exact per-track routing
    for (const [customInst, pairs] of customTrackPairsByInst.entries()) {
      if (this._isInstMonophonic(customInst)) {
        const res = this._planMonophonicNotes(pairs, customInst, trackMetaMap);
        for (const rec of res.accepted) {
          const effNote = rec.note + res.bestShift;
          pushPlan(rec.onIdx, { instId: customInst, note: effNote, velScale: 1.0 });
          if (rec.offIdx >= 0) pushPlan(rec.offIdx, { instId: customInst, note: effNote, velScale: 1.0 });
        }
      } else {
        for (const rec of pairs) {
          pushPlan(rec.onIdx, { instId: customInst, note: rec.note, velScale: 1.0 });
          if (rec.offIdx >= 0) pushPlan(rec.offIdx, { instId: customInst, note: rec.note, velScale: 1.0 });
        }
      }
    }

    if (!sharedPairs.length && !drumPairs.length) return;

    const totalShared = sharedPairs.length;
    const minActiveCount = Math.max(1, Math.floor(totalShared * 0.14));

    // 2) Distribute shared piece notes across all selected ensemble instruments
    for (const instId of ens) {
      if (this._isInstPercussion(instId)) {
        if (drumPairs.length > 0) {
          for (const rec of drumPairs) {
            const dNote = mapAnyMidiToDrumNote(rec.note);
            pushPlan(rec.onIdx, { instId, note: dNote, velScale: 0.96 });
            if (rec.offIdx >= 0) pushPlan(rec.offIdx, { instId, note: dNote, velScale: 0.96 });
          }
        } else if (!this.transcribed && sharedPairs.length > 0) {
          const grooveMap = this._buildSyntheticDrumGroove(sharedPairs);
          for (const [evIdx, hits] of grooveMap.entries()) {
            for (const h of hits) {
              pushPlan(evIdx, { instId, note: h.note, velScale: h.velScale * 0.86, noOff: true });
            }
          }
        }
        continue;
      }
      if (!sharedPairs.length) continue;

      if (this._isInstMonophonic(instId)) {
        // Monophonic wind/brass (Dizi / Horn): clean lead melody extraction + complementary sweet-spot octave
        const hornWarmSpot = (isSymphony && instId === 'horn' && hasHighLead)
          ? { min: 45, max: 72, center: 57, hardMin: 36, hardMax: 79 }
          : null;
        const res = this._planMonophonicNotes(sharedPairs, instId, trackMetaMap, hornWarmSpot);
        this._monoPlan.leadTrackByInst.set(instId, res.leadTrackIdx);
        this._monoPlan.octaveShiftByInst.set(instId, res.bestShift);
        const velScale = isSymphony ? (instId === 'horn' && hasHighLead ? 0.88 : 0.94) : 0.96;
        for (const rec of res.accepted) {
          const effNote = rec.note + res.bestShift;
          pushPlan(rec.onIdx, { instId, note: effNote, velScale });
          if (rec.offIdx >= 0) pushPlan(rec.offIdx, { instId, note: effNote, velScale });
        }
        continue;
      }

      let selected = sharedPairs;
      if (isSymphony) {
        if (instId === 'violin' && hasHarmonic) {
          const rhOnly = sharedPairs.filter(n => n.hand === 'rh' || n.note >= 60);
          if (rhOnly.length >= minActiveCount) selected = rhOnly;
        } else if (instId === 'harp' && hasPiano) {
          const upper = sharedPairs.filter(n => n.hand === 'rh' || n.note >= 48);
          if (upper.length >= minActiveCount) selected = upper;
        } else if (instId === 'guzheng' && hasPiano) {
          const midHi = sharedPairs.filter(n => n.hand === 'rh' || n.note >= 45);
          if (midHi.length >= minActiveCount) selected = midHi;
        } else if (instId === 'guitar' && hasOtherHarmonic) {
          const leadMid = sharedPairs.filter(n => n.hand === 'rh' || n.note >= 46);
          if (leadMid.length >= minActiveCount) selected = leadMid;
        }
      }

      for (const rec of selected) {
        let velScale = 1.0;
        if (isSymphony) {
          if (instId === 'piano') velScale = (rec.hand === 'rh' && hasAnyLead) ? 0.84 : 1.0;
          else if (instId === 'harp') velScale = hasPiano ? 0.90 : 0.96;
          else if (instId === 'guzheng') velScale = hasPiano ? 0.92 : 0.98;
          else if (instId === 'guitar') velScale = hasOtherHarmonic ? 0.88 : 0.96;
          else if (instId === 'violin') velScale = 0.96;
        }
        pushPlan(rec.onIdx, { instId, note: rec.note, velScale });
        if (rec.offIdx >= 0) pushPlan(rec.offIdx, { instId, note: rec.note, velScale });
      }
    }
  }

  /**
   * Whole-piece monophonic melody extraction planner for wind/brass instruments (Dizi / Horn)
   * plus Symphonic Multi-Instrument Orchestration planner when >= 2 instruments are active.
   */
  _rebuildMonophonicPlan() {
    this._resetMonoPlan();
    if (this.ensembleInsts.length > 1) {
      this._rebuildEnsemblePlan();
      return;
    }
    if (!this.events.length) return;

    // Solo mode: handle GM Ch 10 drum tracks cleanly & build monophonic / synthetic drum groove plans
    const pendingOns = new Map();
    const notesByMonoInst = new Map();
    const soloPrimaryInst = this.audio?.currentInst || this.inst || 'piano';
    const soloIsDrums = this._isInstPercussion(soloPrimaryInst);
    let hasNativeDrumEvents = false;
    const melodicForDrumSolo = [];

    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.type !== 'on' && ev.type !== 'off') continue;
      const trackIdx = this._getEventTrackIndex(ev);
      if (!this.isTrackAudible(trackIdx)) continue;
      const effInst = this._getEffectiveInst(ev);
      const isDrumEv = this._isEventDrum(ev);

      if (isDrumEv) {
        hasNativeDrumEvents = true;
        // Skip raw GM Channel 10 drum events when playing on a pitched solo instrument (unless explicitly routed)
        if (!this._isInstPercussion(effInst)) {
          this._monoPlan.skippedIdx.add(i);
          continue;
        }
      } else if (soloIsDrums && this._isInstPercussion(effInst) && ev.type === 'on') {
        melodicForDrumSolo.push({
          onIdx: i,
          offIdx: -1,
          startMs: ev.timeMs,
          note: ev.note,
          hand: ev.hand || 'rh'
        });
      }

      if (!this._isInstMonophonic(effInst)) continue;

      const pairKey = `${effInst}:${trackIdx}:${ev.note}`;
      if (ev.type === 'on') {
        const rec = {
          onIdx: i,
          offIdx: -1,
          startMs: ev.timeMs,
          endMs: ev.timeMs + 420,
          note: ev.note,
          vel: ev.vel ?? 0.8,
          trackIdx,
          hand: ev.hand || 'rh'
        };
        let q = pendingOns.get(pairKey);
        if (!q) { q = []; pendingOns.set(pairKey, q); }
        q.push(rec);
        let arr = notesByMonoInst.get(effInst);
        if (!arr) { arr = []; notesByMonoInst.set(effInst, arr); }
        arr.push(rec);
      } else {
        const q = pendingOns.get(pairKey);
        const rec = q?.shift();
        if (rec) {
          rec.offIdx = i;
          rec.endMs = Math.max(rec.startMs + 45, ev.timeMs);
        } else {
          this._monoPlan.skippedIdx.add(i);
        }
      }
    }

    const trackMetaMap = new Map(this.tracks.map(t => [t.index, t]));
    if (soloIsDrums && !hasNativeDrumEvents && melodicForDrumSolo.length > 0) {
      this._soloDrumPlan = this._buildSyntheticDrumGroove(melodicForDrumSolo);
      for (let i = 0; i < this.events.length; i++) {
        const ev = this.events[i];
        if ((ev.type === 'on' || ev.type === 'off') && this._isInstPercussion(this._getEffectiveInst(ev))) {
          if (ev.type === 'off' || !this._soloDrumPlan.has(i)) {
            this._monoPlan.skippedIdx.add(i);
          }
        }
      }
    } else if (soloIsDrums && hasNativeDrumEvents) {
      // Piece has native GM drum tracks: mute melodic tracks so solo Drums plays the pure drum stem
      for (let i = 0; i < this.events.length; i++) {
        const ev = this.events[i];
        if ((ev.type === 'on' || ev.type === 'off') && !this._isEventDrum(ev) && this._isInstPercussion(this._getEffectiveInst(ev))) {
          this._monoPlan.skippedIdx.add(i);
        }
      }
    }

    for (const [effInst, allNotes] of notesByMonoInst.entries()) {
      const res = this._planMonophonicNotes(allNotes, effInst, trackMetaMap);
      this._monoPlan.leadTrackByInst.set(effInst, res.leadTrackIdx);
      this._monoPlan.octaveShiftByInst.set(effInst, res.bestShift);
      for (const rec of res.skipped) {
        this._monoPlan.skippedIdx.add(rec.onIdx);
        if (rec.offIdx >= 0) this._monoPlan.skippedIdx.add(rec.offIdx);
      }
      if (res.bestShift !== 0) {
        for (const rec of res.accepted) {
          this._monoPlan.shiftByIdx.set(rec.onIdx, res.bestShift);
          if (rec.offIdx >= 0) this._monoPlan.shiftByIdx.set(rec.offIdx, res.bestShift);
        }
      }
    }
  }

  getMonophonicPlanSummary() {
    return {
      skippedCount: this._monoPlan.skippedIdx.size,
      leadTrackByInst: Object.fromEntries(this._monoPlan.leadTrackByInst),
      octaveShiftByInst: Object.fromEntries(this._monoPlan.octaveShiftByInst)
    };
  }

  _getEventEffectiveNote(ev, evIdx) {
    const shift = this._monoPlan.shiftByIdx.get(evIdx) || 0;
    return ev.note + shift;
  }

  // Decode only approaching attacks. Never extend the audio scheduling
  // horizon or delay the first note while waiting for the network.
  _warmPianoAhead(untilMs) {
    const limit = this.audio.isMobile ? 3 : 6;
    let count = 0;
    const end = Math.min(this.events.length, this.cursorIdx + 48);
    for (let i = this.cursorIdx; i < end && count < limit; i++) {
      const ev = this.events[i];
      if (ev.timeMs > untilMs) break;
      if (ev.type !== 'on' || !this.isTrackAudible(this._getEventTrackIndex(ev))) continue;
      if (this.ensembleInsts.length > 1) {
        const part = this._ensemblePlan.get(i)?.find(p => p.instId === 'piano');
        if (!part) continue;
        this.audio.warmPianoAttack(part.note, Math.max(.18, Math.min(1, (ev.vel ?? .8) * part.velScale)));
      } else {
        if (this._getEffectiveInst(ev) !== 'piano') continue;
        this.audio.warmPianoAttack(this._getEventEffectiveNote(ev, i), Math.max(.2, ev.vel ?? .8));
      }
      count++;
    }
  }

  _scheduleNoteOnEvent(ev, whenSec, delayMs, evIdx = -1, tickState = null) {
    const trackIdx = this._getEventTrackIndex(ev);
    if (!this.isTrackAudible(trackIdx)) return;
    const trackKey = this._trackVoiceKey(trackIdx);

    // Multi-Instrument Symphonic Ensemble path
    if (this.ensembleInsts.length > 1) {
      const entries = evIdx >= 0 ? this._ensemblePlan.get(evIdx) : null;
      if (!entries || !entries.length) return;

      let noteMap = this.activeTrackNotes.get(trackIdx);
      if (!noteMap) { noteMap = new Map(); this.activeTrackNotes.set(trackIdx, noteMap); }

      const timeBucket = Math.round((ev.timeMs || 0) / 18);
      for (let i = 0; i < entries.length; i++) {
        const { instId, note, velScale, noOff } = entries[i];
        if (tickState) {
          const dedupKey = `${instId}:${note}:${timeBucket}`;
          if (tickState.fired.has(dedupKey)) continue;
          if (tickState.count >= tickState.budget) continue;
          tickState.fired.add(dedupKey);
          tickState.count++;
        }
        const vel = Math.max(0.18, Math.min(1.0, (ev.vel ?? 0.8) * velScale));
        const showVisual = this.ensembleInsts.includes(instId);
        if (!noOff) {
          const aKey = this._activeNoteKey(instId, note);
          const existing = noteMap.get(aKey);
          noteMap.set(aKey, {
            count: (existing?.count || 0) + 1,
            instOverride: instId,
            note,
            showVisual,
            visualInst: instId
          });
        }

        this.audio.playNote(note, vel, {
          when: whenSec,
          instOverride: instId,
          trackKey,
          bend:ev.bend, speed:this.speed,
          guitarRole: instId === 'guitar' ? this._resolveGuitarRole(trackIdx) : null,
          respectSustain: true,
          isEnsemble: true
        });
        if (showVisual) {
          this._scheduleVisual(delayMs, () => this.onVisualNoteOn(note, vel, instId), trackIdx, instId);
        }
      }
      return;
    }

    // Solo / Track Mixer / Dual-Layer path
    const targetInst = this._resolveEventInst(ev);
    const visualInst = targetInst || this.audio.currentInst;
    const timeBucket = Math.round((ev.timeMs || 0) / 18);
    const soloDrumHits = (evIdx >= 0 && this._isInstPercussion(visualInst)) ? this._soloDrumPlan.get(evIdx) : null;
    if (soloDrumHits && soloDrumHits.length > 0) {
      for (const hit of soloDrumHits) {
        if (tickState) {
          const dedupKey = `${visualInst}:${hit.note}:${timeBucket}`;
          if (tickState.fired.has(dedupKey)) continue;
          if (tickState.count >= tickState.budget) continue;
          tickState.fired.add(dedupKey);
          tickState.count++;
        }
        const vel = Math.max(0.22, Math.min(1.0, (ev.vel ?? 0.8) * hit.velScale));
        this.audio.playNote(hit.note, vel, { when: whenSec, instOverride: targetInst, trackKey, respectSustain: false });
        this._scheduleVisual(delayMs, () => this.onVisualNoteOn(hit.note, vel, visualInst), trackIdx, visualInst);
      }
      return;
    }

    const rawNote = evIdx >= 0 ? this._getEventEffectiveNote(ev, evIdx) : ev.note;
    const note = this._isInstPercussion(visualInst) ? mapAnyMidiToDrumNote(rawNote) : rawNote;
    if (tickState) {
      const dedupKey = `${visualInst}:${note}:${timeBucket}`;
      if (tickState.fired.has(dedupKey)) return;
      if (tickState.count >= tickState.budget) return;
      tickState.fired.add(dedupKey);
      tickState.count++;
    }
    const vel = Math.max(0.20, ev.vel);
    const showVisual = !targetInst || targetInst === this.audio.currentInst;
    const aKey = this._activeNoteKey(targetInst || 'primary', note);

    let noteMap = this.activeTrackNotes.get(trackIdx);
    if (!noteMap) { noteMap = new Map(); this.activeTrackNotes.set(trackIdx, noteMap); }
    const existing = noteMap.get(aKey);
    noteMap.set(aKey, {
      count: (existing?.count || 0) + 1,
      instOverride: targetInst,
      note,
      showVisual,
      visualInst
    });

    const guitarRole = visualInst === 'guitar' ? this._resolveGuitarRole(trackIdx) : null;
    this.audio.playNote(note, vel, {
      when: whenSec,
      instOverride: targetInst,
      trackKey,
      bend:ev.bend, speed:this.speed,
      guitarRole,
      pan: guitarRole === 'lead' && !this.isTrackAudible(this.tracks[1].index) ? 0 : null,
      respectSustain: true
    });
    if (showVisual) {
      this._scheduleVisual(delayMs, () => this.onVisualNoteOn(note, vel, visualInst), trackIdx, visualInst, false);
    }
  }

  _scheduleNoteOffEvent(ev, whenSec, delayMs, evIdx = -1) {
    const trackIdx = this._getEventTrackIndex(ev);
    if (!this.isTrackAudible(trackIdx)) return;
    const trackKey = this._trackVoiceKey(trackIdx);

    // Multi-Instrument Symphonic Ensemble path
    if (this.ensembleInsts.length > 1) {
      const entries = evIdx >= 0 ? this._ensemblePlan.get(evIdx) : null;
      if (!entries || !entries.length) return;

      for (let i = 0; i < entries.length; i++) {
        const { instId, note } = entries[i];
        const showVisual = this.ensembleInsts.includes(instId);
        const aKey = this._activeNoteKey(instId, note);

        this.audio.releaseNote(note, {
          when: whenSec,
          instOverride: instId,
          trackKey,
          respectSustain: true
        });
        this._scheduleVisual(delayMs, () => {
          const noteMap = this.activeTrackNotes.get(trackIdx);
          const existing = noteMap?.get(aKey);
          if (existing) {
            if (existing.count <= 1) noteMap.delete(aKey);
            else existing.count--;
            if (noteMap.size === 0) this.activeTrackNotes.delete(trackIdx);
            if (showVisual && !this._isNoteVisuallyHeldByOtherTrack(trackIdx, note, instId)) {
              this.onVisualNoteOff(note, instId);
            }
          }
        }, trackIdx, instId, true);
      }
      return;
    }

    // Solo / Track Mixer / Dual-Layer path
    const targetInst = this._resolveEventInst(ev);
    const visualInst = targetInst || this.audio.currentInst;
    const rawNote = evIdx >= 0 ? this._getEventEffectiveNote(ev, evIdx) : ev.note;
    const note = this._isInstPercussion(visualInst) ? mapAnyMidiToDrumNote(rawNote) : rawNote;
    const showVisual = !targetInst || targetInst === this.audio.currentInst;
    const aKey = this._activeNoteKey(targetInst || 'primary', note);

    this.audio.releaseNote(note, {
      when: whenSec,
      instOverride: targetInst,
      trackKey,
      respectSustain: true
    });
    this._scheduleVisual(delayMs, () => {
      const noteMap = this.activeTrackNotes.get(trackIdx);
      const existing = noteMap?.get(aKey);
      if (existing) {
        if (existing.count <= 1) noteMap.delete(aKey);
        else existing.count--;
        if (noteMap.size === 0) this.activeTrackNotes.delete(trackIdx);
        if (showVisual && !this._isNoteVisuallyHeldByOtherTrack(trackIdx, note, visualInst)) {
          this.onVisualNoteOff(note, visualInst);
        }
      }
    }, trackIdx, visualInst, true);
  }

  handleUserPracticeInput(midi, visibleKeysChecker) {
    if(this.practice.timed && this.isPlaying) {
      const result=this._timedInput(midi,visibleKeysChecker);
      this.onPracticeUpdate();
      return result;
    }
    if (!this.practice.waitMode || !this.practice.waiting) return null;
    let matched = null;
    if (this.practice.pendingNotes.has(midi)) {
      matched = midi;
    } else {
      const pc = ((midi % 12) + 12) % 12;
      for (const target of this.practice.pendingNotes) {
        const hasVisibleKey = visibleKeysChecker ? visibleKeysChecker(target) : true;
        if (!hasVisibleKey && ((target % 12) + 12) % 12 === pc) {
          matched = target;
          break;
        }
      }
    }

    if (matched !== null) {
      this.practice.pendingNotes.delete(matched);
      this.practice.hits++;
      this.practice.combo++;
      if (this.practice.combo > this.practice.maxCombo) this.practice.maxCombo = this.practice.combo;
      this.practice.lastFeedback = 'hit';
      if (this.practice.pendingNotes.size === 0) {
        this.practice.waiting = false;
        this._reanchorNow(this.basePlayheadMs);
      }
      this.onPracticeUpdate();
      return 'hit';
    }

    // Wrong note feedback
    this._markMistake(this.practice.pendingNotes.values().next().value,this.basePlayheadMs);
    this.practice.lastFeedback = 'miss';
    this.onPracticeUpdate();
    return 'miss';
  }

  suggestHardestLoopWindow() {
    const misses = this.practice.missTimestamps;
    if (!misses.length) return null;
    let bestStart = misses[0];
    let bestCount = 0;
    // Seeking and A-B loops put timestamps out of order. Slide over a sorted
    // copy and preserve the original first-attempt tie break.
    const sorted = [...misses].sort((a, b) => a - b);
    const counts = new Map();
    let left = 0, right = 0;
    for (const t of sorted) {
      while (sorted[left] < t - 1000) left++;
      while (right < sorted.length && sorted[right] <= t + 5000) right++;
      counts.set(t, right - left);
    }
    for (const t of misses) {
      const c = counts.get(t);
      if (c > bestCount) { bestCount = c; bestStart = t; }
    }
    return {
      a: Math.max(0, bestStart - 1200),
      b: Math.min(this.durationMs - 100, bestStart + 5200)
    };
  }

  _tickLookahead() {
    if (this.vocal) this._syncVocal();
    if (!this.isPlaying || this.practice.waiting) return;
    const ctx = this.audio.audioCtx;
    if (!ctx || ctx.state !== 'running') {
      // Preserve progress across suspended/interrupted AudioContext without snapping back to old anchor
      this.basePlayheadMs = Math.max(this.basePlayheadMs, this._lastKnownPlayheadMs || 0);
      this.baseAudioSec = ctx ? ctx.currentTime : 0;
      return;
    }

    const nowSec = ctx.currentTime;
    const curMs = this.playheadMs;
    this._lastKnownPlayheadMs = curMs;

    // A-B phrase loop wrap
    const hasLoop = this.loopA !== null && this.loopB !== null;
    if (hasLoop && curMs >= this.loopB) {
      this.seek(this.loopA);
      return;
    }

    // Lookahead window in song milliseconds (clamped strictly before loopB to prevent phantom overshoot attacks!)
    this._advanceTimed(curMs);
    const lookaheadSongMs = (this.practice.waitMode ? 18 : 75) * this.speed;
    const horizonMs = hasLoop
      ? Math.min(this.durationMs, curMs + lookaheadSongMs, this.loopB - 0.5)
      : Math.min(this.durationMs, curMs + lookaheadSongMs);
    const staleThresholdMs = 120 * this.speed;
    const tickState = {
      count: 0,
      budget: this.ensembleInsts.length > 1 ? Math.max(32, this.ensembleInsts.length * 10) : 36,
      fired: new Set()
    };

    while (this.cursorIdx < this.events.length && this.events[this.cursorIdx].timeMs <= horizonMs) {
      const evIdx = this.cursorIdx++;
      const ev = this.events[evIdx];
      const lagMs = curMs - ev.timeMs;
      const deltaSongMs = Math.max(0, ev.timeMs - curMs);
      const delayRealSec = deltaSongMs / (1000 * this.speed);
      const whenSec = nowSec + delayRealSec;
      const delayMs = delayRealSec * 1000;

      if (ev.type === 'on') {
        // After a tab-switch / GC pause / model-load hitch, drop stale past note-ons instead of firing a 200-voice burst in 1 audio quantum
        if (!this.practice.waitMode && lagMs > staleThresholdMs) continue;
        const trackIdx = this._getEventTrackIndex(ev);
        if (!this.isTrackAudible(trackIdx)) continue;
        if (this._monoPlan.skippedIdx.has(evIdx)) continue;
        if (this.practice.timed && this._practiceEvent(ev)) continue;
        if (this._shouldWaitForEvent(ev)) {
          this._collectWaitTargetNotes(ev, evIdx).forEach(n => this.practice.pendingNotes.add(n));
          while (
            this.cursorIdx < this.events.length &&
            this.events[this.cursorIdx].timeMs <= ev.timeMs + 35
          ) {
            const nxtIdx = this.cursorIdx;
            const nxt = this.events[nxtIdx];
            if (nxt.type === 'on') {
              this.cursorIdx++;
              const nxtTrackIdx = this._getEventTrackIndex(nxt);
              if (!this.isTrackAudible(nxtTrackIdx)) continue;
              if (this._monoPlan.skippedIdx.has(nxtIdx)) continue;
              if (this._shouldWaitForEvent(nxt)) {
                this._collectWaitTargetNotes(nxt, nxtIdx).forEach(n => this.practice.pendingNotes.add(n));
              } else {
                // Auto-play the accompaniment hand seamlessly!
                this._scheduleNoteOnEvent(nxt, whenSec, delayMs, nxtIdx, tickState);
              }
            } else if (nxt.type === 'off') {
              this.cursorIdx++;
              if (this._monoPlan.skippedIdx.has(nxtIdx)) continue;
              this._scheduleNoteOffEvent(nxt, whenSec, delayMs, nxtIdx);
            } else if (nxt.type === 'sustain') {
              this.cursorIdx++;
              if (this._hasAnyPolyphonicAudibleTarget()) {
                this.audio.setSustain(nxt.on, whenSec, nxt.value);
                this._scheduleVisual(delayMs, () => this.onSustain(nxt.on), null, null, true);
              }
            } else {
              break;
            }
          }
          this.practice.waiting = true;
          this._syncVocal();
          this.basePlayheadMs = ev.timeMs;
          this.baseAudioSec = nowSec;
          this.onPracticeUpdate();
          break;
        } else {
          this._scheduleNoteOnEvent(ev, whenSec, delayMs, evIdx, tickState);
        }
      } else if (ev.type === 'off') {
        if (this._monoPlan.skippedIdx.has(evIdx)) continue;
        this._scheduleNoteOffEvent(ev, whenSec, delayMs, evIdx);
      } else if (ev.type === 'sustain') {
        // Schedule audio sustain on the exact lookahead Web Audio clock; skip on pure monophonic wind/brass playback
        if (this._hasAnyPolyphonicAudibleTarget()) {
          this.audio.setSustain(ev.on, whenSec, ev.value);
          this._scheduleVisual(delayMs, () => this.onSustain(ev.on), null, null, true);
        }
      }
    }

    if (!this.practice.waitMode && this.audio.warmPianoAttack && nowSec >= (this._nextWarmSec ?? 0)) {
      this._nextWarmSec = nowSec + .1;
      this._warmPianoAhead(Math.min(curMs + 450 * this.speed, hasLoop ? this.loopB - .5 : this.durationMs));
    }

    if (!hasLoop && this.cursorIdx >= this.events.length && curMs >= this.durationMs - 10) {
      this._advanceTimed(Infinity);
      const timed=this.practice.timed;
      const hadPractice = (timed || this.practice.waitMode) && (this.practice.hits + this.practice.misses > 0);
      const summary = hadPractice ? {
        title: this.title,
        hits: this.practice.hits,
        misses: this.practice.misses,
        maxCombo: this.practice.maxCombo,
        wrong:{...this.practice.wrong},
        rhythm:timed ? Math.round(timed.good*100/timed.targets.length) : null,
        accuracy: Math.round((this.practice.hits / Math.max(1, this.practice.hits + this.practice.misses)) * 100),
        suggestedLoop: this.suggestHardestLoopWindow()
      } : null;
      this.stop(false);
      if (summary) {this.resetPracticeStats();this.onPracticeComplete(summary);}
      else this.onPieceEnded();
    }
  }

  dispose() {
    this.stop(true);
  }
}
