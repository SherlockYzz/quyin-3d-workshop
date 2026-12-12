"""
Concurrent downloader for genuine studio-recorded acoustic instrument samples:
  - piano   : Salamander Grand Piano (Yamaha C5 real acoustic studio recording)
  - harp    : MusyngKite Orchestral Harp (real studio recording)
  - guzheng : MusyngKite Koto / Asian Zither (real studio recording)
  - horn    : MusyngKite French Horn (real studio recording)

Saves into toolkit/assets/samples/<inst>/<midi>.mp3 for instant local playback.
"""

import concurrent.futures
import os
import shutil
import subprocess
import tempfile
import urllib.parse
import urllib.request

BASE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "samples")

# Full 88-key Salamander Grand Piano (A0=21 to C8=108, 30 studio recordings!)
PIANO_88_MAP = [
    (21, "A0"), (24, "C1"), (27, "Ds1"), (30, "Fs1"), (33, "A1"),
    (36, "C2"), (39, "Ds2"), (42, "Fs2"), (45, "A2"), (48, "C3"),
    (51, "Ds3"), (54, "Fs3"), (57, "A3"), (60, "C4"), (63, "Ds4"),
    (66, "Fs4"), (69, "A4"), (72, "C5"), (75, "Ds5"), (78, "Fs5"),
    (81, "A5"), (84, "C6"), (87, "Ds6"), (90, "Fs6"), (93, "A6"),
    (96, "C7"), (99, "Ds7"), (102, "Fs7"), (105, "A7"), (108, "C8"),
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

# Auto-detect proxy if system has local proxy on 7890
def make_opener():
    proxy_handler = urllib.request.ProxyHandler({
        "http": "http://127.0.0.1:7890",
        "https": "http://127.0.0.1:7890",
    })
    opener_proxy = urllib.request.build_opener(proxy_handler)
    opener_direct = urllib.request.build_opener()
    # Quick probe
    for name, op in [("proxy:7890", opener_proxy), ("direct", opener_direct)]:
        try:
            req = urllib.request.Request("https://tonejs.github.io/audio/salamander/C4.mp3", method="HEAD",
                                         headers={"User-Agent": "Mozilla/5.0"})
            with op.open(req, timeout=5) as r:
                if r.status == 200:
                    print(f"[NET] Using {name} route (OK)")
                    return op
        except Exception:
            pass
    print("[NET] Falling back to proxy:7890")
    return opener_proxy


def download_one(opener, inst, midi, url, out_path):
    if os.path.exists(out_path) and os.path.getsize(out_path) > 1024:
        return f"CACHED {inst}/{midi}.mp3"
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with opener.open(req, timeout=12) as resp:
        data = resp.read()
    with open(out_path, "wb") as f:
        f.write(data)
    return f"OK {inst}/{midi}.mp3 ({len(data)//1024}KB)"


def download_and_transcode_ogg(opener, inst, midi, url, out_path, ffmpeg_bin):
    if os.path.exists(out_path) and os.path.getsize(out_path) > 1024:
        return f"CACHED {inst}/{midi}.mp3"
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with opener.open(req, timeout=15) as resp:
        ogg_bytes = resp.read()
    with tempfile.NamedTemporaryFile(suffix=".ogg", delete=False) as tf:
        tf.write(ogg_bytes)
        tmp_ogg = tf.name
    try:
        subprocess.run(
            [ffmpeg_bin, "-y", "-v", "error", "-i", tmp_ogg, "-vn", "-ac", "1", "-codec:a", "libmp3lame", "-q:a", "5", out_path],
            check=True,
        )
    finally:
        if os.path.exists(tmp_ogg):
            os.remove(tmp_ogg)
    return f"OK {inst}/{midi}.mp3 ({os.path.getsize(out_path)//1024}KB)"


def main():
    opener = make_opener()
    ffmpeg_bin = shutil.which("ffmpeg") or r"C:\Users\Lenovo\.agent-reach\tools\ffmpeg\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe"
    jobs = []
    # 1. Full 88-Key Salamander Grand Piano (Yamaha C5)
    for midi, sal_name in PIANO_88_MAP:
        url = f"https://tonejs.github.io/audio/salamander/{sal_name}.mp3"
        jobs.append(("direct", ("piano", midi, url, os.path.join(BASE_DIR, "piano", f"{midi}.mp3"))))

    # 2. MusyngKite Studio SoundFonts via jsDelivr
    sf_insts = {
        "harp": "orchestral_harp",
        "guzheng": "koto",
        "horn": "french_horn",
    }
    sample_36_84 = LOW_RANGE_MAP + HIGH_RANGE_MAP[:13]
    for local_inst, sf_name in sf_insts.items():
        for midi, sf_note, _ in sample_36_84:
            url = f"https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/MusyngKite/{sf_name}-mp3/{sf_note}.mp3"
            jobs.append(("direct", (local_inst, midi, url, os.path.join(BASE_DIR, local_inst, f"{midi}.mp3"))))

    # 3. Standard Violin (MusyngKite C3..C7, 17 studio recordings)
    for midi, sf_note, _ in HIGH_RANGE_MAP:
        url = f"https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/MusyngKite/violin-mp3/{sf_note}.mp3"
        jobs.append(("direct", ("violin", midi, url, os.path.join(BASE_DIR, "violin", f"{midi}.mp3"))))

    # 4. Authentic Chinese Bamboo Flute / Dizi (MusicianExtended C3..C7 -> 192k MP3)
    for midi, _, ext_note in HIGH_RANGE_MAP:
        enc = urllib.parse.quote(ext_note)
        url = f"https://raw.githubusercontent.com/LenweSaralonde/MusicianExtended/master/instruments/dizi/{enc}.ogg"
        jobs.append(("ogg", ("dizi", midi, url, os.path.join(BASE_DIR, "dizi", f"{midi}.mp3"))))

    ok = 0
    fail = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = []
        for kind, args in jobs:
            if kind == "direct":
                futs.append(ex.submit(download_one, opener, *args))
            else:
                futs.append(ex.submit(download_and_transcode_ogg, opener, *args, ffmpeg_bin))
        for f in concurrent.futures.as_completed(futs):
            try:
                f.result()
                ok += 1
            except Exception as e:
                fail += 1
                print(f"[ERR] {e}")
    print(f"[DONE] Downloaded/verified {ok}/{len(jobs)} studio samples (failed: {fail})")


if __name__ == "__main__":
    main()
