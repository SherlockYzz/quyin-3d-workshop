"""
Local High-Speed Audio-to-MIDI Transcriber for QuYin 3D Instrument Workshop (V10.0).

Supports:
  1. `local_onnx`      — Spotify Basic Pitch (`vendor/basic-pitch/nmp.onnx`) via native ONNX Runtime + Density-Adaptive Decoder
  2. `local_hpss_band` — Frequency-selective attack-preserving HPSS + Basic Pitch ONNX + GM Ch.10 acoustic drums
  3. `piano_pedal`     — Optional ByteDance `piano_transcription_inference` (PyTorch CUDA, extracts exact piano velocity + CC64 sustain pedal)
  4. Song analysis   — Kim Vocal 2 separation, GAME singing transcription and Basic Pitch

Can be imported by `serve_workshop.py` or run directly from CLI:
  python scripts/local_transcriber.py input.mp3 --mode local_hpss_band --preset balanced
"""
from __future__ import annotations

import importlib.util
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ONNX_MODEL_PATH = os.path.join(ROOT, "vendor", "basic-pitch", "nmp.onnx")
VOCAL_MODEL = os.path.join(ROOT, "vendor", "vocals", "Kim_Vocal_2.onnx")
_VOCAL_SESSION = None

AUDIO_SAMPLE_RATE = 22050
FFT_HOP = 256
ANNOTATIONS_FPS = AUDIO_SAMPLE_RATE // FFT_HOP  # 86
AUDIO_WINDOW_LENGTH = 2
ANNOT_N_FRAMES = ANNOTATIONS_FPS * AUDIO_WINDOW_LENGTH  # 172
AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH - FFT_HOP  # 43844
N_OVERLAPPING_FRAMES = 30
N_OVERLAP_HALF = N_OVERLAPPING_FRAMES // 2  # 15
OVERLAP_LEN = N_OVERLAPPING_FRAMES * FFT_HOP  # 7680
# Only the 142 center frames survive cropping. Step by exactly those samples
# so the network, energy gate and output timestamps use the same clock.
HOP_SIZE = (ANNOT_N_FRAMES - N_OVERLAPPING_FRAMES) * FFT_HOP
MIDI_OFFSET = 21

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJOR_KEYS = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
MINOR_KEYS = ["Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "Bbm", "Bm"]
# Krumhansl-Schmuckler tonal profiles
KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

_SESSION_LOCK = threading.Lock()
_ORT_SESSION = None
_ORT_INPUT_NAME = None
_ORT_NOTE_OUT = None
_ORT_ONSET_OUT = None
_PIANO_PT_LOCK = threading.Lock()
_PIANO_PT_CACHE: Dict[str, Any] = {}
_SAFE_EXT_RE = re.compile(r"^\.[a-z0-9]{1,8}$")


def _has_pkg(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def _find_ffmpeg() -> Optional[str]:
    env_bin = os.environ.get("FFMPEG_PATH") or os.environ.get("FFMPEG_BIN")
    if env_bin and os.path.isfile(env_bin):
        return env_bin
    return shutil.which("ffmpeg")


_job = threading.local()


class TranscriptionCancelled(Exception):
    pass


def _progress(percent=None, stage=None):
    callback = getattr(_job, "report", None)
    if callback:
        callback(percent, stage)


def run_job(report, *args, **kw):
    _job.report = report
    try:
        _progress(4, "解码音频")
        data = transcribe_audio_bytes(*args, **kw)
        _progress(97, "整理音轨")
        return data
    finally:
        _job.report = None


def get_capabilities() -> Dict[str, Any]:
    has_np = _has_pkg("numpy")
    has_ort = _has_pkg("onnxruntime") and os.path.isfile(ONNX_MODEL_PATH)
    has_librosa = _has_pkg("librosa")
    has_sf = _has_pkg("soundfile")
    has_torch = _has_pkg("torch")
    has_piano_pt = _has_pkg("piano_transcription_inference") and has_torch
    ffmpeg_bin = _find_ffmpeg()

    gpu_name = None
    cuda_ok = False
    if has_torch:
        try:
            import torch  # type: ignore
            if torch.cuda.is_available():
                cuda_ok = True
                gpu_name = torch.cuda.get_device_name(0)
        except Exception:
            pass

    engines: List[Dict[str, Any]] = []
    if has_np and has_ort and (has_librosa or has_sf or ffmpeg_bin):
        engines.append({
            "id": "local_onnx",
            "label": "本地极速 AI（Basic Pitch ONNX · 独奏/纯音乐推荐）",
            "shortLabel": "本地独奏 AI",
            "multiTrack": False,
            "gpu": False,
        })
    if has_np and has_ort and has_librosa:
        engines.append({
            "id": "local_hpss_band",
            "label": "本地双轨分奏（原声与分离音交叉识别 · 鼓轨可选）",
            "shortLabel": "本地双轨分奏",
            "multiTrack": True,
            "gpu": False,
        })
    if has_piano_pt:
        engines.append({
            "id": "piano_pedal",
            "label": f"钢琴踏板大师（ByteDance{' · CUDA GPU' if cuda_ok else ''} · 精准力度+延音踏板）",
            "shortLabel": "钢琴大师+踏板",
            "multiTrack": False,
            "gpu": cuda_ok,
        })

    return {
        "jobProgress": True,
        "available": len(engines) > 0,
        "songAnalysis": any(e["id"] == "local_onnx" for e in engines),
        "vocalSeparation": has_ort and os.path.isfile(VOCAL_MODEL),
        "pianoArrangement": True,
        "singingTranscription": has_ort and all(os.path.isfile(os.path.join(ROOT, "vendor", "game", name+".onnx"))
                                                for name in ("encoder", "segmenter", "estimator", "bd2dur")),
        "ffmpeg": bool(ffmpeg_bin),
        "cuda": cuda_ok,
        "gpu": gpu_name,
        "engines": engines,
        "defaultEngine": "local_hpss_band" if any(e["id"] == "local_hpss_band" for e in engines) else (engines[0]["id"] if engines else None),
    }


def _get_ort_session():
    global _ORT_SESSION, _ORT_INPUT_NAME, _ORT_NOTE_OUT, _ORT_ONSET_OUT
    with _SESSION_LOCK:
        if _ORT_SESSION is not None:
            return _ORT_SESSION, _ORT_INPUT_NAME, _ORT_NOTE_OUT, _ORT_ONSET_OUT
        import onnxruntime as ort  # type: ignore
        providers = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider")
                     if p in ort.get_available_providers()]
        sess = ort.InferenceSession(ONNX_MODEL_PATH, providers=providers or ["CPUExecutionProvider"])
        in_name = sess.get_inputs()[0].name
        # Verified empirically on vendor/basic-pitch/nmp.onnx:
        # StatefulPartitionedCall:1 -> note frames [B,172,88]
        # StatefulPartitionedCall:2 -> onsets      [B,172,88]
        # StatefulPartitionedCall:0 -> contours    [B,172,264]
        out_names = [o.name for o in sess.get_outputs()]
        note_out = "StatefulPartitionedCall:1" if "StatefulPartitionedCall:1" in out_names else out_names[1]
        onset_out = "StatefulPartitionedCall:2" if "StatefulPartitionedCall:2" in out_names else out_names[0]
        _ORT_SESSION = sess
        _ORT_INPUT_NAME = in_name
        _ORT_NOTE_OUT = note_out
        _ORT_ONSET_OUT = onset_out
        return sess, in_name, note_out, onset_out


def _load_audio(audio_bytes: bytes, filename: str, target_sr: int = AUDIO_SAMPLE_RATE, max_sec: float = 420.0, stereo=False):
    import numpy as np  # type: ignore

    raw_ext = os.path.splitext(filename or "audio.mp3")[1].lower()
    ext = raw_ext if _SAFE_EXT_RE.match(raw_ext) else ".mp3"
    tmp_in = None
    try:
        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as f:
            f.write(audio_bytes)
            tmp_in = f.name

        # Prefer ffmpeg decode directly to raw mono float32 PCM over stdout (handles mp3/m4a/aac/ogg/flac/webm with zero soundfile dependency)
        ffmpeg_bin = _find_ffmpeg()
        if ffmpeg_bin:
            cmd = [
                ffmpeg_bin, "-v", "error",
                "-i", tmp_in,
                "-t", str(max_sec),
                "-ac", "2" if stereo else "1",
                "-ar", str(target_sr),
                "-f", "f32le",
                "-acodec", "pcm_f32le",
                "pipe:1",
            ]
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
            if res.returncode == 0 and len(res.stdout) >= 4:
                usable = (len(res.stdout) // 4) * 4
                y = np.frombuffer(res.stdout[:usable], dtype="<f4").copy()
                return (y.reshape(-1, 2) if stereo else y), int(target_sr)

        # Fallback: librosa / soundfile direct load (bounded to max_sec)
        if _has_pkg("librosa"):
            import librosa  # type: ignore
            y, sr = librosa.load(tmp_in, sr=target_sr, mono=not stereo, duration=max_sec)
            if stereo and y.ndim == 2:
                y = y[:2].T
            return np.asarray(y, dtype=np.float32), int(sr)
        if _has_pkg("soundfile"):
            import soundfile as sf  # type: ignore
            with sf.SoundFile(tmp_in) as sfh:
                sr = int(sfh.samplerate)
                max_frames = max(1, int(round(sr * max_sec)))
                y = sfh.read(frames=max_frames, dtype="float32", always_2d=False)
            if y.ndim > 1:
                y = y[:, :2] if stereo else y.mean(axis=1)
            if len(y) == 0:
                return np.zeros(0, dtype=np.float32), int(target_sr)
            if sr != target_sr:
                ratio = target_sr / float(sr)
                out_len = max(1, int(len(y) * ratio))
                idx = np.linspace(0, max(0, len(y) - 1), out_len, dtype=np.float32)
                src = np.arange(len(y), dtype=np.float32)
                y = np.apply_along_axis(lambda v: np.interp(idx, src, v), 0, y).astype(np.float32)
                sr = target_sr
            return np.asarray(y, dtype=np.float32), int(sr)
        raise RuntimeError("未找到可用的音频解码器（需要 ffmpeg / librosa / soundfile 之一）")
    finally:
        if tmp_in and os.path.isfile(tmp_in):
            try:
                os.remove(tmp_in)
            except OSError:
                pass


def _model_frame_to_sec(frame: int) -> float:
    return frame * FFT_HOP / AUDIO_SAMPLE_RATE


def _run_basic_pitch_onnx(y_22k) -> Tuple[Any, Any]:
    import numpy as np  # type: ignore

    sess, in_name, note_out, onset_out = _get_ort_session()
    peak = float(np.max(np.abs(y_22k))) if len(y_22k) > 0 else 0.0
    if peak > 1e-6:
        y_norm = (y_22k / peak).astype(np.float32)
    else:
        y_norm = y_22k.astype(np.float32)

    orig_len = len(y_norm)
    n_orig_frames = math.ceil(orig_len / FFT_HOP)
    if n_orig_frames <= 0:
        return np.zeros((0, 88), dtype=np.float32), np.zeros((0, 88), dtype=np.float32)

    padded = np.concatenate([np.zeros(OVERLAP_LEN // 2, dtype=np.float32), y_norm])
    windows = []
    for pos in range(0, orig_len, HOP_SIZE):
        chunk = padded[pos:pos + AUDIO_N_SAMPLES]
        if len(chunk) < AUDIO_N_SAMPLES:
            pad_buf = np.zeros(AUDIO_N_SAMPLES, dtype=np.float32)
            pad_buf[:len(chunk)] = chunk
            chunk = pad_buf
        windows.append(chunk)

    frames_chunks = []
    onsets_chunks = []
    batch_size = 8
    for i in range(0, len(windows), batch_size):
        _progress(58 + int(17 * i / len(windows)), "分析钢琴卷帘")
        batch = np.stack(windows[i:i + batch_size], axis=0)[:, :, None]  # [B, 43844, 1]
        note_arr, onset_arr = sess.run([note_out, onset_out], {in_name: batch})
        # Unwrap overlap [B, 15:-15, 88]
        note_u = note_arr[:, N_OVERLAP_HALF:-N_OVERLAP_HALF, :].reshape(-1, 88)
        onset_u = onset_arr[:, N_OVERLAP_HALF:-N_OVERLAP_HALF, :].reshape(-1, 88)
        frames_chunks.append(note_u)
        onsets_chunks.append(onset_u)

    frames = np.concatenate(frames_chunks, axis=0)[:n_orig_frames]
    onsets = np.concatenate(onsets_chunks, axis=0)[:n_orig_frames]
    return frames, onsets


def _moving_avg_1d(arr, half_win: int):
    import numpy as np  # type: ignore

    n = len(arr)
    if n == 0 or half_win <= 0:
        return arr.copy()
    k = 2 * half_win + 1
    pad = np.pad(arr, (half_win, half_win), mode="edge")
    cs = np.concatenate(([0.0], np.cumsum(pad, dtype=np.float64)))
    return ((cs[k:] - cs[:-k]) / float(k)).astype(np.float32)


def _compute_frame_rms(y, n_frames: int, hop: int = FFT_HOP, win: int = 512):
    import numpy as np  # type: ignore

    out = np.zeros(n_frames, dtype=np.float32)
    n_y = len(y)
    if n_y == 0 or n_frames == 0:
        return out
    y2 = y.astype(np.float64) ** 2
    cs = np.concatenate(([0.0], np.cumsum(y2)))
    half = win // 2
    for f in range(n_frames):
        c = f * hop
        a = max(0, c - half)
        b = min(n_y, c + half)
        if b > a:
            out[f] = math.sqrt((cs[b] - cs[a]) / float(b - a))
    return out


def _soft_level_audio(y, sr: int = AUDIO_SAMPLE_RATE, hop: int = FFT_HOP):
    """Gentle silence-gated local AGC before Basic Pitch inference.
    Lifts quiet/sparse passages (-14..-26 dB) cleanly into the neural network's sweet spot
    without boosting pure silence or clipping loud choruses."""
    import numpy as np  # type: ignore

    n = len(y)
    if n < 2048:
        return y.astype(np.float32), np.zeros(max(1, math.ceil(n / hop)), dtype=np.float32), 1.8e-3

    peak_abs = float(np.max(np.abs(y)))
    if peak_abs < 1e-6:
        return y.astype(np.float32), np.zeros(max(1, math.ceil(n / hop)), dtype=np.float32), 1.8e-3

    y_unit = (y / peak_abs).astype(np.float32)
    n_frames = max(1, math.ceil(n / hop))
    orig_rms = _compute_frame_rms(y_unit, n_frames, hop=hop, win=512)
    rms_smooth = _moving_avg_1d(orig_rms, 4)

    # Slow ~1.4s musical dynamic envelope
    rms_slow = _moving_avg_1d(orig_rms, 60)
    peak_rms = float(np.max(rms_smooth)) if n_frames > 0 else 1e-4
    active_slow = rms_slow[rms_slow > peak_rms * 0.015]
    ref_rms = float(np.percentile(active_slow, 82)) if len(active_slow) > 10 else max(peak_rms * 0.5, 1e-4)

    # Acoustic noise floor for strict silence gating
    p10 = float(np.percentile(rms_smooth, 10))
    noise_floor = max(1.8e-3, min(peak_rms * 0.035, p10 * 1.50))

    # Silence-gated gentle leveling: max 3.1x (+9.8 dB) on quiet passages, tapering smoothly to 1.0x in silence
    gate = rms_slow / (rms_slow + max(ref_rms * 0.060, noise_floor * 1.4) + 1e-8)
    raw_gain = np.clip(ref_rms / np.maximum(rms_slow, ref_rms * 0.18), 0.85, 3.1)
    gain_frames = (1.0 + (raw_gain - 1.0) * gate).astype(np.float32)

    frame_pos = np.arange(n_frames, dtype=np.float32) * hop
    sample_idx = np.arange(n, dtype=np.float32)
    gain_samples = np.interp(sample_idx, frame_pos, gain_frames).astype(np.float32)
    y_leveled = y_unit * gain_samples

    p999 = float(np.percentile(np.abs(y_leveled), 99.9))
    scale_cap = max(1.0, p999 * 1.04)
    y_leveled = (y_leveled / scale_cap).astype(np.float32)
    y_leveled = (np.tanh(y_leveled * 1.06) / math.tanh(1.06)).astype(np.float32)
    return y_leveled, rms_smooth, noise_floor


def _fast_attack_preserving_hpss(y, sr: int = AUDIO_SAMPLE_RATE):
    """Frequency-selective single-STFT HPSS:
    - Sub-220Hz: strict harmonic mask (blocks kick-drum boom from leaking into melodic stem)
    - Above 220Hz: gentler harmonic mask + 14% transient preservation (keeps piano/guitar/guzheng attacks crisp)
    - Percussive stem: strict percussive mask for clean drum transcription."""
    import numpy as np  # type: ignore
    import librosa  # type: ignore

    try:
        from scipy.ndimage import median_filter  # type: ignore
    except Exception:
        y_harm, y_perc = librosa.effects.hpss(y, margin=(1.4, 2.4))
        return np.asarray(y_harm, dtype=np.float32), np.asarray(y_perc, dtype=np.float32)

    # Bound peak memory on full songs. Keep a guard longer than the median
    # filter on either side so that cutting the result doesn't create attacks.
    block, guard = 1024 * 512, 16 * 512
    if len(y) > block + 2 * guard:
        mel, perc = np.empty_like(y), np.empty_like(y)
        for start in range(0, len(y), block):
            lo, hi = max(0, start - guard), min(len(y), start + block + guard)
            a, b = _fast_attack_preserving_hpss(y[lo:hi], sr)
            span = slice(start - lo, start - lo + block)
            mel[start:start+block], perc[start:start+block] = a[span], b[span]
        return mel, perc

    D = librosa.stft(y, n_fft=2048, hop_length=512)
    mag = np.abs(D)
    mh = median_filter(mag, size=(1, 17))
    mp = median_filter(mag, size=(17, 1))
    eps = 1e-8

    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)[:, None]
    # Smooth frequency ramp: 0.0 below 190 Hz (kick zone), 1.0 above 480 Hz (melodic attack zone)
    hi_w = np.clip((freqs - 190.0) / 290.0, 0.0, 1.0).astype(np.float32)

    margin_p = 2.1 - 0.70 * hi_w  # 2.1 in sub-bass, 1.4 in mid/highs
    mask_h = (mh ** 2) / (mh ** 2 + (margin_p * mp) ** 2 + eps)
    attack_bleed = 0.14 * hi_w
    mask_mel = np.clip((1.0 - attack_bleed) * mask_h + attack_bleed, 0.0, 1.0)

    mask_p = (mp ** 2) / (mp ** 2 + (2.4 * mh) ** 2 + eps)
    y_mel = librosa.istft(D * mask_mel, hop_length=512, length=len(y)).astype(np.float32)
    y_perc = librosa.istft(D * mask_p, hop_length=512, length=len(y)).astype(np.float32)
    return y_mel, y_perc


def _separate_voice(audio, clean_stems=False):
    """Return the mono vocal, or independently masked vocal and backing stems."""
    global _VOCAL_SESSION
    import numpy as np
    import onnxruntime as ort
    with _SESSION_LOCK:
        if _VOCAL_SESSION is None:
            options = ort.SessionOptions()
            options.intra_op_num_threads = min(6, os.cpu_count() or 2)
            providers = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider")
                         if p in ort.get_available_providers()]
            _VOCAL_SESSION = ort.InferenceSession(VOCAL_MODEL, options, providers=providers)
    size, hop, bins, frames = 7680, 1024, 3072, 256
    length, guard, fade = (frames-1)*hop, 8*hop, 24*hop
    stride = length - 2*guard - fade
    win = np.hanning(size+1)[:-1].astype('f')
    denom = np.zeros(length+size, dtype='f')
    for t in range(0, length+1, hop):
        denom[t:t+size] += win**2
    voice = np.zeros(len(audio), dtype='f')
    backing = np.zeros_like(voice) if clean_stems else None
    peak = max(1e-5, float(np.abs(audio).max()))
    gain = .95 / peak
    ramp = np.arange(fade, dtype='f') / fade
    for start in range(0, len(audio), stride):
        _progress(9 + int(39 * start / len(audio)), "分离人声与伴奏")
        count = min(len(audio)-start, length-2*guard)
        left, right = max(0, start-guard), min(len(audio), start+length-guard)
        segment = np.zeros((2, length), dtype='f')
        offset = left-start+guard
        chunk = audio[left:right]
        segment[:, offset:offset+len(chunk)] = chunk.T * gain
        padded = np.pad(segment, ((0,0), (size//2, size//2)), mode="reflect")
        windows = np.lib.stride_tricks.sliding_window_view(padded, size, axis=-1)[:, ::hop]
        spec = np.fft.rfft(windows*win, axis=-1)[:, :, :bins].astype('complex64')
        spec[:, :, :3] = 0
        x = np.stack((spec.real, spec.imag), axis=1).transpose(0,1,3,2).reshape(1,4,bins,frames)
        y = _VOCAL_SESSION.run(None, {"input": np.ascontiguousarray(x)})[0][0]
        mid = (.5 * 1.009 * ((y[0]+y[2]) + 1j*(y[1]+y[3]))).T
        stems = [(voice, mid)]
        if clean_stems:
            residual = spec.mean(axis=0) - mid
            # Downweight bleed in each direction separately. Subtracting
            # a cleaned vocal from the mix would put its rejected bins back.
            v, b = np.abs(mid)**2, np.abs(residual)**2
            # Different sources can cancel in a bin. Suppress only the
            # in-phase component, leaving independent partials intact.
            shared = np.maximum(0, (mid*residual.conj()).real) / np.sqrt(v*b + 1e-12)
            mid *= 1 - .8*shared*.04*b/(v + .04*b + 1e-12)
            residual *= 1 - .8*shared*.04*v/(b + .04*v + 1e-12)
            stems.append((backing, residual))
        for target, spectrum in stems:
            samples = np.fft.irfft(spectrum, n=size, axis=-1) * win
            out = np.zeros_like(denom)
            for i, frame in enumerate(samples):
                out[i*hop:i*hop+size] += frame
            valid = slice(size//2+guard, size//2+guard+count)
            block = out[valid] / (gain * denom[valid])
            if start:
                block[:fade] *= ramp
            if start+count < len(audio):
                block[-fade:] *= 1-ramp
            target[start:start+count] += block
        if start+count == len(audio):
            break
    return (voice, backing) if clean_stems else voice


def _half_rate(samples):
    import numpy as np
    # Symmetric low-pass before decimation. Keep the original time origin.
    taps = np.arange(-16, 17)
    kernel = np.sinc(.46*taps) * np.hanning(len(taps))
    return np.convolve(samples, (kernel/kernel.sum()).astype('f'), mode="same")[::2].copy()


def _quiet_vocal_bleed(voice, mix):
    """Fade sustained leakage between phrases, with 100 ms of breath protection."""
    import numpy as np
    hop = 882  # 20 ms at 44.1 kHz
    ticks = np.arange(0, len(voice), hop)
    v = np.add.reduceat(voice**2, ticks)
    m = np.add.reduceat(mix**2, ticks)
    ratio = np.sqrt(v / np.maximum(m, 1e-10))
    nearby = np.lib.stride_tricks.sliding_window_view(np.pad(ratio, 5), 11).max(axis=1)
    gain = .08 + .92*np.clip((nearby-.015)/.075, 0, 1)
    gain = np.convolve(np.pad(gain, 2, mode="edge"), np.ones(5)/5, "valid")
    for i in range(0, len(voice), 441000):
        part = voice[i:i+441000]
        part *= np.interp(np.arange(i, i+len(part)), ticks+hop//2, gain)


def _vocal_foreground(audio, sr):
    """Estimate foreground and accompaniment for transcription only.

    Find repeating spectral content outside the current phrase. Stereo side
    energy is independent evidence for backing, never a hard center cut.
    Overlap-add bounded blocks so memory does not scale as song length squared.
    """
    import numpy as np
    mid = audio.mean(axis=1) if audio.ndim == 2 else audio
    side = None
    if audio.ndim == 2 and audio.shape[1] == 2:
        delta = (audio[:, 0] - audio[:, 1]) * .5
        if np.dot(delta, delta) > .0009 * np.dot(mid, mid):
            side = delta
    if side is not None and np.dot(mid, mid) < .002 * np.dot(side, side):
        mid, side = side, None
    size, hop, block, guard = 2048, 512, 768, 96
    window = np.hanning(size).astype(np.float32)
    def windows(y):
        padded = np.pad(y, (size//2, size))
        return np.lib.stride_tricks.sliding_window_view(padded, size)[::hop][:len(y)//hop+1]
    source = windows(mid)
    stereo = windows(side) if side is not None else None
    freqs = np.fft.rfftfreq(size, 1/sr)
    # Leave bass fundamentals in the accompaniment. Roll off cymbal noise.
    band = (np.clip((freqs-72)/72, 0, 1) * np.clip((7200-freqs)/3200, 0, 1)).astype('f')
    result = np.zeros(len(mid) + size, dtype='f')
    for start in range(0, len(source), block):
        lo, hi = max(0, start-guard), min(len(source), start+block+guard)
        spec = np.fft.rfft(source[lo:hi] * window, axis=1).astype('complex64')
        mag = np.abs(spec)
        # Compare compressed frequency bands, with an exclusion zone around
        # the query to avoid matching a singer's own sustained vowel.
        features = np.sqrt(mag[:, :512].reshape(len(mag), 128, 4).sum(axis=2))
        features /= np.maximum(np.linalg.norm(features, axis=1, keepdims=True), 1e-8)
        center = np.arange(start-lo, min(start+block, hi)-lo)
        sim = features[center] @ features.T
        sim[np.abs(center[:, None] - np.arange(len(mag))) < 36] = -1
        part = mag[center]
        background = np.zeros_like(part)
        if len(mag) >= 80:
            neighbors = np.argpartition(sim, -7, axis=1)[:, -7:]
            for j in range(0, len(center), 64):
                background[j:j+64] = np.median(mag[neighbors[j:j+64]], axis=1)
        recurring = np.clip(background / (part + 1e-7), 0, 1)
        if stereo is not None:
            width = np.abs(np.fft.rfft(stereo[lo+center] * window, axis=1)).astype('f')
            centered = part**2 / (part**2 + 12 * width**2 + 1e-12)
            mask = centered * (1 - .42 * recurring)
        else:
            mask = .82 - .68 * recurring
        mask *= band
        voice = np.fft.irfft(spec[center] * mask, n=size, axis=1)
        for j, frame in enumerate(voice):
            pos = (start+j) * hop
            result[pos:pos+size] += frame * window
    weight = np.zeros(len(result), dtype='f')
    for j in range(len(source)):
        weight[j*hop:j*hop+size] += window**2
    valid = slice(size//2, size//2+len(mid))
    foreground = result[valid] / np.maximum(weight[valid], 1e-8)
    return mid, foreground, stereo is not None


def _vocal_path(frames, onsets, rms, floor, preset, isolated=False):
    """One pitch or a rest per frame. Decode before chord pruning: a singer
    can be quieter than an instrument striking at the same instant."""
    import numpy as np
    pitches = np.arange(36, 92)
    start = pitches[0] - MIDI_OFFSET
    f = frames[:, start:start+len(pitches)]
    o = onsets[:, start:start+len(pitches)]
    count, width = f.shape
    if count < 5:
        return []
    # Favor vocal registers softly. No key quantization or octave folding.
    penalty = np.maximum(0, np.maximum(48-pitches, pitches-79)) * .017
    threshold = {"balanced": .315, "detailed": .265, "clean": .38}[preset]
    if isolated:
        threshold -= .085
    observation = f + .10 * np.maximum(0, o - .36) - threshold - penalty
    if isolated:
        # Share evidence across adjacent semitones during slides/vibrato.
        observation[:, 1:] += .18 * f[:, :-1]
        observation[:, :-1] += .18 * f[:, 1:]
    observation[rms[:count] < max(floor*1.2, np.percentile(rms, 92)*.035)] = -1
    step = abs(pitches[:, None] - pitches)
    change = np.full((width+1, width+1), 1.6)
    change[:-1, :-1] = 1.12 + .145 * np.minimum(step, 14) + .85 * (step == 12)
    if isolated:
        change[:-1, :-1] *= .73
    np.fill_diagonal(change, 0)
    score = np.full(width+1, -1.6)
    score[-1] = 0
    back = np.empty((count, width+1), dtype=np.uint8)
    indices = np.arange(width+1)
    for i in range(count):
        costs = score[:, None] - change
        back[i] = np.argmax(costs, axis=0)
        score = costs[back[i], indices]
        score[:-1] += observation[i]
    path = np.empty(count, dtype=np.uint8)
    state = int(score.argmax())
    for i in range(count-1, -1, -1):
        path[i] = state
        state = back[i, state]

    # A bass attack can briefly win while a simultaneous sung note builds.
    # Only revise the path if the bass keeps ringing under the next note,
    # and the latter was already present at the original attack.
    boundaries = np.r_[0, np.flatnonzero(np.diff(path)) + 1, count]
    for a, b, c in zip(boundaries[:-2], boundaries[1:-1], boundaries[2:]):
        low, high = int(path[a]), int(path[b])
        if low >= 12 or high == width or high-low < 3 or b-a > 28 or c-b < 32:
            continue
        if a and path[a-1] != width:
            continue
        window = slice(a, min(b, a+8))
        if (o[window, high].max() < .35 or f[window, high].max() < .20 or
                f[b:b+10, low].mean() < .42 or f[b:b+28, high].mean() < .50):
            continue
        first = next((i for i in range(a, b) if f[i, high] >= .20), b)
        path[a:first] = width
        path[first:b] = high
    boundaries = np.r_[0, np.flatnonzero(np.diff(path)) + 1, count]
    notes = []
    min_frames = {"balanced": 7, "clean": 9, "detailed": 5}[preset]
    if isolated:
        min_frames = max(5, min_frames-1)
    for a, b in zip(boundaries[:-1], boundaries[1:]):
        k = int(path[a])
        if k == width or b-a < min_frames:
            continue
        # A sustained vowel can have several onset peaks. Split only for
        # a new attack with both a confidence valley and an energy rebound.
        cuts = [a]
        for i in range(a+min_frames, b-min_frames+1):
            if i-cuts[-1] < min_frames or o[i,k] < .69 or o[i,k] < o[i-3:i+4,k].max():
                continue
            valley = o[i-6:i,k].min()
            syllable = isolated and i-cuts[-1] >= 13 and b-i >= 13 and o[i,k] >= .74 and valley < .21
            if valley < .36 and (syllable or f[i-6:i,k].min() < .36 or
                    rms[i:i+5].max() > 1.18 * rms[i-6:i].min()):
                cuts.append(i)
        cuts.append(b)
        for lo, hi in zip(cuts[:-1], cuts[1:]):
            strength = float(f[lo:hi,k].mean())
            if strength < threshold or f[lo:hi,k].max() < threshold + .06:
                continue
            st, ed = [_model_frame_to_sec(int(index))*1000 for index in (lo, hi)]
            midi = int(pitches[k])
            if notes and notes[-1]["midi"] == midi and 0 < st-notes[-1]["endMs"] < 68 and o[lo:lo+4,k].max() < .52:
                notes[-1]["endMs"] = round(ed, 1)
                continue
            notes.append({"midi": midi, "startMs": round(st, 1), "endMs": round(ed, 1),
                          "vel": round(min(.94, .34 + .60 * strength), 3)})
    return notes


def _resolve_preset_name(preset: Optional[str], onset_thresh: float) -> str:
    if preset in ("balanced", "detailed", "clean"):
        return preset
    if onset_thresh <= 0.44:
        return "detailed"
    if onset_thresh >= 0.58:
        return "clean"
    return "balanced"


def _extract_poly_notes(
    frames,
    onsets,
    onset_thresh: float = 0.50,
    frame_thresh: float = 0.30,
    min_note_frames: int = 5,
    min_midi: int = 21,
    max_midi: int = 108,
    melodia_trick: bool = True,
    energy_tolerance: int = 11,
    orig_rms=None,
    noise_floor: float = 1.8e-3,
    preset: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Density-adaptive & harmonic-clean polyphonic note decoder (v4.3.1).
    Combines local polyphony adaptation, contrast-gated slope onsets, +-3-frame NMS,
    sustain-bleed rejection, sparse-gap salience rescue, same-pitch stub/tail merging,
    and octave-safe harmonic overtone pruning."""
    import numpy as np  # type: ignore

    n_frames = frames.shape[0]
    if n_frames < 3:
        return []

    preset_name = _resolve_preset_name(preset, onset_thresh)
    frames = frames.astype(np.float32, copy=True)
    raw_onsets = onsets.astype(np.float32, copy=True)

    lo_idx = max(0, min_midi - MIDI_OFFSET)
    hi_idx = min(88, max_midi - MIDI_OFFSET + 1)
    if lo_idx > 0:
        frames[:, :lo_idx] = 0.0
        raw_onsets[:, :lo_idx] = 0.0
    if hi_idx < 88:
        frames[:, hi_idx:] = 0.0
        raw_onsets[:, hi_idx:] = 0.0

    if orig_rms is None or len(orig_rms) < n_frames:
        orig_rms_arr = np.ones(n_frames, dtype=np.float32) * 0.2
        eff_noise_floor = 0.0
    else:
        orig_rms_arr = np.asarray(orig_rms[:n_frames], dtype=np.float32)
        eff_noise_floor = float(noise_floor)
    ref_rms = max(float(np.percentile(orig_rms_arr, 90)), 1e-4)

    # 1. Contrast-gated & raw-onset-deconflicted slope onsets
    diff1 = np.zeros_like(frames)
    diff2 = np.zeros_like(frames)
    diff1[1:] = frames[1:] - frames[:-1]
    diff2[2:] = frames[2:] - frames[:-2]
    frame_diff = np.maximum(np.minimum(diff1, diff2), 0.0)
    frame_diff[:2] = 0.0

    prev_floor = np.zeros_like(frames)
    prev_floor[2:] = np.minimum(frames[1:-1], frames[:-2])
    prev_floor[3:] = np.minimum(prev_floor[3:], frames[:-3])
    onset_contrast = np.clip(1.0 - prev_floor / 0.36, 0.0, 1.0)
    gated_diff = frame_diff * onset_contrast

    # Suppress synthetic slope peaks near any real neural onset peak (+-5 frames) to prevent pre-attack stubs
    near_raw = raw_onsets.copy()
    for shift in (1, 2, 3, 4, 5):
        if shift < n_frames:
            near_raw[:-shift] = np.maximum(near_raw[:-shift], raw_onsets[shift:])
            near_raw[shift:] = np.maximum(near_raw[shift:], raw_onsets[:-shift])
    gated_diff[near_raw >= 0.30] = 0.0

    pos_diff = gated_diff[gated_diff > 0.03]
    fd_ref = max(float(np.percentile(pos_diff, 99)) if len(pos_diff) > 8 else 0.44, 0.36)
    pos_on = raw_onsets[raw_onsets > 0.05]
    on_ref = max(float(np.percentile(pos_on, 99.5)) if len(pos_on) > 8 else 0.85, 0.55)
    slope_onsets = np.clip(gated_diff * (on_ref / fd_ref) * 0.80, 0.0, 0.82)
    inferred_onsets = np.maximum(raw_onsets, slope_onsets)

    # 2. Local Polyphonic Density Curve `busy[t] in [0, 1]` (~0.42s smoothed window)
    inst_poly = np.sum(np.clip((frames - 0.25) / 0.50, 0.0, 1.0), axis=1)
    inst_burst = np.sum(inferred_onsets > 0.44, axis=1).astype(np.float32)
    local_poly = _moving_avg_1d(inst_poly, 18)
    local_burst = _moving_avg_1d(inst_burst, 18)
    busy = np.clip(0.70 * ((local_poly - 0.95) / 2.65) + 0.30 * ((local_burst - 0.12) / 0.48), 0.0, 1.0)

    # Preset-calibrated adaptive curves
    if preset_name == "detailed":
        sparse_relax_on, dense_tight_on = 0.05, 0.16
        sparse_relax_fr, dense_tight_fr = 0.03, 0.10
        max_poly_cap = 8
        min_body_base = 0.24
    elif preset_name == "clean":
        sparse_relax_on, dense_tight_on = 0.08, 0.04
        sparse_relax_fr, dense_tight_fr = 0.05, 0.03
        max_poly_cap = 5
        min_body_base = 0.34
    else:  # balanced (recommended)
        sparse_relax_on, dense_tight_on = 0.06, 0.11
        sparse_relax_fr, dense_tight_fr = 0.03, 0.08
        max_poly_cap = 7
        min_body_base = 0.29

    onset_eff = np.clip(onset_thresh - sparse_relax_on * (1.0 - busy) + dense_tight_on * busy, 0.30, 0.74)
    frame_eff = np.clip(frame_thresh - sparse_relax_fr * (1.0 - busy) + dense_tight_fr * busy, 0.19, 0.58)

    # 3. +-3 Frame Temporal NMS (~35ms radius) on inferred_onsets
    is_peak = np.zeros((n_frames, 88), dtype=bool)
    if n_frames >= 7:
        c = inferred_onsets[3:-3]
        is_peak[3:-3] = (
            (c >= inferred_onsets[2:-4]) & (c > inferred_onsets[4:-2]) &
            (c >= inferred_onsets[1:-5]) & (c >= inferred_onsets[5:-1]) &
            (c >= inferred_onsets[:-6]) & (c >= inferred_onsets[6:])
        )
    for b_f in (0, 1, 2, n_frames - 3, n_frames - 2, n_frames - 1):
        if 0 <= b_f < n_frames:
            lo = max(0, b_f - 3)
            hi = min(n_frames, b_f + 4)
            win = inferred_onsets[lo:hi]
            is_peak[b_f] = (inferred_onsets[b_f] >= win.max(axis=0) - 1e-7) & (inferred_onsets[b_f] > 0.0)
            if b_f + 1 < n_frames:
                is_peak[b_f] &= (inferred_onsets[b_f] > inferred_onsets[b_f + 1])

    # In a chord a quieter interior voice can miss the dense onset threshold.
    # Require a real attack AND a sustained body before relaxing it.
    candidate = inferred_onsets > onset_eff[:, None]
    if preset_name != "clean":
        body = np.zeros_like(frames)
        for shift in range(2, 10):
            body[:-shift] += frames[shift:] / 8
        supported = (raw_onsets > onset_eff[:, None] - 0.14) & (body > np.maximum(0.32, frame_eff[:, None]))
        candidate |= supported & (prev_floor < 0.21)
    peak_mask = is_peak & candidate & (orig_rms_arr[:, None] > eff_noise_floor * 0.90)
    peak_rows, peak_cols = np.where(peak_mask)

    remaining = frames.copy()
    raw_notes: List[Dict[str, Any]] = []
    base_tol = max(6, min(12, int(energy_tolerance) - 1))

    def track_forward(start_f: int, col: int) -> int:
        b_val = float(busy[start_f])
        tol = max(4, int(round(base_tol - 4.0 * b_val)))
        i = start_f + 1
        k = 0
        while i < n_frames and k < tol:
            if remaining[i, col] < frame_eff[i]:
                k += 1
            else:
                k = 0
            i += 1
        return max(start_f + 1, i - k)

    # Pass A: Onset-guided tracking (reverse time order)
    for idx in range(len(peak_rows) - 1, -1, -1):
        if not idx % 256:
            _progress()
        start_f = int(peak_rows[idx])
        col = int(peak_cols[idx])
        if start_f >= n_frames - 1:
            continue

        inf_val = float(inferred_onsets[start_f, col])
        t_lo, t_hi = max(0, start_f - 1), min(n_frames, start_f + 2)
        raw_on = float(raw_onsets[t_lo:t_hi, col].max())

        # Reject cross-pitch hammer-thud bleed on an already-sustaining pitch while protecting strong rapid re-strikes
        if start_f >= 5:
            pre_seg = frames[start_f - 5:start_f - 1, col]
            pre_avg = float(pre_seg.mean())
            pre_min = float(frames[start_f - 4:start_f, col].min())
            post_pk = float(frames[start_f:min(n_frames, start_f + 6), col].max())
            if pre_avg >= 0.44 and pre_min >= 0.36 and raw_on < 0.72 and (post_pk - pre_avg) < 0.14:
                continue

        # Suppress adjacent-semitone CQT peak bleed right at onset
        nbr_max = 0.0
        nbr_fr_max = 0.0
        if col > 0:
            nbr_max = max(nbr_max, float(inferred_onsets[t_lo:t_hi, col - 1].max()))
            nbr_fr_max = max(nbr_fr_max, float(frames[start_f:min(n_frames, start_f + 6), col - 1].max()))
        if col < 87:
            nbr_max = max(nbr_max, float(inferred_onsets[t_lo:t_hi, col + 1].max()))
            nbr_fr_max = max(nbr_fr_max, float(frames[start_f:min(n_frames, start_f + 6), col + 1].max()))
        if nbr_max > inf_val * 1.45 and raw_on < 0.48:
            continue

        # Suppress unpitched low-frequency kick-drum thump bleed (midi <= 45 smeared across adjacent bins)
        midi_val = col + MIDI_OFFSET
        post_local_pk = float(frames[start_f:min(n_frames, start_f + 10), col].max())
        if midi_val <= 45 and post_local_pk < 0.40 and nbr_fr_max >= post_local_pk * 0.74 and raw_on < 0.62:
            continue

        end_f = track_forward(start_f, col)
        b_loc = float(busy[start_f])
        min_f_loc = max(3, int(round(min_note_frames - 1.5 * (1.0 - b_loc) + 0.8 * b_loc)))
        if end_f - start_f < min_f_loc:
            continue

        seg_f = frames[start_f:end_f, col]
        peak_f = float(seg_f.max())
        mean_f = float(seg_f.mean())
        body_floor = min_body_base + 0.06 * b_loc
        eff_body_req = max(float(frame_eff[start_f]) * 0.90, body_floor * (0.85 if b_loc < 0.15 else 1.0))
        if raw_on >= 0.72 and (end_f - start_f) >= 8:
            eff_body_req = min(eff_body_req, 0.28)
        if peak_f < eff_body_req:
            continue

        # Clear ONLY this pitch bin (never erase +-1 neighbors so real semitone chords survive)
        remaining[start_f:end_f, col] = 0.0
        raw_notes.append({
            "startFrame": start_f,
            "endFrame": end_f,
            "midi": midi_val,
            "amp": mean_f,
            "peakFrame": peak_f,
            "rawOnset": raw_on,
            "infOnset": inf_val,
            "busy": b_loc,
            "onsetEff": float(onset_eff[start_f]),
            "frameEff": float(frame_eff[start_f]),
            "segRms": float(orig_rms_arr[start_f:min(n_frames, start_f + 8)].max()),
            "source": "onset",
        })

    # Pass B: Fresh-Attack Melodia Residual Rescue
    if melodia_trick:
        mel_thresh = frame_eff + 0.05 + 0.11 * busy
        # Values only ever get cleared, so rank once and skip consumed bins.
        # Repeatedly scanning the entire song also capped recovery at 1000 notes.
        excess = (remaining - mel_thresh[:, None]).ravel()
        candidates = np.flatnonzero(excess > 0)
        for flat_max in candidates[np.argsort(-excess[candidates], kind="stable")]:
            i_mid, col = divmod(int(flat_max), 88)
            if remaining[i_mid, col] <= mel_thresh[i_mid]:
                continue
            if float(orig_rms_arr[i_mid]) <= eff_noise_floor * 1.25:
                remaining[i_mid, col] = 0.0
                continue

            b_mid = float(busy[i_mid])
            tol = max(4, int(round(9.0 - 4.0 * b_mid)))
            remaining[i_mid, col] = 0.0

            i = i_mid + 1
            k = 0
            while i < n_frames and k < tol:
                if remaining[i, col] < frame_eff[i]:
                    k += 1
                else:
                    k = 0
                remaining[i, col] = 0.0
                i += 1
            i_end = max(i_mid + 1, i - k)

            i = i_mid - 1
            k = 0
            while i >= 0 and k < tol:
                if remaining[i, col] < frame_eff[i]:
                    k += 1
                else:
                    k = 0
                remaining[i, col] = 0.0
                i -= 1
            i_start = min(i_mid, i + 1 + k)

            min_f_loc = max(5, int(round(min_note_frames + 2.0 * b_mid)))
            if i_end - i_start < min_f_loc:
                continue

            # Must be a fresh tonal rise, not the decaying tail of an already-sustaining pitch
            pre_avg = float(frames[max(0, i_start - 4):i_start, col].mean()) if i_start >= 2 else 0.0
            if pre_avg >= 0.28:
                continue

            seg_f = frames[i_start:i_end, col]
            peak_f = float(seg_f.max())
            if peak_f - pre_avg < 0.24:
                continue

            t_lo, t_hi = max(0, i_start - 2), min(n_frames, i_start + 3)
            raw_on = float(raw_onsets[t_lo:t_hi, col].max())
            if b_mid > 0.35 and pre_avg > 0.16 and raw_on < 0.26 and peak_f < float(frame_eff[i_start]) + 0.18:
                continue

            midi_val = col + MIDI_OFFSET
            nbr_fr_max = 0.0
            if col > 0:
                nbr_fr_max = max(nbr_fr_max, float(frames[i_start:i_end, col - 1].max()))
            if col < 87:
                nbr_fr_max = max(nbr_fr_max, float(frames[i_start:i_end, col + 1].max()))
            if midi_val <= 45 and peak_f < 0.42 and nbr_fr_max >= peak_f * 0.72:
                continue

            raw_notes.append({
                "startFrame": i_start,
                "endFrame": i_end,
                "midi": midi_val,
                "amp": float(seg_f.mean()),
                "peakFrame": peak_f,
                "rawOnset": raw_on,
                "infOnset": float(inferred_onsets[t_lo:t_hi, col].max()),
                "busy": float(busy[i_start]),
                "onsetEff": float(onset_eff[i_start]),
                "frameEff": float(frame_eff[i_start]),
                "segRms": float(orig_rms_arr[i_start:min(n_frames, i_start + 8)].max()),
                "source": "melodia",
            })

    # Pass C: Sparse-Gap Salience Rescue (zero effect where notes already exist)
    active_cnt = np.zeros(n_frames, dtype=np.int32)
    active_pitch = np.zeros((n_frames, 88), dtype=bool)
    for n in raw_notes:
        active_cnt[n["startFrame"]:n["endFrame"]] += 1
        c_n = n["midi"] - MIDI_OFFSET
        if 0 <= c_n < 88:
            active_pitch[max(0, n["startFrame"] - 8):min(n_frames, n["endFrame"] + 10), c_n] = True

    rescue_floor = 0.165 if preset_name == "detailed" else (0.225 if preset_name == "clean" else 0.18)
    f_idx = 0
    while f_idx < n_frames - 4:
        if active_cnt[f_idx] > 0 or orig_rms_arr[f_idx] <= eff_noise_floor * 1.40:
            f_idx += 1
            continue
        g_start = f_idx
        while f_idx < n_frames and active_cnt[f_idx] == 0 and orig_rms_arr[f_idx] > eff_noise_floor * 1.25:
            f_idx += 1
        g_end = f_idx
        if g_end - g_start < 6:
            continue
        sub = remaining[g_start:g_end]
        sub_on = raw_onsets[g_start:g_end]
        for _ in range(3):
            sal = np.where(sub >= 0.16, np.maximum(sub, sub_on * 0.48), 0.0)
            flat_m = int(np.argmax(sal))
            rel_t, col = divmod(flat_m, 88)
            sal_pk = float(sal[rel_t, col])
            if sal_pk < rescue_floor:
                break
            abs_t = g_start + rel_t
            pk = float(sub[rel_t, col])
            midi_val = col + MIDI_OFFSET
            if active_pitch[abs_t, col]:
                sub[:, col] = 0.0
                continue
            row_p75 = float(np.percentile(frames[abs_t], 75))
            if pk < row_p75 * 2.6 + 0.06:
                sub[:, col] = 0.0
                continue
            nbr_pk = 0.0
            if col > 0:
                nbr_pk = max(nbr_pk, float(frames[abs_t, col - 1]))
            if col < 87:
                nbr_pk = max(nbr_pk, float(frames[abs_t, col + 1]))
            if midi_val <= 46 and nbr_pk >= pk * 0.65:
                sub[:, col] = 0.0
                continue

            thr_loc = max(0.13, min(pk * 0.72, rescue_floor * 0.76))
            s_f = abs_t
            while s_f > g_start and remaining[s_f - 1, col] >= thr_loc:
                s_f -= 1
            e_f = abs_t + 1
            while e_f < g_end and remaining[e_f, col] >= thr_loc:
                e_f += 1
            remaining[s_f:e_f, col] = 0.0
            sub = remaining[g_start:g_end]

            if np.any(active_pitch[s_f:e_f, col]):
                continue
            t_lo, t_hi = max(0, s_f - 2), min(n_frames, s_f + 3)
            raw_on = float(raw_onsets[t_lo:t_hi, col].max())
            inf_on = float(inferred_onsets[t_lo:t_hi, col].max())
            min_gap_f = 3 if raw_on >= 0.36 else 4
            if e_f - s_f < min_gap_f:
                continue
            if s_f >= 4 and float(frames[s_f - 4:s_f, col].mean()) >= 0.22:
                continue
            if raw_on < 0.22 and inf_on < 0.25 and pk < rescue_floor + 0.07:
                continue
            raw_notes.append({
                "startFrame": s_f,
                "endFrame": e_f,
                "midi": midi_val,
                "amp": float(frames[s_f:e_f, col].mean()),
                "peakFrame": max(pk, float(frames[s_f:e_f, col].max())),
                "rawOnset": raw_on,
                "infOnset": inf_on,
                "busy": float(busy[s_f]),
                "onsetEff": float(onset_eff[s_f]),
                "frameEff": float(frame_eff[s_f]),
                "segRms": float(orig_rms_arr[s_f:min(n_frames, s_f + 8)].max()),
                "source": "sparse_rescue",
            })
            active_cnt[s_f:e_f] += 1
            active_pitch[max(0, s_f - 8):min(n_frames, e_f + 10), col] = True

    # A network's context can predict the beginning of a pitch in the
    # preceding silence. Bound residuals and tails by the observed audio.
    if eff_noise_floor > 0:
        for n in raw_notes:
            start, end = n["startFrame"], n["endFrame"]
            while start < end and orig_rms_arr[start] <= eff_noise_floor * .65:
                start += 1
            while end > start and orig_rms_arr[end - 1] <= eff_noise_floor * .65:
                end -= 1
            n["startFrame"], n["endFrame"] = start, end
        raw_notes = [n for n in raw_notes if n["endFrame"] - n["startFrame"] >= 3]

    # Convert to ms records with authentic dynamic velocity
    notes: List[Dict[str, Any]] = []
    for n in raw_notes:
        st_ms = max(0.0, _model_frame_to_sec(n["startFrame"]) * 1000.0)
        ed_ms = max(st_ms + 50.0, _model_frame_to_sec(n["endFrame"]) * 1000.0)
        dur_ms = ed_ms - st_ms
        conf = 0.44 * n["rawOnset"] + 0.44 * n["peakFrame"] + 0.12 * min(1.0, dur_ms / 220.0)
        rms_ratio = min(1.0, n["segRms"] / ref_rms)
        dyn_term = 0.28 + 0.72 * (rms_ratio ** 0.55)
        vel = max(0.24, min(0.98, (0.30 + 0.68 * n["amp"]) * (0.45 + 0.55 * dyn_term)))
        notes.append({
            "midi": int(n["midi"]),
            "startMs": st_ms,
            "endMs": ed_ms,
            "vel": vel,
            "rawOnset": n["rawOnset"],
            "infOnset": n["infOnset"],
            "peakFrame": n["peakFrame"],
            "busy": n["busy"],
            "onsetEff": n["onsetEff"],
            "frameEff": n["frameEff"],
            "conf": conf,
            "source": n["source"],
        })

    # 4a. Same-Pitch Double-Trigger Stub & Tail-Retrigger Merge
    by_pitch: Dict[int, List[Dict[str, Any]]] = {}
    for n in notes:
        by_pitch.setdefault(n["midi"], []).append(n)
    merged: List[Dict[str, Any]] = []
    for pnotes in by_pitch.values():
        pnotes.sort(key=lambda x: x["startMs"])
        kept: List[Dict[str, Any]] = []
        for cur in pnotes:
            if not kept:
                kept.append(cur)
                continue
            prev = kept[-1]
            gap = cur["startMs"] - prev["endMs"]
            ioi = cur["startMs"] - prev["startMs"]
            prev_dur = prev["endMs"] - prev["startMs"]
            cur_dur = cur["endMs"] - cur["startMs"]

            # Pre-attack stub + main note within 82ms
            # Two clear onset peaks separated by a valley can be faster
            # than the ordinary duplicate-trigger suppression window.
            separate = False
            if 58 <= ioi < 82 and min(prev["rawOnset"], cur["rawOnset"]) >= .68:
                lo = round(prev["startMs"] * AUDIO_SAMPLE_RATE / (1000 * FFT_HOP))
                hi = round(cur["startMs"] * AUDIO_SAMPLE_RATE / (1000 * FFT_HOP))
                valley = raw_onsets[lo+1:hi, cur["midi"] - MIDI_OFFSET].min()
                separate = valley < .58 * min(prev["rawOnset"], cur["rawOnset"])
            if ioi < 82.0 and not separate and (gap < 30.0 or prev_dur < 80.0):
                if prev_dur < 85.0 and cur_dur >= prev_dur * 1.8 and (cur["rawOnset"] > prev["rawOnset"] * 1.15 or cur["peakFrame"] > prev["peakFrame"] * 1.10):
                    prev["startMs"] = cur["startMs"]
                prev["endMs"] = max(prev["endMs"], cur["endMs"])
                prev["peakFrame"] = max(prev["peakFrame"], cur["peakFrame"])
                prev["rawOnset"] = max(prev["rawOnset"], cur["rawOnset"])
                prev["conf"] = max(prev["conf"], cur["conf"])
                continue

            # Weak tail bounce / decay split (preserves genuine strong rapid repeats)
            is_weak_retrigger = (
                (gap < 85.0 and cur["rawOnset"] < max(0.46, cur["onsetEff"] * 0.85))
                or (gap < 165.0 and cur["source"] == "melodia" and cur["rawOnset"] < 0.34)
                or (gap < 48.0 and cur_dur < 105.0 and cur["peakFrame"] < prev["peakFrame"] * 0.62 and cur["rawOnset"] < 0.70)
                or (gap < 115.0 and cur["peakFrame"] < 0.40 and cur["rawOnset"] < 0.58)
            )
            if is_weak_retrigger:
                prev["endMs"] = max(prev["endMs"], cur["endMs"])
                prev["peakFrame"] = max(prev["peakFrame"], cur["peakFrame"])
                prev["conf"] = max(prev["conf"], cur["conf"])
            else:
                if prev["endMs"] > cur["startMs"] - 12.0:
                    prev["endMs"] = max(prev["startMs"] + 45.0, cur["startMs"] - 12.0)
                kept.append(cur)
        merged.extend(kept)
    merged.sort(key=lambda x: (x["startMs"], x["midi"]))

    # 4b. Octave-Safe Harmonic Overtone & Transient-Click Pruning
    drop = [False] * len(merged)
    n_tot = len(merged)
    earliest = 0
    for i in range(n_tot):
        q = merged[i]
        q_dur = q["endMs"] - q["startMs"]
        # Protect genuine strongly-struck sustained notes (real played octaves & chord tones)
        if q["rawOnset"] >= 0.68 and q["peakFrame"] >= 0.31 and q_dur >= 150.0:
            continue
        while earliest < i and merged[earliest]["endMs"] + 220 < q["startMs"]:
            earliest += 1
        for j in range(earliest, n_tot):
            if i == j or drop[j]:
                continue
            p = merged[j]
            if p["startMs"] > q["startMs"] + 65.0:
                break
            if p["endMs"] + 220.0 < q["startMs"]:
                continue

            diff = q["midi"] - p["midi"]
            dt = q["startMs"] - p["startMs"]

            # Simultaneous harmonic overtone (+12, +19, +24, +28, +31, +34, +36)
            if -35.0 <= dt <= 65.0 and diff in (12, 19, 24, 28, 31, 34, 36):
                is_upper = diff >= 19
                if q_dur < 135.0 and p["peakFrame"] >= 0.50 and q["peakFrame"] < p["peakFrame"] * (0.66 if is_upper else 0.58) and q["peakFrame"] < (0.48 if is_upper else 0.42):
                    drop[i] = True
                    break
                if p["peakFrame"] >= 0.55 and q["peakFrame"] < min(0.31, p["peakFrame"] * 0.52):
                    drop[i] = True
                    break
                if (
                    q["rawOnset"] < (0.62 if is_upper else 0.56)
                    and p["peakFrame"] >= 0.52
                    and q["peakFrame"] < p["peakFrame"] * (0.72 if is_upper else 0.62)
                    and q["peakFrame"] < (0.50 if is_upper else 0.46)
                ):
                    drop[i] = True
                    break
                if q["source"] == "melodia" and q["rawOnset"] < 0.34 and q["peakFrame"] < p["peakFrame"] * 0.82:
                    drop[i] = True
                    break

            # Harmonic bloom during fundamental's decaying tail
            if 65.0 < dt and q["startMs"] <= p["endMs"] + 220.0 and diff in (12, 19, 24, 28):
                if q["peakFrame"] < min(0.44, p["peakFrame"] * 0.62) or (q["rawOnset"] < max(0.48, q["onsetEff"] * 0.86) and q["peakFrame"] < p["peakFrame"] * 0.80):
                    drop[i] = True
                    break

            # Sub-octave (-12) phantom triggered by strong upper note
            if -35.0 <= dt <= 55.0 and diff == -12:
                if q["rawOnset"] < 0.42 and q["peakFrame"] < p["peakFrame"] * 0.62 and p["conf"] > q["conf"] * 1.25:
                    drop[i] = True
                    break

            # Adjacent semitone (+-1) spectral bleed
            if abs(dt) <= 45.0 and abs(diff) == 1:
                if p["peakFrame"] > q["peakFrame"] * 1.32 and q["peakFrame"] < 0.48 and q["rawOnset"] < p["rawOnset"] * 0.80:
                    drop[i] = True
                    break

            # Simultaneous brief weak-body click riding on a loud real note
            if abs(dt) <= 38.0 and q_dur < 105.0 and p["peakFrame"] >= 0.68 and q["peakFrame"] < p["peakFrame"] * 0.48 and q["peakFrame"] < 0.38:
                drop[i] = True
                break

    pruned = [merged[i] for i in range(n_tot) if not drop[i]]

    # 4c. Dense-Passage Micro-Glitch Filter & Onset-Cluster Polyphony Cap
    filtered: List[Dict[str, Any]] = []
    for n in pruned:
        dur = n["endMs"] - n["startMs"]
        if n["busy"] > 0.38 and dur < 85.0 and n["rawOnset"] < 0.65 and n["peakFrame"] < n["frameEff"] * 1.15:
            continue
        filtered.append(n)

    filtered.sort(key=lambda x: (x["startMs"], x["midi"]))
    final_notes: List[Dict[str, Any]] = []
    idx = 0
    while idx < len(filtered):
        j = idx + 1
        while j < len(filtered) and filtered[j]["startMs"] - filtered[idx]["startMs"] <= 38.0:
            j += 1
        cluster = filtered[idx:j]
        if len(cluster) > max_poly_cap:
            hi_m = max(c["midi"] for c in cluster)
            lo_m = min(c["midi"] for c in cluster)
            cluster.sort(
                key=lambda c: c["conf"] + (0.12 if c["midi"] in (hi_m, lo_m) else 0.0),
                reverse=True,
            )
            cluster = cluster[:max_poly_cap]
            cluster.sort(key=lambda c: (c["startMs"], c["midi"]))
        final_notes.extend(cluster)
        idx = j

    out: List[Dict[str, Any]] = [{
        "midi": int(n["midi"]),
        "startMs": round(n["startMs"], 1),
        "endMs": round(n["endMs"], 1),
        "vel": round(n["vel"], 3),
    } for n in final_notes]
    out.sort(key=lambda x: (x["startMs"], x["midi"]))
    return out


def _extract_percussive_drums(y, sr: int = AUDIO_SAMPLE_RATE) -> List[Dict[str, Any]]:
    """Detect short bass thumps and broadband noise, not every harmonic attack."""
    import numpy as np  # type: ignore
    import librosa  # type: ignore
    from scipy.ndimage import maximum_filter1d, uniform_filter1d
    from scipy.signal import find_peaks

    if len(y) < 2048 or float(np.max(np.abs(y))) < 1e-5:
        return []
    hop = 128
    freqs = librosa.fft_frequencies(sr=sr, n_fft=1024)
    # Measure relative to the *mix*, not the largest value of each band.
    # Otherwise even a near-silent band is amplified into a full drum part.
    padded = np.pad(y, 512)
    bands = []
    for pos in range(0, len(y), hop * 4096):
        chunk = padded[pos:pos + hop * 4096 + 1024 - hop]
        power = np.abs(librosa.stft(chunk, n_fft=1024, hop_length=hop, center=False)) ** 2
        def band(lo, hi, noise=False):
            bins = power[(freqs >= lo) & (freqs < hi)]
            # Median power ignores narrow lines from picked/struck strings.
            return np.median(bins, axis=0) * len(bins) if noise else bins.sum(axis=0)
        bands.append(np.stack([power.sum(axis=0), band(32, 116), band(130, 290),
                               band(750, 4600, True), band(5400, 10400, True)]))
    total, low, body, mid, high = np.concatenate(bands, axis=1)
    reference = np.maximum(maximum_filter1d(total, 345), total.max() * 0.06) + 1e-10
    drums = []
    for midi, env, floor, spacing, dur in [(36, low, .055, 21, 125), (38, mid, .003, 19, 100), (42, high, .00048, 12, 63)]:
        smooth = uniform_filter1d(env, 3)
        peaks, _ = find_peaks(smooth, distance=spacing, height=reference * floor)
        for p in peaks:
            p = int(p)
            a = float(smooth[p])
            before = smooth[max(0, p-12):max(0, p-5)]
            after = smooth[p+12:p+20]
            if len(before) and a < 2.8 * float(before.mean()):
                continue
            decay = a / (float(after.mean()) + 1e-10) if len(after) else 1
            window = slice(max(0, p-5), p+6)
            if midi == 36:
                if decay < 2.9 or a < total[p] * .23:
                    continue
            elif midi == 38:
                if decay < 2.6 or body[window].max() < reference[p] * .012 or a < high[window].max() * 1.45:
                    continue
                if high[window].max() < reference[p] * .00012 and a < reference[p] * .014:
                    continue
            elif decay < 1.38 or a < mid[window].max() * .13:
                continue
            # Backtrack from peak to the leading edge, without snapping to a grid.
            start = p
            while start > max(0, p-7) and smooth[start-1] > a * .16:
                start -= 1
            ms = round(start * hop * 1000 / sr, 1)
            velocity = min(.84, .29 + .17 * math.sqrt(a / (reference[p] * floor)))
            drums.append({"midi": midi, "startMs": ms, "endMs": ms + dur, "vel": round(velocity, 3)})
    # Require nearby hits of the same type; don't construct beats from tempo.
    kept = []
    for midi in (36, 38, 42):
        hits = [d for d in drums if d["midi"] == midi]
        for i, hit in enumerate(hits):
            if any(hits[j+2]["startMs"] - hits[j]["startMs"] <= 3800
                   for j in range(max(0, i-2), min(i+1, len(hits)-2))):
                kept.append(hit)
    return sorted(kept, key=lambda d: d["startMs"])


def _band_matrices(y, harmonic, sr, drum_hits):
    """Cross-check HPSS with the original: separation can swallow short chord
    tones, while the original alone can mistake drum resonances for bass."""
    import numpy as np
    from scipy.ndimage import maximum_filter1d

    original, rms, floor = _soft_level_audio(y, sr)
    raw_f, raw_o = _run_basic_pitch_onnx(original)
    sep_f, sep_o = _run_basic_pitch_onnx(_soft_level_audio(harmonic, sr)[0])
    frames = .53 * sep_f + .47 * raw_f
    onsets = np.maximum(.88 * raw_o, .52 * sep_o + .48 * raw_o)
    # A weak posterior under both views is not made reliable by an isolated spike.
    agreement = np.minimum(maximum_filter1d(raw_f, 7, axis=0), maximum_filter1d(sep_f, 7, axis=0))
    frames[agreement < .16] *= .78

    # Recheck ambiguous attacks against independent partials in the recording.
    # Odd partials help distinguish a genuine low note from the octave above.
    win = np.hanning(2560)
    padded = np.pad(y, (len(win), len(win) * 2))
    def spectrum(offset):
        start = max(0, int(offset) + len(win))
        return np.abs(np.fft.rfft(padded[start:start+len(win)] * win, 8192))

    attacks = (raw_o == maximum_filter1d(raw_o, 7, axis=0)) & (raw_o >= .49)
    chord = maximum_filter1d(attacks.sum(axis=1), 7) >= 2
    for i, col in zip(*np.where(attacks & chord[:, None])):
        if col < 24 or col > 65 or i + 12 >= len(frames):
            continue
        freq = 440 * 2 ** ((col + MIDI_OFFSET - 69) / 12)
        bins = np.rint(freq * np.array([1, 3, 5]) * 8192 / sr).astype(int)
        pre = spectrum(i * FFT_HOP - 3000)
        post = spectrum(i * FFT_HOP + 350)
        partials = post[bins]
        fresh = partials > pre[bins] * 1.6
        strong = partials > post.max() * .065
        upper = raw_o[max(0, i-3):i+4, col+12].max()
        if upper > .78 and upper > raw_o[i, col] and not np.any(fresh & strong):
            # An upper voice re-excited the model, but this note is still decaying.
            onsets[max(0, i-3):i+4, col] *= .45
        elif (fresh & strong).sum() >= 2 and raw_f[i:i+14, col].mean() >= .18 and sep_o[max(0, i-3):i+4, col].max() >= .25:
            # Only lift the part of the note independently supported by the model.
            segment = slice(i, i+22)
            support = raw_f[segment, col] > .155
            frames[segment, col] = np.maximum(frames[segment, col], np.minimum(1, raw_f[segment, col] + support * .16))
            onsets[i, col] = max(onsets[i, col], raw_o[i, col])

    for drum in drum_hits:
        if drum["midi"] != 36:
            continue
        pos = round(drum["startMs"] * sr / 1000)
        i = round(pos / FFT_HOP)
        attack, tail = spectrum(pos + 250), spectrum(pos + 2700)
        for col in range(0, 46 - MIDI_OFFSET):
            freq = 440 * 2 ** ((col + MIDI_OFFSET - 69) / 12)
            fundamental, third, fifth = np.rint(freq * np.array([1, 3, 5]) * 8192 / sr).astype(int)
            if (attack[fundamental] < .38 * attack.max() or
                    max(tail[third], tail[fifth]) >= .18 * tail[fundamental] or
                    (i >= 12 and raw_f[i-12:i-4, col].mean() > .32)):
                continue
            # A thump with no sustained overtones must not become a pitched note.
            # Stop at the next independent attack, not in the middle of the decay.
            end = i + 10
            while end < min(i+44, len(frames)) and raw_o[end, col] < .5:
                end += 1
            region = slice(max(0, i-6), end)
            frames[region, col] *= .32
            onsets[region, col] *= .32
    return frames, onsets, rms, floor


def _estimate_bpm_and_key(y_22k, sr: int, notes: List[Dict[str, Any]]) -> Tuple[int, str]:
    import numpy as np  # type: ignore

    bpm = 108
    if _has_pkg("librosa") and len(y_22k) > sr * 2:
        try:
            import librosa  # type: ignore
            tempo, beats = librosa.beat.beat_track(y=y_22k, sr=sr, hop_length=FFT_HOP)
            t_val = float(np.asarray(tempo).reshape(-1)[0])
            # Average over the beat train rather than quantizing to one FFT lag.
            if len(beats) >= 6:
                period = np.polyfit(np.arange(len(beats)), beats, 1)[0]
                refined = 60 * sr / (FFT_HOP * period)
                if abs(refined - t_val) < t_val * .065:
                    t_val = refined
            if 45.0 <= t_val <= 220.0:
                bpm = int(round(t_val))
        except Exception:
            pass

    # Krumhansl-Schmuckler key estimation from duration-weighted pitch-class histogram
    hist = np.zeros(12, dtype=np.float64)
    for n in notes:
        dur = max(50.0, n["endMs"] - n["startMs"])
        hist[n["midi"] % 12] += dur * float(n.get("vel", 0.75))

    key_sig = "C"
    if float(hist.std()) > 1e-6:
        best_score = -1e9
        for shift in range(12):
            rot = np.roll(hist, -shift)
            s_maj = float(np.corrcoef(rot, KS_MAJOR)[0, 1])
            if s_maj > best_score:
                best_score = s_maj
                key_sig = MAJOR_KEYS[shift]
            s_min = float(np.corrcoef(rot, KS_MINOR)[0, 1])
            if s_min > best_score:
                best_score = s_min
                key_sig = MINOR_KEYS[shift]
    return bpm, key_sig


def _build_parsed_midi_payload(
    track_specs: List[Dict[str, Any]],
    bpm: int,
    key_sig: str,
    engine_id: str,
    engine_label: str,
    elapsed_sec: float,
    pedal_events: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    events: List[Dict[str, Any]] = []
    notes_out: List[Dict[str, Any]] = []
    tracks_meta: List[Dict[str, Any]] = []

    for idx, spec in enumerate(track_specs):
        tr_notes = spec.get("notes") or []
        if not tr_notes:
            continue
        is_drum = bool(spec.get("isDrum", False))
        ch = 9 if is_drum else (idx if idx < 9 else idx + 1)
        program = 128 if is_drum else int(spec.get("program", 0))
        suggested = spec.get("suggestedInstrument", "drums" if is_drum else "piano")
        midis = [n["midi"] for n in tr_notes]
        tracks_meta.append({
            "index": idx,
            "track": idx,
            "name": spec.get("name") or f"音轨 {idx + 1}",
            "noteCount": len(tr_notes),
            "minMidi": int(min(midis)),
            "maxMidi": int(max(midis)),
            "avgMidi": int(round(sum(midis) / len(midis))),
            "channel": ch,
            "isDrum": is_drum,
            "program": program,
            "suggestedInstrument": suggested,
        })
        for n in tr_notes:
            st = float(n["startMs"])
            ed = max(st + 45.0, float(n["endMs"]))
            vel = float(n.get("vel", 0.8))
            m = int(n["midi"])
            events.append({
                "timeMs": st, "track": idx, "trackIndex": idx,
                "channel": ch, "isDrum": is_drum, "program": program,
                "type": "on", "note": m, "vel": vel,
            })
            events.append({
                "timeMs": ed, "track": idx, "trackIndex": idx,
                "channel": ch, "isDrum": is_drum, "program": program,
                "type": "off", "note": m,
            })
            notes_out.append({
                "midi": m, "note": m, "startMs": st, "endMs": ed, "timeMs": st,
                "vel": vel, "trackIndex": idx, "track": idx, "channel": ch, "program": program,
            })

    if pedal_events:
        for pe in pedal_events:
            events.append({
                "timeMs": float(pe["timeMs"]),
                "track": 0, "trackIndex": 0, "channel": 0,
                "type": "sustain", "on": bool(pe["on"]),
            })

    events.sort(key=lambda e: (e["timeMs"], 0 if e["type"] == "off" else (1 if e["type"] == "sustain" else 2)))
    notes_out.sort(key=lambda n: n["startMs"])

    return {
        "events": events,
        "notes": notes_out,
        "tracks": tracks_meta,
        "meta": {
            "format": 1,
            "bpm": bpm,
            "beatsPerBar": 4,
            "beatUnit": 4,
            "hasTimeSig": True,
            "keySig": key_sig,
            "tempoMap": [{"tick": 0, "timeMs": 0, "uspb": int(round(60_000_000 / max(40, bpm))), "bpm": bpm}],
            "tracks": tracks_meta,
            "source": "audio_transcribe",
            "includeDrums": any(t["isDrum"] for t in tracks_meta),
            "engineId": engine_id,
            "engineLabel": engine_label,
            "elapsedSec": round(elapsed_sec, 2),
        },
    }


def _split_hands_tracks(notes: List[Dict[str, Any]], target_inst: str = "piano") -> List[Dict[str, Any]]:
    if target_inst != "piano" or len(notes) < 20:
        prog_map = {"piano": 0, "harp": 46, "violin": 40, "dizi": 73, "guitar": 29, "guzheng": 107, "horn": 60}
        return [{
            "name": "AI 识别主音轨",
            "notes": notes,
            "program": prog_map.get(target_inst, 0),
            "suggestedInstrument": target_inst if target_inst in prog_map else "piano",
        }]
    rh = [n for n in notes if n["midi"] >= 60]
    lh = [n for n in notes if n["midi"] < 60]
    if len(rh) >= 8 and len(lh) >= 8:
        return [
            {"name": "AI 识别 · 右手旋律", "notes": rh, "program": 0, "suggestedInstrument": "piano"},
            {"name": "AI 识别 · 左手伴奏", "notes": lh, "program": 0, "suggestedInstrument": "piano"},
        ]
    return [{"name": "AI 识别钢琴全谱", "notes": notes, "program": 0, "suggestedInstrument": "piano"}]


def _transcribe_bytedance_piano(audio_bytes: bytes, filename: str, t0: float) -> Dict[str, Any]:
    import torch  # type: ignore
    from piano_transcription_inference import PianoTranscription, sample_rate as pt_sr  # type: ignore

    y, _ = _load_audio(audio_bytes, filename, target_sr=pt_sr)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    with _PIANO_PT_LOCK:
        transcriptor = _PIANO_PT_CACHE.get(device)
        if transcriptor is None:
            transcriptor = PianoTranscription(device=device, checkpoint_path=None)
            _PIANO_PT_CACHE[device] = transcriptor
        res = transcriptor.transcribe(y, midi_path=None)
    note_events = res.get("est_note_events", [])
    pedal_raw = res.get("est_pedal_events", [])
    notes = [{
        "midi": int(e["midi_note"]),
        "startMs": round(float(e["onset_time"]) * 1000.0, 1),
        "endMs": round(max(float(e["onset_time"]) + 0.05, float(e["offset_time"])) * 1000.0, 1),
        "vel": round(max(0.20, min(1.0, float(e.get("velocity", 80)) / 127.0)), 3),
    } for e in note_events]
    pedals = []
    for pe in pedal_raw:
        pedals.append({"timeMs": round(float(pe["onset_time"]) * 1000.0, 1), "on": True})
        pedals.append({"timeMs": round(float(pe["offset_time"]) * 1000.0, 1), "on": False})
    bpm, key_sig = _estimate_bpm_and_key(y[::2], pt_sr // 2, notes)
    tracks = _split_hands_tracks(notes, "piano")
    return _build_parsed_midi_payload(
        tracks, bpm, key_sig, "piano_pedal",
        f"ByteDance 钢琴大师 ({'CUDA GPU' if device == 'cuda' else 'CPU'})",
        time.perf_counter() - t0,
        pedal_events=pedals,
    )


def _track_foreground(mix, foreground, stereo, sr, preset, isolated=False):
    import numpy as np
    leveled, rms, floor = _soft_level_audio(foreground, sr)
    frames, onsets = _run_basic_pitch_onnx(leveled)
    if stereo:
        center_rms = _moving_avg_1d(_compute_frame_rms(foreground, len(rms)), 4)
        mix_rms = _moving_avg_1d(_compute_frame_rms(mix, len(rms)), 4)
        frames *= np.clip(center_rms / ((.12 if isolated else .32) * mix_rms + 1e-7), 0, 1)[:, None]
    return _vocal_path(frames, onsets, rms, floor, preset, isolated)


def _pitch_guide(samples):
    """Periodic pitch in tenths of a semitone and level in dB per model frame.
    Only pass measurements to the client, never the isolated recording here.
    """
    import numpy as np
    padded = np.pad(samples, (512, 516))
    down = padded[:len(padded)//4*4].reshape(-1, 4).mean(axis=1)
    windows = np.lib.stride_tricks.sliding_window_view(down, 256)[::64]
    result = []
    for start in range(0, len(windows), 1024):
        _progress()
        x = windows[start:start+1024].astype('d')
        x -= x.mean(axis=1, keepdims=True)
        power = np.cumsum(x*x, axis=1)
        corr = np.fft.irfft(abs(np.fft.rfft(x, 512))**2)[:, :82]
        denom = power[:, -1:] + power[:, -1:-83:-1]
        denom[:, 1:] -= power[:, :81]
        corr *= 2 / np.maximum(denom, 1e-10)
        mid = corr[:, 7:81]
        peaks = np.where((mid > corr[:, 6:80]) & (mid >= corr[:, 8:82]), mid, 0)
        valid = peaks >= np.maximum(.56, .90*peaks.max(axis=1, keepdims=True))
        row = np.arange(len(x))
        k = valid.argmax(axis=1)+7
        a, b, c = (corr[row, k+j] for j in (-1, 0, 1))
        period = k + .5*(c-a)/np.maximum(1e-9, 2*b-a-c)
        midi = 69+12*np.log2((AUDIO_SAMPLE_RATE/4/440)/np.maximum(1, period))
        db = 10*np.log10(np.maximum(1e-10, power[:, -1]/256))
        result.extend(np.column_stack((np.where(valid.any(axis=1), midi*10, 0), db)).round().astype(int).ravel().tolist())
    return result


def _game_lead(voice):
    """OpenVPI GAME small, 44.1 kHz mono. Match workers/singing.js at 10 ms/frame."""
    import numpy as np
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, os.cpu_count() or 1)
    options.enable_cpu_mem_arena = False

    def load(name):
        path = os.path.join(ROOT, "vendor", "game", name + ".onnx")
        return ort.InferenceSession(path, options, providers=["CPUExecutionProvider"])

    encoder, segmenter, lengths, estimator = map(load, ("encoder", "segmenter", "bd2dur", "estimator"))
    voice = np.ascontiguousarray(voice, dtype=np.float32)
    peak = max(float(np.max(np.abs(voice))), 1e-6)
    hop, core, context = 441, 1200, 100
    frames = voice[:len(voice)//hop*hop].reshape(-1, hop)
    power = np.einsum("ij,ij->i", frames, frames)
    active = np.count_nonzero(power > hop*(peak*.035)**2)
    line, covered = [], 0
    threshold = np.array(.2, "f")
    end = 0
    total = math.ceil(len(voice)/hop)
    while end < total:
        start, end = end, total
        left = max(0, start-context)
        if total-start > core+context:
            # Tie-break toward the latest quiet 100 ms window.
            limit = start+core
            energy = np.convolve(power[limit-205:limit+5], np.ones(10), "valid")
            end = limit-int(np.argmin(energy[::-1]))
        clip = voice[left*hop:(end+context)*hop]
        if np.max(np.abs(clip)) <= .0001:
            continue
        seg, est, mask = encoder.run(None, dict(waveform=clip[None], duration=np.array([len(clip)/44100], "f")))
        blank = np.zeros_like(mask)
        boundaries = blank
        for i in range(4):
            _progress()
            boundaries, = segmenter.run(None, dict(
                x_seg=seg, language=np.array([0], "int64"), known_boundaries=blank,
                prev_boundaries=boundaries, t=np.array([i/4], "f"), maskT=mask,
                threshold=threshold, radius=np.array(2, "int64")))
        durations, mask_n = lengths.run(None, dict(boundaries=boundaries, maskT=mask))
        presence, scores = estimator.run(None, dict(
            x_est=est, boundaries=boundaries, maskT=mask, maskN=mask_n, threshold=threshold))
        pos = left
        for duration, voiced, pitch in zip(durations[0], presence[0], scores[0]):
            a, pos = pos, pos + round(float(duration)*100)
            if not voiced or pos <= start or a >= end or not np.isfinite(pitch):
                continue
            continued = a < start
            cut = continued or pos > end
            a, b = max(a, start), min(pos, end)
            midi = round(float(pitch))
            if not 32 <= midi <= 95 or (not cut and b-a < 6):
                continue
            part = voice[a*hop:b*hop]
            rms = math.sqrt(float(np.dot(part, part)) / ((b-a)*hop)) / peak
            if rms <= .014:
                continue
            stop = min(b*10, round(len(voice)/44.1))
            prev = line[-1] if line else None
            if (prev and prev["midi"] == midi and prev["endMs"] == a*10 and
                    (continued or b-a < 9 or prev["endMs"]-prev["startMs"] < 90)):
                prev["endMs"] = stop
            else:
                line.append(dict(midi=midi, startMs=a*10, endMs=stop, vel=min(.91, .43+.68*math.sqrt(rms))))
            covered += b-a
    if covered < active*.48:
        return []
    return [n for n in line if n["endMs"]-n["startMs"] >= 55]


def _stable_bass(source):
    """A short kick can sweep through several bass keys. Require a narrow
    stationary peak for at least six frames before proposing a missing note."""
    import numpy as np
    from scipy.signal import resample_poly
    y = resample_poly(source, 1, 8)
    hop = 64
    windows = np.lib.stride_tricks.sliding_window_view(np.pad(y, 256), 512)[::hop]
    window = np.hanning(512)
    peaks, levels, reference = [], [], []
    for start in range(0, len(windows), 512):
        _progress()
        mag = np.abs(np.fft.rfft(windows[start:start+512]*window, 2048))[:, :360]
        k = 25+np.argmax(mag[:, 25:91], axis=1)
        a, b, c = (mag[np.arange(len(k)), k+j] for j in (-1, 0, 1))
        delta = np.clip(.5*(c-a)/np.maximum(2*b-a-c, 1e-9), -.5, .5)
        peaks.extend(69+12*np.log2((k+delta)*AUDIO_SAMPLE_RATE/(8*2048*440)))
        levels.extend(np.where((b>a) & (b>c), b, 0))
        reference.extend(mag.max(axis=1))
    pitches = np.rint(peaks).astype(int)
    strong = np.array(levels) > np.maximum(.35*np.array(reference), .08*max(levels))
    frame_ms = 1000*hop*8/AUDIO_SAMPLE_RATE
    i = 0
    while i < len(peaks):
        end = i+1
        while end < len(peaks) and strong[end] and pitches[end] == pitches[i]:
            end += 1
        if strong[i] and end-i >= 6 and np.std(peaks[i:end]) < .27:
            yield dict(midi=int(pitches[i]), startMs=round(i*frame_ms, 1),
                       endMs=round((end-1)*frame_ms, 1), vel=.74)
        i = end


def _backing_layers(source, frames, rms, floor, onset, frame, min_frames, preset):
    """Find masked notes in two additional views. The client resolves overlap
    with the original attacks before merging the new candidates."""
    import numpy as np
    from scipy.signal import butter, sosfiltfilt

    candidates = list(_stable_bass(source))
    for kind, order, cutoff, low, high in (("lowpass", 4, 165, 26, 47),
                                           ("highpass", 2, 230, 50, 89)):
        sos = butter(order, cutoff, btype=kind, fs=AUDIO_SAMPLE_RATE, output="sos")
        band = sosfiltfilt(sos, source).astype("f")
        if np.dot(band, band) < .0025*np.dot(source, source):
            continue
        f, o = _run_basic_pitch_onnx(_soft_level_audio(band)[0])
        notes = _extract_poly_notes(f, o, onset, frame, min_frames,
                                    orig_rms=rms, noise_floor=floor, preset=preset)
        for n in notes:
            if not low <= n["midi"] <= high:
                continue
            a, b = [round(n[k]*AUDIO_SAMPLE_RATE/(1000*FFT_HOP)) for k in ("startMs", "endMs")]
            evidence = frames[a:b, n["midi"]-MIDI_OFFSET]
            if len(evidence) and (evidence.max() >= .215 or n["vel"] >= .68):
                candidates.append(n)
    return candidates


def _center_signal(audio, mid):
    """Remove a correlated off-centre source, only for asymmetric stereo.
    Reject diffuse fields, dual mono and recordings panned as a whole."""
    import numpy as np
    side = _half_rate((audio[:, 0]-audio[:, 1])*.5)
    ss, mm, sm = (float(np.dot(a, b)) for a, b in ((side, side), (mid, mid), (side, mid)))
    if ss < max(1e-8, .001*mm) or ss > .32*mm:
        return None
    ratio = sm*sm / (ss*mm)
    if not .11 <= ratio <= .78 or abs(sm/ss) > 12:
        return None
    return mid - side*(sm/ss)


def _analyze_song(audio_bytes, filename, inst, mode, preset, onset, frame, min_frames, drums, t0):
    """Return measured candidates only. The client groups tracks and selects
    instrumental passages identically for ONNX and browser results."""
    import numpy as np
    audio, rate = _load_audio(audio_bytes, filename, target_sr=44100, stereo=True)
    sr = rate // 2
    if len(audio) < 4096:
        raise ValueError("音频过短或解码后无有效波形")
    if audio.ndim == 1:
        audio = np.column_stack((audio, audio))
    mono = audio.mean(axis=1)
    mix = _half_rate(mono)
    backing = None
    faithful = mode in ("original", "backing")
    if faithful:
        voice, backing = _separate_voice(audio, clean_stems=True)
        _quiet_vocal_bleed(voice, mono)
    else:
        voice = _separate_voice(audio)
    foreground = _half_rate(voice)
    center = _center_signal(audio, mix) if mode == "smart" else None
    del audio, mono
    floor_peak = max(1e-6, .015 * float(np.max(np.abs(mix))))
    # Very faint instrumental leakage can trigger confident phantom syllables.
    # Keep the lower threshold for explicitly requested vocal stems.
    minimum = .01 if mode in ("smart", "arrange", "split") else .0009
    has_front = (np.max(np.abs(foreground)) >= floor_peak and
                 np.dot(foreground, foreground) > minimum*np.dot(mix, mix))
    if not has_front and mode in ("original", "lead"):
        raise ValueError("未检测到清晰歌声，请尝试纯音乐演奏")
    lead, other, upper, dominant = [], [], [], []
    _progress(50, "识别歌声")
    if has_front and mode in ("smart", "lead", "arrange", "split"):
        try:
            lead = _game_lead(voice)
        except TranscriptionCancelled:
            raise
        except Exception as error:
            import logging
            logging.getLogger(__name__).warning("GAME unavailable, using Basic Pitch: %s", error)
    model = "GAME" if lead else "Basic Pitch"
    if has_front and not lead:
        lead = _track_foreground(mix, foreground, True, sr, preset, isolated=True)
    layers = []
    if mode != "lead":
        # Use the unmodified mix for instrumental fills. For backing use
        # the complementary mask, retaining the bass absent from the lead.
        source = mix
        if mode != "smart" and has_front:
            source = _half_rate(backing) if backing is not None else mix - foreground
        del backing
        if np.max(np.abs(source)) >= floor_peak:
            leveled, rms, floor = _soft_level_audio(source, sr)
            frames, onsets = _run_basic_pitch_onnx(leveled)
            if mode == "smart" and model != "GAME":
                band = frames[:, 36-MIDI_OFFSET:89-MIDI_OFFSET]
                midi = 36+band.argmax(axis=1)
                attack = onsets[np.arange(len(midi)), midi-MIDI_OFFSET]
                dominant = (10000*midi + 100*np.rint(100*band.max(axis=1)) +
                            np.minimum(99, np.rint(100*attack))).astype(int).tolist()
            if mode == "smart" or (inst == "piano" and mode in ("arrange", "split")):
                # Keep upper-register evidence before chord pruning. Pack
                # MIDI pitch and two-digit confidence into one integer.
                low, high = 54, 82
                if mode == "smart":
                    low = 52 if model == "GAME" else 64
                band = frames[:, low-MIDI_OFFSET:high+1-MIDI_OFFSET]
                upper = (100*(low+band.argmax(axis=1)) +
                         np.minimum(99, np.rint(100*band.max(axis=1)))).astype(int).tolist()
            other = _extract_poly_notes(frames, onsets, onset, frame, min_frames,
                                        orig_rms=rms, noise_floor=floor, preset=preset)
            if faithful and preset != "clean" and _has_pkg("scipy"):
                _progress(79, "复核低音与和弦")
                layers = _backing_layers(source, frames, rms, floor, onset, frame, min_frames, preset)
            del frames, onsets, leveled
    specs, roles = [], []
    if lead:
        specs.append({"name": "前景旋律", "notes": lead, "suggestedInstrument": inst})
        roles.append("lead")
    if other:
        specs.append({"name": "原曲音符", "notes": other, "suggestedInstrument": inst})
        roles.append("backing")
    if drums and (mode == "split" or faithful) and _has_pkg("librosa"):
        hits = _extract_percussive_drums(source if faithful else mix, sr)
        if hits:
            specs.append({"name": "鼓组", "notes": hits, "isDrum": True})
            roles.append("drums")
    if not specs:
        raise ValueError("没有检测到稳定的音高，请尝试更清晰的片段或精细识别")
    _progress(80, "测算速度和调性")
    bpm, key_sig = _estimate_bpm_and_key(mix, sr, other or lead)
    method = "Kim Vocal 2 + " + model
    payload = _build_parsed_midi_payload(specs, bpm, key_sig, "local_song",
                                         "本地 · " + method, time.perf_counter()-t0)
    payload["meta"].update(songCandidates=roles, separator=method, durationSec=len(voice)/rate)
    if center is not None:
        _progress(81, "复核中央声部")
        leveled, rms, floor = _soft_level_audio(center, sr)
        frames, onsets = _run_basic_pitch_onnx(leveled)
        payload["centerNotes"] = _extract_poly_notes(frames, onsets, onset, frame, min_frames,
                                                       orig_rms=rms, noise_floor=floor, preset=preset)
    if layers:
        payload["backingCandidates"] = layers
    if lead and not faithful:
        payload["pitchGuide"] = _pitch_guide(foreground)
    if upper:
        payload["upperGuide"] = upper
    if dominant:
        payload["periodGuide"] = _pitch_guide(mix)[::2]
        payload["dominantGuide"] = dominant
    _progress(93, "同步音轨")
    if mode == "original":
        # Only this mode returns audio. No song or stem is saved on the server.
        import base64
        payload["meta"]["voiceRate"] = rate
        pcm = (np.clip(voice, -1, 1) * 32767).astype("<i2")
        payload["voicePCM"] = base64.b64encode(pcm).decode("ascii")
    return payload


def _band_singing(audio_bytes, filename):
    """Probe three passages in one separator window before analyzing a whole song."""
    import numpy as np
    audio, rate = _load_audio(audio_bytes, filename, target_sr=44100, stereo=True)
    if audio.ndim == 1:
        audio = np.column_stack((audio, audio))
    width = int(1.5*rate)
    if len(audio) > 3*width:
        starts = [round((len(audio)-width)*p) for p in (.25, .5, .75)]
        probe = np.concatenate([audio[s:s+width] for s in starts])
        sample = _separate_voice(probe)
        # Avoid classifying a single instrumental flourish as a singer.
        ratios = np.std(sample.reshape(3,-1), axis=1) / np.maximum(
            1e-5, np.std(probe.mean(axis=1).reshape(3,-1), axis=1))
        if np.count_nonzero(ratios > .16) < 2:
            return None
    voice = _separate_voice(audio)
    mono = audio.mean(axis=1)
    if np.dot(voice, voice) < .025*np.dot(mono, mono):
        return None
    line = _game_lead(voice)
    coverage = sum(n["endMs"]-n["startMs"] for n in line)
    if len(line) < 4 or coverage < 150*len(audio)/rate:
        return None
    return _half_rate(mono-voice), line


def transcribe_audio_bytes(
    audio_bytes: bytes,
    filename: str = "audio.mp3",
    mode: str = "auto",
    target_inst: str = "piano",
    onset_thresh: float = 0.50,
    frame_thresh: float = 0.30,
    min_note_ms: float = 65.0,
    preset: Optional[str] = None,
    include_drums: bool = False,
    song_mode: str = "full",
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    caps = get_capabilities()
    if not caps["available"]:
        raise RuntimeError("本地未检测到可用的音频转谱推理依赖 (onnxruntime / basic-pitch nmp.onnx)")

    raw_on = float(onset_thresh)
    raw_fr = float(frame_thresh)
    raw_ms = float(min_note_ms)
    onset_thresh = max(0.20, min(0.85, raw_on if math.isfinite(raw_on) else 0.50))
    frame_thresh = max(0.15, min(0.75, raw_fr if math.isfinite(raw_fr) else 0.30))
    safe_min_ms = max(35.0, min(500.0, raw_ms if math.isfinite(raw_ms) else 65.0))
    min_frames = max(3, int(round((safe_min_ms / 1000.0) * ANNOTATIONS_FPS)))
    preset_name = _resolve_preset_name(preset, onset_thresh)

    chosen = mode
    if chosen == "auto":
        chosen = caps["defaultEngine"] or "local_onnx"

    if song_mode in ("arrange", "smart", "lead", "backing", "original", "split"):
        return _analyze_song(audio_bytes, filename, target_inst, song_mode, preset_name,
                             onset_thresh, frame_thresh, min_frames, include_drums, t0)

    if chosen == "piano_pedal" and any(e["id"] == "piano_pedal" for e in caps["engines"]):
        return _transcribe_bytedance_piano(audio_bytes, filename, t0)

    y, sr = _load_audio(audio_bytes, filename, target_sr=AUDIO_SAMPLE_RATE)
    if len(y) < 2048:
        raise ValueError("音频过短或解码后无有效波形")

    if chosen == "local_hpss_band" and _has_pkg("librosa"):
        singing = None
        if caps["vocalSeparation"] and caps["singingTranscription"]:
            try:
                singing = _band_singing(audio_bytes, filename)
            except TranscriptionCancelled:
                raise
            except Exception as error:
                import logging
                logging.getLogger(__name__).warning("Vocal pass unavailable, using full mix: %s", error)
        instruments = singing[0] if singing else y
        y_mel, _ = _fast_attack_preserving_hpss(instruments, sr)
        drum_notes = _extract_percussive_drums(y, sr)
        frames, onsets, orig_rms, noise_floor = _band_matrices(instruments, y_mel, sr, drum_notes)
        harm_notes = _extract_poly_notes(
            frames, onsets, onset_thresh, frame_thresh, min_frames,
            orig_rms=orig_rms, noise_floor=noise_floor, preset=preset_name,
        )
        if singing:
            # Keep the measured melody at concert pitch and its original timing.
            # End an already sounding key at the singer's attack. Don't
            # retrigger its decaying tail when the singer releases it.
            lead = singing[1]
            cursor, backing = 0, []
            for n in harm_notes:
                while cursor < len(lead) and lead[cursor]["endMs"] <= n["startMs"]:
                    cursor += 1
                j = cursor
                while j < len(lead) and lead[j]["startMs"] < n["endMs"]:
                    if n["midi"] == lead[j]["midi"]:
                        if lead[j]["startMs"]-n["startMs"] >= safe_min_ms:
                            backing.append(dict(n, endMs=lead[j]["startMs"]))
                        break
                    j += 1
                else:
                    backing.append(n)
            harm_notes = sorted(backing + lead, key=lambda n: n["startMs"])
        bpm, key_sig = _estimate_bpm_and_key(y, sr, harm_notes)
        track_specs = _split_hands_tracks(harm_notes, target_inst)
        if include_drums and drum_notes:
            track_specs.append({
                "name": "AI 鼓组 · 实测瞬态",
                "notes": drum_notes,
                "isDrum": True,
                "program": 128,
                "suggestedInstrument": "drums",
            })
        return _build_parsed_midi_payload(
            track_specs, bpm, key_sig, "local_hpss_band",
            "本地双轨 AI（GAME 歌声 + HPSS 伴奏）" if singing else "本地双轨 AI（原声 + HPSS 交叉识别）",
            time.perf_counter() - t0,
        )

    # Default fast solo/polyphonic local ONNX path with silence-gated soft leveling + density-adaptive decoding
    y_lvl, orig_rms, noise_floor = _soft_level_audio(y, sr)
    frames, onsets = _run_basic_pitch_onnx(y_lvl)
    notes = _extract_poly_notes(
        frames, onsets, onset_thresh, frame_thresh, min_frames,
        orig_rms=orig_rms, noise_floor=noise_floor, preset=preset_name,
    )
    bpm, key_sig = _estimate_bpm_and_key(y, sr, notes)
    track_specs = _split_hands_tracks(notes, target_inst)
    return _build_parsed_midi_payload(
        track_specs, bpm, key_sig, "local_onnx",
        "本地极速 AI（密度自适应 Basic Pitch ONNX）",
        time.perf_counter() - t0,
    )


if __name__ == "__main__":
    import argparse
    import json

    parser = argparse.ArgumentParser(description="QuYin Local Audio-to-MIDI Transcriber")
    parser.add_argument("input", nargs="?", help="Audio file path (.mp3/.wav/.flac/.m4a/.ogg)")
    parser.add_argument("--mode", default="auto", choices=["auto", "local_onnx", "local_hpss_band", "piano_pedal"])
    parser.add_argument("--preset", default="balanced", choices=["balanced", "detailed", "clean"])
    parser.add_argument("--inst", default="piano")
    parser.add_argument("--drums", action="store_true", help="Include detected drums in band mode")
    parser.add_argument("--caps", action="store_true", help="Print local engine capabilities JSON")
    args = parser.parse_args()

    preset_defaults = {
        "balanced": (0.50, 0.30, 65.0),
        "detailed": (0.40, 0.24, 52.0),
        "clean": (0.62, 0.38, 85.0),
    }

    if args.caps or not args.input:
        print(json.dumps(get_capabilities(), ensure_ascii=False, indent=2))
    else:
        on_t, fr_t, min_ms = preset_defaults[args.preset]
        with open(args.input, "rb") as fh:
            res = transcribe_audio_bytes(
                fh.read(), os.path.basename(args.input),
                mode=args.mode, target_inst=args.inst, include_drums=args.drums,
                onset_thresh=on_t, frame_thresh=fr_t, min_note_ms=min_ms, preset=args.preset,
            )
        print(json.dumps({
            "tracks": res["tracks"],
            "meta": {k: v for k, v in res["meta"].items() if k != "tracks"},
            "noteCount": len(res["notes"]),
            "eventCount": len(res["events"]),
        }, ensure_ascii=False, indent=2))
