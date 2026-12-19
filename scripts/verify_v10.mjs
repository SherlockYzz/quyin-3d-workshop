import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { fitSource, packNotes, unpackNotes, reviewNotes, phraseNotes, replacePhrase, sameKeyCollision } from '../js/midi/score-edit.js';
import { packLibrary, unpackLibrary } from '../js/ui/collection.js';
import { centerSignal, songTracks, buildParsedMidiFromTrackSpecs } from '../js/midi/audio-transcriber.js';
import { ConcertAudioEngine } from '../js/audio/audio-engine.js';
import { MidiPlaybackClock } from '../js/midi/playback-clock.js';
import { parseMidiFile } from '../js/midi/smf-parser.js';
import { encodeSmfMidi } from '../js/audio/recorders.js';

export async function verifyV10(){
  // A partial core bank should play its first sample before the response
  // closes, then fall back only for the unfinished second recording.
  const originalFetch=globalThis.fetch;
  const bank={url:'bank.bin',size:5,offsets:{'piano/57':[0,3],'piano/63':[3,5]}};
  globalThis.__QUYIN_BANKS__={piano:bank};
  let stream,requests=[];
  try {
    globalThis.fetch=async url=>{
      requests.push(url);
      if(url===bank.url) return new Response(new ReadableStream({start(c){stream=c;}}));
      return new Response(Uint8Array.of(4,5));
    };
    const engine=Object.create(ConcertAudioEngine.prototype);
    engine.rawByteCache=new Map();
    const first=engine._sampleBytes('piano/57',false);
    const last=engine._sampleBytes('piano/63',false);
    stream.enqueue(Uint8Array.of(1,2));
    stream.enqueue(Uint8Array.of(3,4));
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(await Promise.race([first,Promise.resolve(null)]),Uint8Array.of(1,2,3).buffer);
    stream.close();
    assert.deepEqual(await last,Uint8Array.of(4,5).buffer);
    assert.deepEqual(requests,[bank.url,'./assets/samples/piano/63.mp3']);
  } finally {
    globalThis.fetch=originalFetch;
    delete globalThis.__QUYIN_BANKS__;
  }
  const cached=new Set(), attempts=new Map();
  const precache=runInNewContext(readFileSync(new URL('../sw.js',import.meta.url),'utf8')+'\ncacheAllOfflineAssets;',{
    URL, setTimeout:fn=>fn(), self:{location:{href:'https://example.invalid/sw.js'},addEventListener(){}},
    caches:{open:async()=>({keys:async()=>[...cached].map(url=>({url})), put:async url=>cached.add(url)})},
    fetch:async url=>{
      attempts.set(url,(attempts.get(url)||0)+1);
      if(url.endsWith('drums/pp/38.mp3') && attempts.get(url)===1) throw new Error('test interruption');
      if(url.endsWith('drums/rr/36.mp3') && attempts.get(url)===1) return {status:503};
      return {status:200};
    }
  });
  assert.equal((await precache()).complete,true);
  assert.equal(cached.size,299);
  assert.equal((await precache()).cached,299);
  assert.equal([...attempts.values()].reduce((a,b)=>a+b,0),301);
  const pcm=new Float32Array(4096).map((_,i)=>Math.sin(i/6));
  const side=pcm.map((_,i)=>.12*Math.sin(i/16));
  const mixed=pcm.map((v,i)=>v+5*side[i]);
  assert.equal(centerSignal(pcm,new Float32Array(pcm.length)),null);
  assert.equal(centerSignal(pcm,pcm),null);
  const centered=centerSignal(mixed,side);
  assert(centered && centered.every((x,i)=>Math.abs(x-pcm[i])<.015));
  const n=(midi,startMs,vel=.76)=>({midi,startMs,endMs:startMs+220,vel});
  const line=Array.from({length:16},(_,i)=>n(46+i%6,250*i));
  const upper=line.map(v=>n(v.midi+12,v.startMs,.65));
  const [chosen]=songTracks([],upper,'smart','piano',[],'balanced',{durationSec:4,centerNotes:line.flatMap((v,i)=>[v,upper[i]])});
  assert.deepEqual(chosen.notes.map(x=>x.midi),line.map(x=>x.midi));
  const band=line.flatMap((v,i)=>[n(34+i%4,v.startMs),n(60,v.startMs),...(i%2?[n(64,v.startMs)]:[])]);
  const specs=songTracks([],band,'backing','piano');
  assert.deepEqual(specs.map(t=>t.name),['和弦','分解伴奏','低音']);
  const parsed=buildParsedMidiFromTrackSpecs(specs);
  assert.equal(parsed.notes.length,band.length);
  const clip=buildParsedMidiFromTrackSpecs(songTracks([],band.slice(0,5),'backing','piano'));
  for(const [name,count] of [['低音',2],['和弦',2],['分解伴奏',1],['鼓组',0]]) {
    assert.equal(phraseNotes(clip,{name},'backing').length,count);
  }
  assert.equal(phraseNotes(parsed,{name:'伴奏'},'original').length,band.length);
  const whole=buildParsedMidiFromTrackSpecs([{name:'AI 识别主音轨',notes:[n(50,300),n(60,781)]}]);
  fitSource(whole,1000);
  assert.deepEqual(whole.notes.map(n=>n.endMs),[520,1000]);
  assert.equal(whole.events.at(-1).timeMs,1000);
  const left={name:'AI 识别 · 左手伴奏'},right={name:'AI 识别 · 右手旋律'};
  assert.deepEqual(phraseNotes(whole,left,'full').map(n=>n.midi),[50]);
  assert.deepEqual(phraseNotes(whole,right,'full').map(n=>n.midi),[60]);
  const hands=buildParsedMidiFromTrackSpecs([{...right,notes:[n(60,781)]},{...left,notes:[n(50,300)]}]);
  assert.deepEqual(phraseNotes(hands,{name:'AI 识别钢琴全谱'},'full').map(n=>n.midi),[50,60]);
  const notes=unpackNotes(parsed.events);
  const edited=replacePhrase(notes,[{track:0,midi:68,start:0,end:700,vel:.4}],300,480,0);
  assert(edited.some(n=>n.midi===68&&n.start===300&&n.end===480));
  assert.deepEqual(edited.filter(n=>n.track!==0),notes.filter(n=>n.track!==0));
  assert.throws(()=>replacePhrase(notes,[],300,480,0));
  assert(sameKeyCollision(notes,{...notes[0]}));
  assert(reviewNotes([{...notes[0],vel:.16}]).size===1);
  const pedal=[{type:'sustain',value:40,on:false,timeMs:130,trackIndex:0}];
  const events=packNotes(edited,pedal,parsed.tracks);
  assert.equal(unpackNotes(events).length,edited.length);
  const blob=encodeSmfMidi(parsed.tracks.map(t=>({...t,events:events.filter(e=>e.trackIndex===t.index)})));
  const round=await blob.arrayBuffer();
  assert(parseMidiFile(round).events.some(e=>e.type==='sustain'&&e.value===40));
  const archive=packLibrary([{kind:'midi',record:{title:'练习',id:'a',inst:'piano',buffer:round}},
    {kind:'score',record:{...parsed,title:'片段',id:'b',inst:'harp',meta:{voiceBlob:new Blob(['voice']),originalFile:new Blob(['source'])}}}]);
  const restored=await unpackLibrary(archive);
  assert.deepEqual(restored[0].record.buffer,round);
  assert.equal(await restored[1].record.meta.originalFile.text(),'source');
  assert.equal(await restored[1].record.meta.voiceBlob.text(),'voice');
  await assert.rejects(unpackLibrary(archive.slice(0,archive.size-1)));
  const audio={currentInst:'piano',setSustain(){},stopAllNotes(){}};
  const clock=new MidiPlaybackClock(audio);
  clock.load(parsed.events,{tracks:parsed.tracks,autoPlay:false});
  clock.setPracticeHandMode('both');
  assert(clock.startTimed());
  const t=clock.practice.timed, first=t.targets[0];
  clock.isPlaying=true;
  clock.basePlayheadMs=first.ms+30;
  assert.equal(clock.handleUserPracticeInput(first.note),'hit');
  assert.equal(clock.handleUserPracticeInput(first.note),'miss');
  clock._advanceTimed(Infinity);
  assert.equal(t.good,1);
  assert.equal(clock.practice.misses,t.targets.length);
  clock.stop(false);
  assert.equal(clock.practice.timed,null);
  // A pause inside the 75 ms scheduling window must cancel and requeue the
  // upcoming attack. Seek/resume must preserve half-pedal depth as well.
  const pedalCalls=[],attacks=[];
  const testAudio={currentInst:'piano',audioCtx:{state:'running',currentTime:0},unlock(){},
    setSustain:(on,when,value)=>pedalCalls.push([on,value]),stopAllNotes(){},releaseTrackVoices(){},
    playNote:m=>attacks.push(m)};
  const transport=new MidiPlaybackClock(testAudio);
  const pair=(note,tr,ms)=>[{type:'on',timeMs:ms,note,trackIndex:tr,vel:.75},
    {type:'off',timeMs:ms+350,note,trackIndex:tr}];
  transport.load([...pedal,...pair(64,0,450),...pair(64,1,450),...pair(60,0,900)],{autoPlay:false});
  try {
    transport.setPracticeHandMode('both');
    assert(transport.startTimed());
    assert.deepEqual(transport.practice.timed.targets.map(n=>n.note),[64,60]);
    transport.stop();transport.seek(423);transport.play();
    assert.deepEqual(pedalCalls.at(-1),[false,40]);
    assert.deepEqual(attacks,[64]);
    transport.pause();
    assert.equal(transport.events[transport.cursorIdx].timeMs,450);
    transport.play();
    assert.deepEqual(attacks,[64,64]);
    transport.seek(200);
    assert.deepEqual(pedalCalls,[ [false,40],[false,40],[false,40] ]);
  } finally { transport.dispose(); }
  for(const midi of [36,37,38,42,45,46,47,49,50,51,57]) {
    const takes=['','pp/','rr/'].map(s=>readFileSync(new URL('../assets/samples/drums/'+s+midi+'.mp3',import.meta.url)));
    for(let i=0;i<3;i++) assert(!takes[i].equals(takes[(i+1)%3]));
  }
}
