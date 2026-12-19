/**
 * Studio Modals, Concert Setlist & Live Utility Panels Controller:
 * Connects the following high-value v3.3 features to clean native `<dialog>` & drawer tabs:
 * 1. Text Jianpu & Chord Quick Composer (`#jianpuDialog`)
 * 2. Video Export Studio (`#exportStudioDialog`: 16:9 / 9:16 + Title/Spectrum/Subtitles + MP4/WebM)
 * 3. Concert Setlist Continuous Playback + Intermission Title Curtain (`#concertCurtain`)
 * 4. Style Auto-Arranger Panel
 * 5. Real-Time Microphone 3D Tuner & Acoustic Practice Panel
 */

import { JIANPU_PRESETS, parseJianpuText, recognizeJianpuImage } from '../midi/jianpu-parser.js';
import { ARRANGER_STYLES } from '../audio/arranger.js';
import { encodeSmfMidi, StageVideoRecorder } from '../audio/recorders.js';
import { BUILTIN_MIDIS } from '../midi/repertoire.js';
import { getInstrument } from '../instruments/registry.js';

export const CONCERT_PROGRAMS = [
  {
    id: 'eastern_poetry',
    label: '东方诗韵独奏会',
    desc: '古筝与竹笛的典雅东方雅集',
    items: [
      { key: 'jasmine', theme: 'spring_sakura' },
      { key: 'gusu', theme: 'moon_sakura' },
      { key: 'blue_and_white', theme: 'emerald' },
      { key: 'bubugao', theme: 'gold' }
    ]
  },
  {
    id: 'classical_gala',
    label: '古典浪漫音乐会',
    desc: '钢琴、小提琴、竖琴与圆号名曲连演',
    items: [
      { key: 'moonlight', theme: 'mirror_lake' },
      { key: 'vivaldi_spring', theme: 'gold' },
      { key: 'canon_harp', theme: 'spring_sakura' },
      { key: 'mozart_horn_rondo', theme: 'baroque_library' },
      { key: 'the_swan', theme: 'moon_sakura' }
    ]
  },
  {
    id: 'jrock_live',
    label: '轻音燃曲 Live',
    desc: '电吉他与原声架子鼓的剧场现场',
    items: [
      { key: 'drum_rock_groove', theme: 'gold' },
      { key: 'seishun_complex', theme: 'mirror_lake' },
      { key: 'fuwa_fuwa_time', theme: 'spring_sakura' },
      { key: 'guitar_loneliness_blue_planet', theme: 'moon_sakura' },
      { key: 'sparkle', theme: 'mirror_lake' }
    ]
  }
];

/**
 * Safari fallback for `<dialog closedby="any">`: closes modal dialog when clicking the backdrop outside its box.
 */
export function enableDialogLightDismissFallback(dialogEl) {
  if (!dialogEl) return;
  if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) return;
  let downOnBackdrop = false;
  dialogEl.addEventListener('pointerdown', (e) => {
    if (e.target !== dialogEl) { downOnBackdrop = false; return; }
    const rect = dialogEl.getBoundingClientRect();
    const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    downOnBackdrop = !inside;
  });
  dialogEl.addEventListener('click', (e) => {
    const wasBackdrop = downOnBackdrop;
    downOnBackdrop = false;
    if (!wasBackdrop || e.target !== dialogEl) return;
    const rect = dialogEl.getBoundingClientRect();
    const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    if (!inside) dialogEl.close();
  });
}

export function createStudioController(ctx) {
  const {
    audio,
    playback,
    looper,
    arranger,
    tuner,
    videoRecorder,
    stage,
    getState,
    playPieceKey,
    loadRawSequence,
    setTheme,
    setStatus,
    downloadBlob,
    onTempoMetaSync,
    onVideoRecStateChange,
    abortSignal
  } = ctx;

  const evOpts = abortSignal ? { signal: abortSignal } : undefined;
  const $ = (id) => document.getElementById(id);

  // ============================================================
  // 1. JIANPU & CHORD QUICK COMPOSER DIALOG
  // ============================================================
  const jianpuDialog = $('jianpuDialog');
  const jianpuTextEl = $('jianpuText');
  const jianpuKeySel = $('jianpuKeySel');
  const jianpuBpmEl = $('jianpuBpm');
  const jianpuInstSel = $('jianpuInstSel');
  const jianpuPreviewInfo = $('jianpuPreviewInfo');
  const jianpuPresetsEl = $('jianpuPresets');

  const imageBox = $('jianpuImageBox');
  const imageInput = $('jianpuImageFile');
  const imagePreview = $('jianpuImagePreview');
  const imageStatus = $('jianpuImageStatus');
  const imageText = $('jianpuImageText');
  const imageFormat = $('scoreImageFormat');
  let imageMode = false, imageJob = null, imageFile = null, imageUrl = '';
  let imageBeats = 4, imageTitle = '图片识谱';
  const settings = () => [jianpuKeySel.value,jianpuBpmEl.value,jianpuInstSel.value];
  let textSettings, imageSettings;
  enableDialogLightDismissFallback(jianpuDialog);

  function parseCurrentJianpu() {
    const text = (imageMode ? imageText : jianpuTextEl)?.value || '';
    const keySig = jianpuKeySel?.value || 'C';
    const bpm = Number(jianpuBpmEl?.value) || 100;
    return parseJianpuText(text, { keySig, bpm, beatsPerBar: imageMode ? imageBeats : 4 });
  }

  function updateJianpuPreview() {
    if (!jianpuPreviewInfo) return;
    const parsed = parseCurrentJianpu();
    for (const id of ['btnJianpuPlay','btnJianpuToLooper','btnJianpuExportMid']) {
      $(id).disabled = !!imageJob || !parsed.noteCount;
    }
    const sec = (parsed.durationMs / 1000).toFixed(1);
    jianpuPreviewInfo.textContent = parsed.noteCount > 0
      ? `已识别 ${parsed.noteCount} 个音符 · ${parsed.barCount} 小节 · 约 ${sec}s`
      : '输入数字 1–7 即可谱曲（支持 [1 3 5] 和弦、/ 八分、- 延音）';
  }

  function loadJianpuPreset(preset) {
    if (!preset) return;
    if (jianpuTextEl) jianpuTextEl.value = preset.text;
    if (jianpuKeySel) jianpuKeySel.value = preset.keySig || 'C';
    if (jianpuBpmEl) jianpuBpmEl.value = String(preset.bpm || 100);
    if (jianpuInstSel) jianpuInstSel.value = preset.inst || 'piano';
    updateJianpuPreview();
  }

  if (jianpuPresetsEl) {
    jianpuPresetsEl.innerHTML = '';
    JIANPU_PRESETS.forEach((p, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini-pill';
      btn.textContent = p.title;
      btn.addEventListener('click', () => loadJianpuPreset(p), evOpts);
      jianpuPresetsEl.appendChild(btn);
      if (idx === 0 && jianpuTextEl && !jianpuTextEl.value.trim()) {
        loadJianpuPreset(p);
      }
    });
  }

  function releasePreview() {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = '';
    imagePreview.removeAttribute('src');
    imagePreview.hidden = true;
  }

  async function importScoreImage(file) {
    if (!file) return;
    audio.unlock();
    imageJob?.abort();
    const job = new AbortController();
    imageJob = job;
    imageFile = null;
    imageText.value = '';
    imageText.readOnly = true;
    imageStatus.textContent = '正在本地识别谱面…';
    imageBeats = 4;
    $('scoreImageName').textContent = '选择图片或拖到这里';
    releasePreview();
    updateJianpuPreview();
    let autoPlay = false;
    try {
      if (file.size > 12*1024*1024 || !/^image\/(png|jpeg|webp)$/i.test(file.type))
        throw new Error('请上传不超过 12 MB 的 PNG、JPEG 或 WebP 图片。');
      imageFile = file;
      imageTitle = file.name.replace(/\.[^.]+$/, '') || '图片识谱';
      $('scoreImageName').textContent = file.name;
      imageUrl = URL.createObjectURL(file);
      imagePreview.src = imageUrl;
      imagePreview.hidden = false;
      const result = await recognizeJianpuImage(file, {
        signal:job.signal, format:imageFormat.value,
        onProgress:msg => { if (job === imageJob) imageStatus.textContent = msg; }
      });
      if (job !== imageJob || !jianpuDialog.open) return;
      if (!result.text || !/[1-7]/.test(result.text)) throw new Error('没有读到可演奏的音符。');
      imageText.value = result.text.trim();
      imageBeats = result.beatsPerBar || 4;
      if (result.kind === '五线谱') jianpuKeySel.value = 'C';
      const parsed = parseCurrentJianpu();
      const caution = result.warnings.length || parsed.noteCount < 3;
      imageStatus.textContent = [result.kind+' · '+parsed.noteCount+' 个音符', ...result.warnings,
        caution ? '请先校对，再点「3D 舞台演奏」。' : '可直接编辑下方简谱。'].join(' ');
      autoPlay = !caution && $('scoreImageAutoPlay').checked;
    } catch (err) {
      if (job === imageJob) imageStatus.textContent = err.message || '图片识谱失败，请换一张清晰的谱图。';
    } finally {
      if (job === imageJob) {
        imageJob = null;
        imageText.readOnly = false;
        updateJianpuPreview();
      }
    }
    if (autoPlay && jianpuDialog.open && imageMode && !imageJob) await playScore();
  }

  imageInput.addEventListener('change', () => {
    const file = imageInput.files?.[0];
    imageInput.value = '';
    void importScoreImage(file);
  },evOpts);
  imageFormat.addEventListener('change', () => {
    if (imageFile) void importScoreImage(imageFile);
  },evOpts);
  imageText.addEventListener('input',updateJianpuPreview,evOpts);
  function cancelImageJob() {
    imageJob?.abort();
    imageJob = null;
    imageText.readOnly = false;
    releasePreview();
    imageFile = null;
  }
  jianpuDialog.addEventListener('close', () => {
    if (jianpuDialog.open) return;
    if (imageJob) imageStatus.textContent = '已取消识谱。';
    $('scoreImageName').textContent = '选择图片或拖到这里';
    cancelImageJob();
  },evOpts);
  abortSignal?.addEventListener('abort',cancelImageJob,{once:true});

  jianpuTextEl?.addEventListener('input', updateJianpuPreview, evOpts);
  jianpuKeySel?.addEventListener('change', updateJianpuPreview, evOpts);
  jianpuBpmEl?.addEventListener('input', updateJianpuPreview, evOpts);

  async function playScore() {
    if (imageJob) return;
    const parsed = parseCurrentJianpu();
    if (!parsed.events.length) return;
    audio.unlock();
    const inst = jianpuInstSel?.value || getState().currentInst || 'piano';
    const title = imageMode ? imageTitle : '简谱快写';
    try {
      audio.setMetronomeBpm(parsed.meta.bpm);
      onTempoMetaSync?.({ bpm: parsed.meta.bpm, beatsPerBar: parsed.meta.beatsPerBar });
      await loadRawSequence(parsed.events, {
        ...parsed.meta, inst, source:imageMode ? 'image_score' : 'jianpu',
        title: title+' (1='+parsed.meta.keySig+' · '+parsed.meta.bpm+' BPM)'
      });
      jianpuDialog.close();
      setStatus('正在演奏 '+title+' · '+parsed.noteCount+' 音符');
    } catch (error) {
      const message = '演奏失败，请重试。'+(error.message || '');
      if (imageMode) imageStatus.textContent = message;
      setStatus(message);
    }
  }
  $('btnJianpuPlay').addEventListener('click', playScore, evOpts);

  $('btnJianpuToLooper')?.addEventListener('click', () => {
    const parsed = parseCurrentJianpu();
    if (!parsed.events.length) {
      setStatus('简谱内容为空，无法加入循环器');
      return;
    }
    audio.unlock();
    const inst = jianpuInstSel?.value || getState().currentInst || 'piano';
    const instLabel = getInstrument(inst)?.label || inst;
    audio.setMetronomeBpm(parsed.meta.bpm);
    onTempoMetaSync?.({ bpm: parsed.meta.bpm, beatsPerBar: parsed.meta.beatsPerBar });
    looper.addImportedTrack({
      inst,
      name: `简谱·${instLabel}`,
      events: parsed.events,
      durationMs: parsed.durationMs
    });
    if (!looper.isPlaying) looper.startPlayback();
    jianpuDialog?.close();
    setStatus(`已将简谱写入一人乐队 (${instLabel}) 并启动循环`);
  }, evOpts);

  $('btnJianpuExportMid')?.addEventListener('click', () => {
    const parsed = parseCurrentJianpu();
    if (!parsed.events.length) {
      setStatus('简谱内容为空，无法导出 MIDI');
      return;
    }
    const inst = jianpuInstSel?.value || getState().currentInst || 'piano';
    const blob = encodeSmfMidi([{ inst, name: `Jianpu_${inst}`, events: parsed.events }], {
      bpm: parsed.meta.bpm,
      beatsPerBar: parsed.meta.beatsPerBar
    });
    if (blob) {
      downloadBlob(blob, `quyin-jianpu-${inst}.mid`);
      setStatus('已导出标准 .mid 简谱工程文件');
    }
  }, evOpts);

  $('btnJianpuClose')?.addEventListener('click', () => jianpuDialog?.close(), evOpts);

  // ============================================================
  // 2. VIDEO EXPORT STUDIO DIALOG (16:9 / 9:16 COMPOSITOR)
  // ============================================================
  const exportDialog = $('exportStudioDialog');
  const exportAspectInputs = () => exportDialog ? [...exportDialog.querySelectorAll('[data-export-aspect]')] : [];
  const exportTitleChk = $('expShowTitle');
  const exportSpecChk = $('expShowSpec');
  const exportSubChk = $('expShowSub');
  const exportFormatBadge = $('expFormatBadge');
  const exportStatusText = $('expStatusText');
  const btnExpRecord = $('btnExpToggleRecord');
  const btnExpDownload = $('btnExpDownload');
  let selectedAspect = '16:9';
  let recordedAspect = '16:9';
  let lastVideoExt = 'webm';

  enableDialogLightDismissFallback(exportDialog);

  function refreshExportFormatBadge() {
    const supported = StageVideoRecorder.isSupported();
    if (btnExpRecord) btnExpRecord.disabled = !supported;
    const openExportBtn = $('btnOpenExport');
    if (openExportBtn && !supported) {
      openExportBtn.disabled = true;
      openExportBtn.title = '当前浏览器不支持 MediaRecorder 视频录制';
    }
    if (!exportFormatBadge) return;
    const fmt = StageVideoRecorder.getPreferredFormat();
    exportFormatBadge.textContent = supported
      ? `输出封装：${fmt.label}`
      : '当前浏览器不支持视频直录';
  }
  refreshExportFormatBadge();

  exportAspectInputs().forEach(btn => {
    btn.addEventListener('click', () => {
      selectedAspect = btn.dataset.exportAspect === '9:16' ? '9:16' : '16:9';
      exportAspectInputs().forEach(b => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }, evOpts);
  });

  function startCompositeVideoRecording() {
    if (!StageVideoRecorder.isSupported()) {
      setStatus('当前浏览器不支持 MediaRecorder 视频录制');
      return false;
    }
    audio.unlock();
    const canvasEl = stage.renderer?.domElement;
    const stream = audio.getMediaStream();
    if (!canvasEl) return false;

    const title=$('expCustomTitle').value.trim(),sub=$('expCustomSub').value.trim();
    const lyrics=$('expLyrics').value.split(/\r?\n/).map(s=>s.trim().match(/^(\d+(?:\.\d+)?)\s+(.+)$/))
      .filter(Boolean).map(m=>({at:Number(m[1])*1000,text:m[2]})).sort((a,b)=>a.at-b.at);
    const started=performance.now();
    const ok = videoRecorder.start(canvasEl, stream, {
      compose: true,
      compact: $('expSize').value==='hd' || ($('expSize').value==='auto' && stage.quality==='eco'),
      aspect: selectedAspect,
      showTitleCard: exportTitleChk ? exportTitleChk.checked : true,
      showSpectrum: exportSpecChk ? exportSpecChk.checked : true,
      showSubtitles: exportSubChk ? exportSubChk.checked : true,
      getOverlayState: () => {
        const st = getState();
        const instDef = getInstrument(st.currentInst);
        const pieceTitle = playback.title || (st.ensembleInsts.length > 1 ? `交响合奏 · ${st.ensembleInsts.length} 件乐器` : `${instDef?.name || '穹音演奏'}`);
        const subtitle = `${instDef?.label || ''} · ${st.themeLabel || '绯红音乐厅'}`;
        return {
          title: title||pieceTitle,
          subtitle: sub||subtitle,
          noteLabel: lyrics.findLast(line=>line.at<=(playback.isPlaying?playback.playheadMs:performance.now()-started))?.text || st.liveNoteText || '',
          spectrum: audio.getSpectrumData()
        };
      }
    });
    if (ok) {
      recordedAspect = selectedAspect;
      if (btnExpDownload) btnExpDownload.disabled = true;
      exportDialog?.close();
      document.body.classList.add('cinema-capture');
      $('cinemaBar')?.classList.remove('hidden');
      onVideoRecStateChange?.(true, recordedAspect);
      setStatus(`正在录制 ${recordedAspect} 音乐会成片… 点击右下角「■ 停止录制」结束并导出`);
    }
    return ok;
  }

  btnExpRecord?.addEventListener('click', () => {
    if (videoRecorder.isRecording) {
      videoRecorder.stop();
    } else {
      startCompositeVideoRecording();
    }
  }, evOpts);

  btnExpDownload?.addEventListener('click', () => {
    if (videoRecorder.blob) {
      downloadBlob(videoRecorder.blob, `quyin-concert-${recordedAspect.replace(':', 'x')}.${lastVideoExt}`);
    }
  }, evOpts);

  $('btnExpClose')?.addEventListener('click', () => exportDialog?.close(), evOpts);

  // ============================================================
  // 3. CONCERT SETLIST CONTINUOUS PLAYBACK + INTERMISSION CURTAIN
  // ============================================================
  const setlistProgramSel = $('setlistProgramSel');
  const setlistListEl = $('setlistList');
  const btnSetlistStart = $('btnSetlistStart');
  const btnSetlistNext = $('btnSetlistNext');
  const btnSetlistAddCur = $('btnSetlistAddCur');
  const curtainEl = $('concertCurtain');
  const curtainStepEl = $('curtainStep');
  const curtainTitleEl = $('curtainTitle');
  const curtainMetaEl = $('curtainMeta');

  let setlistQueue = CONCERT_PROGRAMS[0].items.map(item => ({ ...item }));
  let setlistActive = false;
  let setlistIndex = -1;
  let curtainTimer = null;
  let setlistNextTimer = null;

  if (setlistProgramSel) {
    setlistProgramSel.innerHTML = '';
    CONCERT_PROGRAMS.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      setlistProgramSel.appendChild(opt);
    });
    setlistProgramSel.addEventListener('change', () => {
      const prog = CONCERT_PROGRAMS.find(p => p.id === setlistProgramSel.value);
      if (prog) {
        stopSetlist(false);
        setlistQueue = prog.items.map(i => ({ ...i }));
        renderSetlist();
      }
    }, evOpts);
  }

  function renderSetlist() {
    if (!setlistListEl) return;
    setlistListEl.innerHTML = '';
    if (!setlistQueue.length) {
      const empty = document.createElement('div');
      empty.className = 'hint-mini';
      empty.textContent = '节目单为空，可点击「加入当前曲目」编排。';
      setlistListEl.appendChild(empty);
    } else {
      setlistQueue.forEach((item, idx) => {
        const piece = BUILTIN_MIDIS[item.key];
        if (!piece) return;
        const row = document.createElement('div');
        row.className = `setlist-row${setlistActive && idx === setlistIndex ? ' playing' : ''}`;
        row.tabIndex = 0;
        row.setAttribute('role', 'button');

        const num = document.createElement('span');
        num.className = 'setlist-num';
        num.textContent = String(idx + 1).padStart(2, '0');

        const title = document.createElement('span');
        title.className = 'setlist-title';
        title.textContent = piece.title;

        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'setlist-rm';
        rm.textContent = '×';
        rm.setAttribute('aria-label', `移出 ${piece.title}`);
        rm.title = '移出节目单';
        rm.addEventListener('click', (e) => {
          e.stopPropagation();
          const wasPlayingThis = setlistActive && idx === setlistIndex;
          setlistQueue.splice(idx, 1);
          if (wasPlayingThis) {
            if (setlistQueue.length > 0) {
              playSetlistIndex(idx % setlistQueue.length).catch(() => {});
            } else {
              stopSetlist(true);
            }
            return;
          }
          if (setlistIndex > idx) setlistIndex--;
          renderSetlist();
        }, evOpts);

        const activateRow = () => {
          setlistActive = true;
          playSetlistIndex(idx).catch(() => {});
        };
        row.addEventListener('click', activateRow, evOpts);
        row.addEventListener('keydown', (e) => {
          if (e.target !== row) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
          }
          if (e.key === 'Enter') activateRow();
        }, evOpts);
        row.addEventListener('keyup', (e) => {
          if (e.target !== row) return;
          if (e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            activateRow();
          }
        }, evOpts);

        row.append(num, title, rm);
        setlistListEl.appendChild(row);
      });
    }
    if (btnSetlistStart) {
      btnSetlistStart.dataset.ico = setlistActive ? 'stop' : 'play';
      btnSetlistStart.textContent = setlistActive ? '结束演出' : '开始连演';
      btnSetlistStart.classList.toggle('active', setlistActive);
    }
    if (btnSetlistNext) {
      btnSetlistNext.disabled = !setlistActive || setlistQueue.length <= 1;
    }
  }

  function showConcertCurtain(stepLabel, title, meta) {
    if (!curtainEl) return;
    if (curtainTimer) { clearTimeout(curtainTimer); curtainTimer = null; }
    if (curtainStepEl) curtainStepEl.textContent = stepLabel;
    if (curtainTitleEl) curtainTitleEl.textContent = title;
    if (curtainMetaEl) curtainMetaEl.textContent = meta;
    curtainEl.classList.add('show');
    curtainTimer = setTimeout(() => {
      curtainEl.classList.remove('show');
      curtainTimer = null;
    }, 2400);
  }

  async function playSetlistIndex(idx) {
    if (!setlistQueue.length) return;
    if (idx >= setlistQueue.length) {
      stopSetlist(false);
      setStatus('本场音乐会节目单已全部演奏完毕');
      return;
    }
    setlistIndex = idx;
    renderSetlist();
    const item = setlistQueue[idx];
    const piece = BUILTIN_MIDIS[item.key];
    if (!piece) return;

    const instDef = getInstrument(piece.inst);
    if (item.theme) setTheme(item.theme);
    showConcertCurtain(
      `PROGRAM ${idx + 1} / ${setlistQueue.length}`,
      piece.title,
      `${instDef?.name || piece.tag} · ${piece.bpm} BPM`
    );
    await playPieceKey(item.key, { fromSetlist: true });
    if (!setlistActive || setlistIndex !== idx) return;
  }

  function stopSetlist(stopAudio = false) {
    setlistActive = false;
    setlistIndex = -1;
    if (setlistNextTimer) { clearTimeout(setlistNextTimer); setlistNextTimer = null; }
    if (curtainTimer) { clearTimeout(curtainTimer); curtainTimer = null; }
    curtainEl?.classList.remove('show');
    if (stopAudio && playback.isPlaying) playback.stop(false);
    renderSetlist();
  }

  btnSetlistStart?.addEventListener('click', () => {
    if (setlistActive) {
      stopSetlist(true);
    } else if (setlistQueue.length > 0) {
      setlistActive = true;
      playSetlistIndex(0).catch(() => {});
    }
  }, evOpts);

  btnSetlistNext?.addEventListener('click', () => {
    if (setlistActive) playSetlistIndex(setlistIndex + 1).catch(() => {});
  }, evOpts);

  btnSetlistAddCur?.addEventListener('click', () => {
    const key = playback.activeKey;
    if (!key || !BUILTIN_MIDIS[key]) {
      setStatus('请先从曲库选择一首内置曲目，再加入节目单');
      return;
    }
    setlistQueue.push({ key, theme: getState().currentTheme || 'gold' });
    renderSetlist();
    setStatus(`已将 ${BUILTIN_MIDIS[key].title} 加入音乐会节目单`);
  }, evOpts);

  renderSetlist();

  // ============================================================
  // 4. SMART AUTO-ARRANGER PANEL
  // ============================================================
  const arrStyleSel = $('arrStyleSel');
  const btnArrToggle = $('btnArrToggle');
  const btnArrFill = $('btnArrFill');
  const btnArrLatch = $('btnArrLatch');
  const arrVolSlider = $('arrVolSlider');
  const arrVolVal = $('arrVolVal');
  const arrChordBadge = $('arrChordBadge');

  if (arrStyleSel) {
    arrStyleSel.innerHTML = '';
    ARRANGER_STYLES.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.label} (${s.defaultBpm} BPM)`;
      arrStyleSel.appendChild(opt);
    });
    arrStyleSel.addEventListener('change', () => {
      arranger.setStyle(arrStyleSel.value);
      const st = arranger.getStyle();
      audio.setMetronomeBpm(st.defaultBpm);
      audio.setMetronomeSignature(st.beatsPerBar);
      onTempoMetaSync?.({ bpm: st.defaultBpm, beatsPerBar: st.beatsPerBar });
    }, evOpts);
  }

  btnArrToggle?.addEventListener('click', () => {
    arranger.toggle();
    if (arranger.isRunning) {
      setStatus(`智能伴奏已启动 (${arranger.getStyle().label}) · 点击下方和弦垫随时切和声`);
    }
  }, evOpts);

  btnArrFill?.addEventListener('click', () => {
    arranger.triggerFill();
    setStatus('已预约小节过门加花 (Fill-In)');
  }, evOpts);

  btnArrLatch?.addEventListener('click', () => {
    arranger.setLatch(!arranger.latch);
  }, evOpts);

  arrVolSlider?.addEventListener('input', () => {
    const v = Number(arrVolSlider.value) / 100;
    arranger.setVolume(v);
    if (arrVolVal) arrVolVal.textContent = `${arrVolSlider.value}%`;
  }, evOpts);

  // ============================================================
  // 5. REAL-TIME 3D MICROPHONE TUNER & ACOUSTIC PRACTICE PANEL
  // ============================================================
  const btnTunerToggle = $('btnTunerToggle');
  const btnTunerBridge = $('btnTunerBridge');
  const tunerNoteEl = $('tunerNote');
  const tunerFreqEl = $('tunerFreq');
  const tunerCentsEl = $('tunerCents');
  const tunerNeedleEl = $('tunerNeedle');
  const tunerStatusEl = $('tunerStatus');

  btnTunerToggle?.addEventListener('click', async () => {
    await tuner.toggle();
  }, evOpts);

  btnTunerBridge?.addEventListener('click', () => {
    tuner.setPracticeBridge(!tuner.practiceBridge);
  }, evOpts);

  function updateTunerPitch(reading) {
    if (!reading) {
      if (tunerNoteEl) tunerNoteEl.textContent = '--';
      if (tunerFreqEl) tunerFreqEl.textContent = '等待拾音…';
      if (tunerCentsEl) { tunerCentsEl.textContent = '0 ¢'; tunerCentsEl.className = 'tuner-cents'; }
      if (tunerNeedleEl) tunerNeedleEl.style.transform = 'translateX(-50%)';
      return;
    }
    if (tunerNoteEl) tunerNoteEl.textContent = reading.noteName;
    if (tunerFreqEl) tunerFreqEl.textContent = `${reading.freq.toFixed(1)} Hz`;
    const inTune = Math.abs(reading.cents) <= 7;
    if (tunerCentsEl) {
      tunerCentsEl.textContent = `${reading.cents > 0 ? '+' : ''}${reading.cents} ¢`;
      tunerCentsEl.className = `tuner-cents${inTune ? ' in-tune' : ''}`;
    }
    if (tunerNeedleEl) {
      const trackW = tunerNeedleEl.parentElement?.clientWidth || 200;
      const offsetPx = Math.max(-0.46, Math.min(0.46, (reading.cents / 50) * 0.44)) * trackW;
      tunerNeedleEl.style.transform = `translate3d(calc(-50% + ${offsetPx.toFixed(1)}px), 0, 0)`;
      tunerNeedleEl.classList.toggle('in-tune', inTune);
    }
  }

  function updateTunerState(st) {
    if (btnTunerToggle) {
      btnTunerToggle.dataset.ico = st.active ? 'stop' : 'mic';
      btnTunerToggle.textContent = st.active ? '关闭拾音' : '开启麦克风调音';
      btnTunerToggle.classList.toggle('active', st.active);
    }
    if (btnTunerBridge) {
      btnTunerBridge.classList.toggle('active', st.practiceBridge);
      btnTunerBridge.textContent = st.practiceBridge ? '跟弹/听音桥接：开' : '跟弹/听音桥接：关';
    }
    if (tunerStatusEl) {
      tunerStatusEl.textContent = st.errorMsg
        ? st.errorMsg
        : (st.active ? '正在本地实时拾音（纯浏览器端计算，不上传音频）' : '支持真琴/人声调音与原声等音跟弹');
    }
  }

  function updateArrangerState(st) {
    if (btnArrToggle) {
      btnArrToggle.dataset.ico = st.isRunning ? 'stop' : 'play';
      btnArrToggle.textContent = st.isRunning ? '停止伴奏' : '启动伴奏';
      btnArrToggle.classList.toggle('active', st.isRunning);
    }
    if (btnArrLatch) {
      btnArrLatch.classList.toggle('active', st.latch);
      btnArrLatch.textContent = st.latch ? '和弦锁定：开' : '和弦锁定：关';
    }
    if (btnArrFill) {
      btnArrFill.disabled = !st.isRunning;
      btnArrFill.classList.toggle('active', st.fillPending);
    }
    if (arrChordBadge) arrChordBadge.textContent = `当前和声：${st.chordName}`;
  }

  function updateVideoRecTick(ms) {
    const s = Math.floor(ms / 1000);
    const label = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    if (btnExpRecord) {
      btnExpRecord.dataset.ico = 'stop';
      btnExpRecord.textContent = `停止录制 (${label})`;
      btnExpRecord.classList.add('recording');
    }
    if (exportStatusText) exportStatusText.textContent = `正在合成 ${recordedAspect} 音乐会成片 · ${label}`;
  }

  function handleVideoRecFinish(blob, meta = {}) {
    lastVideoExt = meta.ext || 'webm';
    onVideoRecStateChange?.(false, recordedAspect);
    if (btnExpRecord) {
      btnExpRecord.dataset.ico = 'record';
      btnExpRecord.textContent = '开始录制音乐会成片';
      btnExpRecord.classList.remove('recording');
    }
    if (btnExpDownload) btnExpDownload.disabled = !blob;
    if (exportStatusText) {
      exportStatusText.textContent = blob
        ? `成片已就绪 (${(blob.size / 1048576).toFixed(1)} MB · .${lastVideoExt})` +
          (meta.slow ? ' · 舞台帧率偏低，请开启硬件加速或选轻量画质再录制' : '')
        : '未捕获到有效画面';
    }
  }

  return {
    openJianpuDialog({ image = false, file = null } = {}) {
      if (imageMode !== image) {
        if (imageMode) imageSettings = settings();
        else textSettings = settings();
        const inst = getState().currentInst;
        const target = image ? (imageSettings || ['C','100', inst === 'drums' ? 'piano' : inst]) : textSettings;
        [jianpuKeySel.value,jianpuBpmEl.value,jianpuInstSel.value] = target;
      }
      imageMode = image;
      $('jianpuDialogTitle').textContent = image ? '上传谱子 · 图片识谱' : '文字简谱与和弦快写';
      imageBox.classList.toggle('hidden',!image);
      imageText.classList.toggle('hidden',!image);
      jianpuTextEl.classList.toggle('hidden',image);
      jianpuPresetsEl.classList.toggle('hidden',image);
      updateJianpuPreview();
      if (!jianpuDialog.open) jianpuDialog.showModal();
      jianpuDialog.querySelector('.dialog-body').scrollTop = 0;
      if (image && !file && imageText.value) imageStatus.textContent = '上次识别 · '+imageTitle+'，可继续编辑或更换图片。';
      if (image) imageInput.focus();
      if (image && file) void importScoreImage(file);
    },
    openExportDialog() {
      refreshExportFormatBadge();
      if (exportDialog && !exportDialog.open) exportDialog.showModal();
    },
    onPlaybackPieceEnded() {
      if (setlistActive) {
        if (setlistNextTimer) { clearTimeout(setlistNextTimer); setlistNextTimer = null; }
        setlistNextTimer = setTimeout(() => {
          setlistNextTimer = null;
          if (setlistActive) playSetlistIndex(setlistIndex + 1).catch(() => {});
        }, 700);
        return true;
      }
      return false;
    },
    onManualPieceSelected() {
      if (setlistActive) stopSetlist(false);
    },
    updateTunerPitch,
    updateTunerState,
    updateArrangerState,
    updateVideoRecTick,
    handleVideoRecFinish,
    dispose() {
      if (setlistNextTimer) { clearTimeout(setlistNextTimer); setlistNextTimer = null; }
      stopSetlist(false);
    }
  };
}
