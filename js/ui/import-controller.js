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

  let capabilities = null;
  let probeId = 0;
  const names = { smart: '智能主旋律', lead: '歌唱旋律', backing: '仅伴奏', original: '原唱＋伴奏', full: '全谱', split: '分轨' };

  function songMode() {
    const mode = $('songControls').querySelector('input:checked')?.value || 'pure';
    return mode === 'pure' ? $('songTarget').value : mode;
  }

  function updateOptions(resetEngine = false) {
    const mode = songMode();
    const pure = ['smart','lead','backing'].includes(mode);
    $('songTargetRow').classList.toggle('hidden', !pure);
    const engine = $('audioEngineSel');
    if (resetEngine && capabilities) {
      const previousBrowser = engine.value.startsWith('browser');
      engine.replaceChildren();
      if (mode === 'full') {
        for (const option of capabilities.engines || []) engine.add(new Option(option.label, option.id));
        engine.add(new Option('浏览器离线识别', 'browser_solo'));
        engine.add(new Option('浏览器离线识别（可选鼓组）', 'browser_band'));
        engine.value = !previousBrowser && capabilities.defaultEngine || 'browser_solo';
      } else {
        if (capabilities.songAnalysis) engine.add(new Option('本地增强 · 立体声与重复频谱', 'local_onnx'));
        engine.add(new Option('浏览器离线 · 声像与持续频谱', 'browser_solo'));
        engine.value = !previousBrowser && capabilities.songAnalysis ? 'local_onnx' : 'browser_solo';
      }
    }
    const showDrums = mode === 'split' || (mode === 'full' && ['local_hpss_band', 'browser_band'].includes(engine.value));
    $('audioDrumOption').classList.toggle('hidden', !showDrums);
    const hints = {
      smart: '优先追踪歌声，较长停顿处尝试识别器乐旋律。若伴奏太多，可在高级设置中选「仅歌唱旋律」。',
      lead: '每次只保留一个主音，不补入间奏。强主奏乐器或和声仍可能被识别为歌声。',
      backing: '压低估计的人声，只演奏伴奏。单声道或人声与乐器重叠时可能有残留。',
      original: '从你有权使用的录音中提取原唱并同步播放。原唱会保存在本机，可能残留伴奏。可在播放栏调节音量和同步。',
      full: '适合纯钢琴、吉他和器乐合奏，尽量保留同时发声的音符。',
      split: '按识别结果分出主旋律、伴奏、低音和可选鼓组。可在音轨混音中逐轨试听。'
    };
    $('songModeHint').textContent = hints[mode];
    if (capabilities) $('audioEngineBadge').textContent = engine.value.startsWith('browser') ? '浏览器离线分析' : '本地增强分析';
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

    const current = ++probeId;
    $('btnAudioStart').disabled = true;
    $('audioEngineBadge').textContent = '正在探测识别引擎…';
    updateOptions();
    capabilities = await probeLocalTranscriber();
    if (isPageClosing() || current !== probeId) return;
    updateOptions(true);
    $('btnAudioStart').disabled = !file || !!audioTranscribeAbort;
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
    $('songControls').addEventListener('change', e => {
      const changedMode = e.target.name === 'songMode' || e.target.id === 'songTarget';
      if (changedMode) $('audioAutoEnsembleChk').checked = songMode() === 'split';
      updateOptions(changedMode);
    }, { signal });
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
      const mode = songMode();
      const includeDrums = (mode === 'split' || (mode === 'full' && ['local_hpss_band','browser_band'].includes(engine))) && $('audioAutoEnsembleChk').checked;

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
      $('songControls').disabled = true;
      const run = new AbortController();
      audioTranscribeAbort = run;

      try {
        const parsed = await transcribeAudioFile(file, {
          engine,
          songMode: mode,
          preset,
          targetInst,
          includeDrums,
          signal: run.signal,
          onProgress: ({ percent, text }) => {
            if (progBar) progBar.value = Math.max(0, Math.min(100, Math.round(percent || 0)));
            if (progPct) progPct.textContent = `${Math.round(percent || 0)}%`;
            if (progText && text) progText.textContent = text;
          }
        });

        if (run.signal.aborted) return;
        const title = stripAudioExtension(file.name) + ' · ' + names[mode];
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
        if (run.signal.aborted) return;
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
        if (!audioTranscribeAbort || audioTranscribeAbort === run) {
          audioTranscribeAbort = null;
          $('songControls').disabled = false;
          cancelBtn?.classList.add('hidden');
          if (pickOtherBtn) pickOtherBtn.disabled = false;
          if (startBtn) { startBtn.disabled = !pendingAudioFile; startBtn.dataset.ico = 'spark'; startBtn.textContent = '开始 AI 扒谱并演奏'; }
        }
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
