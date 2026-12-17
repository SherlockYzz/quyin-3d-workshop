/**
 * Unified MIDI (.mid/.midi) & Audio (MP3/WAV/FLAC/M4A/OGG) Import Controller.
 * Coordinates file-picker & full-page drag-and-drop routing, Dual-Mode AI
 * Transcription dialog (#audioImportDialog), IndexedDB persistence, and safe
 * abort cleanup on unload.
 */

import { listInstruments } from '../instruments/registry.js';
import { parseMidiFile } from '../midi/smf-parser.js';
import { saveUserMidi } from '../midi/user-midi-store.js';
import {
  isSupportedAudioFile,
  isSupportedMidiFile,
  probeLocalTranscriber,
  saveUserLibraryItem,
  stripAudioExtension,
  transcribeAudioFile
} from '../midi/audio-transcriber.js';

export function createImportController({
  $,
  signal,
  audio,
  isPageClosing,
  getCurrentInst,
  toUserMidiKey,
  computeParsedDurationMs,
  refreshUserMidis,
  refreshUserLibrary,
  startMidiPerformance,
  nextPlayLoadToken,
  setStatusText
}) {
  let pendingAudioFile = null;
  let audioTranscribeAbort = null;
  let dragDepth = 0;

  function abortActiveTranscription() {
    if (audioTranscribeAbort) {
      try { audioTranscribeAbort.abort(); } catch {}
      audioTranscribeAbort = null;
    }
  }

  function populateAudioTargetInstOptions() {
    const sel = $('audioTargetInstSel');
    if (!sel || sel.options.length > 0) return;
    listInstruments().filter(d => d.id !== 'drums').forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = `${d.label} (${d.name})`;
      sel.appendChild(opt);
    });
    const inst = getCurrentInst();
    sel.value = inst === 'drums' ? 'piano' : inst;
  }

  function syncDrumOption() {
    const band = ['local_hpss_band', 'browser_band'].includes($('audioEngineSel')?.value);
    $('audioDrumOption')?.classList.toggle('hidden', !band);
    $('audioAutoEnsembleChk').checked = false;
  }

  async function openAudioImportDialog(file = null) {
    populateAudioTargetInstOptions();
    const curInst = getCurrentInst();
    if ($('audioTargetInstSel') && curInst !== 'drums') {
      $('audioTargetInstSel').value = curInst;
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
    if (isPageClosing()) return;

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
      optWebBand.textContent = '纯浏览器双轨 AI（Basic Pitch · 鼓轨可选）';
      sel.appendChild(optWebBand);

      sel.value = (caps.available && caps.defaultEngine) ? caps.defaultEngine : 'browser_solo';
      syncDrumOption();
    }
    if (badge) {
      badge.dataset.ico = caps.available ? 'bolt' : 'globe';
      badge.textContent = caps.available
        ? `本地极速 AI 已就绪${caps.cuda && caps.gpu ? ` (${caps.gpu})` : ' (ONNX + HPSS)'}`
        : '纯浏览器离线 WebGL AI（零后端可用）';
    }
  }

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
      abortActiveTranscription();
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
      const targetInst = getCurrentInst() || 'piano';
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
        nextPlayLoadToken(),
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
      if (!isPageClosing()) setStatusText(`MIDI 解析失败: ${err?.message || err}`);
    }
  }

  function hasDraggedFiles(e) {
    const types = e.dataTransfer?.types;
    return !!types && Array.from(types).includes('Files');
  }

  function init() {
    $('audioEngineSel')?.addEventListener('change', syncDrumOption, { signal });
    $('btnOpenAudioImportMenu')?.addEventListener('click', () => {
      try { $('studioPopover')?.hidePopover?.(); } catch {}
      $('midiFileInput')?.click();
    }, { signal });
    $('btnAudioPickOther')?.addEventListener('click', () => $('midiFileInput')?.click(), { signal });
    $('audioImportDialog')?.addEventListener('close', abortActiveTranscription, { signal });
    $('btnAudioImportClose')?.addEventListener('click', () => {
      abortActiveTranscription();
      $('audioImportDialog')?.close();
    }, { signal });
    $('btnAudioCancel')?.addEventListener('click', abortActiveTranscription, { signal });

    $('btnAudioStart')?.addEventListener('click', async () => {
      if (!pendingAudioFile || audioTranscribeAbort) return;
      audio.unlock();
      const file = pendingAudioFile;
      const engine = $('audioEngineSel')?.value || 'auto';
      const preset = $('audioPresetSel')?.value || 'balanced';
      const targetInst = $('audioTargetInstSel')?.value || 'piano';
      const includeDrums = ['local_hpss_band', 'browser_band'].includes(engine) && !!$('audioAutoEnsembleChk')?.checked;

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
          includeDrums,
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

        const hasDrumsTrack = Array.isArray(parsed.tracks) && parsed.tracks.some(t => t.isDrum);

        await startMidiPerformance(
          parsed.events,
          title,
          targetInst,
          audio.currentSpace,
          saved?.id || null,
          nextPlayLoadToken(),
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
        } else if (!isPageClosing()) {
          if (progText) progText.textContent = `扒谱失败：${err?.message || err}`;
          setStatusText(`音频 AI 扒谱失败: ${err?.message || err}`);
        }
      } finally {
        audioTranscribeAbort = null;
        cancelBtn?.classList.add('hidden');
        if (pickOtherBtn) pickOtherBtn.disabled = false;
        if (startBtn) { startBtn.disabled = !pendingAudioFile; startBtn.dataset.ico = 'spark'; startBtn.textContent = '开始 AI 扒谱并演奏'; }
      }
    }, { signal });

    $('midiFileInput')?.addEventListener('change', async e => {
      const f = e.target.files[0];
      e.target.value = '';
      await importMidiFileObject(f);
    }, { signal });

    window.addEventListener('dragenter', e => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      $('dropOverlay')?.classList.remove('hidden');
    }, { signal });
    window.addEventListener('dragleave', e => {
      if (!dragDepth && !hasDraggedFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) $('dropOverlay')?.classList.add('hidden');
    }, { signal });
    window.addEventListener('dragover', e => {
      if (hasDraggedFiles(e)) e.preventDefault();
    }, { signal });
    window.addEventListener('drop', async e => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      $('dropOverlay')?.classList.add('hidden');
      await importMidiFileObject(e.dataTransfer?.files?.[0]);
    }, { signal });
  }

  return {
    init,
    openAudioImportDialog,
    importMidiFileObject,
    dispose: abortActiveTranscription
  };
}
