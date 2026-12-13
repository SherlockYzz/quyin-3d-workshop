"""
Concurrent downloader & studio mastering pipeline for genuine acoustic instrument samples:
  - piano   : Salamander Grand Piano V3 (Yamaha C5 48kHz/24-bit lossless v11 FLAC -> transparent stereo VBR MP3)
  - violin  : MusyngKite Concert Violin (real studio recording, C3-C7)
  - dizi    : LenweSaralonde/MusicianExtended Chinese Bamboo Dizi (6s real recording, C3-C7)
  - guzheng : LenweSaralonde/MusicianExtended Chinese Guzheng (real Chinese zither, C2-C6)
  - harp    : FluidR3_GM Orchestral Harp (rich full-sustain recording, C2-C6)
  - horn    : FluidR3_GM French Horn (warm symphonic brass, C2-C6)
  - guitar  : FluidR3_GM Electric Guitar Clean (bright Les Paul clean tone, E2-E6, mastered -7.5dB)

Saves into assets/samples/<inst>/<midi>.mp3 for instant offline local playback.
Usage:
  python download_samples.py                  # download missing only
  python download_samples.py --force piano    # re-download & re-master specific instrument(s)
"""

import concurrent.futures
import os
import re
import shutil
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


def make_opener():
    proxy_handler = urllib.request.ProxyHandler({
        "http": "http://127.0.0.1:7890",
        "https": "http://127.0.0.1:7890",
    })
    opener_proxy = urllib.request.build_opener(proxy_handler)
    opener_direct = urllib.request.build_opener()
    for name, op in [("proxy:7890", opener_proxy), ("direct", opener_direct)]:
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
    print("[NET] Falling back to proxy:7890")
    return opener_proxy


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


def main():
    args = sys.argv[1:]
    force_all = "--force" in args and len([a for a in args if not a.startswith("-")]) == 0
    force_insts = set(a for a in args if not a.startswith("-")) if "--force" in args else set()

    opener = make_opener()
    ffmpeg_bin = shutil.which("ffmpeg") or r"C:\Users\Lenovo\.agent-reach\tools\ffmpeg\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe"
    jobs = []

    # 1. Full 88-Key Salamander Grand Piano V3 (Yamaha C5 48kHz/24-bit v11 lossless FLAC -> hi-fi VBR MP3)
    for midi, sal_note in PIANO_88_MAP:
        enc = urllib.parse.quote(f"{sal_note}v11.flac")
        url = f"https://cdn.jsdelivr.net/gh/sfzinstruments/SalamanderGrandPiano@master/Samples/{enc}"
        max_dur = 8.5 if midi <= 45 else (6.5 if midi <= 75 else 4.5)
        jobs.append(("master", (
            "piano", midi, url, os.path.join(BASE_DIR, "piano", f"{midi}.mp3"),
            dict(suffix=".flac", channels=2, vbr_q="4", max_dur=max_dur, fade_dur=0.9,
                 target_peak_db=-7.5, force=(force_all or "piano" in force_insts)),
        )))

    # 2. Genuine Chinese Guzheng (LenweSaralonde/MusicianExtended C2..C6 OGG -> mastered stereo VBR MP3)
    sample_36_84 = LOW_RANGE_MAP + HIGH_RANGE_MAP[:13]
    for midi, _, ext_note in sample_36_84:
        enc = urllib.parse.quote(f"{ext_note}.ogg")
        url = f"https://raw.githubusercontent.com/LenweSaralonde/MusicianExtended/master/instruments/guzheng/{enc}"
        jobs.append(("master", (
            "guzheng", midi, url, os.path.join(BASE_DIR, "guzheng", f"{midi}.mp3"),
            dict(suffix=".ogg", channels=2, vbr_q="4", max_dur=3.8, fade_dur=0.6,
                 target_peak_db=-10.0, force=(force_all or "guzheng" in force_insts)),
        )))

    # 3. Orchestral Harp & French Horn (FluidR3_GM fuller sustain studio SoundFonts, C2..C6)
    for local_inst, sf_name in [("harp", "orchestral_harp"), ("horn", "french_horn")]:
        for midi, sf_note, _ in sample_36_84:
            url = f"https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/FluidR3_GM/{sf_name}-mp3/{sf_note}.mp3"
            jobs.append(("direct", (
                local_inst, midi, url, os.path.join(BASE_DIR, local_inst, f"{midi}.mp3"),
                force_all or local_inst in force_insts,
            )))

    # 4. Concert Violin (MusyngKite C3..C7, 17 studio recordings)
    for midi, sf_note, _ in HIGH_RANGE_MAP:
        url = f"https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/MusyngKite/violin-mp3/{sf_note}.mp3"
        jobs.append(("direct", (
            "violin", midi, url, os.path.join(BASE_DIR, "violin", f"{midi}.mp3"),
            force_all or "violin" in force_insts,
        )))

    # 5. Authentic Chinese Bamboo Flute / Dizi (MusicianExtended C3..C7 -> mono VBR MP3)
    for midi, _, ext_note in HIGH_RANGE_MAP:
        enc = urllib.parse.quote(f"{ext_note}.ogg")
        url = f"https://raw.githubusercontent.com/LenweSaralonde/MusicianExtended/master/instruments/dizi/{enc}"
        jobs.append(("master", (
            "dizi", midi, url, os.path.join(BASE_DIR, "dizi", f"{midi}.mp3"),
            dict(suffix=".ogg", channels=1, vbr_q="5", max_dur=None, fade_dur=0.4,
                 target_peak_db=-11.5, force=(force_all or "dizi" in force_insts)),
        )))

    # 6. Clean Electric Guitar (FluidR3_GM E2..E6, 17 studio samples mastered to -7.5 dB, zero DC offset)
    for midi, sf_note in GUITAR_RANGE_MAP:
        url = f"https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/FluidR3_GM/electric_guitar_clean-mp3/{sf_note}.mp3"
        jobs.append(("master", (
            "guitar", midi, url, os.path.join(BASE_DIR, "guitar", f"{midi}.mp3"),
            dict(suffix=".mp3", channels=2, vbr_q="4", max_dur=3.05, fade_dur=0.48,
                 target_peak_db=-7.5, max_gain_db=16.0, highpass_hz=45,
                 force=(force_all or "guitar" in force_insts)),
        )))

    ok = 0
    fail = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        futs = []
        for kind, spec in jobs:
            if kind == "direct":
                inst, midi, url, out_path, force = spec
                futs.append(ex.submit(download_one, opener, inst, midi, url, out_path, force))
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
    print(f"[DONE] Processed {ok}/{len(jobs)} studio samples (failed: {fail})")


if __name__ == "__main__":
    main()
