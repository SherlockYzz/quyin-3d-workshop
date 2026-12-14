/**
 * Stage Video Capture, Lossless WAV Recorder, Multi-Track Looper UI,
 * SMF MIDI Export & URL Preset Sharing Controller.
 */

import { getInstrument } from '../instruments/registry.js';
import { StageVideoRecorder, encodeSmfMidi } from '../audio/recorders.js';

export function createCaptureShareController({
  $,
  signal,
  audio,
  stage,
  playback,
  looper,
  sessionMidiEvents,
  fmtTime,
  downloadBlob,
  setStatusText,
  isPageClosing,
  getCurrentInst,
  getEnsembleInsts,
  getEnsemblePlayStyle,
  isEnsembleActive,
  getActiveScale,
  getStudio
}) {
  const videoRecorder = new StageVideoRecorder({
    onTick: (ms) => {
      if ($('btnStopCinema')) {
        $('btnStopCinema').dataset.ico = 'stop';
        $('btnStopCinema').textContent = `停止录制 ${fmtTime(ms)}`;
      }
      getStudio?.()?.updateVideoRecTick?.(ms);
    },
    onFinish: (blob, meta = {}) => {
      document.body.classList.remove('cinema-capture');
      $('cinemaBar')?.classList.add('hidden');
      if ($('btnRecVideo')) {
        $('btnRecVideo').classList.remove('recording');
        $('btnRecVideo').dataset.ico = 'film';
        $('btnRecVideo').textContent = '录屏';
      }
      getStudio?.()?.handleVideoRecFinish?.(blob, meta);
      if (blob) {
        const ext = meta.ext || 'webm';
        const tag = isEnsembleActive() ? `ensemble_${getEnsembleInsts().length}inst` : getCurrentInst();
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
      if (!ok) {
        setStatusText('当前浏览器暂不支持舞台视频录制');
        return;
      }
      document.body.classList.add('cinema-capture');
      $('cinemaBar')?.classList.remove('hidden');
      if ($('btnRecVideo')) {
        $('btnRecVideo').classList.add('recording');
        $('btnRecVideo').dataset.ico = 'stop';
        $('btnRecVideo').textContent = '录屏中';
      }
      setStatusText('已进入纯净 3D 舞台录屏模式 (60fps + 立体声)');
    } else {
      videoRecorder.stop();
    }
  }

  let recBusy = false;
  async function handleRecordToggle() {
    if (recBusy) return;
    const b1 = $('btnRec');
    const b2 = $('btnRecMobile');
    const bTool = $('btnToolRecWav');
    const w1 = $('btnExportWav');
    const w2 = $('btnExportWavMobile');
    if (!audio.isRecording) {
      recBusy = true;
      try {
        if (w1) w1.disabled = true;
        if (w2) w2.disabled = true;
        const started = await audio.startRecording();
        if (!started || isPageClosing()) {
          if (w1) w1.disabled = !audio.recordedBlob;
          if (w2) w2.disabled = !audio.recordedBlob;
          return;
        }
        b1?.classList.add('recording');
        b2?.classList.add('recording');
        bTool?.classList.add('active');
        if (b1) { b1.dataset.ico = 'stop'; b1.textContent = '00:00'; }
        if (b2) b2.textContent = '00:00';
        if (bTool) { bTool.dataset.ico = 'stop'; bTool.textContent = '停止 WAV 录制 (00:00)'; }
      } finally {
        recBusy = false;
      }
    } else {
      recBusy = true;
      let blob = null;
      try {
        blob = await audio.stopRecording();
      } finally {
        recBusy = false;
      }
      b1?.classList.remove('recording');
      b2?.classList.remove('recording');
      bTool?.classList.remove('active');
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
    const tag = isEnsembleActive() ? `ensemble_${getEnsembleInsts().length}inst` : getCurrentInst();
    downloadBlob(audio.recordedBlob, `quyin_${tag}_${Date.now().toString().slice(-5)}.wav`);
  }

  function init() {
    $('btnRecVideo')?.addEventListener('click', toggleVideoRecord, { signal });
    $('btnStopCinema')?.addEventListener('click', () => videoRecorder.stop(), { signal });
    $('btnRec')?.addEventListener('click', handleRecordToggle, { signal });
    $('btnRecMobile')?.addEventListener('click', handleRecordToggle, { signal });
    $('btnExportWav')?.addEventListener('click', handleExportWav, { signal });
    $('btnExportWavMobile')?.addEventListener('click', handleExportWav, { signal });

    $('btnLooperRec')?.addEventListener('click', () => {
      const cur = getCurrentInst();
      looper.startOverdub(cur, getInstrument(cur).label);
    }, { signal });
    $('btnLooperPlay')?.addEventListener('click', () => looper.togglePlayback(), { signal });
    $('btnLooperUndo')?.addEventListener('click', () => looper.undoLastTrack(), { signal });
    $('btnLooperClear')?.addEventListener('click', () => looper.clearAll(), { signal });
    $('looperBars')?.addEventListener('change', e => looper.setBars(e.target.value), { signal });
    $('looperQuantize')?.addEventListener('change', e => looper.setQuantize(e.target.value), { signal });

    $('btnExportMidi')?.addEventListener('click', () => {
      const cur = getCurrentInst();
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
        blob = encodeSmfMidi([{ inst: cur, name: cur, events: normalized }], {
          bpm: audio.metroBpm,
          beatsPerBar: audio.metroBeatsPerBar
        });
      }
      if (!blob) {
        setStatusText('暂无可导出的手弹或 Looper 音符，先弹几下或用 Looper 叠录即可导出 .MID');
        return;
      }
      downloadBlob(blob, `quyin_${cur}_${Date.now().toString().slice(-5)}.mid`);
      setStatusText('已导出标准多轨 MIDI (.mid) 文件，可直接拖回工坊或导入 DAW 编曲');
    }, { signal });

    $('btnSharePreset')?.addEventListener('click', async () => {
      const payload = {
        i: getCurrentInst(),
        t: stage.currentTheme,
        s: audio.currentSpace,
        l: audio.layerInst,
        lm: Math.round(audio.layerMix * 100),
        tr: audio.transpose,
        a4: audio.tuningA4,
        tp: audio.temperament,
        sc: getActiveScale(),
        d: playback.activeKey || '',
        en: isEnsembleActive() ? getEnsembleInsts() : undefined,
        es: isEnsembleActive() ? getEnsemblePlayStyle() : undefined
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
    }, { signal });
  }

  function dispose() {
    videoRecorder.dispose();
  }

  return {
    init,
    videoRecorder,
    toggleVideoRecord,
    handleRecordToggle,
    dispose
  };
}
