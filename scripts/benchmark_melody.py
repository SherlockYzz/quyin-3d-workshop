"""End-to-end melody benchmark using the workshop's two-track scores.
Render the first 12 seconds of each melody with the original backing, send
only the waveform to the recognizer, then compare with track zero.
Run with the same dependencies as verify_song_model.py and Node.js.
"""
import argparse
import io
import json
import subprocess
from functools import lru_cache
from pathlib import Path

import numpy as np
import soundfile as sf

import local_transcriber as engine

ROOT = Path(__file__).resolve().parents[1]
RATE = 44100
WINDOW = 12000
READ = """
import fs from 'node:fs';import {parseMidiFile} from './js/midi/smf-parser.js';
const songs={};
for(const file of fs.readdirSync('assets/midi').filter(n=>n.endsWith('.mid'))){
 const d=parseMidiFile(new Uint8Array(fs.readFileSync('assets/midi/'+file)).buffer);
 const notes=[],active=new Map();
 for(const ev of d.events){
 const k=[ev.trackIndex,ev.channel,ev.note].join(':');
 if(ev.type==='on')active.set(k,ev);
 else if(ev.type==='off'&&active.has(k)){const q=active.get(k);notes.push([q.trackIndex,q.note,Math.round(q.timeMs),Math.round(ev.timeMs)]);active.delete(k);}
 }
 songs[file.slice(0,-4)]=notes.sort((a,b)=>a[2]-b[2]);
}
console.log(JSON.stringify(songs));
"""
SELECT = """
import fs from 'node:fs';
import {songTracks} from './js/midi/audio-transcriber.js';
const d=JSON.parse(fs.readFileSync(0,'utf8'));
const group=role=>d.notes.filter(n=>d.meta.songCandidates[n.trackIndex]===role);
const [line]=songTracks(group('lead'),group('backing'),'smart','piano',[],'balanced',d);
console.log(JSON.stringify(line.notes));
"""
FULL = """
import fs from 'node:fs';
import {cleanHarmony} from './js/midi/audio-transcriber.js';
const d=JSON.parse(fs.readFileSync(0,'utf8'));
console.log(JSON.stringify(cleanHarmony(d.notes,'balanced',true)));
"""


def node(source, data=None):
    result = subprocess.run(["node", "--input-type=module", "-e", source], cwd=ROOT,
                            input=json.dumps(data), capture_output=True, text=True, check=True)
    return json.loads(result.stdout)


@lru_cache(maxsize=64)
def sample(bank, midi):
    folder = ROOT / "assets" / "samples" / bank
    key = min(sorted(int(f.stem) for f in folder.glob("*.mp3")), key=lambda k: abs(k-midi))
    data, rate = sf.read(folder / f"{key}.mp3", always_2d=True)
    wave = data.mean(axis=1)
    step = rate/RATE * 2**((midi-key)/12)
    return np.interp(np.arange(0, len(wave), step), np.arange(len(wave)), wave)


def render(score, bank, shift, full=False):
    start = next(a for track, _, a, _ in score if track == 0)
    audio = np.zeros((round(RATE*(WINDOW+600)/1000), 2), dtype="f")
    reference = []
    for track, midi, a, b in score:
        if not start <= a < start+WINDOW:
            continue
        onset = a-start+250
        if track == 0:
            midi += shift
        if track == 0 or full:
            reference.append((midi, onset, onset+b-a))
        wave = sample(bank if track == 0 else "piano", midi)
        left = round(RATE*onset/1000)
        count = min(len(wave), round(RATE*(b-a)/1000), len(audio)-left)
        if count < 2:
            continue
        clip = wave[:count].copy()
        fade = min(count//3, 660)
        if fade:
            clip[-fade:] *= np.linspace(1, 0, fade)
        gain = .1/max(.005, np.sqrt(np.mean(clip**2)))
        audio[left:left+count] += clip[:, None]*gain*([1, 1] if not track else [.65, .46])
    buf = io.BytesIO()
    sf.write(buf, .90*audio/np.max(np.abs(audio)), RATE, format="WAV")
    return buf.getvalue(), reference


def measure(reference, notes):
    # One-to-one matching. Repeated attacks cannot reuse the same detection.
    available = set(range(len(notes)))
    hits = 0
    for midi, start, _ in reference:
        candidates = [i for i in available if notes[i]["midi"] == midi
                      and abs(notes[i]["startMs"]-start) <= 80]
        if candidates:
            available.remove(min(candidates, key=lambda i: notes[i]["startMs"]))
            hits += 1
    clock = np.arange(250, 250+WINDOW, 10)
    expected = np.zeros(len(clock))
    observed = np.zeros(len(clock))
    for midi, a, b in reference:
        expected[(clock >= a) & (clock < b)] = midi
    for n in notes:
        observed[(clock >= n["startMs"]) & (clock < n["endMs"])] = n["midi"]
    active = expected != 0
    return np.array([hits, len(reference), len(notes),
                     np.sum(active & (observed == expected)), active.sum()])


def report(name, values, full=False):
    hits, target, played, correct, duration = values
    detail = f"{played-hits} extra, {target-hits} missed" if full else f"pitch {100*correct/duration:.1f}%"
    print(f"{name:34} {hits}/{target} matched, {played} played, "
          f"F1 {200*hits/(target+played):.1f}%, {detail}")


def cases():
    banks = ["violin", "dizi", "horn", "guzheng", "harp", "guitar"]
    duets = [(name, score) for name, score in sorted(node(READ).items())
             if {n[0] for n in score} == {0, 1}]
    for i, (name, score) in enumerate(duets):
        yield name, score, banks[i % len(banks)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--octave-down", action="store_true", help="Lower only the melody by one octave")
    parser.add_argument("--full", action="store_true", help="Compare both tracks against complete score mode")
    args = parser.parse_args()
    total = np.zeros(5, dtype=int)
    for name, score, bank in cases():
        audio, ref = render(score, bank, -12 if args.octave_down else 0, args.full)
        mode = "full" if args.full else "smart"
        data = engine.transcribe_audio_bytes(audio, "mixture.wav", song_mode=mode, preset="balanced")
        notes = node(FULL if args.full else SELECT, data)
        if not args.full:
            assert all(a["endMs"] <= b["startMs"] for a, b in zip(notes, notes[1:]))
        result = measure(ref, notes)
        report(name+" / "+bank, result, args.full)
        total += result
    report("All", total, args.full)
