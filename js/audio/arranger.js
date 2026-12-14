/**
 * Smart Concert Auto-Arranger Engine (Style Backing Band):
 * Lookahead Web Audio groove scheduler synced to `audioCtx.currentTime` with 5 curated accompaniment styles:
 *   - pop8    : Modern Pop 8-Beat (Acoustic Drums + Piano Groove)
 *   - guofeng : Guofeng Pentatonic Silk & Bamboo (Guzheng Arpeggio + Light Percussion)
 *   - waltz   : Viennese 3/4 Waltz (Piano & Harp Oom-Pah-Pah + Brush Ride)
 *   - jrock   : J-Rock Driving 8th Band (Electric Guitar Power Chords + Rock Drums)
 *   - ballad  : Lyrical Concert Ballad (Warm Piano Arpeggios + Harp Shimmer)
 *
 * Driven seamlessly by Golden-8 chord pads (with Latch mode & 1-bar Fill-In trigger).
 */

export const ARRANGER_STYLES = [
  { id: 'pop8',    label: '流行 8-Beat',   beatsPerBar: 4, defaultBpm: 102, insts: ['drums', 'piano'] },
  { id: 'guofeng', label: '古风丝竹',      beatsPerBar: 4, defaultBpm: 88,  insts: ['guzheng', 'drums'] },
  { id: 'waltz',   label: '华尔兹 3/4',    beatsPerBar: 3, defaultBpm: 114, insts: ['piano', 'harp', 'drums'] },
  { id: 'jrock',   label: '日摇燃曲',      beatsPerBar: 4, defaultBpm: 152, insts: ['guitar', 'drums'] },
  { id: 'ballad',  label: '抒情钢琴慢板',  beatsPerBar: 4, defaultBpm: 76,  insts: ['piano', 'harp', 'drums'] }
];

const DEFAULT_CHORD = { name: 'C', label: 'I · C', notes: [48, 52, 55, 60] };

export class AutoArrangerEngine {
  constructor(audioEngine, { onVisualNoteOn, onVisualNoteOff, onStateChange } = {}) {
    this.audio = audioEngine;
    this.onVisualNoteOn = onVisualNoteOn || (() => {});
    this.onVisualNoteOff = onVisualNoteOff || (() => {});
    this.onStateChange = onStateChange || (() => {});

    this.isRunning = false;
    this.styleId = 'pop8';
    this.latch = true;
    this.volume = 0.72;
    this.currentChord = { ...DEFAULT_CHORD };
    this.chordHeld = false;
    this.fillPending = false;
    this.fillActiveBar = false;

    this.stepIndex = 0; // 16th-note subdivisions
    this.nextStepTime = 0;
    this.schedulerId = null;
    this.pendingTimers = new Set();
    this.activeVisualNotes = new Map();
  }

  getStyle() {
    return ARRANGER_STYLES.find(s => s.id === this.styleId) || ARRANGER_STYLES[0];
  }

  setStyle(styleId) {
    const found = ARRANGER_STYLES.find(s => s.id === styleId);
    if (!found) return;
    this.styleId = found.id;
    this.stepIndex = 0;
    found.insts.forEach(id => this.audio.preloadInstrument?.(id).catch(() => {}));
    this.emitState();
  }

  setLatch(enabled) {
    this.latch = !!enabled;
    this.emitState();
  }

  setVolume(vol) {
    this.volume = Math.max(0.15, Math.min(1.25, Number(vol) || 0.72));
    this.emitState();
  }

  setChord(chordDef, held = true) {
    if (chordDef && Array.isArray(chordDef.notes) && chordDef.notes.length > 0) {
      this.currentChord = {
        name: chordDef.name || 'C',
        label: chordDef.label || chordDef.name || 'C',
        notes: [...chordDef.notes].sort((a, b) => a - b)
      };
    }
    this.chordHeld = !!held;
    this.emitState();
  }

  releaseChord() {
    this.chordHeld = false;
    if (!this.latch) this.emitState();
  }

  triggerFill() {
    if (!this.isRunning) return;
    this.fillPending = true;
    this.emitState();
  }

  start() {
    this.audio.unlock();
    if (!this.audio.audioCtx || this.isRunning) return;
    const style = this.getStyle();
    style.insts.forEach(id => this.audio.preloadInstrument?.(id).catch(() => {}));

    this.isRunning = true;
    this.stepIndex = 0;
    this.fillPending = false;
    this.fillActiveBar = false;
    this.nextStepTime = this.audio.audioCtx.currentTime + 0.04;
    this.schedulerId = setInterval(() => this._tick(), 25);
    this._tick();
    this.emitState();
  }

  stop() {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.fillPending = false;
    this.fillActiveBar = false;
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    for (const tid of this.pendingTimers) clearTimeout(tid);
    this.pendingTimers.clear();
    for (const rec of this.activeVisualNotes.values()) {
      this.onVisualNoteOff(rec.note, rec.inst);
    }
    this.activeVisualNotes.clear();
    this.audio.releaseTrackVoices?.('arranger', { fast: true });
    this.emitState();
  }

  toggle() {
    if (this.isRunning) this.stop();
    else this.start();
  }

  _scheduleVisual(delayMs, fn) {
    const tid = setTimeout(() => {
      this.pendingTimers.delete(tid);
      if (this.isRunning) fn();
    }, Math.max(0, delayMs));
    this.pendingTimers.add(tid);
  }

  _playVoice(inst, note, vel, whenSec, durSec, pan = null) {
    const scaledVel = Math.max(0.12, Math.min(0.95, vel));
    this.audio.playNote(note, scaledVel, {
      when: whenSec,
      instOverride: inst,
      trackKey: 'arranger',
      gainScale: this.volume,
      pan
    });
    if (inst !== 'drums' && durSec > 0) {
      this.audio.releaseNote(note, {
        when: whenSec + durSec,
        instOverride: inst,
        trackKey: 'arranger'
      });
    }
    const nowSec = this.audio.audioCtx ? this.audio.audioCtx.currentTime : whenSec;
    const delayMs = Math.max(0, (whenSec - nowSec) * 1000);
    if (this.audio.currentInst === inst || this.audio.ensembleInsts?.includes(inst)) {
      const vKey = `${inst}:${note}`;
      this._scheduleVisual(delayMs, () => {
        if (inst !== 'drums' && durSec > 0) {
          const prev = this.activeVisualNotes.get(vKey);
          this.activeVisualNotes.set(vKey, { inst, note, count: (prev?.count || 0) + 1 });
        }
        this.onVisualNoteOn(note, scaledVel, inst);
      });
      if (inst !== 'drums' && durSec > 0) {
        this._scheduleVisual(delayMs + durSec * 1000, () => {
          const prev = this.activeVisualNotes.get(vKey);
          if (prev) {
            if (prev.count <= 1) {
              this.activeVisualNotes.delete(vKey);
              this.onVisualNoteOff(note, inst);
            } else {
              prev.count--;
            }
          }
        });
      }
    }
  }

  _getChordVoicing() {
    const raw = this.currentChord?.notes || DEFAULT_CHORD.notes;
    const root = raw[0] ?? 48;
    const bass = root >= 48 ? root - 12 : root;
    const mid = raw.map(n => (n < 48 ? n + 12 : n));
    const upper = mid.map(n => n + 12);
    return { bass, root, mid, upper };
  }

  _scheduleStep(stepInBar, totalSteps, whenSec, stepSec) {
    if (!this.latch && !this.chordHeld) {
      if (this.fillActiveBar) { this.fillActiveBar = false; this.emitState(); }
      return;
    }
    const { bass, mid, upper } = this._getChordVoicing();
    const styleId = this.styleId;

    // Trigger 1-bar fill when queued
    if (this.fillPending && stepInBar === Math.floor(totalSteps / 2)) {
      this.fillActiveBar = true;
      this.fillPending = false;
      this.emitState();
    }
    if (stepInBar === 0 && this.fillActiveBar) {
      this.fillActiveBar = false;
      this._playVoice('drums', 49, 0.80, whenSec, 0.4); // Downbeat crash after fill
    }

    if (styleId === 'pop8') {
      // Drums
      if (this.fillActiveBar && stepInBar >= 10) {
        const fillMap = { 10: 50, 11: 50, 12: 47, 13: 47, 14: 45, 15: 38 };
        if (fillMap[stepInBar]) this._playVoice('drums', fillMap[stepInBar], 0.82, whenSec, 0.15);
      } else {
        if (stepInBar % 2 === 0) this._playVoice('drums', stepInBar === 14 ? 46 : 42, stepInBar % 4 === 0 ? 0.58 : 0.42, whenSec, 0.12);
        if (stepInBar === 0 || stepInBar === 6 || stepInBar === 10) this._playVoice('drums', 36, 0.86, whenSec, 0.2);
        if (stepInBar === 4 || stepInBar === 12) this._playVoice('drums', 38, 0.84, whenSec, 0.2);
      }
      // Piano comping
      if (stepInBar === 0 || stepInBar === 10) {
        this._playVoice('piano', bass, 0.68, whenSec, stepSec * 4.2, -0.18);
      }
      if (stepInBar === 0 || stepInBar === 6 || stepInBar === 12) {
        mid.slice(0, 3).forEach((n, idx) => {
          this._playVoice('piano', n, 0.52 - idx * 0.04, whenSec + idx * 0.008, stepSec * 3.4, -0.12 + idx * 0.08);
        });
      }
      return;
    }

    if (styleId === 'guofeng') {
      // Guzheng flowing pentatonic arpeggio
      const arpPool = [bass + 12, ...mid, upper[0] ?? (mid[0] + 12), upper[1] ?? ((mid[1] ?? mid[0]) + 12)];
      if (stepInBar % 2 === 0) {
        const idx = [0, 1, 2, 3, 4, 2, 3, 1][(stepInBar / 2) % 8];
        const note = arpPool[idx % arpPool.length];
        this._playVoice('guzheng', note, stepInBar === 0 ? 0.72 : 0.56, whenSec, stepSec * 3.2, -0.14 + (idx % 3) * 0.14);
      }
      if (stepInBar === 0) this._playVoice('guzheng', bass, 0.64, whenSec, stepSec * 6.0, -0.2);
      // Restrained silk-and-bamboo percussion
      if (this.fillActiveBar && stepInBar >= 12) {
        const gfFill = { 12: 47, 13: 45, 14: 38, 15: 45 };
        this._playVoice('drums', gfFill[stepInBar], 0.68, whenSec, 0.16);
      } else {
        if (stepInBar === 0 || stepInBar === 8) this._playVoice('drums', 36, 0.62, whenSec, 0.22);
        if (stepInBar === 4 || stepInBar === 12) this._playVoice('drums', 37, 0.52, whenSec, 0.16);
        if (stepInBar === 14) this._playVoice('drums', 51, 0.42, whenSec, 0.25);
      }
      return;
    }

    if (styleId === 'waltz') {
      // 3/4 = 12 sixteenth-note steps (beats at 0, 4, 8)
      if (stepInBar === 0) {
        this._playVoice('piano', bass, 0.72, whenSec, stepSec * 3.6, -0.2);
        this._playVoice('drums', 36, 0.54, whenSec, 0.2);
        this._playVoice('drums', 51, 0.44, whenSec, 0.25);
      } else if (stepInBar === 4 || stepInBar === 8) {
        mid.slice(0, 3).forEach((n, i) => {
          this._playVoice('piano', n, 0.48, whenSec + i * 0.006, stepSec * 2.4, -0.1 + i * 0.1);
        });
        this._playVoice('drums', 42, 0.36, whenSec, 0.1);
      }
      if (stepInBar % 2 === 0) {
        const hPool = [...mid, upper[0] ?? (mid[0] + 12)];
        const hNote = hPool[(stepInBar / 2) % hPool.length];
        this._playVoice('harp', hNote + 12, 0.42, whenSec, stepSec * 3.0, 0.22);
      }
      if (this.fillActiveBar && stepInBar >= 8 && stepInBar % 2 === 0) {
        this._playVoice('drums', stepInBar === 8 ? 50 : 47, 0.64, whenSec, 0.15);
      }
      return;
    }

    if (styleId === 'jrock') {
      // High-energy J-Rock driving 8th power chords + rock drums
      if (this.fillActiveBar && stepInBar >= 10) {
        const rkFill = { 10: 38, 11: 50, 12: 47, 13: 47, 14: 45, 15: 38 };
        if (rkFill[stepInBar]) this._playVoice('drums', rkFill[stepInBar], 0.88, whenSec, 0.16);
      } else {
        if (stepInBar % 2 === 0) {
          this._playVoice('drums', stepInBar === 14 ? 46 : 42, stepInBar % 4 === 0 ? 0.68 : 0.52, whenSec, 0.12);
        }
        if (stepInBar === 0 || stepInBar === 6 || stepInBar === 8 || stepInBar === 10) {
          this._playVoice('drums', 36, 0.90, whenSec, 0.2);
        }
        if (stepInBar === 4 || stepInBar === 12) {
          this._playVoice('drums', 38, 0.90, whenSec, 0.2);
        }
      }
      if (stepInBar % 2 === 0) {
        const accent = (stepInBar === 0 || stepInBar === 6 || stepInBar === 12) ? 0.72 : 0.52;
        const fifth = mid[0] + 7;
        this._playVoice('guitar', mid[0], accent, whenSec, stepSec * 1.75, -0.24);
        this._playVoice('guitar', fifth, accent * 0.88, whenSec + 0.005, stepSec * 1.75, 0.24);
      }
      return;
    }

    // ballad (default fallback): warm broken piano + subtle harp + soft ride (+ gentle fill)
    const bPool = [bass, mid[0], mid[1] ?? mid[0] + 4, mid[2] ?? mid[0] + 7, upper[0] ?? mid[0] + 12];
    if (this.fillActiveBar && stepInBar >= 10) {
      const fIdx = stepInBar - 10;
      const harpRise = [mid[0], mid[1] ?? mid[0] + 4, mid[2] ?? mid[0] + 7, upper[0] ?? mid[0] + 12, upper[1] ?? (mid[1] ?? mid[0] + 4) + 12, upper[2] ?? (mid[2] ?? mid[0] + 7) + 12];
      this._playVoice('harp', harpRise[fIdx % harpRise.length], 0.46 + fIdx * 0.04, whenSec, stepSec * 3.0, -0.15 + fIdx * 0.08);
      const bFill = { 10: 50, 12: 47, 14: 45, 15: 38 };
      if (bFill[stepInBar]) this._playVoice('drums', bFill[stepInBar], 0.56, whenSec, 0.18);
      return;
    }
    if (stepInBar % 2 === 0) {
      const pattern = [0, 1, 2, 3, 4, 3, 2, 1];
      const n = bPool[pattern[(stepInBar / 2) % 8] % bPool.length];
      this._playVoice('piano', n, stepInBar === 0 ? 0.66 : 0.50, whenSec, stepSec * 4.5, -0.14);
    }
    if (stepInBar === 0 || stepInBar === 8) {
      this._playVoice('harp', (upper[0] ?? mid[0] + 12), 0.44, whenSec, stepSec * 5.0, 0.22);
      this._playVoice('drums', 36, 0.48, whenSec, 0.2);
    }
    if (stepInBar === 4 || stepInBar === 12) {
      this._playVoice('drums', 51, 0.36, whenSec, 0.3);
    }
  }

  _tick() {
    if (!this.isRunning || !this.audio.audioCtx || this.audio.audioCtx.state !== 'running') return;
    const style = this.getStyle();
    const bpm = this.audio.metroBpm || style.defaultBpm || 100;
    const stepSec = (60 / bpm) / 4; // 16th-note step
    const totalSteps = style.beatsPerBar * 4;
    const lookaheadSec = 0.11;
    const nowSec = this.audio.audioCtx.currentTime;

    // Prevent burst after background tab throttling
    if (this.nextStepTime < nowSec - 0.25) {
      const skipped = Math.floor((nowSec - this.nextStepTime) / stepSec);
      this.stepIndex += Math.max(0, skipped);
      this.nextStepTime = nowSec + 0.02;
    }

    while (this.nextStepTime < nowSec + lookaheadSec) {
      const stepInBar = this.stepIndex % totalSteps;
      this._scheduleStep(stepInBar, totalSteps, this.nextStepTime, stepSec);
      this.nextStepTime += stepSec;
      this.stepIndex++;
    }
  }

  emitState() {
    this.onStateChange({
      isRunning: this.isRunning,
      styleId: this.styleId,
      styleLabel: this.getStyle().label,
      latch: this.latch,
      volume: this.volume,
      chordName: this.currentChord?.name || 'C',
      fillPending: this.fillPending
    });
  }

  dispose() {
    this.stop();
  }
}
