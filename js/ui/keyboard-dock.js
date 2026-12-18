/**
 * 2D Playable Keyboard Dock, Drum Strip, Lyre Strip & Golden-8 Chord Pads Controller.
 * Extracted from app.js with DocumentFragment DOM batching, scale-set caching,
 * and clean AbortController / timer lifecycle disposal.
 */

import {
  BLACK_SEMIS,
  CHORD_PADS,
  CHROMATIC_MIDI_TO_LABEL,
  DRUM_PADS,
  LYRE_ROWS,
  MIDI_TO_LABEL,
  NOTE_NAMES,
  SCALES,
  SOLFEGE,
  midiToName
} from '../constants.js';

export function transposeChordLabel(baseLabel, semi) {
  const m = baseLabel.match(/^([A-G]#?)(.*)$/);
  if (!m) return baseLabel;
  const idx = NOTE_NAMES.indexOf(m[1]);
  return idx < 0 ? baseLabel : `${NOTE_NAMES[(idx + semi + 12) % 12]}${m[2]}`;
}

// Include soft attacks at the top and leave room for accents below center.
export function touchVelocity(e, el, drum = false) {
  if (e.pointerType === 'pen' && e.pressure > 0) return .16 + .84 * e.pressure;
  const rect = el.getBoundingClientRect();
  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
  return drum ? .28 + .72 * y * (2 - y) : .22 + .78 * y * (1.4 - .4 * y);
}

export function createKeyboardDock({
  $,
  signal,
  audio,
  waterfall,
  getArranger,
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
  getOctaveShift,
  getKbdLayout,
  getShowFull88Keys,
  isPianoHudMode,
  getActiveScale,
  getScaleLock,
  getPadArpMode,
  isPageClosing,
  triggerNoteOn,
  triggerNoteOff,
  applyVelocityCurve,
  resolveInputMidi,
  releaseAllActivePads,
  syncStageHudMetrics
}) {
  let pianoResizeSyncTimer = null;
  let cachedScaleKey = null;
  let cachedScalePcSet = null;
  const arrangerPadPointers = new Set();

  function buildDrumStrip() {
    if (!drumHud) return;
    drumHud.innerHTML = '';
    drumDomByMidi.clear();
    const frag = document.createDocumentFragment();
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
        const sounded = triggerNoteOn(pad.midi, touchVelocity(e, btn, true), true);
        setTimeout(() => triggerNoteOff(sounded), 140);
      });
      drumDomByMidi.set(pad.midi, btn);
      frag.appendChild(btn);
    });
    drumHud.appendChild(frag);
  }

  function bind2DKeyPointer(el, midi) {
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.pointerType === 'mouse') e.preventDefault();
      e.stopPropagation();
      if (e.pointerType !== 'mouse') {
        try { if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId); } catch {}
      }
      audio.unlock();
      const vel = touchVelocity(e, el);
      const targetMidi = midi + getOctaveShift() * 12;
      const soundedMidi = triggerNoteOn(targetMidi, vel, true);
      pointerActiveNotes.set(e.pointerId, { midi: soundedMidi, rawMidi: targetMidi, el, vel });
    });

    el.addEventListener('pointerenter', e => {
      if (e.pointerType !== 'mouse' || !pointerActiveNotes.has(e.pointerId)) return;
      const targetMidi = midi + getOctaveShift() * 12;
      const prev = pointerActiveNotes.get(e.pointerId);
      if (prev.rawMidi === targetMidi) return;
      const nextSounded = resolveInputMidi(targetMidi, true);
      if (prev.midi === nextSounded) {
        pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: targetMidi, el });
        return;
      }
      const vel = touchVelocity(e, el);
      pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: targetMidi, el, vel });
      triggerNoteOff(prev.midi);
      triggerNoteOn(targetMidi, vel, true);
    });
  }

  function handle2DContainerGlissando(e) {
    const prev = pointerActiveNotes.get(e.pointerId);
    if (!prev) return;
    const target = e.pointerType === 'mouse' ? e.target : document.elementFromPoint(e.clientX, e.clientY);
    const hitEl = target?.closest?.('.g-key, .pw, .pb');
    if (!hitEl || hitEl.dataset.midi === undefined) return;
    const baseMidi = parseInt(hitEl.dataset.midi, 10);
    if (Number.isNaN(baseMidi)) return;
    const nextMidi = baseMidi + getOctaveShift() * 12;
    if (prev.rawMidi === nextMidi) {
      if (!audio.hasExpressiveVoice(prev.midi)) return;
      const vel = touchVelocity(e, hitEl);
      if (Math.abs(vel - (prev.vel ?? -1)) >= .012) {
        prev.vel = vel;
        audio.setNoteExpression(prev.midi, applyVelocityCurve(vel));
      }
      return;
    }
    if (e.pointerType === 'mouse') return; // pointerenter already changes keys
    const nextSounded = resolveInputMidi(nextMidi, true);
    if (prev.midi === nextSounded) {
      pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: nextMidi, el: hitEl });
      return;
    }
    const vel = touchVelocity(e, hitEl);
    pointerActiveNotes.set(e.pointerId, { midi: nextSounded, rawMidi: nextMidi, el: hitEl, vel });
    triggerNoteOff(prev.midi);
    triggerNoteOn(nextMidi, vel, true);
  }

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

  function applyScaleHighlights() {
    const activeScale = getActiveScale();
    if (activeScale !== cachedScaleKey) {
      cachedScaleKey = activeScale;
      const sc = SCALES[activeScale];
      cachedScalePcSet = sc && sc.pcs ? new Set(sc.pcs) : null;
    }
    const pcSet = cachedScalePcSet;
    const scaleLock = getScaleLock();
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

  function buildLyreStrip() {
    if (!lyreHud) return;
    lyreHud.innerHTML = '';
    lyreDomByMidi.clear();
    const octOffset = getOctaveShift() * 12;
    const kbdLayout = getKbdLayout();
    const frag = document.createDocumentFragment();
    LYRE_ROWS.forEach(row => {
      const rEl = document.createElement('div');
      rEl.className = 'lyre-row';
      const tag = document.createElement('div');
      tag.className = 'row-tag' + (row.isMid ? ' mid' : '');
      tag.textContent = row.tag;
      rEl.appendChild(tag);
      row.semis.forEach((semi, idx) => {
        const midi = (row.oct + 1) * 12 + semi;
        const k = document.createElement('div');
        k.className = 'g-key' + (row.isMid ? ' mid-row' : '');
        k.setAttribute('role', 'button');
        k.setAttribute('aria-label', `${SOLFEGE[idx]} ${midiToName(midi + octOffset)}`);
        k.dataset.midi = String(midi);
        const kLabel = kbdLayout === 'chromatic' ? (CHROMATIC_MIDI_TO_LABEL[midi] || '·') : (MIDI_TO_LABEL[midi] || '');
        k.innerHTML = `<span class="sol">${SOLFEGE[idx]}</span><span class="kmap">${kLabel}</span>`;
        lyreDomByMidi.set(midi + octOffset, k);
        bind2DKeyPointer(k, midi);
        rEl.appendChild(k);
      });
      frag.appendChild(rEl);
    });
    lyreHud.appendChild(frag);
    applyScaleHighlights();
  }

  function syncBottom88Class() {
    const active88 = !!(getShowFull88Keys() && isPianoHudMode());
    $('hudBottom')?.classList.toggle('is-full-88', active88);
    pianoHudWrap?.classList.toggle('is-full-88', active88);
    pianoHud?.classList.toggle('is-full-88', active88);
  }

  function buildPianoStrip() {
    if (!pianoHud) return;
    pianoHud.innerHTML = '';
    midiToKeyRatio.clear();
    pianoDomByMidi.clear();
    syncBottom88Class();

    const showFull88Keys = getShowFull88Keys();
    const isChromatic = getKbdLayout() === 'chromatic';
    const octOffset = getOctaveShift() * 12;
    const minMidi = showFull88Keys ? 21 : Math.max(21, 48 + octOffset);
    const maxMidi = showFull88Keys ? 108 : Math.min(108, 83 + octOffset);

    let whiteCount = 0;
    for (let m = minMidi; m <= maxMidi; m++) if (!BLACK_SEMIS.has(m % 12)) whiteCount++;
    const blackWidthPct = (0.62 / whiteCount) * 100;

    const frag = document.createDocumentFragment();
    let wIdx = 0;
    const blacks = [];
    for (let midi = minMidi; midi <= maxMidi; midi++) {
      const semi = midi % 12;
      const isBlack = BLACK_SEMIS.has(semi);
      const isMid = midi >= 60 && midi <= 71;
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
        bind2DKeyPointer(el, baseMidi);
        frag.appendChild(el);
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
      bind2DKeyPointer(el, b.baseMidi);
      frag.appendChild(el);
    });
    pianoHud.appendChild(frag);

    applyScaleHighlights();
    if (pianoHudWrap) pianoHudWrap.scrollLeft = 0;
    requestAnimationFrame(() => {
      if (isPageClosing()) return;
      waterfall.resize();
      waterfall.syncMetrics();
      syncStageHudMetrics();
    });
    if (pianoResizeSyncTimer) clearTimeout(pianoResizeSyncTimer);
    pianoResizeSyncTimer = setTimeout(() => {
      pianoResizeSyncTimer = null;
      if (!isPageClosing()) {
        waterfall.resize();
        waterfall.syncMetrics();
        syncStageHudMetrics();
      }
    }, 230);
  }

  function renderChordPads() {
    const grid = $('chordPadsGrid');
    if (!grid) return;
    releaseAllActivePads();
    arrangerPadPointers.clear();
    grid.innerHTML = '';
    const frag = document.createDocumentFragment();
    CHORD_PADS.forEach(pad => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chord-pad';
      btn.innerHTML = `<span class="cp-name">${transposeChordLabel(pad.label, audio.transpose)}</span><span class="cp-roman">${pad.roman}</span>`;

      const playPad = (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if (e.pointerType === 'mouse') e.preventDefault();
        audio.unlock();
        const arranger = getArranger?.();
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
        const arpOn = getPadArpMode();
        pad.notes.forEach((m, i) => {
          const tid = setTimeout(() => {
            if (!activePadTimers.has(e.pointerId)) return;
            const sounded = triggerNoteOn(m, 0.78 + i * 0.02, true);
            soundedNotes.add(sounded);
          }, arpOn ? i * 42 : 0);
          timers.push(tid);
        });
        activePadTimers.set(e.pointerId, { btn, pad, timers, soundedNotes });
      };
      const stopPad = (e) => {
        const arranger = getArranger?.();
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
      frag.appendChild(btn);
    });
    grid.appendChild(frag);
  }

  function init() {
    lyreHud?.addEventListener('pointermove', handle2DContainerGlissando, { signal });
    pianoHud?.addEventListener('pointermove', handle2DContainerGlissando, { signal });
    window.addEventListener('pointerup', releasePointerKey, { signal });
    window.addEventListener('pointercancel', releasePointerKey, { signal });
    buildDrumStrip();
    buildLyreStrip();
    buildPianoStrip();
    renderChordPads();
  }

  function dispose() {
    if (pianoResizeSyncTimer) {
      clearTimeout(pianoResizeSyncTimer);
      pianoResizeSyncTimer = null;
    }
    arrangerPadPointers.clear();
  }

  return {
    init,
    buildDrumStrip,
    buildLyreStrip,
    buildPianoStrip,
    syncBottom88Class,
    applyScaleHighlights,
    renderChordPads,
    dispose
  };
}
