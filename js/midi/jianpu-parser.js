/**
 * Text Jianpu (Numbered Musical Notation) & Chord Quick Composer Parser:
 * Converts clean human-readable Jianpu notation into standard concert MIDI events & note spans.
 *
 * Supported syntax:
 * - Scale degrees: `1`..`7` (major scale relative to `keySig`), `0` (rest)
 * - Accidentals: `#4`, `b7`
 * - Octave shifts: `'` or `+` (+12 per mark), `,` (-12 per mark), e.g. `1'`, `5,`
 * - Duration modifiers:
 *     `/` or `_`   -> eighth note (0.5 beat)
 *     `//` or `__` -> sixteenth note (0.25 beat)
 *     `.` or `·`   -> dotted duration (x1.5)
 *     `-`          -> extend previous note by +1 beat (standalone token)
 * - Chords: `[1 3 5]` or `[6, 1 3]` (simultaneous notes sharing one duration)
 * - Barlines: `|` (visual separator & bar counter)
 */

const MAJOR_SEMITONES = {
  1: 0,
  2: 2,
  3: 4,
  4: 5,
  5: 7,
  6: 9,
  7: 11
};

const KEY_OFFSETS = {
  C: 0, 'C#': 1, Db: 1,
  D: 2, 'D#': 3, Eb: 3,
  E: 4,
  F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8,
  A: 9, 'A#': 10, Bb: 10,
  B: 11,
  Am: 0, Em: 7, Dm: 5, Gm: 10, Cm: 3, Bm: 2, 'F#m': 9, 'C#m': 4
};

export const JIANPU_PRESETS = [
  {
    id: 'jasmine_jianpu',
    title: '《茉莉花》简谱示例',
    inst: 'guzheng',
    keySig: 'C',
    bpm: 88,
    beatsPerBar: 4,
    text: [
      '3 3/ 5/ 6/ 1\'/ 1\'/ 6/ | 5 5/ 6/ 5 - |',
      '3 3/ 5/ 6/ 1\'/ 1\'/ 6/ | 5 5/ 6/ 5 - |',
      '5 5 5 3/ 5/ | 6 6 5 - |',
      '3 2/ 3/ 5 3/ 2/ | [1, 5, 1 3 5 1\'] - - - |'
    ].join('\n')
  },
  {
    id: 'xiaoao_jianpu',
    title: '《沧海一声笑》五声宫调',
    inst: 'dizi',
    keySig: 'G',
    bpm: 108,
    beatsPerBar: 4,
    text: [
      '6. 5/ 3 2 | 1 - - - |',
      '3. 2/ 1 6, | 5, - - - |',
      '5, 6, 5,/ 6,/ 1/ 2/ | 3 5 6. 5/ |',
      '3 2 1/ 2/ 1/ 6,/ | 5, - - - |'
    ].join('\n')
  },
  {
    id: 'pop_chords_jianpu',
    title: '《卡农和声》四小节织体',
    inst: 'piano',
    keySig: 'D',
    bpm: 96,
    beatsPerBar: 4,
    text: [
      '[1, 5, 1 3] 5/ 1\'/ 3\' 2\'/ 1\'/ | [5,, 2, 5, 7,] 2/ 5/ 7 6/ 5/ |',
      '[6,, 3, 6, 1] 3/ 6/ 1\' 7/ 6/ | [3,, 7,, 3, 5,] 7,/ 3/ 5 4/ 3/ |',
      '[4,, 1, 4, 6,] 1/ 4/ 6 5/ 4/ | [1,, 5,, 1, 3,] 5,/ 1/ 3 4/ 5/ |',
      '[4,, 1, 4, 6,] 6 5 4 | [5,, 2, 5, 7,] - [1, 5, 1 3 5] - |'
    ].join('\n')
  }
];

function parseSingleNoteSpec(raw, tonicMidi) {
  const s = raw.trim();
  if (!s) return null;
  if (s[0] === '0') {
    return { isRest: true, midi: null, durMult: parseDurationSuffix(s.slice(1)) };
  }

  let idx = 0;
  let accidental = 0;
  while (idx < s.length && (s[idx] === '#' || s[idx] === 'b' || s[idx] === '♯' || s[idx] === '♭')) {
    if (s[idx] === '#' || s[idx] === '♯') accidental += 1;
    else accidental -= 1;
    idx++;
  }

  const degChar = s[idx];
  const deg = Number(degChar);
  if (!(deg >= 1 && deg <= 7)) return null;
  idx++;

  let octaveShift = 0;
  while (idx < s.length) {
    const ch = s[idx];
    if (ch === '\'' || ch === '+' || ch === '^' || ch === '’') {
      octaveShift += 12;
      idx++;
    } else if (ch === ',' || ch === '，') {
      octaveShift -= 12;
      idx++;
    } else {
      break;
    }
  }

  const durMult = parseDurationSuffix(s.slice(idx));
  const midi = Math.max(21, Math.min(108, tonicMidi + MAJOR_SEMITONES[deg] + accidental + octaveShift));
  return { isRest: false, midi, durMult };
}

function parseDurationSuffix(suffix) {
  if (!suffix) return 1.0;
  let dur = 1.0;
  let slashes = 0;
  let dotted = false;
  for (let i = 0; i < suffix.length; i++) {
    const ch = suffix[i];
    if (ch === '/' || ch === '_') slashes++;
    else if (ch === '.' || ch === '·' || ch === '*') dotted = true;
  }
  if (slashes === 1) dur = 0.5;
  else if (slashes === 2) dur = 0.25;
  else if (slashes >= 3) dur = 0.125;
  if (dotted) dur *= 1.5;
  return dur;
}

function tokenizeJianpu(text) {
  const tokens = [];
  const src = String(text || '').replace(/\r/g, '\n');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === ';') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '|') {
      tokens.push({ kind: 'bar' });
      i++;
      continue;
    }
    if (ch === '[' || ch === '(') {
      const close = ch === '[' ? ']' : ')';
      let j = i + 1;
      while (j < src.length && src[j] !== close) j++;
      const inner = src.slice(i + 1, j);
      let k = j + 1;
      let trailing = '';
      while (k < src.length && /[\/_\.·*]/.test(src[k])) {
        trailing += src[k];
        k++;
      }
      tokens.push({ kind: 'chord', inner, trailing });
      i = k;
      continue;
    }
    let j = i;
    while (j < src.length && !/[\s|\[\]\(\);]/.test(src[j])) j++;
    const word = src.slice(i, j);
    if (word === '-' || word === '—') {
      tokens.push({ kind: 'extend' });
    } else {
      tokens.push({ kind: 'note', raw: word });
    }
    i = j;
  }
  return tokens;
}

export function parseJianpuText(text, {
  keySig = 'C',
  bpm = 100,
  beatsPerBar = 4,
  octaveBase = 4
} = {}) {
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 100));
  const safeBeats = Math.max(2, Math.min(8, Number(beatsPerBar) || 4));
  const keyOff = KEY_OFFSETS[keySig] ?? 0;
  const tonicMidi = (octaveBase + 1) * 12 + keyOff; // C4 = 60
  const beatMs = 60_000 / safeBpm;

  const tokens = tokenizeJianpu(text);
  const scheduled = []; // [{ startBeat, durBeats, midis, vel }]
  let cursorBeat = 0;
  let barCount = 1;
  let lastWasRest = false;

  for (const tok of tokens) {
    if (tok.kind === 'bar') {
      barCount++;
      continue;
    }
    if (tok.kind === 'extend') {
      if (!lastWasRest && scheduled.length > 0 && scheduled[scheduled.length - 1].midis.length > 0) {
        scheduled[scheduled.length - 1].durBeats += 1.0;
      }
      cursorBeat += 1.0;
      continue;
    }
    if (tok.kind === 'chord') {
      const parts = tok.inner.trim().split(/\s+/).filter(Boolean);
      const parsed = parts.map(p => parseSingleNoteSpec(p, tonicMidi)).filter(p => p && !p.isRest);
      const dur = parseDurationSuffix(tok.trailing);
      if (parsed.length > 0) {
        scheduled.push({
          startBeat: cursorBeat,
          durBeats: dur,
          midis: parsed.map(p => p.midi),
          vel: 0.80
        });
        lastWasRest = false;
      } else {
        lastWasRest = true;
      }
      cursorBeat += dur;
      continue;
    }
    if (tok.kind === 'note') {
      const parsed = parseSingleNoteSpec(tok.raw, tonicMidi);
      if (!parsed) continue;
      if (!parsed.isRest) {
        scheduled.push({
          startBeat: cursorBeat,
          durBeats: parsed.durMult,
          midis: [parsed.midi],
          vel: 0.84
        });
        lastWasRest = false;
      } else {
        lastWasRest = true;
      }
      cursorBeat += parsed.durMult;
    }
  }

  const events = [];
  const spans = [];
  let noteCount = 0;

  for (const item of scheduled) {
    const startMs = item.startBeat * beatMs;
    const rawDurMs = item.durBeats * beatMs;
    const gateMs = Math.max(55, rawDurMs * 0.92);
    const isChord = item.midis.length > 1;
    item.midis.forEach((midi, idx) => {
      const hand = midi < 60 ? 'lh' : 'rh';
      const vel = isChord ? Math.max(0.58, item.vel - (idx === 0 ? 0.04 : 0.08)) : item.vel;
      const onMs = startMs + (isChord ? idx * 8 : 0);
      const offMs = Math.max(onMs + 45, startMs + gateMs);
      events.push({ timeMs: onMs, track: hand === 'lh' ? 1 : 0, type: 'on', note: midi, vel, hand });
      events.push({ timeMs: offMs, track: hand === 'lh' ? 1 : 0, type: 'off', note: midi, hand });
      spans.push({ startMs: onMs, endMs: offMs, midi, note: midi, vel, hand });
      noteCount++;
    });
  }

  const TYPE_ORDER = { off: 0, sustain: 1, on: 2 };
  events.sort((a, b) => a.timeMs - b.timeMs || (TYPE_ORDER[a.type] ?? 1) - (TYPE_ORDER[b.type] ?? 1));
  const durationMs = Math.max(cursorBeat * beatMs, events.length ? events[events.length - 1].timeMs + 180 : 0);

  return {
    events,
    spans,
    durationMs,
    noteCount,
    barCount: Math.max(1, Math.ceil(cursorBeat / safeBeats), barCount - 1),
    meta: { keySig, bpm: safeBpm, beatsPerBar: safeBeats }
  };
}

// Printed jianpu image import. Keeping the image helpers private to the parser module.
const { recognizeJianpuImage } = (() => {
// Offline OCR for clean, horizontal, printed single-melody numbered scores.
const TW=16, TH=24;
function canvas(w,h) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w,h);
  const c=document.createElement('canvas'); c.width=w; c.height=h; return c;
}
function maskOf({data,width:w,height:h}, threshold) {
  const grey=new Uint8Array(w*h), hist=new Float64Array(256);
  for(let i=0;i<grey.length;i++){
    const j=i*4, a=data[j+3]/255;
    const g=Math.round(255*(1-a)+a*(.2126*data[j]+.7152*data[j+1]+.0722*data[j+2]));
    grey[i]=g; hist[g]++;
  }
  if(threshold==null){
    let total=0, n=0,sum=0,best=0; threshold=125;
    for(let i=0;i<256;i++)total+=hist[i]*i;
    for(let i=0;i<255;i++){
      n+=hist[i]; sum+=hist[i]*i; const m=grey.length-n;
      if(!n||!m)continue;
      const between=n*m*(sum/n-(total-sum)/m)**2;
      if(between>best){best=between;threshold=i;}
    }
    threshold=Math.min(200, Math.max(90, threshold));
  }
  for(let i=0;i<grey.length;i++)grey[i]=+(grey[i]<=threshold);
  return grey;
}
function components(mask,w,h){
  const seen=new Uint8Array(mask.length), queue=new Int32Array(mask.length), out=[];
  for(let i=0;i<mask.length;i++)if(mask[i]&&!seen[i]){
    let head=0,len=1,x0=w,y0=h,x1=0,y1=0;
    queue[0]=i; seen[i]=1;
    while(head<len){
      const k=queue[head++], x=k%w,y=(k-x)/w;
      x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
      // Include diagonals so diagonally printed strokes remain a glyph.
      for(let yy=Math.max(0,y-1);yy<=Math.min(h-1,y+1);yy++)
        for(let xx=Math.max(0,x-1);xx<=Math.min(w-1,x+1);xx++){
          const p=yy*w+xx;
          if(mask[p]&&!seen[p]){seen[p]=1;queue[len++]=p;}
        }
    }
    const bw=x1-x0+1,bh=y1-y0+1;
    if (len>=2)out.push({x:x0,y:y0,w:bw,h:bh,cx:(x0+x1)/2,cy:(y0+y1)/2,n:len});
    if(out.length>20000)throw new Error('图中杂点太多，请裁切为清晰的简谱区域。');
  }
  return out;
}
function sample(mask,w,b){
  const result=new Float32Array(TW*TH);
  for(let y=0;y<TH;y++)for(let x=0;x<TW;x++){
    let hits=0;
    for(const v of [.2,.5,.8])for(const u of [.2,.5,.8]){
      const xx=b.x+Math.min(b.w-1,Math.floor((x+u)*b.w/TW));
      const yy=b.y+Math.min(b.h-1,Math.floor((y+v)*b.h/TH));
      hits+=mask[yy*w+xx];
    }
    result[y*TW+x]=hits/9;
  }
  return {bits:result,aspect:b.w/b.h};
}
let bank;
function templates(){
  if(bank)return bank;
  const ctx=canvas(96,96).getContext('2d',{willReadFrequently:true});
  const examples=[];
  for(const family of ['Arial','Arial Black','Times New Roman','Courier New','Georgia','sans-serif','serif','monospace'])
    for(const weight of [400,700])for(let digit=0;digit<=9;digit++){
      ctx.clearRect(0,0,96,96);ctx.fillStyle='#fff';ctx.fillRect(0,0,96,96);
      ctx.fillStyle='#000';ctx.font=weight+' 60px '+family;ctx.fillText(String(digit),15,75);
      const mask=maskOf(ctx.getImageData(0,0,96,96),180);
      const b=components(mask,96,96).sort((a,b)=>b.n-a.n)[0];
      if(b) examples.push({...sample(mask,96,b),digit});
    }
  return bank=examples;
}
function classify(obs,bank){
  const votes=Array(10).fill(Infinity);
  for(const t of bank){
    let err=0;
    for(let j=0;j<obs.bits.length;j++) err+=Math.abs(obs.bits[j]-t.bits[j]);
    // Restrict aspect lightly, since jianpu fonts can condense digits.
    const score=err/obs.bits.length+Math.min(.11, Math.abs(Math.log(obs.aspect/t.aspect))*.087);
    if(score<votes[t.digit])votes[t.digit]=score;
  }
  const order=votes.map((score,digit)=>({digit,score})).sort((a,b)=>a.score-b.score);
  return {...order[0],margin:order[1].score-order[0].score};
}
function median(a){const b=[...a].sort((a,b)=>a-b);return b[Math.floor(b.length/2)];}
function marks(candidates,n,notes,row,H){
  const next=notes[notes.indexOf(n)+1], prev=notes[notes.indexOf(n)-1];
  const left=prev?(prev.cx+n.cx)/2:n.x-H*.25;
  const right=next?(next.cx+n.cx)/2:n.x+n.w+H*.5;
  const slot=candidates.filter(c=>c.cx>=left && c.cx<right);
  const small=c=>c.w<=H*.25&&c.h<=H*.24&&c.w/c.h>.43&&c.w/c.h<2.3;
  const nearX=c=>Math.abs(c.cx-n.cx)<=Math.max(n.w*.42,H*.13);
  const top=slot.filter(c=>small(c)&&nearX(c)&&c.cy<n.y-H*.035&&c.cy>n.y-H*.66);
  const bottom=slot.filter(c=>small(c)&&nearX(c)&&c.cy>row.base&&c.cy<row.base+H*.64);
  const lines=slot.filter(c=>c.w>=H*.28&&c.h<=H*.18&&c.w/c.h>=3&&
    nearX(c)&&c.cy>row.base-H*.05&&c.cy<row.base+H*.55);
  // When underlines are present, only dots below the last underline are octave dots.
  const lowerDots=lines.length?bottom.filter(d=>d.cy>Math.max(...lines.map(l=>l.cy))+H*.06):bottom;
  const octave=n.digit===0?0:Math.max(-2,Math.min(2,top.length-lowerDots.length));
  const dot=slot.find(c=>small(c)&&c.cx>=n.x+n.w+H*.005&&c.cx<=n.x+n.w+H*.37&&
    c.cy>row.base-H*.52&&c.cy<row.base+H*.045);
  const beams=Math.min(2,lines.length);
  for(const c of [...top,...lowerDots,...lines,...(dot?[dot]:[])])c.used=true;
  return {octave,beams,dots:dot?1:0};
}
function recognizeJianpuPixels(imageData,{templateBank}={}){
  const {width:w,height:h}=imageData;
  if(w<20||h<12||w*h>5000000)throw new Error('图片尺寸不适合识谱，请上传或裁切清晰的简谱。');
  const mask=maskOf(imageData), boxes=components(mask,w,h);
  const options=boxes.filter(b=>b.h>=7&&b.h<=Math.min(h*.79,180)&&b.w/b.h>=.10&&b.w/b.h<=1.08&&b.n/(b.w*b.h)>=.11);
  const bank=templateBank||templates();
  const hits=[];
  for(const b of options){
    const weight=classify(sample(mask,w,b),bank);
    if(weight.score<.38)hits.push({...b,...weight,confidence:Math.max(0,1-weight.score*1.7)});
  }
  const ordered=hits.sort((a,b)=>(a.y+a.h)-(b.y+b.h));
  const groups=[];
  for(const hit of ordered){
    const base=hit.y+hit.h;
    const found=groups.find(r=>Math.abs(base-r.base)<=Math.max(2,r.H*.25)&&hit.h/r.H>.66&&hit.h/r.H<1.45);
    if(found){found.items.push(hit);found.base=median(found.items.map(x=>x.y+x.h));found.H=median(found.items.map(x=>x.h));}
    else groups.push({base,H:hit.h,items:[hit]});
  }
  const rows=[];
  let rejected=0, ambiguous=0;
  for(const row of groups.sort((a,b)=>a.base-b.base)){
    const H=row.H;
    let notes=row.items.filter(x=>x.digit<=7&&x.score<.32&&x.margin>=.014&&Math.abs(x.h-H)<Math.max(3,H*.30)).sort((a,b)=>a.x-b.x);
    // A printed tempo number or 4/4 is not a note row. A crop needs ≥ 3 recognizable notes in a row.
    if(notes.length<3)continue;
    const aside=row.items.filter(x=>x.digit>=8||x.margin<.014||x.score>=.32);
    if(aside.length>notes.length)continue;
    const candidate=boxes.filter(c=>!row.items.some(n=>c.x===n.x&&c.y===n.y&&c.w===n.w&&c.h===n.h));
    for(const n of notes){
      Object.assign(n,marks(candidate,n,notes,row,H));
      if(n.margin<.045||n.score>.18)ambiguous++;
    }
    const musicSpan=(c)=>c.cx>=notes[0].x+notes[0].w-H*.1&&c.cx<=notes.at(-1).x+notes.at(-1).w+H*2;
    const gaps=candidate.filter(c=>!c.used&&musicSpan(c)&&
      (c.w/c.h>=4&&c.w>=H*.3&&c.w<=H*1.1&&Math.abs(c.cy-(row.base-H*.46))<=H*.24||
       c.h/c.w>=5&&c.h>=H*.68&&c.h<=H*1.6&&Math.abs(c.cy-(row.base-H*.46))<=H*.38))
      .filter(c=>!notes.some(n=>c.cx>=n.x&&c.cx<=n.x+n.w));
    const tokenized=notes.map(n=>({...n,token:String(n.digit)+(n.octave>0?"'".repeat(n.octave):','.repeat(-n.octave))+'/'.repeat(n.beams)+'.'.repeat(n.dots)}));
    for(const c of gaps)tokenized.push({...c,kind:c.w>c.h?'extend':'bar',token:c.w>c.h?'-':'|'});
    rejected+=aside.length;
    rows.push(tokenized.sort((a,b)=>a.cx-b.cx));
  }
  if(!rows.length)throw new Error('没有找到足够清楚的数字音符。请裁切横向单声部印刷简谱，或手动录入。');
  const warnings=['仅识别清晰印刷单声部：请核对调号、速度、升降号、连音、反复、分组减时线与歌词。上传图片不离开当前浏览器。'];
  if(rejected||ambiguous)warnings.push('部分字符未录入或识别不确定；请对照原图逐行校对。');
  return {rows, warnings, text:rows.map(row=>row.map(x=>x.token).join(' ')).join('\n'), ambiguous, rejected};
}
async function recognizeJianpuImage(file){
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('请选择 PNG、JPG 或 WebP 简谱图。');
  if(file.size>16*1024*1024)throw new Error('图片超过 16 MB，请裁切简谱主体后重试。');
  let image,url;
  try {
    if(typeof createImageBitmap==='function')image=await createImageBitmap(file);
    else {
      url=URL.createObjectURL(file);image=new Image(); image.src=url;await image.decode();
    }
    const side=Math.max(image.width,image.height), ratio=Math.min(1,2000/side);
    const w=Math.ceil(image.width*ratio),h=Math.ceil(image.height*ratio);
    const ctx=canvas(w,h).getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h);ctx.drawImage(image,0,0,w,h);
    return recognizeJianpuPixels(ctx.getImageData(0,0,w,h));
  }finally{image?.close?.();if(url)URL.revokeObjectURL(url);}
}


return { recognizeJianpuImage };
})();
export { recognizeJianpuImage };
