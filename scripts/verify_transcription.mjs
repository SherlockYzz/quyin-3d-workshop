import assert from 'node:assert/strict';
import { browserForeground, buildParsedMidiFromTrackSpecs, extractPolyNotesFromMatrices,
  songTracks, vocalPath } from '../js/midi/audio-transcriber.js';
import { MidiPlaybackClock } from '../js/midi/playback-clock.js';
import { encodeSmfMidi } from '../js/audio/recorders.js';
import { parseMidiFile } from '../js/midi/smf-parser.js';

export async function verifyTranscription() {
  // Model posteriors only. A weak octave and a brief adjacent pitch must
  // not interrupt the main detection or fill the silence at either end.
  const count = 120;
  const frames = new Float32Array(count*88);
  const attacks = new Float32Array(frames.length);
  const rms = new Float32Array(count);
  rms.fill(.25, 10, 95);
  for (let i=0; i<count; i++) {
    frames[i*88+39] = .72;
    frames[i*88+51] = .47;
    if (i>=40 && i<43) frames[i*88+40] = .93;
  }
  const lead = vocalPath(frames, attacks, rms, .002);
  assert.deepEqual(lead.map(n => n.midi), [60]);
  assert(lead[0].startMs > 100 && lead[0].endMs < 1110);
  assert.deepEqual(vocalPath(frames, attacks, new Float32Array(count), .002), []);
  frames.fill(0);
  for (let i=20; i<38; i++) frames[i*88+39]=.76;
  for (const i of [20,27]) attacks[i*88+39]=.88;
  const quick = extractPolyNotesFromMatrices(frames, attacks, count, { origRms:rms });
  assert.equal(quick.length, 2);
  assert(quick[0].endMs <= quick[1].startMs);

  const note = (midi, startMs, endMs, vel=.78) => ({midi, startMs, endMs, vel});
  const front = [note(67, 1000, 1750), note(67, 2100, 2800)];
  const detected = [note(60, 200, 690), note(67, 1000, 1750), note(67, 1200, 1430, .48),
    note(45, 1870, 2030), note(64, 3160, 3770)];
  const smart = songTracks(front, detected, 'smart', 'piano');
  assert.deepEqual(smart[0].notes.map(n => n.midi), [60,67,67,64]);
  assert.deepEqual(songTracks(front, detected, 'lead', 'piano')[0].notes, front);
  assert.throws(() => songTracks([],detected,'lead','piano'));
  for (const mode of ['backing','original']) {
    const specs = songTracks(front, detected, mode, 'piano');
    assert.deepEqual(specs[0].notes.map(n => n.midi), [60,45,64]);
  }
  const split = songTracks(front, detected, 'split', 'piano', [note(36,100,190)]);
  assert.deepEqual(split.map(t => t.name), ['主旋律','伴奏','低音','鼓组']);
  const parsed = buildParsedMidiFromTrackSpecs(split);
  const midi = encodeSmfMidi(parsed.tracks.map(t => ({
    name: t.name, inst: t.suggestedInstrument, isDrum: t.isDrum,
    events: parsed.events.filter(e => e.trackIndex===t.index)
  })));
  const reread = parseMidiFile(await midi.arrayBuffer());
  assert.equal(reread.tracks.length, 4);
  assert(reread.events.some(e => e.channel===9 && e.type==='on'));
  const clock = new MidiPlaybackClock({ currentInst:'piano', setSustain() {}, stopAllNotes() {} });
  const mono = buildParsedMidiFromTrackSpecs(smart);
  clock.load(mono.events,{ tracks:mono.tracks, autoPlay:false, transcribed:true, songMode:'smart' });
  assert(!clock.events.some(e=>e.type==='sustain'));
  assert(!clock.reprepare().events.some(e=>e.type==='sustain'));

  // A centered broadband impulse survives, while a hard-panned one with
  // equal mid/side magnitude is strongly attenuated. Never play the fixture.
  const pcm = new Float32Array(6000);
  pcm[3000] = .5;
  const middle = await browserForeground(pcm,new Float32Array(pcm.length));
  const edge = await browserForeground(pcm,pcm);
  assert(middle.every(Number.isFinite) && middle[3000]>.2);
  assert(Math.abs(edge[3000]) < .12 * middle[3000]);
}
