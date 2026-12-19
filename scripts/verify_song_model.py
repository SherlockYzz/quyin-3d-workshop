"""Local Basic Pitch regression check with isolated instrument recordings.

Uses NumPy, SciPy, SoundFile and ONNX Runtime. These are controlled mixtures,
not a measure of accuracy on commercial songs or singing voices.
"""
from functools import lru_cache
import io
import json
import subprocess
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


def check_phrase():
    """Exercise the shipped separator, pitch model and JS track selection together."""
    pitches = [60, 63, 66, 69, 72, 72, 69, 66, 63, 60, 63, 66]
    audio = np.zeros((SR*6, 2), dtype='f')
    for i, pitch in enumerate(pitches):
        start = int(i*.45*SR)
        active = audio[start:start+int(.42*SR)]
        active += .8 * take("violin" if i < 6 else "dizi", pitch)[:len(active), None]
        active[:, 0] += .8 * take("piano", 42)[:len(active)]
        active[:, 1] += .65 * take("harp", 54)[:len(active)]
        active[-500:] *= np.linspace(1, 0, 500)[:, None]
    buf = io.BytesIO()
    sf.write(buf, audio, SR, format="WAV")
    result = engine.transcribe_audio_bytes(buf.getvalue(), "phrase.wav", song_mode="smart")
    check_js = """
        import {songTracks} from './js/midi/audio-transcriber.js';
        import fs from 'node:fs';
        const d = JSON.parse(fs.readFileSync(0, 'utf8'));
        const group = role => d.notes.filter(n => d.meta.songCandidates[n.trackIndex] === role);
        const [line] = songTracks(group('lead'),group('backing'),'smart','piano',[],'balanced',d);
        console.log(JSON.stringify(line.notes));
    """
    out = subprocess.run(["node", "--input-type=module", "-e", check_js], cwd=ROOT,
                         input=json.dumps(result), capture_output=True, text=True, check=True)
    notes = json.loads(out.stdout)
    assert [n["midi"] for n in notes] == pitches, notes
    assert all(abs(n["startMs"] - i*450) < 120 for i, n in enumerate(notes))
    assert all(a["endMs"] <= b["startMs"] for a, b in zip(notes, notes[1:]))
    print("Two-instrument phrase: 12/12, no overlaps")


def check_singing():
    """Generated vowel with vibrato, a repeated pitch, a rest and a long note."""
    rate = 44100
    pitches = [60, 62, 64, 65, 67, 67, 65, 64, 62, 60]
    audio = np.zeros(rate*14, dtype="f")
    t = np.arange(round(rate*.44))/rate
    for i, midi in enumerate(pitches):
        f0 = 440*2**((midi-69+.17*np.sin(2*np.pi*5.3*t)-.65*np.exp(-55*t))/12)
        phase = 2*np.pi*np.cumsum(f0)/rate
        wave = np.zeros_like(t)
        for j in range(1, 18):
            formant = sum(g*np.exp(-.5*((j*f0-f)/bw)**2)
                          for f, bw, g in [(750, 120, 1), (1250, 135, .7), (2600, 200, .4)])
            wave += np.sin(j*phase)*(.1+formant)/j
        start = round((.2+i*.5)*rate)
        audio[start:start+len(t)] = wave*np.minimum(1, t*50)*np.minimum(1, (.44-t)*30)
    t = np.arange(2*rate)/rate
    phase = 2*np.pi*220*t+.35*np.sin(2*np.pi*5*t)
    audio[11*rate:13*rate] = .15*np.sin(phase)+.09*np.sin(2*phase)
    notes = engine._game_lead(audio)
    assert [n["midi"] for n in notes] == pitches+[57], notes
    assert all(abs(n["startMs"]-200-i*500) < 90 for i, n in enumerate(notes[:-1]))
    assert abs(notes[-1]["startMs"]-11000) < 90 and abs(notes[-1]["endMs"]-13000) < 90
    print("Synthetic vowel: 11/11 including repeated pitch and sustained note")


def check_bass():
    if not engine._has_pkg("scipy"):
        return
    t = np.arange(SR)/SR
    sustained = .2*np.sin(2*np.pi*55*t)
    line = list(engine._stable_bass(sustained))
    assert len(line) == 1 and line[0]["midi"] == 33 and line[0]["endMs"] > 900, line
    thump = np.exp(-t*42)*np.sin(2*np.pi*(112*t-180*t*t))
    assert not list(engine._stable_bass(thump))
    assert not list(engine._stable_bass(np.zeros_like(t)))
    print("Stable bass retained, short kick and silence rejected")


def check_quiet_bleed():
    mix = np.full(44100*3+35, .25, dtype="f")
    voice = .01*mix
    voice[44100:88200] = .14
    before = voice.copy()
    engine._quiet_vocal_bleed(voice, mix)
    assert np.max(voice[:35000]) < .1*before[0]
    # A 40 ms margin on both sides remains at unity even after smoothing.
    np.testing.assert_allclose(voice[42336:89964], before[42336:89964])
    assert np.isfinite(voice).all() and voice[-1] < .1*before[-1]
    print("Quiet stem leakage attenuated, phrase edges preserved")


if __name__ == "__main__":
    check_bass()
    check_quiet_bleed()
    if check(True) + check(False):
        raise SystemExit("Unexpected foreground notes or insufficient coverage")
    check_phrase()
    check_singing()
