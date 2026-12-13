/**
 * Studio Recording Suite:
 * 1. AudioWorklet batched Transferable Stereo WAV Recorder
 * 2. 3D Stage Video Recorder (WebM: 60fps WebGL Canvas + Stereo Audio)
 * 3. Standard MIDI File (.mid) Binary Exporter (SMF Type 0 / Type 1)
 * 4. One-Person-Band Multi-Track Looper (Count-in, Overdub, Per-Track Mute, Export)
 */

export const RECORDER_WORKLET_CODE = `
class StereoWavRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.chunkSize = 1024;
    this.bufL = new Float32Array(this.chunkSize);
    this.bufR = new Float32Array(this.chunkSize);
    this.offset = 0;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.recording === 'boolean') {
        if (!e.data.recording && this.recording) this.flush();
        this.recording = e.data.recording;
        if (this.recording) this.offset = 0;
      }
    };
  }
  flush() {
    if (this.offset <= 0) return;
    const outL = this.bufL.slice(0, this.offset);
    const outR = this.bufR.slice(0, this.offset);
    this.offset = 0;
    this.port.postMessage({ left: outL, right: outR }, [outL.buffer, outR.buffer]);
  }
  process(inputs) {
    if (!this.recording) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const chL = input[0];
    const chR = input[1] || input[0];
    if (!chL || chL.length === 0) return true;
    let i = 0;
    while (i < chL.length) {
      const space = this.chunkSize - this.offset;
      const take = Math.min(space, chL.length - i);
      this.bufL.set(chL.subarray(i, i + take), this.offset);
      this.bufR.set(chR.subarray(i, i + take), this.offset);
      this.offset += take;
      i += take;
      if (this.offset >= this.chunkSize) this.flush();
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

// ============================================================
// STANDARD MIDI FILE (SMF) BINARY EXPORTER
// ============================================================
const GM_PROGRAM_BY_INST = {
  piano: 0,
  violin: 40,
  dizi: 72,
  harp: 46,
  guzheng: 107,
  horn: 60
};

function writeVLQ(arr, value) {
  let v = Math.max(0, Math.round(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.push((v & 0x7f) | 0x80);
    v >>= 7;
  }
  for (let i = bytes.length - 1; i >= 0; i--) arr.push(bytes[i]);
}

function buildTrackChunk(bytes) {
  const out = [
    0x4d, 0x54, 0x72, 0x6b,
    (bytes.length >>> 24) & 0xff,
    (bytes.length >>> 16) & 0xff,
    (bytes.length >>> 8) & 0xff,
    bytes.length & 0xff
  ];
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
  return out;
}

/**
 * Encode one or more tracks of `{ timeMs, type: 'on'|'off', note, vel }` into a standard `.mid` Blob.
 */
export function encodeSmfMidi(tracks, { bpm = 100, beatsPerBar = 4 } = {}) {
  const tpq = 480;
  const uspb = Math.round(60_000_000 / Math.max(30, bpm));
  const msToTick = (ms) => Math.max(0, Math.round((ms / 1000) * (bpm / 60) * tpq));

  const validTracks = (tracks || []).filter(t => t && t.events && t.events.length > 0);
  if (!validTracks.length) return null;

  const numTracks = validTracks.length + 1; // Track 0 = tempo/timesig meta track
  const header = [
    0x4d, 0x54, 0x68, 0x64,
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x01, // Format 1
    (numTracks >> 8) & 0xff, numTracks & 0xff,
    (tpq >> 8) & 0xff, tpq & 0xff
  ];

  // Track 0: Tempo & Time Signature
  const metaBytes = [];
  // Time signature (FF 58 04 nn dd cc bb)
  metaBytes.push(0x00, 0xff, 0x58, 0x04, Math.max(2, Math.min(8, beatsPerBar)), 0x02, 0x18, 0x08);
  // Set Tempo (FF 51 03 tt tt tt)
  metaBytes.push(0x00, 0xff, 0x51, 0x03, (uspb >> 16) & 0xff, (uspb >> 8) & 0xff, uspb & 0xff);
  // End of track
  metaBytes.push(0x00, 0xff, 0x2f, 0x00);

  const chunks = [header, buildTrackChunk(metaBytes)];

  validTracks.forEach((tr, idx) => {
    const ch = idx >= 9 ? ((idx + 1) % 16) : (idx % 16); // Avoid GM percussion channel 9
    const prog = GM_PROGRAM_BY_INST[tr.inst] ?? 0;
    const tb = [];
    // Track name
    const nameStr = (tr.name || tr.inst || `Track ${idx + 1}`).replace(/[^\x20-\x7e]/g, '') || `Track ${idx + 1}`;
    tb.push(0x00, 0xff, 0x03, nameStr.length);
    for (let i = 0; i < nameStr.length; i++) tb.push(nameStr.charCodeAt(i));
    // Program change
    tb.push(0x00, 0xc0 | ch, prog & 0x7f);

    const sorted = [...tr.events]
      .map(e => ({ ...e, tick: msToTick(e.timeMs) }))
      .sort((a, b) => a.tick - b.tick || (a.type === 'off' ? -1 : 1));

    let prevTick = 0;
    for (const ev of sorted) {
      const delta = Math.max(0, ev.tick - prevTick);
      prevTick = ev.tick;
      writeVLQ(tb, delta);
      const note = Math.max(0, Math.min(127, Math.round(ev.note)));
      if (ev.type === 'on') {
        const vel = Math.max(1, Math.min(127, Math.round((ev.vel ?? 0.8) * 127)));
        tb.push(0x90 | ch, note, vel);
      } else {
        tb.push(0x80 | ch, note, 0);
      }
    }
    tb.push(0x00, 0xff, 0x2f, 0x00);
    chunks.push(buildTrackChunk(tb));
  });

  const totalLen = chunks.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(totalLen);
  let p = 0;
  chunks.forEach(c => { out.set(c, p); p += c.length; });
  return new Blob([out], { type: 'audio/midi' });
}

// ============================================================
// 3D STAGE VIDEO RECORDER (WebM 60fps Canvas + Stereo Audio)
// ============================================================
export class StageVideoRecorder {
  constructor({ onTick, onFinish } = {}) {
    this.onTick = onTick || (() => {});
    this.onFinish = onFinish || (() => {});
    this.isRecording = false;
    this.recorder = null;
    this.chunks = [];
    this.blob = null;
    this.stream = null;
    this.timerId = null;
    this.startTime = 0;
  }

  static isSupported() {
    return (
      typeof MediaRecorder !== 'undefined' &&
      typeof HTMLCanvasElement !== 'undefined' &&
      typeof HTMLCanvasElement.prototype.captureStream === 'function'
    );
  }

  static pickMimeType() {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp9',
      'video/webm'
    ];
    return candidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
  }

  start(canvasEl, audioStream) {
    if (!StageVideoRecorder.isSupported() || !canvasEl || this.isRecording) return false;
    try {
      const videoStream = canvasEl.captureStream(60);
      const tracks = [...videoStream.getVideoTracks()];
      if (audioStream) tracks.push(...audioStream.getAudioTracks());
      this.stream = new MediaStream(tracks);

      const mimeType = StageVideoRecorder.pickMimeType();
      const opts = mimeType ? { mimeType, videoBitsPerSecond: 6_500_000, audioBitsPerSecond: 192_000 } : {};
      this.chunks = [];
      this.blob = null;
      this.recorder = new MediaRecorder(this.stream, opts);
      this.recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.chunks.push(e.data);
      };
      this.recorder.onstop = () => {
        const type = mimeType || 'video/webm';
        this.blob = this.chunks.length ? new Blob(this.chunks, { type }) : null;
        this.chunks = [];
        this.cleanupStream();
        this.onFinish(this.blob);
      };
      this.recorder.start(500);
      this.isRecording = true;
      this.startTime = performance.now();
      this.onTick(0);
      this.timerId = setInterval(() => {
        if (this.isRecording) this.onTick(performance.now() - this.startTime);
      }, 250);
      return true;
    } catch {
      this.cleanupStream();
      return false;
    }
  }

  stop() {
    if (!this.isRecording) return;
    this.isRecording = false;
    if (this.timerId) { clearInterval(this.timerId); this.timerId = null; }
    try {
      if (this.recorder && this.recorder.state !== 'inactive') {
        this.recorder.stop();
      }
    } catch {
      this.cleanupStream();
    }
  }

  cleanupStream() {
    if (this.stream) {
      try {
        // Stop only cloned/captured video tracks; keep AudioContext MediaStreamDestination audio track alive
        this.stream.getVideoTracks().forEach(t => t.stop());
      } catch {}
      this.stream = null;
    }
  }

  dispose() {
    this.stop();
    this.cleanupStream();
    this.blob = null;
  }
}

// ============================================================
// ONE-PERSON-BAND MULTI-TRACK LOOPER
// ============================================================
export class MultiTrackLooper {
  constructor(audioEngine, { onStateChange, onVisualNoteOn, onVisualNoteOff } = {}) {
    this.audio = audioEngine;
    this.onStateChange = onStateChange || (() => {});
    this.onVisualNoteOn = onVisualNoteOn || (() => {});
    this.onVisualNoteOff = onVisualNoteOff || (() => {});

    this.tracks = []; // [{ id, inst, name, muted, events: [{ offsetMs, type, note, vel }] }]
    this.bars = 4;
    this.isPlaying = false;
    this.isOverdubbing = false;
    this.countInBeatsLeft = 0;

    this.loopDurationMs = 0;
    this.cycleStartAudioSec = 0;
    this.lastScheduledPosMs = 0;
    this.schedulerId = null;
    this.countInTimerId = null;
    this.activeTrack = null;
    this.nextTrackId = 1;
    this.lastCountInBeat = -1;
    this.pendingVisualTimers = new Set(); // Set<{ tid, trackId }>
    this.activeTrackNotes = new Map();    // Map<trackId, Set<noteKey>>
    this._activeNoteCounts = new Map();   // Map<`${trackId}|${noteKey}`, number>
  }

  getLoopDurationMs() {
    const bpm = this.audio.metroBpm || 100;
    const beats = this.audio.metroBeatsPerBar || 4;
    return Math.round((60_000 / bpm) * beats * this.bars);
  }

  setBars(bars) {
    this.bars = Math.max(1, Math.min(16, parseInt(bars, 10) || 4));
    if (!this.isPlaying && this.tracks.length === 0) {
      this.loopDurationMs = this.getLoopDurationMs();
    }
    this.emitState();
  }

  startOverdub(currentInst, instLabel) {
    this.audio.unlock();
    if (!this.audio.audioCtx) return;

    // Clicking overdub during count-in cleanly cancels the pending count-in instead of stacking a second timer
    if (this.countInBeatsLeft > 0) {
      if (this.countInTimerId) { clearTimeout(this.countInTimerId); this.countInTimerId = null; }
      this.countInBeatsLeft = 0;
      this.emitState();
      return;
    }

    if (this.isOverdubbing) {
      this.finishActiveTrack();
      return;
    }

    // If loop already running, start immediate overdub aligned to current cycle
    if (this.isPlaying) {
      this.beginRecordingTrack(currentInst, instLabel);
      return;
    }

    // Fresh loop: 1-bar count-in with metronome click
    this.loopDurationMs = this.getLoopDurationMs();
    const bpm = this.audio.metroBpm || 100;
    const beats = this.audio.metroBeatsPerBar || 4;
    const beatMs = 60_000 / bpm;
    this.countInBeatsLeft = beats;
    this.emitState();

    let beatIdx = 0;
    const tickCountIn = () => {
      if (this.countInBeatsLeft <= 0) return;
      if (this.audio.audioCtx && this.audio.audioCtx.state === 'running') {
        this.audio.playWoodblockClick(this.audio.audioCtx.currentTime + 0.01, beatIdx === 0);
      }
      this.countInBeatsLeft = beats - beatIdx;
      this.emitState();
      beatIdx++;
      if (beatIdx < beats) {
        this.countInTimerId = setTimeout(tickCountIn, beatMs);
      } else {
        this.countInTimerId = setTimeout(() => {
          this.countInBeatsLeft = 0;
          this.startPlayback();
          this.beginRecordingTrack(currentInst, instLabel);
        }, beatMs);
      }
    };
    tickCountIn();
  }

  beginRecordingTrack(inst, instLabel) {
    this.activeTrack = {
      id: this.nextTrackId++,
      inst,
      name: `${instLabel || inst} #${this.tracks.length + 1}`,
      muted: false,
      events: []
    };
    this.isOverdubbing = true;
    this.emitState();
  }

  finishActiveTrack() {
    let committed = null;
    if (this.activeTrack) {
      if (this.activeTrack.events.length > 0) {
        // Auto-close any still-held notes at loop wrap so sustained instruments never ring forever
        const openCounts = new Map();
        for (const ev of this.activeTrack.events) {
          const cur = openCounts.get(ev.note) || 0;
          openCounts.set(ev.note, ev.type === 'on' ? cur + 1 : Math.max(0, cur - 1));
        }
        const closeOffset = Math.max(0, (this.loopDurationMs || 1000) - 12);
        for (const [note, remaining] of openCounts.entries()) {
          for (let i = 0; i < remaining; i++) {
            this.activeTrack.events.push({ offsetMs: closeOffset, type: 'off', note, vel: 0 });
          }
        }
        this.activeTrack.events.sort((a, b) => a.offsetMs - b.offsetMs);
        this.tracks.push(this.activeTrack);
        committed = this.activeTrack;
      }
      this.activeTrack = null;
    }
    this.isOverdubbing = false;
    this.emitState();
    return committed;
  }

  _clearVisualTimersForTrack(trackId = null) {
    for (const rec of [...this.pendingVisualTimers]) {
      if (trackId === null || rec.trackId === trackId) {
        clearTimeout(rec.tid);
        this.pendingVisualTimers.delete(rec);
      }
    }
  }

  _isNoteHeldByOtherUnmutedTrack(excludeTrackId, inst, note) {
    const targetKey = `${inst}:${note}`;
    for (const tr of this.tracks) {
      if (tr.id === excludeTrackId || tr.muted) continue;
      if (this.activeTrackNotes.get(tr.id)?.has(targetKey)) return true;
    }
    return false;
  }

  _releaseTrackNotes(trackId, { forceVisualOff = false } = {}) {
    this._clearVisualTimersForTrack(trackId);
    const notesSet = this.activeTrackNotes.get(trackId);
    if (!notesSet) return;
    const trackKey = `loop_${trackId}`;
    for (const noteKey of notesSet) {
      const sep = noteKey.lastIndexOf(':');
      const inst = sep >= 0 ? noteKey.slice(0, sep) : this.audio.currentInst;
      const note = parseInt(sep >= 0 ? noteKey.slice(sep + 1) : noteKey, 10);
      if (!Number.isNaN(note)) {
        this.audio.releaseNote(note, { instOverride: inst, trackKey, force: true, fast: true });
        if (forceVisualOff || (this.audio.currentInst === inst && !this._isNoteHeldByOtherUnmutedTrack(trackId, inst, note))) {
          this.onVisualNoteOff(note);
        }
      }
      this._activeNoteCounts.delete(`${trackId}|${noteKey}`);
    }
    this.activeTrackNotes.delete(trackId);
  }

  _releaseAllTrackNotes() {
    this._clearVisualTimersForTrack(null);
    for (const trackId of [...this.activeTrackNotes.keys()]) {
      this._releaseTrackNotes(trackId, { forceVisualOff: true });
    }
    this.activeTrackNotes.clear();
    this._activeNoteCounts.clear();
  }

  _scheduleVisualForTrack(trackId, delayMs, fn) {
    if (delayMs <= 4) {
      const tr = this.tracks.find(t => t.id === trackId);
      if (this.isPlaying && tr && !tr.muted) fn();
      return;
    }
    const rec = { tid: null, trackId };
    rec.tid = setTimeout(() => {
      this.pendingVisualTimers.delete(rec);
      const tr = this.tracks.find(t => t.id === trackId);
      if (this.isPlaying && tr && !tr.muted) fn();
    }, delayMs);
    this.pendingVisualTimers.add(rec);
  }

  _scheduleTrackWindow(tr, segStart, segEnd, cycleEpochSec, nowSec) {
    if (tr.muted || segEnd <= segStart) return;
    const trackKey = `loop_${tr.id}`;
    for (const ev of tr.events) {
      if (ev.offsetMs >= segStart && ev.offsetMs < segEnd) {
        const whenSec = cycleEpochSec + ev.offsetMs / 1000;
        const delayMs = Math.max(0, (whenSec - nowSec) * 1000);
        const noteKey = `${tr.inst}:${ev.note}`;
        const countKey = `${tr.id}|${noteKey}`;

        if (ev.type === 'on') {
          let set = this.activeTrackNotes.get(tr.id);
          if (!set) { set = new Set(); this.activeTrackNotes.set(tr.id, set); }
          set.add(noteKey);
          this._activeNoteCounts.set(countKey, (this._activeNoteCounts.get(countKey) || 0) + 1);
          this.audio.playNote(ev.note, ev.vel, { when: whenSec, instOverride: tr.inst, trackKey });
          this._scheduleVisualForTrack(tr.id, delayMs, () => {
            if (this.audio.currentInst === tr.inst) this.onVisualNoteOn(ev.note, ev.vel);
          });
        } else {
          this.audio.releaseNote(ev.note, { when: whenSec, instOverride: tr.inst, trackKey });
          this._scheduleVisualForTrack(tr.id, delayMs, () => {
            const nextCount = (this._activeNoteCounts.get(countKey) || 1) - 1;
            if (nextCount <= 0) {
              this._activeNoteCounts.delete(countKey);
              this.activeTrackNotes.get(tr.id)?.delete(noteKey);
            } else {
              this._activeNoteCounts.set(countKey, nextCount);
            }
            if (this.audio.currentInst === tr.inst && !this._isNoteHeldByOtherUnmutedTrack(tr.id, tr.inst, ev.note)) {
              this.onVisualNoteOff(ev.note);
            }
          });
        }
      }
    }
  }

  recordUserEvent(type, note, vel = 0.85) {
    if (!this.isOverdubbing || !this.activeTrack || !this.audio.audioCtx || !this.loopDurationMs) return;
    const elapsedMs = (this.audio.audioCtx.currentTime - this.cycleStartAudioSec) * 1000;
    const offsetMs = ((elapsedMs % this.loopDurationMs) + this.loopDurationMs) % this.loopDurationMs;
    this.activeTrack.events.push({ offsetMs, type, note, vel });
  }

  startPlayback() {
    if (this.isPlaying || !this.audio.audioCtx) return;
    if (!this.loopDurationMs) this.loopDurationMs = this.getLoopDurationMs();
    this.isPlaying = true;
    this.cycleStartAudioSec = this.audio.audioCtx.currentTime;
    this.lastScheduledPosMs = 0;
    this.schedulerId = setInterval(() => this.scheduleLoopSlice(), 25);
    this.scheduleLoopSlice();
    this.emitState();
  }

  stop() {
    if (this.countInTimerId) { clearTimeout(this.countInTimerId); this.countInTimerId = null; }
    this.countInBeatsLeft = 0;
    if (this.isOverdubbing) this.finishActiveTrack();
    this.isPlaying = false;
    if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    this._releaseAllTrackNotes();
    this.emitState();
  }

  togglePlayback() {
    if (this.isPlaying) this.stop();
    else if (this.tracks.length > 0) this.startPlayback();
  }

  toggleTrackMute(id) {
    const tr = this.tracks.find(t => t.id === id);
    if (!tr) return;
    tr.muted = !tr.muted;
    if (tr.muted) {
      this._releaseTrackNotes(id);
    }
    this.emitState();
  }

  undoLastTrack() {
    if (this.isOverdubbing) {
      this.activeTrack = null;
      this.isOverdubbing = false;
    } else if (this.tracks.length > 0) {
      const removed = this.tracks.pop();
      if (removed) this._releaseTrackNotes(removed.id);
    }
    if (this.tracks.length === 0 && !this.isOverdubbing) this.stop();
    this.emitState();
  }

  clearAll() {
    this.stop();
    this.tracks = [];
    this.activeTrack = null;
    this.emitState();
  }

  exportMidiBlob() {
    if (!this.tracks.length) return null;
    const formatted = this.tracks
      .filter(t => !t.muted)
      .map(t => ({
        inst: t.inst,
        name: t.name,
        events: t.events.map(e => ({ timeMs: e.offsetMs, type: e.type, note: e.note, vel: e.vel }))
      }));
    return encodeSmfMidi(formatted, {
      bpm: this.audio.metroBpm || 100,
      beatsPerBar: this.audio.metroBeatsPerBar || 4
    });
  }

  getProgressRatio() {
    if (!this.isPlaying || !this.audio.audioCtx || !this.loopDurationMs) return 0;
    const elapsedMs = (this.audio.audioCtx.currentTime - this.cycleStartAudioSec) * 1000;
    return (((elapsedMs % this.loopDurationMs) + this.loopDurationMs) % this.loopDurationMs) / this.loopDurationMs;
  }

  scheduleLoopSlice() {
    if (!this.isPlaying || !this.audio.audioCtx || !this.loopDurationMs) return;
    const ctx = this.audio.audioCtx;
    const nowSec = ctx.currentTime;
    const lookaheadMs = 80;
    const durMs = this.loopDurationMs;

    const elapsedMs = (nowSec - this.cycleStartAudioSec) * 1000;
    let committedOnWrap = null;
    // Advance cycle epoch cleanly whenever a loop wraps
    if (elapsedMs >= durMs) {
      const wraps = Math.floor(elapsedMs / durMs);
      this.cycleStartAudioSec += (wraps * durMs) / 1000;
      this.lastScheduledPosMs = Math.max(0, this.lastScheduledPosMs - wraps * durMs);
      // Auto-commit overdub at the end of a full bar cycle if user already recorded notes
      if (this.isOverdubbing && this.activeTrack && this.activeTrack.events.length > 0) {
        committedOnWrap = this.finishActiveTrack();
      }
    }

    const curPosMs = Math.max(0, (nowSec - this.cycleStartAudioSec) * 1000);
    // If an overdubbed track just committed at wrap after [0..lastScheduledPosMs) was pre-scheduled
    // for earlier tracks, schedule its opening beat events immediately so beat 1 never drops.
    if (committedOnWrap && this.lastScheduledPosMs > 0) {
      this._scheduleTrackWindow(
        committedOnWrap,
        Math.max(0, curPosMs - 15),
        Math.min(durMs, this.lastScheduledPosMs),
        this.cycleStartAudioSec,
        nowSec
      );
    }

    const fromMs = this.lastScheduledPosMs;
    // Do NOT clamp toMs to durMs: look ahead seamlessly across the loop wrap boundary into [0..lookahead]
    const toMs = Math.min(fromMs + durMs, curPosMs + lookaheadMs);
    if (toMs <= fromMs) return;
    this.lastScheduledPosMs = toMs;

    const seg1End = Math.min(toMs, durMs);
    const hasWrap = toMs > durMs;
    const wrapStart = Math.max(0, fromMs - durMs);
    const wrapEnd = hasWrap ? Math.min(durMs, toMs - durMs) : 0;
    const nextCycleEpochSec = this.cycleStartAudioSec + durMs / 1000;

    for (const tr of this.tracks) {
      if (tr.muted) continue;
      if (fromMs < durMs && seg1End > fromMs) {
        this._scheduleTrackWindow(tr, fromMs, seg1End, this.cycleStartAudioSec, nowSec);
      }
      if (hasWrap && wrapEnd > wrapStart) {
        this._scheduleTrackWindow(tr, wrapStart, wrapEnd, nextCycleEpochSec, nowSec);
      }
    }
  }

  emitState() {
    this.onStateChange({
      isPlaying: this.isPlaying,
      isOverdubbing: this.isOverdubbing,
      countInBeatsLeft: this.countInBeatsLeft,
      bars: this.bars,
      tracks: this.tracks.map(t => ({ id: t.id, inst: t.inst, name: t.name, muted: t.muted, count: t.events.length }))
    });
  }

  dispose() {
    this.stop();
  }
}
