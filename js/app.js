/**
 * QuYin 3D Instrument Workshop — Main Application Controller
 * Features:
 * - Instant First-Paint Lazy Loading (202KB Piano GLB + core-first samples)
 * - Full Desktop & Mobile Responsive UX (scrim slide-over drawer, multi-touch keys, safe areas)
 * - One-Tap Golden-8 Chord Accompaniment Pads (Arpeggio Strum / Block Chord)
 * - Dual-Layer Symphonic Ensemble (layer Violin / Harp / Dizi / Piano)
 * - Real-Time Audio Spectrum + 3D Audio-Reactive Stage Halo + Live Playing Ribbons
 * - Practice Wait-for-Note Mode + A-B Phrase Looping + Precision Metronome + AudioWorklet WAV
 */

import * as THREE from 'three';
import {
  BLACK_SEMIS,
  CHORD_PADS,
  CODE_TO_WHITE_MIDI,
  HAS_SHARP,
  INST_INFO,
  INSTRUMENTS,
  LYRE_ROWS,
  MIDI_TO_LABEL,
  NOTE_NAMES,
  SOLFEGE,
  midiToName
} from './constants.js';
import { ConcertAudioEngine } from './audio-engine.js';
import { BUILTIN_MIDIS, detectChord, parseMidiFile, prepareMidiPerformance } from './midi-engine.js';
import { ScoreRenderer } from './score-renderer.js';
import { ConcertStage3D } from './stage-3d.js';

const PREF_KEY = 'quyin_workshop_prefs_v4';
const CAM_ORDER = ['player', 'closeup', 'detail', 'stage'];

let isPageClosing = false;
let isBackgroundPaused = false;
let rafId = null;
let midiAccessRef = null;
const pageAbort = new AbortController();

function setStatusText(msg) {
  if (isPageClosing) return;
  const el = document.getElementById('modelStatus');
  if (el) el.textContent = msg;
}

function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function syncSliderVisual(el) {
  if (!el) return;
  const min = parseFloat(el.min || '0');
  const max = parseFloat(el.max || '100');
  const val = parseFloat(el.value || '0');
  const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
  el.style.setProperty('--slider-progress', `${pct.toFixed(2)}%`);
}

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {}; }
  catch { return {}; }
}

function savePrefs(patch) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify({ ...loadPrefs(), ...patch })); }
  catch {}
}

// ============================================================
// 1. INITIALIZE AUDIO ENGINE & 3D STAGE
// ============================================================
const metroDotsEl = document.getElementById('metroDots');
function rebuildMetroDots(beats) {
  if (!metroDotsEl) return;
  metroDotsEl.innerHTML = '';
  for (let i = 0; i < beats; i++) {
    const d = document.createElement('span');
    d.className = 'metro-dot';
    metroDotsEl.appendChild(d);
  }
}
rebuildMetroDots(4);

const stageLoaderEl = document.getElementById('stageLoader');
const stageLoaderText = document.getElementById('stageLoaderText');

const audio = new ConcertAudioEngine({
  abortSignal: pageAbort.signal,
  onStatus: setStatusText,
  onMetroBeat: (beatIdx, total) => {
    const dots = metroDotsEl?.querySelectorAll('.metro-dot') || [];
    if (dots.length !== total) rebuildMetroDots(total);
    metroDotsEl?.querySelectorAll('.metro-dot').forEach((dot, i) => {
      dot.classList.toggle('lit', beatIdx >= 0 && i === beatIdx);
      dot.classList.toggle('accent', beatIdx === 0 && i === 0);
    });
  },
  onRecTick: (ms) => {
    const txt = `■ ${fmtTime(ms)}`;
    const b1 = document.getElementById('btnRec');
    const b2 = document.getElementById('btnRecMobile');
    if (audio.isRecording) {
      if (b1) b1.textContent = txt;
      if (b2) b2.textContent = txt;
    }
  }
});

let currentInst = 'piano';

const stage = new ConcertStage3D(document.getElementById('stage3d'), {
  onNoteOn: (midi, vel) => triggerNoteOn(midi, vel, true),
  onNoteOff: (midi) => triggerNoteOff(midi),
  onModelState: (inst, state, pct) => {
    if (inst !== currentInst) return;
    const label = INST_INFO[inst]?.name || inst;
    if (state === 'loading') {
      stageLoaderEl?.classList.remove('done');
      if (stageLoaderText) stageLoaderText.textContent = pct > 0 ? `正在载入 ${label} (${pct}%)...` : `正在载入 ${label}...`;
    } else if (state === 'ready') {
      stageLoaderEl?.classList.add('done');
      setStatusText(`${label} 3D 模型已就绪 · 点击/滑奏琴键与琴弦，或点按「和弦垫」即兴伴奏`);
    } else if (state === 'error') {
      stageLoaderEl?.classList.add('done');
      setStatusText(`${label} 3D 模型载入失败，请检查网络后重试`);
    }
  },
  onContextLost: () => {
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    playback.isPlaying = false;
    setStatusText('WebGL 渲染上下文已中断，请刷新页面恢复');
  }
});

// ============================================================
// 2. NOTE STATE, CHORD DETECTOR & LIVE RIBBON VISUALS
// ============================================================
const activeDisplayNotes = new Set();
const activeCodeToMidi = new Map();
const pointerActiveNotes = new Map(); // pointerId -> { midi, el }
const liveRibbons = [];

// Cached DOM references & O(1) key lookup maps (zero per-note querySelectorAll!)
const activeNotePillEl = document.getElementById('activeNotePill');
const activeChordPillEl = document.getElementById('activeChordPill');
const lyreDomByMidi = new Map();
const pianoDomByMidi = new Map();

function setMidiKeyClass(midi, className, active) {
  const lEl = lyreDomByMidi.get(midi);
  if (lEl) lEl.classList.toggle(className, active);
  const pEl = pianoDomByMidi.get(midi);
  if (pEl) pEl.classList.toggle(className, active);
}

// Keep #activeChordPill permanently visible with fixed width; toggle .is-empty instead of .hidden
if (activeChordPillEl) {
  activeChordPillEl.classList.remove('hidden');
  activeChordPillEl.classList.add('is-empty');
  activeChordPillEl.textContent = '--';
}

let readoutDirty = false;
let lastReadoutFlushMs = 0;
let lastNoteText = '--';
let lastChordText = '--';
let lastChordEmpty = true;

function flushActiveReadout(force = false) {
  if (!activeNotePillEl || !activeChordPillEl) return;
  const now = performance.now();
  if (!force && playback.isPlaying && now - lastReadoutFlushMs < 55) return;
  readoutDirty = false;
  lastReadoutFlushMs = now;

  let nextNoteText = '--';
  if (activeDisplayNotes.size > 0) {
    const arr = [...activeDisplayNotes]
      .sort((a, b) => a - b)
      .slice(-3)
      .map(m => midiToName(m + audio.transpose));
    nextNoteText = arr.join('·');
  }
  if (nextNoteText !== lastNoteText) {
    lastNoteText = nextNoteText;
    activeNotePillEl.textContent = nextNoteText;
  }

  const sounding = audio.getActiveSoundingMidis(activeDisplayNotes);
  const chord = detectChord(sounding);
  const nextChordText = chord || '--';
  const nextEmpty = !chord;
  if (nextChordText !== lastChordText) {
    lastChordText = nextChordText;
    activeChordPillEl.textContent = nextChordText;
  }
  if (nextEmpty !== lastChordEmpty) {
    lastChordEmpty = nextEmpty;
    activeChordPillEl.classList.toggle('is-empty', nextEmpty);
  }
}

function updateActiveReadout(immediate = false) {
  readoutDirty = true;
  if (immediate || !playback.isPlaying || activeDisplayNotes.size === 0) {
    flushActiveReadout(true);
  }
}

// Mobile & Desktop AudioContext unlock (capture-phase, multi-gesture for iOS Safari, Android Chrome & WeChat WebView)
// Kept active so iOS 'interrupted'/'suspended' states after backgrounding also auto-recover on next tap!
function unlockAudioOnGesture() {
  if (isPageClosing) return;
  if (audio.audioCtx && audio.audioCtx.state === 'running' && audio._iosUnlocked) return;
  audio.unlock();
}
['touchstart', 'touchend', 'pointerdown', 'click', 'keydown'].forEach(evt => {
  window.addEventListener(evt, unlockAudioOnGesture, { capture: true, passive: true });
});

function triggerNoteOn(midi, vel = 0.85, isUserInput = false) {
  if (isPageClosing) return;
  audio.playNote(midi, vel);
  activeDisplayNotes.add(midi);
  updateActiveReadout(isUserInput);

  setMidiKeyClass(midi, 'active', true);
  stage.triggerVisualNoteOn(midi, vel);

  if (isUserInput) {
    liveRibbons.push({ midi, startTime: performance.now(), endTime: null, isBlack: BLACK_SEMIS.has(midi % 12) });
    if (liveRibbons.length > 64) liveRibbons.shift();
    checkPracticeWaitHit(midi);
  }
}

function isMidiHeldByAnyPad(midi) {
  for (const rec of activePadTimers.values()) {
    if (rec.pad.notes.includes(midi)) return true;
  }
  return false;
}

function triggerNoteOff(midi) {
  if (isPageClosing) return;
  for (const m of activeCodeToMidi.values()) if (m === midi) return;
  for (const entry of pointerActiveNotes.values()) if (entry.midi === midi) return;
  if (isMidiHeldByAnyPad(midi)) return;

  audio.releaseNote(midi);
  activeDisplayNotes.delete(midi);
  updateActiveReadout(false);

  setMidiKeyClass(midi, 'active', false);
  stage.triggerVisualNoteOff(midi);

  const now = performance.now();
  for (let i = liveRibbons.length - 1; i >= 0; i--) {
    if (liveRibbons[i].midi === midi && liveRibbons[i].endTime === null) {
      liveRibbons[i].endTime = now;
      break;
    }
  }
}

function releaseAllActivePads() {
  if (!activePadTimers.size) return;
  const recs = [...activePadTimers.values()];
  activePadTimers.clear();
  recs.forEach(rec => {
    rec.timers.forEach(clearTimeout);
    rec.btn.classList.remove('active');
    rec.pad.notes.forEach(m => triggerNoteOff(m));
  });
}

function releaseAllVisualNotes() {
  releaseAllActivePads();
  activeCodeToMidi.clear();
  pointerActiveNotes.clear();
  [...activeDisplayNotes].forEach(m => {
    audio.releaseNote(m);
    setMidiKeyClass(m, 'active', false);
    stage.triggerVisualNoteOff(m);
  });
  activeDisplayNotes.clear();
  updateActiveReadout(true);
}

function setSustain(on) {
  audio.setSustain(on);
  stage.setSustainPedal(on);
  const ind = document.getElementById('pedalInd');
  if (ind) {
    ind.classList.toggle('on', on);
    ind.setAttribute('aria-pressed', on ? 'true' : 'false');
    ind.textContent = on ? '延音踏板 ON' : '延音踏板 OFF';
  }
  updateActiveReadout(false);
}

// ============================================================
// 3. ONE-TAP GOLDEN-8 CHORD PADS (ARPEGGIO STRUM / BLOCK CHORD)
// ============================================================
const chordPadsGrid = document.getElementById('chordPadsGrid');
let padArpMode = true;
const activePadTimers = new Map();

function transposeChordLabel(baseLabel, semi) {
  const m = baseLabel.match(/^([A-G]#?)(.*)$/);
  if (!m) return baseLabel;
  const idx = NOTE_NAMES.indexOf(m[1]);
  if (idx < 0) return baseLabel;
  return `${NOTE_NAMES[(idx + semi + 12) % 12]}${m[2]}`;
}

function renderChordPads() {
  if (!chordPadsGrid) return;
  releaseAllActivePads();
  chordPadsGrid.innerHTML = '';
  CHORD_PADS.forEach(pad => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chord-pad';
    const label = transposeChordLabel(pad.label, audio.transpose);
    btn.innerHTML = `<span class="cp-name">${label}</span><span class="cp-roman">${pad.roman}</span>`;

    const playPad = (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.pointerType === 'mouse') e.preventDefault();
      audio.unlock();
      if (activePadTimers.has(e.pointerId)) stopPad(e);
      try { btn.setPointerCapture(e.pointerId); } catch {}
      btn.classList.add('active');
      const timers = [];
      pad.notes.forEach((m, i) => {
        const delay = padArpMode ? i * 42 : 0;
        const tid = setTimeout(() => {
          if (!activePadTimers.has(e.pointerId)) return;
          triggerNoteOn(m, 0.78 + i * 0.02, true);
        }, delay);
        timers.push(tid);
      });
      activePadTimers.set(e.pointerId, { btn, pad, timers });
    };

    const stopPad = (e) => {
      const rec = activePadTimers.get(e.pointerId);
      if (!rec) return;
      activePadTimers.delete(e.pointerId);
      try { if (rec.btn.hasPointerCapture?.(e.pointerId)) rec.btn.releasePointerCapture(e.pointerId); } catch {}
      rec.timers.forEach(clearTimeout);
      rec.btn.classList.remove('active');
      rec.pad.notes.forEach(m => triggerNoteOff(m));
    };

    btn.addEventListener('pointerdown', playPad);
    btn.addEventListener('pointerup', stopPad);
    btn.addEventListener('pointercancel', stopPad);
    btn.addEventListener('lostpointercapture', stopPad);
    btn.addEventListener('pointerleave', stopPad);
    chordPadsGrid.appendChild(btn);
  });
}
renderChordPads();

document.getElementById('btnPadStyle')?.addEventListener('click', e => {
  padArpMode = !padArpMode;
  e.currentTarget.setAttribute('aria-pressed', padArpMode ? 'true' : 'false');
  e.currentTarget.textContent = padArpMode ? '琶音扫弦' : '柱式和弦';
});

let padsVisible = false;
document.getElementById('btnTogglePads')?.addEventListener('click', e => {
  padsVisible = !padsVisible;
  e.currentTarget.setAttribute('aria-pressed', padsVisible ? 'true' : 'false');
  document.getElementById('chordPadsBar')?.classList.toggle('hidden', !padsVisible);
  requestAnimationFrame(resizeWaterfall);
});

// ============================================================
// 4. BUILD BOTTOM PLAYABLE HUD (MULTI-TOUCH + GLISSANDO)
// ============================================================
const lyreHud = document.getElementById('lyreHud');
LYRE_ROWS.forEach(row => {
  const rEl = document.createElement('div'); rEl.className = 'lyre-row';
  const tag = document.createElement('div'); tag.className = 'row-tag' + (row.isMid ? ' mid' : ''); tag.textContent = row.tag;
  rEl.appendChild(tag);
  row.semis.forEach((semi, idx) => {
    const midi = (row.oct + 1) * 12 + semi;
    const k = document.createElement('div');
    k.className = 'g-key' + (row.isMid ? ' mid-row' : '');
    k.dataset.midi = midi;
    k.innerHTML = `<span class="sol">${SOLFEGE[idx]}</span><span class="kmap">${MIDI_TO_LABEL[midi]}</span>`;
    lyreDomByMidi.set(midi, k);
    bind2DKeyPointer(k, midi);
    rEl.appendChild(k);
  });
  lyreHud.appendChild(rEl);
});

function bind2DKeyPointer(el, midi) {
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.pointerType === 'mouse') e.preventDefault();
    e.stopPropagation();
    audio.unlock();
    pointerActiveNotes.set(e.pointerId, { midi, el });
    triggerNoteOn(midi, 0.88, true);
  });

  el.addEventListener('pointerenter', e => {
    if (!pointerActiveNotes.has(e.pointerId)) return;
    const prev = pointerActiveNotes.get(e.pointerId);
    if (prev.midi === midi) return;
    pointerActiveNotes.set(e.pointerId, { midi, el });
    triggerNoteOff(prev.midi);
    triggerNoteOn(midi, 0.84, true);
  });
}

function releasePointerKey(e) {
  if (activePadTimers.has(e.pointerId)) {
    const rec = activePadTimers.get(e.pointerId);
    activePadTimers.delete(e.pointerId);
    rec.timers.forEach(clearTimeout);
    rec.btn.classList.remove('active');
    rec.pad.notes.forEach(m => triggerNoteOff(m));
  }
  if (!pointerActiveNotes.has(e.pointerId)) return;
  const prev = pointerActiveNotes.get(e.pointerId);
  pointerActiveNotes.delete(e.pointerId);
  triggerNoteOff(prev.midi);
}
window.addEventListener('pointerup', releasePointerKey);
window.addEventListener('pointercancel', releasePointerKey);

const pianoHud = document.getElementById('pianoHud');
const pianoHudWrap = document.getElementById('pianoHudWrap');
let showFull88Keys = false;
const midiToKeyRatio = new Map();

function buildPianoStrip() {
  pianoHud.innerHTML = '';
  midiToKeyRatio.clear();
  pianoDomByMidi.clear();
  const isNarrow = window.innerWidth <= 760;
  const minMidi = showFull88Keys ? 21 : 48;
  const maxMidi = showFull88Keys ? 108 : 83;
  const wWidth = showFull88Keys ? (isNarrow ? 28 : 24) : (isNarrow ? 34 : 36);
  const bWidth = showFull88Keys ? (isNarrow ? 18 : 15) : (isNarrow ? 21 : 22);
  const gap = 2;
  pianoHud.style.setProperty('--pw-w', `${wWidth}px`);
  pianoHud.style.setProperty('--pb-w', `${bWidth}px`);

  let whiteCount = 0;
  for (let m = minMidi; m <= maxMidi; m++) if (!BLACK_SEMIS.has(m % 12)) whiteCount++;
  const totalW = 8 + whiteCount * (wWidth + gap);

  let wIdx = 0;
  const blacks = [];
  for (let midi = minMidi; midi <= maxMidi; midi++) {
    const semi = midi % 12, isBlack = BLACK_SEMIS.has(semi), isMid = midi >= 60 && midi <= 71;
    if (!isBlack) {
      const el = document.createElement('div');
      el.className = 'pw' + (isMid ? ' mid-oct' : '');
      el.dataset.midi = midi;
      const lbl = MIDI_TO_LABEL[midi] || '';
      el.innerHTML = `<span class="n">${NOTE_NAMES[semi]}${Math.floor(midi / 12) - 1}</span>` + (lbl ? `<span class="k">${lbl}</span>` : '');
      pianoDomByMidi.set(midi, el);
      if (activeDisplayNotes.has(midi)) el.classList.add('active');
      bind2DKeyPointer(el, midi);
      pianoHud.appendChild(el);
      const xCenter = 4 + wIdx * (wWidth + gap) + wWidth * 0.5;
      midiToKeyRatio.set(midi, [xCenter / totalW, (wWidth * 0.84) / totalW]);
      wIdx++;
    } else {
      const leftPx = 4 + wIdx * (wWidth + gap) - bWidth * 0.5 - 1;
      blacks.push({ midi, leftPx });
      midiToKeyRatio.set(midi, [(leftPx + bWidth * 0.5) / totalW, (bWidth * 0.92) / totalW]);
    }
  }
  blacks.forEach(b => {
    const el = document.createElement('div');
    el.className = 'pb';
    el.style.left = `${b.leftPx}px`;
    el.dataset.midi = b.midi;
    el.textContent = showFull88Keys ? '' : '#';
    pianoDomByMidi.set(b.midi, el);
    if (activeDisplayNotes.has(b.midi)) el.classList.add('active');
    bind2DKeyPointer(el, b.midi);
    pianoHud.appendChild(el);
  });

  // Auto-center Middle C (C4) on mobile or 88-key view, then sync waterfall alignment!
  requestAnimationFrame(() => {
    if (showFull88Keys || isNarrow) {
      const ratio = showFull88Keys ? 0.39 : 0.33;
      pianoHudWrap.scrollLeft = Math.max(0, (pianoHud.scrollWidth - pianoHudWrap.clientWidth) * ratio);
    }
    syncWaterfallMetrics();
  });
}
buildPianoStrip();

// ============================================================
// 5. WATERFALL + LIVE PLAYING RIBBONS + AUDIO SPECTRUM CANVAS
// ============================================================
const wfWrap = document.getElementById('waterfallWrap');
const wfCanvas = document.getElementById('waterfallCanvas');
const wfCtx = wfCanvas.getContext('2d');
let waterfallEnabled = true;
let hudCollapsed = false;

let wfW = 0;
let wfH = 0;
let cachedStripBaseLeft = 0;
let cachedStripW = 0;
let specGradGold = null;
let specGradCyan = null;

function syncWaterfallMetrics() {
  if (!wfWrap || !wfCanvas) return;
  const canvasRect = wfCanvas.getBoundingClientRect();
  if (canvasRect.width > 0 && canvasRect.height > 0) {
    wfW = canvasRect.width;
    wfH = canvasRect.height;
  }
  if (pianoHud && pianoHudWrap) {
    const stripRect = pianoHud.getBoundingClientRect();
    if (stripRect.width > 0) {
      // Base offset when scrollLeft === 0; invariant under horizontal scrolling
      cachedStripBaseLeft = stripRect.left - canvasRect.left + pianoHudWrap.scrollLeft;
      cachedStripW = stripRect.width;
    }
  }
}

function resizeWaterfall() {
  const rect = wfWrap.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  wfW = rect.width;
  wfH = rect.height;
  wfCanvas.width = Math.floor(wfW * dpr);
  wfCanvas.height = Math.floor(wfH * dpr);
  wfCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  specGradGold = wfCtx.createLinearGradient(0, wfH, 0, wfH * 0.22);
  specGradGold.addColorStop(0, 'rgba(244, 198, 114, 0.28)');
  specGradGold.addColorStop(1, 'rgba(255, 228, 173, 0.04)');

  specGradCyan = wfCtx.createLinearGradient(0, wfH, 0, wfH * 0.22);
  specGradCyan.addColorStop(0, 'rgba(76, 194, 255, 0.24)');
  specGradCyan.addColorStop(1, 'rgba(125, 211, 252, 0.03)');

  syncWaterfallMetrics();
}
resizeWaterfall();

if (typeof ResizeObserver !== 'undefined') {
  const wfRO = new ResizeObserver(() => {
    if (!isPageClosing) resizeWaterfall();
  });
  wfRO.observe(wfWrap);
  if (pianoHudWrap) wfRO.observe(pianoHudWrap);
}

function getNoteScreenX(midi, w, stripLeftOffset, stripW) {
  if (currentInst === 'piano') {
    const entry = midiToKeyRatio.get(midi) || [(midi - 21) / 87, 0.014];
    return [stripLeftOffset + entry[0] * stripW, Math.max(4, entry[1] * stripW - 1.5)];
  }
  const frac = Math.max(0.02, Math.min(0.98, (midi - 36) / 60));
  return [frac * w, Math.max(6, w * 0.016)];
}

function drawRoundedBar(x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  wfCtx.beginPath();
  if (wfCtx.roundRect) wfCtx.roundRect(x, y, w, h, rad);
  else wfCtx.rect(x, y, w, h);
  wfCtx.fill();
}

function drawWaterfallAndSpectrum(spec) {
  const w = wfW, h = wfH;
  if (!w || !h || hudCollapsed || !waterfallEnabled) return;

  wfCtx.clearRect(0, 0, w, h);

  // 1) Real-Time Audio Spectrum Background Bars (vibrant gradient)
  if (spec) {
    const bars = Math.min(44, spec.length);
    const barW = w / bars;
    for (let i = 0; i < bars; i++) {
      const val = spec[i] / 255;
      if (val < 0.025) continue;
      const bh = Math.max(2, val * h * 0.72);
      wfCtx.fillStyle = (i & 1) === 0 ? (specGradGold || 'rgba(244, 198, 114, 0.20)') : (specGradCyan || 'rgba(76, 194, 255, 0.18)');
      const bx = i * barW + 1;
      const bw = Math.max(1.5, barW - 2);
      wfCtx.fillRect(bx, h - bh, bw, bh);
      // Crisp bright crest cap
      wfCtx.fillStyle = (i & 1) === 0 ? 'rgba(255, 228, 173, 0.42)' : 'rgba(125, 211, 252, 0.36)';
      wfCtx.fillRect(bx, h - bh, bw, 1.5);
    }
  }

  // Subtle strike-line horizon glow at keyboard edge
  wfCtx.fillStyle = 'rgba(244, 198, 114, 0.16)';
  wfCtx.fillRect(0, h - 1.5, w, 1.5);

  const stripLeftOffset = cachedStripBaseLeft - (pianoHudWrap ? pianoHudWrap.scrollLeft : 0);
  const stripW = cachedStripW || w;

  // 2) Live User-Played Rising Ribbons
  const nowPerf = performance.now();
  const riseMs = 1500;
  for (let i = liveRibbons.length - 1; i >= 0; i--) {
    const r = liveRibbons[i];
    const endT = r.endTime ?? nowPerf;
    if (nowPerf - endT > riseMs) { liveRibbons.splice(i, 1); continue; }
    const [cx, nw] = getNoteScreenX(r.midi, w, stripLeftOffset, stripW);
    if (cx + nw < 0 || cx - nw > w) continue;
    const yBottom = h * (1 - (nowPerf - endT) / riseMs);
    const yTop = h * (1 - (nowPerf - r.startTime) / riseMs);
    const barY = Math.max(0, yTop);
    const barH = Math.max(4, Math.min(h, yBottom) - barY);
    const alpha = Math.max(0.14, 1 - (nowPerf - endT) / riseMs);
    wfCtx.fillStyle = r.isBlack
      ? `rgba(76, 194, 255, ${(alpha * 0.78).toFixed(2)})`
      : `rgba(71, 227, 191, ${(alpha * 0.84).toFixed(2)})`;
    drawRoundedBar(cx - nw * 0.5, barY, nw, barH, 3);
    if (r.endTime === null) {
      wfCtx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.45).toFixed(2)})`;
      wfCtx.fillRect(cx - nw * 0.42, Math.max(barY, h - 3), nw * 0.84, 2);
    }
  }

  // 3) Falling MIDI Score Waterfall
  if (!playback.notesSpan.length) return;
  const lookaheadMs = 2200;
  const nowMs = playback.playheadMs;
  const spanList = playback.notesSpan;
  const minStartThreshold = nowMs - (playback.maxNoteDurMs || 2000) - 100;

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

    const [cx, nw] = getNoteScreenX(n.midi, w, stripLeftOffset, stripW);
    if (cx + nw < 0 || cx - nw > w) continue;

    const yBottom = h * (1 - (n.startMs - nowMs) / lookaheadMs);
    const yTop = h * (1 - (n.endMs - nowMs) / lookaheadMs);
    const barY = Math.max(0, yTop);
    const barH = Math.max(4, Math.min(h, yBottom) - barY);

    const isBlack = BLACK_SEMIS.has(n.midi % 12);
    const isWaitingNote = practice.waitMode && practice.pendingNotes.has(n.midi) && Math.abs(n.startMs - nowMs) < 90;
    const isHit = n.startMs <= nowMs && n.endMs >= nowMs;

    if (isWaitingNote) wfCtx.fillStyle = '#47e3bf';
    else if (isHit) wfCtx.fillStyle = isBlack ? '#93dcff' : '#ffebb8';
    else wfCtx.fillStyle = isBlack ? 'rgba(76, 194, 255, 0.78)' : 'rgba(244, 198, 114, 0.82)';

    drawRoundedBar(cx - nw * 0.5, barY, nw, barH, 3);

    // Crisp leading-edge highlight on hit or waiting notes (fast, zero shadowBlur cost)
    if (isHit || isWaitingNote) {
      wfCtx.fillStyle = isWaitingNote ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.50)';
      wfCtx.fillRect(cx - nw * 0.42, Math.min(h - 2.5, barY + barH - 2.5), nw * 0.84, 2);
    }
  }
}

// ============================================================
// 6. MIDI PLAYBACK, A-B LOOP & PRACTICE WAIT-FOR-NOTE MODE
// ============================================================
const midiBufferCache = new Map();
const playback = {
  activeKey: null,
  rawEvents: [],
  inst: 'piano',
  events: [],
  notesSpan: [],
  maxNoteDurMs: 1000,
  durationMs: 0,
  playheadMs: 0,
  cursorIdx: 0,
  isPlaying: false,
  speed: 1.0,
  hasNativePedal: false,
  loopA: null,
  loopB: null
};

const practice = {
  waitMode: false,
  waiting: false,
  pendingNotes: new Set(),
  combo: 0
};

function clearTargetWaitHighlights() {
  document.querySelectorAll('.target-wait').forEach(el => el.classList.remove('target-wait'));
}

function updatePracticeBanner() {
  const banner = document.getElementById('practiceBanner');
  const prompt = document.getElementById('practicePrompt');
  const comboEl = document.getElementById('practiceCombo');
  if (!banner || !prompt || !comboEl) return;

  if (!practice.waitMode || !playback.events.length) {
    banner.classList.add('hidden');
    clearTargetWaitHighlights();
    return;
  }
  banner.classList.remove('hidden');
  comboEl.textContent = `连击 ${practice.combo}`;

  clearTargetWaitHighlights();
  if (practice.waiting && practice.pendingNotes.size > 0) {
    const names = [...practice.pendingNotes].sort((a, b) => a - b).map(midiToName).join(' + ');
    prompt.textContent = `请按下高亮音符：${names}`;
    practice.pendingNotes.forEach(m => setMidiKeyClass(m, 'target-wait', true));
  } else {
    prompt.textContent = '跟弹练习进行中 · 跟随瀑布流演奏';
  }
}

function checkPracticeWaitHit(midi) {
  if (!practice.waitMode || !practice.waiting) return;
  let matched = null;
  if (practice.pendingNotes.has(midi)) {
    matched = midi;
  } else {
    // Octave-class fallback when target note falls outside the visible 36-key/21-key strip
    const pc = ((midi % 12) + 12) % 12;
    for (const target of practice.pendingNotes) {
      const hasVisibleKey = currentInst === 'piano' ? pianoDomByMidi.has(target) : lyreDomByMidi.has(target);
      if (!hasVisibleKey && ((target % 12) + 12) % 12 === pc) {
        matched = target;
        break;
      }
    }
  }
  if (matched !== null) {
    practice.pendingNotes.delete(matched);
    practice.combo++;
    if (practice.pendingNotes.size === 0) practice.waiting = false;
    updatePracticeBanner();
  }
}

function updateLoopButtons() {
  const btnA = document.getElementById('btnSetA');
  const btnB = document.getElementById('btnSetB');
  if (btnA) {
    btnA.classList.toggle('active', playback.loopA !== null);
    btnA.textContent = playback.loopA !== null ? `A ${fmtTime(playback.loopA)}` : 'A 点';
  }
  if (btnB) {
    btnB.classList.toggle('active', playback.loopB !== null);
    btnB.textContent = playback.loopB !== null ? `B ${fmtTime(playback.loopB)}` : 'B 点';
  }
}

function updateTransportUI() {
  const seekEl = document.getElementById('midiSeek');
  const ratio = playback.durationMs > 0 ? Math.min(1000, Math.round((playback.playheadMs / playback.durationMs) * 1000)) : 0;
  if (!seekEl.dataset.dragging) {
    seekEl.value = ratio;
    syncSliderVisual(seekEl);
  }
  document.getElementById('midiTime').textContent = `${fmtTime(playback.playheadMs)} / ${fmtTime(playback.durationMs)}`;
  document.getElementById('btnPlayPause').textContent = playback.isPlaying ? '❚❚ 暂停' : '▶ 继续';
  const btnPractice = document.getElementById('btnScorePractice');
  if (btnPractice) {
    btnPractice.textContent = playback.isPlaying ? '🎹 自由试奏' : '▶ 听示范';
    btnPractice.classList.toggle('active', !playback.isPlaying && playback.events.length > 0);
    btnPractice.setAttribute('aria-pressed', (!playback.isPlaying && playback.events.length > 0) ? 'true' : 'false');
  }
  document.querySelectorAll('.demo-btn').forEach(b => {
    b.classList.toggle('playing', playback.isPlaying && playback.activeKey && b.dataset.demo === playback.activeKey);
  });
}

function stopPlayback(hideCard = false) {
  playback.isPlaying = false;
  practice.waiting = false;
  practice.pendingNotes.clear();
  releaseAllVisualNotes();
  setSustain(false);
  updatePracticeBanner();
  document.querySelectorAll('.demo-btn').forEach(b => b.classList.remove('playing'));
  if (hideCard) {
    document.getElementById('transportCard').classList.add('hidden');
    playback.notesSpan = [];
  } else {
    playback.playheadMs = 0;
    playback.cursorIdx = 0;
    updateTransportUI();
  }
}

function seekToMs(targetMs) {
  releaseAllVisualNotes();
  setSustain(false);
  practice.waiting = false;
  practice.pendingNotes.clear();
  playback.playheadMs = Math.max(0, Math.min(playback.durationMs, targetMs));
  let idx = 0;
  let lastSustain = false;
  while (idx < playback.events.length && playback.events[idx].timeMs < playback.playheadMs) {
    if (playback.events[idx].type === 'sustain') lastSustain = playback.events[idx].on;
    idx++;
  }
  playback.cursorIdx = idx;
  if (playback.isPlaying && lastSustain) setSustain(true);
  scoreRenderer.updatePlayhead(playback.playheadMs);
  updateTransportUI();
  updatePracticeBanner();
}

let playLoadToken = 0;

async function startMidiPerformance(rawEvents, title, inst, space, key = null, token = ++playLoadToken, meta = {}, autoPlay = true) {
  audio.unlock();
  stopPlayback(false);
  // Close mobile drawer immediately so user sees the 3D stage & score right away
  if (window.innerWidth <= 820 && drawerOpen) setDrawerOpen(false);
  switchSpace(space);
  // Start 3D instrument switch in background (NEVER block audio playback on GLB download!)
  const stageReadyP = switchInstrument(inst).catch(() => {});
  // Wait only for core samples (capped at 3.5s) so mobile auto-play ALWAYS starts promptly!
  await audio.loadCoreSamples(inst, 3500);
  if (token !== playLoadToken || isPageClosing) return;
  void stageReadyP;

  if (inst === 'piano' && !showFull88Keys && window.innerWidth > 820) {
    const needs88 = rawEvents.some(e => e.type === 'on' && (e.note < 48 || e.note > 83));
    if (needs88) {
      showFull88Keys = true;
      const btnRange = document.getElementById('btnKeyRange');
      btnRange.setAttribute('aria-pressed', 'true');
      btnRange.textContent = '36键';
      buildPianoStrip();
    }
  }

  const prep = prepareMidiPerformance(rawEvents, inst, {
    autoPedal: document.getElementById('chkAutoPedal').checked,
    voiceBal: document.getElementById('chkVoiceBal').checked
  });
  playback.activeKey = key;
  playback.rawEvents = rawEvents;
  playback.inst = inst;
  playback.events = prep.events;
  playback.notesSpan = prep.spans;
  playback.maxNoteDurMs = prep.maxNoteDurMs;
  playback.durationMs = prep.durationMs;
  playback.playheadMs = 0;
  playback.cursorIdx = 0;
  playback.loopA = null;
  playback.loopB = null;
  playback.isPlaying = !!autoPlay;
  playback.hasNativePedal = prep.hasNativePedal;
  practice.combo = 0;
  practice.waiting = false;
  practice.pendingNotes.clear();

  // Populate live Sheet Music (Jianpu default / Staff SVG) and open score strip
  scoreRenderer.setScore({
    spans: prep.spans,
    title,
    bpm: meta.bpm || 100,
    beatsPerBar: meta.beatsPerBar || 4,
    keySig: meta.keySig || 'C',
    transpose: audio.transpose
  });
  if (scorePieceSelect && key && BUILTIN_MIDIS[key]) {
    scorePieceSelect.value = key;
  }
  updateScoreMetaUI();
  setScoreVisible(true);

  document.getElementById('transportCard').classList.remove('hidden');
  document.getElementById('trackName').textContent = title;
  setStatusText(autoPlay
    ? `正在演奏：${title} (${prep.spans.length} 音符${prep.hasNativePedal ? ' · 原版踏板' : ' · 智能踏板'})`
    : `看谱自由试奏：${title} · 可直接演奏或点「▶ 听示范」`
  );
  updateLoopButtons();
  updateTransportUI();
  updatePracticeBanner();
}

async function playBuiltinPiece(key, { autoPlay = true } = {}) {
  const item = BUILTIN_MIDIS[key];
  if (!item) return;
  // Unlock AudioContext synchronously inside the click gesture before any async fetch
  audio.unlock();
  const token = ++playLoadToken;
  const meta = { bpm: item.bpm, beatsPerBar: item.beatsPerBar, keySig: item.keySig };
  if (!item.url) {
    await startMidiPerformance(item.customFn(), item.title, item.inst, item.space, key, token, meta, autoPlay);
    return;
  }
  setStatusText(`正在读取标准乐谱 ${item.title}...`);
  let ab = midiBufferCache.get(item.url);
  if (!ab) {
    const resp = await fetch(item.url, { signal: pageAbort.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    ab = await resp.arrayBuffer();
    midiBufferCache.set(item.url, ab);
  }
  if (isPageClosing || token !== playLoadToken) return;
  const events = parseMidiFile(ab.slice(0));
  await startMidiPerformance(events, item.title, item.inst, item.space, key, token, meta, autoPlay);
}

// ============================================================
// 7. UI BINDINGS, RESPONSIVE DRAWER, DIALOG & PREFERENCES
// ============================================================
let switchInstToken = 0;

async function switchInstrument(inst) {
  const prevInst = currentInst;
  const token = ++switchInstToken;
  if (prevInst !== inst) {
    releaseAllVisualNotes();
    audio.stopAllNotes();
    setSustain(false);
  }
  currentInst = inst;
  audio.setInstrument(inst);

  // If switching mid-playback between piano and non-piano, re-prepare smart auto-pedal events
  if (prevInst !== inst && playback.rawEvents.length) {
    const curMs = playback.playheadMs;
    const wasPlaying = playback.isPlaying;
    playback.inst = inst;
    if ((prevInst === 'piano') !== (inst === 'piano')) {
      const prep = prepareMidiPerformance(playback.rawEvents, inst, {
        autoPedal: document.getElementById('chkAutoPedal').checked,
        voiceBal: document.getElementById('chkVoiceBal').checked
      });
      playback.events = prep.events;
      playback.notesSpan = prep.spans;
      playback.maxNoteDurMs = prep.maxNoteDurMs;
      playback.durationMs = prep.durationMs;
      playback.isPlaying = wasPlaying;
      seekToMs(curMs);
    }
  }

  document.querySelectorAll('#instTabs .tab-btn').forEach(b => {
    const active = b.dataset.inst === inst;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  if (!hudCollapsed) {
    document.getElementById('lyreHud').classList.toggle('hidden', inst === 'piano');
    document.getElementById('pianoHudWrap').classList.toggle('hidden', inst !== 'piano');
    wfWrap.classList.toggle('hidden', !waterfallEnabled);
  }
  document.getElementById('btnKeyRange').classList.toggle('hidden', inst !== 'piano');
  requestAnimationFrame(resizeWaterfall);

  await stage.setInstrument(inst);
  if (token !== switchInstToken || isPageClosing) return;
}

function switchSpace(sp) {
  audio.setSpace(sp);
  document.getElementById('spaceSelect').value = sp;
  savePrefs({ space: sp });
}

function applyCameraPresetUI(preset) {
  stage.applyCameraPreset(preset);
  document.querySelectorAll('.cam-btn').forEach(b => b.classList.toggle('active', b.dataset.cam === preset));
}

function applyThemeUI(themeKey) {
  stage.setStageTheme(themeKey);
  document.querySelectorAll('.theme-btn').forEach(b => b.classList.toggle('active', b.dataset.theme === themeKey));
  savePrefs({ theme: themeKey });
}

// Live Sheet Music Viewer (Jianpu default / Staff SVG)
const DEFAULT_SCORE_BY_INST = {
  piano: 'castle_in_sky',
  violin: 'liangzhu',
  dizi: 'gusu',
  harp: 'canon_harp',
  guzheng: 'jasmine',
  horn: 'hero_horn'
};

const scorePanelEl = document.getElementById('scorePanel');
const scoreMetaEl = document.getElementById('scoreMeta');
const scoreContentEl = document.getElementById('scoreContent');
const scorePieceSelect = document.getElementById('scorePieceSelect');
const btnScorePractice = document.getElementById('btnScorePractice');
const btnToggleScore = document.getElementById('btnToggleScore');
const btnModeJianpu = document.getElementById('btnModeJianpu');
const btnModeStaff = document.getElementById('btnModeStaff');
const btnCloseScore = document.getElementById('btnCloseScore');
let scoreVisible = false;

if (scorePieceSelect) {
  scorePieceSelect.innerHTML = '';
  Object.entries(BUILTIN_MIDIS).forEach(([k, item]) => {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = `${item.title} [${item.tag}]`;
    scorePieceSelect.appendChild(opt);
  });
  scorePieceSelect.value = DEFAULT_SCORE_BY_INST[currentInst] || 'castle_in_sky';
  scorePieceSelect.addEventListener('change', e => {
    const k = e.target.value;
    if (!k) return;
    playBuiltinPiece(k, { autoPlay: false }).catch(err => {
      if (isPageClosing || err?.name === 'AbortError') return;
      setStatusText(`读取曲谱失败: ${err?.message || err}`);
    });
  });
}

const scoreRenderer = new ScoreRenderer(scoreContentEl, {
  onNoteClick: (item) => {
    audio.unlock();
    if (playback.events.length > 0) {
      seekToMs(item.startMs);
      if (!playback.isPlaying) {
        triggerNoteOn(item.rawMidi, 0.84, true);
        setTimeout(() => triggerNoteOff(item.rawMidi), 260);
      }
    } else {
      triggerNoteOn(item.rawMidi, 0.84, true);
      setTimeout(() => triggerNoteOff(item.rawMidi), 260);
    }
  }
});

function updateScoreMetaUI() {
  if (scoreMetaEl) scoreMetaEl.textContent = scoreRenderer.getMetaText();
}

function setScoreVisible(visible) {
  scoreVisible = !!visible;
  scorePanelEl?.classList.toggle('hidden', !scoreVisible);
  btnToggleScore?.setAttribute('aria-pressed', scoreVisible ? 'true' : 'false');
}

function setScoreMode(mode) {
  const next = mode === 'staff' ? 'staff' : 'jianpu';
  scoreRenderer.setMode(next);
  btnModeJianpu?.classList.toggle('active', next === 'jianpu');
  btnModeJianpu?.setAttribute('aria-pressed', next === 'jianpu' ? 'true' : 'false');
  btnModeStaff?.classList.toggle('active', next === 'staff');
  btnModeStaff?.setAttribute('aria-pressed', next === 'staff' ? 'true' : 'false');
  updateScoreMetaUI();
  savePrefs({ scoreMode: next });
}

btnToggleScore?.addEventListener('click', () => {
  const next = !scoreVisible;
  setScoreVisible(next);
  if (next && !playback.events.length) {
    const defKey = DEFAULT_SCORE_BY_INST[currentInst] || 'castle_in_sky';
    playBuiltinPiece(defKey, { autoPlay: false }).catch(err => {
      if (isPageClosing || err?.name === 'AbortError') return;
      setStatusText(`读取曲谱失败: ${err?.message || err}`);
    });
  }
});
btnCloseScore?.addEventListener('click', () => setScoreVisible(false));
btnModeJianpu?.addEventListener('click', () => setScoreMode('jianpu'));
btnModeStaff?.addEventListener('click', () => setScoreMode('staff'));
btnScorePractice?.addEventListener('click', () => {
  if (!playback.events.length) {
    const defKey = scorePieceSelect?.value || DEFAULT_SCORE_BY_INST[currentInst] || 'castle_in_sky';
    playBuiltinPiece(defKey, { autoPlay: true }).catch(() => {});
    return;
  }
  if (playback.isPlaying) {
    playback.isPlaying = false;
    releaseAllVisualNotes();
    setSustain(false);
    setStatusText(`自由试奏中：${scoreRenderer.title || '当前曲谱'} · 点「▶ 听示范」可继续自动演奏`);
  } else {
    audio.unlock();
    if (playback.playheadMs >= playback.durationMs - 100) seekToMs(0);
    playback.isPlaying = true;
  }
  updateTransportUI();
});
updateScoreMetaUI();

// Responsive Drawer with Scrim
let drawerOpen = window.innerWidth > 820;
const drawerEl = document.getElementById('concertDrawer');
const toggleDrawerBtn = document.getElementById('btnToggleDrawer');
const drawerScrim = document.getElementById('drawerScrim');

function setDrawerOpen(open) {
  drawerOpen = !!open;
  drawerEl.classList.toggle('drawer-closed', !drawerOpen);
  toggleDrawerBtn.setAttribute('aria-pressed', drawerOpen ? 'true' : 'false');
  const showScrim = drawerOpen && window.innerWidth <= 820;
  drawerScrim?.classList.toggle('hidden', !showScrim);
}
setDrawerOpen(drawerOpen);

toggleDrawerBtn.addEventListener('click', () => setDrawerOpen(!drawerOpen));
document.getElementById('btnCloseDrawer')?.addEventListener('click', () => setDrawerOpen(false));
drawerScrim?.addEventListener('click', () => setDrawerOpen(false));

// Populate Instrument Encyclopedia Dialog
const instGuideGrid = document.getElementById('instGuideGrid');
if (instGuideGrid) {
  INSTRUMENTS.forEach(k => {
    const info = INST_INFO[k];
    const card = document.createElement('div');
    card.className = 'guide-card';
    card.innerHTML = `<h3>${info.name}</h3><div class="meta">${info.range} · ${info.sampleLabel}</div><p>${info.desc}</p><p style="color:#a7f3d0;">💡 ${info.tip}</p>`;
    instGuideGrid.appendChild(card);
  });
}

// Native <dialog closedby="any"> + Safari Light-Dismiss Fallback
const guideDialog = document.getElementById('guideDialog');
document.getElementById('btnOpenGuide').addEventListener('click', () => {
  if (!guideDialog.open) guideDialog.showModal();
});
if (guideDialog && !('closedBy' in HTMLDialogElement.prototype)) {
  guideDialog.addEventListener('click', (event) => {
    if (event.target !== guideDialog) return;
    const rect = guideDialog.getBoundingClientRect();
    const isDialogContent = (
      rect.top <= event.clientY && event.clientY <= rect.top + rect.height &&
      rect.left <= event.clientX && event.clientX <= rect.left + rect.width
    );
    if (!isDialogContent) guideDialog.close();
  });
}

// Sliders & Controls
document.querySelectorAll('input[type="range"]').forEach(sl => {
  syncSliderVisual(sl);
  sl.addEventListener('input', () => syncSliderVisual(sl));
});

document.querySelectorAll('#instTabs .tab-btn').forEach(b => b.addEventListener('click', () => switchInstrument(b.dataset.inst)));
document.querySelectorAll('.cam-btn').forEach(b => b.addEventListener('click', () => applyCameraPresetUI(b.dataset.cam)));
document.querySelectorAll('.theme-btn').forEach(b => b.addEventListener('click', () => applyThemeUI(b.dataset.theme)));

let autoOrbitOn = false;
document.getElementById('btnAutoOrbit').addEventListener('click', e => {
  autoOrbitOn = !autoOrbitOn;
  stage.setAutoOrbit(autoOrbitOn);
  e.currentTarget.setAttribute('aria-pressed', autoOrbitOn ? 'true' : 'false');
});

document.getElementById('layerSelect')?.addEventListener('change', e => {
  audio.setLayerInstrument(e.target.value);
  savePrefs({ layer: e.target.value });
});

document.getElementById('spaceSelect').addEventListener('change', e => switchSpace(e.target.value));

document.getElementById('pVolume').addEventListener('input', e => {
  const v = parseFloat(e.target.value);
  audio.setMasterVolume(v);
  document.getElementById('vVolume').textContent = `${Math.round(v * 100)}%`;
  savePrefs({ volume: v });
});

document.getElementById('btnMute').addEventListener('click', e => {
  const next = !audio.isMuted;
  audio.setMuted(next);
  e.currentTarget.setAttribute('aria-pressed', next ? 'true' : 'false');
  e.currentTarget.textContent = next ? '🔇' : '🔊';
});

document.getElementById('pReverb').addEventListener('input', e => {
  const v = parseFloat(e.target.value);
  audio.setReverbWet(v);
  document.getElementById('vReverb').textContent = `${Math.round(v * 100)}%`;
  savePrefs({ reverb: v });
});

document.getElementById('pBright').addEventListener('input', e => {
  const v = parseFloat(e.target.value);
  audio.setBrightness(v);
  document.getElementById('vBright').textContent = `${Math.round(v * 100)}%`;
  savePrefs({ brightness: v });
});

document.getElementById('pTranspose').addEventListener('input', e => {
  const t = parseInt(e.target.value, 10);
  audio.setTranspose(t);
  document.getElementById('vTranspose').textContent = `${t > 0 ? '+' + t : t} (${NOTE_NAMES[(t + 12) % 12]}调)`;
  scoreRenderer.setTranspose(t);
  updateScoreMetaUI();
  renderChordPads();
  updateActiveReadout(true);
});

document.getElementById('btnKeyRange').addEventListener('click', e => {
  showFull88Keys = !showFull88Keys;
  e.currentTarget.setAttribute('aria-pressed', showFull88Keys ? 'true' : 'false');
  e.currentTarget.textContent = showFull88Keys ? '36键' : '88全键';
  buildPianoStrip();
});

document.getElementById('pedalInd').addEventListener('click', () => setSustain(!audio.sustainOn));

document.getElementById('btnToggleHud').addEventListener('click', e => {
  hudCollapsed = !hudCollapsed;
  document.getElementById('hudBottom').classList.toggle('collapsed', hudCollapsed);
  document.getElementById('kbdHint')?.classList.toggle('hidden', hudCollapsed);
  document.getElementById('lyreHud').classList.toggle('hidden', hudCollapsed || currentInst === 'piano');
  document.getElementById('pianoHudWrap').classList.toggle('hidden', hudCollapsed || currentInst !== 'piano');
  document.getElementById('chordPadsBar')?.classList.toggle('hidden', hudCollapsed || !padsVisible);
  wfWrap.classList.toggle('hidden', hudCollapsed || !waterfallEnabled);
  e.currentTarget.textContent = hudCollapsed ? '展开琴键' : '收起琴键';
  stage.setHudCollapsed?.(hudCollapsed);
  requestAnimationFrame(resizeWaterfall);
});

document.getElementById('btnToggleWaterfall')?.addEventListener('click', e => {
  waterfallEnabled = !waterfallEnabled;
  e.currentTarget.setAttribute('aria-pressed', waterfallEnabled ? 'true' : 'false');
  wfWrap.classList.toggle('hidden', hudCollapsed || !waterfallEnabled);
  savePrefs({ waterfall: waterfallEnabled });
  requestAnimationFrame(resizeWaterfall);
});

// MIDI Repertoire & Import
document.querySelectorAll('[data-demo]').forEach(b => {
  b.addEventListener('click', () => {
    audio.unlock();
    playBuiltinPiece(b.dataset.demo).catch(err => {
      if (isPageClosing || err?.name === 'AbortError') return;
      setStatusText(`读取示范曲失败: ${err?.message || err}`);
    });
  });
});

document.getElementById('btnImportMidi').addEventListener('click', () => document.getElementById('midiFileInput').click());
document.getElementById('midiFileInput').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const events = parseMidiFile(await f.arrayBuffer());
    await startMidiPerformance(events, f.name.replace(/\.(midi?|MID)$/i, ''), currentInst, audio.currentSpace, null);
  } catch (err) {
    if (!isPageClosing) setStatusText(`MIDI 解析失败: ${err?.message || err}`);
  }
  e.target.value = '';
});

let dragDepth = 0;
window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; document.getElementById('dropOverlay').classList.remove('hidden'); });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.getElementById('dropOverlay').classList.add('hidden'); });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', async e => {
  e.preventDefault();
  dragDepth = 0;
  document.getElementById('dropOverlay').classList.add('hidden');
  const f = e.dataTransfer?.files?.[0];
  if (!f || !/\.midi?$/i.test(f.name)) return;
  try {
    const events = parseMidiFile(await f.arrayBuffer());
    await startMidiPerformance(events, f.name.replace(/\.(midi?|MID)$/i, ''), currentInst, audio.currentSpace, null);
  } catch (err) {
    if (!isPageClosing) setStatusText(`MIDI 解析失败: ${err?.message || err}`);
  }
});

// Transport, A-B Loop & Wait Mode
document.getElementById('btnPlayPause').addEventListener('click', () => {
  if (!playback.events.length) return;
  if (playback.isPlaying) {
    playback.isPlaying = false;
    releaseAllVisualNotes();
    setSustain(false);
  } else {
    if (playback.playheadMs >= playback.durationMs - 100) seekToMs(0);
    playback.isPlaying = true;
  }
  updateTransportUI();
});

document.getElementById('btnStopDemo').addEventListener('click', () => stopPlayback(false));

document.getElementById('btnSetA').addEventListener('click', () => {
  if (!playback.durationMs) return;
  playback.loopA = playback.playheadMs;
  if (playback.loopB !== null && playback.loopB <= playback.loopA + 200) playback.loopB = null;
  updateLoopButtons();
});

document.getElementById('btnSetB').addEventListener('click', () => {
  if (!playback.durationMs) return;
  if (playback.loopA === null) playback.loopA = 0;
  const targetB = Math.min(Math.max(0, playback.durationMs - 60), playback.playheadMs);
  if (targetB > playback.loopA + 200) {
    playback.loopB = targetB;
    seekToMs(playback.loopA);
  }
  updateLoopButtons();
});

document.getElementById('btnClearAB').addEventListener('click', () => {
  playback.loopA = null;
  playback.loopB = null;
  updateLoopButtons();
});

document.getElementById('chkWaitMode').addEventListener('change', e => {
  practice.waitMode = e.target.checked;
  practice.waiting = false;
  practice.pendingNotes.clear();
  practice.combo = 0;
  updatePracticeBanner();
});

['chkAutoPedal', 'chkVoiceBal'].forEach(id => {
  document.getElementById(id).addEventListener('change', () => {
    if (!playback.rawEvents.length) return;
    const curMs = playback.playheadMs;
    const wasPlaying = playback.isPlaying;
    const prep = prepareMidiPerformance(playback.rawEvents, playback.inst, {
      autoPedal: document.getElementById('chkAutoPedal').checked,
      voiceBal: document.getElementById('chkVoiceBal').checked
    });
    playback.events = prep.events;
    playback.notesSpan = prep.spans;
    playback.maxNoteDurMs = prep.maxNoteDurMs;
    playback.durationMs = prep.durationMs;
    playback.isPlaying = wasPlaying;
    seekToMs(curMs);
  });
});

const midiSeekEl = document.getElementById('midiSeek');
midiSeekEl.addEventListener('pointerdown', () => { midiSeekEl.dataset.dragging = '1'; });
midiSeekEl.addEventListener('input', () => {
  const ms = (parseFloat(midiSeekEl.value) / 1000) * playback.durationMs;
  document.getElementById('midiTime').textContent = `${fmtTime(ms)} / ${fmtTime(playback.durationMs)}`;
});
midiSeekEl.addEventListener('change', () => {
  delete midiSeekEl.dataset.dragging;
  seekToMs((parseFloat(midiSeekEl.value) / 1000) * playback.durationMs);
});
window.addEventListener('pointerup', () => { delete midiSeekEl.dataset.dragging; });

document.getElementById('pSpeed').addEventListener('input', e => {
  playback.speed = parseFloat(e.target.value);
  document.getElementById('vSpeed').textContent = `${playback.speed.toFixed(2)}x`;
});

// Metronome UI & Tap Tempo
const btnMetroToggle = document.getElementById('btnMetroToggle');
function toggleMetronome() {
  if (audio.metroRunning) {
    audio.stopMetronome();
    btnMetroToggle.setAttribute('aria-pressed', 'false');
    btnMetroToggle.textContent = '▶ 开启 (K)';
  } else {
    audio.startMetronome();
    btnMetroToggle.setAttribute('aria-pressed', 'true');
    btnMetroToggle.textContent = '❚❚ 关闭 (K)';
  }
}
btnMetroToggle.addEventListener('click', toggleMetronome);

document.getElementById('pBpm').addEventListener('input', e => {
  const bpm = parseInt(e.target.value, 10);
  audio.setMetronomeBpm(bpm);
  document.getElementById('vBpm').textContent = `${bpm} BPM`;
});

document.getElementById('metroSig').addEventListener('change', e => {
  const beats = parseInt(e.target.value, 10);
  audio.setMetronomeSignature(beats);
  rebuildMetroDots(beats);
});

const tapTimes = [];
document.getElementById('btnTapTempo').addEventListener('click', () => {
  const now = performance.now();
  if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2000) tapTimes.length = 0;
  tapTimes.push(now);
  if (tapTimes.length > 5) tapTimes.shift();
  if (tapTimes.length >= 2) {
    let sum = 0;
    for (let i = 1; i < tapTimes.length; i++) sum += tapTimes[i] - tapTimes[i - 1];
    const avg = sum / (tapTimes.length - 1);
    const bpm = Math.max(40, Math.min(220, Math.round(60000 / avg)));
    audio.setMetronomeBpm(bpm);
    const pBpm = document.getElementById('pBpm');
    pBpm.value = bpm;
    syncSliderVisual(pBpm);
    document.getElementById('vBpm').textContent = `${bpm} BPM`;
  }
});

// WAV Recorder UI (synced between Desktop top bar & Mobile drawer)
function handleRecordToggle() {
  const b1 = document.getElementById('btnRec');
  const b2 = document.getElementById('btnRecMobile');
  const w1 = document.getElementById('btnExportWav');
  const w2 = document.getElementById('btnExportWavMobile');
  if (!audio.isRecording) {
    if (w1) w1.disabled = true;
    if (w2) w2.disabled = true;
    audio.startRecording();
    b1?.classList.add('recording');
    b2?.classList.add('recording');
    if (b1) b1.textContent = '■ 00:00';
    if (b2) b2.textContent = '■ 00:00';
  } else {
    const blob = audio.stopRecording();
    b1?.classList.remove('recording');
    b2?.classList.remove('recording');
    if (b1) b1.textContent = '● 录制';
    if (b2) b2.textContent = '● 录制 WAV';
    if (w1) w1.disabled = !blob;
    if (w2) w2.disabled = !blob;
    if (blob) setStatusText(`立体声 48kHz WAV 录制完成 (${(blob.size / 1024).toFixed(0)} KB)`);
  }
}

function handleExportWav() {
  if (!audio.recordedBlob) return;
  const u = URL.createObjectURL(audio.recordedBlob);
  const a = document.createElement('a');
  a.href = u;
  a.download = `quyin_${currentInst}_${Date.now().toString().slice(-5)}.wav`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 1500);
}

document.getElementById('btnRec')?.addEventListener('click', handleRecordToggle);
document.getElementById('btnRecMobile')?.addEventListener('click', handleRecordToggle);
document.getElementById('btnExportWav')?.addEventListener('click', handleExportWav);
document.getElementById('btnExportWavMobile')?.addEventListener('click', handleExportWav);

// Keyboard Bindings
window.addEventListener('keydown', e => {
  if (guideDialog.open) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (e.repeat) return;

  if (e.code === 'Space') { e.preventDefault(); setSustain(true); return; }

  if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
    e.preventDefault();
    const cur = CAM_ORDER.indexOf(stage.currentCamPreset);
    const next = (cur + (e.code === 'ArrowRight' ? 1 : -1) + CAM_ORDER.length) % CAM_ORDER.length;
    applyCameraPresetUI(CAM_ORDER[next]);
    return;
  }
  if (e.key === '?' || e.code === 'F1') {
    e.preventDefault();
    if (!guideDialog.open) guideDialog.showModal();
    return;
  }
  if (e.code === 'KeyK') {
    toggleMetronome();
    return;
  }

  const base = CODE_TO_WHITE_MIDI[e.code];
  if (base !== undefined && !activeCodeToMidi.has(e.code)) {
    let midi = base;
    if (currentInst === 'piano' && e.shiftKey && HAS_SHARP.has(base % 12)) midi = base + 1;
    activeCodeToMidi.set(e.code, midi);
    triggerNoteOn(midi, 0.88, true);
  }
});

window.addEventListener('keyup', e => {
  if (e.code === 'Space') { setSustain(false); return; }
  if (activeCodeToMidi.has(e.code)) {
    const midi = activeCodeToMidi.get(e.code);
    activeCodeToMidi.delete(e.code);
    triggerNoteOff(midi);
  }
});

// Web MIDI Hardware Keyboard Support
if (navigator.requestMIDIAccess) {
  navigator.requestMIDIAccess().then(acc => {
    if (isPageClosing) return;
    midiAccessRef = acc;
    const bind = () => {
      if (isPageClosing) return;
      let c = 0;
      acc.inputs.forEach(inp => {
        c++;
        inp.onmidimessage = m => {
          if (isPageClosing) return;
          const [st, n, vel] = m.data, cmd = st & 0xf0;
          if (cmd === 0x90 && vel > 0) triggerNoteOn(n, vel / 127, true);
          else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) triggerNoteOff(n);
          else if (cmd === 0xb0 && n === 64) setSustain(vel >= 64);
        };
      });
      const badge = document.getElementById('midiBadge');
      if (badge) {
        badge.classList.toggle('online', c > 0);
        badge.textContent = c ? `MIDI: ${c}台` : 'MIDI: 待连';
      }
    };
    bind();
    acc.onstatechange = bind;
  }).catch(() => {});
}

// Restore Saved User Preferences
(function restorePrefs() {
  const p = loadPrefs();
  if (p.theme) applyThemeUI(p.theme);
  if (p.space) switchSpace(p.space);
  if (p.layer) {
    audio.setLayerInstrument(p.layer);
    const el = document.getElementById('layerSelect');
    if (el) el.value = p.layer;
  }
  if (typeof p.volume === 'number') {
    audio.setMasterVolume(p.volume);
    const el = document.getElementById('pVolume');
    el.value = p.volume; syncSliderVisual(el);
    document.getElementById('vVolume').textContent = `${Math.round(p.volume * 100)}%`;
  }
  if (typeof p.reverb === 'number') {
    audio.setReverbWet(p.reverb);
    const el = document.getElementById('pReverb');
    el.value = p.reverb; syncSliderVisual(el);
    document.getElementById('vReverb').textContent = `${Math.round(p.reverb * 100)}%`;
  }
  if (typeof p.brightness === 'number') {
    audio.setBrightness(p.brightness);
    const el = document.getElementById('pBright');
    el.value = p.brightness; syncSliderVisual(el);
    document.getElementById('vBright').textContent = `${Math.round(p.brightness * 100)}%`;
  }
  if (typeof p.waterfall === 'boolean') {
    waterfallEnabled = p.waterfall;
    const btn = document.getElementById('btnToggleWaterfall');
    btn?.setAttribute('aria-pressed', waterfallEnabled ? 'true' : 'false');
    wfWrap.classList.toggle('hidden', hudCollapsed || !waterfallEnabled);
  }
  if (p.scoreMode === 'staff' || p.scoreMode === 'jianpu') {
    setScoreMode(p.scoreMode);
  }
})();

// ============================================================
// 8. MAIN REAL-TIME RENDER LOOP + EFFICIENT BACKGROUND PAUSING
// ============================================================
const clock = new THREE.Clock();
let uiSyncAccum = 0;

function animate() {
  if (isPageClosing || isBackgroundPaused) {
    rafId = null;
    return;
  }
  rafId = requestAnimationFrame(animate);
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.elapsedTime;

  if (playback.isPlaying && !practice.waiting) {
    playback.playheadMs += dt * 1000 * playback.speed;

    if (playback.loopA !== null && playback.loopB !== null && playback.playheadMs >= playback.loopB) {
      seekToMs(playback.loopA);
    }

    while (playback.cursorIdx < playback.events.length && playback.events[playback.cursorIdx].timeMs <= playback.playheadMs) {
      const ev = playback.events[playback.cursorIdx++];
      if (ev.type === 'on') {
        if (practice.waitMode) {
          practice.pendingNotes.add(ev.note);
          while (
            playback.cursorIdx < playback.events.length &&
            playback.events[playback.cursorIdx].timeMs <= ev.timeMs + 35
          ) {
            const nxt = playback.events[playback.cursorIdx];
            if (nxt.type === 'on') { practice.pendingNotes.add(nxt.note); playback.cursorIdx++; }
            else if (nxt.type === 'off') { triggerNoteOff(nxt.note); playback.cursorIdx++; }
            else if (nxt.type === 'sustain') { setSustain(nxt.on); playback.cursorIdx++; }
            else break;
          }
          practice.waiting = true;
          playback.playheadMs = ev.timeMs;
          updatePracticeBanner();
          break;
        } else {
          triggerNoteOn(ev.note, Math.max(0.20, ev.vel), false);
        }
      } else if (ev.type === 'off') {
        triggerNoteOff(ev.note);
      } else if (ev.type === 'sustain') {
        setSustain(ev.on);
      }
    }

    uiSyncAccum += dt;
    if (uiSyncAccum >= 0.08) {
      uiSyncAccum = 0;
      updateTransportUI();
    }
    if (playback.cursorIdx >= playback.events.length && playback.playheadMs >= playback.durationMs) {
      stopPlayback(false);
    }
  }

  if (scoreVisible && playback.isPlaying) {
    scoreRenderer.updatePlayhead(playback.playheadMs);
  }
  if (readoutDirty) flushActiveReadout(false);

  const spec = audio.getSpectrumData();
  const energy = audio.getAudioEnergy(spec);
  drawWaterfallAndSpectrum(spec);
  stage.update(dt, t, energy);
}

function resumeLoop() {
  if (isPageClosing) return;
  isBackgroundPaused = false;
  clock.getDelta();
  if (rafId === null) animate();
}

function pauseLoop() {
  isBackgroundPaused = true;
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
}

const stageMainEl = document.getElementById('stageMain');
stageMainEl.addEventListener('contentvisibilityautostatechange', (event) => {
  if (event.skipped) pauseLoop();
  else resumeLoop();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pauseLoop();
    if (!playback.isPlaying) {
      releaseAllVisualNotes();
      setSustain(false);
    }
  } else {
    resumeLoop();
  }
});

animate();

let lastNarrow = window.innerWidth <= 760;
window.addEventListener('resize', () => {
  if (isPageClosing || window.innerWidth <= 0 || window.innerHeight <= 0) return;
  stage.resize();
  resizeWaterfall();
  const nowNarrow = window.innerWidth <= 760;
  if (nowNarrow !== lastNarrow) {
    lastNarrow = nowNarrow;
    buildPianoStrip();
  }
  if (window.innerWidth > 820) drawerScrim?.classList.add('hidden');
});

window.addEventListener('blur', () => {
  if (isPageClosing) return;
  if (!playback.isPlaying) {
    releaseAllVisualNotes();
    setSustain(false);
  }
});

function cleanupOnClose() {
  if (isPageClosing) return;
  isPageClosing = true;
  playback.isPlaying = false;
  try { pageAbort.abort(); } catch {}
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  try {
    if (midiAccessRef) {
      midiAccessRef.onstatechange = null;
      midiAccessRef.inputs.forEach(inp => { inp.onmidimessage = null; });
    }
  } catch {}
  audio.dispose();
  stage.dispose();
}

window.addEventListener('pagehide', cleanupOnClose);
window.addEventListener('beforeunload', cleanupOnClose);
