/**
 * Repertoire Panel, Local User Library UI, Transport & Practice Banner Controller.
 * Extracted from app.js so repertoire ordering, categories, local MIDI / AI library
 * management, and piece playback controls can be maintained cleanly in one place.
 */

import { ENSEMBLE_PLAY_STYLES, midiToName } from '../constants.js';
import { getInstrument, hasInstrument } from '../instruments/registry.js';
import { encodeSmfMidi } from '../audio/recorders.js';
import { parseMidiFile } from '../midi/smf-parser.js';
import { BUILTIN_MIDIS, REPERTOIRE_FILTERS } from '../midi/repertoire.js';
import {
  deleteUserMidi,
  getUserMidi,
  listUserMidis,
  renameUserMidi
} from '../midi/user-midi-store.js';
import {
  deleteUserLibraryItem,
  listUserLibrary,
  getUserLibraryItem,
  renameUserLibraryItem,
  stripAudioExtension
} from '../midi/audio-transcriber.js';

export const PLAY_MODE_CYCLE = ['single', 'sequence', 'repeat'];
export const PLAY_MODE_LABELS = {
  single: { text: '单曲', title: '单曲模式：播完停止（点击切换顺序连播）' },
  sequence: { text: '连播', title: '顺序连播：播完自动切下一曲（点击切换单曲循环）' },
  repeat: { text: '循环', title: '单曲循环：播完自动重播（点击切回单曲）' }
};

export function toUserMidiKey(id) {
  return `user:${id}`;
}

export function parseUserMidiKey(key) {
  return (typeof key === 'string' && key.startsWith('user:') && key.length > 5)
    ? key.slice(5)
    : null;
}

export function computeParsedDurationMs(parsed) {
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

export function createRepertoirePanel({
  $,
  signal,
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
  isPageClosing,
  getCurrentInst,
  getEnsembleInsts,
  getEnsembleMode,
  getEnsemblePlayStyle,
  isEnsembleActive,
  isPianoHudMode,
  isDrumsHudMode,
  getPlayMode,
  getShowFull88Keys,
  enableFull88Keys,
  isDrawerOpen,
  setDrawerOpen,
  getStudio,
  getLastScoreMeta,
  setLastScoreMeta,
  switchSpace,
  switchInstrument,
  applyEnsembleSelection,
  renderEnsembleUI,
  rebuildScorePieceSelect,
  updateScoreMetaUI,
  setScoreVisible
}) {
  // Pages inlines the small MIDI files. Unbundled installs use the original files.
  const builtins = typeof __QUYIN_MIDI__ === 'undefined' ? null : __QUYIN_MIDI__;
  const midiBufferCache = new Map();
  async function readMidi(url) {
    const encoded = builtins?.[url];
    if (encoded) return Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer;
    const resp = await fetch(url, { signal, priority: 'high' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.arrayBuffer();
  }
  // Let cached recordings decode before the first attack, but never serialize
  // playback on a slow download. The audio engine can already synthesize notes.
  const attackBudgetMs = 160;
  let activeRepertoireFilter = 'all';
  let playLoadToken = 0;
  let loadingPieceKey = null;
  let userLibraryItems = [];
  let userMidis = [];
  const ephemeralUserMidiBuffers = new Map();
  let pendingDeleteUserMidiId = null;
  let pendingDeleteTimer = null;
  let activeRenameUserMidiId = null;
  let lastTransportPlayKey = null;
  let lastTransportPlaying = null;
  let lastTransportLoadingKey = null;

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
    if (!record) return;
    audio.unlock();
    getStudio?.()?.onManualPieceSelected?.();
    const token = ++playLoadToken;
    if (!record.events) {
      record = await getUserLibraryItem(record.id);
      if (isPageClosing() || token !== playLoadToken) return;
    }
    if (!record?.events?.length) {
      setStatusText('未找到谱面，请刷新曲库再试');
      return;
    }
    const targetInst = record.inst || getCurrentInst();
    if (record.sourceType !== 'audio' && record.hasDrums && targetInst !== 'drums' && !isEnsembleActive()) {
      await applyEnsembleSelection([targetInst, 'drums'], { primaryInst: targetInst, keepMode: true, announce: false });
      if (token !== playLoadToken || isPageClosing()) return;
    }
    await startMidiPerformance(
      record.events,
      record.title,
      targetInst,
      audio.currentSpace,
      record.id,
      token,
      { bpm: record.bpm || 108, keySig: record.keySig || 'C', ...record.meta,
        source: record.meta?.editedMidi ? 'midi' : record.sourceType === 'audio' ? 'audio_transcribe' : record.meta?.source },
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
      if (isPageClosing() || token !== playLoadToken) return;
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

      const currentInst = getCurrentInst();
      const savedInstCandidate = rec?.inst || metaItem?.inst || currentInst || 'piano';
      const savedInst = hasInstrument(savedInstCandidate) ? savedInstCandidate : 'piano';
      const keepEnsemble = getEnsembleMode() || isEnsembleActive();
      const targetInst = keepEnsemble ? currentInst : savedInst;
      stage.ensureModelLoaded(targetInst);
      if (keepEnsemble) {
        getEnsembleInsts().forEach(instId => audio.loadCoreSamples(instId, 0));
      } else {
        audio.loadCoreSamples(targetInst, 0);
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
      const result = isAudio
        ? await renameUserLibraryItem(item.id, nextTitle)
        : await renameUserMidi(item.id, nextTitle);
      const res = isAudio ? {ok:!!result,record:result} : result;
      if (res?.ok && res.record) {
        if (isAudio) await refreshUserLibrary();
        else await refreshUserMidis();
        const itemKey = isAudio ? item.id : toUserMidiKey(item.id);
        if (playback.activeKey === itemKey) {
          playback.title = res.record.title;
          if ($('trackName')) $('trackName').textContent = res.record.title;
          if ($('cinemaWatermark')) $('cinemaWatermark').textContent = `${res.record.title} · 穹音 3D 工坊`;
          scoreRenderer.title = res.record.title;
          const lastMeta = getLastScoreMeta();
          if (lastMeta) lastMeta.title = res.record.title;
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
    const frag = document.createDocumentFragment();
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
      frag.appendChild(b);
    });
    bar.appendChild(frag);
  }

  function renderDemoList() {
    const list = $('demoList');
    if (!list) return;
    list.innerHTML = '';
    const frag = document.createDocumentFragment();

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'btn-import-midi';
    importBtn.id = 'btnImportMidi';
    importBtn.dataset.ico = 'waveform';
    importBtn.textContent = '导入 .MP3 / .WAV（AI 扒谱）或 .MID';
    importBtn.addEventListener('click', () => $('midiFileInput')?.click());
    frag.appendChild(importBtn);
    const imageBtn = document.createElement('button');
    imageBtn.type = 'button';
    imageBtn.className = 'btn-import-midi';
    imageBtn.dataset.ico = 'pen';
    imageBtn.textContent = '上传谱子 · 简谱 / 五线谱图片';
    imageBtn.addEventListener('click', () => $('btnOpenJianpuImage')?.click());
    frag.appendChild(imageBtn);

    const audioUserItems = getAudioUserLibraryItems();
    const hasAnyUserTracks = userMidis.length > 0 || audioUserItems.length > 0;

    // Render persisted User MIDI Library & AI Audio items when filter is 'user' or 'all'
    if (activeRepertoireFilter === 'user' || (activeRepertoireFilter === 'all' && hasAnyUserTracks)) {
      if (activeRepertoireFilter === 'user' && !hasAnyUserTracks) {
        const empty = document.createElement('div');
        empty.className = 'demo-empty-state';
        empty.innerHTML = '<strong>本地曲库暂无曲目</strong><span>点击上方按钮或直接拖入 .mid / .midi / 音频文件，将自动保存至本地曲库，刷新后依然保留。</span>';
        frag.appendChild(empty);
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
          getStudio?.()?.onManualPieceSelected?.();
          playUserMidiById(item.id, { autoPlay: true }).catch(err => {
            if (!isPageClosing()) setStatusText(`播放本地曲目失败: ${err?.message || err}`);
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
        frag.appendChild(row);
      });

      audioUserItems.forEach(item => {
        const row = document.createElement('div');
        row.className = 'demo-row-user';
        row.dataset.userMidiId = item.id;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'demo-btn' + (playback.isPlaying && playback.activeKey === item.id ? ' playing' : '');
        btn.dataset.demo = item.id;
        const badge = item.meta?.parentId ? '修订版' : item.hasDrums && item.meta?.includeDrums ? 'AI合奏' : 'AI扒谱';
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
            if (!isPageClosing()) setStatusText(`播放导入曲目失败: ${err?.message || err}`);
          });
        });

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'demo-user-act';
        dlBtn.dataset.ico = 'download';
        dlBtn.title = '导出为标准 .MID 文件';
        dlBtn.setAttribute('aria-label', `导出 ${item.title} 为 MIDI`);
        dlBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const record = await getUserLibraryItem(item.id).catch(() => null);
          if (record) exportParsedRecordToMidi(record);
          else setStatusText('未找到谱面，请刷新曲库再试');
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
        frag.appendChild(row);
      });
    }

    if (activeRepertoireFilter !== 'user') {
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
          getStudio?.()?.onManualPieceSelected?.();
          playBuiltinPiece(key).catch(err => {
            if (isPageClosing() || err?.name === 'AbortError') return;
            setStatusText(`读取示范曲失败: ${err?.message || err}`);
          });
        });
        frag.appendChild(btn);
      });
    }

    list.appendChild(frag);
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
    userLibraryItems = await listUserLibrary({ summaries: true });
    renderRepertoireFilters();
    renderDemoList();
    rebuildScorePieceSelect();
    updateTransportUI(true);
  }

  function clearTargetWaitHighlights() {
    document.querySelectorAll('.target-wait').forEach(el => el.classList.remove('target-wait'));
  }

  function updatePracticeBanner() {
    const banner = $('practiceBanner');
    const prompt = $('practicePrompt');
    const comboEl = $('practiceCombo');
    const btnHard = $('btnLoopHardest');
    if (!banner || !prompt || !comboEl) return;

    if(playback.practice.timed) {
      const {hits,misses,timed}=playback.practice;
      banner.classList.remove('hidden');
      btnHard?.classList.add('hidden');
      clearTargetWaitHighlights();
      let next=timed.cursor;
      while(timed.targets[next]?.hit) next++;
      const t=timed.targets[next];
      if(t)setMidiKeyClass(t.note,'target-wait',true);
      prompt.textContent='跟拍测评 · '+(t?'下一音 '+midiToName(t.note):'收尾');
      comboEl.textContent='命中 '+hits+'　合拍 '+timed.good+'　错漏 '+misses;
      return;
    }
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
    const btnA = $('btnSetA');
    const btnB = $('btnSetB');
    if (btnA) {
      btnA.classList.toggle('active', playback.loopA !== null);
      btnA.textContent = playback.loopA !== null ? `A ${fmtTime(playback.loopA)}` : 'A 点';
    }
    if (btnB) {
      btnB.classList.toggle('active', playback.loopB !== null);
      btnB.textContent = playback.loopB !== null ? `B ${fmtTime(playback.loopB)}` : 'B 点';
    }
  }

  function syncPlayModeUI() {
    const btn = $('btnPlayMode');
    if (!btn) return;
    const mode = getPlayMode();
    const info = PLAY_MODE_LABELS[mode] || PLAY_MODE_LABELS.single;
    btn.textContent = info.text;
    btn.title = info.title;
    btn.classList.toggle('active', mode !== 'single');
  }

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
    getStudio?.()?.onManualPieceSelected?.();
    playByKey(nextKey, { autoPlay: true }).catch(err => {
      if (isPageClosing() || err?.name === 'AbortError') return;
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
    const transcribed = meta?.source === 'audio_transcribe' || meta?.source === 'image_score';
    if (transcribed) {
      // Older saved scores included unwanted drums; leave the stored MIDI intact.
      const withDrums = meta.includeDrums === true && tracks?.some(t => t.isDrum);
      if (!withDrums) {
        rawEvents = rawEvents.filter(e => !e.isDrum && e.channel !== 9);
        tracks = tracks?.filter(t => !t.isDrum && t.channel !== 9) || null;
      }
      await applyEnsembleSelection(withDrums ? [inst, 'drums'] : [inst], {
        primaryInst: inst, keepMode: !!withDrums, announce: false, persist: false, skipPlaybackReprepare: true
      });
      if (token !== playLoadToken || isPageClosing()) return;
    }
    if (window.innerWidth <= 820 && isDrawerOpen()) setDrawerOpen(false);
    switchSpace(space);

    const keepEnsemble = getEnsembleMode() || isEnsembleActive();
    const currentInst = getCurrentInst();
    const ensembleInsts = getEnsembleInsts();
    let effectiveInst = inst;
    const soloTrack = !keepEnsemble && BUILTIN_MIDIS[key]?.inst === 'guitar'
      ? tracks?.find(t => t.name === 'Lead Guitar')?.index ?? null
      : null;
    if (keepEnsemble) {
      effectiveInst = currentInst;
      const stageReadyP = stage.setEnsembleInstruments(ensembleInsts, currentInst).catch(() => {});
      audio.setEnsembleStagePans(stage.getEnsembleStagePans());
      const ready = Promise.all(ensembleInsts.map(id => audio.loadCoreSamples(id, attackBudgetMs)));
      if (autoPlay) await ready;
      if (token !== playLoadToken || isPageClosing()) return;
      void stageReadyP;
    } else {
      const stageReadyP = switchInstrument(inst, { skipPlaybackReprepare: true }).catch(() => {});
      const coreReady = audio.loadCoreSamples(inst, attackBudgetMs);
      const opening = soloTrack === null ? null : audio.prepareGuitarOpening(rawEvents, soloTrack, attackBudgetMs);
      if (autoPlay) await Promise.all([coreReady, opening]);
      if (token !== playLoadToken || isPageClosing()) return;
      void stageReadyP;
    }

    if (isPianoHudMode() && !getShowFull88Keys() && window.innerWidth > 820) {
      const needs88 = rawEvents.some(e => e.type === 'on' && (e.note < 48 || e.note > 83));
      if (needs88) enableFull88Keys();
    }

    loadingPieceKey = null;
    playback.sourceMeta = meta;
    const prep = playback.load(rawEvents, {
      key, title, inst: effectiveInst,
      tracks, soloTrack, transcribed,
      songMode: meta.songMode,
      voiceBlob: meta.voiceBlob,
      durationSec: meta.durationSec,
      autoPedal: $('chkAutoPedal').checked,
      voiceBal: $('chkVoiceBal').checked,
      autoPlay
    });
    $('vocalMix')?.classList.toggle('hidden', !meta.voiceBlob);
    renderEnsembleUI();

    const mixerTracks = typeof playback.getTracks === 'function'
      ? playback.getTracks()
      : (prep?.tracks || tracks || []);
    trackMixer.setTracks(mixerTracks, playback.getTrackConfigs?.() || []);

    const isSoloDrumPiece = effectiveInst === 'drums' && !isEnsembleActive();
    const nextScoreMeta = {
      title,
      bpm: meta.bpm || 100,
      beatsPerBar: meta.beatsPerBar || 4,
      beatUnit: meta.beatUnit || 4,
      keySig: meta.keySig || 'C',
      tempoMap: meta.tempoMap || null
    };
    setLastScoreMeta(nextScoreMeta);
    const spans = soloTrack === null ? prep.spans : prep.spans.filter(s => playback.isTrackAudible(s.trackIndex));
    scoreRenderer.setScore({
      spans,
      ...nextScoreMeta,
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
      const names = getEnsembleInsts().map(id => getInstrument(id)?.label || id).join(' + ');
      const styleLbl = ENSEMBLE_PLAY_STYLES[getEnsemblePlayStyle()]?.label || '交响分部';
      setStatusText(autoPlay
        ? `正在交响合奏（${styleLbl}）：${title} · ${names}`
        : `合奏看谱试奏：${title}（${names}）· 点「▶ 听示范」同台齐鸣`
      );
    } else if (soloTrack !== null) {
      setStatusText(`${autoPlay ? '吉他独奏' : '独奏试谱'}：${title} · ${spans.length} 音符 · 在「音轨混音」取消独奏可加入节奏吉他`);
    } else {
      setStatusText(autoPlay
        ? `正在演奏：${title} (${prep.spans.length} 音符${meta.songMode ? '' : prep.hasNativePedal ? ' · 原版踏板' : ' · 智能踏板'})`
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
    const keepEnsemble = getEnsembleMode() || isEnsembleActive();
    const targetInst = keepEnsemble ? getCurrentInst() : item.inst;
    stage.ensureModelLoaded(targetInst);
    if (keepEnsemble) {
      getEnsembleInsts().forEach(id => audio.loadCoreSamples(id, 0));
    } else {
      audio.loadCoreSamples(targetInst, 0);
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
      if (!midiBufferCache.has(item.url)) {
        midiBufferCache.set(item.url, readMidi(item.url).then(parseMidiFile).catch(err => {
          midiBufferCache.delete(item.url);
          throw err;
        }));
      }
      const parsed = await midiBufferCache.get(item.url);
      if (isPageClosing() || token !== playLoadToken) return;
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

  function init() {
    document.addEventListener('pointerdown', (e) => {
      if (!pendingDeleteUserMidiId) return;
      const delBtn = e.target?.closest?.('.demo-user-del.is-confirming');
      if (!delBtn || delBtn.dataset.userMidiId !== pendingDeleteUserMidiId) {
        clearPendingDeleteState();
      }
    }, { signal });
    renderRepertoireFilters();
    renderDemoList();
    syncPlayModeUI();
  }

  function dispose() {
    clearPendingDeleteState();
    midiBufferCache.clear();
    ephemeralUserMidiBuffers.clear();
  }

  return {
    init,
    dispose,
    getUserMidis: () => userMidis,
    getAudioUserLibraryItems,
    getLoadingPieceKey: () => loadingPieceKey,
    nextPlayLoadToken: () => ++playLoadToken,
    isValidPieceKey,
    renderRepertoireFilters,
    renderDemoList,
    refreshUserMidis,
    refreshUserLibrary,
    playUserLibraryRecord,
    playUserMidiById,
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
  };
}
