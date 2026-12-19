import assert from 'node:assert/strict';
import { backingBand, browserForeground, buildParsedMidiFromTrackSpecs, cleanHarmony, extractPolyNotesFromMatrices,
  pitchGuide, songTracks, vocalPath } from '../js/midi/audio-transcriber.js';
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
  // Check the actual waveform estimator as well as the downstream arrangement.
  const wave=Float32Array.from({length:22050},(_,i)=>.25*Math.sin(i*2*Math.PI*220/22050));
  const guide=await pitchGuide(wave);
  assert(Math.abs(guide[80]-570)<=1);
  assert.equal((await pitchGuide(new Float32Array(22050)))[80],0);
  const jumping=[57,45,57,59].map((m,i)=>note(m,i*200,i*200+190));
  const corrected=songTracks(jumping,[],'lead','piano',[],'balanced',{pitchGuide:guide});
  assert.deepEqual(corrected[0].notes.map(n=>n.midi),[57,57,57,57]);
  const singing=Array.from({length:48},(_,i)=>note(i%2 ? 59 : 57,1000+250*i,1220+250*i));
  const left=Array.from({length:26},(_,i)=>note(i%8<4 ? 33 : 36,i*500,i*500+360));
  const hints={upperGuide:new Uint16Array(1200)};
  const arranged=songTracks(singing,left,'arrange','piano',[],'balanced',hints);
  assert.equal(hints.bpm,120);
  assert.deepEqual(arranged.map(t=>t.name),['主旋律','伴奏','低音']);
  assert.equal(arranged[0].notes[0].midi,69);
  const isolatedParts=songTracks(singing,left,'split','piano',[],'balanced',hints);
  assert.deepEqual(isolatedParts.find(t=>t.name==='低音').notes.map(n=>n.midi),left.map(n=>n.midi));
  assert(!songTracks(singing,left,'original','piano',[],'balanced',hints).some(t=>t.name==='主旋律'));
  // Retain real rests even when there is enough material for auto-arrangement.
  const syncopated=left.filter((_,i)=>i!==6).map((n,i)=>({...n,startMs:n.startMs+(i%3===0 ? 73 : 0)}));
  const kit=[note(36,50,165),note(38,505,605),note(38,1505,1605),note(38,2505,2605)];
  const restored=songTracks(singing,syncopated,'original','piano',kit,'balanced',hints);
  assert.deepEqual(restored,songTracks(singing,syncopated,'backing','piano',kit,'balanced',hints));
  assert.deepEqual(restored[0].notes.map(n=>[n.midi,n.startMs,n.endMs]),syncopated.map(n=>[n.midi,n.startMs,n.endMs]));
  assert.equal(restored[1].isDrum,true);
  const layers={backingCandidates:[note(39,30,280),note(55,0,250),note(56,0,250,.59),note(62,0,60)]};
  const recoveredParts=songTracks([],[note(38,5,300)],'backing','piano',kit.slice(0,1),'balanced',layers);
  assert.equal(recoveredParts.length,1);
  assert.deepEqual(recoveredParts[0].notes.map(n=>n.midi),[55,38]);
  assert.equal(songTracks([],[note(38,5,300)],'backing','piano',[],'clean',layers)[0].notes.length,1);
  for (const bass of [true,false]) {
    const impulse=new Float32Array(8192);
    impulse[4096]=1;
    const response=backingBand(impulse,bass);
    assert.equal(response.indexOf(Math.max(...response)),4096);
    const energy=f=>{
      const tone=Float32Array.from(impulse,(_,i)=>Math.sin(i*2*Math.PI*f/22050));
      return backingBand(tone,bass).subarray(512,7680).reduce((s,x)=>s+x*x,0);
    };
    assert(energy(bass?75:700)>30*energy(bass?700:75));
  }
  assert.deepEqual(songTracks([],left.slice(0,2),'arrange','piano')[0].notes,left.slice(0,2));
  const front = [note(67, 1000, 1750), note(67, 2100, 2800)];
  const detected = [note(60, 200, 690), note(67, 1000, 1750), note(67, 1200, 1430, .48),
    note(45, 1870, 2030), note(64, 3160, 3770)];
  const smart = songTracks(front, detected, 'smart', 'piano');
  assert.deepEqual(smart[0].notes.map(n => n.midi), [60,67,67,64]);
  // The previous piano heuristic returned all simultaneous notes here.
  const melody = [64,65,67,69,67,67,65,64];
  const chords = melody.flatMap((pitch,i) => [note(36,i*300,i*300+280,.85),
    note(52,i*300,i*300+280,.69),note(pitch,i*300,i*300+270,.71)]);
  const line = songTracks([],chords,'smart','piano')[0].notes;
  assert.deepEqual(line.map(n => n.midi), melody);
  assert(line.every((n,i) => !i || n.startMs >= line[i-1].endMs));
  const handoff = songTracks([note(60,0,280),note(64,620,950)],
    [note(40,300,600), note(62,310,590,.57)],'smart','violin')[0].notes;
  assert.deepEqual(handoff.map(n=>n.midi), [60,62,64]);
  const voiceHints={singingModel:'GAME'};
  const held=[note(57,200,330),note(57,330,530)];
  const joined=songTracks(held,[],'smart','piano',[],'balanced',{...voiceHints,pitchGuide:guide});
  assert.equal(joined[0].notes.length,1);
  assert.equal(joined[0].notes[0].endMs,530);
  const dip=guide.slice();
  dip[2*28+1]=-60;
  const repeated=songTracks(held,[],'smart','piano',[],'balanced',{...voiceHints,pitchGuide:dip});
  assert.equal(repeated[0].notes.length,2);
  const riff=new Uint16Array(170);
  riff.fill(6141,10,28);
  riff.fill(5936,37,55);
  riff.fill(6142,110,136);
  const phrase=songTracks([note(68,1900,2100)], [note(37,120,310),note(61,1280,1400),note(61,1410,1550)],
    'smart','piano',[],'balanced',{...voiceHints,upperGuide:riff})[0].notes;
  assert.deepEqual(phrase.map(n=>n.midi),[61,59,61,61,68]);
  assert.equal(phrase[0].endMs,phrase[1].startMs);
  assert(phrase[2].startMs-phrase[1].endMs>500);
  const breath=songTracks([note(70,0,500),note(70,1100,1500)],
    [note(83,600,930)],'smart','piano',[],'balanced',voiceHints)[0].notes;
  assert.deepEqual(breath.map(n=>n.midi), [70,70]);
  const isolated=[note(43,0,300),...singing];
  const kept=songTracks(isolated,[],'lead','piano',[],'balanced',voiceHints)[0].notes;
  assert.deepEqual(kept.map(n=>n.midi),singing.map(n=>n.midi));
  const late=songTracks([note(64,26500,27200)],[],'lead','piano')[0].notes;
  assert.deepEqual(late,[note(64,300,1000)]);
  const upper=new Uint16Array(100);
  upper.fill(7540,26,53);
  const jump=[note(76,0,295),note(48,300,600),note(76,625,975)];
  const recovered=songTracks([],jump,'smart','piano',[],'balanced',{upperGuide:upper})[0].notes;
  assert.deepEqual(recovered.map(n=>n.midi),[76,75,76]);
  const harmony = [note(48,0,400),note(55,0,300),note(60,8,80,.39),note(64,620,690,.39)];
  assert.deepEqual(cleanHarmony(harmony).map(n=>n.midi), [48,55,64]);
  assert.deepEqual(cleanHarmony(harmony,'detailed'),harmony);
  const octaves = [note(45,0,260,.82),note(57,5,250,.68),note(69,8,275,.83),
    note(48,500,760,.82),note(60,505,770,.8),note(72,507,760,.83)];
  assert.deepEqual(cleanHarmony(octaves,'balanced',true).map(n=>n.midi),[45,69,48,60,72]);
  assert.deepEqual(cleanHarmony(octaves,'detailed',true),octaves);
  const soft = new Float32Array(count*88);
  for (let i=10; i<95; i++) soft[i*88+39]=.31;
  assert.deepEqual(vocalPath(soft, new Float32Array(soft.length), rms, .002, 'balanced', true).map(n=>n.midi), [60]);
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
  assert.equal(clock.vocalLevel,.55);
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
