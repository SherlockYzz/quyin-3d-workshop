/**
 * Unified MIDI (.mid/.midi) & Audio (MP3/WAV/FLAC/M4A/OGG) Import Controller.
 * Coordinates file-picker & full-page drag-and-drop routing, Dual-Mode AI
 * Transcription dialog (#audioImportDialog), IndexedDB persistence, and safe
 * abort cleanup on unload.
 */

import { audioExcerpt, fitSource } from '../midi/score-edit.js';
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
  openScoreImage,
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
  let pendingAudioFile = null, duration=0, inBackground=false, recentSource=null;
  function inspectDuration(file) {
    duration=0;
    $('keepOriginal').checked=false;
    $('clipStart').value='0';
    $('clipEnd').value='';
    $('clipInfo').textContent='选段最长 360 秒';
    if(!file) return;
    const player=new Audio();
    const url=URL.createObjectURL(file);
    player.preload='metadata';
    player.onloadedmetadata=player.onerror=()=>{
      URL.revokeObjectURL(url);
      if(pendingAudioFile!==file || !Number.isFinite(player.duration)) return;
      duration=player.duration;
      $('clipInfo').textContent='全长 '+duration.toFixed(1)+' 秒 · 选段最长 360 秒';
      if(duration>360 && !audioTranscribeAbort && !$('clipEnd').value && !Number($('clipStart').value))
        $('clipEnd').value='360';
    };
    player.src=url;
  }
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
  const names = { arrange: '钢琴双手编配', smart: '智能主旋律', lead: '歌唱旋律', backing: '仅伴奏', original: '原唱＋伴奏', full: '全谱', split: '分轨' };

  function songMode() {
    const mode = $('songControls').querySelector('[name="songMode"]:checked')?.value || 'pure';
    if (mode !== 'pure') return mode;
    const target = $('songTarget').value;
    return target === 'arrange' && $('audioTargetInstSel').value !== 'piano' ? 'smart' : target;
  }

  function updateOptions(resetEngine = false) {
    const mode = songMode();
    const pure = ['arrange','smart','lead','backing'].includes(mode);
    $('songTargetRow').classList.toggle('hidden', !pure);
    const piano = $('audioTargetInstSel').value === 'piano';
    $('songTarget').querySelector('[value="arrange"]').hidden = !piano;
    if (!piano && $('songTarget').value === 'arrange') $('songTarget').value = 'smart';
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
        const local = capabilities.songAnalysis && capabilities.vocalSeparation &&
          (mode !== 'arrange' || capabilities.pianoArrangement);
        if (local) engine.add(new Option('本地服务 · AI 人声分离', 'local_onnx'));
        engine.add(new Option('浏览器 · AI 人声分离', 'browser_solo'));
        if (mode === 'smart') engine.add(new Option('快速主旋律 · 不加载分离模型', 'browser_fast'));
        const needsVoiceNotes = ['smart','lead','arrange','split'].includes(mode);
        engine.value = local && (!needsVoiceNotes || capabilities.singingTranscription) &&
          (piano || !navigator.gpu) ? 'local_onnx' : 'browser_solo';
      }
    }
    const showDrums = ['split','original','backing'].includes(mode) ||
      (mode === 'full' && ['local_hpss_band', 'browser_band'].includes(engine.value));
    $('audioDrumOption').classList.toggle('hidden', !showDrums);
    const hints = {
      arrange: '适合有原唱的流行歌。右手弹唱腔和间奏，左手按低音与节拍编配。独奏录音建议选完整乐谱识别。',
      smart: '歌唱时跟随歌声，前奏和间奏跟随主奏乐器。每次只演奏一个音。纯器乐也可在高级设置中选快速主旋律。',
      lead: '只弹歌手唱的旋律，跳过较长的前奏，间奏留白。强主奏乐器或和声仍可能被识别为歌声。',
      backing: '分离歌声，按原曲的起音和休止重奏伴奏。可选鼓轨。单声道或人声与乐器重叠时可能有残留。',
      original: '保留原唱，按录音中的低音、和弦与节奏重奏伴奏。原唱默认音量 55%，可在播放栏调节音量和同步。',
      full: '适合纯钢琴、吉他和器乐合奏，尽量保留同时发声的音符。',
      split: '按识别结果分出主旋律、伴奏、低音和可选鼓组。可在音轨混音中逐轨试听。'
    };
    if (piano) {
      hints.split = '分开演奏钢琴旋律、伴奏和低音，可逐轨独奏。鼓组默认关闭。';
    }
    if (mode === 'full' && engine.value === 'local_hpss_band' && capabilities?.singingTranscription && capabilities.vocalSeparation) {
      hints.full = '先检查歌声。检测到明显演唱时分别识别歌声和伴奏，耗时较长。纯器乐可选本地极速 AI。';
    }
    const heavy = mode !== 'full' && engine.value === 'browser_solo';
    const singing = ['smart','lead','arrange','split'].includes(mode);
    $('songModeHint').textContent = (engine.value === 'browser_fast'
      ? '快速模式从原曲中选取单音旋律。歌声较弱时建议使用 AI 人声分离。'
      : hints[mode]) + (heavy ? (singing ? ' 首次分离约 89 MB，检测到歌声再加载约 51 MB。' : ' 首次分离约 89 MB。') : '')
      + (heavy && !navigator.gpu ? ' 当前设备使用 CPU 分离，耗时可能超过曲长。' : '');
    if (capabilities) $('audioEngineBadge').textContent = engine.value.startsWith('browser') ? '浏览器离线分析' : '本地增强分析';
  }

  async function openAudioImportDialog(file = null) {
    if(audioTranscribeAbort) {
      if(inBackground) $('qyJob').click();
      return;
    }
    populateAudioTargetInstOptions();
    const curInst = getCurrentInst();
    if ($('audioTargetInstSel') && curInst !== 'drums') {
      $('audioTargetInstSel').value = curInst;
    }
    pendingAudioFile = file;
    inspectDuration(file);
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
    if(audioTranscribeAbort && (!inBackground || !isSupportedMidiFile(f))){ setStatusText("请等待当前扒谱结束或取消任务"); return; }
    audio.unlock(); // Unlock Web Audio synchronously inside user gesture before any await (iOS Safari safe!)

    if (/^image\/(png|jpeg|webp)$/i.test(f.type)) {
      if ($('audioImportDialog')?.open) {
        abortActiveTranscription();
        $('audioImportDialog').close();
      }
      openScoreImage(f);
      return;
    }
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
      const changedMode = e.target.name === 'songMode' || e.target.id === 'songTarget' || e.target.id === 'audioTargetInstSel';
      if (e.target.name === 'songMode' || e.target.id === 'songTarget') {
        $('audioAutoEnsembleChk').checked = ['original','backing'].includes(songMode()) ||
          (songMode() === 'split' && $('audioTargetInstSel').value !== 'piano');
      } else if (e.target.id === 'audioTargetInstSel' && songMode()==='split') {
        $('audioAutoEnsembleChk').checked = e.target.value !== 'piano';
      }
      updateOptions(changedMode);
    }, { signal });
    $('btnOpenAudioImportMenu')?.addEventListener('click', () => {
      try { $('studioPopover')?.hidePopover?.(); } catch {}
      $('midiFileInput')?.click();
    }, { signal });
    $('btnAudioPickOther')?.addEventListener('click', () => $('midiFileInput')?.click(), { signal });
    $('audioImportDialog').addEventListener('close', () => {
      if (!inBackground && !$('audioImportDialog').open) abortActiveTranscription();
    }, {signal});
    $('qyBackground').onclick=()=>{
      inBackground=true;
      $('qyJob').classList.remove('hidden');
      $('audioImportDialog').close();
    };
    $('qyJob').onclick=()=>{
      inBackground=false;
      $('qyJob').classList.add('hidden');
      if (!$('audioImportDialog').open) $('audioImportDialog').showModal();
    };
    $('btnAudioImportClose')?.addEventListener('click', () => {
      abortActiveTranscription();
      $('audioImportDialog')?.close();
    }, { signal });
    $('btnAudioCancel')?.addEventListener('click', abortActiveTranscription, { signal });

    $('btnAudioStart')?.addEventListener('click', async () => {
      if (!pendingAudioFile || audioTranscribeAbort) return;
      audio.unlock();
      const file = pendingAudioFile;
      if(![$('clipStart'),$('clipEnd')].every(el=>!el.validity.badInput && !el.validity.rangeUnderflow)){
        $('audioProgressWrap').classList.remove('hidden');
        $('audioProgressText').textContent='请输入非负的起止秒数';
        return;
      }
      const from=Number($('clipStart').value);
      const to=$('clipEnd').value!=='' ? Number($('clipEnd').value) : duration;
      const crop=from!==0 || $('clipEnd').value!=='';
      const keepFile=$('keepOriginal').checked;
      inBackground=false;
      $('keepOriginal').disabled=true;
      $('qyBackground').classList.remove('hidden');
      const engine = $('audioEngineSel')?.value || 'auto';
      const preset = $('audioPresetSel')?.value || 'balanced';
      const targetInst = $('audioTargetInstSel')?.value || 'piano';
      const mode = songMode();
      const includeDrums = !$('audioDrumOption').classList.contains('hidden') && $('audioAutoEnsembleChk').checked;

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
      let lastPercent=0;
      $('songControls').disabled = true;
      const run = new AbortController();
      audioTranscribeAbort = run;

      try {
        const started=performance.now();
        progText.textContent='正在准备音频…';
        progBar.value=0;
        progPct.textContent='0%';
        if(duration>360 && !crop && (duration>420 || engine.startsWith('browser')))
          throw Error('歌曲较长，请先选择分析起止时间');
        const input=crop ? await audioExcerpt(file,from,to,run.signal) : file;
        const parsed = await transcribeAudioFile(input, {
          engine,
          songMode: mode,
          preset,
          targetInst,
          includeDrums,
          signal: run.signal,
          onProgress: ({ percent, text }) => {
            if (run.signal.aborted) return;
            percent=lastPercent=Math.max(lastPercent,Number(percent)||0);
            const sec=(performance.now()-started)/1000;
            if (percent>=10 && percent<95 && sec>4) text+=' · 预计还需 '+Math.ceil(sec*(100-percent)/percent)+' 秒';
            $('qyJob').textContent='扒谱 '+Math.round(percent)+'% · 查看';
            if (progBar) progBar.value = Math.max(0, Math.min(100, Math.round(percent || 0)));
            if (progPct) progPct.textContent = `${Math.round(percent || 0)}%`;
            if (progText && text) progText.textContent = text;
          }
        });

        if (run.signal.aborted) return;
        cancelBtn?.classList.add('hidden');
        $('qyBackground').classList.add('hidden');
        const title = stripAudioExtension(file.name) + ' · ' + names[mode]+(crop?' · '+from+'–'+to+'s':'');
        Object.assign(parsed.meta,{version:'10.0',songMode:mode,includeDrums:!!parsed.tracks?.some(t=>t.isDrum),
          originalName:file.name, originalSize:file.size, originalTime:file.lastModified,
          sourceOffset:from+(parsed.meta.leadOffsetMs||0)/1000,
          sourceEnd:to || undefined, preset, engine, targetInst});
        if(to) fitSource(parsed,Math.round((to-parsed.meta.sourceOffset)*1000));
        if(keepFile) parsed.meta.originalFile=file;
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
        recentSource={file,id:saved?.id,meta:parsed.meta};
        await refreshUserLibrary();
        if (run.signal.aborted) return;
        audioTranscribeAbort = null;
        $('audioImportDialog')?.close();
        if (inBackground && saved?.id) {
          setStatusText('分析完成，已保存到我的导入 · '+title);
          return;
        }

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
        const method = parsed.meta?.songMethod ? ' · ' + parsed.meta.songMethod : '';
        const secStr = method + (parsed.meta?.elapsedSec ? ` · 用时 ${parsed.meta.elapsedSec}s` : '');
        const saveNote = saved?.id ? ' · 已存入「我的导入」' : ' · 临时演奏（浏览器存储受限）';
        setStatusText(`AI 扒谱完成：${title} (${parsed.notes?.length || 0} 音符 · ${parsed.meta?.bpm || 108} BPM · 1=${parsed.meta?.keySig || 'C'}${hasDrumsTrack ? ' · 含鼓组' : ''}${secStr})${saveNote}`);
      } catch (err) {
        if (err?.name === 'AbortError') {
          setStatusText('已取消音频 AI 扒谱');
        } else if (!isPageClosing()) {
          if (inBackground && !isPageClosing()) $('qyJob').click();
          if (progText) progText.textContent = `扒谱失败：${err?.message || err}`;
          setStatusText(`音频 AI 扒谱失败: ${err?.message || err}`);
        }
      } finally {
        if (!audioTranscribeAbort || audioTranscribeAbort === run) {
          inBackground=false;
          $('qyJob').classList.add('hidden');
          $('qyBackground').classList.add('hidden');
          $('keepOriginal').disabled=false;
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
    recent: () => recentSource,
    dispose: abortActiveTranscription
  };
}
