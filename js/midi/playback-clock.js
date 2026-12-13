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
    this._monoPlan = {
      skippedIdx: new Set(),           // Event indices skipped by lead-track isolation / voice-continuity filter
      shiftByIdx: new Map(),           // Whole-piece consistent octave shift (in semitones) per event index
      leadTrackByInst: new Map(),      // Isolated lead track index per monophonic instrument
      octaveShiftByInst: new Map()     // Applied whole-piece octave shift per monophonic instrument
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
    this._rebuildMonophonicPlan();
    this.seek(curMs);
    if (wasPlaying && !this.isPlaying) this.play();
    return prep;
  }

  /**
   * Flush lookahead timers, active track notes, and monophonic melody plan when switching
   * between any two instruments mid-playback (including non-piano -> non-piano like Violin -> Dizi).
   */
  syncInstrumentSwitch(nextInst) {
    if (!nextInst || nextInst === this.inst) return;
    const curMs = this.playheadMs;
    this.inst = nextInst;
    this._clearPendingVisualTimers();
    this._releaseAllTrackVoices();
    this._rebuildMonophonicPlan();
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
    this._releaseAllTrackVoices();
    this.onStopCleanup();
    this.onStateChange();
  }

  stop(clearSpans = false) {
    this.isPlaying = false;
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
      this._resetMonoPlan();
    }
    this.onPracticeUpdate();
    this.onStateChange();
  }

  seek(targetMs) {
    const wasPlaying = this.isPlaying;
    this._clearPendingVisualTimers();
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
    if (this.ensembleAccompInst !== 'none') {
      this.audio.loadInstrumentSamples(this.ensembleAccompInst);
    }
    this._rebuildMonophonicPlan();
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

  _resetMonoPlan() {
    this._monoPlan.skippedIdx.clear();
    this._monoPlan.shiftByIdx.clear();
    this._monoPlan.leadTrackByInst.clear();
    this._monoPlan.octaveShiftByInst.clear();
  }

  /**
   * Whole-piece monophonic melody extraction planner for wind/brass instruments (Dizi / Horn):
   * 1) Lead Track Isolation: on multi-track pieces targeting the same monophonic instrument,
   *    isolates the single true lead/melody track so left-hand accompaniment never leaks into breath gaps.
   *    (Tracks explicitly routed to polyphonic instruments via Track Mixer / Ensemble Accomp remain untouched.)
   * 2) Skyline + Voice-Continuity & Breath-Gap Filter: collapses <=35ms chords to top note,
   *    suppresses inner-voice & breath-gap accompaniment plunges, and prevents <45ms double-switches.
   * 3) Whole-Piece Consistent Octave Normalization: computes one constant octave offset per piece
   *    into the instrument's sweet spot (Dizi G4–G6, Horn C3–G5) — zero mid-phrase octave folding.
   */
  _rebuildMonophonicPlan() {
    this._resetMonoPlan();
    if (!this.events.length) return;

    // Pair every audible note-on with its matching note-off so skips & octave shifts stay 100% matched
    const pendingOns = new Map();
    const notesByMonoInst = new Map();
    const matchedOffs = new Set();

    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.type !== 'on' && ev.type !== 'off') continue;
      const trackIdx = this._getEventTrackIndex(ev);
      if (!this.isTrackAudible(trackIdx)) continue;
      const effInst = this._getEffectiveInst(ev);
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
          matchedOffs.add(i);
        } else {
          // Orphan note-off for monophonic target
          this._monoPlan.skippedIdx.add(i);
        }
      }
    }

    const trackMetaMap = new Map(this.tracks.map(t => [t.index, t]));
    const SWEET_SPOTS = {
      dizi: { min: 67, max: 91, center: 78, hardMin: 52, hardMax: 96 }, // G4–G6 (C-key Qudi sweet spot)
      horn: { min: 48, max: 79, center: 63, hardMin: 36, hardMax: 84 }  // C3–G5 (F French Horn sweet spot)
    };
    const LEAD_NAME_RE = /melody|lead|vocal|main|flute|dizi|violin|soprano|rh\b|right|右手|主旋律|旋律|笛/i;
    const ACCOMP_NAME_RE = /bass|lh\b|left|accomp|chord|pad|rhythm|左手|伴奏|低音|和弦/i;

    for (const [effInst, allNotes] of notesByMonoInst.entries()) {
      if (!allNotes.length) continue;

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

      // Step 1: Lead Track Isolation when multiple audible tracks target the same monophonic instrument
      let leadTrackIdx = null;
      if (byTrack.size > 1) {
        let bestScore = -Infinity;
        for (const [tIdx, list] of byTrack.entries()) {
          const pitches = list.map(n => n.note).sort((a, b) => a - b);
          const avgMidi = pitches.reduce((s, v) => s + v, 0) / pitches.length;
          const p75Midi = pitches[Math.min(pitches.length - 1, Math.floor(pitches.length * 0.75))];
          const melodyShare = pitches.filter(v => v >= 58).length / pitches.length;

          // Monophonic ratio: fraction of notes not overlapping a simultaneous onset (<=30ms) in this track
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
        this._monoPlan.leadTrackByInst.set(effInst, leadTrackIdx);
      } else {
        leadTrackIdx = allNotes[0].trackIdx;
        this._monoPlan.leadTrackByInst.set(effInst, leadTrackIdx);
      }

      const candidates = [];
      for (const n of allNotes) {
        if (leadTrackIdx !== null && n.trackIdx !== leadTrackIdx) {
          this._monoPlan.skippedIdx.add(n.onIdx);
          if (n.offIdx >= 0) this._monoPlan.skippedIdx.add(n.offIdx);
        } else {
          candidates.push(n);
        }
      }
      if (!candidates.length) continue;

      // Step 2a: Onset Clustering (<= 35ms) -> retain highest pitch per simultaneous cluster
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
          if (item !== best) {
            this._monoPlan.skippedIdx.add(item.onIdx);
            if (item.offIdx >= 0) this._monoPlan.skippedIdx.add(item.offIdx);
          }
        }
        skyline.push(best);
      }

      // Seed moving melody register anchor from upper-register median so opening bass notes can't hijack it
      const skyPitches = skyline.map(n => n.note).sort((a, b) => a - b);
      const upperPitches = skyPitches.filter(v => v >= 55);
      const seedPool = upperPitches.length >= Math.max(4, skyPitches.length * 0.35) ? upperPitches : skyPitches;
      let melodyAnchor = seedPool[Math.min(seedPool.length - 1, Math.floor(seedPool.length * 0.62))];

      // Step 2b: Voice-Continuity, Breath-Gap Accompaniment Suppression & Anti-Flutter Filter
      const spot = SWEET_SPOTS[effInst] || { min: 60, max: 84, center: 72, hardMin: 48, hardMax: 96 };
      const bassAccompFloor = effInst === 'dizi' ? 50 : (effInst === 'horn' ? 34 : 40);
      const accepted = [];
      const skipNote = (rec) => {
        this._monoPlan.skippedIdx.add(rec.onIdx);
        if (rec.offIdx >= 0) this._monoPlan.skippedIdx.add(rec.offIdx);
      };

      for (let i = 0; i < skyline.length; i++) {
        const cand = skyline[i];
        const last = accepted.length ? accepted[accepted.length - 1] : null;

        // Guard 0: Sub-bass accompaniment interlude well below the instrument's vocal melody register
        if (cand.note < bassAccompFloor && melodyAnchor - cand.note >= 14) {
          skipNote(cand);
          continue;
        }

        // Look ahead up to 550ms for next higher melody note (detects transient bass/accomp dips)
        let nextHi = null;
        for (let j = i + 1; j < skyline.length; j++) {
          if (skyline[j].startMs - cand.startMs > 550) break;
          if (!nextHi || skyline[j].note > nextHi.note) nextHi = skyline[j];
        }

        // Guard 1: Anti-flutter (< 45ms between consecutive attacks) -> keep the higher note
        if (last && (cand.startMs - last.startMs) < 45) {
          if (cand.note > last.note) {
            skipNote(accepted.pop());
          } else {
            skipNote(cand);
            continue;
          }
        }

        const prev = accepted.length ? accepted[accepted.length - 1] : null;
        const dropFromAnchor = melodyAnchor - cand.note;
        const dropFromPrev = prev ? (prev.note - cand.note) : 0;
        const gapAfterPrevEnd = prev ? (cand.startMs - prev.endMs) : 9999;

        // Guard 2: Inner-voice accompaniment entering underneath a still-held melody note
        if (prev && cand.startMs < prev.endMs - 80 && cand.note < prev.note) {
          if (dropFromPrev >= 6 || dropFromAnchor >= 7) {
            skipNote(cand);
            continue;
          }
        }

        // Guard 3: Breath-gap low accompaniment intrusion (e.g. LH bass note peeking into <=480ms phrase gap)
        if (prev && gapAfterPrevEnd <= 480 && dropFromAnchor >= 9 && cand.note < 60) {
          skipNote(cand);
          continue;
        }

        // Guard 4: Transient accompaniment/broken-chord plunge that snaps right back to melody register
        if (
          (dropFromAnchor >= 9 || dropFromPrev >= 10) &&
          nextHi &&
          (nextHi.note - cand.note >= 8) &&
          Math.abs(nextHi.note - melodyAnchor) <= 7 &&
          (!prev || (cand.startMs - prev.startMs) <= 680)
        ) {
          skipNote(cand);
          continue;
        }

        // Guard 5: Isolated bass pickup before the melody starts
        if (!prev && dropFromAnchor >= 10 && cand.note < 60 && nextHi && (nextHi.note - cand.note >= 9)) {
          skipNote(cand);
          continue;
        }

        accepted.push(cand);
        // Smooth EMA update (capped step so a legitimate low phrase moves anchor naturally without whipsaw)
        const clampedDelta = Math.max(-6, Math.min(6, cand.note - melodyAnchor));
        melodyAnchor += clampedDelta * 0.28;
      }

      if (!accepted.length) continue;

      // Step 3: Whole-Piece Consistent Comfortable Octave Normalization (zero mid-phrase octave folding)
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

      this._monoPlan.octaveShiftByInst.set(effInst, bestShift);
      if (bestShift !== 0) {
        for (const rec of accepted) {
          this._monoPlan.shiftByIdx.set(rec.onIdx, bestShift);
          if (rec.offIdx >= 0) this._monoPlan.shiftByIdx.set(rec.offIdx, bestShift);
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

  _scheduleNoteOnEvent(ev, whenSec, delayMs, evIdx = -1) {
    const trackIdx = this._getEventTrackIndex(ev);
    if (!this.isTrackAudible(trackIdx)) return;
    const note = evIdx >= 0 ? this._getEventEffectiveNote(ev, evIdx) : ev.note;
    const targetInst = this._resolveEventInst(ev);
    const vel = Math.max(0.20, ev.vel);
    const showVisual = !targetInst || targetInst === this.audio.currentInst;
    const trackKey = this._trackVoiceKey(trackIdx);

    let noteMap = this.activeTrackNotes.get(trackIdx);
    if (!noteMap) { noteMap = new Map(); this.activeTrackNotes.set(trackIdx, noteMap); }
    const existing = noteMap.get(note);
    noteMap.set(note, {
      count: (existing?.count || 0) + 1,
      instOverride: targetInst,
      showVisual
    });

    this.audio.playNote(note, vel, {
      when: whenSec,
      instOverride: targetInst,
      trackKey,
      respectSustain: true
    });
    if (showVisual) {
      this._scheduleVisual(delayMs, () => this.onVisualNoteOn(note, vel), trackIdx);
    }
  }

  _scheduleNoteOffEvent(ev, whenSec, delayMs, evIdx = -1) {
    const trackIdx = this._getEventTrackIndex(ev);
    if (!this.isTrackAudible(trackIdx)) return;
    const note = evIdx >= 0 ? this._getEventEffectiveNote(ev, evIdx) : ev.note;
    const targetInst = this._resolveEventInst(ev);
    const showVisual = !targetInst || targetInst === this.audio.currentInst;
    const trackKey = this._trackVoiceKey(trackIdx);

    this.audio.releaseNote(note, {
      when: whenSec,
      instOverride: targetInst,
      trackKey,
      respectSustain: true
    });
    this._scheduleVisual(delayMs, () => {
      const noteMap = this.activeTrackNotes.get(trackIdx);
      const existing = noteMap?.get(note);
      if (existing) {
        if (existing.count <= 1) noteMap.delete(note);
        else existing.count--;
        if (noteMap.size === 0) this.activeTrackNotes.delete(trackIdx);
        if (showVisual && !this._isNoteVisuallyHeldByOtherTrack(trackIdx, note)) {
          this.onVisualNoteOff(note);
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
      const evIdx = this.cursorIdx++;
      const ev = this.events[evIdx];
      const deltaSongMs = Math.max(0, ev.timeMs - curMs);
      const delayRealSec = deltaSongMs / (1000 * this.speed);
      const whenSec = nowSec + delayRealSec;
      const delayMs = delayRealSec * 1000;

      if (ev.type === 'on') {
        const trackIdx = this._getEventTrackIndex(ev);
        if (!this.isTrackAudible(trackIdx)) continue;
        if (this._monoPlan.skippedIdx.has(evIdx)) continue;
        if (this._shouldWaitForEvent(ev)) {
          this.practice.pendingNotes.add(this._getEventEffectiveNote(ev, evIdx));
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
                this.practice.pendingNotes.add(this._getEventEffectiveNote(nxt, nxtIdx));
              } else {
                // Auto-play the accompaniment hand seamlessly!
                this._scheduleNoteOnEvent(nxt, whenSec, delayMs, nxtIdx);
              }
            } else if (nxt.type === 'off') {
              this.cursorIdx++;
              if (this._monoPlan.skippedIdx.has(nxtIdx)) continue;
              this._scheduleNoteOffEvent(nxt, whenSec, delayMs, nxtIdx);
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
          this._scheduleNoteOnEvent(ev, whenSec, delayMs, evIdx);
        }
      } else if (ev.type === 'off') {
        if (this._monoPlan.skippedIdx.has(evIdx)) continue;
        this._scheduleNoteOffEvent(ev, whenSec, delayMs, evIdx);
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
