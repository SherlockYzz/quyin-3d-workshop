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

export class MidiPlaybackClock {
  constructor(audioEngine, {
    onVisualNoteOn,
    onVisualNoteOff,
    onSustain,
    onStateChange,
    onPracticeUpdate,
    onPracticeComplete,
    onStopCleanup
  } = {}) {
    this.audio = audioEngine;
    this.onVisualNoteOn = onVisualNoteOn || (() => {});
    this.onVisualNoteOff = onVisualNoteOff || (() => {});
    this.onSustain = onSustain || (() => {});
    this.onStateChange = onStateChange || (() => {});
    this.onPracticeUpdate = onPracticeUpdate || (() => {});
    this.onPracticeComplete = onPracticeComplete || (() => {});
    this.onStopCleanup = onStopCleanup || (() => {});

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
    this.loopA = null;
    this.loopB = null;

    // Web Audio lookahead clock anchor
    this.basePlayheadMs = 0;
    this.baseAudioSec = 0;
    this.cursorIdx = 0;
    this.schedulerId = null;
    this.pendingTimers = new Set(); // Set<{ tid, trackIndex }>

    // Multi-Track Chamber Ensemble & F4 Per-Track Mixer state
    this.ensembleAccompInst = 'none';
    this.trackConfigs = new Map();     // Map<trackIndex, { trackIndex, muted, solo, instrument }>
    this.activeTrackNotes = new Map(); // Map<trackIndex, Map<note, { count, instOverride, showVisual }>>
    this._lastMonoOn = new Map();      // Map<instId, { timeMs, note }> for 25ms monophonic top-note melody filtering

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
    this.baseAudioSec = this.audio.audioCtx ? this.audio.audioCtx.currentTime : 0;
  }

  _clearPendingVisualTimers(trackIndex = null) {
    for (const rec of [...this.pendingTimers]) {
      if (trackIndex === null || rec.trackIndex === trackIndex) {
        clearTimeout(rec.tid);
        this.pendingTimers.delete(rec);
      }
    }
  }

  _scheduleVisual(delayMs, fn, trackIndex = null) {
    if (delayMs <= 4) {
      if (trackIndex === null || this.isTrackAudible(trackIndex)) fn();
      return;
    }
    const rec = { tid: null, trackIndex };
    rec.tid = setTimeout(() => {
      this.pendingTimers.delete(rec);
      if (!this.isPlaying) return;
      if (trackIndex !== null && !this.isTrackAudible(trackIndex)) return;
      fn();
    }, delayMs);
    this.pendingTimers.add(rec);
  }

  _trackVoiceKey(trackIndex) {
    return `midi_${trackIndex}`;
  }

  _isNoteVisuallyHeldByOtherTrack(excludeTrackIndex, note) {
    for (const [tIdx, noteMap] of this.activeTrackNotes.entries()) {
      if (tIdx === excludeTrackIndex || !this.isTrackAudible(tIdx)) continue;
      const info = noteMap.get(note);
      if (info && info.showVisual && info.count > 0) return true;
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
      for (const [note, info] of noteMap.entries()) {
        if (typeof this.audio.releaseTrackVoices !== 'function') {
          this.audio.releaseNote(note, { instOverride: info.instOverride, trackKey: this._trackVoiceKey(idx), force: true, fast: true });
        }
        if (info.showVisual && (forceVisualOff || !this._isNoteVisuallyHeldByOtherTrack(idx, note))) {
          this.onVisualNoteOff(note);
        }
      }
      this.activeTrackNotes.delete(idx);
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

  _initDefaultTrackConfigs() {
    this.trackConfigs.clear();
    for (const t of this.tracks) {
      this.trackConfigs.set(t.index, {
        trackIndex: t.index,
        muted: false,
        solo: false,
        instrument: null
      });
    }
  }

  getTracks() {
    return this.tracks.map(t => ({ ...t }));
  }

  isTrackAudible(trackIndex) {
    const idx = Number(trackIndex);
    let hasAnySolo = false;
    this.trackConfigs.forEach(cfg => { if (cfg.solo) hasAnySolo = true; });
    const cfg = this.trackConfigs.get(idx);
    if (!cfg) return !hasAnySolo;
    if (cfg.muted) return false;
    if (hasAnySolo) return !!cfg.solo;
    return true;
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

    // Immediately silence any newly muted/non-soloed tracks or old-instrument voices mid-playback
    const instChanged = prevInst !== cfg.instrument;
    knownIndices.forEach(k => {
      const wasAudible = prevAudible.get(k) ?? true;
      const nowAudible = this.isTrackAudible(k);
      if ((wasAudible && !nowAudible) || (k === idx && instChanged)) {
        this._releaseTrackVoices(k);
      }
    });

    this._lastMonoOn.clear();
    this.onStateChange();
    return this.getTrackConfig(idx);
  }

  resetTrackConfigs() {
    if (this.isPlaying || this.activeTrackNotes.size > 0) {
      this._releaseAllTrackVoices();
    }
    this._initDefaultTrackConfigs();
    this._lastMonoOn.clear();
    this.onStateChange();
  }

  load(rawEvents, { key = null, title = '', inst = 'piano', autoPedal = true, voiceBal = true, autoPlay = true, tracks = null } = {}) {
    this.stop(false);
    this.activeKey = key;
    this.title = title;
    this.rawEvents = rawEvents || [];
    this.inst = inst;
    this.tracksMeta = Array.isArray(tracks) ? tracks : null;

    const prep = prepareMidiPerformance(this.rawEvents, inst, { autoPedal, voiceBal, tracksMeta: this.tracksMeta });
    this.events = prep.events;
    this.notesSpan = prep.spans;
    this.tracks = prep.tracks || [];
    this.maxNoteDurMs = prep.maxNoteDurMs;
    this.durationMs = prep.durationMs;
    this.hasNativePedal = prep.hasNativePedal;
    this._initDefaultTrackConfigs();

    this.basePlayheadMs = 0;
    this.cursorIdx = 0;
    this.loopA = null;
    this.loopB = null;
    this._lastMonoOn.clear();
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
    const prep = prepareMidiPerformance(this.rawEvents, inst, { autoPedal, voiceBal, tracksMeta: this.tracksMeta });
    this.events = prep.events;
    this.notesSpan = prep.spans;
    this.tracks = prep.tracks || [];
    this.maxNoteDurMs = prep.maxNoteDurMs;
    this.durationMs = prep.durationMs;
    this.hasNativePedal = prep.hasNativePedal;
    for (const t of this.tracks) {
      if (!this.trackConfigs.has(t.index)) {
        this.trackConfigs.set(t.index, { trackIndex: t.index, muted: false, solo: false, instrument: null });
      }
    }
    this.seek(curMs);
    if (wasPlaying && !this.isPlaying) this.play();
    return prep;
  }

  /**
   * Flush lookahead timers, active track notes, and monophonic cluster state when switching
   * between any two instruments mid-playback (including non-piano -> non-piano like Violin -> Dizi).
   */
  syncInstrumentSwitch(nextInst) {
    if (!nextInst || nextInst === this.inst) return;
    const curMs = this.playheadMs;
    this.inst = nextInst;
    this._clearPendingVisualTimers();
    this._lastMonoOn.clear();
    this._releaseAllTrackVoices();
    if (this.events.length > 0) {
      this._reanchorNow(curMs);
    }
  }

  play() {
    if (!this.events.length) return;
    this.audio.unlock();
    if (this.basePlayheadMs >= this.durationMs - 100) this.seek(0);
    this.isPlaying = true;
    this._reanchorNow(this.basePlayheadMs);
    if (!this.schedulerId) {
      this.schedulerId = setInterval(() => this._tickLookahead(), 25);
    }
    this._tickLookahead();
    this.onStateChange();
  }

  pause() {
    if (!this.isPlaying) return;
    this._reanchorNow(this.playheadMs);
    this.isPlaying = false;
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    this._clearPendingVisualTimers();
    this._lastMonoOn.clear();
    this._releaseAllTrackVoices();
    this.onStopCleanup();
    this.onStateChange();
  }

  stop(clearSpans = false) {
    this.isPlaying = false;
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    this._clearPendingVisualTimers();
    this._lastMonoOn.clear();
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
    }
    this.onPracticeUpdate();
    this.onStateChange();
  }

  seek(targetMs) {
    const wasPlaying = this.isPlaying;
    this._clearPendingVisualTimers();
    this._lastMonoOn.clear();
    this._releaseAllTrackVoices();
    this.onStopCleanup();
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();

    const clamped = Math.max(0, Math.min(this.durationMs, targetMs));
    this._reanchorNow(clamped);

    let idx = 0;
    let lastSustain = false;
    while (idx < this.events.length && this.events[idx].timeMs < clamped) {
      if (this.events[idx].type === 'sustain') lastSustain = this.events[idx].on;
      idx++;
    }
    this.cursorIdx = idx;
    if (wasPlaying && lastSustain && this._hasAnyPolyphonicAudibleTarget()) {
      this.audio.setSustain(true);
      this.onSustain(true);
    }
    this.onPracticeUpdate();
    this.onStateChange();
  }

  setSpeed(nextSpeed) {
    const curMs = this.playheadMs;
    this.speed = Math.max(0.5, Math.min(1.5, nextSpeed));
    this._reanchorNow(curMs);
  }

  setEnsembleAccomp(inst) {
    this.ensembleAccompInst = inst || 'none';
    this._lastMonoOn.clear();
    if (this.ensembleAccompInst !== 'none') {
      this.audio.loadInstrumentSamples(this.ensembleAccompInst);
    }
  }

  setWaitMode(enabled) {
    this.practice.waitMode = !!enabled;
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();
    this.resetPracticeStats();
    this._reanchorNow(this.basePlayheadMs);
    this.onPracticeUpdate();
  }

  setPracticeHandMode(mode) {
    this.practice.handMode = ['rh', 'lh', 'both'].includes(mode) ? mode : 'rh';
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();
    this._reanchorNow(this.basePlayheadMs);
    this.onPracticeUpdate();
  }

  resetPracticeStats() {
    this.practice.combo = 0;
    this.practice.maxCombo = 0;
    this.practice.hits = 0;
    this.practice.misses = 0;
    this.practice.missTimestamps = [];
    this.practice.lastFeedback = '';
  }

  _shouldWaitForEvent(ev) {
    if (!this.practice.waitMode || ev.type !== 'on') return false;
    if (this.practice.handMode === 'both') return true;
    return ev.hand === this.practice.handMode;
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
    if (this.ensembleAccompInst !== 'none' && this.ensembleAccompInst !== this.audio.currentInst && ev.hand === 'lh') {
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

  _hasAnyPolyphonicAudibleTarget() {
    const primaryInst = this.audio?.currentInst || this.inst || 'piano';
    if (!this._isInstMonophonic(primaryInst)) return true;
    if (this.ensembleAccompInst !== 'none' && !this._isInstMonophonic(this.ensembleAccompInst)) {
      return true;
    }
    for (const [tIdx, cfg] of this.trackConfigs.entries()) {
      if (this.isTrackAudible(tIdx) && cfg.instrument && !this._isInstMonophonic(cfg.instrument)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Top-line melody extraction for monophonic wind/brass instruments (Dizi / Horn):
   * within a 25ms onset cluster targeting the same monophonic instrument, only the highest
   * melody note plays; lower simultaneous chord/accompaniment notes are cleanly skipped.
   * Tracks explicitly routed to a polyphonic instrument (Piano/Harp/Guzheng) are untouched.
   */
  _shouldSkipMonophonicNoteOn(ev, nextCursorIdx) {
    const effInst = this._getEffectiveInst(ev);
    if (!this._isInstMonophonic(effInst)) return false;

    const MONO_CLUSTER_MS = 25;
    const last = this._lastMonoOn.get(effInst);
    if (last && (ev.timeMs - last.timeMs) <= MONO_CLUSTER_MS && ev.note <= last.note) {
      return true;
    }

    for (let j = nextCursorIdx; j < this.events.length; j++) {
      const cand = this.events[j];
      if (cand.timeMs > ev.timeMs + MONO_CLUSTER_MS) break;
      if (cand.type !== 'on') continue;
      if (!this.isTrackAudible(this._getEventTrackIndex(cand))) continue;
      if (this._getEffectiveInst(cand) !== effInst) continue;
      if (cand.note > ev.note) return true;
    }

    this._lastMonoOn.set(effInst, { timeMs: ev.timeMs, note: ev.note });
    return false;
  }

  _scheduleNoteOnEvent(ev, whenSec, delayMs) {
    const trackIdx = this._getEventTrackIndex(ev);
    if (!this.isTrackAudible(trackIdx)) return;
    const targetInst = this._resolveEventInst(ev);
    const vel = Math.max(0.20, ev.vel);
    const showVisual = !targetInst || targetInst === this.audio.currentInst;
    const trackKey = this._trackVoiceKey(trackIdx);

    let noteMap = this.activeTrackNotes.get(trackIdx);
    if (!noteMap) { noteMap = new Map(); this.activeTrackNotes.set(trackIdx, noteMap); }
    const existing = noteMap.get(ev.note);
    noteMap.set(ev.note, {
      count: (existing?.count || 0) + 1,
      instOverride: targetInst,
      showVisual
    });

    this.audio.playNote(ev.note, vel, {
      when: whenSec,
      instOverride: targetInst,
      trackKey,
      respectSustain: true
    });
    if (showVisual) {
      this._scheduleVisual(delayMs, () => this.onVisualNoteOn(ev.note, vel), trackIdx);
    }
  }

  _scheduleNoteOffEvent(ev, whenSec, delayMs) {
    const trackIdx = this._getEventTrackIndex(ev);
    if (!this.isTrackAudible(trackIdx)) return;
    const targetInst = this._resolveEventInst(ev);
    const showVisual = !targetInst || targetInst === this.audio.currentInst;
    const trackKey = this._trackVoiceKey(trackIdx);

    this.audio.releaseNote(ev.note, {
      when: whenSec,
      instOverride: targetInst,
      trackKey,
      respectSustain: true
    });
    this._scheduleVisual(delayMs, () => {
      const noteMap = this.activeTrackNotes.get(trackIdx);
      const existing = noteMap?.get(ev.note);
      if (existing) {
        if (existing.count <= 1) noteMap.delete(ev.note);
        else existing.count--;
        if (noteMap.size === 0) this.activeTrackNotes.delete(trackIdx);
        if (showVisual && !this._isNoteVisuallyHeldByOtherTrack(trackIdx, ev.note)) {
          this.onVisualNoteOff(ev.note);
        }
      }
    }, trackIdx);
  }

  handleUserPracticeInput(midi, visibleKeysChecker) {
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
    this.practice.misses++;
    this.practice.combo = 0;
    this.practice.missTimestamps.push(this.basePlayheadMs);
    this.practice.lastFeedback = 'miss';
    this.onPracticeUpdate();
    return 'miss';
  }

  suggestHardestLoopWindow() {
    const misses = this.practice.missTimestamps;
    if (!misses.length) return null;
    let bestStart = misses[0];
    let bestCount = 0;
    for (const t of misses) {
      const c = misses.filter(x => x >= t - 1000 && x <= t + 5000).length;
      if (c > bestCount) { bestCount = c; bestStart = t; }
    }
    return {
      a: Math.max(0, bestStart - 1200),
      b: Math.min(this.durationMs - 100, bestStart + 5200)
    };
  }

  _tickLookahead() {
    if (!this.isPlaying || this.practice.waiting) return;
    const ctx = this.audio.audioCtx;
    if (!ctx || ctx.state !== 'running') {
      // Wait for AudioContext resume without dropping anchor
      this.baseAudioSec = ctx ? ctx.currentTime : 0;
      return;
    }

    const nowSec = ctx.currentTime;
    const curMs = this.playheadMs;

    // A-B phrase loop wrap
    if (this.loopA !== null && this.loopB !== null && curMs >= this.loopB) {
      this.seek(this.loopA);
      return;
    }

    // Lookahead window in song milliseconds (smaller in Wait Mode for tight pause accuracy)
    const lookaheadSongMs = (this.practice.waitMode ? 18 : 75) * this.speed;
    const horizonMs = Math.min(this.durationMs, curMs + lookaheadSongMs);

    while (this.cursorIdx < this.events.length && this.events[this.cursorIdx].timeMs <= horizonMs) {
      const ev = this.events[this.cursorIdx++];
      const deltaSongMs = Math.max(0, ev.timeMs - curMs);
      const delayRealSec = deltaSongMs / (1000 * this.speed);
      const whenSec = nowSec + delayRealSec;
      const delayMs = delayRealSec * 1000;

      if (ev.type === 'on') {
        const trackIdx = this._getEventTrackIndex(ev);
        if (!this.isTrackAudible(trackIdx)) continue;
        if (this._shouldSkipMonophonicNoteOn(ev, this.cursorIdx)) continue;
        if (this._shouldWaitForEvent(ev)) {
          this.practice.pendingNotes.add(ev.note);
          while (
            this.cursorIdx < this.events.length &&
            this.events[this.cursorIdx].timeMs <= ev.timeMs + 35
          ) {
            const nxt = this.events[this.cursorIdx];
            if (nxt.type === 'on') {
              this.cursorIdx++;
              const nxtTrackIdx = this._getEventTrackIndex(nxt);
              if (!this.isTrackAudible(nxtTrackIdx)) continue;
              if (this._shouldSkipMonophonicNoteOn(nxt, this.cursorIdx)) continue;
              if (this._shouldWaitForEvent(nxt)) {
                this.practice.pendingNotes.add(nxt.note);
              } else {
                // Auto-play the accompaniment hand seamlessly!
                this._scheduleNoteOnEvent(nxt, whenSec, delayMs);
              }
            } else if (nxt.type === 'off') {
              this.cursorIdx++;
              this._scheduleNoteOffEvent(nxt, whenSec, delayMs);
            } else if (nxt.type === 'sustain') {
              this.cursorIdx++;
              if (this._hasAnyPolyphonicAudibleTarget()) {
                this.audio.setSustain(nxt.on, whenSec);
                this._scheduleVisual(delayMs, () => this.onSustain(nxt.on));
              }
            } else {
              break;
            }
          }
          this.practice.waiting = true;
          this.basePlayheadMs = ev.timeMs;
          this.baseAudioSec = nowSec;
          this.onPracticeUpdate();
          break;
        } else {
          this._scheduleNoteOnEvent(ev, whenSec, delayMs);
        }
      } else if (ev.type === 'off') {
        this._scheduleNoteOffEvent(ev, whenSec, delayMs);
      } else if (ev.type === 'sustain') {
        // Schedule audio sustain on the exact lookahead Web Audio clock; skip on pure monophonic wind/brass playback
        if (this._hasAnyPolyphonicAudibleTarget()) {
          this.audio.setSustain(ev.on, whenSec);
          this._scheduleVisual(delayMs, () => this.onSustain(ev.on));
        }
      }
    }

    if (this.cursorIdx >= this.events.length && curMs >= this.durationMs - 10) {
      const hadPractice = this.practice.waitMode && (this.practice.hits + this.practice.misses > 0);
      const summary = hadPractice ? {
        title: this.title,
        hits: this.practice.hits,
        misses: this.practice.misses,
        maxCombo: this.practice.maxCombo,
        accuracy: Math.round((this.practice.hits / Math.max(1, this.practice.hits + this.practice.misses)) * 100),
        suggestedLoop: this.suggestHardestLoopWindow()
      } : null;
      this.stop(false);
      if (summary) this.onPracticeComplete(summary);
    }
  }

  dispose() {
    this.stop(true);
  }
}
