/**
 * QuYin 3D Instrument Workshop (v3) — Clean Modular Coordinator:
 * Orchestrates Plugin Instrument Registry, Web Audio Engine, Lookahead MIDI Clock,
 * Virtual-Window Score Renderer, 2D Waterfall, Zero-Remesh 3D Stage, WebM/WAV/MIDI Recorders,
 * Multi-Track Looper, Expressive Techniques, URL Preset Sharing & PWA Lifecycle.
 */

import * as THREE from 'three';
import {
  DRUM_PADS,
  ENSEMBLE_PLAY_STYLES,
  ENSEMBLE_PRESETS,
  GUZHENG_TUNINGS,
  NOTE_NAMES,
  VELOCITY_CURVES,
  midiToName,
  quantizeMidiToScale
} from './constants.js';
import { getInstrument, hasInstrument, listInstruments } from './instruments/registry.js';
import { DIZI_FINGERING_MODES, getDiziFingeringInfo } from './instruments/defs.js';
import { ConcertAudioEngine } from './audio/audio-engine.js';
import { AutoArrangerEngine } from './audio/arranger.js';
import { MicPitchTuner } from './audio/pitch-tuner.js';
import { MultiTrackLooper } from './audio/recorders.js';
import { detectChord } from './midi/smf-parser.js';
import { BUILTIN_MIDIS } from './midi/repertoire.js';
import { MidiPlaybackClock } from './midi/playback-clock.js';
import { ConcertStage3D } from './stage/stage-3d.js';
import { normalizeVenueKey, VENUE_SPECS } from './stage/stage-venues.js';
import { ScoreRenderer } from './ui/score-renderer.js';
import { WaterfallVisualizer } from './ui/waterfall.js';
import { TrackMixerUI } from './ui/track-mixer.js';
import { EarTrainerUI } from './ui/ear-trainer.js';
import { createStudioController } from './ui/studio-modals.js';
import { createKeyboardDock } from './ui/keyboard-dock.js';
import { createImportController } from './ui/import-controller.js';
import { createOfflinePwaController } from './ui/offline-pwa.js';
import {
  PLAY_MODE_CYCLE,
  PLAY_MODE_LABELS,
  computeParsedDurationMs,
  createRepertoirePanel,
  toUserMidiKey
} from './ui/repertoire-panel.js';
import { createCaptureShareController } from './ui/capture-share.js';
import { createInputBindings } from './ui/input-bindings.js';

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
import {initWorkbench} from './ui/workbench.js';
import {rememberPractice} from './ui/concert.js';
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

// Warm exactly the saved/shared selection before WebGL initialization.
for (const url of [getInstrument(BOOT_INST).modelUrl, VENUE_SPECS[BOOT_THEME].glbUrl]) {
  const hint = document.createElement('link');
  hint.rel = 'preload';
  hint.as = 'fetch';
  hint.crossOrigin = 'anonymous';
  hint.href = url;
  document.head.appendChild(hint);
}

let currentInst = BOOT_INST;
let ensembleMode = false;
let ensembleInsts = [BOOT_INST];
let ensemblePlayStyle = 'symphony';
let octaveShift = 0;         // -2 .. +2 octaves
let kbdLayout = INITIAL_PREFS.kbdLayout === 'jianpu' ? 'jianpu' : 'chromatic'; // 'chromatic' (white+black direct) | 'jianpu' (21-key)
let playMode = ['single', 'sequence', 'repeat'].includes(INITIAL_PREFS.playMode) ? INITIAL_PREFS.playMode : 'single';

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

// Warm the initial instrument, including playable piano anchors before the first gesture.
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
    pauseLoop();
    releaseUserHeldInputs();
    playback.pause();
    setStatusText('3D 舞台暂时中断，正在等待图形设备恢复…');
  },
  onContextRestored: () => {
    if (!document.hidden) resumeLoop();
    setStatusText('3D 舞台已恢复，可继续演奏');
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

function setSustain(on, { syncLock = false, value = 0 } = {}) {
  const active = !!on;
  if (!active) {
    sustainLocked = false;
    sustainHeldByKey = false;
  } else if (syncLock) {
    sustainLocked = true;
  }
  audio.setSustain(active,null,value);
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
    const logged=rememberPractice(summary,playback);
    const banner = $('practiceBanner');
    const prompt = $('practicePrompt');
    const comboEl = $('practiceCombo');
    const btnHard = $('btnLoopHardest');
    if (!banner || !prompt || !comboEl) return;
    const grade = summary.accuracy >= 95 ? 'S' : (summary.accuracy >= 85 ? 'A' : (summary.accuracy >= 70 ? 'B' : 'C'));
    banner.classList.remove('hidden');
    prompt.textContent = `练习完成 (${grade}级) · 命中率 ${summary.accuracy}% · 最高连击 ${summary.maxCombo}`;
    comboEl.textContent = '错漏 '+summary.misses+(summary.rhythm==null?'':' · 合拍 '+summary.rhythm+'%')+(logged?'':' · 未保存');
    if (btnHard && summary.suggestedLoop) {
      btnHard.classList.remove('hidden');
      btnHard.onclick = () => {
        if(!playback.practice.waitMode){
          $('chkWaitMode').checked=true;
          $('chkWaitMode').dispatchEvent(new Event('change'));
        }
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
    playback.setTrackConfig(trackIndex, patch);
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

const waterfall = new WaterfallVisualizer($('waterfallWrap'), $('waterfallCanvas'), {
  pianoHudEl: pianoHud,
  pianoHudWrapEl: pianoHudWrap,
  midiToKeyRatio
});

function syncStageHudMetrics() {
  const bottomPx = $('hudBottom')?.offsetHeight || 0;
  const scorePx = scoreVisible ? ($('scorePanel')?.offsetHeight || 0) : 0;
  if (bottomPx > 0) document.documentElement.style.setProperty('--hud-bottom-h', `${bottomPx}px`);
  stage.setHudMetrics({ collapsed: hudCollapsed, bottomPx, scorePx });
}

const keyboardDock = createKeyboardDock({
  $,
  signal: pageAbort.signal,
  audio,
  waterfall,
  getArranger: () => arranger,
  lyreHud,
  pianoHud,
  pianoHudWrap,
  drumHud,
  pianoDomByMidi,
  lyreDomByMidi,
  drumDomByMidi,
  midiToKeyRatio,
  pointerActiveNotes,
  activePadTimers,
  activeDisplayNotes,
  getOctaveShift: () => octaveShift,
  getKbdLayout: () => kbdLayout,
  getShowFull88Keys: () => showFull88Keys,
  isPianoHudMode,
  getActiveScale: () => activeScale,
  getScaleLock: () => scaleLock,
  getPadArpMode: () => padArpMode,
  isPageClosing: () => isPageClosing,
  triggerNoteOn,
  triggerNoteOff,
  applyVelocityCurve,
  resolveInputMidi,
  releaseAllActivePads,
  syncStageHudMetrics
});
const {
  buildDrumStrip,
  buildLyreStrip,
  buildPianoStrip,
  syncBottom88Class,
  applyScaleHighlights,
  renderChordPads
} = keyboardDock;
keyboardDock.init();

// ============================================================
// 5. REPERTOIRE, TRANSPORT, SCORE & PRACTICE UI
// ============================================================
const repertoirePanel = createRepertoirePanel({
  $,
  signal: pageAbort.signal,
  audio,
  stage,
  playback,
  scoreRenderer,
  trackMixer,
  fmtTime,
  syncSliderVisual,
  downloadBlob,
  setStatusText,
  setMidiKeyClass,
  isPageClosing: () => isPageClosing,
  getCurrentInst: () => currentInst,
  getEnsembleInsts: () => ensembleInsts,
  getEnsembleMode: () => ensembleMode,
  getEnsemblePlayStyle: () => ensemblePlayStyle,
  isEnsembleActive,
  isPianoHudMode,
  isDrumsHudMode,
  getPlayMode: () => playMode,
  getShowFull88Keys: () => showFull88Keys,
  enableFull88Keys: () => {
    showFull88Keys = true;
    $('btnKeyRange')?.setAttribute('aria-pressed', 'true');
    if ($('btnKeyRange')) $('btnKeyRange').textContent = '36键';
    buildPianoStrip();
  },
  isDrawerOpen: () => drawerOpen,
  setDrawerOpen,
  getStudio: () => studio,
  getLastScoreMeta: () => lastScoreMeta,
  setLastScoreMeta: (m) => { lastScoreMeta = m; },
  switchSpace,
  switchInstrument,
  applyEnsembleSelection,
  renderEnsembleUI,
  rebuildScorePieceSelect,
  updateScoreMetaUI,
  setScoreVisible
});
const {
  getAudioUserLibraryItems,
  isValidPieceKey,
  renderRepertoireFilters,
  renderDemoList,
  refreshUserMidis,
  refreshUserLibrary,
  playByKey,
  playBuiltinPiece,
  startMidiPerformance,
  updatePracticeBanner,
  updateLoopButtons,
  syncPlayModeUI,
  getNavigableTrackKeys,
  getVisibleRepertoireKeys,
  playAdjacentPiece,
  updateTransportUI
} = repertoirePanel;
repertoirePanel.init();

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
  const savedUserMidis = repertoirePanel.getUserMidis();
  if (savedUserMidis.length > 0) {
    const localGrp = document.createElement('optgroup');
    localGrp.label = '我的导入（本地）';
    savedUserMidis.forEach(item => {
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
  let decodeTimer;
  const cancelDecode = () => clearTimeout(decodeTimer);
  const warmVenueIntent = () => {
    if (isPageClosing || !b.dataset.theme || navigator.connection?.saveData) return;
    stage.prefetchVenue(b.dataset.theme);
    cancelDecode();
    if (stage.isMobile || !stage.venue.isActiveVenueLoaded()) return;
    decodeTimer = setTimeout(() => {
      if (!isPageClosing && !stage.isMobile && !document.hidden && b.matches(':hover, :focus-visible')) {
        stage.venue.ensureVenueLoaded(b.dataset.theme);
      }
    }, 120);
  };
  b.addEventListener('pointerenter', warmVenueIntent, { passive: true });
  b.addEventListener('touchstart', warmVenueIntent, { passive: true });
  b.addEventListener('focus', warmVenueIntent);
  b.addEventListener('pointerleave', cancelDecode);
  b.addEventListener('blur', cancelDecode);
  b.addEventListener('click', () => {
    cancelDecode();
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
  if(next && !stage.directorMode) {setStatusText('系统已减少动态效果，自动运镜未开启');return;}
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

// Composite 3D Stage Video Recorder, WAV Recorder, Looper UI, MIDI Export & URL Preset Sharing
let studio = null;
const captureShare = createCaptureShareController({
  $,
  signal: pageAbort.signal,
  audio,
  stage,
  playback,
  looper,
  sessionMidiEvents,
  fmtTime,
  downloadBlob,
  setStatusText,
  isPageClosing: () => isPageClosing,
  getCurrentInst: () => currentInst,
  getEnsembleInsts: () => ensembleInsts,
  getEnsemblePlayStyle: () => ensemblePlayStyle,
  isEnsembleActive,
  getActiveScale: () => activeScale,
  getStudio: () => studio
});
const { videoRecorder, handleRecordToggle } = captureShare;
captureShare.init();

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
  loadRawSequence: (events, { title, inst, bpm, beatsPerBar, keySig, source }) => {
    return startMidiPerformance(events, title, inst, audio.currentSpace, null, repertoirePanel.nextPlayLoadToken(),
      { bpm, beatsPerBar, keySig, source, songMode: source === 'image_score' ? 'score' : null }, true, null);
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
  setTheme: applyThemeUI,
  setStatus: setStatusText,
  downloadBlob,
  abortSignal: pageAbort.signal
});

$('btnOpenJianpu')?.addEventListener('click', () => studio.openJianpuDialog());
$('btnOpenJianpuImage')?.addEventListener('click', () => studio.openJianpuDialog({ image: true }));
$('btnOpenJianpuImageMenu')?.addEventListener('click', () => {
  try { $('studioPopover')?.hidePopover?.(); } catch {}
  studio.openJianpuDialog({ image: true });
});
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
const importController = createImportController({
  openScoreImage: file => studio.openJianpuDialog({ image:true, file }),
  $,
  signal: pageAbort.signal,
  audio,
  isPageClosing: () => isPageClosing,
  getCurrentInst: () => currentInst,
  toUserMidiKey,
  computeParsedDurationMs,
  refreshUserMidis,
  refreshUserLibrary,
  startMidiPerformance,
  nextPlayLoadToken: () => repertoirePanel.nextPlayLoadToken(),
  setStatusText
});
importController.init();
const disposeWorkbench=initWorkbench({$,stage,audio,playback,panel:repertoirePanel,
  downloadBlob,currentInst:()=>currentInst,source:importController.recent});

function updateVocalMix() {
  const level = Number($('vocalLevel').value);
  const offset = Number($('vocalOffset').value);
  $('vocalLevelLabel').textContent = level + '%';
  $('vocalOffsetLabel').textContent = (offset > 0 ? '+' : '') + offset + ' ms';
  playback.setVocalMix(level / 100, offset);
}
for (const id of ['vocalLevel', 'vocalOffset']) {
  $(id).addEventListener('input', updateVocalMix, { signal: pageAbort.signal });
}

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
const inputBindings = createInputBindings({
  $,
  signal: pageAbort.signal,
  audio,
  stage,
  playback,
  scoreRenderer,
  camOrder: CAM_ORDER,
  activeCodeToMidi,
  activeHardwareMidiMap,
  fmtTime,
  setStatusText,
  isPageClosing: () => isPageClosing,
  getGuideDialog: () => guideDialog,
  getScoreVisible: () => scoreVisible,
  setScoreVisible,
  toggleScorePanel,
  getDrawerOpen: () => drawerOpen,
  setDrawerOpen,
  getKbdLayout: () => kbdLayout,
  getOctaveShift: () => octaveShift,
  setOctaveShift,
  getSustainLocked: () => sustainLocked,
  setSustainHeldByKey: (v) => { sustainHeldByKey = v; },
  setSustain,
  setSostenuto,
  setUnaCorda,
  toggleSustainLock,
  isDrumsHudMode,
  triggerNoteOn,
  triggerNoteOff,
  releaseAllVisualNotes,
  exitTourMode,
  setTourMode,
  toggleAutoOrbit,
  switchInstrument,
  applyMasterVolumeUI,
  applyTransposeUI,
  applyCameraPresetUI,
  togglePlayPauseOrDefaultDemo,
  playAdjacentPiece,
  updateTransportUI,
  toggleMetronome,
  toggleChordPads,
  toggleMuteUI
});
inputBindings.init();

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
  const isSlowNet = /^(?:slow-2g|2g|3g)$/i.test(navigator.connection?.effectiveType || '');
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
          if (isPageClosing || document.hidden || playback.isPlaying || audio.activeVoices.length ||
              audio.isRecording || videoRecorder.isRecording || repertoirePanel.getLoadingPieceKey()) return;
          audio.prefetchCoreBytes(id, { lowPriority: true });
          if (typeof stage?.prefetchInstrument === 'function') stage.prefetchInstrument(id);
          else stage.ensureModelLoaded(id);
        });
        await new Promise(r => setTimeout(r, 420));
      }
    }, 2200);
  }
})();

const offlinePwa = createOfflinePwaController({
  $,
  signal: pageAbort.signal,
  isPageClosing: () => isPageClosing,
  isBusyPlayingOrRecording: () => !!document.querySelector('dialog[open]') || !$('qyJob').classList.contains('hidden') || playback.isPlaying || audio.activeVoices.length > 0 || audio.isRecording || videoRecorder.isRecording,
  setStatusText
});
offlinePwa.init();

// ============================================================
// 9. MAIN REAL-TIME VISUAL RENDER LOOP & CLEAN LIFECYCLE
// ============================================================
const clock = new THREE.Timer();
let uiSyncAccum = 0;
const looperProgressEl = $('looperProgress');
let lastLooperProgressStr = '';
let lastRenderActivityAt = performance.now();
let lastVisualAt = 0;

const markStageActive = () => { lastRenderActivityAt = performance.now(); };
window.addEventListener('pointerdown', markStageActive, { signal: pageAbort.signal, passive: true });
window.addEventListener('pointermove', (e) => { if (e.buttons > 0) markStageActive(); }, { signal: pageAbort.signal, passive: true });
window.addEventListener('wheel', markStageActive, { signal: pageAbort.signal, passive: true });
window.addEventListener('keydown', markStageActive, { signal: pageAbort.signal, passive: true });

function animate() {
  if (isPageClosing || isBackgroundPaused) { rafId = null; return; }
  rafId = requestAnimationFrame(animate);
  const now = performance.now();
  clock.update(now);
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.getElapsed();
  const idleMs = now - lastRenderActivityAt;
  const canIdle = idleMs > 2400 && !playback.isPlaying && !looper.isPlaying
    && !arranger.isRunning && !videoRecorder.isRecording && !audio.metroRunning
    && !audio.activeVoices.length && !stage.camTweening && !stage._transformAnimating
    && !stage._orbiting && !stage.directorMode && !stage.controls?.autoRotate;
  // Gate FFT, canvas and GPU together. Keep listening every frame for immediate
  // wake-up on hardware MIDI, a camera change, hover picking or recording.
  const sinceDraw = now - lastVisualAt;
  const idleInterval = idleMs > 10000 ? (stage.reducedMotion ? 250 : 1000 / 12) : 1000 / 30;
  if (canIdle && !stage._hasPendingHover && sinceDraw + 1 < idleInterval) return;
  lastVisualAt = now;

  if (playback.isPlaying) {
    uiSyncAccum += dt;
    if (uiSyncAccum >= 0.08) {
      uiSyncAccum = 0;
      updateTransportUI();
    }
    if (scoreVisible) scoreRenderer.updatePlayhead(playback.playheadMs);
  }

  if (looperProgressEl && (looper.isPlaying || lastLooperProgressStr !== 'scaleX(0.0000)')) {
    const ratio = looper.isPlaying ? looper.getProgressRatio() : 0;
    const tf = `scaleX(${ratio.toFixed(4)})`;
    if (tf !== lastLooperProgressStr) {
      lastLooperProgressStr = tf;
      looperProgressEl.style.transform = tf;
    }
  }

  if (readoutDirty) flushActiveReadout(false);

  const spec = audio.getSpectrumData();
  const energy = spec ? audio.getAudioEnergy(spec) : 0;
  if (energy >= 0.004 || audio.activeVoices.length > 0) lastRenderActivityAt = now;
  waterfall.draw(spec, playback, energy);
  const isIdle = canIdle && energy < 0.004;
  stage.lowBand=spec?(spec[0]+spec[1]) / 510:0;
  stage.update(isIdle ? sinceDraw / 1000 : dt, t, energy, { isIdle });
  if (videoRecorder.isRecording) videoRecorder.renderCompositorFrame();
}

function resumeLoop() {
  if (isPageClosing || document.hidden || stage.renderer.getContext().isContextLost()) return;
  markStageActive();
  isBackgroundPaused = false;
  clock.reset();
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

function resumeWorkshop() {
  if (audio.audioCtx && audio.audioCtx.state !== 'running') audio.unlock();
  resumeLoop();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pauseLoop();
    releaseUserHeldInputs();
    if (!playback.isPlaying) { releaseAllVisualNotes(); setSustain(false); }
  } else {
    resumeWorkshop();
  }
}, { signal: pageAbort.signal });

animate();

let lastMobileDrawer = window.innerWidth <= 820;
window.addEventListener('resize', () => {
  if (isPageClosing || window.innerWidth <= 0 || window.innerHeight <= 0) return;
  markStageActive();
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
  offlineAllCached: offlinePwa.isAllCached(),
  showFull88Keys,
  userMidiCount: repertoirePanel.getUserMidis().length,
  userAudioCount: getAudioUserLibraryItems().length,
  activePieceKey: playback.activeKey || null,
  quality:stage.quality, director:stage.directorMode, duration:playback.durationMs, timed:!!playback.practice.timed,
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
  inputBindings.dispose();
  disposeWorkbench();
  repertoirePanel.dispose();
  keyboardDock.dispose();
  importController.dispose();
  offlinePwa.dispose();
  earTrainer.dispose();
  arranger.dispose();
  tuner.dispose();
  studio?.dispose?.();
  playback.dispose();
  looper.dispose();
  captureShare.dispose();
  waterfall.dispose();
  audio.dispose();
  stage.dispose();
}

// A page stored in the back/forward cache keeps its JS objects and listeners.
window.addEventListener('pagehide', event => {
  if (!event.persisted) return cleanupOnClose();
  flushSavedPrefs();
  pauseLoop();
  releaseUserHeldInputs();
  audio.stopAllNotes();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) resumeWorkshop();
});
