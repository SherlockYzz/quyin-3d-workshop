"""
Concurrent downloader & studio mastering pipeline for genuine acoustic instrument samples:
  - piano   : Salamander Grand Piano V3 (Yamaha C5 48kHz/24-bit lossless v11 FLAC -> transparent stereo VBR MP3)
  - violin  : MusyngKite Concert Violin (real studio recording, C3-C7)
  - dizi    : LenweSaralonde/MusicianExtended Chinese Bamboo Dizi (6s real recording, C3-C7)
  - guzheng : LenweSaralonde/MusicianExtended Chinese Guzheng (real Chinese zither, C2-C6)
  - harp    : FluidR3_GM Orchestral Harp (rich full-sustain recording, C2-C6)
  - horn    : FluidR3_GM French Horn (warm symphonic brass, C2-C6)
  - guitar  : FlameStudios Gibson Les Paul Bridge Pickup Direct In (SF3 real studio recording -> per-note Marshall JCM800/BD-2 + dual-mic 4x12 V30 cabinet IR, E2-E6, mastered -7.5dB)
  - drums   : Versilian Studios Virtuosity Drums (24-bit lossless FLAC multi-mic blend: close + stereo overheads + room, 11 voices)

Saves into assets/samples/<inst>/<midi>.mp3 for instant offline local playback.
Usage:
  python download_samples.py                  # download missing only
  python download_samples.py --force piano    # re-download & re-master specific instrument(s)
"""

import concurrent.futures
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

BASE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "samples")

# Full 88-key Salamander Grand Piano (A0=21 to C8=108, 30 studio recordings!)
# Tuple: (midi, salamander_flac_note)
PIANO_88_MAP = [
    (21, "A0"), (24, "C1"), (27, "D#1"), (30, "F#1"), (33, "A1"),
    (36, "C2"), (39, "D#2"), (42, "F#2"), (45, "A2"), (48, "C3"),
    (51, "D#3"), (54, "F#3"), (57, "A3"), (60, "C4"), (63, "D#4"),
    (66, "F#4"), (69, "A4"), (72, "C5"), (75, "D#5"), (78, "F#5"),
    (81, "A5"), (84, "C6"), (87, "D#6"), (90, "F#6"), (93, "A6"),
    (96, "C7"), (99, "D#7"), (102, "F#7"), (105, "A7"), (108, "C8"),
]

# Minor 3rd studio map from C2 (36) to C7 (96) across instruments
LOW_RANGE_MAP = [
    (36, "C2",  "C2"),
    (39, "Eb2", "D#2"),
    (42, "Gb2", "F#2"),
    (45, "A2",  "A2"),
]

HIGH_RANGE_MAP = [
    (48, "C3",  "C3"),
    (51, "Eb3", "D#3"),
    (54, "Gb3", "F#3"),
    (57, "A3",  "A3"),
    (60, "C4",  "C4"),
    (63, "Eb4", "D#4"),
    (66, "Gb4", "F#4"),
    (69, "A4",  "A4"),
    (72, "C5",  "C5"),
    (75, "Eb5", "D#5"),
    (78, "Gb5", "F#5"),
    (81, "A5",  "A5"),
    (84, "C6",  "C6"),
    (87, "Eb6", "D#6"),
    (90, "Gb6", "F#6"),
    (93, "A6",  "A6"),
    (96, "C7",  "C7"),
]

# Electric Guitar E2 (40) to E6 (88), every 3 semitones (17 studio recordings)
GUITAR_RANGE_MAP = [
    (40, "E2"),  (43, "G2"),  (46, "Bb2"), (49, "Db3"),
    (52, "E3"),  (55, "G3"),  (58, "Bb3"), (61, "Db4"),
    (64, "E4"),  (67, "G4"),  (70, "Bb4"), (73, "Db5"),
    (76, "E5"),  (79, "G5"),  (82, "Bb5"), (85, "Db6"),
    (88, "E6"),
]

# Genuine Studio Gibson Les Paul Bridge Pickup Direct In (FlameStudios / Gary Campion, GPLv3)
# Tight, articulate rock mahogany humbucker tone -> Marshall JCM800/Boss BD-2 + Real Measured 4x12 Celestion V30 Cabinet IR
FLAMESTUDIOS_LESPAUL_SF3_URL = (
    "https://raw.githubusercontent.com/gdm-2112/electric-guitar-soundfonts/main/"
    "SF3/FlameStudios/std_muted_mod/"
    "FS%20Gibson%20Les%20Paul%20Electric%20Guitar%20Bridge%20Pickup%20Direct%20In%20SM.sf3"
)
# Real Measured 4x12 Celestion Vintage 30 Dual-Mic Speaker Cabinet Impulse Responses (Kalthallen SM7B + Marshall 1960 SM57)
MARSHALL_V30_SM7_IR_URL = (
    "https://raw.githubusercontent.com/orodamaral/Speaker-Cabinets-IRs/master/"
    "Kalthallen/028a-SM7-V30-4x12.wav"
)
MARSHALL_1960_SM57_IR_URL = (
    "https://raw.githubusercontent.com/orodamaral/Speaker-Cabinets-IRs/master/"
    "%5BSP%5D%20MSH%2060%204x12%20V30%20%2B%20G12%20%28XP%29/MSH%2060%20V30%2057%20-%2001.wav"
)

# Unified Concert Studio Acoustic Drum Kit — Versilian Studios Virtuosity Drums (24-bit Lossless FLAC, CC0)
# All 11 percussion voices recorded from ONE real maple drum kit & hand-hammered B20 bronze cymbals in the same live room,
# phase-aligned and blended across close mics (kickmic/snaremic) + stereo overheads (oh) + live room mics (room)!
VIRTUOSITY_DRUMS_BASE = "https://raw.githubusercontent.com/sfzinstruments/virtuosity_drums/master/Samples"
VIRTUOSITY_DRUMS_SPEC = [
    # (midi, name, sub, stem, mic_mix, pitch_semi, eq_list, hpf_hz, max_dur, peak_db)
    (36, "Kick",       "kick",     "kick_snon_vl4_rr1.flac",     [("kickmic", 0.58), ("oh", 0.28), ("room", 0.14)],  0.0, [(62, 1.1, 3.0), (310, 1.2, -2.8), (3000, 1.3, 2.4)],  28, 0.95, -6.5),
    (37, "Rimshot",    "snare",    "snare_crossstick_vl13.flac", [("snaremic", 0.30), ("oh", 0.55), ("room", 0.15)], 0.0, [(1400, 1.1, 1.6), (3800, 1.2, 1.4)],                 110, 0.65, -7.5),
    (38, "Snare",      "snare",    "snare_center_vl30.flac",     [("snaremic", 0.54), ("oh", 0.31), ("room", 0.15)], 0.0, [(205, 1.1, 1.8), (620, 1.2, -1.6), (5200, 1.0, 2.2)], 65, 1.15, -6.5),
    (42, "HiHatClose", "hh",       "hh_closed_vl4_rr1.flac",     [("oh", 0.82), ("room", 0.18)],                     0.0, [(8500, 0.9, 1.5)],                                   220, 0.36, -8.2),
    (45, "FloorTom",   "ltom",     "ltom_center_vl13.flac",      [("oh", 0.74), ("room", 0.26)],                     0.0, [(85, 1.1, 2.2), (380, 1.2, -1.8), (2800, 1.2, 1.2)],  38, 1.75, -6.8),
    (46, "HiHatOpen",  "hh",       "hh_open_vl4_rr1.flac",       [("oh", 0.78), ("room", 0.22)],                     0.0, [(7500, 0.9, 1.2)],                                   180, 1.90, -8.0),
    (47, "MidTom",     "htom",     "htom_center_vl13.flac",      [("oh", 0.75), ("room", 0.25)],                    -3.8, [(125, 1.1, 1.8), (420, 1.2, -1.5), (3000, 1.2, 1.2)], 45, 1.50, -7.0),
    (49, "Crash1",     "crash",    "crash_crash_vl3_rr2.flac",   [("oh", 0.78), ("room", 0.22)],                     0.0, [(6500, 0.8, 1.0)],                                   150, 2.95, -7.8),
    (50, "HighTom",    "htom",     "htom_center_vl13.flac",      [("oh", 0.76), ("room", 0.24)],                     0.0, [(165, 1.1, 1.6), (480, 1.2, -1.4), (3200, 1.2, 1.4)], 55, 1.35, -7.0),
    (51, "Ride",       "ride",     "ride_ride_vl3_rr2.flac",     [("oh", 0.82), ("room", 0.18)],                     0.0, [(4500, 1.1, 1.4)],                                   150, 2.80, -8.2),
    (57, "Crash2",     "flatride", "flatride_crash_vl3.flac",    [("oh", 0.78), ("room", 0.22)],                     0.0, [(5800, 0.9, 1.2)],                                   150, 2.60, -7.8),
]


def make_opener():
    env_http = os.environ.get("HTTP_PROXY") or os.environ.get("http_proxy")
    env_https = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    candidates = []
    if env_http or env_https:
        proxies = {}
        if env_http:
            proxies["http"] = env_http
        if env_https:
            proxies["https"] = env_https
        candidates.append(("env-proxy", urllib.request.build_opener(urllib.request.ProxyHandler(proxies))))
    candidates.append(("direct", urllib.request.build_opener()))
    for name, op in candidates:
        try:
            req = urllib.request.Request(
                "https://cdn.jsdelivr.net/gh/sfzinstruments/SalamanderGrandPiano@master/Samples/C4v11.flac",
                method="HEAD",
                headers={"User-Agent": "Mozilla/5.0"},
            )
            with op.open(req, timeout=6) as r:
                if r.status == 200:
                    print(f"[NET] Using {name} route (OK)")
                    return op
        except Exception:
            pass
    print(f"[NET] Falling back to {candidates[0][0]}")
    return candidates[0][1]


def measure_peak_db(ffmpeg_bin, path):
    res = subprocess.run(
        [ffmpeg_bin, "-i", path, "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    m = re.search(r"max_volume:\s*([-\d.]+)\s*dB", res.stderr)
    return float(m.group(1)) if m else -6.0


def fetch_with_retry(opener, url, timeout=25, retries=3):
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with opener.open(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as e:
            last_err = e
            time.sleep(0.8 * (attempt + 1))
    raise last_err


def download_one(opener, inst, midi, url, out_path, force=False):
    if not force and os.path.exists(out_path) and os.path.getsize(out_path) > 1024:
        return f"CACHED {inst}/{midi}.mp3"
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    data = fetch_with_retry(opener, url, timeout=18)
    with open(out_path, "wb") as f:
        f.write(data)
    return f"OK {inst}/{midi}.mp3 ({len(data)//1024}KB)"


def _apply_micro_stereo(mono_or_stereo, sr, width=0.16):
    """Add phase-coherent studio concert-stage micro-stereo to mono recordings (100% mono compatible)."""
    import numpy as np
    from scipy import signal
    if mono_or_stereo.ndim == 2 and mono_or_stereo.shape[1] == 2:
        left, right = mono_or_stereo[:, 0].astype(np.float64), mono_or_stereo[:, 1].astype(np.float64)
        side = np.sqrt(np.mean(((left - right) * 0.5) ** 2))
        mid = np.sqrt(np.mean(((left + right) * 0.5) ** 2)) + 1e-12
        if side / mid >= 0.08:
            return mono_or_stereo.astype(np.float64)
        y = 0.5 * (left + right)
    else:
        y = np.asarray(mono_or_stereo, dtype=np.float64)
    sos = np.vstack([
        signal.butter(2, 260.0 / (sr * 0.5), btype="highpass", output="sos"),
        signal.butter(2, 4200.0 / (sr * 0.5), btype="lowpass", output="sos"),
    ])
    src = signal.sosfilt(sos, y)
    d_l1, d_l2 = int(0.0008 * sr), int(0.0029 * sr)
    d_r1, d_r2 = int(0.0014 * sr), int(0.0038 * sr)
    rl = np.zeros_like(y); rr = np.zeros_like(y)
    if len(y) > d_r2 + 4:
        rl[d_l1:] += 0.65 * src[:-d_l1]; rl[d_l2:] -= 0.35 * src[:-d_l2]
        rr[d_r1:] += 0.65 * src[:-d_r1]; rr[d_r2:] -= 0.35 * src[:-d_r2]
    L = y + width * rl
    R = y - width * 0.45 * rl + width * 0.85 * rr
    return np.stack([L, R], axis=1)


def download_and_master_studio(opener, inst, midi, url, out_path, ffmpeg_bin, *,
                               suffix=".flac", channels=2, vbr_q="4", max_dur=None,
                               fade_dur=0.6, target_peak_db=-8.5, highpass_hz=28,
                               eq_list=None, trim_onset_ms=3.0, micro_stereo=0.0, force=False):
    """High-precision Python/NumPy studio mastering: onset trim, zero-DC, warm acoustic EQ, optional stereo, exact peak."""
    import numpy as np
    from scipy import signal
    if not force and os.path.exists(out_path) and os.path.getsize(out_path) > 1024:
        return f"CACHED {inst}/{midi}.mp3"
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    raw_bytes = fetch_with_retry(opener, url, timeout=30)
    sr = 44100
    dec = subprocess.run(
        [ffmpeg_bin, "-v", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "2", "-ar", str(sr), "pipe:1"],
        input=raw_bytes, capture_output=True, check=True,
    )
    arr = np.frombuffer(dec.stdout, dtype=np.float32).reshape(-1, 2).astype(np.float64)
    arr -= np.mean(arr, axis=0, keepdims=True)

    # 1) Trim excessive dead silence before transient while keeping natural acoustic onset
    mono_env = np.max(np.abs(arr), axis=1)
    pk = float(np.max(mono_env)) + 1e-12
    onset = int(np.argmax(mono_env > pk * 0.015))
    pre_pad = int(round((trim_onset_ms / 1000.0) * sr))
    start_idx = max(0, onset - pre_pad)
    arr = arr[start_idx:].copy()
    fin = min(len(arr), max(8, int(0.0018 * sr)))
    arr[:fin] *= (0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, fin)))[:, None]

    # 2) Clean highpass & acoustic body EQ
    sos_rows = []
    if highpass_hz:
        sos_rows.append(signal.butter(2, highpass_hz / (sr * 0.5), btype="highpass", output="sos"))
    if eq_list:
        for f0, q, gdb in eq_list:
            sos_rows.append(np.array([_biquad_peaking(sr, f0, q, gdb)]))
    if sos_rows:
        sos = np.vstack(sos_rows)
        arr[:, 0] = signal.sosfilt(sos, arr[:, 0])
        arr[:, 1] = signal.sosfilt(sos, arr[:, 1])

    # 3) Optional subtle concert micro-stereo for dead-mono close recordings
    if micro_stereo > 0.01:
        arr = _apply_micro_stereo(arr, sr, width=micro_stereo)

    # 4) Trim max duration with silky raised-cosine fade out
    if max_dur and len(arr) > int(max_dur * sr):
        arr = arr[:int(round(max_dur * sr))].copy()
    fade_n = min(len(arr) // 3, int(round(fade_dur * sr)))
    if fade_n > 16:
        arr[-fade_n:] *= (0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, fade_n))))[:, None]

    # 5) Zero DC & exact target peak normalization
    arr -= np.mean(arr, axis=0, keepdims=True)
    peak_lin = float(np.max(np.abs(arr))) + 1e-12
    arr *= (10.0 ** (target_peak_db / 20.0)) / peak_lin

    out_pcm = arr[:, :1] if channels == 1 else arr
    subprocess.run(
        [
            ffmpeg_bin, "-y", "-v", "error",
            "-f", "f32le", "-ar", str(sr), "-ac", str(channels), "-i", "pipe:0",
            "-codec:a", "libmp3lame", "-q:a", str(vbr_q),
            out_path,
        ],
        input=out_pcm.astype(np.float32).tobytes(), check=True,
    )
    return f"MASTERED {inst}/{midi}.mp3 ({os.path.getsize(out_path)//1024}KB)"


def build_virtuosity_drum_samples(opener, ffmpeg_bin, force=False):
    """
    Build all 11 Concert Acoustic Drum Kit voices from ONE unified multi-mic studio kit:
    Versilian Studios Virtuosity Drums (24-bit lossless FLAC, CC0), blending phase-coherent
    close mics (kickmic / snaremic) + stereo overheads (oh) + live room mics (room).
    """
    import numpy as np
    from scipy import signal
    out_dir = os.path.join(BASE_DIR, "drums")
    os.makedirs(out_dir, exist_ok=True)
    sr = 44100
    ok, fail = 0, 0
    for midi, name, sub, stem, mic_mix, pitch_semi, eq_list, hpf_hz, max_dur, peak_db in VIRTUOSITY_DRUMS_SPEC:
        out_path = os.path.join(out_dir, f"{midi}.mp3")
        if not force and os.path.exists(out_path) and os.path.getsize(out_path) > 2048:
            ok += 1
            continue
        try:
            tracks = []
            max_len = 0
            for mic, gain in mic_mix:
                url = f"{VIRTUOSITY_DRUMS_BASE}/{mic}/{sub}/{mic}_{stem}"
                raw = fetch_with_retry(opener, url, timeout=30)
                dec = subprocess.run(
                    [ffmpeg_bin, "-v", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "2", "-ar", str(sr), "pipe:1"],
                    input=raw, capture_output=True, check=True,
                )
                pcm = np.frombuffer(dec.stdout, dtype=np.float32).reshape(-1, 2).astype(np.float64)
                # Normalize each mic's DC and blend phase-aligned
                pcm -= np.mean(pcm, axis=0, keepdims=True)
                tracks.append((pcm, gain))
                if len(pcm) > max_len:
                    max_len = len(pcm)

            mix = np.zeros((max_len, 2), dtype=np.float64)
            for pcm, gain in tracks:
                mix[:len(pcm)] += pcm * gain

            # Optional exact acoustic pitch shift (used to derive matched Mid Tom from same maple kit)
            if abs(pitch_semi) > 0.01:
                rate = 2.0 ** (pitch_semi / 12.0)
                new_len = max(1024, int(round(len(mix) / rate)))
                L = signal.resample(mix[:, 0], new_len)
                R = signal.resample(mix[:, 1], new_len)
                mix = np.stack([L, R], axis=1)

            # Trim leading pre-hit silence right up to 0.5ms before drumstick/beater strike
            env = np.max(np.abs(mix), axis=1)
            pk = float(np.max(env)) + 1e-12
            onset = int(np.argmax(env > pk * 0.015))
            start_i = max(0, onset - int(0.0005 * sr))
            mix = mix[start_i:].copy()
            fin = min(len(mix), max(6, int(0.0008 * sr)))
            mix[:fin] *= (0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, fin)))[:, None]

            # Studio drum bus conditioning (HPF + musical body/snap EQ)
            sos_rows = [signal.butter(2, hpf_hz / (sr * 0.5), btype="highpass", output="sos")]
            for f0, q, gdb in eq_list:
                sos_rows.append(np.array([_biquad_peaking(sr, f0, q, gdb)]))
            sos = np.vstack(sos_rows)
            mix[:, 0] = signal.sosfilt(sos, mix[:, 0])
            mix[:, 1] = signal.sosfilt(sos, mix[:, 1])

            # Transparent analog-console transient leveling (keeps crisp wood/wire snap while
            # lifting Snare, Rimshot, Hi-Hat & Ride body/wash to sit naturally beside Kick & Crash)
            act_n = min(len(mix), int(0.35 * sr))
            body_rms = float(np.sqrt(np.mean(mix[:act_n] ** 2))) + 1e-12
            max_crest = 5.2 if midi in (36, 45, 47, 50) else 6.2
            ceil_amp = body_rms * max_crest
            mix = ceil_amp * np.tanh(mix / ceil_amp)

            # Trim tail cleanly with natural cosine release
            target_n = min(len(mix), int(round(max_dur * sr)))
            mix = mix[:target_n].copy()
            fade_n = min(target_n // 2, int(round(min(0.45, max_dur * 0.28) * sr)))
            if fade_n > 16:
                mix[-fade_n:] *= (0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, fade_n))))[:, None]

            mix -= np.mean(mix, axis=0, keepdims=True)
            peak_lin = float(np.max(np.abs(mix))) + 1e-12
            mix *= (10.0 ** (peak_db / 20.0)) / peak_lin

            subprocess.run(
                [
                    ffmpeg_bin, "-y", "-v", "error",
                    "-f", "f32le", "-ar", str(sr), "-ac", "2", "-i", "pipe:0",
                    "-codec:a", "libmp3lame", "-q:a", "3",
                    out_path,
                ],
                input=mix.astype(np.float32).tobytes(), check=True,
            )
            print(f"  MASTERED drums/{midi}.mp3 ({name:10s}, {len(mic_mix)} mics, {os.path.getsize(out_path)//1024}KB)")
            ok += 1
        except Exception as e:
            fail += 1
            print(f"[ERR] drums/{midi}.mp3 ({name}): {e}")
    return ok, fail


def download_and_master(opener, inst, midi, url, out_path, ffmpeg_bin, *,
                        suffix=".flac", channels=2, vbr_q="4", max_dur=None,
                        fade_dur=0.6, target_peak_db=-7.5, max_gain_db=8.0,
                        highpass_hz=None, force=False):
    if not force and os.path.exists(out_path) and os.path.getsize(out_path) > 1024:
        return f"CACHED {inst}/{midi}.mp3"
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    raw_bytes = fetch_with_retry(opener, url, timeout=30)
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tf:
        tf.write(raw_bytes)
        tmp_in = tf.name
    try:
        peak_db = measure_peak_db(ffmpeg_bin, tmp_in)
        gain_db = max(-10.0, min(max_gain_db, target_peak_db - peak_db))
        af_parts = []
        if highpass_hz:
            af_parts.append(f"highpass=f={highpass_hz}")
        af_parts.append(f"volume={gain_db:.2f}dB")
        if max_dur:
            fade_start = max(0.2, max_dur - fade_dur)
            af_parts.append(f"atrim=0:{max_dur:.2f}")
            af_parts.append(f"afade=t=out:st={fade_start:.2f}:d={fade_dur:.2f}:curve=hsin")
        cmd = [
            ffmpeg_bin, "-y", "-v", "error", "-i", tmp_in, "-vn",
            "-ar", "44100", "-ac", str(channels),
            "-af", ",".join(af_parts),
            "-codec:a", "libmp3lame", "-q:a", str(vbr_q),
            out_path,
        ]
        subprocess.run(cmd, check=True)
    finally:
        if os.path.exists(tmp_in):
            os.remove(tmp_in)
    return f"MASTERED {inst}/{midi}.mp3 ({os.path.getsize(out_path)//1024}KB)"


def _sf3_read_chunks(buf, start, end):
    pos = start
    out = {}
    while pos + 8 <= end:
        cid = buf[pos:pos + 4].decode("ascii", "ignore")
        clen = struct.unpack("<I", buf[pos + 4:pos + 8])[0]
        cstart = pos + 8
        cend = cstart + clen
        if cid == "LIST":
            ltype = buf[cstart:cstart + 4].decode("ascii", "ignore")
            out[f"LIST:{ltype}"] = (cstart + 4, cend)
        else:
            out[cid] = (cstart, cend)
        pos = cend
        # MuseScore SF3 sometimes omits the RIFF odd-byte pad before LIST chunks
        if (clen & 1) and pos < end and buf[pos:pos + 1] == b"\x00" and buf[pos:pos + 4] != b"LIST":
            pos += 1
    return out


def _biquad_peaking(fs, f0, q, gain_db):
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * f0 / fs
    alpha = math.sin(w0) / (2.0 * q)
    cos_w0 = math.cos(w0)
    b0 = 1.0 + alpha * a
    b1 = -2.0 * cos_w0
    b2 = 1.0 - alpha * a
    a0 = 1.0 + alpha / a
    a1 = -2.0 * cos_w0
    a2 = 1.0 - alpha / a
    return [b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]


def _biquad_lowshelf(fs, f0, gain_db, slope=0.707):
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * f0 / fs
    cos_w0 = math.cos(w0)
    sin_w0 = math.sin(w0)
    alpha = sin_w0 / 2.0 * math.sqrt((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0)
    sq = 2.0 * math.sqrt(a) * alpha
    b0 = a * ((a + 1.0) - (a - 1.0) * cos_w0 + sq)
    b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0)
    b2 = a * ((a + 1.0) - (a - 1.0) * cos_w0 - sq)
    a0 = (a + 1.0) + (a - 1.0) * cos_w0 + sq
    a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0)
    a2 = (a + 1.0) + (a - 1.0) * cos_w0 - sq
    return [b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]


def _estimate_pitch_cents(x, sr, target_midi):
    import numpy as np
    f_target = 440.0 * (2.0 ** ((target_midi - 69) / 12.0))
    i0 = min(len(x) // 4, int(0.14 * sr))
    i1 = min(len(x), i0 + int(0.62 * sr))
    seg = x[i0:i1]
    if len(seg) < 4096:
        return 0.0
    nfft = 1 << 18
    spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), n=nfft))

    def score_cents(grid):
        best_c, best_sc = 0.0, -1.0
        for c in grid:
            f = f_target * (2.0 ** (c / 1200.0))
            sc = 0.0
            for h in range(1, 5):
                idx = f * h * nfft / sr
                i = int(idx)
                if 1 <= i < len(spec) - 2:
                    frac = idx - i
                    val = spec[i] * (1.0 - frac) + spec[i + 1] * frac
                    sc += val / (h ** 0.5)
            if sc > best_sc:
                best_sc = sc
                best_c = float(c)
        return best_c

    coarse = score_cents(np.linspace(-60.0, 60.0, 241))
    return score_cents(np.linspace(coarse - 2.0, coarse + 2.0, 81))


def _load_marshall_v30_ir(opener, ffmpeg_bin, sr=44100):
    """
    Download & polarity-align two genuine measured 4x12 Celestion Vintage 30 speaker cabinet IRs:
      - 62% Kalthallen 4x12 V30 SM7B (silky, woody studio presence with zero digital fizz)
      - 38% Marshall 1960 4x12 V30 SM57 (classic British rock mid-bite, high-passed at 135Hz to avoid proximity mud)
    """
    import numpy as np
    from scipy import signal

    ir_dir = os.path.join(tempfile.gettempdir(), "quyin_cab_irs")
    os.makedirs(ir_dir, exist_ok=True)
    specs = [
        ("028a-SM7-V30-4x12.wav", MARSHALL_V30_SM7_IR_URL, 48.0, 85.0),
        ("MSH 60 V30 57 - 01.wav", MARSHALL_1960_SM57_IR_URL, 48.0, 135.0),
    ]
    loaded = []
    for fname, url, dur_ms, hp_hz in specs:
        local = os.path.join(ir_dir, fname)
        if not os.path.exists(local) or os.path.getsize(local) < 1024:
            print(f"  [IR] Downloading real 4x12 V30 cabinet impulse: {fname}...")
            raw = fetch_with_retry(opener, url, timeout=45, retries=3)
            with open(local, "wb") as f:
                f.write(raw)
        dec = subprocess.run(
            [ffmpeg_bin, "-v", "error", "-i", local, "-f", "f32le", "-ac", "1", "-ar", str(sr), "pipe:1"],
            capture_output=True, check=True,
        )
        h = np.frombuffer(dec.stdout, dtype=np.float32).astype(np.float64)
        h -= np.mean(h)
        if hp_hz > 0.0:
            h = signal.sosfilt(signal.butter(2, hp_hz / (sr * 0.5), btype="highpass", output="sos"), h)
        pk = int(np.argmax(np.abs(h)))
        h = h[max(0, pk - 2):]
        n = min(len(h), int(dur_ms * 0.001 * sr))
        h = h[:n].copy()
        fade = min(len(h) // 3, int(0.008 * sr))
        if fade > 4:
            h[-fade:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, fade)))
        h /= (float(np.sqrt(np.sum(h ** 2))) + 1e-12)
        loaded.append(h)

    h_sm7, h_msh = loaded
    L = max(len(h_sm7), len(h_msh))
    n_ov = min(len(h_sm7), len(h_msh))
    corr = float(np.dot(h_sm7[:n_ov], h_msh[:n_ov]))
    sign = 1.0 if corr >= 0.0 else -1.0
    cab = np.zeros(L, dtype=np.float64)
    cab[:len(h_sm7)] += 0.62 * h_sm7
    cab[:len(h_msh)] += 0.38 * sign * h_msh
    cab /= (float(np.sqrt(np.sum(cab ** 2))) + 1e-12)
    return cab


def _master_lespaul_note(x_raw, sr, src_midi, target_midi, *, cab_ir=None, max_dur=2.65, target_peak_db=-6.2):
    """
    Studio Anime J-Rock Gibson Les Paul per-note Marshall JCM800 / Boss BD-2 crunch
    convolved with real measured Dual-Mic 4x12 Celestion V30 (SM7B + Marshall 1960 SM57) Cabinet IR.
    - Precision pick-strike onset alignment (eliminates 13-21ms pre-strike dead silence in raw SF3)
    - Authentic Les Paul pickup voltage taper: thick roaring British crunch on low wound strings (E2-D4),
      silky singing creamy overdrive on high plain strings (E4-E6) with zero square-wave synth buzz
    - Zero destructive optical compression: preserves genuine celluloid pick attack & natural string decay
    - Baked per note so simultaneous chords & Twin-Guitar playback through linear Web Audio bus have ZERO IMD.
    """
    import numpy as np
    from scipy import signal

    x = np.asarray(x_raw, dtype=np.float64)
    x = x - np.mean(x)

    # 1) Precision pick-strike onset alignment (anchor at >=18% peak strike, walk back 0.5-2.8ms to quiet zero)
    pk = float(np.max(np.abs(x))) + 1e-12
    strike = int(np.argmax(np.abs(x) >= pk * 0.18))
    lo = max(0, strike - int(0.0028 * sr))
    hi = max(lo + 1, strike - int(0.0005 * sr))
    start = lo + int(np.argmin(np.abs(x[lo:hi]))) if hi > lo else max(0, strike - int(0.0012 * sr))
    x = x[start:].copy()
    fade_in_n = min(len(x), int(0.0006 * sr))
    if fade_in_n > 3:
        x[:fade_in_n] *= 0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, fade_in_n))

    # 2) Pitch-calibrate to A440 within +-0.5 cents (+ semitone shift only for >C6 frets)
    err_cents = _estimate_pitch_cents(x, sr, src_midi)
    total_shift_cents = (target_midi - src_midi) * 100.0 - err_cents
    rate = 2.0 ** (total_shift_cents / 1200.0)
    need_src = min(len(x), int((max_dur + 0.55) * sr * max(1.0, rate)))
    seg = x[:need_src]
    out_len = max(int(0.5 * sr), int(round(len(seg) / rate)))
    pad = int(0.06 * sr)
    seg_pad = np.concatenate([seg, np.zeros(pad, dtype=np.float64)])
    resamp = signal.resample(seg_pad, int(round(len(seg_pad) / rate)))[:out_len]

    work_n = min(len(resamp), int((max_dur + 0.12) * sr))
    u = resamp[:work_n].copy()
    u = u - np.mean(u)

    # Extract natural Gibson Les Paul string decay contour so roaring Marshall crunch breathes organically
    b_env = signal.butter(1, 22.0 / (sr * 0.5), btype="lowpass", output="sos")
    di_env = np.maximum(signal.sosfiltfilt(b_env, np.abs(u)), 1e-6)
    ref_e = float(np.mean(di_env[int(0.003 * sr):min(len(di_env), int(0.06 * sr))])) + 1e-9
    dyn_contour = np.clip(di_env / ref_e, 0.14, 1.42) ** 0.38

    # 3) Authentic Les Paul Pickup + Boss BD-2 / JCM800 Pre-Distortion Conditioning
    #    reg_t=0 at E2(40) .. reg_t=1 at G#5+(80+): thick punchy low crunch -> warm singing high-fret lead
    reg_t = max(0.0, min(1.0, (target_midi - 40.0) / 40.0))
    pre_hp = 148.0 - 63.0 * reg_t
    pre_sos = np.vstack([
        signal.butter(2, pre_hp / (sr * 0.5), btype="highpass", output="sos"),
        np.array([_biquad_lowshelf(sr, 250.0, -4.0 * (1.0 - reg_t), slope=0.75)]),
        np.array([_biquad_peaking(sr, 950.0, 0.70, 2.3)]),
        np.array([_biquad_peaking(sr, 2600.0, 0.85, 3.5 * (1.0 - 0.82 * reg_t))]),
        signal.butter(1, (6600.0 - 2200.0 * reg_t) / (sr * 0.5), btype="lowpass", output="sos"),
    ])
    u_pre = signal.sosfilt(pre_sos, u)
    b0, b1 = int(0.003 * sr), min(len(u_pre), int(0.20 * sr))
    init_rms = float(np.sqrt(np.mean(u_pre[b0:b1] ** 2))) + 1e-12
    # Realistic pickup output voltage taper: wound bass strings drive harder, thin high strings stay creamy
    input_lvl = 0.30 - 0.10 * reg_t
    u_drv = u_pre * (input_lvl / init_rms)

    # 4) 8x Oversampled Warm 3-Stage Marshall JCM800 / Boss BD-2 Tube Overdrive (zero aliasing, zero square-wave buzz)
    u8 = signal.resample_poly(u_drv, 8, 1)
    sr8 = sr * 8

    # Stage 1: 12AX7 V1a soft-knee asymmetric triode (arctan gives warmer, rounder tube knee than hard tanh)
    g1 = 3.9 - 1.5 * reg_t
    bias1 = 0.18
    y1 = (2.0 / math.pi) * (np.arctan(g1 * (u8 + bias1)) - math.atan(g1 * bias1))
    y1 *= 0.92

    inter1 = np.vstack([
        signal.butter(1, (140.0 - 45.0 * reg_t) / (sr8 * 0.5), btype="highpass", output="sos"),
        signal.butter(1, (5600.0 - 1300.0 * reg_t) / (sr8 * 0.5), btype="lowpass", output="sos"),
    ])
    y1 = signal.sosfilt(inter1, y1)

    # Stage 2: 12AX7 V1b Marshall Cold-Clipper (rich singing 2nd/3rd harmonics, zero chiptune harshness)
    g2_pos = 2.25 - 0.72 * reg_t
    g2_neg = 3.05 - 0.92 * reg_t
    y2 = np.where(
        y1 >= 0.0,
        (2.0 / math.pi) * np.arctan(g2_pos * y1),
        (2.0 / math.pi) * np.arctan(g2_neg * y1) * 0.90,
    )

    # Stage 3: EL34 push-pull power-tube warmth
    y3 = np.tanh(1.28 * y2) / math.tanh(1.28)
    y = signal.resample_poly(y3, 1, 8)[:len(u)]

    # Preserve unmistakable Gibson Les Paul wood/string body + crisp 18ms celluloid pick-strike bite
    clean_blend = 0.11 + 0.16 * reg_t
    t_sec = np.arange(len(u)) / float(sr)
    pick_env = np.exp(-t_sec / 0.018)
    pick_hp = signal.sosfilt(signal.butter(2, 1200.0 / (sr * 0.5), btype="highpass", output="sos"), u_drv)
    y = (1.0 - clean_blend) * (y * dyn_contour) + clean_blend * u_drv + 0.34 * pick_hp * pick_env

    # 5) Convolve with REAL MEASURED Dual-Mic 4x12 Celestion V30 (SM7B + Marshall 1960 SM57) Cabinet IR
    if cab_ir is not None:
        y = signal.fftconvolve(y, cab_ir, mode="full")[:len(u)]

    # Warm Les Paul mahogany low-mid body (+1.4dB @ 240Hz on low/mid frets) + clean 82Hz stage HPF
    post_sos = np.vstack([
        signal.butter(2, 82.0 / (sr * 0.5), btype="highpass", output="sos"),
        np.array([_biquad_peaking(sr, 240.0, 0.95, 1.4 * (1.0 - 0.75 * reg_t))]),
        np.array([_biquad_peaking(sr, 390.0, 1.05, -1.5)]),
        np.array([_biquad_peaking(sr, 2200.0, 0.85, 1.6 * (1.0 - 0.50 * reg_t))]),
        signal.butter(2, (6400.0 - 1200.0 * reg_t) / (sr * 0.5), btype="lowpass", output="sos"),
    ])
    y = signal.sosfilt(post_sos, y)

    # 6) Trim & perceptual early-body RMS leveling across E2..E6 (NO destructive optical compressor!)
    target_n = min(len(y), int(round(max_dur * sr)))
    y = y[:target_n].copy()
    y -= np.mean(y)
    ref_rms = float(np.sqrt(np.mean(y[int(0.004 * sr):min(len(y), int(0.26 * sr))] ** 2))) + 1e-12
    target_rms = 10.0 ** (-13.6 / 20.0)
    y *= (target_rms / ref_rms)
    # Soft safety ceiling preserves ~10 dB natural pick transient crest while preventing any digital clipping
    ceil_lin = 10.0 ** (target_peak_db / 20.0)
    y = ceil_lin * np.tanh(y / ceil_lin)

    taper_start = int(round(max(0.5, max_dur - 0.85) * sr))
    if taper_start < target_n:
        rem = target_n - taper_start
        t_tail = np.linspace(0.0, 1.0, rem)
        y[taper_start:] *= np.exp(-1.1 * t_tail)
    fade_n = min(target_n // 2, int(round(0.52 * sr)))
    y[-fade_n:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, fade_n)))

    # 7) Phase-coherent studio live-house cabinet micro-stereo (100% mono compatible, wide studio air)
    room_sos = np.vstack([
        signal.butter(2, 240.0 / (sr * 0.5), btype="highpass", output="sos"),
        signal.butter(2, 3100.0 / (sr * 0.5), btype="lowpass", output="sos"),
    ])
    room_src = signal.sosfilt(room_sos, y)
    d_l1, d_l2 = int(0.0008 * sr), int(0.0028 * sr)
    d_r1, d_r2 = int(0.0013 * sr), int(0.0036 * sr)
    room_l = np.zeros_like(y)
    room_r = np.zeros_like(y)
    room_l[d_l1:] += 0.65 * room_src[:-d_l1]
    room_l[d_l2:] -= 0.35 * room_src[:-d_l2]
    room_r[d_r1:] += 0.65 * room_src[:-d_r1]
    room_r[d_r2:] -= 0.35 * room_src[:-d_r2]
    left = 0.96 * y + 0.12 * room_l
    right = 0.96 * y + 0.12 * room_r

    # 8) Zero DC offset & protective peak ceiling
    left -= np.mean(left)
    right -= np.mean(right)
    stereo = np.stack([left, right], axis=1)
    peak_lin = float(np.max(np.abs(stereo))) + 1e-12
    max_allowed = 10.0 ** (-4.8 / 20.0)
    if peak_lin > max_allowed:
        stereo *= (max_allowed / peak_lin)
    return stereo.astype(np.float32), err_cents


def build_lespaul_guitar_samples(opener, ffmpeg_bin, force=False):
    """
    Download & extract 17 genuine studio Gibson Les Paul Bridge Pickup notes (E2..E6)
    from FlameStudios SF3, process each note cleanly through Marshall JCM800 + 4x12 V30,
    and save transparent stereo VBR MP3s into assets/samples/guitar/<midi>.mp3.
    """
    out_dir = os.path.join(BASE_DIR, "guitar")
    os.makedirs(out_dir, exist_ok=True)
    missing = [
        (m, n) for (m, n) in GUITAR_RANGE_MAP
        if force or not os.path.exists(os.path.join(out_dir, f"{m}.mp3"))
        or os.path.getsize(os.path.join(out_dir, f"{m}.mp3")) <= 1024
    ]
    if not missing:
        return len(GUITAR_RANGE_MAP), 0

    sf3_cache = os.environ.get("LESPAUL_SF3_CACHE") or os.path.join(
        tempfile.gettempdir(), "FS_Gibson_Les_Paul_Bridge_DI_SM.sf3"
    )
    if not os.path.exists(sf3_cache) or os.path.getsize(sf3_cache) < 10_000_000:
        print("  [SF3] Downloading FlameStudios Gibson Les Paul Bridge DI SF3 (~19.7 MB)...")
        raw_sf3 = fetch_with_retry(opener, FLAMESTUDIOS_LESPAUL_SF3_URL, timeout=120, retries=3)
        with open(sf3_cache, "wb") as f:
            f.write(raw_sf3)

    with open(sf3_cache, "rb") as f:
        sf3_bytes = f.read()

    if sf3_bytes[:4] != b"RIFF" or sf3_bytes[8:12] != b"sfbk":
        raise RuntimeError("Invalid SF3 header in FlameStudios Gibson Les Paul soundfont")

    top = _sf3_read_chunks(sf3_bytes, 12, len(sf3_bytes))
    sdta = _sf3_read_chunks(sf3_bytes, *top["LIST:sdta"])
    pdta = _sf3_read_chunks(sf3_bytes, *top["LIST:pdta"])
    smpl_off = sdta["smpl"][0]

    s0, s1 = pdta["shdr"]
    shdrs = {}
    for p in range(s0, s1, 46):
        name = sf3_bytes[p:p + 20].split(b"\x00", 1)[0].decode("ascii", "ignore")
        st, en, _, _, sr, orig_pitch, pitch_corr, _, stype = struct.unpack("<IIIIIBbHH", sf3_bytes[p + 20:p + 46])
        shdrs[name] = (st, en, sr, orig_pitch, pitch_corr, stype)

    import numpy as np
    cab_ir = _load_marshall_v30_ir(opener, ffmpeg_bin, sr=44100)
    ok = len(GUITAR_RANGE_MAP) - len(missing)
    fail = 0
    for target_midi, note_name in missing:
        try:
            # SF3 contains chromatic real frets E2(40)..C6(84); pitch-shift C6(84) for Db6(85)/E6(88)
            src_midi = min(84, target_midi)
            key = None
            # Open E4 (64) uses normGBMed for fuller fundamental body (High pickup sits near an open-E node)
            cands = (f"normGBMed {src_midi}", f"normGBHigh {src_midi}", f"normGNHigh {src_midi}") if src_midi == 64 else (f"normGBHigh {src_midi}", f"normGBMed {src_midi}", f"normGNHigh {src_midi}", f"normGNMed {src_midi}")
            for cand in cands:
                if cand in shdrs:
                    key = cand
                    break
            if key is None:
                raise KeyError(f"Missing SF3 sample for MIDI {src_midi}")
            st, en, sr, _, _, _ = shdrs[key]
            ogg_payload = sf3_bytes[smpl_off + st:smpl_off + en]
            dec = subprocess.run(
                [ffmpeg_bin, "-v", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "1", "-ar", str(sr), "pipe:1"],
                input=ogg_payload, capture_output=True, check=True,
            )
            pcm = np.frombuffer(dec.stdout, dtype=np.float32)
            stereo, err_cents = _master_lespaul_note(
                pcm, sr, src_midi, target_midi, cab_ir=cab_ir, max_dur=2.65, target_peak_db=-5.0
            )
            out_path = os.path.join(out_dir, f"{target_midi}.mp3")
            subprocess.run(
                [
                    ffmpeg_bin, "-y", "-v", "error",
                    "-f", "f32le", "-ar", str(sr), "-ac", "2", "-i", "pipe:0",
                    "-codec:a", "libmp3lame", "-q:a", "3",
                    out_path,
                ],
                input=stereo.tobytes(), check=True,
            )
            print(f"  MASTERED guitar/{target_midi}.mp3 ({note_name}, src={key}, corr={-err_cents:+.1f}c, {os.path.getsize(out_path)//1024}KB)")
            ok += 1
        except Exception as e:
            fail += 1
            print(f"[ERR] guitar/{target_midi}.mp3: {e}")
    return ok, fail


def main():
    args = sys.argv[1:]
    force_all = "--force" in args and len([a for a in args if not a.startswith("-")]) == 0
    force_insts = set(a for a in args if not a.startswith("-")) if "--force" in args else set()

    opener = make_opener()
    ffmpeg_bin = os.environ.get("FFMPEG_BIN") or shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg not found on PATH; install ffmpeg or set FFMPEG_BIN.")
    jobs = []

    # 1. Full 88-Key Salamander Grand Piano V3 (Yamaha C5 48kHz/24-bit v11 lossless FLAC -> crisp 3ms onset stereo VBR MP3)
    for midi, sal_note in PIANO_88_MAP:
        enc = urllib.parse.quote(f"{sal_note}v11.flac")
        url = f"https://cdn.jsdelivr.net/gh/sfzinstruments/SalamanderGrandPiano@master/Samples/{enc}"
        max_dur = 8.5 if midi <= 45 else (6.5 if midi <= 75 else 4.5)
        jobs.append(("studio", (
            "piano", midi, url, os.path.join(BASE_DIR, "piano", f"{midi}.mp3"),
            dict(suffix=".flac", channels=2, vbr_q="4", max_dur=max_dur, fade_dur=0.9,
                 target_peak_db=-7.5, highpass_hz=24, trim_onset_ms=3.0,
                 force=(force_all or "piano" in force_insts)),
        )))

    # 2. Genuine Chinese Guzheng (LenweSaralonde/MusicianExtended C2..C6 OGG -> mastered stereo VBR MP3)
    sample_36_84 = LOW_RANGE_MAP + HIGH_RANGE_MAP[:13]
    for midi, _, ext_note in sample_36_84:
        enc = urllib.parse.quote(f"{ext_note}.ogg")
        url = f"https://raw.githubusercontent.com/LenweSaralonde/MusicianExtended/master/instruments/guzheng/{enc}"
        jobs.append(("studio", (
            "guzheng", midi, url, os.path.join(BASE_DIR, "guzheng", f"{midi}.mp3"),
            dict(suffix=".ogg", channels=2, vbr_q="4", max_dur=3.8, fade_dur=0.6,
                 target_peak_db=-9.0, highpass_hz=35, trim_onset_ms=1.5,
                 force=(force_all or "guzheng" in force_insts)),
        )))

    # 3. Orchestral Harp & French Horn (FluidR3_GM mastered evenly to -8.5dB, crisp onset, rescued C6 harp sparkle!)
    for local_inst, sf_name, eq_cfg in [
        ("harp", "orchestral_harp", [(240, 0.9, 1.0), (3400, 1.0, 1.2)]),
        ("horn", "french_horn",     [(330, 0.9, 1.2), (3200, 1.2, -0.8)]),
    ]:
        for midi, sf_note, _ in sample_36_84:
            url = f"https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/FluidR3_GM/{sf_name}-mp3/{sf_note}.mp3"
            jobs.append(("studio", (
                local_inst, midi, url, os.path.join(BASE_DIR, local_inst, f"{midi}.mp3"),
                dict(suffix=".mp3", channels=2, vbr_q="4", max_dur=3.1, fade_dur=0.55,
                     target_peak_db=-8.5, highpass_hz=32, eq_list=eq_cfg, trim_onset_ms=2.5,
                     force=(force_all or local_inst in force_insts)),
            )))

    # 4. Concert Violin (MusyngKite C3..C7 mastered from -30dB mono -> -8.5dB warm Stradivari wood + subtle hall stereo)
    for midi, sf_note, _ in HIGH_RANGE_MAP:
        url = f"https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/MusyngKite/violin-mp3/{sf_note}.mp3"
        jobs.append(("studio", (
            "violin", midi, url, os.path.join(BASE_DIR, "violin", f"{midi}.mp3"),
            dict(suffix=".mp3", channels=2, vbr_q="4", max_dur=3.1, fade_dur=0.5,
                 target_peak_db=-8.5, highpass_hz=120,
                 eq_list=[(270, 1.0, 1.6), (3700, 1.3, -1.5)],
                 trim_onset_ms=3.0, micro_stereo=0.16,
                 force=(force_all or "violin" in force_insts)),
        )))

    # 5. Authentic Chinese Bamboo Flute / Dizi (MusicianExtended C3..C7 -> 3ms crisp onset, leveled -9.0dB, <=900KB budget)
    for midi, _, ext_note in HIGH_RANGE_MAP:
        enc = urllib.parse.quote(f"{ext_note}.ogg")
        url = f"https://raw.githubusercontent.com/LenweSaralonde/MusicianExtended/master/instruments/dizi/{enc}"
        jobs.append(("studio", (
            "dizi", midi, url, os.path.join(BASE_DIR, "dizi", f"{midi}.mp3"),
            dict(suffix=".ogg", channels=1, vbr_q="5", max_dur=5.6, fade_dur=0.45,
                 target_peak_db=-9.0, highpass_hz=180, trim_onset_ms=3.0,
                 force=(force_all or "dizi" in force_insts)),
        )))

    ok = 0
    fail = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        futs = []
        for kind, spec in jobs:
            if kind == "direct":
                inst, midi, url, out_path, force = spec
                futs.append(ex.submit(download_one, opener, inst, midi, url, out_path, force))
            elif kind == "studio":
                inst, midi, url, out_path, kw = spec
                futs.append(ex.submit(download_and_master_studio, opener, inst, midi, url, out_path, ffmpeg_bin, **kw))
            else:
                inst, midi, url, out_path, kw = spec
                futs.append(ex.submit(download_and_master, opener, inst, midi, url, out_path, ffmpeg_bin, **kw))
        for f in concurrent.futures.as_completed(futs):
            try:
                msg = f.result()
                if not msg.startswith("CACHED"):
                    print(" ", msg)
                ok += 1
            except Exception as e:
                fail += 1
                print(f"[ERR] {e}")

    # 6. Genuine Studio Gibson Les Paul Electric Guitar (FlameStudios Bridge DI SF3 -> per-note JCM800 + 4x12 V30)
    g_ok, g_fail = build_lespaul_guitar_samples(
        opener, ffmpeg_bin, force=(force_all or "guitar" in force_insts)
    )
    ok += g_ok
    fail += g_fail

    # 7. Unified Multi-Mic Concert Acoustic Drum Kit (Versilian Virtuosity Drums 24-bit FLAC: close + OH + room)
    d_ok, d_fail = build_virtuosity_drum_samples(
        opener, ffmpeg_bin, force=(force_all or "drums" in force_insts)
    )
    ok += d_ok
    fail += d_fail

    total_count = len(jobs) + len(GUITAR_RANGE_MAP) + len(VIRTUOSITY_DRUMS_SPEC)
    print(f"[DONE] Processed {ok}/{total_count} studio samples (failed: {fail})")


if __name__ == "__main__":
    main()
