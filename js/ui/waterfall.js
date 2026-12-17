/**
 * 2D Canvas Note Waterfall, Live Rising User Ribbons & Real-Time Audio Spectrum.
 */

import { BLACK_SEMIS } from '../constants.js';

export class WaterfallVisualizer {
  constructor(wrapEl, canvasEl, { pianoHudEl, pianoHudWrapEl, midiToKeyRatio } = {}) {
    this.wrapEl = wrapEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.pianoHudEl = pianoHudEl;
    this.pianoHudWrapEl = pianoHudWrapEl;
    this.midiToKeyRatio = midiToKeyRatio || new Map();

    this.enabled = true;
    this.collapsed = false;
    this.currentInst = 'piano';
    this.usePianoLayout = true;
    this.isDrumsMode = false;
    this.w = 0;
    this.h = 0;
    this._lastStaticKey = '';
    this._dirtyVersion = 0;
    this._themeKey = 'gold';
    this.cachedStripBaseLeft = 0;
    this.cachedStripW = 0;
    this.specGradGold = null;
    this.specGradCyan = null;
    this.themePalette = {
      primary: ['rgba(244, 198, 114, 0.30)', 'rgba(255, 228, 173, 0.04)', 'rgba(255, 228, 173, 0.45)', 'rgba(244, 198, 114, 0.84)'],
      secondary: ['rgba(76, 194, 255, 0.24)', 'rgba(125, 211, 252, 0.03)', 'rgba(125, 211, 252, 0.38)', 'rgba(76, 194, 255, 0.78)'],
      horizon: 'rgba(244, 198, 114, 0.22)'
    };
    this._isCleanIdle = false;
    this._idleSince = 0;
    this._wrapIdle = true;
    this._rangeCache = null;
    this.liveRibbons = [];

    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeTimer = 0;
      this._ro = new ResizeObserver(() => {
        if (!this.wrapEl) return;
        const rect = this.wrapEl.getBoundingClientRect();
        // Skip intermediate heights during collapse/expand CSS transition to avoid clearing canvas every frame
        if (rect.height > 2 && rect.height < 40 && Math.abs(rect.width - this.w) < 2) return;
        if (this._resizeTimer) cancelAnimationFrame(this._resizeTimer);
        this._resizeTimer = requestAnimationFrame(() => {
          this._resizeTimer = 0;
          this.resize();
        });
      });
      if (this.wrapEl) this._ro.observe(this.wrapEl);
      if (this.pianoHudWrapEl) this._ro.observe(this.pianoHudWrapEl);
    }
  }

  setState({ enabled, collapsed, currentInst, usePianoLayout, isDrumsMode } = {}) {
    if (typeof enabled === 'boolean') this.enabled = enabled;
    if (typeof collapsed === 'boolean') this.collapsed = collapsed;
    if (typeof currentInst === 'string') {
      this.currentInst = currentInst;
      if (typeof usePianoLayout !== 'boolean') this.usePianoLayout = currentInst === 'piano';
      if (typeof isDrumsMode !== 'boolean') this.isDrumsMode = currentInst === 'drums';
    }
    if (typeof usePianoLayout === 'boolean') this.usePianoLayout = usePianoLayout;
    if (typeof isDrumsMode === 'boolean') this.isDrumsMode = isDrumsMode;
    this.markDirty();
  }

  markDirty() {
    this._rangeCache = null;
    this._dirtyVersion = (this._dirtyVersion + 1) | 0;
    this._lastStaticKey = '';
  }

  releaseAllUserNotes() {
    const now = performance.now();
    for (let i = 0; i < this.liveRibbons.length; i++) {
      if (this.liveRibbons[i].endTime === null) {
        this.liveRibbons[i].endTime = now;
      }
    }
    this._lastStaticKey = '';
  }

  pushUserNoteOn(midi) {
    this.liveRibbons.push({
      midi,
      startTime: performance.now(),
      endTime: null,
      isBlack: BLACK_SEMIS.has(((midi % 12) + 12) % 12)
    });
    if (this.liveRibbons.length > 64) this.liveRibbons.shift();
  }

  pushUserNoteOff(midi) {
    const now = performance.now();
    for (let i = this.liveRibbons.length - 1; i >= 0; i--) {
      if (this.liveRibbons[i].midi === midi && this.liveRibbons[i].endTime === null) {
        this.liveRibbons[i].endTime = now;
        break;
      }
    }
  }

  syncMetrics() {
    this._rangeCache = null;
    if (!this.wrapEl || !this.canvasEl) return;
    const canvasRect = this.canvasEl.getBoundingClientRect();
    if (canvasRect.width > 0 && canvasRect.height > 0) {
      this.w = canvasRect.width;
      this.h = canvasRect.height;
    }
    if (this.pianoHudEl && this.pianoHudWrapEl) {
      const stripRect = this.pianoHudEl.getBoundingClientRect();
      if (stripRect.width > 0) {
        this.cachedStripBaseLeft = stripRect.left - canvasRect.left + this.pianoHudWrapEl.scrollLeft;
        this.cachedStripW = stripRect.width;
      }
    }
  }

  setTheme(themeKey) {
    const key = themeKey === 'moonlight' ? 'mirror_lake' : (themeKey === 'sunset' ? 'spring_sakura' : themeKey);
    this._themeKey = key;
    this._lastStaticKey = '';
    const palettes = {
      gold: {
        primary: ['rgba(244, 198, 114, 0.30)', 'rgba(255, 228, 173, 0.04)', 'rgba(255, 228, 173, 0.48)', 'rgba(244, 198, 114, 0.86)'],
        secondary: ['rgba(76, 194, 255, 0.24)', 'rgba(125, 211, 252, 0.03)', 'rgba(125, 211, 252, 0.38)', 'rgba(76, 194, 255, 0.80)'],
        horizon: 'rgba(244, 198, 114, 0.24)'
      },
      moon_sakura: {
        primary: ['rgba(248, 180, 212, 0.30)', 'rgba(253, 226, 240, 0.04)', 'rgba(253, 226, 240, 0.50)', 'rgba(248, 180, 212, 0.86)'],
        secondary: ['rgba(147, 197, 253, 0.26)', 'rgba(191, 219, 254, 0.03)', 'rgba(191, 219, 254, 0.44)', 'rgba(147, 197, 253, 0.82)'],
        horizon: 'rgba(248, 180, 212, 0.26)'
      },
      mirror_lake: {
        primary: ['rgba(124, 200, 255, 0.30)', 'rgba(186, 230, 253, 0.04)', 'rgba(191, 219, 254, 0.50)', 'rgba(124, 200, 255, 0.86)'],
        secondary: ['rgba(167, 139, 250, 0.26)', 'rgba(196, 181, 253, 0.03)', 'rgba(221, 214, 254, 0.42)', 'rgba(167, 139, 250, 0.82)'],
        horizon: 'rgba(124, 200, 255, 0.26)'
      },
      emerald: {
        primary: ['rgba(74, 232, 195, 0.30)', 'rgba(167, 243, 208, 0.04)', 'rgba(167, 243, 208, 0.50)', 'rgba(74, 232, 195, 0.86)'],
        secondary: ['rgba(244, 198, 114, 0.24)', 'rgba(254, 240, 138, 0.03)', 'rgba(254, 240, 138, 0.40)', 'rgba(244, 198, 114, 0.80)'],
        horizon: 'rgba(74, 232, 195, 0.26)'
      },
      spring_sakura: {
        primary: ['rgba(251, 166, 152, 0.32)', 'rgba(255, 224, 214, 0.04)', 'rgba(255, 224, 214, 0.52)', 'rgba(251, 166, 152, 0.88)'],
        secondary: ['rgba(252, 211, 77, 0.26)', 'rgba(254, 240, 138, 0.03)', 'rgba(254, 240, 138, 0.42)', 'rgba(252, 211, 77, 0.82)'],
        horizon: 'rgba(251, 166, 152, 0.26)'
      },
      baroque_library: {
        primary: ['rgba(242, 184, 92, 0.32)', 'rgba(254, 232, 186, 0.04)', 'rgba(254, 232, 186, 0.50)', 'rgba(242, 184, 92, 0.88)'],
        secondary: ['rgba(217, 119, 6, 0.26)', 'rgba(253, 186, 116, 0.03)', 'rgba(253, 186, 116, 0.42)', 'rgba(245, 158, 11, 0.82)'],
        horizon: 'rgba(242, 184, 92, 0.26)'
      }
    };
    this.themePalette = palettes[key] || palettes.gold;
    this._rebuildGradients();
    this._isCleanIdle = false;
  }

  _rebuildGradients() {
    if (!this.h) return;
    this.specGradGold = this.ctx.createLinearGradient(0, this.h, 0, this.h * 0.20);
    this.specGradGold.addColorStop(0, this.themePalette.primary[0]);
    this.specGradGold.addColorStop(1, this.themePalette.primary[1]);

    this.specGradCyan = this.ctx.createLinearGradient(0, this.h, 0, this.h * 0.20);
    this.specGradCyan.addColorStop(0, this.themePalette.secondary[0]);
    this.specGradCyan.addColorStop(1, this.themePalette.secondary[1]);
  }

  resize() {
    if (!this.wrapEl || !this.canvasEl) return;
    const rect = this.wrapEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.floor(rect.width * dpr);
    const height = Math.floor(rect.height * dpr);
    if (this._dpr === dpr && this.canvasEl.width === width && this.canvasEl.height === height) {
      this.syncMetrics();
      this.markDirty();
      return;
    }
    this._dpr = dpr;
    this.w = rect.width;
    this.h = rect.height;
    if (this.canvasEl.width !== width) this.canvasEl.width = width;
    if (this.canvasEl.height !== height) this.canvasEl.height = height;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._rebuildGradients();
    this._isCleanIdle = false;
    this.markDirty();
    this.syncMetrics();
  }

  _getPianoRangeInfo() {
    const map = this.midiToKeyRatio;
    if (!map || map.size === 0) return null;
    if (
      this._rangeCache &&
      this._rangeCache.size === map.size &&
      map.has(this._rangeCache.minMidi) &&
      map.has(this._rangeCache.maxMidi)
    ) {
      return this._rangeCache;
    }
    let minMidi = Infinity;
    let maxMidi = -Infinity;
    let minEntry = null;
    let maxEntry = null;
    let whiteW = 0;
    let blackW = 0;
    map.forEach((entry, m) => {
      if (m < minMidi) { minMidi = m; minEntry = entry; }
      if (m > maxMidi) { maxMidi = m; maxEntry = entry; }
      const isBlack = BLACK_SEMIS.has(((m % 12) + 12) % 12);
      if (isBlack && !blackW) blackW = entry[1];
      if (!isBlack && !whiteW) whiteW = entry[1];
    });
    const span = Math.max(1, maxMidi - minMidi);
    const stepRatio = (maxEntry[0] - minEntry[0]) / span;
    this._rangeCache = {
      size: map.size,
      minMidi,
      maxMidi,
      minCenter: minEntry[0],
      maxCenter: maxEntry[0],
      stepRatio,
      whiteW: whiteW || minEntry[1] || 0.016,
      blackW: blackW || minEntry[1] * 0.65 || 0.011
    };
    return this._rangeCache;
  }

  _getNoteScreenX(midi, stripLeftOffset, stripW) {
    if (this.usePianoLayout) {
      const entry = this.midiToKeyRatio.get(midi);
      if (entry) {
        return [stripLeftOffset + entry[0] * stripW, Math.max(4, entry[1] * stripW - 1.5)];
      }
      const range = this._getPianoRangeInfo();
      if (range) {
        const isBlack = BLACK_SEMIS.has(((midi % 12) + 12) % 12);
        const wRatio = isBlack ? range.blackW : range.whiteW;
        // Extrapolate linearly from the visible keyboard's actual [minMidi, maxMidi] range
        // so notes outside the 36-key window fall cleanly outside the visible strip.
        let ratio;
        if (midi < range.minMidi) {
          ratio = Math.min(-wRatio * 0.6, range.minCenter - (range.minMidi - midi) * range.stepRatio);
        } else {
          ratio = Math.max(1 + wRatio * 0.6, range.maxCenter + (midi - range.maxMidi) * range.stepRatio);
        }
        return [stripLeftOffset + ratio * stripW, Math.max(4, wRatio * stripW - 1.5)];
      }
      const fallbackRatio = (midi - 21) / 87;
      return [stripLeftOffset + fallbackRatio * stripW, Math.max(4, 0.014 * stripW - 1.5)];
    }
    const frac = Math.max(0.02, Math.min(0.98, (midi - 36) / 60));
    return [frac * this.w, Math.max(6, this.w * 0.016)];
  }

  _drawRoundedBar(x, y, w, h, r) {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    this.ctx.beginPath();
    if (this.ctx.roundRect) this.ctx.roundRect(x, y, w, h, rad);
    else this.ctx.rect(x, y, w, h);
    this.ctx.fill();
  }

  draw(spec, playbackClock, energy = 0) {
    if (this.collapsed || !this.enabled) return;

    const hasSpans = !!(playbackClock && playbackClock.notesSpan.length && (playbackClock.isPlaying || playbackClock.playheadMs > 0));
    const isSilentIdle = !hasSpans && this.liveRibbons.length === 0 && energy < 0.006;

    if (this.wrapEl) {
      if (!isSilentIdle) {
        this._idleSince = 0;
        if (this._wrapIdle) {
          this._wrapIdle = false;
          this.wrapEl.classList.remove('is-idle');
          requestAnimationFrame(() => this.resize());
        }
      } else {
        const now = performance.now();
        if (!this._idleSince) this._idleSince = now;
        if (!this._wrapIdle && now - this._idleSince > 1100) {
          this._wrapIdle = true;
          this.wrapEl.classList.add('is-idle');
        }
      }
    }

    const w = this.w, h = this.h;
    if (!w || !h) return;
    if (isSilentIdle && this._isCleanIdle) return;

    // Skip 60fps redraw when playback is paused with no live ribbons or audio spectrum energy
    if (!isSilentIdle && (!playbackClock || !playbackClock.isPlaying) && this.liveRibbons.length === 0 && energy < 0.004) {
      const scrollL = this.pianoHudWrapEl ? Math.round(this.pianoHudWrapEl.scrollLeft) : 0;
      const staticKey = `${Math.round(playbackClock?.playheadMs || 0)}|${scrollL}|${w}x${h}|${this._themeKey}|${this.usePianoLayout}|${this.isDrumsMode}|${this._dirtyVersion}`;
      if (staticKey === this._lastStaticKey) return;
      this._lastStaticKey = staticKey;
    } else {
      this._lastStaticKey = '';
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    // 1) Real-time spectrum bars
    if (spec && energy >= 0.004) {
      const bars = Math.min(44, spec.length);
      const barW = w / bars;
      for (let i = 0; i < bars; i++) {
        const val = spec[i] / 255;
        if (val < 0.025) continue;
        const bh = Math.max(2, val * h * 0.74);
        ctx.fillStyle = (i & 1) === 0 ? (this.specGradGold || this.themePalette.primary[0]) : (this.specGradCyan || this.themePalette.secondary[0]);
        const bx = i * barW + 1;
        const bw = Math.max(1.5, barW - 2);
        ctx.fillRect(bx, h - bh, bw, bh);
        ctx.fillStyle = (i & 1) === 0 ? this.themePalette.primary[2] : this.themePalette.secondary[2];
        ctx.fillRect(bx, h - bh, bw, 1.5);
      }
    }

    ctx.fillStyle = this.themePalette.horizon;
    ctx.fillRect(0, h - 1.5, w, 1.5);

    if (isSilentIdle) {
      this._isCleanIdle = true;
      return;
    }
    this._isCleanIdle = false;

    const stripLeftOffset = this.cachedStripBaseLeft - (this.pianoHudWrapEl ? this.pianoHudWrapEl.scrollLeft : 0);
    const stripW = this.cachedStripW || w;

    // 2) Live User-Played Rising Ribbons
    const nowPerf = performance.now();
    const riseMs = 1500;
    for (let i = this.liveRibbons.length - 1; i >= 0; i--) {
      const r = this.liveRibbons[i];
      const endT = r.endTime ?? nowPerf;
      if (nowPerf - endT > riseMs) { this.liveRibbons.splice(i, 1); continue; }
      const [cx, nw] = this._getNoteScreenX(r.midi, stripLeftOffset, stripW);
      if (cx + nw * 0.5 < 0 || cx - nw * 0.5 > w) continue;
      if (this.usePianoLayout && this.midiToKeyRatio.size > 0 && !this.midiToKeyRatio.has(r.midi)) {
        if (cx + nw * 0.5 <= stripLeftOffset || cx - nw * 0.5 >= stripLeftOffset + stripW) continue;
      }
      const yBottom = h * (1 - (nowPerf - endT) / riseMs);
      const yTop = h * (1 - (nowPerf - r.startTime) / riseMs);
      const barY = Math.max(0, yTop);
      const barH = Math.max(4, Math.min(h, yBottom) - barY);
      const alpha = Math.max(0.14, 1 - (nowPerf - endT) / riseMs);
      ctx.fillStyle = r.isBlack
        ? `rgba(76, 194, 255, ${(alpha * 0.78).toFixed(2)})`
        : `rgba(71, 227, 191, ${(alpha * 0.84).toFixed(2)})`;
      this._drawRoundedBar(cx - nw * 0.5, barY, nw, barH, 3);
      if (r.endTime === null) {
        ctx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.45).toFixed(2)})`;
        ctx.fillRect(cx - nw * 0.42, Math.max(barY, h - 3), nw * 0.84, 2);
      }
    }

    // 3) Falling MIDI Score Waterfall
    if (!playbackClock || !playbackClock.notesSpan.length) return;
    const lookaheadMs = 2200;
    const nowMs = playbackClock.playheadMs;
    const spanList = playbackClock.notesSpan;
    const practice = playbackClock.practice;
    const minStartThreshold = nowMs - (playbackClock.maxNoteDurMs || 2000) - 100;

    let lo = 0, hi = spanList.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (spanList[mid].startMs < minStartThreshold) lo = mid + 1;
      else hi = mid;
    }

    for (let i = lo; i < spanList.length; i++) {
      const n = spanList[i];
      if (n.startMs > nowMs + lookaheadMs) break;
      if (n.endMs < nowMs - 40) continue;
      if (n.isDrum && !this.isDrumsMode) continue;

      const [cx, nw] = this._getNoteScreenX(n.midi, stripLeftOffset, stripW);
      if (cx + nw * 0.5 < 0 || cx - nw * 0.5 > w) continue;
      if (this.usePianoLayout && this.midiToKeyRatio.size > 0 && !this.midiToKeyRatio.has(n.midi)) {
        if (cx + nw * 0.5 <= stripLeftOffset || cx - nw * 0.5 >= stripLeftOffset + stripW) continue;
      }

      const yBottom = h * (1 - (n.startMs - nowMs) / lookaheadMs);
      const yTop = h * (1 - (n.endMs - nowMs) / lookaheadMs);
      const barY = Math.max(0, yTop);
      const barH = Math.max(4, Math.min(h, yBottom) - barY);

      const isBlack = BLACK_SEMIS.has(((n.midi % 12) + 12) % 12);
      const isTrackMuted = typeof playbackClock.isTrackAudible === 'function' && !playbackClock.isTrackAudible(n.trackIndex ?? n.track ?? 0);
      const isWaitingNote = !isTrackMuted && practice.waitMode && practice.pendingNotes.has(n.midi) && Math.abs(n.startMs - nowMs) < 90;
      const isHit = !isTrackMuted && n.startMs <= nowMs && n.endMs >= nowMs;
      const isAccompHand = practice.waitMode && practice.handMode !== 'both' && n.hand !== practice.handMode;

      if (isTrackMuted) ctx.fillStyle = isBlack ? 'rgba(100, 116, 139, 0.22)' : 'rgba(148, 163, 184, 0.20)';
      else if (isWaitingNote) ctx.fillStyle = '#47e3bf';
      else if (isAccompHand) ctx.fillStyle = isBlack ? 'rgba(139, 92, 246, 0.36)' : 'rgba(148, 163, 184, 0.38)';
      else if (isHit) ctx.fillStyle = isBlack ? '#93dcff' : '#ffebb8';
      else ctx.fillStyle = isBlack ? this.themePalette.secondary[3] : this.themePalette.primary[3];

      this._drawRoundedBar(cx - nw * 0.5, barY, nw, barH, 3);

      if (isHit || isWaitingNote) {
        ctx.fillStyle = isWaitingNote ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.50)';
        ctx.fillRect(cx - nw * 0.42, Math.min(h - 2.5, barY + barH - 2.5), nw * 0.84, 2);
      }
    }
  }

  dispose() {
    if (this._resizeTimer) cancelAnimationFrame(this._resizeTimer);
    try { this._ro?.disconnect(); } catch {}
  }
}
