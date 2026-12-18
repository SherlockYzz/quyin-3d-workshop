"""Local Basic Pitch regression check with isolated instrument recordings.

Uses NumPy, SciPy, SoundFile and ONNX Runtime. These are controlled mixtures,
not a measure of accuracy on commercial songs or singing voices.
"""
from functools import lru_cache
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

import local_transcriber as engine

SR = engine.AUDIO_SAMPLE_RATE
ROOT = Path(__file__).resolve().parents[1]


@lru_cache(maxsize=24)
def take(bank, midi):
    pcm, rate = sf.read(ROOT / "assets" / "samples" / bank / f"{midi}.mp3", always_2d=True)
    return resample_poly(pcm.mean(axis=1), SR, rate)[:27000]


def check(stereo):
    failures = []
    for inst in ("violin", "dizi", "horn"):
        for pitch in (48, 54, 60, 66, 72, 78):
            audio = np.zeros((35000, 2), dtype=np.float32)
            active = audio[3500:30500]
            active += .95 * take(inst, pitch)[:, None]
            active[:, 0] += .86 * take("piano", 45)
            active[:, 1] += .80 * take("guzheng", 63)
            active[:, 0] += .48 * take("harp", 81)
            if not stereo:
                audio = audio.mean(axis=1)
            mix, front, spatial = engine._vocal_foreground(audio, SR)
            notes = engine._track_foreground(mix, front, spatial, SR, "balanced")
            selected = {n["midi"] for n in notes}
            held = sum(n["endMs"] - n["startMs"] for n in notes if n["midi"] == pitch)
            if held < 600 or selected != {pitch}:
                failures.append((inst, pitch, selected, round(held)))
    print("stereo" if stereo else "mono", f"{18-len(failures)}/18", failures or "")
    return failures


if __name__ == "__main__":
    if check(True) + check(False):
        raise SystemExit("Unexpected foreground notes or insufficient coverage")
