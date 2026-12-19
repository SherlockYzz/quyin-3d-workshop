/**
 * Global Keyboard Shortcuts, Chromatic/Jianpu/Drums Playing Keys & Web MIDI Hardware Input.
 * Extracted from app.js with deterministic Web MIDI listener teardown on page unload.
 */

import {
  BLACK_SEMIS,
  CODE_TO_CHROMATIC_MIDI,
  CODE_TO_WHITE_MIDI,
  DRUM_CODE_TO_MIDI,
  HAS_SHARP,
  NOTE_NAMES
} from '../constants.js';
import { listInstruments } from '../instruments/registry.js';

const POPOVER_IDS = ['volumePopover', 'venuePopover', 'camPopover', 'studioPopover'];

export function createInputBindings({
  $,
  signal,
  audio,
  stage,
  playback,
  scoreRenderer,
  camOrder,
  activeCodeToMidi,
  activeHardwareMidiMap,
  fmtTime,
  setStatusText,
  isPageClosing,
  getGuideDialog,
  getScoreVisible,
  setScoreVisible,
  toggleScorePanel,
  getDrawerOpen,
  setDrawerOpen,
  getKbdLayout,
  getOctaveShift,
  setOctaveShift,
  getSustainLocked,
  setSustainHeldByKey,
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
}) {
  let midiAccessRef = null;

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

  function init() {
    window.addEventListener('keydown', e => {
      if (document.querySelector('.qy-dialog[open]')) return;
      const guideDialog = getGuideDialog();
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
        if (getScoreVisible()) {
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
      const focused = document.activeElement;
      const tag = focused?.tagName;
      const keyMap = getKbdLayout() === 'chromatic' ? CODE_TO_CHROMATIC_MIDI : CODE_TO_WHITE_MIDI;
      // A volume/FX slider keeps focus after dragging. Let playing keys through
      // while leaving arrows and other native slider controls alone.
      if (tag === 'INPUT' && (focused.type !== 'range' || keyMap[e.code] === undefined)) return;
      if (tag === 'SELECT' || tag === 'TEXTAREA' || focused?.isContentEditable) return;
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
        setSustainHeldByKey(true);
        setSustain(true);
        return;
      }
      if (e.code === 'Backslash') {
        e.preventDefault();
        toggleSustainLock({ announce: true });
        return;
      }
      if (e.code === 'BracketLeft') { e.preventDefault(); setOctaveShift(getOctaveShift() - 1); return; }
      if (e.code === 'BracketRight') { e.preventDefault(); setOctaveShift(getOctaveShift() + 1); return; }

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
          const cur = camOrder.indexOf(stage.currentCamPreset);
          applyCameraPresetUI(camOrder[(cur + (e.code === 'ArrowRight' ? 1 : -1) + camOrder.length) % camOrder.length]);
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
        setDrawerOpen(!getDrawerOpen());
        setStatusText(getDrawerOpen() ? '控制台已展开 (L)' : '控制台已收起 (L)');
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

      const base = keyMap[e.code];
      if (base !== undefined && !activeCodeToMidi.has(e.code)) {
        let rawMidi = base + getOctaveShift() * 12;
        if (!isDrumsHudMode() && e.shiftKey && !BLACK_SEMIS.has(base % 12) && HAS_SHARP.has(base % 12)) {
          rawMidi += 1;
        }
        const soundedMidi = triggerNoteOn(rawMidi, 0.88, true);
        activeCodeToMidi.set(e.code, soundedMidi);
      }
    }, { signal });

    window.addEventListener('keyup', e => {
      if (e.code === 'Backquote') {
        setSustainHeldByKey(false);
        if (!getSustainLocked()) setSustain(false);
        return;
      }
      if (activeCodeToMidi.has(e.code)) {
        const midi = activeCodeToMidi.get(e.code);
        activeCodeToMidi.delete(e.code);
        triggerNoteOff(midi);
      }
    }, { signal });

    if (navigator.requestMIDIAccess) {
      navigator.requestMIDIAccess().then(acc => {
        if (isPageClosing()) return;
        midiAccessRef = acc;
        const bind = () => {
          if (isPageClosing()) return;
          let c = 0;
          acc.inputs.forEach(inp => {
            c++;
            inp.onmidimessage = m => {
              if (isPageClosing()) return;
              const [st, d1, d2] = m.data;
              const cmd = st & 0xf0;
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
              } else if (cmd === 0xb0 && d1 === 64) {
                setSustain(d2 >= 64,{value:d2});
              } else if (cmd === 0xb0 && d1 === 66) {
                setSostenuto(d2 >= 64);
              } else if (cmd === 0xb0 && d1 === 67) {
                setUnaCorda(d2 >= 64);
              } else if (cmd === 0xb0 && d1 === 1) {
                audio.setVibratoScale((d2 / 127) * 2.0);
              } else if (cmd === 0xe0) {
                const bend14 = ((d2 << 7) | d1) - 8192;
                audio.setPitchBend((bend14 / 8192) * 200);
              }
            };
          });
          const badge = $('midiBadge');
          if (badge) {
            badge.classList.toggle('online', c > 0);
            badge.textContent = c ? `MIDI: ${c}台` : 'MIDI: 待连';
          }
        };
        bind();
        acc.onstatechange = bind;
      }).catch(() => {});
    }
  }

  function dispose() {
    try {
      if (midiAccessRef) {
        midiAccessRef.onstatechange = null;
        midiAccessRef.inputs.forEach(inp => { inp.onmidimessage = null; });
        midiAccessRef = null;
      }
    } catch {}
  }

  return {
    init,
    closeAnyOpenPopover,
    dispose
  };
}
