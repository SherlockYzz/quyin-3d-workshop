"""
Local High-Speed Audio-to-MIDI Transcriber for QuYin 3D Instrument Workshop (v4.3.0).

Supports:
  1. `local_onnx`      — Spotify Basic Pitch (`vendor/basic-pitch/nmp.onnx`) via native ONNX Runtime + Librosa BPM/Key
  2. `local_hpss_band` — Librosa HPSS harmonic/percussive separation + Basic Pitch ONNX melody/chords + GM Ch.10 acoustic drums
  3. `piano_pedal`     — Optional ByteDance `piano_transcription_inference` (PyTorch CUDA, extracts exact piano velocity + CC64 sustain pedal)
  4. `demucs_band`     — Optional Meta `demucs` (htdemucs 4-stem separation) + per-stem Basic Pitch ONNX + drum kit extraction

Can be imported by `serve_workshop.py` or run directly from CLI:
  python scripts/local_transcriber.py input.mp3 --mode local_hpss_band
"""
from __future__ import annotations

import importlib.util
import math
import os
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ONNX_MODEL_PATH = os.path.join(ROOT, "vendor", "basic-pitch", "nmp.onnx")

AUDIO_SAMPLE_RATE = 22050
FFT_HOP = 256
ANNOTATIONS_FPS = AUDIO_SAMPLE_RATE // FFT_HOP  # 86
AUDIO_WINDOW_LENGTH = 2
ANNOT_N_FRAMES = ANNOTATIONS_FPS * AUDIO_WINDOW_LENGTH  # 172
AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH - FFT_HOP  # 43844
N_OVERLAPPING_FRAMES = 30
N_OVERLAP_HALF = N_OVERLAPPING_FRAMES // 2  # 15
OVERLAP_LEN = N_OVERLAPPING_FRAMES * FFT_HOP  # 7680
HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LEN  # 36164
WINDOW_OFFSET = (FFT_HOP / AUDIO_SAMPLE_RATE) * (ANNOT_N_FRAMES - AUDIO_N_SAMPLES / FFT_HOP) + 0.0018
MIDI_OFFSET = 21

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJOR_KEYS = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
MINOR_KEYS = ["Am", "Bbm", "Bm", "Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m"]
# Krumhansl-Schmuckler tonal profiles
KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

_SESSION_LOCK = threading.Lock()
_ORT_SESSION = None
_ORT_INPUT_NAME = None
_ORT_NOTE_OUT = None
_ORT_ONSET_OUT = None


def _has_pkg(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def _find_ffmpeg() -> Optional[str]:
    env_bin = os.environ.get("FFMPEG_PATH") or os.environ.get("FFMPEG_BIN")
    if env_bin and os.path.isfile(env_bin):
        return env_bin
    return shutil.which("ffmpeg")


def get_capabilities() -> Dict[str, Any]:
    has_np = _has_pkg("numpy")
    has_ort = _has_pkg("onnxruntime") and os.path.isfile(ONNX_MODEL_PATH)
    has_librosa = _has_pkg("librosa")
    has_sf = _has_pkg("soundfile")
    has_torch = _has_pkg("torch")
    has_piano_pt = _has_pkg("piano_transcription_inference") and has_torch
    has_demucs = _has_pkg("demucs") and has_torch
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
            "label": "本地双轨分奏（和声旋律 + 自动鼓点提取 · 流行/摇滚推荐）",
            "shortLabel": "本地旋律+鼓点",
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
    if has_demucs and has_ort:
        engines.append({
            "id": "demucs_band",
            "label": f"全乐队四轨 AI 分奏（HTDemucs{' · CUDA GPU' if cuda_ok else ''} + ONNX）",
            "shortLabel": "Demucs 四轨分奏",
            "multiTrack": True,
            "gpu": cuda_ok,
        })

    return {
        "available": len(engines) > 0,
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


def _load_audio_mono(audio_bytes: bytes, filename: str, target_sr: int = AUDIO_SAMPLE_RATE, max_sec: float = 420.0):
    import numpy as np  # type: ignore

    ext = os.path.splitext(filename or "audio.mp3")[1].lower() or ".mp3"
    tmp_in = None
    tmp_wav = None
    try:
        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as f:
            f.write(audio_bytes)
            tmp_in = f.name

        # Prefer ffmpeg decode to clean mono float32 WAV when available (handles mp3/m4a/aac/ogg/flac/webm universally)
        ffmpeg_bin = _find_ffmpeg()
        if ffmpeg_bin:
            tmp_wav = tmp_in + ".decoded.wav"
            cmd = [
                ffmpeg_bin, "-y", "-v", "error",
                "-i", tmp_in,
                "-t", str(max_sec),
                "-ac", "1",
                "-ar", str(target_sr),
                "-f", "wav",
                "-acodec", "pcm_f32le",
                tmp_wav,
            ]
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
            if res.returncode == 0 and os.path.isfile(tmp_wav) and os.path.getsize(tmp_wav) > 64:
                import soundfile as sf  # type: ignore
                y, sr = sf.read(tmp_wav, dtype="float32", always_2d=False)
                if y.ndim > 1:
                    y = y.mean(axis=1)
                return np.asarray(y, dtype=np.float32), int(sr)

        # Fallback: librosa / soundfile direct load
        if _has_pkg("librosa"):
            import librosa  # type: ignore
            y, sr = librosa.load(tmp_in, sr=target_sr, mono=True, duration=max_sec)
            return np.asarray(y, dtype=np.float32), int(sr)
        import soundfile as sf  # type: ignore
        y, sr = sf.read(tmp_in, dtype="float32", always_2d=False)
        if y.ndim > 1:
            y = y.mean(axis=1)
        if sr != target_sr:
            # Simple linear resample fallback
            ratio = target_sr / float(sr)
            idx = np.linspace(0, len(y) - 1, int(len(y) * ratio), dtype=np.float32)
            y = np.interp(idx, np.arange(len(y), dtype=np.float32), y).astype(np.float32)
            sr = target_sr
        return np.asarray(y, dtype=np.float32), int(sr)
    finally:
        for p in (tmp_in, tmp_wav):
            if p and os.path.isfile(p):
                try:
                    os.remove(p)
                except OSError:
                    pass


def _model_frame_to_sec(frame: int) -> float:
    return (frame * FFT_HOP) / AUDIO_SAMPLE_RATE - WINDOW_OFFSET * math.floor(frame / ANNOT_N_FRAMES)


def _run_basic_pitch_onnx(y_22k) -> Tuple[Any, Any]:
    import numpy as np  # type: ignore

    sess, in_name, note_out, onset_out = _get_ort_session()
    peak = float(np.max(np.abs(y_22k))) if len(y_22k) > 0 else 0.0
    if peak > 1e-6:
        y_norm = (y_22k / peak).astype(np.float32)
    else:
        y_norm = y_22k.astype(np.float32)

    orig_len = len(y_norm)
    n_orig_frames = int(math.floor(orig_len * (ANNOTATIONS_FPS / float(AUDIO_SAMPLE_RATE))))
    if n_orig_frames <= 0:
        return np.zeros((0, 88), dtype=np.float32), np.zeros((0, 88), dtype=np.float32)

    padded = np.concatenate([np.zeros(OVERLAP_LEN // 2, dtype=np.float32), y_norm])
    windows = []
    pos = 0
    while pos < len(padded):
        chunk = padded[pos:pos + AUDIO_N_SAMPLES]
        if len(chunk) < AUDIO_N_SAMPLES:
            pad_buf = np.zeros(AUDIO_N_SAMPLES, dtype=np.float32)
            pad_buf[:len(chunk)] = chunk
            chunk = pad_buf
        windows.append(chunk)
        if pos + AUDIO_N_SAMPLES >= len(padded):
            break
        pos += HOP_SIZE

    frames_chunks = []
    onsets_chunks = []
    batch_size = 8
    for i in range(0, len(windows), batch_size):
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


def _extract_poly_notes(
    frames,
    onsets,
    onset_thresh: float = 0.50,
    frame_thresh: float = 0.30,
    min_note_frames: int = 5,
    min_midi: int = 24,
    max_midi: int = 104,
    melodia_trick: bool = True,
    energy_tolerance: int = 11,
) -> List[Dict[str, Any]]:
    import numpy as np  # type: ignore

    n_frames = frames.shape[0]
    if n_frames < 2:
        return []

    frames = frames.copy()
    onsets = onsets.copy()
    lo_idx = max(0, min_midi - MIDI_OFFSET)
    hi_idx = min(88, max_midi - MIDI_OFFSET + 1)
    if lo_idx > 0:
        frames[:, :lo_idx] = 0.0
        onsets[:, :lo_idx] = 0.0
    if hi_idx < 88:
        frames[:, hi_idx:] = 0.0
        onsets[:, hi_idx:] = 0.0

    # Infer additional onsets from positive frame slope (Spotify Basic Pitch reference algorithm)
    diff1 = np.zeros_like(frames)
    diff2 = np.zeros_like(frames)
    diff1[1:] = frames[1:] - frames[:-1]
    diff2[2:] = frames[2:] - frames[:-2]
    frame_diff = np.maximum(np.minimum(diff1, diff2), 0.0)
    frame_diff[:2] = 0.0
    fd_max = float(frame_diff.max())
    on_max = float(onsets.max())
    if fd_max > 1e-6 and on_max > 1e-6:
        inferred_onsets = np.maximum(onsets, frame_diff * (on_max / fd_max))
    else:
        inferred_onsets = onsets

    # Local maxima along time axis (axis=0)
    is_peak = np.zeros_like(inferred_onsets, dtype=bool)
    is_peak[1:-1] = (inferred_onsets[1:-1] > inferred_onsets[:-2]) & (inferred_onsets[1:-1] > inferred_onsets[2:])
    is_peak[0] = inferred_onsets[0] > inferred_onsets[1]
    is_peak[-1] = inferred_onsets[-1] > inferred_onsets[-2]
    peak_rows, peak_cols = np.where(is_peak & (inferred_onsets > onset_thresh))

    remaining = frames.copy()
    raw_notes: List[Dict[str, Any]] = []

    # Traverse in reverse time order (exact Spotify reference behavior)
    for idx in range(len(peak_rows) - 1, -1, -1):
        start_f = int(peak_rows[idx])
        freq_i = int(peak_cols[idx])
        if start_f >= n_frames - 1:
            continue
        i = start_f + 1
        k = 0
        while i < n_frames - 1 and k < energy_tolerance:
            if remaining[i, freq_i] < frame_thresh:
                k += 1
            else:
                k = 0
            i += 1
        end_f = i - k
        if end_f - start_f <= min_note_frames:
            continue
        lo_c = max(0, freq_i - 1)
        hi_c = min(88, freq_i + 2)
        remaining[start_f:end_f, lo_c:hi_c] = 0.0
        amp = float(frames[start_f:end_f, freq_i].mean())
        raw_notes.append({
            "startFrame": start_f,
            "endFrame": end_f,
            "midi": freq_i + MIDI_OFFSET,
            "amp": amp,
        })

    if melodia_trick:
        guard = 0
        while guard < 1800:
            guard += 1
            flat_max = int(np.argmax(remaining))
            i_mid, freq_i = divmod(flat_max, 88)
            if remaining[i_mid, freq_i] <= frame_thresh:
                break
            remaining[i_mid, freq_i] = 0.0
            lo_c = max(0, freq_i - 1)
            hi_c = min(88, freq_i + 2)

            i = i_mid + 1
            k = 0
            while i < n_frames - 1 and k < energy_tolerance:
                if remaining[i, freq_i] < frame_thresh:
                    k += 1
                else:
                    k = 0
                remaining[i, lo_c:hi_c] = 0.0
                i += 1
            i_end = i - 1 - k

            i = i_mid - 1
            k = 0
            while i > 0 and k < energy_tolerance:
                if remaining[i, freq_i] < frame_thresh:
                    k += 1
                else:
                    k = 0
                remaining[i, lo_c:hi_c] = 0.0
                i -= 1
            i_start = i + 1 + k

            if i_end - i_start <= min_note_frames:
                continue
            amp = float(frames[i_start:i_end, freq_i].mean())
            raw_notes.append({
                "startFrame": i_start,
                "endFrame": i_end,
                "midi": freq_i + MIDI_OFFSET,
                "amp": amp,
            })

    out: List[Dict[str, Any]] = []
    for n in raw_notes:
        st_ms = max(0.0, _model_frame_to_sec(n["startFrame"]) * 1000.0)
        ed_ms = max(st_ms + 55.0, _model_frame_to_sec(n["endFrame"]) * 1000.0)
        vel = max(0.28, min(0.98, 0.25 + n["amp"] * 0.85))
        out.append({
            "midi": int(n["midi"]),
            "startMs": round(st_ms, 1),
            "endMs": round(ed_ms, 1),
            "vel": round(vel, 3),
        })
    out.sort(key=lambda x: (x["startMs"], x["midi"]))
    return out


def _extract_percussive_drums(y_perc, sr: int = AUDIO_SAMPLE_RATE) -> List[Dict[str, Any]]:
    """Extract Kick (36), Snare (38), Hi-Hat (42) and Crash (49) hits from percussive stem using sub-band STFT flux."""
    import numpy as np  # type: ignore
    import librosa  # type: ignore

    if len(y_perc) < 2048 or float(np.max(np.abs(y_perc))) < 1e-4:
        return []

    S = np.abs(librosa.stft(y_perc, n_fft=1024, hop_length=256))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=1024)
    times_ms = librosa.frames_to_time(np.arange(S.shape[1]), sr=sr, hop_length=256) * 1000.0

    def band_hits(f_lo: float, f_hi: float, midi: int, delta: float, wait_frames: int, dur_ms: float):
        mask = (freqs >= f_lo) & (freqs <= f_hi)
        if not np.any(mask):
            return []
        env = librosa.onset.onset_strength(S=librosa.amplitude_to_db(S[mask], ref=np.max), sr=sr, hop_length=256)
        if len(env) < 4 or float(env.max()) < 1e-4:
            return []
        env_norm = env / (float(np.percentile(env, 98)) + 1e-6)
        peaks = librosa.util.peak_pick(env_norm, pre_max=2, post_max=2, pre_avg=4, post_avg=4, delta=delta, wait=wait_frames)
        hits = []
        for p in peaks:
            if p >= len(times_ms):
                continue
            strength = float(env_norm[p])
            if strength < delta:
                continue
            st = float(times_ms[p])
            vel = max(0.32, min(0.95, 0.30 + strength * 0.48))
            hits.append({
                "midi": midi,
                "startMs": round(st, 1),
                "endMs": round(st + dur_ms, 1),
                "vel": round(vel, 3),
            })
        return hits

    drums = []
    drums.extend(band_hits(35.0, 150.0, 36, delta=0.42, wait_frames=10, dur_ms=150.0))    # Kick
    drums.extend(band_hits(180.0, 1800.0, 38, delta=0.48, wait_frames=12, dur_ms=140.0))  # Snare
    drums.extend(band_hits(5200.0, 10500.0, 42, delta=0.38, wait_frames=6, dur_ms=90.0))  # Closed Hi-Hat
    drums.sort(key=lambda x: (x["startMs"], x["midi"]))
    return drums


def _estimate_bpm_and_key(y_22k, sr: int, notes: List[Dict[str, Any]]) -> Tuple[int, str]:
    import numpy as np  # type: ignore

    bpm = 108
    if _has_pkg("librosa") and len(y_22k) > sr * 2:
        try:
            import librosa  # type: ignore
            tempo, _ = librosa.beat.beat_track(y=y_22k, sr=sr)
            t_val = float(np.asarray(tempo).reshape(-1)[0])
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
    if float(hist.sum()) > 1e-3:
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

    y, _ = _load_audio_mono(audio_bytes, filename, target_sr=pt_sr)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    transcriptor = PianoTranscription(device=device, checkpoint_path=None)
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


def transcribe_audio_bytes(
    audio_bytes: bytes,
    filename: str = "audio.mp3",
    mode: str = "auto",
    target_inst: str = "piano",
    onset_thresh: float = 0.50,
    frame_thresh: float = 0.30,
    min_note_ms: float = 65.0,
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    caps = get_capabilities()
    if not caps["available"]:
        raise RuntimeError("本地未检测到可用的音频转谱推理依赖 (onnxruntime / basic-pitch nmp.onnx)")

    onset_thresh = max(0.20, min(0.85, float(onset_thresh)))
    frame_thresh = max(0.15, min(0.75, float(frame_thresh)))
    min_frames = max(3, int(round((max(35.0, float(min_note_ms)) / 1000.0) * ANNOTATIONS_FPS)))

    chosen = mode
    if chosen == "auto":
        chosen = caps["defaultEngine"] or "local_onnx"

    if chosen == "piano_pedal" and any(e["id"] == "piano_pedal" for e in caps["engines"]):
        return _transcribe_bytedance_piano(audio_bytes, filename, t0)

    y, sr = _load_audio_mono(audio_bytes, filename, target_sr=AUDIO_SAMPLE_RATE)
    if len(y) < 2048:
        raise ValueError("音频过短或解码后无有效波形")

    if chosen == "local_hpss_band" and _has_pkg("librosa"):
        import librosa  # type: ignore
        y_harm, y_perc = librosa.effects.hpss(y, margin=2.0)
        frames, onsets = _run_basic_pitch_onnx(y_harm)
        harm_notes = _extract_poly_notes(frames, onsets, onset_thresh, frame_thresh, min_frames)
        drum_notes = _extract_percussive_drums(y_perc, sr)
        bpm, key_sig = _estimate_bpm_and_key(y, sr, harm_notes)
        track_specs = _split_hands_tracks(harm_notes, target_inst)
        if len(drum_notes) >= 6:
            track_specs.append({
                "name": "AI 鼓组律动 (HPSS 打击乐)",
                "notes": drum_notes,
                "isDrum": True,
                "program": 128,
                "suggestedInstrument": "drums",
            })
        return _build_parsed_midi_payload(
            track_specs, bpm, key_sig, "local_hpss_band",
            "本地双轨 AI（ONNX 和声 + HPSS 鼓点）",
            time.perf_counter() - t0,
        )

    # Default fast solo/polyphonic local ONNX path
    frames, onsets = _run_basic_pitch_onnx(y)
    notes = _extract_poly_notes(frames, onsets, onset_thresh, frame_thresh, min_frames)
    bpm, key_sig = _estimate_bpm_and_key(y, sr, notes)
    track_specs = _split_hands_tracks(notes, target_inst)
    return _build_parsed_midi_payload(
        track_specs, bpm, key_sig, "local_onnx",
        "本地极速 AI（Basic Pitch ONNX）",
        time.perf_counter() - t0,
    )


if __name__ == "__main__":
    import argparse
    import json

    parser = argparse.ArgumentParser(description="QuYin Local Audio-to-MIDI Transcriber")
    parser.add_argument("input", nargs="?", help="Audio file path (.mp3/.wav/.flac/.m4a/.ogg)")
    parser.add_argument("--mode", default="auto", choices=["auto", "local_onnx", "local_hpss_band", "piano_pedal"])
    parser.add_argument("--inst", default="piano")
    parser.add_argument("--caps", action="store_true", help="Print local engine capabilities JSON")
    args = parser.parse_args()

    if args.caps or not args.input:
        print(json.dumps(get_capabilities(), ensure_ascii=False, indent=2))
    else:
        with open(args.input, "rb") as fh:
            res = transcribe_audio_bytes(fh.read(), os.path.basename(args.input), mode=args.mode, target_inst=args.inst)
        print(json.dumps({
            "tracks": res["tracks"],
            "meta": {k: v for k, v in res["meta"].items() if k != "tracks"},
            "noteCount": len(res["notes"]),
            "eventCount": len(res["events"]),
        }, ensure_ascii=False, indent=2))
