import { accompanimentParts } from './audio-transcriber.js';
import { encodeStereoWav } from '../audio/recorders.js';

export async function audioExcerpt(file, start, end, signal) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start<0 || end-start<.299999 || end-start>360.000001)
    throw Error('请选取 0.3 到 360 秒的片段');
  const rate=end-start>195 ? 22050 : 44100;
  const ctx=new OfflineAudioContext(2, Math.ceil((end-start)*rate), rate);
  const source=ctx.createBufferSource();
  source.buffer=await ctx.decodeAudioData(await file.arrayBuffer());
  signal?.throwIfAborted();
  if (start>=source.buffer.duration || end>source.buffer.duration+.15) throw Error('选段超出原曲时长');
  source.connect(ctx.destination);
  source.start(0,start,end-start);
  const data=await ctx.startRendering();
  signal?.throwIfAborted();
  return new File([encodeStereoWav([data.getChannelData(0)],[data.getChannelData(1)],rate)],'clip.wav',{type:'audio/wav'});
}

export function unpackNotes(events) {
  const open=new Map(), notes=[];
  for(const e of events) {
    const track=e.trackIndex ?? e.track ?? 0;
    const key=[track,e.channel??0,e.note].join('/');
    if(e.type==='on') {
      const n={track, midi:e.note, start:e.timeMs, end:e.timeMs+210, vel:e.vel??.75, event:e};
      notes.push(n);
      if(!open.has(key)) open.set(key,[]);
      open.get(key).push(n);
    } else if(e.type==='off') {
      const n=open.get(key)?.shift();
      if(n) n.end=Math.max(n.start+1,e.timeMs);
    }
  }
  return notes;
}

export function packNotes(notes, events, tracks) {
  const out=events.filter(e=>e.type!=='on' && e.type!=='off').map(e=>({...e}));
  const byId=new Map(tracks.map(t=>[t.index??t.track,t]));
  for(const n of notes) {
    const t=byId.get(n.track);
    const e={...n.event,track:n.track,trackIndex:n.track,channel:n.event?.channel??t?.channel??(t?.isDrum?9:0),
      isDrum:n.event?.isDrum??!!t?.isDrum,program:t?.program??n.event?.program??0,note:n.midi};
    delete e.tick;
    if (Array.isArray(e.bend)) {
      e.bend=e.bend.filter(pt=>Array.isArray(pt) && pt[0]>=0 && pt[0]<n.end-n.start);
      if(!e.bend.length) delete e.bend;
    }
    out.push({...e,type:'on',timeMs:n.start,vel:n.vel},{...e,type:'off',timeMs:n.end,vel:0});
  }
  const order={off:0,sustain:1,on:2};
  return out.sort((a,b)=>a.timeMs-b.timeMs || (order[a.type]??1)-(order[b.type]??1));
}

// Some model frames and drum tails extend slightly past the recording.
// Trim only newly detected notes, never a user's subsequent edits.
export function fitSource(parsed, lengthMs) {
  if (!Number.isFinite(lengthMs) || lengthMs<=0 || !parsed.events.some(e=>e.timeMs>lengthMs)) return;
  const notes=unpackNotes(parsed.events).filter(n=>n.start<lengthMs);
  if (!notes.length) throw Error('选段中没有可用的音符');
  for (const n of notes) n.end=Math.min(n.end,lengthMs);
  const counts=new Map();
  for (const n of notes) counts.set(n.track,(counts.get(n.track)||0)+1);
  parsed.tracks=parsed.tracks.filter(t=>counts.has(t.index)).map(t=>({...t,noteCount:counts.get(t.index)}));
  parsed.meta.tracks=parsed.tracks;
  parsed.events=packNotes(notes,parsed.events.filter(e=>e.timeMs<=lengthMs),parsed.tracks);
  parsed.notes=parsed.notes.filter(n=>n.startMs<lengthMs).map(n=>({...n,endMs:Math.min(lengthMs,n.endMs)}));
}

// A short re-analysis can fall below the threshold for splitting the backing.
// Preserve the editor's chosen role even if this excerpt uses a different layout.
export function phraseNotes(parsed, target, songMode, singleTrack=false) {
  const tracks=parsed.tracks, notes=unpackNotes(parsed.events);
  const byName=name=>tracks.find(t=>t.name===name && !!t.isDrum===!!target.isDrum);
  const part=t=>notes.filter(n=>n.track===t.index);
  const exact=byName(target.name);
  if(exact) return part(exact);
  if(['original','backing'].includes(songMode) && !target.isDrum) {
    const roles={'低音':'bass','和弦':'chords','分解伴奏':'picked'};
    const combined=byName('伴奏');
    if(combined && Object.hasOwn(roles,target.name)) {
      const candidates=part(combined).map(n=>({...n,startMs:n.start}));
      return accompanimentParts(candidates)[roles[target.name]];
    }
    if(target.name==='伴奏') {
      const ids=new Set(tracks.filter(t=>!t.isDrum && Object.hasOwn(roles,t.name)).map(t=>t.index));
      return notes.filter(n=>ids.has(n.track));
    }
    return [];
  }
  if(songMode==='full' && !target.isDrum) {
    const right='AI 识别 · 右手旋律', left='AI 识别 · 左手伴奏';
    const whole=['AI 识别钢琴全谱','AI 识别主音轨'];
    const combined=whole.map(byName).find(Boolean);
    if (combined && (target.name===right || target.name===left)) {
      return part(combined).filter(n=>(n.midi>=60)===(target.name===right));
    }
    if (whole.includes(target.name)) {
      if(combined) return part(combined);
      const hands=[byName(left),byName(right)].filter(Boolean);
      if(hands.length) return hands.flatMap(part).sort((x,y)=>x.start-y.start);
    }
  }
  if(singleTrack && tracks.length===1 && !!tracks[0].isDrum===!!target.isDrum) return notes;
  return [];
}

export function replacePhrase(notes, replacement, a,b,track) {
  const incoming=replacement.filter(n=>n.start>=0 && n.start<b-a)
    .map(n=>({...n,track,start:n.start+a,end:Math.min(b,n.end+a)}));
  if(!incoming.length) throw Error('该片段未找到可用音符，已保留原谱');
  const keep=[];
  for(const n of notes) {
    if(n.track!==track || n.end<=a || n.start>=b) keep.push(n);
    else {
      if(n.start<a) keep.push({...n,end:a});
      if(n.end>b) keep.push({...n,start:b});
    }
  }
  return [...keep,...incoming].sort((x,y)=>x.start-y.start);
}

// Audition hints, deliberately separate from neural model probabilities.
export function reviewNotes(notes) {
  const flags=new Map(), previous=new Map();
  for(const n of [...notes].sort((a,b)=>a.start-b.start)) {
    const p=previous.get(n.track);
    if(n.end-n.start<78 && n.vel<.67) flags.set(n,'短弱音');
    else if(n.vel<.34) flags.set(n,'弱音');
    else if(p && n.start-p.end>=-25 && n.start-p.end<180 && Math.abs(p.midi-n.midi)>=12)
      flags.set(n,'大跳');
    previous.set(n.track,n);
  }
  return flags;
}

export function sameKeyCollision(notes,n) {
  return notes.some(p=>p!==n && p.track===n.track && p.midi===n.midi && p.end>n.start && p.start<n.end);
}
