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
        if (!e.data.recording) {
          if (this.recording) this.flush();
          this.recording = false;
          this.port.postMessage({ flushed: true });
          return;
        }
        this.recording = true;
        this.offset = 0;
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
  guitar: 29,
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
const SMF_TYPE_ORDER = { off: 0, sustain: 1, on: 2 };

export function encodeSmfMidi(tracks, { bpm = 100, beatsPerBar = 4 } = {}) {
  const tpq = 480;
  const safeBpm = Math.max(30, Math.min(300, Number(bpm) || 100));
  const uspb = Math.round(60_000_000 / safeBpm);
  const msToTick = (ms) => Math.max(0, Math.round((ms / 1000) * (safeBpm / 60) * tpq));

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

  const melodicChannels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
  let melodicChIdx = 0;
  const textEnc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  validTracks.forEach((tr, idx) => {
    const isDrums = tr.inst === 'drums' || !!tr.isDrum;
    const ch = isDrums ? 9 : melodicChannels[melodicChIdx++ % melodicChannels.length];
    const prog = GM_PROGRAM_BY_INST[tr.inst] ?? 0;
    const tb = [];
    // Track name (UTF-8 + proper VLQ length)
    const rawName = String(tr.name || tr.inst || `Track ${idx + 1}`).slice(0, 64);
    const nameBytes = textEnc
      ? Array.from(textEnc.encode(rawName))
      : Array.from(rawName.replace(/[^\x20-\x7e]/g, '') || `Track ${idx + 1}`).map(c => c.charCodeAt(0));
    tb.push(0x00, 0xff, 0x03);
    writeVLQ(tb, nameBytes.length);
    for (let i = 0; i < nameBytes.length; i++) tb.push(nameBytes[i]);
    // Program change (skip on GM percussion channel 9)
    if (!isDrums) {
      tb.push(0x00, 0xc0 | ch, prog & 0x7f);
    }

    const sorted = [...tr.events]
      .filter(e => e && (e.type === 'on' || e.type === 'off' || e.type === 'sustain'))
      .map(e => ({ ...e, tick: msToTick(e.timeMs) }))
      .sort((a, b) => a.tick - b.tick || (SMF_TYPE_ORDER[a.type] ?? 1) - (SMF_TYPE_ORDER[b.type] ?? 1));

    let prevTick = 0;
    for (const ev of sorted) {
      const delta = Math.max(0, ev.tick - prevTick);
      prevTick = ev.tick;
      writeVLQ(tb, delta);
      if (ev.type === 'sustain') {
        tb.push(0xb0 | ch, 64, ev.value ?? (ev.on ? 127 : 0));
      } else {
        const note = Math.max(0, Math.min(127, Math.round(ev.note)));
        if (ev.type === 'on') {
          const vel = Math.max(1, Math.min(127, Math.round((ev.vel ?? 0.8) * 127)));
          tb.push(0x90 | ch, note, vel);
        } else {
          tb.push(0x80 | ch, note, 0);
        }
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
// 3D STAGE VIDEO EXPORT STUDIO (16:9 / 9:16 Compositor + MP4/WebM)
// ============================================================
export class StageVideoRecorder {
  constructor({ onTick, onFinish } = {}) {
    this.onTick = onTick || (() => {});
    this.onFinish = onFinish || (() => {});
    this.isRecording = false;
    this.recorder = null;
    this.chunks = [];
    this.blob = null;
    this.lastExt = 'webm';
    this.lastMimeType = 'video/webm';
    this.stream = null;
    this.timerId = null;
    this.startTime = 0;
    this._compCanvas = null;
    this._compCtx = null;
    this._compRaf = 0;
    this._compDrawFn = null;
    this._useExternalClock = false;
  }

  static isSupported() {
    return (
      typeof MediaRecorder !== 'undefined' &&
      typeof HTMLCanvasElement !== 'undefined' &&
      typeof HTMLCanvasElement.prototype.captureStream === 'function'
    );
  }

  static getPreferredFormat() {
    if (typeof MediaRecorder === 'undefined') {
      return { mimeType: '', ext: 'webm', label: 'WebM' };
    }
    const candidates = [
      { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4', label: 'MP4 (H.264)' },
      { mimeType: 'video/mp4;codecs=avc1,mp4a', ext: 'mp4', label: 'MP4 (H.264)' },
      { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' },
      { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM (VP9)' },
      { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM (VP8)' },
      { mimeType: 'video/webm;codecs=vp9', ext: 'webm', label: 'WebM' },
      { mimeType: 'video/webm', ext: 'webm', label: 'WebM' }
    ];
    return candidates.find(c => MediaRecorder.isTypeSupported(c.mimeType)) || { mimeType: '', ext: 'webm', label: 'WebM' };
  }

  static pickMimeType() {
    return StageVideoRecorder.getPreferredFormat().mimeType;
  }

  _stopCompositor() {
    if (this._compRaf) {
      cancelAnimationFrame(this._compRaf);
      this._compRaf = 0;
    }
    this._compDrawFn = null;
    this._useExternalClock = false;
    this._compCanvas = null;
    this._compCtx = null;
  }

  /**
   * Called synchronously right after Three.js renders each frame in animate(),
   * preventing black frames when preserveDrawingBuffer is false.
   */
  renderCompositorFrame() {
    if (this.isRecording && typeof this._compDrawFn === 'function') {
      this._compDrawFn(true);
    }
  }

  _startCompositor(sourceCanvas, opts) {
    const aspect = opts.aspect === '9:16' ? '9:16' : '16:9';
    const outW = aspect === '9:16' ? 1080 : 1920;
    const outH = aspect === '9:16' ? 1920 : 1080;
    const comp = document.createElement('canvas');
    const scale = opts.compact ? 2/3 : 1;
    comp.width = Math.round(outW*scale);
    comp.height = Math.round(outH*scale);
    const ctx = comp.getContext('2d', { alpha: false });
    ctx.scale(scale,scale);
    this._compCanvas = comp;
    this._drawCount = 0;
    let last = -Infinity;
    this._compCtx = ctx;

    const showTitleCard = opts.showTitleCard !== false;
    const showSpectrum = opts.showSpectrum !== false;
    const showSubtitles = opts.showSubtitles !== false;
    const getOverlayState = typeof opts.getOverlayState === 'function' ? opts.getOverlayState : (() => ({}));

    // Cache static vignette gradient once per recording session (zero per-frame gradient allocation!)
    const cachedVig = ctx.createLinearGradient(0, 0, 0, outH);
    cachedVig.addColorStop(0, 'rgba(6,6,10,0.46)');
    cachedVig.addColorStop(0.14, 'rgba(6,6,10,0)');
    cachedVig.addColorStop(0.76, 'rgba(6,6,10,0)');
    cachedVig.addColorStop(1, 'rgba(6,6,10,0.62)');

    const drawFrame = (fromExternal = false) => {
      if (!this.isRecording || !this._compCtx) return;
      if (fromExternal) this._useExternalClock = true;
      else if (this._useExternalClock) return;
      const now = performance.now();
      if (opts.compact && fromExternal && now-last < 30) return;
      if (fromExternal) {
        last = now;
        this._drawCount++;
      }
      const state = getOverlayState() || {};
      const sw = sourceCanvas.width || 1280;
      const sh = sourceCanvas.height || 720;

      // Center-cover crop from live WebGL stage canvas
      const srcRatio = sw / Math.max(1, sh);
      const dstRatio = outW / outH;
      let sx = 0, sy = 0, cw = sw, ch = sh;
      if (srcRatio > dstRatio) {
        cw = sh * dstRatio;
        sx = (sw - cw) * 0.5;
      } else {
        ch = sw / dstRatio;
        sy = (sh - ch) * 0.5;
      }
      ctx.fillStyle = '#09090d';
      ctx.fillRect(0, 0, outW, outH);
      try {
        ctx.drawImage(sourceCanvas, sx, sy, cw, ch, 0, 0, outW, outH);
      } catch {}

      // Subtle cinematic vignette & champagne-gold editorial frame hairline
      ctx.fillStyle = cachedVig;
      ctx.fillRect(0, 0, outW, outH);

      const inset = aspect === '9:16' ? 32 : 28;
      ctx.strokeStyle = 'rgba(218, 185, 118, 0.28)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(inset, inset, outW - inset * 2, outH - inset * 2);

      // Elegant top editorial header (Title + Brand watermark)
      if (showTitleCard) {
        const title = state.title || opts.title || '穹音 3D 乐器工坊';
        const subtitle = state.subtitle || opts.subtitle || 'QUYIN CONCERT WORKSHOP';
        ctx.save();
        ctx.fillStyle = 'rgba(245, 236, 218, 0.94)';
        ctx.font = aspect === '9:16'
          ? '600 42px "Noto Serif SC", "Songti SC", Georgia, serif'
          : '600 34px "Noto Serif SC", "Songti SC", Georgia, serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(title, inset + 32, inset + 26, outW - 2*inset - 260);

        ctx.fillStyle = 'rgba(218, 185, 118, 0.85)';
        ctx.font = aspect === '9:16'
          ? '500 22px system-ui, -apple-system, sans-serif'
          : '500 18px system-ui, -apple-system, sans-serif';
        ctx.fillText(subtitle, inset + 34, inset + (aspect === '9:16' ? 80 : 68));

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(218, 185, 118, 0.65)';
        ctx.font = '600 18px "Noto Serif SC", Georgia, serif';
        ctx.fillText('穹音 · QUYIN', outW - inset - 32, inset + 32);
        ctx.restore();
      }

      // Optional live Jianpu / Chord subtitle strip
      if (showSubtitles && state.noteLabel) {
        ctx.save();
        const pillY = outH - inset - (showSpectrum ? 154 : 84);
        const text = String(state.noteLabel).slice(0, 42);
        ctx.font = aspect === '9:16'
          ? '500 30px "Noto Serif SC", system-ui, sans-serif'
          : '500 24px "Noto Serif SC", system-ui, sans-serif';
        const tw = Math.min(outW - inset * 4, ctx.measureText(text).width + 54);
        const px = (outW - tw) * 0.5;
        ctx.fillStyle = 'rgba(12, 11, 16, 0.62)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(px, pillY - 24, tw, 48, 24);
        } else {
          ctx.rect(px, pillY - 24, tw, 48);
        }
        ctx.fill();
        ctx.strokeStyle = 'rgba(218, 185, 118, 0.42)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#f6ecd6';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, outW * 0.5, pillY, tw-34);
        ctx.restore();
      }

      // Optional understated champagne-gold mirrored spectrum visualizer along bottom edge
      if (showSpectrum && state.spectrum && state.spectrum.length > 0) {
        const spec = state.spectrum;
        const bars = aspect === '9:16' ? 36 : 56;
        const totalW = outW - inset * 2 - 96;
        const barW = totalW / (bars * 2);
        const baseY = outH - inset - 34;
        const maxH = aspect === '9:16' ? 88 : 68;
        ctx.save();
        for (let i = 0; i < bars; i++) {
          const val = spec[Math.min(spec.length - 1, Math.floor(i * 1.6))] / 255;
          const h = Math.max(2, Math.pow(val, 1.25) * maxH);
          const alpha = 0.28 + val * 0.65;
          ctx.fillStyle = `rgba(218, 185, 118, ${alpha.toFixed(2)})`;
          const rx = outW * 0.5 + i * barW;
          const lx = outW * 0.5 - (i + 1) * barW;
          ctx.fillRect(rx + 1, baseY - h, Math.max(2, barW - 2.5), h);
          ctx.fillRect(lx + 1, baseY - h, Math.max(2, barW - 2.5), h);
        }
        ctx.restore();
      }

      if (!this._useExternalClock) {
        this._compRaf = requestAnimationFrame(() => drawFrame(false));
      }
    };

    this._compDrawFn = drawFrame;
    // Draw initial frame synchronously before captureStream attaches
    this.isRecording = true;
    drawFrame(false);
    return comp;
  }

  start(canvasEl, audioStream, composeOpts = null) {
    if (!StageVideoRecorder.isSupported() || !canvasEl || this.isRecording) return false;
    const sessionId = (this._sessionId = (this._sessionId || 0) + 1);
    let localStream = null;
    try {
      const useCompositor = !!(composeOpts && composeOpts.compose !== false);
      const captureTarget = useCompositor ? this._startCompositor(canvasEl, composeOpts) : canvasEl;
      const videoStream = captureTarget.captureStream(composeOpts?.compact ? 30 : 60);
      const tracks = [...videoStream.getVideoTracks()];
      const audioTracks = audioStream ? audioStream.getAudioTracks() : [];
      if (audioTracks.length) tracks.push(...audioTracks);
      localStream = new MediaStream(tracks);
      this.stream = localStream;

      const hasAudio = audioTracks.length > 0;
      const allCandidates = hasAudio
        ? [
            { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
            { mimeType: 'video/mp4;codecs=avc1,mp4a', ext: 'mp4' },
            { mimeType: 'video/mp4', ext: 'mp4' },
            { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' },
            { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' },
            { mimeType: 'video/webm', ext: 'webm' },
            { mimeType: '', ext: 'webm' }
          ]
        : [
            { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
            { mimeType: 'video/mp4', ext: 'mp4' },
            { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
            { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
            { mimeType: 'video/webm', ext: 'webm' },
            { mimeType: '', ext: 'webm' }
          ];

      let rec = null;
      let chosenFmt = { mimeType: '', ext: 'webm' };
      for (const cand of allCandidates) {
        if (cand.mimeType && !MediaRecorder.isTypeSupported(cand.mimeType)) continue;
        try {
          const opts = cand.mimeType
            ? { mimeType: cand.mimeType, videoBitsPerSecond: composeOpts?.compact ? 3_500_000 : 7_500_000, ...(hasAudio ? { audioBitsPerSecond: 192_000 } : {}) }
            : {};
          const trial = new MediaRecorder(localStream, opts);
          trial.start(500);
          rec = trial;
          chosenFmt = cand;
          break;
        } catch {
          rec = null;
        }
      }
      if (!rec) throw new Error('No supported MediaRecorder codec');

      const sessionExt = chosenFmt.ext;
      const sessionMime = chosenFmt.mimeType || rec.mimeType || 'video/webm';
      const sessionChunks = [];
      this.lastExt = sessionExt;
      this.lastMimeType = sessionMime;
      this.chunks = sessionChunks;
      this.blob = null;
      this.recorder = rec;

      const releaseSessionStream = () => {
        try { localStream.getVideoTracks().forEach(t => t.stop()); } catch {}
        if (this.stream === localStream) this.stream = null;
      };

      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) sessionChunks.push(e.data);
      };
      rec.onerror = () => {
        const isCurrent = this._sessionId === sessionId && this.recorder === rec;
        releaseSessionStream();
        if (!isCurrent) return;
        this.isRecording = false;
        if (this.timerId) { clearInterval(this.timerId); this.timerId = null; }
        this._stopCompositor();
        this.onFinish(null, { ext: sessionExt, mimeType: sessionMime, error: true });
      };
      rec.onstop = () => {
        const isCurrent = this._sessionId === sessionId && this.recorder === rec;
        const outBlob = sessionChunks.length ? new Blob(sessionChunks, { type: sessionMime }) : null;
        sessionChunks.length = 0;
        releaseSessionStream();
        if (!isCurrent) return;
        this.blob = outBlob;
        this._stopCompositor();
        const elapsed = (performance.now()-this.startTime)/1000;
        const slow = useCompositor && elapsed>2 && this._drawCount/elapsed<15;
        this.onFinish(outBlob, { ext: sessionExt, mimeType: sessionMime, slow });
      };

      this.isRecording = true;
      this.startTime = performance.now();
      this.onTick(0);
      this.timerId = setInterval(() => {
        if (this.isRecording && this._sessionId === sessionId) this.onTick(performance.now() - this.startTime);
      }, 250);
      return true;
    } catch {
      this.isRecording = false;
      this._stopCompositor();
      if (localStream) {
        try { localStream.getVideoTracks().forEach(t => t.stop()); } catch {}
      }
      this.cleanupStream();
      return false;
    }
  }

  stop() {
    if (!this.isRecording) return;
    this.isRecording = false;
    if (this.timerId) { clearInterval(this.timerId); this.timerId = null; }
    this._stopCompositor();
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

    this.tracks = []; // [{ id, inst, name, muted, volume, pan, events: [{ offsetMs, type, note, vel }] }]
    this.bars = 4;
    this.quantizeGrid = 'off'; // 'off' | '8' | '16'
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
    this._recQuantizeShift = new Map();   // Map<note, { onOffsetMs, deltaMs }>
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

  setQuantize(grid) {
    this.quantizeGrid = ['off', '8', '16'].includes(grid) ? grid : 'off';
    this.emitState();
  }

  setTrackMix(id, { volume, pan } = {}) {
    const tr = this.tracks.find(t => t.id === id);
    if (!tr) return;
    if (typeof volume === 'number' && Number.isFinite(volume)) {
      tr.volume = Math.max(0, Math.min(1.4, volume));
    }
    if (typeof pan === 'number' && Number.isFinite(pan)) {
      tr.pan = Math.max(-0.7, Math.min(0.7, pan));
    }
    this.emitState();
  }

  addImportedTrack({ inst = 'piano', name = '简谱乐段', events = [], durationMs = 0 } = {}) {
    if (!events || !events.length) return null;
    if (!this.loopDurationMs || this.tracks.length === 0) {
      const bpm = this.audio.metroBpm || 100;
      const beats = this.audio.metroBeatsPerBar || 4;
      const barMs = (60_000 / bpm) * beats;
      const fitBars = Math.max(1, Math.min(16, Math.ceil((durationMs || barMs * this.bars) / barMs)));
      this.bars = fitBars;
      this.loopDurationMs = Math.round(barMs * fitBars);
    }
    const dur = this.loopDurationMs;
    // Pair note-on/note-off cleanly and clamp to [0, dur - 12] so notes never wrap backwards across boundaries
    const sortedSrc = [...events]
      .filter(e => e.type === 'on' || e.type === 'off')
      .sort((a, b) => a.timeMs - b.timeMs || (SMF_TYPE_ORDER[a.type] ?? 1) - (SMF_TYPE_ORDER[b.type] ?? 1));
    const openOns = new Map();
    const mapped = [];
    for (const e of sortedSrc) {
      if (e.type === 'on') {
        if (e.timeMs >= dur - 20) continue;
        const onMs = Math.max(0, Math.min(dur - 24, e.timeMs));
        if (!openOns.has(e.note)) openOns.set(e.note, []);
        openOns.get(e.note).push(onMs);
        mapped.push({ offsetMs: onMs, type: 'on', note: e.note, vel: e.vel ?? 0.82 });
      } else if (e.type === 'off') {
        const arr = openOns.get(e.note);
        if (!arr || !arr.length) continue;
        const onMs = arr.shift();
        const offMs = Math.max(onMs + 35, Math.min(dur - 8, e.timeMs));
        mapped.push({ offsetMs: offMs, type: 'off', note: e.note, vel: 0 });
      }
    }
    openOns.forEach((arr, note) => {
      arr.forEach(onMs => {
        mapped.push({ offsetMs: Math.max(onMs + 35, dur - 8), type: 'off', note, vel: 0 });
      });
    });
    mapped.sort((a, b) => a.offsetMs - b.offsetMs || (SMF_TYPE_ORDER[a.type] ?? 1) - (SMF_TYPE_ORDER[b.type] ?? 1));
    const tr = {
      id: this.nextTrackId++,
      inst,
      name,
      muted: false,
      volume: 1.0,
      pan: 0,
      events: mapped
    };
    this.tracks.push(tr);
    this.audio.preloadInstrument?.(inst).catch(() => {});
    this.emitState();
    return tr;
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

    // Fresh loop: preserve locked loopDurationMs when existing tracks are already recorded
    if (!this.loopDurationMs || this.tracks.length === 0) {
      this.loopDurationMs = this.getLoopDurationMs();
    }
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
      volume: 1.0,
      pan: 0,
      events: []
    };
    this.isOverdubbing = true;
    this._recQuantizeShift.clear();
    this.emitState();
  }

  finishActiveTrack() {
    let committed = null;
    if (this.activeTrack) {
      if (this.activeTrack.events.length > 0) {
        // Auto-close any still-held notes strictly AFTER their note-on so off never sorts before on
        const openStacks = new Map();
        const maxOff = Math.max(40, (this.loopDurationMs || 1000) - 8);
        for (const ev of this.activeTrack.events) {
          if (ev.type === 'on') {
            let arr = openStacks.get(ev.note);
            if (!arr) { arr = []; openStacks.set(ev.note, arr); }
            arr.push(ev.offsetMs);
          } else if (ev.type === 'off') {
            openStacks.get(ev.note)?.shift();
          }
        }
        for (const [note, arr] of openStacks.entries()) {
          for (const onMs of arr) {
            const closeOffset = Math.min(maxOff, Math.max(onMs + 40, maxOff - 4));
            this.activeTrack.events.push({ offsetMs: closeOffset, type: 'off', note, vel: 0 });
          }
        }
        this.activeTrack.events.sort((a, b) => a.offsetMs - b.offsetMs || (SMF_TYPE_ORDER[a.type] ?? 1) - (SMF_TYPE_ORDER[b.type] ?? 1));
        this.tracks.push(this.activeTrack);
        committed = this.activeTrack;
      }
      this.activeTrack = null;
    }
    this.isOverdubbing = false;
    this._recQuantizeShift.clear();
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
        if (forceVisualOff || ((this.audio.currentInst === inst || this.audio.ensembleInsts?.includes(inst)) && !this._isNoteHeldByOtherUnmutedTrack(trackId, inst, note))) {
          this.onVisualNoteOff(note, inst);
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
    if (delayMs <= 4 && this.pendingVisualTimers.size === 0) {
      const tr = this.tracks.find(t => t.id === trackId);
      if (this.isPlaying && tr && !tr.muted) fn();
      return;
    }
    const rec = { tid: null, trackId };
    rec.tid = setTimeout(() => {
      this.pendingVisualTimers.delete(rec);
      const tr = this.tracks.find(t => t.id === trackId);
      if (this.isPlaying && tr && !tr.muted) fn();
    }, Math.max(0, Math.round(delayMs)));
    this.pendingVisualTimers.add(rec);
  }

  _scheduleTrackWindow(tr, segStart, segEnd, cycleEpochSec, nowSec) {
    if (tr.muted || segEnd <= segStart) return;
    const trackKey = `loop_${tr.id}`;
    const effPan = (typeof tr.pan === 'number' && Math.abs(tr.pan) > 0.01) ? tr.pan : null;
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
          this.audio.playNote(ev.note, ev.vel, {
            when: whenSec,
            instOverride: tr.inst,
            trackKey,
            gainScale: tr.volume ?? 1.0,
            pan: effPan
          });
          this._scheduleVisualForTrack(tr.id, delayMs, () => {
            if (this.audio.currentInst === tr.inst || this.audio.ensembleInsts?.includes(tr.inst)) {
              this.onVisualNoteOn(ev.note, ev.vel, tr.inst);
            }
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
            if ((this.audio.currentInst === tr.inst || this.audio.ensembleInsts?.includes(tr.inst)) && !this._isNoteHeldByOtherUnmutedTrack(tr.id, tr.inst, ev.note)) {
              this.onVisualNoteOff(ev.note, tr.inst);
            }
          });
        }
      }
    }
  }

  recordUserEvent(type, note, vel = 0.85) {
    if (!this.isOverdubbing || !this.activeTrack || !this.audio.audioCtx || !this.loopDurationMs) return;
    const durMs = this.loopDurationMs;
    const elapsedMs = (this.audio.audioCtx.currentTime - this.cycleStartAudioSec) * 1000;
    const rawOffsetMs = ((elapsedMs % durMs) + durMs) % durMs;
    let offsetMs = rawOffsetMs;
    if (type === 'on') {
      if (this.quantizeGrid !== 'off') {
        const beats = this.audio.metroBeatsPerBar || 4;
        const subdiv = this.quantizeGrid === '16' ? 4 : 2;
        const totalSteps = Math.max(1, this.bars * beats * subdiv);
        const stepMs = durMs / totalSteps;
        const snapped = Math.round(rawOffsetMs / stepMs) * stepMs;
        offsetMs = snapped >= durMs - 40 ? 0 : Math.max(0, Math.min(durMs - 55, snapped));
      } else {
        offsetMs = Math.max(0, Math.min(durMs - 55, rawOffsetMs));
      }
      this._recQuantizeShift.set(note, { onOffsetMs: offsetMs, rawOnElapsedMs: elapsedMs });
    } else if (type === 'off') {
      const rec = this._recQuantizeShift.get(note);
      if (rec) {
        this._recQuantizeShift.delete(note);
        const heldDur = Math.max(45, Math.min(durMs - 16, elapsedMs - rec.rawOnElapsedMs));
        offsetMs = Math.min(durMs - 8, rec.onOffsetMs + heldDur);
      } else {
        return; // Ignore orphaned note-off without a recorded note-on in this loop track
      }
    }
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
        0,
        Math.min(durMs, this.lastScheduledPosMs),
        this.cycleStartAudioSec,
        nowSec
      );
    }

    let fromMs = this.lastScheduledPosMs;
    // After tab sleep, cleanly release any held loop voices before jumping forward so notes never drone
    if (fromMs < curPosMs - 140) {
      this._releaseAllTrackNotes();
      fromMs = curPosMs;
    }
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
      quantizeGrid: this.quantizeGrid,
      tracks: this.tracks.map(t => ({
        id: t.id,
        inst: t.inst,
        name: t.name,
        muted: t.muted,
        volume: t.volume ?? 1.0,
        pan: t.pan ?? 0,
        count: t.events.length
      }))
    });
  }

  dispose() {
    this.stop();
  }
}
