/**
 * QuYin 3D Instrument Workshop (v3) — Clean Modular Coordinator:
 * Orchestrates Plugin Instrument Registry, Web Audio Engine, Lookahead MIDI Clock,
 * Virtual-Window Score Renderer, 2D Waterfall, Zero-Remesh 3D Stage, WebM/WAV/MIDI Recorders,
 * Multi-Track Looper, Expressive Techniques, URL Preset Sharing & PWA Lifecycle.
 */

import * as THREE from 'three';
import {
  BLACK_SEMIS,
  CHORD_PADS,
  CHROMATIC_MIDI_TO_LABEL,
  CODE_TO_CHROMATIC_MIDI,
  CODE_TO_WHITE_MIDI,
  DRUM_CODE_TO_MIDI,
  DRUM_PADS,
  ENSEMBLE_PLAY_STYLES,
  ENSEMBLE_PRESETS,
  GUZHENG_TUNINGS,
  HAS_SHARP,
  LYRE_ROWS,
  MIDI_TO_LABEL,
  NOTE_NAMES,
  SCALES,
  SOLFEGE,
  VELOCITY_CURVES,
  midiToName,
  quantizeMidiToScale
} from './constants.js';
import { getInstrument, hasInstrument, listInstruments } from './instruments/registry.js';
import { DIZI_FINGERING_MODES, getDiziFingeringInfo } from './instruments/defs.js';
import { ConcertAudioEngine } from './audio/audio-engine.js';
import { AutoArrangerEngine } from './audio/arranger.js';
import { MicPitchTuner } from './audio/pitch-tuner.js';
import { MultiTrackLooper, StageVideoRecorder, encodeSmfMidi } from './audio/recorders.js';
import { detectChord, parseMidiFile } from './midi/smf-parser.js';
import { BUILTIN_MIDIS, REPERTOIRE_FILTERS } from './midi/repertoire.js';
import {
  deleteUserMidi,
  getUserMidi,
  listUserMidis,
  renameUserMidi,
  saveUserMidi
} from './midi/user-midi-store.js';
import {
  deleteUserLibraryItem,
  isSupportedAudioFile,
  isSupportedMidiFile,
  listUserLibrary,
  probeLocalTranscriber,
  renameUserLibraryItem,
  saveUserLibraryItem,
  stripAudioExtension,
  transcribeAudioFile
} from './midi/audio-transcriber.js';
import { MidiPlaybackClock } from './midi/playback-clock.js';
import { ConcertStage3D } from './stage/stage-3d.js';
import { VENUE_SPECS, normalizeVenueKey } from './stage/stage-venues.js';
import { ScoreRenderer } from './ui/score-renderer.js';
import { WaterfallVisualizer } from './ui/waterfall.js';
import { TrackMixerUI } from './ui/track-mixer.js';
import { EarTrainerUI } from './ui/ear-trainer.js';
import { createStudioController } from './ui/studio-modals.js';

const PREF_KEY = 'quyin_workshop_prefs_v6';
const LEGACY_PREF_KEY = 'quyin_workshop_prefs_v5';
const CAM_ORDER = ['player', 'closeup', 'detail', 'stage'];
const DEFAULT_MASTER_VOLUME = 1.20;
const GUITAR_STRUM_CHORDS = [
  { name: 'Em', notes: [40, 47, 52, 55, 59, 64] },
  { name: 'C',  notes: [48, 52, 55, 60, 64] },
  { name: 'G',  notes: [43, 47, 50, 55, 59, 67] },
  { name: 'D',  notes: [50, 57, 62, 66] }
];

let isPageClosing = false;
let isBackgroundPaused = false;
let rafId = null;
let midiAccessRef = null;
const pageAbort = new AbortController();
const $ = (id) => document.getElementById(id);

let statusToastTimer = null;
function setStatusText(msg) {
  if (isPageClosing || !msg) return;
  const el = $('modelStatus');
  if (el) el.textContent = msg;
  const toast = $('statusToast');
  if (toast) {
    toast.classList.add('show');
    if (statusToastTimer) clearTimeout(statusToastTimer);
    statusToastTimer = setTimeout(() => {
      toast.classList.remove('show');
      statusToastTimer = null;
    }, 3200);
  }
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
  try {
    const rawV6 = localStorage.getItem(PREF_KEY);
    if (rawV6) return JSON.parse(rawV6) || {};
    const rawV5 = localStorage.getItem(LEGACY_PREF_KEY);
    if (rawV5) {
      const oldPrefs = JSON.parse(rawV5) || {};
      const migrated = {
        ...oldPrefs,
        brightness: 0.72,
        reverb: 0.16
      };
      localStorage.setItem(PREF_KEY, JSON.stringify(migrated));
      return migrated;
    }
    return {};
  } catch {
    return {};
  }
}

let _pendingPrefsPatch = null;
let _savePrefsTimer = null;
function flushSavedPrefs() {
  if (!_pendingPrefsPatch) return;
  const patch = _pendingPrefsPatch;
  _pendingPrefsPatch = null;
  if (_savePrefsTimer) { clearTimeout(_savePrefsTimer); _savePrefsTimer = null; }
  try { localStorage.setItem(PREF_KEY, JSON.stringify({ ...loadPrefs(), ...patch })); }
  catch {}
}
function savePrefs(patch) {
  _pendingPrefsPatch = _pendingPrefsPatch ? { ..._pendingPrefsPatch, ...patch } : { ...patch };
  if (!_savePrefsTimer) {
    _savePrefsTimer = setTimeout(flushSavedPrefs, 220);
  }
}

function downloadBlob(blob, filename) {
  if (!blob) return;
  const u = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = u;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 1500);
}

// ============================================================
// 1. CORE ENGINES INITIALIZATION
// ============================================================
const metroDotsEl = $('metroDots');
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

const stageLoaderEl = $('stageLoader');
const stageLoaderText = $('stageLoaderText');

// Parse saved prefs & optional URL share preset upfront so boot loads ONLY the actual initial instrument & venue
const INITIAL_PREFS = loadPrefs();
let INITIAL_SHARED = null;
if (location.hash.startsWith('#quyin=')) {
  try { INITIAL_SHARED = JSON.parse(decodeURIComponent(atob(location.hash.slice(7)))); } catch {}
}
const VALID_BOOT_INSTS = new Set(listInstruments().map(d => d.id));
const BOOT_THEME = normalizeVenueKey(INITIAL_SHARED?.t || INITIAL_PREFS.theme || 'gold');
const BOOT_INST = (() => {
  const candidate = INITIAL_SHARED?.i || INITIAL_PREFS.inst;
  return (candidate && VALID_BOOT_INSTS.has(candidate)) ? candidate : 'piano';
})();

let currentInst = BOOT_INST;
let ensembleMode = false;
let ensembleInsts = [BOOT_INST];
let ensemblePlayStyle = 'symphony';
let octaveShift = 0;         // -2 .. +2 octaves
let kbdLayout = INITIAL_PREFS.kbdLayout === 'jianpu' ? 'jianpu' : 'chromatic'; // 'chromatic' (white+black direct) | 'jianpu' (21-key)
let playMode = ['single', 'sequence', 'repeat'].includes(INITIAL_PREFS.playMode) ? INITIAL_PREFS.playMode : 'single';
let loadingPieceKey = null;

const isEnsembleActive = () => ensembleInsts.length > 1;
const isPianoHudMode = () => ensembleInsts.includes('piano');
const isDrumsHudMode = () => currentInst === 'drums' && !isEnsembleActive();
const DRUM_NAME_BY_MIDI = new Map(DRUM_PADS.map(p => [p.midi, p.label]));
let activeScale = 'off';
let scaleLock = false;
let velocityCurve = 'normal';
let guzhengTuningKey = 'C';
let guzhengGlissDir = 1;
let guitarStrumIdx = 0;
let lastNonZeroVolume = DEFAULT_MASTER_VOLUME;
let tremoloOn = false;
let diziFingeringMode = 'tong5';
let lastDiziSoundingMidi = null;
const activeTremoloTimers = new Map();

// Free-play recent note capture (enables 1-click `.mid` export even without Looper)
const sessionMidiEvents = [];
let sessionMidiEpoch = 0;
function logSessionMidi(type, note, vel = 0.85) {
  const now = performance.now();
  if (!sessionMidiEvents.length || now - sessionMidiEpoch > 60_000 && type === 'on' && sessionMidiEvents.length > 200) {
    sessionMidiEvents.length = 0;
    sessionMidiEpoch = now;
  }
  if (!sessionMidiEvents.length) sessionMidiEpoch = now;
  sessionMidiEvents.push({ timeMs: Math.max(0, now - sessionMidiEpoch), type, note, vel });
  if (sessionMidiEvents.length > 600) sessionMidiEvents.splice(0, 2);
}

function applyVelocityCurve(rawVel) {
  const cfg = VELOCITY_CURVES[velocityCurve] || VELOCITY_CURVES.normal;
  const shaped = Math.pow(Math.max(0.08, Math.min(1.0, rawVel)), cfg.exp) * cfg.scale;
  return Math.max(0.12, Math.min(1.0, shaped));
}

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
    const txt = `${fmtTime(ms)}`;
    if (audio.isRecording) {
      if ($('btnRec')) { $('btnRec').dataset.ico = 'stop'; $('btnRec').textContent = txt; }
      if ($('btnRecMobile')) $('btnRecMobile').textContent = txt;
      if ($('btnToolRecWav')) { $('btnToolRecWav').dataset.ico = 'stop'; $('btnToolRecWav').textContent = `停止 WAV 录制 (${fmtTime(ms)})`; }
    }
  }
});

// Zero-wait startup: prefetch core 5–6 anchor sample bytes of the actual initial instrument
audio.prefetchCoreBytes(BOOT_INST, { lowPriority: false });

// Section 4.1: Dynamic UI Rendering from Instrument Registry (zero hardcoded instrument tabs/selects)
let instToolbarRovingBound = false;
function setupInstToolbarRovingFallback(bar) {
  if (!bar || instToolbarRovingBound || ('focusGroup' in HTMLElement.prototype)) return;
  instToolbarRovingBound = true;
  const getItems = () => [...bar.querySelectorAll('button:not([disabled]):not(.hidden)')];
  const syncTabStops = (focusedEl = null) => {
    const items = getItems();
    const target = (focusedEl && items.includes(focusedEl))
      ? focusedEl
      : (items.find(b => b.getAttribute('aria-pressed') === 'true') || items[0]);
    items.forEach(b => { b.tabIndex = b === target ? 0 : -1; });
  };
  syncTabStops();
  bar.addEventListener('focusin', ({ target }) => {
    const items = getItems();
    if (items.includes(target)) items.forEach(b => { b.tabIndex = b === target ? 0 : -1; });
  });
  bar.addEventListener('keydown', (e) => {
    const items = getItems();
    const idx = items.indexOf(document.activeElement);
    if (idx < 0 || !items.length) return;
    const rtl = getComputedStyle(bar).direction === 'rtl';
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      e.stopPropagation();
      items.forEach((b, i) => { b.tabIndex = i === nextIdx ? 0 : -1; });
      items[nextIdx].focus();
    }
  });
}

function renderInstrumentRegistryUI() {
  const insts = listInstruments();

  const tabsEl = $('instTabs');
  if (tabsEl) {
    tabsEl.innerHTML = '';
    const groupEl = document.createElement('div');
    groupEl.className = 'inst-tab-group';
    groupEl.setAttribute('role', 'group');
    groupEl.setAttribute('aria-label', '选择 3D 乐器');

    insts.forEach((def, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = ensembleInsts.includes(def.id);
      btn.className = 'tab-btn btn-compact' + (active ? ' active' : '');
      btn.dataset.inst = def.id;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.title = `${def.name || def.label || def.id} (Alt+${idx + 1} 直切 · Ctrl/Shift 点击可多选合奏)`;
      const dot = document.createElement('span');
      dot.className = 'inst-check-dot';
      dot.setAttribute('aria-hidden', 'true');
      const lbl = document.createElement('span');
      lbl.textContent = def.label || def.name || def.id;
      btn.append(dot, lbl);
      const warmInstIntent = () => {
        if (isPageClosing) return;
        if (typeof stage?.prefetchInstrument === 'function') stage.prefetchInstrument(def.id);
        else stage?.ensureModelLoaded?.(def.id);
        audio.prefetchCoreBytes(def.id, { lowPriority: true });
      };
      btn.addEventListener('pointerenter', warmInstIntent, { passive: true });
      btn.addEventListener('touchstart', warmInstIntent, { passive: true });
      btn.addEventListener('click', (e) => {
        if (ensembleMode || e.ctrlKey || e.metaKey || e.shiftKey) {
          if (!ensembleMode) ensembleMode = true;
          toggleEnsembleInstrument(def.id);
        } else {
          switchInstrument(def.id);
        }
      });
      groupEl.appendChild(btn);
    });

    const sep = document.createElement('span');
    sep.className = 'inst-nav-sep';
    sep.setAttribute('role', 'separator');
    sep.setAttribute('aria-orientation', 'vertical');

    const ensBtn = document.createElement('button');
    ensBtn.type = 'button';
    ensBtn.id = 'btnEnsembleMode';
    ensBtn.className = 'btn-compact toggle-btn ensemble-mode-btn';
    ensBtn.setAttribute('aria-pressed', (ensembleMode || ensembleInsts.length > 1) ? 'true' : 'false');
    ensBtn.setAttribute('aria-label', '多选合奏模式');
    ensBtn.title = '开启多选合奏模式：同时选择多件 3D 乐器同台交响演奏（也可按住 Ctrl/Shift 点击乐器快速多选）';
    const ensText = document.createElement('span');
    ensText.textContent = '合奏';
    const countBadge = document.createElement('span');
    countBadge.id = 'ensembleCountBadge';
    countBadge.className = 'ensemble-count-badge' + (ensembleInsts.length > 1 ? '' : ' hidden');
    countBadge.setAttribute('aria-hidden', 'true');
    countBadge.textContent = String(ensembleInsts.length);
    ensBtn.append(ensText, countBadge);
    ensBtn.addEventListener('click', () => toggleEnsembleMode());

    tabsEl.append(groupEl, sep, ensBtn);
    setupInstToolbarRovingFallback(tabsEl);
  }

  const presetsEl = $('ensemblePresetsGroup');
  if (presetsEl) {
    presetsEl.innerHTML = '';
    ENSEMBLE_PRESETS.forEach(preset => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-mini';
      btn.dataset.ensPreset = preset.id;
      btn.title = `${preset.label}：${preset.desc}`;
      btn.textContent = preset.label;
      btn.addEventListener('click', () => applyEnsemblePreset(preset));
      presetsEl.appendChild(btn);
    });
  }

  const layerEl = $('layerSelect');
  if (layerEl) {
    const prev = layerEl.value || 'none';
    layerEl.innerHTML = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = 'none';
    noneOpt.textContent = '关闭叠音 (独奏纯净)';
    layerEl.appendChild(noneOpt);
    insts.forEach(def => {
      const opt = document.createElement('option');
      opt.value = def.id;
      opt.textContent = def.layerLabel || `+ ${def.name} (${def.label})`;
      layerEl.appendChild(opt);
    });
    layerEl.value = prev;
  }

  const accompEl = $('ensembleAccompSelect');
  if (accompEl) {
    const prev = accompEl.value || 'none';
    accompEl.innerHTML = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = 'none';
    noneOpt.textContent = '关闭分轨 (同乐器独奏)';
    accompEl.appendChild(noneOpt);
    insts.forEach(def => {
      const opt = document.createElement('option');
      opt.value = def.id;
      opt.textContent = `伴奏声部 → ${def.name}`;
      accompEl.appendChild(opt);
    });
    accompEl.value = prev;
  }

  const jianpuInstEl = $('jianpuInstSel');
  if (jianpuInstEl) {
    const prev = jianpuInstEl.value || 'piano';
    jianpuInstEl.innerHTML = '';
    insts.filter(d => d.id !== 'drums').forEach(def => {
      const opt = document.createElement('option');
      opt.value = def.id;
      opt.textContent = `${def.label} · ${def.name}`;
      jianpuInstEl.appendChild(opt);
    });
    jianpuInstEl.value = prev;
  }
}
renderInstrumentRegistryUI();

// 3D Museum Tour Overlay Renderer
const tourOverlayEl = $('tourOverlay');
const tourPinEls = new Map();
function closeTourCard() {
  $('tourCard')?.classList.add('hidden');
}
function setTourMode(visible, { announce = true } = {}) {
  const next = !!visible;
  stage.setTourVisible(next);
  document.body.classList.toggle('tour-active', next);
  $('btnTourMode')?.setAttribute('aria-pressed', next ? 'true' : 'false');
  tourOverlayEl?.classList.toggle('hidden', !next);
  $('tourExitBar')?.classList.toggle('hidden', !next);
  if (!next) {
    closeTourCard();
    tourPinEls.forEach(pin => { pin.style.display = 'none'; });
    if (announce) setStatusText('已退出 3D 乐器结构导览');
  } else if (announce) {
    setStatusText('3D 乐器结构导览已开启 · 点击舞台亮点查看结构，点「退出导览」或按 Esc 退出');
  }
}
function exitTourMode(opts = {}) {
  const cardOpen = !!($('tourCard') && !$('tourCard').classList.contains('hidden'));
  const barOpen = !!($('tourExitBar') && !$('tourExitBar').classList.contains('hidden'));
  if (stage.tourVisible || cardOpen || barOpen) {
    setTourMode(false, opts);
    return true;
  }
  return false;
}
const tourSeenIds = new Set();
function renderTourHotspots(projected) {
  if (!tourOverlayEl || !stage.tourVisible) return;
  tourSeenIds.clear();
  for (const item of projected) {
    tourSeenIds.add(item.def.id);
    let pin = tourPinEls.get(item.def.id);
    if (!pin) {
      pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'tour-pin';
      pin.textContent = item.def.label;
      pin.addEventListener('pointerdown', (e) => e.stopPropagation());
      pin.addEventListener('click', (e) => {
        e.stopPropagation();
        audio.unlock();
        if (item.def.cam) applyCameraPresetUI(item.def.cam);
        if (item.def.demoMidi) {
          const demoInst = currentInst;
          const rawDemo = demoInst === 'drums' ? item.def.demoMidi : (item.def.demoMidi - audio.transpose);
          const sounded = triggerNoteOn(rawDemo, 0.85, false, { instOverride: demoInst, recordUser: false });
          setTimeout(() => triggerNoteOff(sounded, { instOverride: demoInst, recordUser: false }), 480);
        }
        $('tourCardTitle').textContent = item.def.label;
        $('tourCardDesc').textContent = item.def.desc;
        $('tourCard').classList.remove('hidden');
      });
      tourOverlayEl.appendChild(pin);
      tourPinEls.set(item.def.id, pin);
    }
    if (item.visible && item.x > 16 && item.x < window.innerWidth - 16 && item.y > 56 && item.y < window.innerHeight - 90) {
      pin.style.display = 'inline-flex';
      const halfW = Math.max(56, (pin.offsetWidth || 112) * 0.5);
      const clampedX = Math.max(halfW + 8, Math.min(window.innerWidth - halfW - 8, item.x));
      pin.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${item.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    } else {
      pin.style.display = 'none';
    }
  }
  for (const [id, pin] of tourPinEls) {
    if (!tourSeenIds.has(id)) { pin.remove(); tourPinEls.delete(id); }
  }
}

const stage = new ConcertStage3D($('stage3d'), {
  abortSignal: pageAbort.signal,
  initialTheme: BOOT_THEME,
  initialInst: BOOT_INST,
  onNoteOn: (hitMidi, vel, _src, hitInst) => {
    // B6: Pressing any 3D physical key/string/hole always plays & illuminates that exact physical pitch
    const targetInst = (isEnsembleActive() && hitInst && ensembleInsts.includes(hitInst)) ? hitInst : null;
    const isPercHit = targetInst ? targetInst === 'drums' : isDrumsHudMode();
    const rawMidi = isPercHit ? hitMidi : (hitMidi - audio.transpose);
    const mapKey = `${targetInst || ''}:${hitMidi}`;
    const prev = active3DNoteMap.get(mapKey);
    if (prev !== undefined) {
      active3DNoteMap.delete(mapKey);
      triggerNoteOff(prev.midi, { instOverride: prev.inst });
    }
    const soundedRaw = triggerNoteOn(rawMidi, vel, true, { instOverride: targetInst });
    active3DNoteMap.set(mapKey, { midi: soundedRaw, inst: targetInst });
  },
  onNoteOff: (hitMidi, _src, hitInst) => {
    const targetInst = (isEnsembleActive() && hitInst && ensembleInsts.includes(hitInst)) ? hitInst : null;
    const mapKey = `${targetInst || ''}:${hitMidi}`;
    const entry = active3DNoteMap.get(mapKey);
    if (entry) {
      active3DNoteMap.delete(mapKey);
      triggerNoteOff(entry.midi, { instOverride: entry.inst });
      return;
    }
    const isPercHit = targetInst ? targetInst === 'drums' : isDrumsHudMode();
    const fallbackRaw = isPercHit ? hitMidi : (hitMidi - audio.transpose);
    triggerNoteOff(fallbackRaw, { instOverride: targetInst });
  },
  onPedalToggle: (pedalType) => {
    audio.unlock();
    if (pedalType === 'sustain') toggleSustainLock({ announce: false });
    else if (pedalType === 'unaCorda') setUnaCorda(!audio.unaCordaOn);
    else if (pedalType === 'sostenuto') setSostenuto(!audio.sostenutoOn);
  },
  onModelState: (inst, state, pct) => {
    if (!ensembleInsts.includes(inst)) return;
    const label = getInstrument(inst)?.name || inst;
    if (state === 'loading') {
      stageLoaderEl?.classList.remove('done');
      if (stageLoaderText) stageLoaderText.textContent = pct > 0 ? `正在载入 ${label} (${pct}%)...` : `正在载入 ${label}...`;
    } else if (state === 'ready') {
      const allReady = ensembleInsts.every(id => !!stage.models[id]);
      if (allReady) {
        stageLoaderEl?.classList.add('done');
        if (isEnsembleActive()) {
          const names = ensembleInsts.map(id => getInstrument(id)?.label || id).join(' + ');
          setStatusText(`同台交响合奏已就绪（${ensembleInsts.length}件）：${names} · 选曲或直接弹奏即可齐鸣`);
        } else {
          setStatusText(`${label} 3D 模型已就绪 · 点击/滑奏琴键与琴弦，或点「合奏」「导览」「导演」探索舞台`);
        }
      }
    } else if (state === 'error') {
      stageLoaderEl?.classList.add('done');
      setStatusText(`${label} 3D 模型载入失败，请检查本地资源后重试`);
    }
  },
  onContextLost: () => {
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    playback.pause();
    setStatusText('WebGL 渲染上下文已中断，请刷新页面恢复');
  },
  onHotspotsFrame: renderTourHotspots
});

// ============================================================
// 2. NOTE STATE, READOUT, PEDALS & MULTI-TRACK LOOPER
// ============================================================
const activeDisplayNotes = new Set();
const activeCodeToMidi = new Map();
const pointerActiveNotes = new Map();
const active3DNoteMap = new Map();
const activeHardwareMidiMap = new Map();
const visualSoundingByRaw = new Map();
const visualSoundingByInst = new Map(); // Map<instId, Map<rawMidi, soundingMidi>>
const activePadTimers = new Map();
const lyreDomByMidi = new Map();
const pianoDomByMidi = new Map();
const drumDomByMidi = new Map();
const midiToKeyRatio = new Map();

const brandPillEl = document.querySelector('.brand-pill');
const readoutGroupEl = $('readoutGroup');
const activeNotePillEl = $('activeNotePill');
const activeChordPillEl = $('activeChordPill');
const diziFingeringPillEl = $('diziFingeringPill');
if (activeChordPillEl) {
  activeChordPillEl.classList.remove('hidden');
  activeChordPillEl.classList.add('is-empty');
  activeChordPillEl.textContent = '--';
}

function computeDiziFingering(soundingMidi, mode = diziFingeringMode) {
  return getDiziFingeringInfo(soundingMidi, mode);
}

let lastDiziPillText = '';
let lastDiziSoundingState = false;

function updateDiziPill(force = false) {
  const isDizi = currentInst === 'dizi' && !isEnsembleActive();
  brandPillEl?.classList.toggle('dizi-active', isDizi);
  activeChordPillEl?.classList.toggle('hidden', isDizi);
  diziFingeringPillEl?.classList.toggle('hidden', !isDizi);
  if (!isDizi) return;

  const isSounding = activeDisplayNotes.size > 0;
  let targetSounding = lastDiziSoundingMidi;
  if (isSounding) {
    let highest = -Infinity;
    activeDisplayNotes.forEach(m => { if (m > highest) highest = m; });
    if (highest > -Infinity) {
      targetSounding = highest + audio.transpose;
      lastDiziSoundingMidi = targetSounding;
    }
  }

  let nextText;
  let drawerText;
  if (targetSounding !== null) {
    const info = computeDiziFingering(targetSounding, diziFingeringMode);
    const arrow = info.isOverblow ? '↑' : '';
    const modeLbl = info.modeLabel || (diziFingeringMode === 'tong2' ? '筒音作2' : '筒音作5');
    nextText = `${modeLbl} ${info.dots}${arrow}`;
    drawerText = `${info.dots}${arrow}`;
  } else {
    const modeLbl = diziFingeringMode === 'tong2' ? '筒音作2' : '筒音作5';
    nextText = `${modeLbl} · 就绪`;
    drawerText = modeLbl;
  }

  if (force || nextText !== lastDiziPillText) {
    lastDiziPillText = nextText;
    if (diziFingeringPillEl) diziFingeringPillEl.textContent = nextText;
    if ($('diziDrawerDots')) $('diziDrawerDots').textContent = drawerText;
  }
  if (force || isSounding !== lastDiziSoundingState) {
    lastDiziSoundingState = isSounding;
    diziFingeringPillEl?.classList.toggle('is-sounding', isSounding);
  }
}

function setDiziFingeringMode(mode, { persist = true, announce = true } = {}) {
  const next = mode === 'tong2' ? 'tong2' : 'tong5';
  diziFingeringMode = next;
  if (typeof stage.setDiziFingering === 'function') {
    stage.setDiziFingering(next);
  }

  const isTong2 = next === 'tong2';
  $('btnDiziTong5')?.classList.toggle('active', !isTong2);
  $('btnDiziTong5')?.setAttribute('aria-pressed', !isTong2 ? 'true' : 'false');
  $('btnDiziTong2')?.classList.toggle('active', isTong2);
  $('btnDiziTong2')?.setAttribute('aria-pressed', isTong2 ? 'true' : 'false');

  const quickBtn = $('btnDiziFingeringQuick');
  if (quickBtn) {
    quickBtn.textContent = isTong2 ? '筒音作2' : '筒音作5';
    quickBtn.setAttribute('aria-pressed', isTong2 ? 'true' : 'false');
  }
  if ($('diziModeHint')) {
    $('diziModeHint').textContent = DIZI_FINGERING_MODES[next]?.desc || (isTong2
      ? '经典民乐指法：2 全按 · 5 按前三孔'
      : '标准 C 调指法：5 全按 · 1 按前三孔');
  }
  updateDiziPill(true);
  if (persist) savePrefs({ diziFingering: next });
  if (announce && currentInst === 'dizi') {
    setStatusText(`竹笛指法已切换为：${isTong2 ? '筒音作 2 (低音2全按 / 5按前三孔)' : '筒音作 5 (标准 · 5全按 / 1按前三孔)'}`);
  }
}

function setMidiKeyClass(midi, className, active) {
  const lEl = lyreDomByMidi.get(midi);
  if (lEl) lEl.classList.toggle(className, active);
  const pEl = pianoDomByMidi.get(midi);
  if (pEl) pEl.classList.toggle(className, active);
  const dEl = drumDomByMidi.get(midi);
  if (dEl) dEl.classList.toggle(className, active);
}

let readoutDirty = false;
let lastReadoutFlushMs = 0;
let lastNoteText = '--';
let lastChordText = '--';
let lastChordEmpty = true;
let readoutIdleTimer = null;

function flushActiveReadout(force = false) {
  if (!activeNotePillEl || !activeChordPillEl) return;
  const now = performance.now();
  if (!force && playback.isPlaying && now - lastReadoutFlushMs < 65) return;
  readoutDirty = false;
  lastReadoutFlushMs = now;

  const isDiziSolo = currentInst === 'dizi' && !isEnsembleActive();
  const isDrumSolo = isDrumsHudMode();
  const hasNotes = activeDisplayNotes.size > 0;

  if (hasNotes || isDiziSolo) {
    if (readoutIdleTimer) { clearTimeout(readoutIdleTimer); readoutIdleTimer = null; }
    readoutGroupEl?.classList.remove('is-idle');
  } else if (readoutGroupEl && !readoutGroupEl.classList.contains('is-idle')) {
    // Hold readout gently for 380ms so fast arpeggios never blink in/out between notes
    if (!readoutIdleTimer) {
      readoutIdleTimer = setTimeout(() => {
        readoutIdleTimer = null;
        if (activeDisplayNotes.size === 0 && !(currentInst === 'dizi' && !isEnsembleActive())) {
          readoutGroupEl.classList.add('is-idle');
        }
      }, 380);
    }
  }

  let nextNoteText = hasNotes
    ? [...activeDisplayNotes]
        .sort((a, b) => a - b)
        .slice(-3)
        .map(m => isDrumSolo ? (DRUM_NAME_BY_MIDI.get(m) || '鼓击') : midiToName(m + audio.transpose))
        .join(' · ')
    : (readoutIdleTimer ? lastNoteText : '--');
  if (nextNoteText !== lastNoteText) {
    lastNoteText = nextNoteText;
    activeNotePillEl.textContent = nextNoteText;
  }

  if (isDiziSolo) {
    updateDiziPill(false);
  } else if (isDrumSolo) {
    activeChordPillEl.classList.add('is-empty');
  } else {
    const sounding = audio.getActiveSoundingMidis(activeDisplayNotes);
    const chord = detectChord(sounding);
    const nextChordText = chord || (readoutIdleTimer ? lastChordText : '--');
    const nextEmpty = !chord && !readoutIdleTimer;
    if (nextChordText !== lastChordText) {
      lastChordText = nextChordText;
      activeChordPillEl.textContent = nextChordText;
    }
    if (nextEmpty !== lastChordEmpty) {
      lastChordEmpty = nextEmpty;
      activeChordPillEl.classList.toggle('is-empty', nextEmpty);
    }
  }
}

function updateActiveReadout(immediate = false) {
  readoutDirty = true;
  if (immediate || !playback.isPlaying || activeDisplayNotes.size === 0) {
    flushActiveReadout(true);
  }
}

function unlockAudioOnGesture() {
  if (isPageClosing) return;
  if (audio.audioCtx && audio.audioCtx.state === 'running' && audio._iosUnlocked) return;
  audio.unlock();
}
['touchstart', 'touchend', 'pointerdown', 'click', 'keydown'].forEach(evt => {
  window.addEventListener(evt, unlockAudioOnGesture, { capture: true, passive: true, signal: pageAbort.signal });
});

function resolveInputMidi(rawMidi, isUserInput) {
  if (isUserInput && scaleLock && activeScale !== 'off') {
    return quantizeMidiToScale(rawMidi, activeScale, audio.transpose);
  }
  return rawMidi;
}

function isMidiStillHeldByAnyInput(midi) {
  for (const m of activeCodeToMidi.values()) if (m === midi) return true;
  for (const entry of pointerActiveNotes.values()) if (entry.midi === midi) return true;
  for (const entry of active3DNoteMap.values()) {
    const m = typeof entry === 'object' ? entry.midi : entry;
    if (m === midi) return true;
  }
  for (const m of activeHardwareMidiMap.values()) if (m === midi) return true;
  if (isMidiHeldByAnyPad(midi)) return true;
  return false;
}

function triggerVisualOnlyOn(midi, vel = 0.85, instId = null) {
  const isPercTarget = instId ? instId === 'drums' : isDrumsHudMode();
  const soundingMidi = isPercTarget ? midi : (midi + audio.transpose);
  const targetInst = instId || null;
  const update2D = !targetInst || targetInst === currentInst;

  if (update2D) {
    activeDisplayNotes.add(midi);
    if (currentInst === 'dizi' && !isEnsembleActive()) lastDiziSoundingMidi = soundingMidi;
    updateActiveReadout(false);
    setMidiKeyClass(midi, 'active', true);
    if (isPercTarget) {
      setTimeout(() => {
        activeDisplayNotes.delete(midi);
        setMidiKeyClass(midi, 'active', false);
        updateActiveReadout(false);
      }, 150);
    }
  }

  if (targetInst) {
    let map = visualSoundingByInst.get(targetInst);
    if (!map) { map = new Map(); visualSoundingByInst.set(targetInst, map); }
    const prevVisual = map.get(midi);
    if (prevVisual !== undefined && prevVisual !== soundingMidi) {
      stage.triggerVisualNoteOff(prevVisual, targetInst);
    }
    map.set(midi, soundingMidi);
    stage.triggerVisualNoteOn(soundingMidi, vel, targetInst);
  } else {
    const prevVisual = visualSoundingByRaw.get(midi);
    if (prevVisual !== undefined && prevVisual !== soundingMidi) {
      stage.triggerVisualNoteOff(prevVisual);
    }
    visualSoundingByRaw.set(midi, soundingMidi);
    stage.triggerVisualNoteOn(soundingMidi, vel);
  }
}

function triggerVisualOnlyOff(midi, instId = null) {
  const targetInst = instId || null;
  const heldByUser = isMidiStillHeldByAnyInput(midi);
  const update2D = !targetInst || targetInst === currentInst;

  if (update2D && !heldByUser) {
    activeDisplayNotes.delete(midi);
    updateActiveReadout(false);
    setMidiKeyClass(midi, 'active', false);
  }

  if (heldByUser) return;

  if (targetInst) {
    const map = visualSoundingByInst.get(targetInst);
    const soundingMidi = map && map.has(midi) ? map.get(midi) : (midi + audio.transpose);
    map?.delete(midi);
    stage.triggerVisualNoteOff(soundingMidi, targetInst);
  } else {
    const soundingMidi = visualSoundingByRaw.has(midi) ? visualSoundingByRaw.get(midi) : (midi + audio.transpose);
    visualSoundingByRaw.delete(midi);
    stage.triggerVisualNoteOff(soundingMidi);
  }
}

function stopTremoloFor(midi) {
  const tid = activeTremoloTimers.get(midi);
  if (tid) { clearInterval(tid); activeTremoloTimers.delete(midi); }
}

function triggerNoteOn(rawMidi, vel = 0.85, isUserInput = false, { instOverride = null, recordUser = true } = {}) {
  if (isPageClosing) return rawMidi;
  const isPerc = instOverride ? instOverride === 'drums' : isDrumsHudMode();
  const midi = isPerc ? rawMidi : resolveInputMidi(rawMidi, isUserInput);
  const soundingMidi = isPerc ? midi : (midi + audio.transpose);
  const shapedVel = isUserInput ? applyVelocityCurve(vel) : vel;

  if (isUserInput && typeof audio.prioritizeNoteDecode === 'function') {
    if (instOverride) audio.prioritizeNoteDecode(instOverride, soundingMidi);
    else ensembleInsts.forEach(id => audio.prioritizeNoteDecode(id, soundingMidi));
  }

  audio.playNote(midi, shapedVel, instOverride ? { instOverride } : undefined);
  const update2D = !instOverride || instOverride === currentInst;
  if (update2D) {
    activeDisplayNotes.add(midi);
    if (currentInst === 'dizi' && !isEnsembleActive()) lastDiziSoundingMidi = soundingMidi;
    updateActiveReadout(isUserInput);
    setMidiKeyClass(midi, 'active', true);
  }

  if (instOverride) {
    let map = visualSoundingByInst.get(instOverride);
    if (!map) { map = new Map(); visualSoundingByInst.set(instOverride, map); }
    const prevVisual = map.get(midi);
    if (prevVisual !== undefined && prevVisual !== soundingMidi) {
      stage.triggerVisualNoteOff(prevVisual, instOverride);
    }
    map.set(midi, soundingMidi);
    stage.triggerVisualNoteOn(soundingMidi, shapedVel, instOverride);
  } else {
    const prevVisual = visualSoundingByRaw.get(midi);
    if (prevVisual !== undefined && prevVisual !== soundingMidi) {
      stage.triggerVisualNoteOff(prevVisual);
    }
    visualSoundingByRaw.set(midi, soundingMidi);
    stage.triggerVisualNoteOn(soundingMidi, shapedVel);
  }

  if (isUserInput) {
    if (recordUser) {
      waterfall.pushUserNoteOn(midi);
      looper.recordUserEvent('on', midi, shapedVel);
      logSessionMidi('on', midi, shapedVel);
    }
    if (!isPerc) earTrainer?.handleUserSoundingNote(soundingMidi);

    const hitRes = playback.handleUserPracticeInput(midi, (target) =>
      isPianoHudMode() ? pianoDomByMidi.has(target) : (isDrumsHudMode() ? drumDomByMidi.has(target) : lyreDomByMidi.has(target))
    );
    if (hitRes === 'miss') {
      const b = $('practiceBanner');
      b?.classList.add('miss-flash');
      setTimeout(() => b?.classList.remove('miss-flash'), 240);
    }
    // Guzheng rapid plucked tremolo while key is held (scoped strictly to guzheng in ensemble mode)
    if (ensembleInsts.includes('guzheng') && tremoloOn && (!instOverride || instOverride === 'guzheng')) {
      stopTremoloFor(midi);
      const tid = setInterval(() => {
        if (isPageClosing || !activeDisplayNotes.has(midi) || !ensembleInsts.includes('guzheng') || !tremoloOn) {
          stopTremoloFor(midi);
          return;
        }
        const tv = Math.max(0.45, shapedVel * (0.78 + Math.random() * 0.24));
        audio.playNote(midi, tv, { instOverride: 'guzheng' });
        stage.triggerVisualNoteOn(midi + audio.transpose, tv, 'guzheng');
      }, 88);
      activeTremoloTimers.set(midi, tid);
    }
  }
  return midi;
}

function isMidiHeldByAnyPad(midi) {
  for (const rec of activePadTimers.values()) {
    if (rec.soundedNotes ? rec.soundedNotes.has(midi) : rec.pad.notes.includes(midi)) return true;
  }
  return false;
}

function triggerNoteOff(midi, { instOverride = null, recordUser = true } = {}) {
  if (isPageClosing) return;
  stopTremoloFor(midi);
  if (isMidiStillHeldByAnyInput(midi)) return;

  audio.releaseNote(midi, instOverride ? { instOverride } : undefined);
  const update2D = !instOverride || instOverride === currentInst;
  if (update2D) {
    activeDisplayNotes.delete(midi);
    updateActiveReadout(false);
    setMidiKeyClass(midi, 'active', false);
  }
  if (instOverride) {
    const map = visualSoundingByInst.get(instOverride);
    const isPerc = instOverride === 'drums';
    const soundingMidi = map && map.has(midi) ? map.get(midi) : (isPerc ? midi : (midi + audio.transpose));
    map?.delete(midi);
    stage.triggerVisualNoteOff(soundingMidi, instOverride);
  } else {
    const soundingMidi = visualSoundingByRaw.has(midi) ? visualSoundingByRaw.get(midi) : (isDrumsHudMode() ? midi : (midi + audio.transpose));
    visualSoundingByRaw.delete(midi);
    stage.triggerVisualNoteOff(soundingMidi);
  }
  if (recordUser) {
    waterfall.pushUserNoteOff(midi);
    looper.recordUserEvent('off', midi, 0);
    logSessionMidi('off', midi, 0);
  }
}

function releaseAllActivePads() {
  if (!activePadTimers.size) return;
  const recs = [...activePadTimers.values()];
  activePadTimers.clear();
  recs.forEach(rec => {
    rec.timers.forEach(clearTimeout);
    rec.btn.classList.remove('active');
    const notesToRelease = rec.soundedNotes ? [...rec.soundedNotes] : rec.pad.notes;
    notesToRelease.forEach(m => triggerNoteOff(m));
  });
}

function releaseUserHeldInputs() {
  releaseAllActivePads();
  activeTremoloTimers.forEach(clearInterval);
  activeTremoloTimers.clear();
  const heldNotes = new Set();
  activeCodeToMidi.forEach(m => heldNotes.add(m));
  activeCodeToMidi.clear();
  pointerActiveNotes.forEach(entry => heldNotes.add(entry.midi));
  pointerActiveNotes.clear();
  const held3D = [...active3DNoteMap.values()];
  active3DNoteMap.clear();
  activeHardwareMidiMap.forEach(m => heldNotes.add(m));
  activeHardwareMidiMap.clear();
  heldNotes.forEach(m => triggerNoteOff(m));
  held3D.forEach(entry => {
    if (typeof entry === 'object' && entry) triggerNoteOff(entry.midi, { instOverride: entry.inst });
    else triggerNoteOff(entry);
  });
  waterfall.releaseAllUserNotes();
  audio.setPitchBend(0);
  $('btnPitchBend')?.setAttribute('aria-pressed', 'false');
  if (sustainHeldByKey) {
    sustainHeldByKey = false;
    if (!sustainLocked) setSustain(false);
  }
}

function releaseAllVisualNotes() {
  releaseUserHeldInputs();
  [...activeDisplayNotes].forEach(m => {
    audio.releaseNote(m);
    setMidiKeyClass(m, 'active', false);
    const sMidi = visualSoundingByRaw.has(m) ? visualSoundingByRaw.get(m) : (isDrumsHudMode() ? m : (m + audio.transpose));
    visualSoundingByRaw.delete(m);
    stage.triggerVisualNoteOff(sMidi);
    looper.recordUserEvent('off', m, 0);
    logSessionMidi('off', m, 0);
  });
  if (visualSoundingByRaw.size > 0) {
    visualSoundingByRaw.forEach(sMidi => stage.triggerVisualNoteOff(sMidi));
    visualSoundingByRaw.clear();
  }
  if (visualSoundingByInst.size > 0) {
    visualSoundingByInst.forEach((map, instId) => {
      map.forEach(sMidi => stage.triggerVisualNoteOff(sMidi, instId));
      map.clear();
    });
    visualSoundingByInst.clear();
  }
  ensembleInsts.forEach(id => stage.clearInstrumentVisuals(id, { immediate: true }));
  activeDisplayNotes.clear();
  updateActiveReadout(true);
}

let sustainHeldByKey = false;
let sustainLocked = false;

function setSustainVisual(on) {
  const active = !!on;
  stage.setSustainPedal(active);
  const ind = $('pedalInd');
  if (ind) {
    ind.classList.toggle('on', active);
    ind.setAttribute('aria-pressed', active ? 'true' : 'false');
    ind.textContent = active ? (sustainLocked ? '延音 锁' : '延音 ON') : '延音 OFF';
  }
  updateActiveReadout(false);
}

function setSustain(on, { syncLock = false } = {}) {
  const active = !!on;
  if (!active) {
    sustainLocked = false;
    sustainHeldByKey = false;
  } else if (syncLock) {
    sustainLocked = true;
  }
  audio.setSustain(active);
  setSustainVisual(active);
}

function toggleSustainLock({ announce = true } = {}) {
  audio.unlock();
  if (sustainLocked || audio.sustainOn) {
    setSustain(false);
    if (announce) setStatusText('延音踏板：OFF (\\ 锁定 / 按住 ` 临时踩下)');
  } else {
    setSustain(true, { syncLock: true });
    if (announce) setStatusText('延音踏板锁定：ON (\\ 取消 / 按住 ` 临时踩下)');
  }
}

function setUnaCorda(on) {
  audio.setUnaCorda(on);
  stage.setUnaCordaPedal(on);
  const btn = $('btnUnaCorda');
  if (btn) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function setSostenuto(on) {
  audio.setSostenuto(on);
  stage.setSostenutoPedal(on);
  const btn = $('btnSostenuto');
  if (btn) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}

// ============================================================
// 3. LOOKAHEAD MIDI PLAYBACK CLOCK + SCORE + WATERFALL + LOOPER
// ============================================================
const scoreRenderer = new ScoreRenderer($('scoreContent'), {
  onNoteClick: (item) => {
    audio.unlock();
    if (playback.events.length > 0) {
      playback.seek(item.startMs);
      scoreRenderer.updatePlayhead(item.startMs);
      if (!playback.isPlaying) {
        const sounded = triggerNoteOn(item.rawMidi, 0.84, true);
        setTimeout(() => triggerNoteOff(sounded), 260);
      }
    } else {
      const sounded = triggerNoteOn(item.rawMidi, 0.84, true);
      setTimeout(() => triggerNoteOff(sounded), 260);
    }
  },
  onPageChange: (info) => {
    const lbl = $('scorePageLabel');
    if (lbl) lbl.textContent = `${info.page}/${info.totalPages}`;
    if ($('btnScorePrevPage')) $('btnScorePrevPage').disabled = info.page <= 1;
    if ($('btnScoreNextPage')) $('btnScoreNextPage').disabled = info.page >= info.totalPages;
  }
});

const playback = new MidiPlaybackClock(audio, {
  onVisualNoteOn: (midi, vel, instId) => triggerVisualOnlyOn(midi, vel, instId),
  onVisualNoteOff: (midi, instId) => triggerVisualOnlyOff(midi, instId),
  onSustain: (on) => setSustainVisual(on),
  onStopCleanup: () => { releaseAllVisualNotes(); setSustain(false); },
  onStateChange: () => { updateTransportUI(); updateLoopButtons(); },
  onPracticeUpdate: () => updatePracticeBanner(),
  onPieceEnded: () => {
    if (studio?.onPlaybackPieceEnded?.()) return;
    if (playMode === 'repeat' && playback.events.length > 0) {
      setTimeout(() => {
        if (!isPageClosing && !playback.isPlaying && playMode === 'repeat' && playback.events.length > 0) {
          playback.seek(0);
          playback.play();
        }
      }, 360);
    } else if (playMode === 'sequence') {
      setTimeout(() => {
        if (!isPageClosing && !playback.isPlaying && playMode === 'sequence') {
          playAdjacentPiece(1);
        }
      }, 550);
    } else {
      updateTransportUI(true);
      setStatusText('演奏完毕 · 点击曲库或「下一曲」切换');
    }
  },
  onPracticeComplete: (summary) => {
    const banner = $('practiceBanner');
    const prompt = $('practicePrompt');
    const comboEl = $('practiceCombo');
    const btnHard = $('btnLoopHardest');
    if (!banner || !prompt || !comboEl) return;
    const grade = summary.accuracy >= 95 ? 'S' : (summary.accuracy >= 85 ? 'A' : (summary.accuracy >= 70 ? 'B' : 'C'));
    banner.classList.remove('hidden');
    prompt.textContent = `练习完成 (${grade}级) · 命中率 ${summary.accuracy}% · 最高连击 ${summary.maxCombo}`;
    comboEl.textContent = `错音 ${summary.misses}`;
    if (btnHard && summary.suggestedLoop) {
      btnHard.classList.remove('hidden');
      btnHard.onclick = () => {
        playback.loopA = summary.suggestedLoop.a;
        playback.loopB = summary.suggestedLoop.b;
        updateLoopButtons();
        playback.seek(playback.loopA);
        playback.play();
      };
    }
    setStatusText(`跟弹结算：${summary.title} · 评级 ${grade} (${summary.accuracy}% 准确率 / 最高连击 ${summary.maxCombo})`);
  }
});

const looper = new MultiTrackLooper(audio, {
  onVisualNoteOn: (midi, vel, instId) => triggerVisualOnlyOn(midi, vel, instId),
  onVisualNoteOff: (midi, instId) => triggerVisualOnlyOff(midi, instId),
  onStateChange: (st) => {
    if ($('looperBadge')) $('looperBadge').textContent = `${st.tracks.length} 轨`;
    const recBtn = $('btnLooperRec');
    if (recBtn) {
      recBtn.classList.toggle('recording', st.isOverdubbing || st.countInBeatsLeft > 0);
      if (st.countInBeatsLeft > 0) { recBtn.dataset.ico = 'metro'; recBtn.textContent = `预备 ${st.countInBeatsLeft}`; }
      else { recBtn.dataset.ico = st.isOverdubbing ? 'stop' : 'record'; recBtn.textContent = st.isOverdubbing ? '结束叠录' : '叠录'; }
    }
    const playBtn = $('btnLooperPlay');
    if (playBtn) {
      playBtn.disabled = st.tracks.length === 0 && !st.isPlaying;
      playBtn.dataset.ico = st.isPlaying ? 'stop' : 'play';
      playBtn.textContent = st.isPlaying ? '停止' : '循环';
    }
    if ($('btnLooperUndo')) $('btnLooperUndo').disabled = st.tracks.length === 0 && !st.isOverdubbing;
    if ($('btnLooperClear')) $('btnLooperClear').disabled = st.tracks.length === 0 && !st.isOverdubbing;

    const listEl = $('looperTracks');
    if (listEl) {
      listEl.innerHTML = '';
      st.tracks.forEach(tr => {
        const row = document.createElement('div');
        row.className = 'looper-track-row' + (tr.muted ? ' muted' : '');

        const head = document.createElement('div');
        head.className = 'looper-track-head';
        const title = document.createElement('span');
        title.textContent = tr.name;
        const muteBtn = document.createElement('button');
        muteBtn.type = 'button';
        muteBtn.className = 'btn-mini';
        muteBtn.dataset.ico = tr.muted ? 'mute' : 'volume';
        muteBtn.textContent = tr.muted ? '已静音' : '发声';
        muteBtn.addEventListener('click', () => looper.toggleTrackMute(tr.id));
        head.append(title, muteBtn);

        const mixRow = document.createElement('div');
        mixRow.className = 'looper-mix-row';

        const volCell = document.createElement('label');
        volCell.className = 'looper-mix-cell';
        volCell.innerHTML = '<span>音量</span>';
        const volSl = document.createElement('input');
        volSl.type = 'range';
        volSl.min = '0'; volSl.max = '1.4'; volSl.step = '0.05';
        volSl.value = String(tr.volume ?? 1.0);
        syncSliderVisual(volSl);
        volSl.addEventListener('input', () => {
          syncSliderVisual(volSl);
          looper.setTrackMix(tr.id, { volume: parseFloat(volSl.value) });
        });
        volCell.appendChild(volSl);

        const panCell = document.createElement('label');
        panCell.className = 'looper-mix-cell';
        panCell.innerHTML = '<span>声像</span>';
        const panSl = document.createElement('input');
        panSl.type = 'range';
        panSl.min = '-0.7'; panSl.max = '0.7'; panSl.step = '0.05';
        panSl.value = String(tr.pan ?? 0);
        syncSliderVisual(panSl);
        panSl.addEventListener('input', () => {
          syncSliderVisual(panSl);
          looper.setTrackMix(tr.id, { pan: parseFloat(panSl.value) });
        });
        panCell.appendChild(panSl);

        mixRow.append(volCell, panCell);
        row.append(head, mixRow);
        listEl.appendChild(row);
      });
    }
  }
});

let lastScoreMeta = null;
function refreshScoreFromTrackMixer() {
  if (!playback.notesSpan.length || !lastScoreMeta) return;
  const audibleSpans = playback.notesSpan.filter(s =>
    typeof playback.isTrackAudible !== 'function' || playback.isTrackAudible(s.trackIndex ?? s.track ?? 0)
  );
  scoreRenderer.setScore({
    spans: audibleSpans,
    title: lastScoreMeta.title,
    bpm: lastScoreMeta.bpm,
    beatsPerBar: lastScoreMeta.beatsPerBar,
    beatUnit: lastScoreMeta.beatUnit,
    keySig: lastScoreMeta.keySig,
    tempoMap: lastScoreMeta.tempoMap,
    transpose: audio.transpose
  });
  scoreRenderer.updatePlayhead(playback.playheadMs);
  waterfall.markDirty();
}

const trackMixer = new TrackMixerUI({
  detailsEl: $('trackMixerDetails'),
  listEl: $('trackMixerList'),
  countBadgeEl: $('mixerTrackCount'),
  resetBtnEl: $('btnMixerReset'),
  onConfigChange: (trackIndex, patch) => {
    if (typeof playback.setTrackConfig === 'function') {
      playback.setTrackConfig(trackIndex, patch);
    }
    if (patch.instrument) {
      if (typeof audio.preloadInstrument === 'function') {
        audio.preloadInstrument(patch.instrument).catch?.(() => {});
      } else {
        audio.loadInstrumentSamples(patch.instrument);
      }
    }
    if (typeof playback.getTrackConfigs === 'function') {
      trackMixer.syncConfigs(playback.getTrackConfigs());
    }
    if ('muted' in patch || 'solo' in patch) {
      refreshScoreFromTrackMixer();
    } else {
      waterfall.markDirty();
    }
  },
  onReset: () => {
    playback.resetTrackConfigs?.();
    trackMixer.syncConfigs(playback.getTrackConfigs?.() || []);
    refreshScoreFromTrackMixer();
  }
});

const earTrainerTimers = new Set();
const activeEarTrackKeys = new Set();
let earVoiceSeq = 0;
function cancelEarTrainerAudio() {
  earTrainerTimers.forEach(clearTimeout);
  earTrainerTimers.clear();
  for (const tk of activeEarTrackKeys) {
    audio.releaseTrackVoices?.(tk, { fast: true });
  }
  activeEarTrackKeys.clear();
}

const earTrainer = new EarTrainerUI({
  detailsEl: $('earTrainerDetails'),
  badgeEl: $('earBadge'),
  modeSelectEl: $('earModeSelect'),
  scaleSelectEl: $('earScaleSelect'),
  nextBtnEl: $('btnEarNext'),
  replayBtnEl: $('btnEarReplay'),
  streakEl: $('earStreak'),
  accuracyEl: $('earAccuracy'),
  feedbackEl: $('earFeedback'),
  choicesEl: $('earChoices'),
  playAudioOnly: (concertMidi, vel = 0.85, durMs = 750) => {
    if (isPageClosing) return;
    audio.unlock();
    const curDef = getInstrument(currentInst);
    // Avoid unpitched drums or monophonic/2-voice choke during interval & chord ear training
    const usePianoFallback = currentInst === 'drums'
      || (earTrainer?.mode !== 'note' && (curDef?.acoustics?.monophonic || (curDef?.acoustics?.maxPolyphony && curDef.acoustics.maxPolyphony < 4)));
    const instAtStart = usePianoFallback ? 'piano' : currentInst;
    if (typeof audio.prioritizeNoteDecode === 'function') {
      audio.prioritizeNoteDecode(instAtStart, concertMidi);
    }
    const rawMidi = concertMidi - audio.transpose;
    const trackKey = `ear_${++earVoiceSeq}`;
    activeEarTrackKeys.add(trackKey);
    audio.playNote(rawMidi, vel, { instOverride: instAtStart, trackKey });
    const tid = setTimeout(() => {
      earTrainerTimers.delete(tid);
      activeEarTrackKeys.delete(trackKey);
      if (!isPageClosing) {
        audio.releaseNote(rawMidi, { instOverride: instAtStart, trackKey, force: true, fast: false });
      }
    }, durMs);
    earTrainerTimers.add(tid);
  },
  stopAudio: cancelEarTrainerAudio,
  onStatus: setStatusText
});

// ============================================================
// 4. 2D INTERACTIVE KEYBOARD, CHORD PADS & WATERFALL
// ============================================================
const lyreHud = $('lyreHud');
const pianoHud = $('pianoHud');
const pianoHudWrap = $('pianoHudWrap');
const drumHud = $('drumHud');
let showFull88Keys = false;
let padsVisible = false;
let padArpMode = true;
let waterfallEnabled = true;
let hudCollapsed = false;

function buildDrumStrip() {
  if (!drumHud) return;
  drumHud.innerHTML = '';
  drumDomByMidi.clear();
  DRUM_PADS.forEach(pad => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'drum-pad';
    btn.style.setProperty('--pad-accent', pad.color || 'var(--gold)');
    btn.dataset.midi = String(pad.midi);
    btn.innerHTML = `<span class="dp-key">${pad.key}</span><span class="dp-name">${pad.label}</span>`;
    btn.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      audio.unlock();
      const sounded = triggerNoteOn(pad.midi, 0.90, true);
      setTimeout(() => triggerNoteOff(sounded), 140);
    });
    drumDomByMidi.set(pad.midi, btn);
    drumHud.appendChild(btn);
  });
}
buildDrumStrip();

function bind2DKeyPointer(el, midi, isPianoWhite = false) {
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.pointerType === 'mouse') e.preventDefault();
    e.stopPropagation();
    if (e.pointerType !== 'mouse') {
      try { if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId); } catch {}
    }
    audio.unlock();
    // Vertical touch-position velocity on white piano keys (lower = louder)
    let vel = 0.88;
    if (isPianoWhite) {
      const rect = el.getBoundingClientRect();
      const yFrac = Math.max(0.15, Math.min(1.0, (e.clientY - rect.top) / Math.max(1, rect.height)));
      vel = 0.48 + yFrac * 0.50;
    }
    const targetMidi = midi + octaveShift * 12;
    const soundedMidi = triggerNoteOn(targetMidi, vel, true);
    pointerActiveNotes.set(e.pointerId, { midi: soundedMidi, rawMidi: targetMidi, el });
  });

  el.addEventListener('pointerenter', e => {
    if (e.pointerType !== 'mouse' || !pointerActiveNotes.has(e.pointerId)) return;
    const targetMidi = midi + octaveShift * 12;
    const prev = pointerActiveNotes.get(e.pointerId);
    if (prev.rawMidi === targetMidi) return;
    const nextSounded = resolveInputMidi(targetMidi, true);
    if (prev.midi === nextSounded) {
      pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: targetMidi, el });
      return;
    }
    pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: targetMidi, el });
    triggerNoteOff(prev.midi);
    triggerNoteOn(targetMidi, 0.84, true);
  });
}

function handle2DContainerGlissando(e) {
  if (e.pointerType === 'mouse' || !pointerActiveNotes.has(e.pointerId)) return;
  const hitEl = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.g-key, .pw, .pb');
  if (!hitEl || hitEl.dataset.midi === undefined) return;
  const baseMidi = parseInt(hitEl.dataset.midi, 10);
  if (Number.isNaN(baseMidi)) return;
  const nextMidi = baseMidi + octaveShift * 12;
  const prev = pointerActiveNotes.get(e.pointerId);
  if (!prev || prev.rawMidi === nextMidi) return;
  const nextSounded = resolveInputMidi(nextMidi, true);
  if (prev.midi === nextSounded) {
    pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: nextMidi, el: hitEl });
    return;
  }
  pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: nextMidi, el: hitEl });
  triggerNoteOff(prev.midi);
  triggerNoteOn(nextMidi, 0.84, true);
}
lyreHud.addEventListener('pointermove', handle2DContainerGlissando);
pianoHud.addEventListener('pointermove', handle2DContainerGlissando);

function releasePointerKey(e) {
  if (activePadTimers.has(e.pointerId)) {
    const rec = activePadTimers.get(e.pointerId);
    activePadTimers.delete(e.pointerId);
    rec.timers.forEach(clearTimeout);
    rec.btn.classList.remove('active');
    const notesToRelease = rec.soundedNotes ? [...rec.soundedNotes] : rec.pad.notes;
    notesToRelease.forEach(m => triggerNoteOff(m));
  }
  if (!pointerActiveNotes.has(e.pointerId)) return;
  const prev = pointerActiveNotes.get(e.pointerId);
  pointerActiveNotes.delete(e.pointerId);
  triggerNoteOff(prev.midi);
}
window.addEventListener('pointerup', releasePointerKey, { signal: pageAbort.signal });
window.addEventListener('pointercancel', releasePointerKey, { signal: pageAbort.signal });

function buildLyreStrip() {
  lyreHud.innerHTML = '';
  lyreDomByMidi.clear();
  LYRE_ROWS.forEach(row => {
    const rEl = document.createElement('div'); rEl.className = 'lyre-row';
    const tag = document.createElement('div'); tag.className = 'row-tag' + (row.isMid ? ' mid' : ''); tag.textContent = row.tag;
    rEl.appendChild(tag);
    row.semis.forEach((semi, idx) => {
      const midi = (row.oct + 1) * 12 + semi;
      const k = document.createElement('div');
      k.className = 'g-key' + (row.isMid ? ' mid-row' : '');
      k.setAttribute('role', 'button');
      k.setAttribute('aria-label', `${SOLFEGE[idx]} ${midiToName(midi + octaveShift * 12)}`);
      k.dataset.midi = String(midi);
      const kLabel = kbdLayout === 'chromatic' ? (CHROMATIC_MIDI_TO_LABEL[midi] || '·') : (MIDI_TO_LABEL[midi] || '');
      k.innerHTML = `<span class="sol">${SOLFEGE[idx]}</span><span class="kmap">${kLabel}</span>`;
      lyreDomByMidi.set(midi + octaveShift * 12, k);
      bind2DKeyPointer(k, midi, false);
      rEl.appendChild(k);
    });
    lyreHud.appendChild(rEl);
  });
  applyScaleHighlights();
}

function syncBottom88Class() {
  const active88 = !!(showFull88Keys && isPianoHudMode());
  $('hudBottom')?.classList.toggle('is-full-88', active88);
  pianoHudWrap?.classList.toggle('is-full-88', active88);
  pianoHud?.classList.toggle('is-full-88', active88);
}

let pianoResizeSyncTimer = null;

function buildPianoStrip() {
  pianoHud.innerHTML = '';
  midiToKeyRatio.clear();
  pianoDomByMidi.clear();
  syncBottom88Class();

  const isChromatic = kbdLayout === 'chromatic';
  const octOffset = octaveShift * 12;
  const minMidi = showFull88Keys ? 21 : Math.max(21, 48 + octOffset);
  const maxMidi = showFull88Keys ? 108 : Math.min(108, 83 + octOffset);

  let whiteCount = 0;
  for (let m = minMidi; m <= maxMidi; m++) if (!BLACK_SEMIS.has(m % 12)) whiteCount++;
  const blackWidthPct = (0.62 / whiteCount) * 100;

  let wIdx = 0;
  const blacks = [];
  for (let midi = minMidi; midi <= maxMidi; midi++) {
    const semi = midi % 12, isBlack = BLACK_SEMIS.has(semi), isMid = midi >= 60 && midi <= 71;
    // Always compensate for octaveShift so bind2DKeyPointer / glissando plays the exact displayed key in 88-key mode too
    const baseMidi = midi - octOffset;
    if (!isBlack) {
      const el = document.createElement('div');
      el.className = 'pw' + (isMid ? ' mid-oct' : '');
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', midiToName(midi));
      el.dataset.midi = String(baseMidi);
      const octNum = Math.floor(midi / 12) - 1;
      const lbl = isChromatic ? (CHROMATIC_MIDI_TO_LABEL[baseMidi] || '') : (MIDI_TO_LABEL[baseMidi] || '');
      if (showFull88Keys) {
        // 88-key single-screen mode: show crisp C1–C8 anchor marks (+ subtle key shortcut) without crowding
        const cMark = semi === 0 ? `<span class="n">C${octNum}</span>` : '';
        const kMark = lbl ? `<span class="k">${lbl}</span>` : '';
        el.innerHTML = cMark + kMark;
      } else {
        el.innerHTML = `<span class="n">${NOTE_NAMES[semi]}${octNum}</span>` + (lbl ? `<span class="k">${lbl}</span>` : '');
      }
      pianoDomByMidi.set(midi, el);
      if (activeDisplayNotes.has(midi)) el.classList.add('active');
      bind2DKeyPointer(el, baseMidi, true);
      pianoHud.appendChild(el);
      midiToKeyRatio.set(midi, [(wIdx + 0.5) / whiteCount, 0.88 / whiteCount]);
      wIdx++;
    } else {
      const leftPct = (wIdx / whiteCount) * 100 - blackWidthPct * 0.5;
      blacks.push({ midi, baseMidi, leftPct });
      midiToKeyRatio.set(midi, [wIdx / whiteCount, 0.60 / whiteCount]);
    }
  }
  blacks.forEach(b => {
    const el = document.createElement('div');
    const blackLbl = isChromatic ? (CHROMATIC_MIDI_TO_LABEL[b.baseMidi] || '') : '';
    el.className = 'pb' + (blackLbl ? ' has-kmap' : '');
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', midiToName(b.midi));
    el.style.width = `${blackWidthPct.toFixed(4)}%`;
    el.style.left = `${b.leftPct.toFixed(4)}%`;
    el.dataset.midi = String(b.baseMidi);
    el.textContent = isChromatic ? blackLbl : (showFull88Keys ? '' : '#');
    pianoDomByMidi.set(b.midi, el);
    if (activeDisplayNotes.has(b.midi)) el.classList.add('active');
    bind2DKeyPointer(el, b.baseMidi, false);
    pianoHud.appendChild(el);
  });

  applyScaleHighlights();
  if (pianoHudWrap) pianoHudWrap.scrollLeft = 0;
  requestAnimationFrame(() => {
    waterfall.resize();
    waterfall.syncMetrics();
    syncStageHudMetrics();
  });
  if (pianoResizeSyncTimer) clearTimeout(pianoResizeSyncTimer);
  pianoResizeSyncTimer = setTimeout(() => {
    pianoResizeSyncTimer = null;
    if (!isPageClosing) {
      waterfall.resize();
      waterfall.syncMetrics();
      syncStageHudMetrics();
    }
  }, 230);
}

function applyScaleHighlights() {
  const sc = SCALES[activeScale];
  const pcSet = sc && sc.pcs ? new Set(sc.pcs) : null;
  const applyTo = (map) => {
    map.forEach((el, midi) => {
      if (!pcSet) {
        el.classList.remove('in-scale', 'out-scale');
      } else {
        const inSc = pcSet.has(((midi % 12) + 12) % 12);
        el.classList.toggle('in-scale', inSc);
        el.classList.toggle('out-scale', scaleLock && !inSc);
      }
    });
  };
  applyTo(pianoDomByMidi);
  applyTo(lyreDomByMidi);
}

const waterfall = new WaterfallVisualizer($('waterfallWrap'), $('waterfallCanvas'), {
  pianoHudEl: pianoHud,
  pianoHudWrapEl: pianoHudWrap,
  midiToKeyRatio
});

buildLyreStrip();
buildPianoStrip();

function syncStageHudMetrics() {
  const bottomPx = $('hudBottom')?.offsetHeight || 0;
  const scorePx = scoreVisible ? ($('scorePanel')?.offsetHeight || 0) : 0;
  if (bottomPx > 0) document.documentElement.style.setProperty('--hud-bottom-h', `${bottomPx}px`);
  stage.setHudMetrics({ collapsed: hudCollapsed, bottomPx, scorePx });
}

// One-Tap Golden-8 Chord Pads
function transposeChordLabel(baseLabel, semi) {
  const m = baseLabel.match(/^([A-G]#?)(.*)$/);
  if (!m) return baseLabel;
  const idx = NOTE_NAMES.indexOf(m[1]);
  return idx < 0 ? baseLabel : `${NOTE_NAMES[(idx + semi + 12) % 12]}${m[2]}`;
}

const arrangerPadPointers = new Set();
function renderChordPads() {
  const grid = $('chordPadsGrid');
  if (!grid) return;
  releaseAllActivePads();
  arrangerPadPointers.clear();
  grid.innerHTML = '';
  CHORD_PADS.forEach(pad => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chord-pad';
    btn.innerHTML = `<span class="cp-name">${transposeChordLabel(pad.label, audio.transpose)}</span><span class="cp-roman">${pad.roman}</span>`;

    const playPad = (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.pointerType === 'mouse') e.preventDefault();
      audio.unlock();
      if (arranger && arranger.isRunning) {
        arrangerPadPointers.add(e.pointerId);
        arranger.setChord({ name: transposeChordLabel(pad.label, audio.transpose), notes: pad.notes }, true);
        btn.classList.add('active');
        setTimeout(() => btn.classList.remove('active'), 180);
        return;
      }
      if (activePadTimers.has(e.pointerId)) stopPad(e);
      try { btn.setPointerCapture(e.pointerId); } catch {}
      btn.classList.add('active');
      const timers = [];
      const soundedNotes = new Set();
      pad.notes.forEach((m, i) => {
        const tid = setTimeout(() => {
          if (!activePadTimers.has(e.pointerId)) return;
          const sounded = triggerNoteOn(m, 0.78 + i * 0.02, true);
          soundedNotes.add(sounded);
        }, padArpMode ? i * 42 : 0);
        timers.push(tid);
      });
      activePadTimers.set(e.pointerId, { btn, pad, timers, soundedNotes });
    };
    const stopPad = (e) => {
      if (arranger && arranger.isRunning) {
        if (!arrangerPadPointers.has(e.pointerId)) return;
        arrangerPadPointers.delete(e.pointerId);
        if (arrangerPadPointers.size === 0) arranger.releaseChord();
        return;
      }
      const rec = activePadTimers.get(e.pointerId);
      if (!rec) return;
      activePadTimers.delete(e.pointerId);
      try { if (rec.btn.hasPointerCapture?.(e.pointerId)) rec.btn.releasePointerCapture(e.pointerId); } catch {}
      rec.timers.forEach(clearTimeout);
      rec.btn.classList.remove('active');
      const notesToRelease = rec.soundedNotes ? [...rec.soundedNotes] : rec.pad.notes;
      notesToRelease.forEach(m => triggerNoteOff(m));
    };
    btn.addEventListener('pointerdown', playPad);
    btn.addEventListener('pointerup', stopPad);
    btn.addEventListener('pointercancel', stopPad);
    btn.addEventListener('lostpointercapture', stopPad);
    btn.addEventListener('pointerleave', stopPad);
    grid.appendChild(btn);
  });
}
renderChordPads();

// ============================================================
// 5. REPERTOIRE, TRANSPORT, SCORE & PRACTICE UI
// ============================================================
const midiBufferCache = new Map();
let activeRepertoireFilter = 'all';
let playLoadToken = 0;
let userLibraryItems = [];
let userMidis = [];
const ephemeralUserMidiBuffers = new Map();
let pendingDeleteUserMidiId = null;
let pendingDeleteTimer = null;
let activeRenameUserMidiId = null;

function toUserMidiKey(id) {
  return `user:${id}`;
}

function parseUserMidiKey(key) {
  return (typeof key === 'string' && key.startsWith('user:') && key.length > 5)
    ? key.slice(5)
    : null;
}

function getAudioUserLibraryItems() {
  return userLibraryItems.filter(item => item && item.sourceType === 'audio');
}

function isValidPieceKey(key) {
  if (!key) return false;
  if (BUILTIN_MIDIS[key]) return true;
  const umid = parseUserMidiKey(key);
  if (umid && userMidis.some(u => u.id === umid)) return true;
  return getAudioUserLibraryItems().some(u => u.id === key);
}

function computeParsedDurationMs(parsed) {
  let maxMs = 0;
  if (Array.isArray(parsed?.notes) && parsed.notes.length) {
    for (const n of parsed.notes) {
      const end = Number(n?.endMs ?? n?.startMs ?? 0);
      if (end > maxMs) maxMs = end;
    }
  }
  if (maxMs <= 0 && Array.isArray(parsed?.events) && parsed.events.length) {
    for (const ev of parsed.events) {
      const t = Number(ev?.timeMs ?? 0);
      if (t > maxMs) maxMs = t;
    }
  }
  return Math.round(maxMs);
}

function clearPendingDeleteState({ rerender = false } = {}) {
  if (pendingDeleteTimer) {
    clearTimeout(pendingDeleteTimer);
    pendingDeleteTimer = null;
  }
  if (pendingDeleteUserMidiId !== null) {
    pendingDeleteUserMidiId = null;
    if (rerender) {
      renderDemoList();
    } else {
      document.querySelectorAll('.demo-user-del.is-confirming').forEach(btn => {
        btn.classList.remove('is-confirming');
        btn.dataset.ico = 'trash';
        btn.textContent = '';
        btn.title = '删除';
        if (btn.dataset.origAriaLabel) btn.setAttribute('aria-label', btn.dataset.origAriaLabel);
      });
    }
  }
}

document.addEventListener('pointerdown', (e) => {
  if (!pendingDeleteUserMidiId) return;
  const delBtn = e.target?.closest?.('.demo-user-del.is-confirming');
  if (!delBtn || delBtn.dataset.userMidiId !== pendingDeleteUserMidiId) {
    clearPendingDeleteState();
  }
}, { signal: pageAbort.signal });

function exportParsedRecordToMidi(record) {
  if (!record || !Array.isArray(record.events) || !record.events.length) return;
  const byTrack = new Map();
  for (const ev of record.events) {
    if (ev.type !== 'on' && ev.type !== 'off' && ev.type !== 'sustain') continue;
    const tIdx = ev.trackIndex ?? ev.track ?? 0;
    if (!byTrack.has(tIdx)) byTrack.set(tIdx, []);
    byTrack.get(tIdx).push(ev);
  }
  const trackMetaByIdx = new Map((record.tracks || []).map(t => [t.index ?? t.track, t]));
  const smfTracks = [...byTrack.entries()].sort((a, b) => a[0] - b[0]).map(([tIdx, evs]) => {
    const tm = trackMetaByIdx.get(tIdx);
    return {
      inst: tm?.isDrum ? 'drums' : (tm?.suggestedInstrument || record.inst || 'piano'),
      isDrum: !!tm?.isDrum,
      name: tm?.name || `Track ${tIdx + 1}`,
      events: evs
    };
  });
  const blob = encodeSmfMidi(smfTracks, {
    bpm: record.bpm || record.meta?.bpm || 108,
    beatsPerBar: record.meta?.beatsPerBar || 4
  });
  if (blob) {
    downloadBlob(blob, `${record.title.replace(/[\\/:*?"<>|]/g, '_')}.mid`);
    setStatusText(`已导出标准 MIDI：${record.title}.mid`);
  }
}

async function playUserLibraryRecord(record, { autoPlay = true } = {}) {
  if (!record || !record.events?.length) return;
  audio.unlock();
  studio?.onManualPieceSelected?.();
  const token = ++playLoadToken;
  const targetInst = record.inst || currentInst;
  if (record.hasDrums && targetInst !== 'drums' && !isEnsembleActive()) {
    await applyEnsembleSelection([targetInst, 'drums'], { primaryInst: targetInst, keepMode: true, announce: false });
    if (token !== playLoadToken || isPageClosing) return;
  }
  await startMidiPerformance(
    record.events,
    record.title,
    targetInst,
    audio.currentSpace,
    record.id,
    token,
    record.meta || { bpm: record.bpm || 108, beatsPerBar: 4, beatUnit: 4, keySig: record.keySig || 'C' },
    autoPlay,
    record.tracks || null
  );
}

async function playUserMidiById(id, { autoPlay = true } = {}) {
  if (!id) return;
  const key = toUserMidiKey(id);
  audio.unlock();
  playback.stop(false);
  const token = ++playLoadToken;
  loadingPieceKey = key;
  updateTransportUI(true);

  try {
    const metaItem = userMidis.find(u => u.id === id) || null;
    const rec = await getUserMidi(id);
    if (isPageClosing || token !== playLoadToken) return;
    const buf = (rec?.buffer instanceof ArrayBuffer)
      ? rec.buffer
      : (ephemeralUserMidiBuffers.get(id) || null);
    if (!buf) {
      setStatusText('未找到该本地曲目的 MIDI 数据，请重新导入');
      return;
    }

    const parsed = parseMidiFile(buf);
    if (!parsed.events || !parsed.events.some(e => e.type === 'on')) {
      setStatusText(`本地 MIDI 曲目「${rec?.title || metaItem?.title || id}」不含可演奏音符`);
      return;
    }

    const savedInstCandidate = rec?.inst || metaItem?.inst || currentInst || 'piano';
    const savedInst = hasInstrument(savedInstCandidate) ? savedInstCandidate : 'piano';
    const targetInst = (ensembleMode || isEnsembleActive()) ? currentInst : savedInst;
    stage.ensureModelLoaded(targetInst);
    if (ensembleMode || isEnsembleActive()) {
      ensembleInsts.forEach(instId => audio.loadCoreSamples(instId, 1200));
    } else {
      audio.loadCoreSamples(targetInst, 1200);
    }

    const title = rec?.title || metaItem?.title || stripAudioExtension(rec?.fileName || '本地曲目');
    const mergedMeta = {
      ...parsed.meta,
      bpm: parsed.meta.tempoMap?.length ? parsed.meta.bpm : (rec?.bpm || metaItem?.bpm || parsed.meta.bpm),
      beatsPerBar: parsed.meta.hasTimeSig ? parsed.meta.beatsPerBar : (rec?.beatsPerBar || metaItem?.beatsPerBar || parsed.meta.beatsPerBar),
      keySig: rec?.keySig || metaItem?.keySig || parsed.meta.keySig
    };
    await startMidiPerformance(
      parsed.events,
      title,
      savedInst,
      audio.currentSpace,
      key,
      token,
      mergedMeta,
      autoPlay,
      parsed.tracks || null
    );
  } finally {
    if (loadingPieceKey === key && token === playLoadToken) {
      loadingPieceKey = null;
      updateTransportUI(true);
    }
  }
}

async function playByKey(key, { autoPlay = true } = {}) {
  if (!key) return;
  const umid = parseUserMidiKey(key);
  if (umid) {
    return playUserMidiById(umid, { autoPlay });
  }
  const audioItem = getAudioUserLibraryItems().find(u => u.id === key);
  if (audioItem) {
    return playUserLibraryRecord(audioItem, { autoPlay });
  }
  if (BUILTIN_MIDIS[key]) {
    return playBuiltinPiece(key, { autoPlay });
  }
}

function startInlineRenameUserMidi(row, item, { isAudio = false } = {}) {
  if (!row || !item) return;
  clearPendingDeleteState();
  activeRenameUserMidiId = item.id;

  const playBtn = row.querySelector('.demo-btn');
  if (!playBtn) return;

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'demo-rename-input';
  input.value = item.title || '';
  input.maxLength = 80;
  input.setAttribute('aria-label', `重命名 ${item.title}`);
  input.dataset.userMidiId = item.id;

  let finished = false;
  const cleanup = () => {
    activeRenameUserMidiId = null;
    renderDemoList();
  };
  const cancel = () => {
    if (finished) return;
    finished = true;
    cleanup();
  };
  const commit = async () => {
    if (finished) return;
    finished = true;
    const nextTitle = input.value.trim();
    activeRenameUserMidiId = null;
    if (!nextTitle || nextTitle === item.title) {
      renderDemoList();
      return;
    }
    const res = isAudio
      ? await renameUserLibraryItem(item.id, nextTitle)
      : await renameUserMidi(item.id, nextTitle);
    if (res?.ok && res.record) {
      if (isAudio) await refreshUserLibrary();
      else await refreshUserMidis();
      const itemKey = isAudio ? item.id : toUserMidiKey(item.id);
      if (playback.activeKey === itemKey) {
        playback.title = res.record.title;
        if ($('trackName')) $('trackName').textContent = res.record.title;
        if ($('cinemaWatermark')) $('cinemaWatermark').textContent = `${res.record.title} · 穹音 3D 工坊`;
        scoreRenderer.title = res.record.title;
        if (lastScoreMeta) lastScoreMeta.title = res.record.title;
        updateScoreMetaUI();
      }
      setStatusText(`已重命名本地曲目：${res.record.title}`);
    } else {
      renderDemoList();
    }
  };

  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  });
  input.addEventListener('blur', () => {
    if (!finished) commit();
  });

  playBtn.replaceWith(input);
  input.focus();
  input.select();
}

function renderRepertoireFilters() {
  const bar = $('repertoireFilters');
  if (!bar) return;
  bar.innerHTML = '';
  const totalUserCount = userMidis.length + getAudioUserLibraryItems().length;
  const allFilters = [
    ...REPERTOIRE_FILTERS,
    { id: 'user', label: `我的导入 (${totalUserCount})` }
  ];
  allFilters.forEach(f => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'filter-pill' + (activeRepertoireFilter === f.id ? ' active' : '');
    b.dataset.cat = f.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', activeRepertoireFilter === f.id ? 'true' : 'false');
    b.textContent = f.label;
    b.addEventListener('click', () => {
      activeRepertoireFilter = f.id;
      clearPendingDeleteState();
      renderRepertoireFilters();
      renderDemoList();
    });
    bar.appendChild(b);
  });
}

function renderDemoList() {
  const list = $('demoList');
  if (!list) return;
  list.innerHTML = '';

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.className = 'btn-import-midi';
  importBtn.id = 'btnImportMidi';
  importBtn.dataset.ico = 'waveform';
  importBtn.textContent = '导入 .MP3 / .WAV（AI 扒谱）或 .MID';
  importBtn.addEventListener('click', () => $('midiFileInput').click());
  list.appendChild(importBtn);

  const audioUserItems = getAudioUserLibraryItems();
  const hasAnyUserTracks = userMidis.length > 0 || audioUserItems.length > 0;

  // Render persisted User MIDI Library & AI Audio items when filter is 'user' or 'all'
  if (activeRepertoireFilter === 'user' || (activeRepertoireFilter === 'all' && hasAnyUserTracks)) {
    if (activeRepertoireFilter === 'user' && !hasAnyUserTracks) {
      const empty = document.createElement('div');
      empty.className = 'demo-empty-state';
      empty.innerHTML = '<strong>本地曲库暂无曲目</strong><span>点击上方按钮或直接拖入 .mid / .midi / 音频文件，将自动保存至本地曲库，刷新后依然保留。</span>';
      list.appendChild(empty);
    }

    userMidis.forEach(item => {
      const itemKey = toUserMidiKey(item.id);
      const row = document.createElement('div');
      row.className = 'demo-row-user';
      row.dataset.userMidiId = item.id;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'demo-btn demo-btn-local'
        + (playback.isPlaying && playback.activeKey === itemKey ? ' playing' : '')
        + (loadingPieceKey === itemKey ? ' loading' : '');
      btn.dataset.demo = itemKey;
      const instLabel = getInstrument(item.inst)?.label || item.inst || '钢琴';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'demo-title';
      titleSpan.textContent = item.title;

      const tagsWrap = document.createElement('span');
      tagsWrap.className = 'demo-tags';
      const localBadge = document.createElement('span');
      localBadge.className = 'local-badge';
      localBadge.textContent = '本地';
      const instTag = document.createElement('span');
      instTag.className = 'demo-tag';
      instTag.textContent = instLabel;
      tagsWrap.append(localBadge, instTag);

      btn.append(titleSpan, tagsWrap);
      btn.addEventListener('click', () => {
        clearPendingDeleteState();
        studio?.onManualPieceSelected?.();
        playUserMidiById(item.id, { autoPlay: true }).catch(err => {
          if (!isPageClosing) setStatusText(`播放本地曲目失败: ${err?.message || err}`);
        });
      });

      const dlMidiBtn = document.createElement('button');
      dlMidiBtn.type = 'button';
      dlMidiBtn.className = 'demo-user-act';
      dlMidiBtn.dataset.ico = 'download';
      dlMidiBtn.title = '导出 .MID 文件';
      dlMidiBtn.setAttribute('aria-label', `导出 ${item.title} 为 MIDI`);
      dlMidiBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const rec = await getUserMidi(item.id);
        const buf = rec?.buffer instanceof ArrayBuffer ? rec.buffer : ephemeralUserMidiBuffers.get(item.id);
        if (!buf) {
          setStatusText('未找到该本地曲目的 MIDI 数据');
          return;
        }
        downloadBlob(new Blob([buf], { type: 'audio/midi' }), `${item.title.replace(/[\\/:*?"<>|]/g, '_')}.mid`);
        setStatusText(`已导出本地 MIDI：${item.title}.mid`);
      });

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'demo-user-act demo-user-rename';
      renameBtn.dataset.action = 'rename';
      renameBtn.dataset.userMidiId = item.id;
      renameBtn.dataset.ico = 'edit';
      renameBtn.title = '重命名';
      renameBtn.setAttribute('aria-label', `重命名 ${item.title}`);
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        startInlineRenameUserMidi(row, item, { isAudio: false });
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      const isConfirming = pendingDeleteUserMidiId === item.id;
      delBtn.className = 'demo-user-act demo-user-del del' + (isConfirming ? ' is-confirming' : '');
      delBtn.dataset.action = 'delete';
      delBtn.dataset.userMidiId = item.id;
      delBtn.dataset.origAriaLabel = `删除 ${item.title}`;
      delBtn.title = isConfirming ? '再次点击确认删除' : '删除';
      delBtn.setAttribute('aria-label', isConfirming ? `确认删除 ${item.title}` : `删除 ${item.title}`);
      delBtn.dataset.ico = isConfirming ? '' : 'trash';
      delBtn.textContent = isConfirming ? '确认删除' : '';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (pendingDeleteUserMidiId !== item.id) {
          clearPendingDeleteState();
          pendingDeleteUserMidiId = item.id;
          delBtn.classList.add('is-confirming');
          delBtn.dataset.ico = '';
          delBtn.textContent = '确认删除';
          delBtn.title = '再次点击确认删除';
          delBtn.setAttribute('aria-label', `确认删除 ${item.title}`);
          pendingDeleteTimer = setTimeout(() => {
            if (pendingDeleteUserMidiId === item.id) {
              clearPendingDeleteState();
            }
          }, 4000);
          return;
        }
        clearPendingDeleteState();
        const delRes = await deleteUserMidi(item.id);
        ephemeralUserMidiBuffers.delete(item.id);
        if (delRes?.ok) {
          if (playback.activeKey === itemKey) {
            playback.stop(false);
          }
          await refreshUserMidis();
          setStatusText(`已从本地曲库删除：${item.title}`);
        } else {
          setStatusText('删除本地曲目失败，请稍后重试');
        }
      });

      row.append(btn, dlMidiBtn, renameBtn, delBtn);
      list.appendChild(row);
    });

    audioUserItems.forEach(item => {
      const row = document.createElement('div');
      row.className = 'demo-row-user';
      row.dataset.userMidiId = item.id;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'demo-btn' + (playback.isPlaying && playback.activeKey === item.id ? ' playing' : '');
      btn.dataset.demo = item.id;
      const badge = item.hasDrums ? 'AI合奏' : 'AI扒谱';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'demo-title';
      titleSpan.textContent = item.title;
      const tagsWrap = document.createElement('span');
      tagsWrap.className = 'demo-tags';
      const localBadge = document.createElement('span');
      localBadge.className = 'local-badge';
      localBadge.textContent = '本地';
      const tagSpan = document.createElement('span');
      tagSpan.className = 'demo-tag';
      tagSpan.textContent = badge;
      tagsWrap.append(localBadge, tagSpan);
      btn.append(titleSpan, tagsWrap);
      btn.addEventListener('click', () => {
        clearPendingDeleteState();
        playUserLibraryRecord(item, { autoPlay: true }).catch(err => {
          if (!isPageClosing) setStatusText(`播放导入曲目失败: ${err?.message || err}`);
        });
      });

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'demo-user-act';
      dlBtn.dataset.ico = 'download';
      dlBtn.title = '导出为标准 .MID 文件';
      dlBtn.setAttribute('aria-label', `导出 ${item.title} 为 MIDI`);
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        exportParsedRecordToMidi(item);
      });

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'demo-user-act demo-user-rename';
      renameBtn.dataset.action = 'rename';
      renameBtn.dataset.userMidiId = item.id;
      renameBtn.dataset.ico = 'edit';
      renameBtn.title = '重命名';
      renameBtn.setAttribute('aria-label', `重命名 ${item.title}`);
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        startInlineRenameUserMidi(row, item, { isAudio: true });
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      const isConfirming = pendingDeleteUserMidiId === item.id;
      delBtn.className = 'demo-user-act demo-user-del del' + (isConfirming ? ' is-confirming' : '');
      delBtn.dataset.action = 'delete';
      delBtn.dataset.userMidiId = item.id;
      delBtn.dataset.origAriaLabel = `删除 ${item.title}`;
      delBtn.title = isConfirming ? '再次点击确认删除' : '删除';
      delBtn.setAttribute('aria-label', isConfirming ? `确认删除 ${item.title}` : `删除 ${item.title}`);
      delBtn.dataset.ico = isConfirming ? '' : 'trash';
      delBtn.textContent = isConfirming ? '确认删除' : '';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (pendingDeleteUserMidiId !== item.id) {
          clearPendingDeleteState();
          pendingDeleteUserMidiId = item.id;
          delBtn.classList.add('is-confirming');
          delBtn.dataset.ico = '';
          delBtn.textContent = '确认删除';
          delBtn.title = '再次点击确认删除';
          delBtn.setAttribute('aria-label', `确认删除 ${item.title}`);
          pendingDeleteTimer = setTimeout(() => {
            if (pendingDeleteUserMidiId === item.id) clearPendingDeleteState();
          }, 4000);
          return;
        }
        clearPendingDeleteState();
        const delOk = await deleteUserLibraryItem(item.id);
        if (delOk) {
          if (playback.activeKey === item.id) playback.stop(false);
          await refreshUserLibrary();
          setStatusText(`已删除导入曲目：${item.title}`);
        } else {
          setStatusText('删除导入曲目失败，请稍后重试');
        }
      });

      row.append(btn, dlBtn, renameBtn, delBtn);
      list.appendChild(row);
    });
  }

  if (activeRepertoireFilter === 'user') return;

  Object.entries(BUILTIN_MIDIS).forEach(([key, item]) => {
    if (activeRepertoireFilter !== 'all' && item.category !== activeRepertoireFilter) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'demo-btn' + (playback.isPlaying && playback.activeKey === key ? ' playing' : '');
    btn.dataset.demo = key;
    const instLabel = getInstrument(item.inst)?.label || item.tag;
    btn.innerHTML = `<span>${item.title}</span><span class="demo-tag">${instLabel}</span>`;
    btn.addEventListener('click', () => {
      audio.unlock();
      studio?.onManualPieceSelected?.();
      playBuiltinPiece(key).catch(err => {
        if (isPageClosing || err?.name === 'AbortError') return;
        setStatusText(`读取示范曲失败: ${err?.message || err}`);
      });
    });
    list.appendChild(btn);
  });
}

async function refreshUserMidis() {
  const res = await listUserMidis();
  userMidis = Array.isArray(res?.items) ? res.items : [];
  renderRepertoireFilters();
  renderDemoList();
  rebuildScorePieceSelect();
  updateTransportUI(true);
  return res;
}

async function refreshUserLibrary() {
  userLibraryItems = await listUserLibrary();
  renderRepertoireFilters();
  renderDemoList();
  rebuildScorePieceSelect();
  updateTransportUI(true);
}
renderRepertoireFilters();
renderDemoList();

function clearTargetWaitHighlights() {
  document.querySelectorAll('.target-wait').forEach(el => el.classList.remove('target-wait'));
}

function updatePracticeBanner() {
  const banner = $('practiceBanner');
  const prompt = $('practicePrompt');
  const comboEl = $('practiceCombo');
  const btnHard = $('btnLoopHardest');
  if (!banner || !prompt || !comboEl) return;

  if (!playback.practice.waitMode || !playback.events.length) {
    banner.classList.add('hidden');
    btnHard?.classList.add('hidden');
    clearTargetWaitHighlights();
    return;
  }
  banner.classList.remove('hidden');
  btnHard?.classList.add('hidden');
  const pr = playback.practice;
  const total = pr.hits + pr.misses;
  const acc = total > 0 ? ` · ${Math.round((pr.hits / total) * 100)}%` : '';
  comboEl.textContent = `连击 ${pr.combo}${acc}`;

  clearTargetWaitHighlights();
  const handLabel = pr.handMode === 'rh' ? '右手' : (pr.handMode === 'lh' ? '左手' : '双手');
  if (pr.waiting && pr.pendingNotes.size > 0) {
    const shift = isDrumsHudMode() ? 0 : audio.transpose;
    const names = [...pr.pendingNotes].sort((a, b) => a - b).map(m => midiToName(m + shift)).join(' + ');
    prompt.textContent = `[${handLabel}] 请按下：${names}`;
    pr.pendingNotes.forEach(m => setMidiKeyClass(m, 'target-wait', true));
  } else {
    prompt.textContent = `[${handLabel}跟弹] 跟随瀑布流演奏`;
  }
}

function updateLoopButtons() {
  const btnA = $('btnSetA'), btnB = $('btnSetB');
  if (btnA) {
    btnA.classList.toggle('active', playback.loopA !== null);
    btnA.textContent = playback.loopA !== null ? `A ${fmtTime(playback.loopA)}` : 'A 点';
  }
  if (btnB) {
    btnB.classList.toggle('active', playback.loopB !== null);
    btnB.textContent = playback.loopB !== null ? `B ${fmtTime(playback.loopB)}` : 'B 点';
  }
}

let lastTransportPlayKey = null;
let lastTransportPlaying = null;
let lastTransportLoadingKey = null;

const PLAY_MODE_CYCLE = ['single', 'sequence', 'repeat'];
const PLAY_MODE_LABELS = {
  single: { text: '单曲', title: '单曲模式：播完停止（点击切换顺序连播）' },
  sequence: { text: '连播', title: '顺序连播：播完自动切下一曲（点击切换单曲循环）' },
  repeat: { text: '循环', title: '单曲循环：播完自动重播（点击切回单曲）' }
};

function syncPlayModeUI() {
  const btn = $('btnPlayMode');
  if (!btn) return;
  const info = PLAY_MODE_LABELS[playMode] || PLAY_MODE_LABELS.single;
  btn.textContent = info.text;
  btn.title = info.title;
  btn.classList.toggle('active', playMode !== 'single');
}
syncPlayModeUI();

function getNavigableTrackKeys({ all = false } = {}) {
  const localKeys = userMidis.map(item => toUserMidiKey(item.id));
  const audioKeys = getAudioUserLibraryItems().map(item => item.id);
  const userKeys = [...localKeys, ...audioKeys];

  if (!all && activeRepertoireFilter === 'user') {
    return userKeys.length ? userKeys : Object.keys(BUILTIN_MIDIS);
  }
  if (all || activeRepertoireFilter === 'all') {
    return [...userKeys, ...Object.keys(BUILTIN_MIDIS)];
  }
  const filteredBuiltin = Object.entries(BUILTIN_MIDIS)
    .filter(([, item]) => item.category === activeRepertoireFilter)
    .map(([key]) => key);
  return filteredBuiltin.length ? filteredBuiltin : [...userKeys, ...Object.keys(BUILTIN_MIDIS)];
}

function getVisibleRepertoireKeys() {
  return getNavigableTrackKeys();
}

function playAdjacentPiece(delta = 1) {
  const keys = getNavigableTrackKeys();
  const allKeys = getNavigableTrackKeys({ all: true });
  const pool = (!playback.activeKey || keys.includes(playback.activeKey)) ? keys : allKeys;
  if (!pool.length) return;
  const curIdx = playback.activeKey ? pool.indexOf(playback.activeKey) : -1;
  const nextIdx = curIdx < 0
    ? (delta >= 0 ? 0 : pool.length - 1)
    : ((curIdx + delta) % pool.length + pool.length) % pool.length;
  const nextKey = pool[nextIdx];
  audio.unlock();
  studio?.onManualPieceSelected?.();
  playByKey(nextKey, { autoPlay: true }).catch(err => {
    if (isPageClosing || err?.name === 'AbortError') return;
    setStatusText(`切换曲目失败: ${err?.message || err}`);
  });
}

function updateTransportUI(forceState = false) {
  const seekEl = $('midiSeek');
  const curMs = playback.playheadMs;
  const ratio = playback.durationMs > 0 ? Math.min(1000, Math.round((curMs / playback.durationMs) * 1000)) : 0;
  if (seekEl && !seekEl.dataset.dragging) {
    seekEl.value = ratio;
    syncSliderVisual(seekEl);
  }
  if ($('midiTime')) $('midiTime').textContent = `${fmtTime(curMs)} / ${fmtTime(playback.durationMs)}`;

  const playStateChanged = forceState
    || lastTransportPlaying !== playback.isPlaying
    || lastTransportPlayKey !== playback.activeKey
    || lastTransportLoadingKey !== loadingPieceKey;
  if (playStateChanged) {
    lastTransportPlaying = playback.isPlaying;
    lastTransportPlayKey = playback.activeKey;
    lastTransportLoadingKey = loadingPieceKey;
    const isAtStartStopped = !playback.isPlaying && playback.events.length > 0 && curMs <= 50;
    const playPauseBtn = $('btnPlayPause');
    if (playPauseBtn) {
      playPauseBtn.dataset.ico = playback.isPlaying ? 'pause' : 'play';
      playPauseBtn.textContent = playback.isPlaying ? '暂停' : (isAtStartStopped ? '播放' : '继续');
    }
    const btnPractice = $('btnScorePractice');
    if (btnPractice) {
      btnPractice.dataset.ico = playback.isPlaying ? 'chords' : 'play';
      btnPractice.textContent = playback.isPlaying ? '自由试奏' : '听示范';
      btnPractice.classList.toggle('active', !playback.isPlaying && playback.events.length > 0);
      btnPractice.setAttribute('aria-pressed', (!playback.isPlaying && playback.events.length > 0) ? 'true' : 'false');
    }
    document.querySelectorAll('.demo-btn').forEach(b => {
      const k = b.dataset.demo;
      b.classList.toggle('playing', playback.isPlaying && !!playback.activeKey && k === playback.activeKey);
      b.classList.toggle('loading', !!loadingPieceKey && k === loadingPieceKey);
    });
  }
}

async function startMidiPerformance(rawEvents, title, inst, space, key = null, token = ++playLoadToken, meta = {}, autoPlay = true, tracks = null) {
  audio.unlock();
  playback.stop(false);
  if (window.innerWidth <= 820 && drawerOpen) setDrawerOpen(false);
  switchSpace(space);

  const keepEnsemble = ensembleMode || isEnsembleActive();
  let effectiveInst = inst;
  if (keepEnsemble) {
    effectiveInst = currentInst;
    const stageReadyP = stage.setEnsembleInstruments(ensembleInsts, currentInst).catch(() => {});
    audio.setEnsembleStagePans(stage.getEnsembleStagePans());
    await Promise.all(ensembleInsts.map(id => audio.loadCoreSamples(id, 1200)));
    if (token !== playLoadToken || isPageClosing) return;
    void stageReadyP;
  } else {
    const stageReadyP = switchInstrument(inst, { skipPlaybackReprepare: true }).catch(() => {});
    await audio.loadCoreSamples(inst, 1200);
    if (token !== playLoadToken || isPageClosing) return;
    void stageReadyP;
  }

  if (isPianoHudMode() && !showFull88Keys && window.innerWidth > 820) {
    const needs88 = rawEvents.some(e => e.type === 'on' && (e.note < 48 || e.note > 83));
    if (needs88) {
      showFull88Keys = true;
      $('btnKeyRange').setAttribute('aria-pressed', 'true');
      $('btnKeyRange').textContent = '36键';
      buildPianoStrip();
    }
  }

  loadingPieceKey = null;
  const prep = playback.load(rawEvents, {
    key, title, inst: effectiveInst,
    tracks,
    autoPedal: $('chkAutoPedal').checked,
    voiceBal: $('chkVoiceBal').checked,
    autoPlay
  });
  renderEnsembleUI();

  const mixerTracks = typeof playback.getTracks === 'function'
    ? playback.getTracks()
    : (prep?.tracks || tracks || []);
  trackMixer.setTracks(mixerTracks, playback.getTrackConfigs?.() || []);

  const isSoloDrumPiece = effectiveInst === 'drums' && !isEnsembleActive();
  lastScoreMeta = {
    title,
    bpm: meta.bpm || 100,
    beatsPerBar: meta.beatsPerBar || 4,
    beatUnit: meta.beatUnit || 4,
    keySig: meta.keySig || 'C',
    tempoMap: meta.tempoMap || null
  };
  scoreRenderer.setScore({
    spans: prep.spans,
    ...lastScoreMeta,
    transpose: audio.transpose
  });
  if ($('scorePieceSelect')) {
    if (key && isValidPieceKey(key)) $('scorePieceSelect').value = key;
    else $('scorePieceSelect').selectedIndex = -1;
  }
  updateScoreMetaUI();
  if (!isSoloDrumPiece) setScoreVisible(true);

  $('transportCard').classList.remove('hidden');
  $('trackName').textContent = title;
  if ($('cinemaWatermark')) $('cinemaWatermark').textContent = `${title} · 穹音 3D 工坊`;
  if (isEnsembleActive()) {
    const names = ensembleInsts.map(id => getInstrument(id)?.label || id).join(' + ');
    const styleLbl = ENSEMBLE_PLAY_STYLES[ensemblePlayStyle]?.label || '交响分部';
    setStatusText(autoPlay
      ? `正在交响合奏（${styleLbl}）：${title} · ${names}`
      : `合奏看谱试奏：${title}（${names}）· 点「▶ 听示范」同台齐鸣`
    );
  } else {
    setStatusText(autoPlay
      ? `正在演奏：${title} (${prep.spans.length} 音符${prep.hasNativePedal ? ' · 原版踏板' : ' · 智能踏板'})`
      : `看谱自由试奏：${title} · 可直接演奏或点「▶ 听示范」`
    );
  }
  updateLoopButtons();
  updateTransportUI(true);
  updatePracticeBanner();
}

async function playBuiltinPiece(key, { autoPlay = true } = {}) {
  const item = BUILTIN_MIDIS[key];
  if (!item) return;
  audio.unlock();
  playback.stop(false);
  const token = ++playLoadToken;
  loadingPieceKey = key;
  updateTransportUI(true);

  // Fire 3D model + 5–6 anchor audio samples IN PARALLEL with MIDI fetch so switching is 3x–5x faster!
  const targetInst = (ensembleMode || isEnsembleActive()) ? currentInst : item.inst;
  stage.ensureModelLoaded(targetInst);
  if (ensembleMode || isEnsembleActive()) {
    ensembleInsts.forEach(id => audio.loadCoreSamples(id, 1200));
  } else {
    audio.loadCoreSamples(targetInst, 1200);
  }

  const meta = { bpm: item.bpm, beatsPerBar: item.beatsPerBar, beatUnit: 4, keySig: item.keySig };
  if (!item.url) {
    try {
      await startMidiPerformance(item.customFn(), item.title, item.inst, item.space, key, token, meta, autoPlay, null);
    } finally {
      if (loadingPieceKey === key && token === playLoadToken) { loadingPieceKey = null; updateTransportUI(true); }
    }
    return;
  }
  setStatusText(`正在载入 ${item.title}...`);
  try {
    let ab = midiBufferCache.get(item.url);
    if (!ab) {
      const resp = await fetch(item.url, { signal: pageAbort.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      ab = await resp.arrayBuffer();
      midiBufferCache.set(item.url, ab);
    }
    if (isPageClosing || token !== playLoadToken) return;
    const parsed = parseMidiFile(ab);
    const mergedMeta = {
      ...parsed.meta,
      bpm: parsed.meta.tempoMap?.length ? parsed.meta.bpm : (item.bpm || parsed.meta.bpm),
      beatsPerBar: parsed.meta.hasTimeSig ? parsed.meta.beatsPerBar : (item.beatsPerBar || parsed.meta.beatsPerBar),
      keySig: item.keySig || parsed.meta.keySig
    };
    await startMidiPerformance(
      parsed.events, item.title, item.inst, item.space, key, token,
      mergedMeta,
      autoPlay,
      parsed.tracks || null
    );
  } finally {
    if (loadingPieceKey === key && token === playLoadToken) { loadingPieceKey = null; updateTransportUI(true); }
  }
}

// ============================================================
// 6. INSTRUMENT SWITCH, SYMPHONIC ENSEMBLE, EXPRESSIVE CONTROLS & UI
// ============================================================
let switchInstToken = 0;

function syncInstrumentControls() {
  const hasPiano = ensembleInsts.includes('piano');
  const isDrumSolo = isDrumsHudMode();
  const hasDiziInEnsemble = ensembleInsts.includes('dizi');
  // Scope bottom expressive controls strictly to the focused instrument (`currentInst`) so
  // multi-instrument ensembles never pile up 5+ overlapping expressive pills in `.bottom-meta`.
  const exprInst = currentInst;
  const showGuitarExpr = exprInst === 'guitar';
  const showGuzhengExpr = exprInst === 'guzheng';
  const showDiziExpr = exprInst === 'dizi';
  const showBendExpr = exprInst === 'guitar' || exprInst === 'guzheng' || exprInst === 'violin' || exprInst === 'dizi';
  const showExpr = showGuitarExpr || showGuzhengExpr || showDiziExpr || showBendExpr;

  syncBottom88Class();
  $('octGroup')?.classList.toggle('hidden', isDrumSolo);
  $('btnKbdLayout')?.classList.toggle('hidden', isDrumSolo);
  $('pedalGroup')?.classList.toggle('hidden', !hasPiano);
  $('btnKeyRange')?.classList.toggle('hidden', !hasPiano);
  $('btnUnaCorda')?.classList.toggle('hidden', !hasPiano);
  $('btnSostenuto')?.classList.toggle('hidden', !hasPiano);
  $('exprGroup')?.classList.toggle('hidden', !showExpr);
  $('btnGuitarStrum')?.classList.toggle('hidden', !showGuitarExpr);
  $('btnGuzhengGliss')?.classList.toggle('hidden', !showGuzhengExpr);
  $('btnTremolo')?.classList.toggle('hidden', !showGuzhengExpr);
  $('btnPitchBend')?.classList.toggle('hidden', !showBendExpr);
  $('btnDiziFingeringQuick')?.classList.toggle('hidden', !showDiziExpr);
  $('diziFingeringRow')?.classList.toggle('hidden', !hasDiziInEnsemble);
  updateDiziPill(true);
}

function renderEnsembleUI() {
  const multiActive = ensembleMode || ensembleInsts.length > 1;
  const count = ensembleInsts.length;
  const tabsEl = $('instTabs');
  tabsEl?.classList.toggle('is-multi-select', multiActive);

  document.querySelectorAll('#instTabs .tab-btn').forEach(b => {
    const active = ensembleInsts.includes(b.dataset.inst);
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  const modeBtn = $('btnEnsembleMode');
  if (modeBtn) {
    modeBtn.setAttribute('aria-pressed', multiActive ? 'true' : 'false');
  }
  const countBadge = $('ensembleCountBadge');
  if (countBadge) {
    countBadge.textContent = String(count);
    countBadge.classList.toggle('hidden', count <= 1);
  }

  const barEl = $('ensembleBar');
  if (barEl) {
    barEl.classList.toggle('hidden', !multiActive);
  }
  const barBadge = $('ensembleBarBadge');
  if (barBadge) {
    barBadge.dataset.ico = 'ensemble';
    barBadge.textContent = count > 1
      ? `合奏 · ${count} 件`
      : '多选 · 点选上方乐器';
  }

  const isSymphony = ensemblePlayStyle === 'symphony';
  $('btnEnsembleSymphony')?.classList.toggle('active', isSymphony);
  $('btnEnsembleSymphony')?.setAttribute('aria-pressed', isSymphony ? 'true' : 'false');
  $('btnEnsembleUnison')?.classList.toggle('active', !isSymphony);
  $('btnEnsembleUnison')?.setAttribute('aria-pressed', !isSymphony ? 'true' : 'false');

  const activeKey = [...ensembleInsts].sort().join(',');
  document.querySelectorAll('#ensemblePresetsGroup button[data-ens-preset]').forEach(btn => {
    const preset = ENSEMBLE_PRESETS.find(p => p.id === btn.dataset.ensPreset);
    const match = !!preset && ([...preset.insts].sort().join(',') === activeKey);
    btn.classList.toggle('is-current-preset', match);
  });

  // Right drawer: swap single-layer dropdown for per-instrument ensemble balance mixer when >= 2 instruments active
  const mixerCard = $('ensembleMixerCard');
  const soloBlock = $('soloLayerBlock');
  const mixerList = $('ensembleMixerList');
  const mixerSummary = $('ensembleMixerSummary');
  const showMixer = count > 1;
  mixerCard?.classList.toggle('hidden', !showMixer);
  soloBlock?.classList.toggle('hidden', showMixer);

  if (showMixer && mixerList) {
    const styleLbl = ENSEMBLE_PLAY_STYLES[ensemblePlayStyle]?.label || '交响分部';
    if (mixerSummary) mixerSummary.textContent = `同台交响 · ${count} 件 · ${styleLbl}`;
    const roles = playback.getEnsembleRoles?.() || {};
    mixerList.innerHTML = '';

    ensembleInsts.forEach(instId => {
      const def = getInstrument(instId);
      const vol = audio.getEnsembleVolume(instId);
      const pct = Math.round(vol * 100);

      const row = document.createElement('div');
      row.className = 'ensemble-mixer-row';

      const head = document.createElement('div');
      head.className = 'ensemble-mixer-row-head';

      const meta = document.createElement('div');
      meta.className = 'ensemble-mixer-meta';
      const nameEl = document.createElement('span');
      nameEl.className = 'ensemble-mixer-name';
      nameEl.textContent = def?.label || instId;
      const roleEl = document.createElement('span');
      roleEl.className = 'ensemble-mixer-role';
      roleEl.textContent = roles[instId] || (isSymphony ? '合奏声部' : '全员齐奏');
      meta.append(nameEl, roleEl);

      const actions = document.createElement('div');
      actions.className = 'ensemble-mixer-actions';
      const valEl = document.createElement('span');
      valEl.className = 'ensemble-mixer-val';
      valEl.textContent = `${pct}%`;

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn-mini ensemble-remove-btn';
      rmBtn.dataset.ico = 'close';
      rmBtn.title = `从合奏中移除 ${def?.label || instId}`;
      rmBtn.setAttribute('aria-label', `从合奏中移除 ${def?.label || instId}`);
      rmBtn.addEventListener('click', () => toggleEnsembleInstrument(instId));
      actions.append(valEl, rmBtn);

      head.append(meta, actions);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '1.40';
      slider.step = '0.05';
      slider.value = vol.toFixed(2);
      slider.setAttribute('aria-label', `${def?.label || instId} 合奏音量`);
      syncSliderVisual(slider);
      slider.addEventListener('input', (e) => {
        const nextV = parseFloat(e.target.value);
        audio.setEnsembleVolume(instId, nextV);
        valEl.textContent = `${Math.round(nextV * 100)}%`;
        syncSliderVisual(slider);
        savePrefs({ ensembleVolumes: { ...audio.ensembleVolumes } });
      });

      row.append(head, slider);
      mixerList.appendChild(row);
    });
  }
}

async function applyEnsembleSelection(nextInsts, { primaryInst = null, keepMode = null, persist = true, announce = true, skipPlaybackReprepare = false } = {}) {
  const validIds = new Set(listInstruments().map(d => d.id));
  const unique = [...new Set((nextInsts || []).filter(id => validIds.has(id)))];
  if (!unique.length) unique.push('piano');

  const prevList = [...ensembleInsts];
  const prevPrimary = currentInst;
  const prevMode = ensembleMode;
  const prevHadPiano = prevList.includes('piano');
  const nextHasPiano = unique.includes('piano');
  const nextPrimary = (primaryInst && unique.includes(primaryInst))
    ? primaryInst
    : (unique.includes('piano') ? 'piano' : (unique.includes(currentInst) ? currentInst : unique[0]));

  if (typeof keepMode === 'boolean') ensembleMode = keepMode;
  else if (unique.length > 1) ensembleMode = true;

  // Fast path: switching songs on the exact same instrument avoids redundant 3D camera/HUD/audio resets
  const sameSelection = prevList.length === unique.length
    && prevList.every((id, i) => id === unique[i])
    && prevPrimary === nextPrimary
    && prevMode === ensembleMode;
  if (sameSelection && stage.models[nextPrimary]) {
    if (audio.audioCtx) audio.loadInstrumentSamples(nextPrimary);
    return;
  }

  const token = ++switchInstToken;
  const isPureSoloSwap = prevList.length === 1 && unique.length === 1 && prevList[0] !== unique[0];

  if (isPureSoloSwap) {
    earTrainer?.stopPlayback?.();
    cancelEarTrainerAudio();
    releaseAllVisualNotes();
    audio.stopAllNotes();
    setSustain(false);
    setUnaCorda(false);
    setSostenuto(false);
    audio.setPitchBend(0);
    lastDiziSoundingMidi = null;
    tourPinEls.forEach(p => p.remove());
    tourPinEls.clear();
    $('tourCard')?.classList.add('hidden');
  } else {
    const nextSet = new Set(unique);
    const removed = prevList.filter(id => !nextSet.has(id));
    if (removed.length > 0) {
      earTrainer?.stopPlayback?.();
      cancelEarTrainerAudio();
      removed.forEach(remId => {
        audio.releaseInstrumentVoices(remId, { fast: true });
        stage.clearInstrumentVisuals(remId);
        const map = visualSoundingByInst.get(remId);
        if (map) {
          map.forEach(sMidi => stage.triggerVisualNoteOff(sMidi, remId));
          map.clear();
          visualSoundingByInst.delete(remId);
        }
      });
    }
    if (prevHadPiano && !nextHasPiano) {
      setSustain(false);
      setUnaCorda(false);
      setSostenuto(false);
    }
    if (!unique.includes('guzheng')) {
      activeTremoloTimers.forEach(clearInterval);
      activeTremoloTimers.clear();
      if (tremoloOn) {
        tremoloOn = false;
        $('btnTremolo')?.setAttribute('aria-pressed', 'false');
      }
    }
    if (!unique.some(id => id === 'guitar' || id === 'guzheng' || id === 'violin' || id === 'dizi' || id === 'horn')) {
      audio.setPitchBend(0);
      $('btnPitchBend')?.setAttribute('aria-pressed', 'false');
    }
    if (prevPrimary !== nextPrimary) {
      tourPinEls.forEach(p => p.remove());
      tourPinEls.clear();
      $('tourCard')?.classList.add('hidden');
    }
  }

  ensembleInsts = unique;
  currentInst = nextPrimary;

  const stagePromise = stage.setEnsembleInstruments(unique, nextPrimary);
  const stagePans = stage.getEnsembleStagePans();
  audio.setEnsembleInstruments(unique, { primaryInst: nextPrimary, stagePans });
  waterfall.setState({ currentInst: nextPrimary, usePianoLayout: nextHasPiano, isDrumsMode: isDrumsHudMode() });

  playback.setEnsembleInstruments(unique, { primaryInst: nextPrimary });
  if (!skipPlaybackReprepare && playback.rawEvents.length > 0 && prevHadPiano !== nextHasPiano) {
    playback.reprepare({
      inst: nextPrimary,
      autoPedal: $('chkAutoPedal').checked,
      voiceBal: $('chkVoiceBal').checked
    });
  }

  if (!hudCollapsed) {
    const isDrumSolo = isDrumsHudMode();
    drumHud?.classList.toggle('hidden', !isDrumSolo);
    lyreHud.classList.toggle('hidden', nextHasPiano || isDrumSolo);
    pianoHudWrap.classList.toggle('hidden', !nextHasPiano);
    $('waterfallWrap').classList.toggle('hidden', !waterfallEnabled || isDrumSolo);
  }
  document.querySelectorAll('#pianoHud .active, #lyreHud .active, #drumHud .active').forEach(el => {
    const m = parseInt(el.dataset.midi || '', 10);
    if (!activeDisplayNotes.has(m)) el.classList.remove('active');
  });
  $('hudBottom')?.classList.toggle('is-lyre-mode', !nextHasPiano && !isDrumsHudMode());
  syncInstrumentControls();
  renderEnsembleUI();
  requestAnimationFrame(() => { waterfall.resize(); syncStageHudMetrics(); });

  if (persist) {
    savePrefs({
      inst: nextPrimary,
      ensembleMode,
      ensembleInsts: unique,
      ensembleStyle: ensemblePlayStyle
    });
  }

  if (announce) {
    if (unique.length > 1) {
      const names = unique.map(id => getInstrument(id)?.label || id).join(' + ');
      const styleLbl = ENSEMBLE_PLAY_STYLES[ensemblePlayStyle]?.label || '交响分部';
      setStatusText(`同台交响合奏（${unique.length}件 · ${styleLbl}）：${names} · 选曲或弹奏即可齐鸣`);
    } else if (!isPureSoloSwap && prevList.length > 1) {
      const name = getInstrument(nextPrimary)?.name || nextPrimary;
      setStatusText(`已切换回单乐器独奏：${name}`);
    }
  }

  await stagePromise;
  if (token !== switchInstToken || isPageClosing) return;
  if (unique.includes('dizi') && typeof stage.setDiziFingering === 'function') {
    stage.setDiziFingering(diziFingeringMode);
  }
}

async function switchInstrument(inst, opts = {}) {
  ensembleMode = false;
  return applyEnsembleSelection([inst], { primaryInst: inst, keepMode: false, persist: true, announce: false, ...opts });
}

function toggleEnsembleMode() {
  if (!ensembleMode && ensembleInsts.length <= 1) {
    ensembleMode = true;
    renderEnsembleUI();
    savePrefs({ ensembleMode: true, ensembleInsts });
    requestAnimationFrame(syncStageHudMetrics);
    setStatusText('已开启多选合奏模式 · 点选上方任意多件乐器同台交响演奏，或点击下方快捷编组');
  } else {
    ensembleMode = false;
    if (ensembleInsts.length > 1) {
      applyEnsembleSelection([currentInst], { primaryInst: currentInst, keepMode: false, persist: true, announce: true }).catch(() => {});
    } else {
      renderEnsembleUI();
      savePrefs({ ensembleMode: false, ensembleInsts });
      requestAnimationFrame(syncStageHudMetrics);
      setStatusText(`已退出多选模式 · 当前独奏：${getInstrument(currentInst)?.name || currentInst}`);
    }
  }
}

function toggleEnsembleInstrument(instId) {
  const exists = ensembleInsts.includes(instId);
  if (exists) {
    if (ensembleInsts.length <= 1) {
      setStatusText(`至少保留 1 件演奏乐器（当前：${getInstrument(instId)?.label || instId}）`);
      return;
    }
    const next = ensembleInsts.filter(id => id !== instId);
    applyEnsembleSelection(next, { keepMode: true, persist: true, announce: true }).catch(() => {});
  } else {
    const next = [...ensembleInsts, instId];
    applyEnsembleSelection(next, { keepMode: true, persist: true, announce: true }).catch(() => {});
  }
}

function applyEnsemblePreset(preset) {
  if (!preset || !Array.isArray(preset.insts) || !preset.insts.length) return;
  ensembleMode = true;
  applyEnsembleSelection(preset.insts, { keepMode: true, persist: true, announce: false }).catch(() => {});
  setStatusText(`已切换「${preset.label}」合奏编组：${preset.desc} · 选曲或直接弹奏即可交响合鸣`);
}

function setEnsemblePlayStyleUI(style, { persist = true, announce = true } = {}) {
  const next = style === 'unison' ? 'unison' : 'symphony';
  ensemblePlayStyle = next;
  playback.setEnsemblePlayStyle(next);
  renderEnsembleUI();
  if (persist) savePrefs({ ensembleStyle: next });
  if (announce && isEnsembleActive()) {
    const cfg = ENSEMBLE_PLAY_STYLES[next];
    setStatusText(`合奏编配已切换为「${cfg.label}」：${cfg.desc}`);
  }
}

function switchSpace(sp, { persist = true } = {}) {
  if (!sp) return;
  audio.setSpace(sp);
  if ($('spaceSelect')) $('spaceSelect').value = sp;
  document.querySelectorAll('#popSpaceGroup button[data-pop-space]').forEach(btn => {
    const active = btn.dataset.popSpace === sp;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  if (persist) savePrefs({ space: sp });
}

function applyCameraPresetUI(preset) {
  stage.applyCameraPreset(preset);
  let label = '演奏视角';
  document.querySelectorAll('.cam-btn').forEach(b => {
    const active = b.dataset.cam === preset;
    b.classList.toggle('active', active);
    if (active && b.dataset.camLabel) label = b.dataset.camLabel;
  });
  if ($('camMenuLabel')) $('camMenuLabel').textContent = label;
}

function applyThemeUI(themeKey) {
  const normalized = normalizeVenueKey(themeKey);
  document.documentElement.dataset.stageTheme = normalized;
  stage.setStageTheme(normalized);
  waterfall.setTheme(normalized);
  let venueLabel = '绯红殿';
  document.querySelectorAll('.theme-btn').forEach(b => {
    const active = b.dataset.theme === normalized;
    b.classList.toggle('active', active);
    if (active && b.dataset.venueLabel) venueLabel = b.dataset.venueLabel;
  });
  if ($('venueMenuLabel')) $('venueMenuLabel').textContent = venueLabel;
  savePrefs({ theme: normalized });
}

function setOctaveShift(next) {
  const clamped = Math.max(-2, Math.min(2, next));
  if (clamped === octaveShift) return;
  releaseAllVisualNotes();
  octaveShift = clamped;
  if ($('octLabel')) $('octLabel').textContent = `八度 ${octaveShift > 0 ? '+' + octaveShift : octaveShift}`;
  buildLyreStrip();
  buildPianoStrip();
  waterfall.markDirty();
}

// Score UI
let scoreVisible = false;
const scorePieceSelect = $('scorePieceSelect');
function rebuildScorePieceSelect() {
  if (!scorePieceSelect) return;
  const prevVal = scorePieceSelect.value;
  scorePieceSelect.innerHTML = '';
  if (userMidis.length > 0) {
    const localGrp = document.createElement('optgroup');
    localGrp.label = '我的导入（本地）';
    userMidis.forEach(item => {
      const opt = document.createElement('option');
      opt.value = toUserMidiKey(item.id);
      const instLabel = getInstrument(item.inst)?.label || item.inst || '钢琴';
      opt.textContent = `${item.title} [本地 · ${instLabel}]`;
      localGrp.appendChild(opt);
    });
    scorePieceSelect.appendChild(localGrp);
  }
  const audioUserItems = getAudioUserLibraryItems();
  if (audioUserItems.length > 0) {
    const grp = document.createElement('optgroup');
    grp.label = 'AI 音频扒谱';
    audioUserItems.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = `${item.title} [AI扒谱]`;
      grp.appendChild(opt);
    });
    scorePieceSelect.appendChild(grp);
  }
  const builtGrp = document.createElement('optgroup');
  builtGrp.label = '精选内置曲库';
  Object.entries(BUILTIN_MIDIS).forEach(([k, item]) => {
    const opt = document.createElement('option');
    opt.value = k;
    const instLabel = getInstrument(item.inst)?.label || item.tag;
    opt.textContent = `${item.title} [${instLabel}]`;
    builtGrp.appendChild(opt);
  });
  scorePieceSelect.appendChild(builtGrp);
  if (playback.activeKey && isValidPieceKey(playback.activeKey)) {
    scorePieceSelect.value = playback.activeKey;
  } else if (prevVal && isValidPieceKey(prevVal)) {
    scorePieceSelect.value = prevVal;
  } else {
    const prefDef = getInstrument(currentInst)?.defaultPiece;
    scorePieceSelect.value = (prefDef && BUILTIN_MIDIS[prefDef])
      ? prefDef
      : (Object.entries(BUILTIN_MIDIS).find(([, v]) => v.inst === currentInst)?.[0] || 'castle_in_sky');
  }
}
if (scorePieceSelect) {
  rebuildScorePieceSelect();
  scorePieceSelect.addEventListener('change', e => {
    const val = e.target.value;
    if (!val) return;
    studio?.onManualPieceSelected?.();
    playByKey(val, { autoPlay: true }).catch(err => {
      if (isPageClosing || err?.name === 'AbortError') return;
      setStatusText(`读取曲谱失败: ${err?.message || err}`);
    });
  });
}
refreshUserMidis().catch(() => {});
refreshUserLibrary().catch(() => {});

function updateScoreMetaUI() {
  if ($('scoreMeta')) $('scoreMeta').textContent = scoreRenderer.getMetaText();
}

function setScoreVisible(visible) {
  scoreVisible = !!visible;
  $('scorePanel')?.classList.toggle('hidden', !scoreVisible);
  $('btnToggleScore')?.setAttribute('aria-pressed', scoreVisible ? 'true' : 'false');
  if (scoreVisible && playback.events.length > 0) {
    scoreRenderer.updatePlayhead(playback.playheadMs);
  }
  requestAnimationFrame(syncStageHudMetrics);
}

function setScoreMode(mode) {
  const next = mode === 'staff' ? 'staff' : 'jianpu';
  scoreRenderer.setMode(next);
  $('btnModeJianpu')?.classList.toggle('active', next === 'jianpu');
  $('btnModeJianpu')?.setAttribute('aria-pressed', next === 'jianpu' ? 'true' : 'false');
  $('btnModeStaff')?.classList.toggle('active', next === 'staff');
  $('btnModeStaff')?.setAttribute('aria-pressed', next === 'staff' ? 'true' : 'false');
  updateScoreMetaUI();
  savePrefs({ scoreMode: next });
}

function toggleScorePanel() {
  const next = !scoreVisible;
  setScoreVisible(next);
  if (next && !playback.events.length) {
    const defKey = getInstrument(currentInst)?.defaultPiece || 'castle_in_sky';
    playBuiltinPiece(defKey, { autoPlay: false }).catch(() => {});
  }
}
$('btnToggleScore')?.addEventListener('click', toggleScorePanel);
$('btnCloseScore')?.addEventListener('click', () => setScoreVisible(false));
$('btnModeJianpu')?.addEventListener('click', () => setScoreMode('jianpu'));
$('btnModeStaff')?.addEventListener('click', () => setScoreMode('staff'));
$('btnScorePrevPage')?.addEventListener('click', () => scoreRenderer.prevPage());
$('btnScoreNextPage')?.addEventListener('click', () => scoreRenderer.nextPage());
$('btnDoSystem')?.addEventListener('click', e => {
  const next = scoreRenderer.doSystem === 'movable' ? 'fixed' : 'movable';
  scoreRenderer.setDoSystem(next);
  e.currentTarget.textContent = next === 'movable' ? '首调' : '固定调';
  e.currentTarget.setAttribute('aria-pressed', next === 'movable' ? 'true' : 'false');
  e.currentTarget.classList.toggle('active', next === 'movable');
  updateScoreMetaUI();
  savePrefs({ doSystem: next });
});
$('btnScorePractice')?.addEventListener('click', () => {
  if (!playback.events.length) {
    const defKey = scorePieceSelect?.value || getInstrument(currentInst)?.defaultPiece || 'castle_in_sky';
    playByKey(defKey, { autoPlay: true }).catch(() => {});
    return;
  }
  if (playback.isPlaying) {
    playback.pause();
    setStatusText(`自由试奏中：${scoreRenderer.title || '当前曲谱'} · 点「▶ 听示范」可继续自动演奏`);
  } else {
    playback.play();
  }
});
updateScoreMetaUI();

// Drawer & 3-Tab Console (Roving Tabindex + Keyboard Arrow Navigation)
let drawerOpen = window.innerWidth >= 1200;
function setDrawerOpen(open) {
  drawerOpen = !!open;
  const drawerEl = $('concertDrawer');
  if (drawerEl) {
    drawerEl.classList.toggle('drawer-closed', !drawerOpen);
    drawerEl.inert = !drawerOpen;
  }
  $('btnToggleDrawer').setAttribute('aria-pressed', drawerOpen ? 'true' : 'false');
  $('drawerScrim')?.classList.toggle('hidden', !(drawerOpen && window.innerWidth <= 820));
}
setDrawerOpen(drawerOpen);
$('btnToggleDrawer').addEventListener('click', () => setDrawerOpen(!drawerOpen));
$('btnCloseDrawer')?.addEventListener('click', () => setDrawerOpen(false));
$('drawerScrim')?.addEventListener('click', () => setDrawerOpen(false));

const drawerTabList = $('drawerTabList');
let activateDrawerTabById = () => {};
if (drawerTabList) {
  const tabs = [...drawerTabList.querySelectorAll('[role="tab"]')];
  const activateDrawerTab = (targetTab, focusIt = false) => {
    if (!targetTab) return;
    tabs.forEach(tab => {
      const selected = tab === targetTab;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      const pane = $(tab.getAttribute('aria-controls'));
      pane?.classList.toggle('hidden', !selected);
    });
    if (focusIt) targetTab.focus();
  };
  activateDrawerTabById = (tabId) => {
    const target = $(tabId);
    if (target) {
      setDrawerOpen(true);
      activateDrawerTab(target, false);
    }
  };
  tabs.forEach(tab => {
    tab.addEventListener('click', () => activateDrawerTab(tab, false));
  });
  drawerTabList.addEventListener('keydown', (e) => {
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next >= 0) {
      e.preventDefault();
      activateDrawerTab(tabs[next], true);
    }
  });
}

const instGuideGrid = $('instGuideGrid');
if (instGuideGrid) {
  listInstruments().forEach(info => {
    const card = document.createElement('div');
    card.className = 'guide-card';
    card.innerHTML = `<h3>${info.name}</h3><div class="meta">${info.range} · ${info.sampleLabel}</div><p>${info.desc}</p><p class="guide-tip" data-ico="bulb"><span>${info.tip}</span></p>`;
    instGuideGrid.appendChild(card);
  });
}

const guideDialog = $('guideDialog');
$('btnOpenGuide')?.addEventListener('click', () => { if (guideDialog && !guideDialog.open) guideDialog.showModal(); });
$('btnGuideClose')?.addEventListener('click', () => { if (guideDialog?.open) guideDialog.close(); });

// ============================================================
// 7. ALL UI CONTROLS, VIDEO RECORDER, LOOPER & URL SHARING
// ============================================================
document.querySelectorAll('input[type="range"]').forEach(sl => {
  syncSliderVisual(sl);
  sl.addEventListener('input', () => syncSliderVisual(sl));
});

document.querySelectorAll('.cam-btn').forEach(b => b.addEventListener('click', () => {
  applyCameraPresetUI(b.dataset.cam);
  try { $('camPopover')?.hidePopover?.(); } catch {}
}));
document.querySelectorAll('.theme-btn').forEach(b => {
  const warmVenueIntent = () => {
    if (!isPageClosing && b.dataset.theme) stage?.prefetchVenue?.(b.dataset.theme);
  };
  b.addEventListener('pointerenter', warmVenueIntent, { passive: true });
  b.addEventListener('touchstart', warmVenueIntent, { passive: true });
  b.addEventListener('click', () => {
    applyThemeUI(b.dataset.theme);
    try { $('venuePopover')?.hidePopover?.(); } catch {}
  });
});

let autoOrbitOn = false;
function toggleAutoOrbit({ announce = false } = {}) {
  autoOrbitOn = !autoOrbitOn;
  if (autoOrbitOn && stage.directorMode) {
    stage.setDirectorMode(false);
    $('btnDirector')?.setAttribute('aria-pressed', 'false');
  }
  stage.setAutoOrbit(autoOrbitOn);
  $('btnAutoOrbit')?.setAttribute('aria-pressed', autoOrbitOn ? 'true' : 'false');
  if (announce) setStatusText(autoOrbitOn ? '3D 匀速环绕已开启 (Alt+O 关闭)' : '3D 匀速环绕已关闭');
}
$('btnAutoOrbit')?.addEventListener('click', () => toggleAutoOrbit({ announce: false }));

$('btnDirector')?.addEventListener('click', e => {
  const next = !stage.directorMode;
  if (next && autoOrbitOn) {
    autoOrbitOn = false;
    $('btnAutoOrbit')?.setAttribute('aria-pressed', 'false');
  }
  stage.setDirectorMode(next);
  e.currentTarget.setAttribute('aria-pressed', next ? 'true' : 'false');
  setStatusText(next ? '电影感自动导演镜头已开启 · 随乐句平滑切换全景/特写/结构机位' : '自动导演镜头已关闭');
});

$('btnTourMode')?.addEventListener('click', () => {
  setTourMode(!stage.tourVisible);
  try { $('camPopover')?.hidePopover?.(); } catch {}
});
$('tourCard')?.addEventListener('pointerdown', (e) => e.stopPropagation());
$('tourExitBar')?.addEventListener('pointerdown', (e) => e.stopPropagation());
$('btnCloseTourCard')?.addEventListener('click', (e) => {
  e.stopPropagation();
  closeTourCard();
});
$('btnExitTourFromCard')?.addEventListener('click', (e) => {
  e.stopPropagation();
  exitTourMode();
});
$('btnExitTourBar')?.addEventListener('click', (e) => {
  e.stopPropagation();
  exitTourMode();
});
{
  let stageTapStart = null;
  const stageEl = $('stage3d');
  stageEl?.addEventListener('pointerdown', (e) => {
    stageTapStart = { x: e.clientX, y: e.clientY };
  }, { passive: true });
  stageEl?.addEventListener('pointerup', (e) => {
    if (!stageTapStart) return;
    const dx = e.clientX - stageTapStart.x;
    const dy = e.clientY - stageTapStart.y;
    stageTapStart = null;
    if ((dx * dx + dy * dy) < 64 && $('tourCard') && !$('tourCard').classList.contains('hidden')) {
      closeTourCard();
    }
  }, { passive: true });
}

// Composite 3D Stage Video Export Studio Recorder (16:9 / 9:16 + MP4/WebM)
let studio = null;
const videoRecorder = new StageVideoRecorder({
  onTick: (ms) => {
    if ($('btnStopCinema')) { $('btnStopCinema').dataset.ico = 'stop'; $('btnStopCinema').textContent = `停止录制 ${fmtTime(ms)}`; }
    studio?.updateVideoRecTick?.(ms);
  },
  onFinish: (blob, meta = {}) => {
    document.body.classList.remove('cinema-capture');
    $('cinemaBar')?.classList.add('hidden');
    if ($('btnRecVideo')) {
      $('btnRecVideo').classList.remove('recording');
      $('btnRecVideo').dataset.ico = 'film';
      $('btnRecVideo').textContent = '录屏';
    }
    studio?.handleVideoRecFinish?.(blob, meta);
    if (blob) {
      const ext = meta.ext || 'webm';
      const tag = isEnsembleActive() ? `ensemble_${ensembleInsts.length}inst` : currentInst;
      downloadBlob(blob, `quyin_stage_${tag}_${Date.now().toString().slice(-5)}.${ext}`);
      setStatusText(`3D 舞台演奏成片已导出 (${(blob.size / (1024 * 1024)).toFixed(2)} MB .${ext.toUpperCase()})`);
    }
  }
});
if (!StageVideoRecorder.isSupported()) {
  $('btnRecVideo')?.classList.add('hidden');
}
function toggleVideoRecord() {
  if (!videoRecorder.isRecording) {
    audio.unlock();
    const ok = videoRecorder.start(stage.getCanvas(), audio.getMediaStream(), { compose: false });
    if (!ok) { setStatusText('当前浏览器暂不支持舞台视频录制'); return; }
    document.body.classList.add('cinema-capture');
    $('cinemaBar')?.classList.remove('hidden');
    if ($('btnRecVideo')) { $('btnRecVideo').classList.add('recording'); $('btnRecVideo').dataset.ico = 'stop'; $('btnRecVideo').textContent = '录屏中'; }
    setStatusText('已进入纯净 3D 舞台录屏模式 (60fps + 立体声)');
  } else {
    videoRecorder.stop();
  }
}
$('btnRecVideo')?.addEventListener('click', toggleVideoRecord);
$('btnStopCinema')?.addEventListener('click', () => videoRecorder.stop());

// Smart Auto-Arranger & Real-Time Microphone 3D Tuner
const arranger = new AutoArrangerEngine(audio, {
  onVisualNoteOn: (midi, vel, instId) => triggerVisualOnlyOn(midi, vel, instId),
  onVisualNoteOff: (midi, instId) => triggerVisualOnlyOff(midi, instId),
  onStateChange: (st) => studio?.updateArrangerState?.(st)
});

const activeTunerRawByMidi = new Map();
const tuner = new MicPitchTuner({
  getA4Hz: () => audio.tuningA4 || 440,
  onPitch: (reading) => studio?.updateTunerPitch?.(reading),
  onStableNoteOn: (midi, vel) => {
    const rawMidi = midi - audio.transpose;
    const prevRaw = activeTunerRawByMidi.get(midi);
    if (prevRaw !== undefined && prevRaw !== rawMidi) {
      triggerVisualOnlyOff(prevRaw);
    }
    activeTunerRawByMidi.set(midi, rawMidi);
    triggerVisualOnlyOn(rawMidi, vel);
    if (tuner.practiceBridge) {
      earTrainer?.handleUserSoundingNote(midi);
      playback.handleUserPracticeInput(rawMidi, (target) =>
        isPianoHudMode() ? pianoDomByMidi.has(target) : (isDrumsHudMode() ? drumDomByMidi.has(target) : lyreDomByMidi.has(target))
      );
    }
  },
  onStableNoteOff: (midi) => {
    const rawMidi = activeTunerRawByMidi.has(midi) ? activeTunerRawByMidi.get(midi) : (midi - audio.transpose);
    activeTunerRawByMidi.delete(midi);
    triggerVisualOnlyOff(rawMidi);
  },
  onStateChange: (st) => {
    if (!st.active && activeTunerRawByMidi.size > 0) {
      activeTunerRawByMidi.forEach(rawMidi => triggerVisualOnlyOff(rawMidi));
      activeTunerRawByMidi.clear();
    }
    studio?.updateTunerState?.(st);
  }
});

studio = createStudioController({
  audio,
  playback,
  looper,
  arranger,
  tuner,
  videoRecorder,
  stage,
  getState: () => ({
    currentInst,
    ensembleInsts: [...ensembleInsts],
    currentTheme: stage.currentTheme,
    themeLabel: $('venueMenuLabel')?.textContent || '绯红殿',
    liveNoteText: activeDisplayNotes.size > 0
      ? `${lastNoteText}${!lastChordEmpty && lastChordText !== '--' ? `  ·  ${lastChordText}` : ''}`
      : ''
  }),
  playPieceKey: async (key) => {
    await playByKey(key, { autoPlay: true });
  },
  loadRawSequence: (events, { title, inst, bpm, beatsPerBar, keySig }) => {
    startMidiPerformance(events, title, inst, audio.currentSpace, null, ++playLoadToken, { bpm, beatsPerBar, keySig }, true, null).catch(() => {});
  },
  onTempoMetaSync: ({ bpm, beatsPerBar } = {}) => {
    if (typeof bpm === 'number' && Number.isFinite(bpm)) {
      const clampedBpm = Math.max(40, Math.min(220, Math.round(bpm)));
      if ($('pBpm')) { $('pBpm').value = String(clampedBpm); syncSliderVisual($('pBpm')); }
      if ($('vBpm')) $('vBpm').textContent = `${clampedBpm} BPM`;
      savePrefs({ metroBpm: clampedBpm });
    }
    if (typeof beatsPerBar === 'number' && Number.isFinite(beatsPerBar)) {
      const sig = Math.max(2, Math.min(6, Math.round(beatsPerBar)));
      if ($('metroSig')) $('metroSig').value = String(sig);
      rebuildMetroDots(sig);
      savePrefs({ metroSig: sig });
    }
  },
  onVideoRecStateChange: (recording) => {
    const btn = $('btnRecVideo');
    if (!btn) return;
    btn.classList.toggle('recording', !!recording);
    btn.dataset.ico = recording ? 'stop' : 'film';
    btn.textContent = recording ? '录屏中' : '录屏';
  },
  switchInstrument,
  setTheme: applyThemeUI,
  setStatus: setStatusText,
  downloadBlob,
  abortSignal: pageAbort.signal
});

$('btnOpenJianpu')?.addEventListener('click', () => studio.openJianpuDialog());
$('btnOpenExport')?.addEventListener('click', () => studio.openExportDialog());
$('btnOpenJianpuMenu')?.addEventListener('click', () => {
  try { $('studioPopover')?.hidePopover?.(); } catch {}
  studio.openJianpuDialog();
});
$('btnOpenExportMenu')?.addEventListener('click', () => {
  try { $('studioPopover')?.hidePopover?.(); } catch {}
  studio.openExportDialog();
});
$('btnOpenStudioTab')?.addEventListener('click', () => {
  try { $('studioPopover')?.hidePopover?.(); } catch {}
  activateDrawerTabById('tabStudio');
});
$('btnOpenAcousticsTab')?.addEventListener('click', () => {
  try { $('volumePopover')?.hidePopover?.(); } catch {}
  activateDrawerTabById('tabAcoustics');
});
$('btnToolRecWav')?.addEventListener('click', () => {
  handleRecordToggle();
});
$('btnToolMetro')?.addEventListener('click', () => {
  toggleMetronome();
});

// WAV Recorder
let recBusy = false;
async function handleRecordToggle() {
  if (recBusy) return;
  const b1 = $('btnRec'), b2 = $('btnRecMobile'), bTool = $('btnToolRecWav'), w1 = $('btnExportWav'), w2 = $('btnExportWavMobile');
  if (!audio.isRecording) {
    recBusy = true;
    try {
      if (w1) w1.disabled = true;
      if (w2) w2.disabled = true;
      const started = await audio.startRecording();
      if (!started || isPageClosing) {
        if (w1) w1.disabled = !audio.recordedBlob;
        if (w2) w2.disabled = !audio.recordedBlob;
        return;
      }
      b1?.classList.add('recording'); b2?.classList.add('recording'); bTool?.classList.add('active');
      if (b1) { b1.dataset.ico = 'stop'; b1.textContent = '00:00'; }
      if (b2) b2.textContent = '00:00';
      if (bTool) { bTool.dataset.ico = 'stop'; bTool.textContent = '停止 WAV 录制 (00:00)'; }
    } finally { recBusy = false; }
  } else {
    recBusy = true;
    let blob = null;
    try {
      blob = await audio.stopRecording();
    } finally { recBusy = false; }
    b1?.classList.remove('recording'); b2?.classList.remove('recording'); bTool?.classList.remove('active');
    if (b1) { b1.dataset.ico = 'record'; b1.textContent = '录制 WAV'; }
    if (b2) b2.textContent = '录制 WAV';
    if (bTool) { bTool.dataset.ico = 'record'; bTool.textContent = '录制无损立体声 WAV'; }
    if (w1) w1.disabled = !blob;
    if (w2) w2.disabled = !blob;
    if (blob) {
      const sr = audio.getSampleRate();
      const srLabel = sr % 1000 === 0 ? `${sr / 1000}kHz` : `${(sr / 1000).toFixed(1)}kHz`;
      setStatusText(`立体声 ${srLabel} WAV 录制完成 (${(blob.size / 1024).toFixed(0)} KB) · 可在「创作」下载`);
    }
  }
}
function handleExportWav() {
  const tag = isEnsembleActive() ? `ensemble_${ensembleInsts.length}inst` : currentInst;
  downloadBlob(audio.recordedBlob, `quyin_${tag}_${Date.now().toString().slice(-5)}.wav`);
}
$('btnRec')?.addEventListener('click', handleRecordToggle);
$('btnRecMobile')?.addEventListener('click', handleRecordToggle);
$('btnExportWav')?.addEventListener('click', handleExportWav);
$('btnExportWavMobile')?.addEventListener('click', handleExportWav);

// Looper & MIDI Export & URL Preset Sharing
$('btnLooperRec')?.addEventListener('click', () => looper.startOverdub(currentInst, getInstrument(currentInst).label));
$('btnLooperPlay')?.addEventListener('click', () => looper.togglePlayback());
$('btnLooperUndo')?.addEventListener('click', () => looper.undoLastTrack());
$('btnLooperClear')?.addEventListener('click', () => looper.clearAll());
$('looperBars')?.addEventListener('change', e => looper.setBars(e.target.value));
$('looperQuantize')?.addEventListener('change', e => looper.setQuantize(e.target.value));
$('btnExportMidi')?.addEventListener('click', () => {
  let blob = looper.exportMidiBlob();
  if (!blob && sessionMidiEvents.length > 0) {
    const t0 = sessionMidiEvents[0]?.timeMs || 0;
    const normalized = sessionMidiEvents.map(ev => ({ ...ev, timeMs: Math.max(0, ev.timeMs - t0) }));
    const openNotes = new Set();
    let lastT = 0;
    for (const ev of normalized) {
      if (ev.timeMs > lastT) lastT = ev.timeMs;
      if (ev.type === 'on') openNotes.add(ev.note);
      else if (ev.type === 'off') openNotes.delete(ev.note);
    }
    openNotes.forEach(note => normalized.push({ timeMs: lastT + 220, type: 'off', note, vel: 0 }));
    blob = encodeSmfMidi([{ inst: currentInst, name: currentInst, events: normalized }], {
      bpm: audio.metroBpm, beatsPerBar: audio.metroBeatsPerBar
    });
  }
  if (!blob) {
    setStatusText('暂无可导出的手弹或 Looper 音符，先弹几下或用 Looper 叠录即可导出 .MID');
    return;
  }
  downloadBlob(blob, `quyin_${currentInst}_${Date.now().toString().slice(-5)}.mid`);
  setStatusText('已导出标准多轨 MIDI (.mid) 文件，可直接拖回工坊或导入 DAW 编曲');
});

$('btnSharePreset')?.addEventListener('click', async () => {
  const payload = {
    i: currentInst, t: stage.currentTheme, s: audio.currentSpace,
    l: audio.layerInst, lm: Math.round(audio.layerMix * 100),
    tr: audio.transpose, a4: audio.tuningA4, tp: audio.temperament,
    sc: activeScale, d: playback.activeKey || '',
    en: isEnsembleActive() ? ensembleInsts : undefined,
    es: isEnsembleActive() ? ensemblePlayStyle : undefined
  };
  const encoded = btoa(encodeURIComponent(JSON.stringify(payload)));
  const shareUrl = `${location.origin}${location.pathname}#quyin=${encoded}`;
  history.replaceState(null, '', `#quyin=${encoded}`);
  try {
    await navigator.clipboard?.writeText(shareUrl);
    setStatusText('舞台与音色配方链接已复制到剪贴板，发给朋友即可一键复现！');
  } catch {
    setStatusText('已更新地址栏分享链接，复制当前网址即可分享配方');
  }
});

// Ensemble Bar & Multi-Instrument Mixer Controls
$('btnEnsembleSymphony')?.addEventListener('click', () => setEnsemblePlayStyleUI('symphony'));
$('btnEnsembleUnison')?.addEventListener('click', () => setEnsemblePlayStyleUI('unison'));
$('btnEnsembleExit')?.addEventListener('click', () => {
  ensembleMode = false;
  applyEnsembleSelection([currentInst], { primaryInst: currentInst, keepMode: false, persist: true, announce: true }).catch(() => {});
});
$('btnEnsembleResetVol')?.addEventListener('click', () => {
  ensembleInsts.forEach(id => audio.setEnsembleVolume(id, 1.0));
  renderEnsembleUI();
  savePrefs({ ensembleVolumes: { ...audio.ensembleVolumes } });
  setStatusText('已恢复合奏各声部默认均衡音量 (100%)');
});

// Ensemble, Space, Mix, Tuning, Scale & Expression Controls
$('layerSelect')?.addEventListener('change', e => { audio.setLayerInstrument(e.target.value); savePrefs({ layer: e.target.value }); });
$('pLayerMix')?.addEventListener('input', e => {
  const v = parseFloat(e.target.value);
  audio.setLayerMix(v);
  $('vLayerMix').textContent = `${Math.round(v * 100)}%`;
  savePrefs({ layerMix: v });
});
$('ensembleAccompSelect')?.addEventListener('change', e => {
  playback.setEnsembleAccomp(e.target.value);
  savePrefs({ ensembleAccomp: e.target.value });
});
$('spaceSelect').addEventListener('change', e => switchSpace(e.target.value));
document.querySelectorAll('#popSpaceGroup button[data-pop-space]').forEach(btn => {
  btn.addEventListener('click', () => switchSpace(btn.dataset.popSpace));
});

function syncMuteIndicators() {
  const muted = audio.isMuted || audio.masterVolume <= 0.001;
  const ico = muted ? 'mute' : 'volume';
  [$('btnMute'), $('btnQuickMute')].forEach(btn => {
    if (!btn) return;
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    btn.dataset.ico = ico;
    btn.textContent = '';
  });
  const popMute = $('btnPopMute');
  if (popMute) {
    popMute.setAttribute('aria-pressed', muted ? 'true' : 'false');
    popMute.dataset.ico = ico;
    popMute.textContent = muted ? '已静音' : '发声';
  }
  if ($('topVolIcon')) { $('topVolIcon').dataset.ico = ico; $('topVolIcon').textContent = ''; }
  if ($('topVolPct')) $('topVolPct').textContent = muted ? '静音' : `${Math.round(audio.masterVolume * 100)}%`;
  $('btnTopVolume')?.classList.toggle('is-muted', muted);
  $('volumeQuickBar')?.classList.toggle('is-muted', muted);
}

function applyMasterVolumeUI(rawVal, { persist = true, unmuteIfNonZero = true } = {}) {
  const v = Math.max(0, Math.min(1.80, Number.isFinite(rawVal) ? rawVal : DEFAULT_MASTER_VOLUME));
  if (v > 0.01) lastNonZeroVolume = v;
  if (unmuteIfNonZero && v > 0.01 && audio.isMuted) {
    audio.setMuted(false);
  }
  audio.setMasterVolume(v);
  const pct = Math.round(v * 100);
  const pctText = `${pct}%`;
  [$('pVolume'), $('pQuickVolume'), $('pPopVolume')].forEach(sl => {
    if (!sl) return;
    sl.value = v.toFixed(2);
    sl.setAttribute('aria-valuetext', pctText);
    syncSliderVisual(sl);
  });
  if ($('vVolume')) $('vVolume').textContent = pctText;
  if ($('vQuickVolume')) $('vQuickVolume').textContent = pctText;
  if ($('vPopVolume')) $('vPopVolume').textContent = pctText;
  syncMuteIndicators();
  if (persist) savePrefs({ volume: v });
}

function applyReverbUI(v, { persist = true } = {}) {
  audio.setReverbWet(v);
  const pct = `${Math.round(v * 100)}%`;
  [$('pReverb'), $('pPopReverb')].forEach(sl => { if (sl) { sl.value = v; syncSliderVisual(sl); } });
  if ($('vReverb')) $('vReverb').textContent = pct;
  if ($('vPopReverb')) $('vPopReverb').textContent = pct;
  if (persist) savePrefs({ reverb: v });
}

function applyBrightnessUI(v, { persist = true } = {}) {
  audio.setBrightness(v);
  const pct = `${Math.round(v * 100)}%`;
  [$('pBright'), $('pPopBright')].forEach(sl => { if (sl) { sl.value = v; syncSliderVisual(sl); } });
  if ($('vBright')) $('vBright').textContent = pct;
  if ($('vPopBright')) $('vPopBright').textContent = pct;
  if (persist) savePrefs({ brightness: v });
}

function applyTransposeUI(t, { persist = true } = {}) {
  audio.setTranspose(t);
  const lbl = `${t > 0 ? '+' + t : t} (${NOTE_NAMES[(t + 12) % 12]}调)`;
  [$('pTranspose'), $('pPopTranspose')].forEach(sl => { if (sl) { sl.value = t; syncSliderVisual(sl); } });
  if ($('vTranspose')) $('vTranspose').textContent = lbl;
  if ($('vPopTranspose')) $('vPopTranspose').textContent = lbl;
  scoreRenderer.setTranspose(t);
  updateScoreMetaUI();
  renderChordPads();
  applyScaleHighlights();
  updatePracticeBanner();
  updateActiveReadout(true);
  if (persist) savePrefs({ transpose: t });
}

function toggleMuteUI() {
  const currentlyEffectivelyMuted = audio.isMuted || audio.masterVolume <= 0.001;
  if (currentlyEffectivelyMuted) {
    audio.setMuted(false);
    if (audio.masterVolume <= 0.001) {
      applyMasterVolumeUI(Math.max(0.20, lastNonZeroVolume || DEFAULT_MASTER_VOLUME), { persist: true, unmuteIfNonZero: true });
    } else {
      syncMuteIndicators();
    }
  } else {
    if (audio.masterVolume > 0.01) lastNonZeroVolume = audio.masterVolume;
    audio.setMuted(true);
    syncMuteIndicators();
  }
}

$('pVolume').addEventListener('input', e => applyMasterVolumeUI(parseFloat(e.target.value), { persist: true, unmuteIfNonZero: true }));
$('pQuickVolume')?.addEventListener('input', e => applyMasterVolumeUI(parseFloat(e.target.value), { persist: true, unmuteIfNonZero: true }));
$('pPopVolume')?.addEventListener('input', e => applyMasterVolumeUI(parseFloat(e.target.value), { persist: true, unmuteIfNonZero: true }));
$('btnMute').addEventListener('click', toggleMuteUI);
$('btnQuickMute')?.addEventListener('click', toggleMuteUI);
$('btnPopMute')?.addEventListener('click', toggleMuteUI);
$('pReverb').addEventListener('input', e => applyReverbUI(parseFloat(e.target.value)));
$('pPopReverb')?.addEventListener('input', e => applyReverbUI(parseFloat(e.target.value)));
$('pBright').addEventListener('input', e => applyBrightnessUI(parseFloat(e.target.value)));
$('pPopBright')?.addEventListener('input', e => applyBrightnessUI(parseFloat(e.target.value)));
$('pTranspose').addEventListener('input', e => applyTransposeUI(parseInt(e.target.value, 10)));
$('pPopTranspose')?.addEventListener('input', e => applyTransposeUI(parseInt(e.target.value, 10)));

$('scaleSelect')?.addEventListener('change', e => {
  activeScale = e.target.value;
  applyScaleHighlights();
  savePrefs({ scale: activeScale });
});
$('chkScaleLock')?.addEventListener('change', e => {
  scaleLock = e.target.checked;
  applyScaleHighlights();
  savePrefs({ scaleLock });
});
$('tuningA4Select')?.addEventListener('change', e => {
  const hz = parseInt(e.target.value, 10);
  audio.setTuningA4(hz);
  if ($('tuningBadge')) $('tuningBadge').textContent = `${hz}Hz`;
  savePrefs({ tuningA4: hz });
});
$('temperamentSelect')?.addEventListener('change', e => {
  audio.setTemperament(e.target.value);
  savePrefs({ temperament: e.target.value });
});
$('velCurveSelect')?.addEventListener('change', e => {
  velocityCurve = e.target.value;
  savePrefs({ velocityCurve });
});
$('guzhengTuningSelect')?.addEventListener('change', e => {
  guzhengTuningKey = e.target.value;
  const t = GUZHENG_TUNINGS[guzhengTuningKey] || GUZHENG_TUNINGS.C;
  stage.setGuzhengMidis(t.midis);
  savePrefs({ guzhengTuning: guzhengTuningKey });
  setStatusText(`古筝定弦已切换为：${t.label}`);
});
$('pVibrato')?.addEventListener('input', e => {
  const v = parseFloat(e.target.value);
  audio.setVibratoScale(v);
  $('vVibrato').textContent = `${Math.round(v * 100)}%`;
  savePrefs({ vibrato: v });
});
$('btnDiziTong5')?.addEventListener('click', () => setDiziFingeringMode('tong5'));
$('btnDiziTong2')?.addEventListener('click', () => setDiziFingeringMode('tong2'));
$('btnDiziFingeringQuick')?.addEventListener('click', () => {
  setDiziFingeringMode(diziFingeringMode === 'tong5' ? 'tong2' : 'tong5');
});

// Bottom HUD Buttons & Expressive Techniques
$('btnPadStyle')?.addEventListener('click', e => {
  padArpMode = !padArpMode;
  e.currentTarget.setAttribute('aria-pressed', padArpMode ? 'true' : 'false');
  e.currentTarget.textContent = padArpMode ? '琶音扫弦' : '柱式和弦';
  savePrefs({ padArpMode });
});
function toggleChordPads({ announce = false } = {}) {
  padsVisible = !padsVisible;
  $('btnTogglePads')?.setAttribute('aria-pressed', padsVisible ? 'true' : 'false');
  $('chordPadsBar')?.classList.toggle('hidden', hudCollapsed || !padsVisible);
  requestAnimationFrame(() => { waterfall.resize(); syncStageHudMetrics(); });
  if (announce) setStatusText(padsVisible ? "一键和弦伴奏垫已展开 (')" : "一键和弦伴奏垫已隐藏 (')");
}
$('btnTogglePads')?.addEventListener('click', () => toggleChordPads({ announce: false }));
$('btnOctDown')?.addEventListener('click', () => setOctaveShift(octaveShift - 1));
$('btnOctUp')?.addEventListener('click', () => setOctaveShift(octaveShift + 1));
$('btnUnaCorda')?.addEventListener('click', () => setUnaCorda(!audio.unaCordaOn));
$('btnSostenuto')?.addEventListener('click', () => setSostenuto(!audio.sostenutoOn));
$('pedalInd')?.addEventListener('click', () => toggleSustainLock({ announce: false }));

$('btnGuitarStrum')?.addEventListener('click', () => {
  audio.unlock();
  const chord = GUITAR_STRUM_CHORDS[guitarStrumIdx % GUITAR_STRUM_CHORDS.length];
  const downstroke = (guitarStrumIdx % 2) === 0;
  guitarStrumIdx++;
  const seq = downstroke ? chord.notes : [...chord.notes].reverse();
  seq.forEach((m, i) => {
    setTimeout(() => {
      if (isPageClosing || !ensembleInsts.includes('guitar')) return;
      const vel = Math.min(0.94, 0.74 + (i / Math.max(1, seq.length)) * 0.16);
      const sounded = triggerNoteOn(m, vel, true, { instOverride: 'guitar' });
      setTimeout(() => triggerNoteOff(sounded, { instOverride: 'guitar' }), 620);
    }, i * 25);
  });
  setStatusText(`吉他${downstroke ? '下扫' : '上扫'}和弦：${chord.name}`);
});

$('btnGuzhengGliss')?.addEventListener('click', () => {
  audio.unlock();
  const midis = (GUZHENG_TUNINGS[guzhengTuningKey] || GUZHENG_TUNINGS.C).midis;
  const seq = guzhengGlissDir > 0 ? midis : [...midis].reverse();
  guzhengGlissDir = -guzhengGlissDir;
  seq.forEach((m, i) => {
    setTimeout(() => {
      if (isPageClosing || !ensembleInsts.includes('guzheng')) return;
      const sounded = triggerNoteOn(m, 0.72 + (i / seq.length) * 0.22, true, { instOverride: 'guzheng' });
      setTimeout(() => triggerNoteOff(sounded, { instOverride: 'guzheng' }), 260);
    }, i * 32);
  });
});

const bendBtn = $('btnPitchBend');
if (bendBtn) {
  const startBend = (e) => { e.preventDefault(); audio.unlock(); audio.setPitchBend(200); bendBtn.setAttribute('aria-pressed', 'true'); };
  const endBend = () => { audio.setPitchBend(0); bendBtn.setAttribute('aria-pressed', 'false'); };
  bendBtn.addEventListener('pointerdown', startBend);
  bendBtn.addEventListener('pointerup', endBend);
  bendBtn.addEventListener('pointercancel', endBend);
  bendBtn.addEventListener('pointerleave', endBend);
}

$('btnTremolo')?.addEventListener('click', e => {
  tremoloOn = !tremoloOn;
  e.currentTarget.setAttribute('aria-pressed', tremoloOn ? 'true' : 'false');
  if (!tremoloOn) { activeTremoloTimers.forEach(clearInterval); activeTremoloTimers.clear(); }
});

function setKbdLayout(mode, { persist = true, announce = true } = {}) {
  const next = mode === 'jianpu' ? 'jianpu' : 'chromatic';
  const changed = kbdLayout !== next;
  if (changed) releaseAllVisualNotes();
  kbdLayout = next;
  const isChromatic = next === 'chromatic';
  const btn = $('btnKbdLayout');
  if (btn) {
    btn.textContent = isChromatic ? '黑白全键' : '简谱21键';
    btn.setAttribute('aria-pressed', isChromatic ? 'true' : 'false');
    btn.classList.toggle('active', isChromatic);
  }
  scoreRenderer.setKbdLayout(next);
  if (changed) {
    buildLyreStrip();
    buildPianoStrip();
  }
  if (persist) savePrefs({ kbdLayout: next });
  if (announce) {
    setStatusText(isChromatic
      ? '键盘布局：黑白全键（Q~P / Z~M 白键 · 2 3 5 6 7 9 0 / S D G H J 黑键直弹）'
      : '键盘布局：简谱21键（1~7 / A~J 中音 · Q~U 高音 · Z~M 低音 · Shift 升半音）');
  }
}
setKbdLayout(kbdLayout, { persist: false, announce: false });
$('btnKbdLayout')?.addEventListener('click', () => {
  setKbdLayout(kbdLayout === 'chromatic' ? 'jianpu' : 'chromatic', { persist: true, announce: true });
});

$('btnKeyRange').addEventListener('click', e => {
  showFull88Keys = !showFull88Keys;
  e.currentTarget.setAttribute('aria-pressed', showFull88Keys ? 'true' : 'false');
  e.currentTarget.textContent = showFull88Keys ? '36键' : '88全键';
  savePrefs({ showFull88Keys });
  buildPianoStrip();
  waterfall.markDirty();
  if (showFull88Keys) {
    setStatusText(window.innerWidth >= 900
      ? '已切换 88 全键模式 · 一屏全显无需横向滚动'
      : '移动端 88 键全览模式 · 建议切回「36键」+ 八度按钮获得更宽手弹触键');
  } else {
    setStatusText('已切换 36 键满宽演奏模式 · 可用 [ / ] 切换八度');
  }
});

$('btnToggleHud').addEventListener('click', e => {
  hudCollapsed = !hudCollapsed;
  const isDrumSolo = isDrumsHudMode();
  waterfall.setState({ collapsed: hudCollapsed });
  $('hudBottom').classList.toggle('collapsed', hudCollapsed);
  drumHud?.classList.toggle('hidden', hudCollapsed || !isDrumSolo);
  lyreHud.classList.toggle('hidden', hudCollapsed || isPianoHudMode() || isDrumSolo);
  pianoHudWrap.classList.toggle('hidden', hudCollapsed || !isPianoHudMode());
  $('chordPadsBar')?.classList.toggle('hidden', hudCollapsed || !padsVisible);
  $('waterfallWrap').classList.toggle('hidden', hudCollapsed || !waterfallEnabled || isDrumSolo);
  e.currentTarget.textContent = hudCollapsed ? '展开' : '收起';
  requestAnimationFrame(() => { waterfall.resize(); syncStageHudMetrics(); });
});

$('btnToggleWaterfall')?.addEventListener('click', e => {
  waterfallEnabled = !waterfallEnabled;
  waterfall.setState({ enabled: waterfallEnabled });
  e.currentTarget.setAttribute('aria-pressed', waterfallEnabled ? 'true' : 'false');
  $('waterfallWrap').classList.toggle('hidden', hudCollapsed || !waterfallEnabled || isDrumsHudMode());
  savePrefs({ waterfall: waterfallEnabled });
  requestAnimationFrame(() => { waterfall.resize(); syncStageHudMetrics(); });
});

// Unified MIDI & Audio (MP3/WAV/FLAC/M4A/OGG) Import + Dual-Mode AI Transcription
let pendingAudioFile = null;
let audioTranscribeAbort = null;

function populateAudioTargetInstOptions() {
  const sel = $('audioTargetInstSel');
  if (!sel || sel.options.length > 0) return;
  listInstruments().filter(d => d.id !== 'drums').forEach(d => {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = `${d.label} (${d.name})`;
    sel.appendChild(opt);
  });
  sel.value = currentInst === 'drums' ? 'piano' : currentInst;
}

async function openAudioImportDialog(file = null) {
  populateAudioTargetInstOptions();
  if ($('audioTargetInstSel') && currentInst !== 'drums') {
    $('audioTargetInstSel').value = currentInst;
  }
  pendingAudioFile = file;
  const infoEl = $('audioImportFileInfo');
  if (infoEl) {
    infoEl.textContent = file
      ? `${file.name} (${(file.size / 1048576).toFixed(2)} MB)`
      : '请选择 .mp3 / .wav / .flac / .m4a 音频文件';
  }
  if ($('btnAudioStart')) $('btnAudioStart').disabled = !file;
  $('audioProgressWrap')?.classList.add('hidden');
  $('btnAudioCancel')?.classList.add('hidden');

  const dlg = $('audioImportDialog');
  if (dlg && !dlg.open) dlg.showModal();

  // Populate engine selector with real-time local capability probe
  const badge = $('audioEngineBadge');
  const sel = $('audioEngineSel');
  if (badge) badge.textContent = '正在探测本地/浏览器 AI 引擎…';
  const caps = await probeLocalTranscriber();
  if (sel) {
    sel.innerHTML = '';
    if (caps.available && caps.engines.length) {
      caps.engines.forEach(eng => {
        const opt = document.createElement('option');
        opt.value = eng.id;
        opt.textContent = eng.label;
        sel.appendChild(opt);
      });
    }
    const optWebSolo = document.createElement('option');
    optWebSolo.value = 'browser_solo';
    optWebSolo.textContent = '纯浏览器离线 AI（Basic Pitch WebGL · 独奏/纯钢琴）';
    sel.appendChild(optWebSolo);

    const optWebBand = document.createElement('option');
    optWebBand.value = 'browser_band';
    optWebBand.textContent = '纯浏览器双轨 AI（Basic Pitch + 浏览器鼓点检测）';
    sel.appendChild(optWebBand);

    if (caps.available && caps.defaultEngine) {
      sel.value = caps.defaultEngine;
    } else {
      sel.value = 'browser_solo';
    }
  }
  if (badge) {
    badge.dataset.ico = caps.available ? 'bolt' : 'globe';
    badge.textContent = caps.available
      ? `本地极速 AI 已就绪${caps.cuda && caps.gpu ? ` (${caps.gpu})` : ' (ONNX + HPSS)'}`
      : '纯浏览器离线 WebGL AI（零后端可用）';
  }
}

$('btnOpenAudioImportMenu')?.addEventListener('click', () => {
  try { $('studioPopover')?.hidePopover?.(); } catch {}
  $('midiFileInput')?.click();
});
$('btnAudioPickOther')?.addEventListener('click', () => $('midiFileInput')?.click());
$('audioImportDialog')?.addEventListener('close', () => {
  if (audioTranscribeAbort) { audioTranscribeAbort.abort(); audioTranscribeAbort = null; }
});
$('btnAudioImportClose')?.addEventListener('click', () => {
  if (audioTranscribeAbort) { audioTranscribeAbort.abort(); audioTranscribeAbort = null; }
  $('audioImportDialog')?.close();
});
$('btnAudioCancel')?.addEventListener('click', () => {
  if (audioTranscribeAbort) { audioTranscribeAbort.abort(); audioTranscribeAbort = null; }
});
$('btnAudioStart')?.addEventListener('click', async () => {
  if (!pendingAudioFile || audioTranscribeAbort) return;
  audio.unlock();
  const file = pendingAudioFile;
  const engine = $('audioEngineSel')?.value || 'auto';
  const preset = $('audioPresetSel')?.value || 'balanced';
  const targetInst = $('audioTargetInstSel')?.value || 'piano';
  const autoEnsemble = $('audioAutoEnsembleChk') ? $('audioAutoEnsembleChk').checked : true;

  const progWrap = $('audioProgressWrap');
  const progBar = $('audioProgressBar');
  const progText = $('audioProgressText');
  const progPct = $('audioProgressPct');
  const startBtn = $('btnAudioStart');
  const cancelBtn = $('btnAudioCancel');
  const pickOtherBtn = $('btnAudioPickOther');

  progWrap?.classList.remove('hidden');
  cancelBtn?.classList.remove('hidden');
  if (startBtn) { startBtn.disabled = true; startBtn.dataset.ico = 'loader'; startBtn.textContent = 'AI 扒谱分析中…'; }
  if (pickOtherBtn) pickOtherBtn.disabled = true;
  audioTranscribeAbort = new AbortController();

  try {
    const parsed = await transcribeAudioFile(file, {
      engine,
      preset,
      targetInst,
      signal: audioTranscribeAbort.signal,
      onProgress: ({ percent, text }) => {
        if (progBar) progBar.value = Math.max(0, Math.min(100, Math.round(percent || 0)));
        if (progPct) progPct.textContent = `${Math.round(percent || 0)}%`;
        if (progText && text) progText.textContent = text;
      }
    });

    const title = stripAudioExtension(file.name);
    const saved = await saveUserLibraryItem({
      title,
      sourceType: 'audio',
      engineLabel: parsed.meta?.engineLabel || '',
      inst: targetInst,
      noteCount: parsed.notes?.length || 0,
      events: parsed.events,
      tracks: parsed.tracks,
      meta: parsed.meta
    });
    await refreshUserLibrary();
    audioTranscribeAbort = null;
    $('audioImportDialog')?.close();

    // Auto-activate 2-piece ensemble (Target Instrument + Acoustic Drum Kit) when drums were extracted
    const hasDrumsTrack = Array.isArray(parsed.tracks) && parsed.tracks.some(t => t.isDrum);
    if (autoEnsemble && hasDrumsTrack && targetInst !== 'drums') {
      await applyEnsembleSelection([targetInst, 'drums'], { primaryInst: targetInst, keepMode: true, announce: false });
    }

    await startMidiPerformance(
      parsed.events,
      title,
      targetInst,
      audio.currentSpace,
      saved?.id || null,
      ++playLoadToken,
      parsed.meta,
      true,
      parsed.tracks || null
    );
    const secStr = parsed.meta?.elapsedSec ? ` · 用时 ${parsed.meta.elapsedSec}s` : '';
    const saveNote = saved?.id ? ' · 已存入「我的导入」' : ' · 临时演奏（浏览器存储受限）';
    setStatusText(`AI 扒谱完成：${title} (${parsed.notes?.length || 0} 音符 · ${parsed.meta?.bpm || 108} BPM · 1=${parsed.meta?.keySig || 'C'}${hasDrumsTrack ? ' · 含鼓组' : ''}${secStr})${saveNote}`);
  } catch (err) {
    if (err?.name === 'AbortError') {
      setStatusText('已取消音频 AI 扒谱');
    } else if (!isPageClosing) {
      if (progText) progText.textContent = `扒谱失败：${err?.message || err}`;
      setStatusText(`音频 AI 扒谱失败: ${err?.message || err}`);
    }
  } finally {
    audioTranscribeAbort = null;
    cancelBtn?.classList.add('hidden');
    if (pickOtherBtn) pickOtherBtn.disabled = false;
    if (startBtn) { startBtn.disabled = !pendingAudioFile; startBtn.dataset.ico = 'spark'; startBtn.textContent = '开始 AI 扒谱并演奏'; }
  }
});

async function importMidiFileObject(f) {
  if (!f) return;
  audio.unlock(); // Unlock Web Audio synchronously inside user gesture before any await (iOS Safari safe!)

  if (!isSupportedMidiFile(f)) {
    if (isSupportedAudioFile(f)) {
      await openAudioImportDialog(f);
      return;
    }
    setStatusText(`暂不支持「${f.name}」：支持 .mid / .midi 乐谱及 .mp3 / .wav / .flac / .m4a / .ogg 音频 AI 扒谱`);
    return;
  }
  if ($('audioImportDialog')?.open) {
    if (audioTranscribeAbort) { audioTranscribeAbort.abort(); audioTranscribeAbort = null; }
    $('audioImportDialog').close();
  }
  try {
    const buf = await f.arrayBuffer();
    const parsed = parseMidiFile(buf);
    if (!parsed.events || !parsed.events.some(e => e.type === 'on')) {
      setStatusText(`MIDI 文件「${f.name}」不含可演奏音符`);
      return;
    }
    const fileName = f.name || 'untitled.mid';
    const rawTitle = fileName.replace(/\.(?:midi?|smf)$/i, '').trim() || stripAudioExtension(fileName);
    const targetInst = currentInst || 'piano';
    const durationMs = computeParsedDurationMs(parsed);

    const saveRes = await saveUserMidi({
      title: rawTitle,
      fileName,
      bpm: parsed.meta?.bpm || 120,
      beatsPerBar: parsed.meta?.beatsPerBar || 4,
      keySig: parsed.meta?.keySig || 'C',
      durationMs,
      inst: targetInst,
      sizeBytes: buf.byteLength,
      buffer: buf
    });

    const record = saveRes?.record || null;
    const finalTitle = record?.title || rawTitle;
    let activeKey = null;

    if (saveRes?.persisted && record?.id) {
      activeKey = toUserMidiKey(record.id);
      await refreshUserMidis();
    }

    await startMidiPerformance(
      parsed.events,
      finalTitle,
      targetInst,
      audio.currentSpace,
      activeKey,
      ++playLoadToken,
      parsed.meta,
      true,
      parsed.tracks || null
    );

    if (saveRes?.persisted) {
      setStatusText(saveRes.updated
        ? `已更新本地曲库中的同名曲目：${finalTitle}`
        : `已自动保存至本地曲库：${finalTitle}`
      );
    } else {
      setStatusText(saveRes?.reason === 'quota'
        ? '本地存储空间不足，已仅本次临时播放（未写入本地曲库）'
        : '存储受限或隐私模式，已仅本次临时播放（未写入本地曲库）'
      );
    }
  } catch (err) {
    if (!isPageClosing) setStatusText(`MIDI 解析失败: ${err?.message || err}`);
  }
}

$('midiFileInput').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  await importMidiFileObject(f);
});

let dragDepth = 0;
function hasDraggedFiles(e) {
  const types = e.dataTransfer?.types;
  return !!types && Array.from(types).includes('Files');
}
window.addEventListener('dragenter', e => {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault(); dragDepth++;
  $('dropOverlay').classList.remove('hidden');
}, { signal: pageAbort.signal });
window.addEventListener('dragleave', e => {
  if (!dragDepth && !hasDraggedFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('dropOverlay').classList.add('hidden');
}, { signal: pageAbort.signal });
window.addEventListener('dragover', e => { if (hasDraggedFiles(e)) e.preventDefault(); }, { signal: pageAbort.signal });
window.addEventListener('drop', async e => {
  if (!hasDraggedFiles(e)) return;
  e.preventDefault(); dragDepth = 0;
  $('dropOverlay').classList.add('hidden');
  await importMidiFileObject(e.dataTransfer?.files?.[0]);
}, { signal: pageAbort.signal });

// Transport, Prev/Next, Play Mode, A-B Loop, Wait Mode & Metronome
$('btnPrevPiece')?.addEventListener('click', () => playAdjacentPiece(-1));
$('btnNextPiece')?.addEventListener('click', () => playAdjacentPiece(1));
$('btnPlayMode')?.addEventListener('click', () => {
  const nextIdx = (PLAY_MODE_CYCLE.indexOf(playMode) + 1) % PLAY_MODE_CYCLE.length;
  playMode = PLAY_MODE_CYCLE[nextIdx];
  syncPlayModeUI();
  savePrefs({ playMode });
  setStatusText(`播放模式：${PLAY_MODE_LABELS[playMode].title}`);
});
function togglePlayPauseOrDefaultDemo() {
  audio.unlock();
  if (playback.events.length > 0) {
    if (playback.isPlaying) {
      playback.pause();
      setStatusText('已暂停演奏 (Space 继续)');
    } else {
      playback.play();
      setStatusText('继续演奏 (Space 暂停)');
    }
    return;
  }
  const defKey = getInstrument(currentInst)?.defaultPiece
    || Object.entries(BUILTIN_MIDIS).find(([, v]) => v.inst === currentInst)?.[0]
    || 'castle_in_sky';
  studio?.onManualPieceSelected?.();
  playBuiltinPiece(defKey, { autoPlay: true }).catch(err => {
    if (isPageClosing || err?.name === 'AbortError') return;
    setStatusText(`读取示范曲失败: ${err?.message || err}`);
  });
}
$('btnPlayPause').addEventListener('click', togglePlayPauseOrDefaultDemo);
$('btnStopDemo').addEventListener('click', () => {
  playback.stop(false);
  scoreRenderer.updatePlayhead(0);
  waterfall.markDirty();
});
$('btnSetA').addEventListener('click', () => {
  if (!playback.durationMs) return;
  playback.loopA = playback.playheadMs;
  if (playback.loopB !== null && playback.loopB <= playback.loopA + 200) playback.loopB = null;
  updateLoopButtons();
});
$('btnSetB').addEventListener('click', () => {
  if (!playback.durationMs) return;
  if (playback.loopA === null) playback.loopA = 0;
  const targetB = Math.min(Math.max(0, playback.durationMs - 60), playback.playheadMs);
  if (targetB > playback.loopA + 200) {
    playback.loopB = targetB;
    playback.seek(playback.loopA);
    scoreRenderer.updatePlayhead(playback.playheadMs);
  }
  updateLoopButtons();
});
$('btnClearAB').addEventListener('click', () => { playback.loopA = null; playback.loopB = null; updateLoopButtons(); });

$('chkWaitMode').addEventListener('change', e => {
  const on = e.target.checked;
  $('practiceHandRow')?.classList.toggle('hidden', !on);
  playback.setWaitMode(on);
  waterfall.markDirty();
});
$('practiceHandSelect')?.addEventListener('change', e => {
  playback.setPracticeHandMode(e.target.value);
  waterfall.markDirty();
});

['chkAutoPedal', 'chkVoiceBal'].forEach(id => {
  $(id).addEventListener('change', () => {
    savePrefs({ autoPedal: $('chkAutoPedal').checked, voiceBal: $('chkVoiceBal').checked });
    playback.reprepare({ autoPedal: $('chkAutoPedal').checked, voiceBal: $('chkVoiceBal').checked });
    waterfall.markDirty();
  });
});

const midiSeekEl = $('midiSeek');
midiSeekEl.addEventListener('pointerdown', () => { midiSeekEl.dataset.dragging = '1'; });
midiSeekEl.addEventListener('input', () => {
  const ms = (parseFloat(midiSeekEl.value) / 1000) * playback.durationMs;
  $('midiTime').textContent = `${fmtTime(ms)} / ${fmtTime(playback.durationMs)}`;
});
midiSeekEl.addEventListener('change', () => {
  delete midiSeekEl.dataset.dragging;
  playback.seek((parseFloat(midiSeekEl.value) / 1000) * playback.durationMs);
  scoreRenderer.updatePlayhead(playback.playheadMs);
});
window.addEventListener('pointerup', () => { delete midiSeekEl.dataset.dragging; }, { signal: pageAbort.signal });
window.addEventListener('pointercancel', () => { delete midiSeekEl.dataset.dragging; }, { signal: pageAbort.signal });

$('pSpeed').addEventListener('input', e => {
  const sp = parseFloat(e.target.value);
  playback.setSpeed(sp);
  $('vSpeed').textContent = `${sp.toFixed(2)}x`;
});

function toggleMetronome() {
  const btn = $('btnMetroToggle');
  const toolBtn = $('btnToolMetro');
  if (audio.metroRunning) {
    audio.stopMetronome();
    btn?.setAttribute('aria-pressed', 'false');
    if (btn) { btn.dataset.ico = 'play'; btn.textContent = '开启 (K)'; }
    toolBtn?.setAttribute('aria-pressed', 'false');
  } else {
    audio.startMetronome();
    btn?.setAttribute('aria-pressed', 'true');
    if (btn) { btn.dataset.ico = 'pause'; btn.textContent = '关闭 (K)'; }
    toolBtn?.setAttribute('aria-pressed', 'true');
  }
}
$('btnMetroToggle').addEventListener('click', toggleMetronome);
$('pBpm').addEventListener('input', e => {
  const bpm = parseInt(e.target.value, 10);
  audio.setMetronomeBpm(bpm);
  $('vBpm').textContent = `${bpm} BPM`;
  savePrefs({ metroBpm: bpm });
});
$('metroSig').addEventListener('change', e => {
  const beats = parseInt(e.target.value, 10);
  audio.setMetronomeSignature(beats);
  rebuildMetroDots(beats);
  savePrefs({ metroSig: beats });
});

const tapTimes = [];
$('btnTapTempo').addEventListener('click', () => {
  const now = performance.now();
  if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2000) tapTimes.length = 0;
  tapTimes.push(now);
  if (tapTimes.length > 5) tapTimes.shift();
  if (tapTimes.length >= 2) {
    let sum = 0;
    for (let i = 1; i < tapTimes.length; i++) sum += tapTimes[i] - tapTimes[i - 1];
    const bpm = Math.max(40, Math.min(220, Math.round(60000 / (sum / (tapTimes.length - 1)))));
    audio.setMetronomeBpm(bpm);
    $('pBpm').value = bpm; syncSliderVisual($('pBpm'));
    $('vBpm').textContent = `${bpm} BPM`;
    savePrefs({ metroBpm: bpm });
  }
});

// Keyboard & Web MIDI Hardware Input
// Sacred note/drum keys (100% conflict-free):
//   Digit1..Digit8, KeyQ..U, KeyA..J, KeyZ..M (+ Shift sharps), BracketLeft/BracketRight
const POPOVER_IDS = ['volumePopover', 'venuePopover', 'camPopover', 'studioPopover'];
function closeAnyOpenPopover() {
  let closed = false;
  for (const id of POPOVER_IDS) {
    const el = $(id);
    if (!el) continue;
    try {
      if (el.matches(':popover-open')) {
        el.hidePopover();
        closed = true;
      }
    } catch {}
  }
  return closed;
}

window.addEventListener('keydown', e => {
  // Layer-aware Escape close: Dialog -> Popover -> Input blur -> 3D Tour/Card -> Score Panel -> Panic Note Release
  if (e.code === 'Escape') {
    const openDialogs = [guideDialog, $('jianpuDialog'), $('exportStudioDialog'), $('audioImportDialog')].filter(d => d?.open);
    if (openDialogs.length > 0) {
      e.preventDefault();
      openDialogs.forEach(d => { try { d.close(); } catch {} });
      return;
    }
    if (closeAnyOpenPopover()) {
      e.preventDefault();
      return;
    }
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA' || document.activeElement?.isContentEditable) {
      document.activeElement.blur();
      return;
    }
    if (exitTourMode()) {
      e.preventDefault();
      return;
    }
    if (scoreVisible) {
      e.preventDefault();
      setScoreVisible(false);
      setStatusText('已隐藏同步乐谱 (Alt+P 重新打开)');
      return;
    }
    e.preventDefault();
    releaseAllVisualNotes();
    audio.stopAllNotes();
    setSustain(false);
    setStatusText('已紧急重置全部音符与延音 (Esc)');
    return;
  }

  if (guideDialog?.open || $('jianpuDialog')?.open || $('exportStudioDialog')?.open || $('audioImportDialog')?.open) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
  if (e.repeat) return;

  // Alt + 1..8 / Alt + P / Alt + O / Alt + I / Alt + 0 (100% conflict-free with Chromatic I/O/P/0 keys!)
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    if (/^Digit[1-8]$/.test(e.code)) {
      const idx = parseInt(e.code.slice(5), 10) - 1;
      const insts = listInstruments();
      if (insts[idx]) {
        e.preventDefault();
        audio.unlock();
        switchInstrument(insts[idx].id);
        setStatusText(`切换乐器：${insts[idx].name || insts[idx].label} (Alt+${idx + 1})`);
        return;
      }
    }
    if (e.code === 'KeyP') { e.preventDefault(); toggleScorePanel(); return; }
    if (e.code === 'KeyO') { e.preventDefault(); toggleAutoOrbit({ announce: true }); return; }
    if (e.code === 'KeyI') { e.preventDefault(); setTourMode(!stage.tourVisible); return; }
    if (e.code === 'Digit0') {
      e.preventDefault();
      applyTransposeUI(0);
      setStatusText('全局移调已复位：0 (C调)');
      return;
    }
  }

  if ((e.key === '?' || e.code === 'F1') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    if (guideDialog && !guideDialog.open) guideDialog.showModal();
    return;
  }

  // Never intercept browser Ctrl/Cmd/Alt shortcuts
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  // DAW & Media-Player Intuitive Controls (zero overlap with Chromatic & Jianpu playing keys!)
  if (e.code === 'Space') {
    e.preventDefault();
    togglePlayPauseOrDefaultDemo();
    return;
  }
  if (e.code === 'Backquote') {
    e.preventDefault();
    audio.unlock();
    sustainHeldByKey = true;
    setSustain(true);
    return;
  }
  if (e.code === 'Backslash') {
    e.preventDefault();
    toggleSustainLock({ announce: true });
    return;
  }
  if (e.code === 'BracketLeft') { e.preventDefault(); setOctaveShift(octaveShift - 1); return; }
  if (e.code === 'BracketRight') { e.preventDefault(); setOctaveShift(octaveShift + 1); return; }

  if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
    e.preventDefault();
    const step = e.code === 'ArrowUp' ? 0.10 : -0.10;
    const nextVol = Math.round(Math.max(0, Math.min(1.80, audio.masterVolume + step)) * 100) / 100;
    applyMasterVolumeUI(nextVol, { persist: true, unmuteIfNonZero: step > 0 });
    setStatusText(`主音量：${Math.round(nextVol * 100)}% (↑ / ↓)`);
    return;
  }

  if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
    if (document.activeElement?.closest?.('[role="toolbar"], [role="tablist"]')) return;
    e.preventDefault();
    const hasTrack = playback.durationMs > 0 && playback.events.length > 0;
    if (!e.shiftKey && hasTrack) {
      const deltaMs = e.code === 'ArrowRight' ? 5000 : -5000;
      const targetMs = Math.max(0, Math.min(playback.durationMs, playback.playheadMs + deltaMs));
      playback.seek(targetMs);
      scoreRenderer.updatePlayhead(playback.playheadMs);
      updateTransportUI(true);
      setStatusText(`${deltaMs > 0 ? '快进 5 秒' : '后退 5 秒'} · ${fmtTime(playback.playheadMs)} / ${fmtTime(playback.durationMs)}`);
    } else {
      const cur = CAM_ORDER.indexOf(stage.currentCamPreset);
      applyCameraPresetUI(CAM_ORDER[(cur + (e.code === 'ArrowRight' ? 1 : -1) + CAM_ORDER.length) % CAM_ORDER.length]);
      setStatusText(`舞台机位：${$('camMenuLabel')?.textContent || stage.currentCamPreset}`);
    }
    return;
  }

  if (e.code === 'Comma' || e.code === 'Period') {
    e.preventDefault();
    playAdjacentPiece(e.code === 'Period' ? 1 : -1);
    return;
  }
  if (e.code === 'Minus' || e.code === 'Equal') {
    e.preventDefault();
    const nextT = Math.max(-5, Math.min(7, audio.transpose + (e.code === 'Equal' ? 1 : -1)));
    applyTransposeUI(nextT);
    setStatusText(`全局移调：${nextT > 0 ? '+' + nextT : nextT} (${NOTE_NAMES[(nextT + 12) % 12]}调)`);
    return;
  }

  if (e.code === 'KeyK') { e.preventDefault(); toggleMetronome(); return; }
  if (e.code === 'KeyL') {
    e.preventDefault();
    setDrawerOpen(!drawerOpen);
    setStatusText(drawerOpen ? '控制台已展开 (L)' : '控制台已收起 (L)');
    return;
  }
  if (e.code === 'Quote') { e.preventDefault(); toggleChordPads({ announce: true }); return; }
  if (e.code === 'Semicolon') {
    e.preventDefault();
    toggleMuteUI();
    const mutedNow = audio.isMuted || audio.masterVolume <= 0.001;
    setStatusText(mutedNow ? '主音频已静音 (; 恢复)' : `主音频已恢复 (${Math.round(audio.masterVolume * 100)}%)`);
    return;
  }

  // Direct acoustic drum kit key mappings when Drums is solo
  if (isDrumsHudMode()) {
    const drumMidi = DRUM_CODE_TO_MIDI[e.code];
    if (drumMidi !== undefined && !activeCodeToMidi.has(e.code)) {
      const sounded = triggerNoteOn(drumMidi, 0.90, true);
      activeCodeToMidi.set(e.code, sounded);
      return;
    }
  }

  const keyMap = kbdLayout === 'chromatic' ? CODE_TO_CHROMATIC_MIDI : CODE_TO_WHITE_MIDI;
  const base = keyMap[e.code];
  if (base !== undefined && !activeCodeToMidi.has(e.code)) {
    let rawMidi = base + octaveShift * 12;
    if (!isDrumsHudMode() && e.shiftKey && !BLACK_SEMIS.has(base % 12) && HAS_SHARP.has(base % 12)) {
      rawMidi += 1;
    }
    const soundedMidi = triggerNoteOn(rawMidi, 0.88, true);
    activeCodeToMidi.set(e.code, soundedMidi);
  }
}, { signal: pageAbort.signal });

window.addEventListener('keyup', e => {
  if (e.code === 'Backquote') {
    sustainHeldByKey = false;
    if (!sustainLocked) setSustain(false);
    return;
  }
  if (activeCodeToMidi.has(e.code)) {
    const midi = activeCodeToMidi.get(e.code);
    activeCodeToMidi.delete(e.code);
    triggerNoteOff(midi);
  }
}, { signal: pageAbort.signal });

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
          const [st, d1, d2] = m.data, cmd = st & 0xf0;
          if (cmd === 0x90 && d2 > 0) {
            const prev = activeHardwareMidiMap.get(d1);
            if (prev !== undefined) {
              activeHardwareMidiMap.delete(d1);
              triggerNoteOff(prev);
            }
            const sounded = triggerNoteOn(d1, d2 / 127, true);
            activeHardwareMidiMap.set(d1, sounded);
          } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
            const sounded = activeHardwareMidiMap.has(d1) ? activeHardwareMidiMap.get(d1) : d1;
            activeHardwareMidiMap.delete(d1);
            triggerNoteOff(sounded);
          }
          else if (cmd === 0xb0 && d1 === 64) setSustain(d2 >= 64);
          else if (cmd === 0xb0 && d1 === 66) setSostenuto(d2 >= 64);
          else if (cmd === 0xb0 && d1 === 67) setUnaCorda(d2 >= 64);
          else if (cmd === 0xb0 && d1 === 1) audio.setVibratoScale((d2 / 127) * 2.0);
          else if (cmd === 0xe0) {
            const bend14 = ((d2 << 7) | d1) - 8192;
            audio.setPitchBend((bend14 / 8192) * 200);
          }
        };
      });
      const badge = $('midiBadge');
      if (badge) { badge.classList.toggle('online', c > 0); badge.textContent = c ? `MIDI: ${c}台` : 'MIDI: 待连'; }
    };
    bind();
    acc.onstatechange = bind;
  }).catch(() => {});
}

// ============================================================
// 8. PREFERENCES & URL PRESET RESTORE + PWA REGISTRATION
// ============================================================
(function restorePrefsAndHash() {
  const p = INITIAL_PREFS;
  const shared = INITIAL_SHARED;

  // Sync theme UI badge & active card cleanly without redundant second GLB load
  document.documentElement.dataset.stageTheme = BOOT_THEME;
  waterfall.setTheme(BOOT_THEME);
  let venueLabel = '绯红殿';
  document.querySelectorAll('.theme-btn').forEach(b => {
    const active = b.dataset.theme === BOOT_THEME;
    b.classList.toggle('active', active);
    if (active && b.dataset.venueLabel) venueLabel = b.dataset.venueLabel;
  });
  if ($('venueMenuLabel')) $('venueMenuLabel').textContent = venueLabel;

  const space = shared?.s || p.space || 'hall';
  switchSpace(space, { persist: false });

  const layer = shared?.l || p.layer;
  if (layer) { audio.setLayerInstrument(layer); if ($('layerSelect')) $('layerSelect').value = layer; }
  const layerMix = typeof shared?.lm === 'number' ? shared.lm / 100 : p.layerMix;
  if (typeof layerMix === 'number') {
    audio.setLayerMix(layerMix);
    if ($('pLayerMix')) { $('pLayerMix').value = layerMix; syncSliderVisual($('pLayerMix')); }
    if ($('vLayerMix')) $('vLayerMix').textContent = `${Math.round(layerMix * 100)}%`;
  }
  if (p.ensembleAccomp) {
    playback.setEnsembleAccomp(p.ensembleAccomp);
    if (p.ensembleAccomp !== 'none') audio.prefetchCoreBytes?.(p.ensembleAccomp);
    if ($('ensembleAccompSelect')) $('ensembleAccompSelect').value = p.ensembleAccomp;
  }
  const initVol = typeof p.volume === 'number' ? p.volume : DEFAULT_MASTER_VOLUME;
  applyMasterVolumeUI(initVol, { persist: false, unmuteIfNonZero: false });
  if (typeof p.reverb === 'number') applyReverbUI(p.reverb, { persist: false });
  if (typeof p.brightness === 'number') applyBrightnessUI(p.brightness, { persist: false });
  const transpose = typeof shared?.tr === 'number' ? shared.tr : p.transpose;
  if (typeof transpose === 'number') applyTransposeUI(transpose, { persist: false });
  const a4 = shared?.a4 || p.tuningA4;
  if (a4) {
    audio.setTuningA4(a4);
    if ($('tuningA4Select')) $('tuningA4Select').value = String(a4);
    if ($('tuningBadge')) $('tuningBadge').textContent = `${a4}Hz`;
  }
  const temp = shared?.tp || p.temperament;
  if (temp) { audio.setTemperament(temp); if ($('temperamentSelect')) $('temperamentSelect').value = temp; }
  const sc = shared?.sc || p.scale;
  if (sc) { activeScale = sc; if ($('scaleSelect')) $('scaleSelect').value = sc; }
  if (typeof p.scaleLock === 'boolean') { scaleLock = p.scaleLock; if ($('chkScaleLock')) $('chkScaleLock').checked = scaleLock; }
  if (p.velocityCurve) { velocityCurve = p.velocityCurve; if ($('velCurveSelect')) $('velCurveSelect').value = velocityCurve; }
  if (p.guzhengTuning && GUZHENG_TUNINGS[p.guzhengTuning]) {
    guzhengTuningKey = p.guzhengTuning;
    if ($('guzhengTuningSelect')) $('guzhengTuningSelect').value = guzhengTuningKey;
    stage.setGuzhengMidis(GUZHENG_TUNINGS[guzhengTuningKey].midis);
  }
  if (typeof p.vibrato === 'number') {
    audio.setVibratoScale(p.vibrato);
    if ($('pVibrato')) { $('pVibrato').value = p.vibrato; syncSliderVisual($('pVibrato')); }
    if ($('vVibrato')) $('vVibrato').textContent = `${Math.round(p.vibrato * 100)}%`;
  }
  if (typeof p.metroBpm === 'number') {
    audio.setMetronomeBpm(p.metroBpm);
    $('pBpm').value = p.metroBpm; syncSliderVisual($('pBpm'));
    $('vBpm').textContent = `${p.metroBpm} BPM`;
  }
  if (typeof p.metroSig === 'number') {
    audio.setMetronomeSignature(p.metroSig);
    $('metroSig').value = String(p.metroSig);
    rebuildMetroDots(p.metroSig);
  }
  if (typeof p.autoPedal === 'boolean') $('chkAutoPedal').checked = p.autoPedal;
  if (typeof p.voiceBal === 'boolean') $('chkVoiceBal').checked = p.voiceBal;
  if (typeof p.padArpMode === 'boolean') {
    padArpMode = p.padArpMode;
    $('btnPadStyle')?.setAttribute('aria-pressed', padArpMode ? 'true' : 'false');
    if ($('btnPadStyle')) $('btnPadStyle').textContent = padArpMode ? '琶音扫弦' : '柱式和弦';
  }
  if (typeof p.showFull88Keys === 'boolean' && p.showFull88Keys) {
    showFull88Keys = true;
    $('btnKeyRange')?.setAttribute('aria-pressed', 'true');
    if ($('btnKeyRange')) $('btnKeyRange').textContent = '36键';
    buildPianoStrip();
  }
  if (typeof p.waterfall === 'boolean') {
    waterfallEnabled = p.waterfall;
    waterfall.setState({ enabled: waterfallEnabled });
    $('btnToggleWaterfall')?.setAttribute('aria-pressed', waterfallEnabled ? 'true' : 'false');
    $('waterfallWrap').classList.toggle('hidden', hudCollapsed || !waterfallEnabled || isDrumsHudMode());
  }
  if (p.doSystem === 'fixed') {
    scoreRenderer.setDoSystem('fixed');
    if ($('btnDoSystem')) { $('btnDoSystem').textContent = '固定调'; $('btnDoSystem').setAttribute('aria-pressed', 'false'); $('btnDoSystem').classList.remove('active'); }
    updateScoreMetaUI();
  }
  if (p.scoreMode === 'staff' || p.scoreMode === 'jianpu') setScoreMode(p.scoreMode);

  if (p.diziFingering === 'tong2' || p.diziFingering === 'tong5') {
    setDiziFingeringMode(p.diziFingering, { persist: false, announce: false });
  } else {
    setDiziFingeringMode('tong5', { persist: false, announce: false });
  }

  if (p.ensembleVolumes && typeof p.ensembleVolumes === 'object') {
    Object.entries(p.ensembleVolumes).forEach(([k, v]) => audio.setEnsembleVolume(k, v));
  }
  const initEnsStyle = shared?.es || p.ensembleStyle;
  if (initEnsStyle === 'unison' || initEnsStyle === 'symphony') {
    setEnsemblePlayStyleUI(initEnsStyle, { persist: false, announce: false });
  }

  applyScaleHighlights();

  const initEnsemble = Array.isArray(shared?.en) && shared.en.length > 1
    ? shared.en
    : (Array.isArray(p.ensembleInsts) && p.ensembleInsts.length > 1 ? p.ensembleInsts : null);
  if (initEnsemble) {
    ensembleMode = true;
    initEnsemble.forEach(id => audio.prefetchCoreBytes(id, { lowPriority: true }));
    applyEnsembleSelection(initEnsemble, { primaryInst: BOOT_INST, keepMode: true, persist: false, announce: false }).catch(() => {});
  } else {
    if (p.ensembleMode) ensembleMode = true;
    audio.setEnsembleInstruments([BOOT_INST], { primaryInst: BOOT_INST });
    waterfall.setState({ currentInst: BOOT_INST });
    playback.setEnsembleInstruments([BOOT_INST], { primaryInst: BOOT_INST });
    if (!hudCollapsed) {
      const hasPiano = BOOT_INST === 'piano';
      const isDrumSolo = BOOT_INST === 'drums';
      drumHud?.classList.toggle('hidden', !isDrumSolo);
      lyreHud.classList.toggle('hidden', hasPiano || isDrumSolo);
      pianoHudWrap.classList.toggle('hidden', !hasPiano);
      $('waterfallWrap').classList.toggle('hidden', !waterfallEnabled || isDrumSolo);
    }
    $('hudBottom')?.classList.toggle('is-lyre-mode', BOOT_INST !== 'piano' && BOOT_INST !== 'drums');
    syncInstrumentControls();
    renderEnsembleUI();
  }
  if (shared?.d && BUILTIN_MIDIS[shared.d]) {
    playBuiltinPiece(shared.d, { autoPlay: false }).catch(() => {});
  }

  // Gentle low-priority background prewarmer (desktop & non-SaveData):
  // quietly warms remaining instrument GLBs & 5-anchor audio bytes after boot so switching is near-instant!
  const saveData = !!navigator.connection?.saveData;
  const isSlowNet = /^(?:slow-2g|2g)$/i.test(navigator.connection?.effectiveType || '');
  if (!saveData && !isSlowNet && window.innerWidth > 820) {
    const runBg = (fn) => {
      if (typeof globalThis.scheduler?.postTask === 'function') {
        return globalThis.scheduler.postTask(fn, { priority: 'background', signal: pageAbort.signal }).catch(() => {});
      }
      return new Promise(resolve => setTimeout(() => {
        if (!pageAbort.signal.aborted && !isPageClosing) fn();
        resolve();
      }, 60));
    };
    const otherInsts = listInstruments().map(d => d.id).filter(id => id !== BOOT_INST);
    setTimeout(async () => {
      for (const id of otherInsts) {
        if (isPageClosing || pageAbort.signal.aborted) return;
        await runBg(() => {
          if (isPageClosing || loadingPieceKey) return;
          audio.prefetchCoreBytes(id, { lowPriority: true });
          if (typeof stage?.prefetchInstrument === 'function') stage.prefetchInstrument(id);
          else stage.ensureModelLoaded(id);
        });
        await new Promise(r => setTimeout(r, 420));
      }
    }, 2200);
  }
})();

const OFFLINE_CACHE_NAME = 'quyin-workshop-v07.21';
let swRegistrationRef = null;
let offlineCacheRunning = false;
let offlineAllCached = false;
let offlineSwWatchdog = null;
let offlineSwResponded = false;

function buildOfflineAssetUrls() {
  const urls = new Set();
  listInstruments().forEach(def => {
    if (def.modelUrl) urls.add(def.modelUrl);
    const base = def.samples?.baseUrl || `./assets/samples/${def.id}/`;
    const core = def.samples?.core;
    if (base && Array.isArray(core)) {
      core.forEach(m => urls.add(`${base}${m}.mp3`));
    }
  });
  Object.values(VENUE_SPECS || {}).forEach(spec => {
    if (spec?.glbUrl) urls.add(spec.glbUrl);
  });
  Object.values(BUILTIN_MIDIS || {}).forEach(item => {
    if (item?.url) urls.add(item.url);
  });
  return [...urls];
}

function updateOfflineCacheButtonUI({ running = false, done = 0, total = 0, cached = 0, failed = 0, allCached = false } = {}) {
  const btn = $('btnOfflineCacheAll');
  const lbl = $('offlineCacheLabel');
  if (!btn || !lbl) return;
  offlineCacheRunning = running;
  btn.disabled = running;
  if (running) {
    btn.classList.remove('is-cached');
    btn.dataset.ico = 'loader';
    lbl.textContent = total > 0 ? `离线预存全模型 ${done}/${total}` : '正在预存全部模型...';
    return;
  }
  if (allCached || (total > 0 && failed === 0 && cached >= total)) {
    offlineAllCached = true;
    btn.classList.add('is-cached');
    btn.dataset.ico = 'check';
    lbl.textContent = total > 0 ? `全模型已离线缓存 (${cached}/${total})` : '全模型已离线缓存';
  } else if (total > 0 && done > 0) {
    offlineAllCached = false;
    btn.classList.remove('is-cached');
    btn.dataset.ico = 'download';
    lbl.textContent = `离线预存 (${cached}/${total} · 点此补全)`;
  } else {
    offlineAllCached = false;
    btn.classList.remove('is-cached');
    btn.dataset.ico = 'download';
    lbl.textContent = '离线预存全部模型（手机秒开）';
  }
}

async function runDirectCacheAllFallback() {
  if (!('caches' in window)) {
    updateOfflineCacheButtonUI({ running: false });
    setStatusText('当前环境暂不支持离线 Cache API');
    return;
  }
  const urls = buildOfflineAssetUrls();
  const total = urls.length;
  let done = 0;
  let cached = 0;
  let failed = 0;
  updateOfflineCacheButtonUI({ running: true, done: 0, total });
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const queue = [...urls];
    const worker = async () => {
      while (queue.length > 0 && !isPageClosing) {
        const url = queue.shift();
        try {
          const hit = await cache.match(url);
          if (hit) {
            cached++;
          } else {
            const resp = await fetch(url, { signal: pageAbort.signal });
            if (resp && resp.ok) {
              await cache.put(url, resp.clone());
              cached++;
            } else {
              failed++;
            }
          }
        } catch {
          failed++;
        }
        done++;
        updateOfflineCacheButtonUI({ running: true, done, total, cached, failed });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    updateOfflineCacheButtonUI({ running: false, done, total, cached, failed, allCached: failed === 0 && cached >= total });
    setStatusText(failed === 0
      ? `全模型离线缓存完成 (${cached}/${total}) · 下次手机打开 0ms 秒开！`
      : `离线预存完成：已缓存 ${cached}/${total}（${failed} 项待重试）`);
  } catch {
    updateOfflineCacheButtonUI({ running: false, done, total, cached, failed });
  }
}

function handleSwCacheMessage(d) {
  if (!d || typeof d !== 'object') return;
  if (d.type === 'CACHE_ALL_PROGRESS') {
    offlineSwResponded = true;
    if (offlineSwWatchdog) { clearTimeout(offlineSwWatchdog); offlineSwWatchdog = null; }
    updateOfflineCacheButtonUI({ running: true, done: d.done || 0, total: d.total || 0, cached: d.cached || 0, failed: d.failed || 0 });
  } else if (d.type === 'CACHE_ALL_DONE') {
    offlineSwResponded = true;
    if (offlineSwWatchdog) { clearTimeout(offlineSwWatchdog); offlineSwWatchdog = null; }
    const total = d.total || 0;
    const cached = d.cached || 0;
    const failed = d.failed || 0;
    const allCached = typeof d.complete === 'boolean' ? d.complete : (failed === 0 && total > 0 && cached >= total);
    updateOfflineCacheButtonUI({ running: false, done: d.done || total, total, cached, failed, allCached });
    setStatusText(failed === 0
      ? `全模型离线缓存完成 (${cached}/${total}) · 下次手机打开 0ms 秒开！`
      : `离线预存完成：已缓存 ${cached}/${total}（${failed} 项待重试）`);
  } else if (d.type === 'CACHE_STATUS' || d.type === 'CACHE_ALL_STATUS') {
    const total = d.total || 0;
    const cached = d.cached || 0;
    if (d.inProgress) {
      updateOfflineCacheButtonUI({ running: true, done: cached, total, cached, failed: 0 });
      return;
    }
    const allCached = typeof d.complete === 'boolean'
      ? d.complete
      : (typeof d.allCached === 'boolean' ? d.allCached : (total > 0 && cached >= total));
    if (allCached) {
      updateOfflineCacheButtonUI({ running: false, done: total, total, cached, failed: 0, allCached: true });
    }
  }
}

function postToServiceWorker(sw, msg) {
  if (!sw) return false;
  try {
    if (typeof MessageChannel === 'function') {
      const ch = new MessageChannel();
      ch.port1.onmessage = (ev) => {
        handleSwCacheMessage(ev.data);
        if (ev.data?.type === 'CACHE_ALL_DONE' || ev.data?.type === 'CACHE_STATUS') {
          try { ch.port1.close(); } catch {}
        }
      };
      sw.postMessage(msg, [ch.port2]);
      return true;
    }
    sw.postMessage(msg);
    return true;
  } catch {
    return false;
  }
}

async function queryOfflineCacheStatus() {
  const sw = navigator.serviceWorker?.controller || swRegistrationRef?.active;
  if (sw && postToServiceWorker(sw, { type: 'GET_CACHE_STATUS' })) {
    return;
  }
  if (!('caches' in window)) return;
  try {
    const urls = buildOfflineAssetUrls();
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    let cached = 0;
    for (const u of urls) {
      if (await cache.match(u)) cached++;
    }
    if (cached >= urls.length && urls.length > 0) {
      updateOfflineCacheButtonUI({ running: false, done: urls.length, total: urls.length, cached, failed: 0, allCached: true });
    }
  } catch {}
}

$('btnOfflineCacheAll')?.addEventListener('click', () => {
  if (offlineCacheRunning) return;
  const sw = navigator.serviceWorker?.controller || swRegistrationRef?.active;
  if (sw) {
    offlineSwResponded = false;
    updateOfflineCacheButtonUI({ running: true, done: 0, total: 0 });
    setStatusText('正在后台预存全部 8 件乐器 3D 模型、6 座音乐厅、核心实录音色与 21 首曲库...');
    if (offlineSwWatchdog) clearTimeout(offlineSwWatchdog);
    offlineSwWatchdog = setTimeout(() => {
      offlineSwWatchdog = null;
      if (offlineCacheRunning && !offlineSwResponded) runDirectCacheAllFallback();
    }, 3500);
    if (postToServiceWorker(sw, { type: 'CACHE_ALL_ASSETS' })) return;
    if (offlineSwWatchdog) { clearTimeout(offlineSwWatchdog); offlineSwWatchdog = null; }
  }
  runDirectCacheAllFallback();
});

// Progressive enhancement fallback for <dialog closedby="any"> on browsers without native support (e.g. Safari)
if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
  const isOutsideDialog = (e, dlg) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dlg.addEventListener('pointerdown', (e) => { pressedOutside = isOutsideDialog(e, dlg); }, { signal: pageAbort.signal });
    dlg.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutsideDialog(e, dlg)) dlg.close();
      pressedOutside = false;
    }, { signal: pageAbort.signal });
  }
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    handleSwCacheMessage(event.data);
  }, { signal: pageAbort.signal });

  window.addEventListener('load', () => {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded || isPageClosing) return;
      reloaded = true;
      let recentlyReloaded = false;
      try {
        const lastTs = parseInt(sessionStorage.getItem('quyin_sw_reload_ts') || '0', 10);
        recentlyReloaded = Number.isFinite(lastTs) && (Date.now() - lastTs) < 12000;
      } catch {}
      if (!recentlyReloaded && !playback.isPlaying && !audio.isRecording && !videoRecorder.isRecording) {
        try { sessionStorage.setItem('quyin_sw_reload_ts', String(Date.now())); } catch {}
        setStatusText('检测到新版本 3D 乐器与音色，正在静默刷新激活...');
        setTimeout(() => { if (!isPageClosing) location.reload(); }, 350);
      } else {
        setStatusText('新版本资源已缓存就绪，下次刷新页面后自动生效');
      }
    }, { signal: pageAbort.signal });

    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      swRegistrationRef = reg;
      const nudgeWaiting = (sw) => {
        try { sw?.postMessage({ type: 'SKIP_WAITING' }); } catch {}
      };
      if (reg.waiting) nudgeWaiting(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            nudgeWaiting(installing);
          }
        });
      });
      reg.update().catch(() => {});
      setTimeout(() => { if (!isPageClosing) queryOfflineCacheStatus(); }, 900);
    }).catch(() => {});
  }, { once: true });
}

// ============================================================
// 9. MAIN REAL-TIME VISUAL RENDER LOOP & CLEAN LIFECYCLE
// ============================================================
const clock = new THREE.Clock();
let uiSyncAccum = 0;
const looperProgressEl = $('looperProgress');
let lastLooperProgressStr = '';
let lastRenderActivityAt = performance.now();
let idleStageAccum = 0;

const markStageActive = () => { lastRenderActivityAt = performance.now(); };
window.addEventListener('pointerdown', markStageActive, { signal: pageAbort.signal, passive: true });
window.addEventListener('pointermove', (e) => { if (e.buttons > 0) markStageActive(); }, { signal: pageAbort.signal, passive: true });
window.addEventListener('wheel', markStageActive, { signal: pageAbort.signal, passive: true });
window.addEventListener('keydown', markStageActive, { signal: pageAbort.signal, passive: true });

function animate() {
  if (isPageClosing || isBackgroundPaused) { rafId = null; return; }
  rafId = requestAnimationFrame(animate);
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.elapsedTime;

  if (playback.isPlaying) {
    uiSyncAccum += dt;
    if (uiSyncAccum >= 0.08) {
      uiSyncAccum = 0;
      updateTransportUI();
    }
    if (scoreVisible) scoreRenderer.updatePlayhead(playback.playheadMs);
  }

  if (looperProgressEl) {
    const ratio = looper.isPlaying ? looper.getProgressRatio() : 0;
    const tf = `scaleX(${ratio.toFixed(4)})`;
    if (tf !== lastLooperProgressStr) {
      lastLooperProgressStr = tf;
      looperProgressEl.style.transform = tf;
    }
  }

  if (readoutDirty) flushActiveReadout(false);

  const spec = audio.getSpectrumData();
  const energy = audio.getAudioEnergy(spec);
  if (energy >= 0.004 || audio.activeVoices.length > 0) lastRenderActivityAt = performance.now();
  waterfall.draw(spec, playback, energy);

  const isIdle = !playback.isPlaying
    && !looper.isPlaying
    && !arranger.isRunning
    && !videoRecorder.isRecording
    && !stage.camTweening
    && !stage._transformAnimating
    && !stage._orbiting
    && !stage.directorMode
    && !stage.controls?.autoRotate
    && energy < 0.004
    && audio.activeVoices.length === 0
    && (performance.now() - lastRenderActivityAt > 2400);

  if (isIdle) {
    idleStageAccum += dt;
    if (idleStageAccum >= 0.033) {
      stage.update(idleStageAccum, t, energy, { isIdle: true });
      idleStageAccum = 0;
    }
  } else {
    idleStageAccum = 0;
    stage.update(dt, t, energy, { isIdle: false });
  }
  videoRecorder.renderCompositorFrame();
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

$('stageMain').addEventListener('contentvisibilityautostatechange', (event) => {
  if (event.skipped) pauseLoop();
  else resumeLoop();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pauseLoop();
    releaseUserHeldInputs();
    if (!playback.isPlaying) { releaseAllVisualNotes(); setSustain(false); }
  } else {
    resumeLoop();
  }
}, { signal: pageAbort.signal });

animate();

let lastMobileDrawer = window.innerWidth <= 820;
window.addEventListener('resize', () => {
  if (isPageClosing || window.innerWidth <= 0 || window.innerHeight <= 0) return;
  stage.resize();
  waterfall.resize();
  requestAnimationFrame(() => waterfall.syncMetrics());
  const nowMobile = window.innerWidth <= 820;
  if (nowMobile !== lastMobileDrawer) {
    lastMobileDrawer = nowMobile;
    if (nowMobile && drawerOpen) setDrawerOpen(false);
    else if (!nowMobile) $('drawerScrim')?.classList.add('hidden');
  } else if (!nowMobile) {
    $('drawerScrim')?.classList.add('hidden');
  }
  syncStageHudMetrics();
}, { signal: pageAbort.signal });

// Read-only runtime diagnostics hook for automated QA & performance verification
window.getQuYinWorkshopStats = () => ({
  ...stage.getPerfStats(),
  inst: currentInst,
  ensembleMode,
  ensembleInsts: [...ensembleInsts],
  ensembleStyle: ensemblePlayStyle,
  ensembleRoles: playback.getEnsembleRoles(),
  activeVoices: audio.activeVoices.length,
  volume: audio.masterVolume,
  muted: audio.isMuted,
  sustainOn: audio.sustainOn,
  sustainLocked,
  kbdLayout,
  tourVisible: stage.tourVisible,
  tourCardOpen: !!($('tourCard') && !$('tourCard').classList.contains('hidden')),
  offlineAllCached,
  showFull88Keys,
  userMidiCount: userMidis.length,
  userAudioCount: getAudioUserLibraryItems().length,
  activePieceKey: playback.activeKey || null,
  monoPlan: playback.getMonophonicPlanSummary()
});

window.addEventListener('blur', () => {
  if (isPageClosing) return;
  releaseUserHeldInputs();
  if (!playback.isPlaying) { releaseAllVisualNotes(); setSustain(false); }
}, { signal: pageAbort.signal });

function cleanupOnClose() {
  if (isPageClosing) return;
  flushSavedPrefs();
  isPageClosing = true;
  try { pageAbort.abort(); } catch {}
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  try {
    if (midiAccessRef) {
      midiAccessRef.onstatechange = null;
      midiAccessRef.inputs.forEach(inp => { inp.onmidimessage = null; });
    }
  } catch {}
  earTrainer.dispose();
  arranger.dispose();
  tuner.dispose();
  studio?.dispose?.();
  playback.dispose();
  looper.dispose();
  videoRecorder.dispose();
  waterfall.dispose();
  audio.dispose();
  stage.dispose();
}

window.addEventListener('pagehide', cleanupOnClose);
window.addEventListener('beforeunload', cleanupOnClose);
