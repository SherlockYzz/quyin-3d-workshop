/**
 * Concert-Grade Web Audio Lookahead MIDI Playback Clock:
 * - Decoupled from rAF frame rate (`audioCtx.currentTime` master clock + 75ms lookahead)
 * - Zero timing drift on frame drops or background tabs
 * - A-B Phrase Looping + Split-Hand Wait Mode (Right-Hand Practice w/ Auto Left-Hand Accompaniment!)
 * - Multi-Track Chamber Ensemble (route Left-Hand / Accompaniment to a second 3D instrument)
 * - Practice Accuracy, Combo, Miss Tracking & End-of-Piece Score Summary
 */

import { prepareMidiPerformance } from './smf-parser.js';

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
    this.pendingTimers = new Set();

    // Multi-Track Chamber Ensemble accompaniment routing ('none' | instrument id)
    this.ensembleAccompInst = 'none';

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

  _clearPendingVisualTimers() {
    this.pendingTimers.forEach(clearTimeout);
    this.pendingTimers.clear();
  }

  _scheduleVisual(delayMs, fn) {
    if (delayMs <= 4) {
      fn();
      return;
    }
    const tid = setTimeout(() => {
      this.pendingTimers.delete(tid);
      if (this.isPlaying) fn();
    }, delayMs);
    this.pendingTimers.add(tid);
  }

  load(rawEvents, { key = null, title = '', inst = 'piano', autoPedal = true, voiceBal = true, autoPlay = true } = {}) {
    this.stop(false);
    this.activeKey = key;
    this.title = title;
    this.rawEvents = rawEvents || [];
    this.inst = inst;

    const prep = prepareMidiPerformance(this.rawEvents, inst, { autoPedal, voiceBal });
    this.events = prep.events;
    this.notesSpan = prep.spans;
    this.maxNoteDurMs = prep.maxNoteDurMs;
    this.durationMs = prep.durationMs;
    this.hasNativePedal = prep.hasNativePedal;

    this.basePlayheadMs = 0;
    this.cursorIdx = 0;
    this.loopA = null;
    this.loopB = null;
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
    const prep = prepareMidiPerformance(this.rawEvents, inst, { autoPedal, voiceBal });
    this.events = prep.events;
    this.notesSpan = prep.spans;
    this.maxNoteDurMs = prep.maxNoteDurMs;
    this.durationMs = prep.durationMs;
    this.hasNativePedal = prep.hasNativePedal;
    this.seek(curMs);
    if (wasPlaying && !this.isPlaying) this.play();
    return prep;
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
    this.onStopCleanup();
    this.onStateChange();
  }

  stop(clearSpans = false) {
    this.isPlaying = false;
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    this._clearPendingVisualTimers();
    this.practice.waiting = false;
    this.practice.pendingNotes.clear();
    this.onStopCleanup();
    this.basePlayheadMs = 0;
    this.cursorIdx = 0;
    if (clearSpans) {
      this.notesSpan = [];
      this.events = [];
      this.rawEvents = [];
    }
    this.onPracticeUpdate();
    this.onStateChange();
  }

  seek(targetMs) {
    const wasPlaying = this.isPlaying;
    this._clearPendingVisualTimers();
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
    if (wasPlaying && lastSustain) this.onSustain(true);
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

  _resolveEventInst(ev) {
    if (this.ensembleAccompInst !== 'none' && this.ensembleAccompInst !== this.audio.currentInst && ev.hand === 'lh') {
      return this.ensembleAccompInst;
    }
    return null; // null = current primary instrument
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
        if (this._shouldWaitForEvent(ev)) {
          this.practice.pendingNotes.add(ev.note);
          while (
            this.cursorIdx < this.events.length &&
            this.events[this.cursorIdx].timeMs <= ev.timeMs + 35
          ) {
            const nxt = this.events[this.cursorIdx];
            if (nxt.type === 'on') {
              this.cursorIdx++;
              if (this._shouldWaitForEvent(nxt)) {
                this.practice.pendingNotes.add(nxt.note);
              } else {
                // Auto-play the accompaniment hand seamlessly!
                const accInst = this._resolveEventInst(nxt);
                const vel = Math.max(0.20, nxt.vel);
                this.audio.playNote(nxt.note, vel, { when: whenSec, instOverride: accInst });
                if (!accInst) this._scheduleVisual(delayMs, () => this.onVisualNoteOn(nxt.note, vel));
              }
            } else if (nxt.type === 'off') {
              this.cursorIdx++;
              const accInst = this._resolveEventInst(nxt);
              this.audio.releaseNote(nxt.note, { when: whenSec, instOverride: accInst });
              if (!accInst) this._scheduleVisual(delayMs, () => this.onVisualNoteOff(nxt.note));
            } else if (nxt.type === 'sustain') {
              this.cursorIdx++;
              this._scheduleVisual(delayMs, () => this.onSustain(nxt.on));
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
          const accInst = this._resolveEventInst(ev);
          const vel = Math.max(0.20, ev.vel);
          this.audio.playNote(ev.note, vel, { when: whenSec, instOverride: accInst });
          if (!accInst) {
            this._scheduleVisual(delayMs, () => this.onVisualNoteOn(ev.note, vel));
          }
        }
      } else if (ev.type === 'off') {
        const accInst = this._resolveEventInst(ev);
        this.audio.releaseNote(ev.note, { when: whenSec, instOverride: accInst });
        if (!accInst) {
          this._scheduleVisual(delayMs, () => this.onVisualNoteOff(ev.note));
        }
      } else if (ev.type === 'sustain') {
        this._scheduleVisual(delayMs, () => this.onSustain(ev.on));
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
