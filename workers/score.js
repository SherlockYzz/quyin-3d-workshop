// Offline OCR for clean, horizontal, printed single-melody numbered scores.
const TW=16, TH=24;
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
// Two dense layers trained on printed digits and non-musical characters.
// The last input preserves glyph proportions after the 16 by 24 resize.
function classify({bits,aspect}, weights) {
  const hidden = new Float32Array(48);
  let offset = 0;
  for (let i=0; i<=bits.length; i++) {
    const x = i===bits.length ? aspect*3 : bits[i];
    for (let j=0; j<48; j++) hidden[j] += x*weights[offset++];
  }
  for (let j=0; j<48; j++) hidden[j] = Math.max(0,hidden[j]+weights[offset++]);
  const scores = new Float32Array(11);
  for (const val of hidden) for (let j=0; j<11; j++) scores[j] += val*weights[offset++];
  for (let j=0; j<11; j++) scores[j] += weights[offset++];
  const best = Math.max(...scores);
  const confidence = 1 / scores.reduce((sum,x)=>sum+Math.exp(x-best),0);
  return {digit:scores.indexOf(best), confidence};
}
function median(a){const b=[...a].sort((a,b)=>a-b);return b[Math.floor(b.length/2)];}
// Recover long horizontal and vertical rules touching at a barline.
function splitRules(box,mask,width,H) {
  if (box.w < H*1.4 || box.h < H*.65 || box.h > H*2) return [box];
  const out=[];
  for (const vertical of [true,false]) {
    const span = vertical ? box.h : box.w;
    const across = vertical ? box.w : box.h;
    let start = -1;
    for (let i=0; i<=across; i++) {
      let ink=0;
      if (i<across) for (let j=0; j<span; j++) {
        ink+=mask[(box.y+(vertical?j:i))*width+box.x+(vertical?i:j)];
      }
      if (ink >= span*.85) {
        if (start<0) start=i;
      } else if (start>=0) {
        const x=box.x+(vertical?start:0), y=box.y+(vertical?0:start);
        const w=vertical?i-start:span, h=vertical?span:i-start;
        out.push({x,y,w,h,cx:x+(w-1)/2,cy:y+(h-1)/2});
        start=-1;
      }
    }
  }
  return out.length>=2 ? out : [box];
}
function marks(candidates,n,notes,row,H){
  const next=notes[notes.indexOf(n)+1], prev=notes[notes.indexOf(n)-1];
  const left=prev?(prev.cx+n.cx)/2:n.x-H*.25;
  const right=next?(next.cx+n.cx)/2:n.x+n.w+H*.5;
  const slot=candidates.filter(c=>c.cx>=left && c.cx<right);
  const small=c=>c.w<=H*.25&&c.h<=H*.24&&c.w/c.h>.43&&c.w/c.h<2.3;
  const nearX=c=>Math.abs(c.cx-n.cx)<=Math.max(n.w*.42,H*.13);
  const top=slot.filter(c=>small(c)&&nearX(c)&&c.cy<n.y-H*.035&&c.cy>n.y-H*.66);
  const bottom=slot.filter(c=>small(c)&&nearX(c)&&c.cy>row.base&&c.cy<row.base+H*.64);
  // A beam can span several notes. Test its complete horizontal extent.
  const lines=candidates.filter(c=>c.w>=H*.28&&c.h<=H*.18&&c.w/c.h>=3&&
    c.x<=n.cx+H*.08&&c.x+c.w>=n.cx-H*.08&&c.cy>row.base-H*.05&&c.cy<row.base+H*.55);
  // When underlines are present, only dots below the last underline are octave dots.
  const lowerDots=lines.length?bottom.filter(d=>d.cy>Math.max(...lines.map(l=>l.cy))+H*.06):bottom;
  const octave=n.digit===0?0:Math.max(-2,Math.min(2,top.length-lowerDots.length));
  const dot=slot.find(c=>small(c)&&c.cx>=n.x+n.w+H*.005&&c.cx<=n.x+n.w+H*.37&&
    c.cy>row.base-H*.52&&c.cy<row.base+H*.045);
  const beams=Math.min(3,lines.length);
  for(const c of [...top,...lowerDots,...lines,...(dot?[dot]:[])])c.used=true;
  return {octave,beams,dots:dot?1:0};
}
export function recognizeJianpuPixels(imageData, weights){
  const {width:w,height:h}=imageData;
  if(w<20||h<12||w*h>5000000)throw new Error('图片尺寸不适合识谱，请上传或裁切清晰的简谱。');
  const mask=maskOf(imageData), boxes=components(mask,w,h);
  const options=boxes.filter(b=>b.h>=7&&b.h<=Math.min(h*.95,320)&&b.w/b.h>=.14&&b.w/b.h<=1.08&&b.n/(b.w*b.h)>=.11);
  if(options.length>3500) throw new Error('谱面杂点太多，请裁切或换一张清晰的图片。');
  if(weights.length !== 19067) throw new Error('数字模型文件不完整，请联网重试。');
  const hits=[];
  for(const b of options){
    const weight=classify(sample(mask,w,b),weights);
    if(weight.digit !== 10) hits.push({...b,...weight});
  }
  const ordered=hits.sort((a,b)=>(a.y+a.h)-(b.y+b.h));
  const groups=[];
  for(const hit of ordered){
    const base=hit.y+hit.h;
    const found=groups.find(r=>Math.abs(hit.cy-(r.base-r.H/2))<=Math.max(2,r.H*.41)&&hit.h/r.H>.61&&hit.h/r.H<1.64);
    if(found){found.items.push(hit);found.base=median(found.items.map(x=>x.y+x.h));found.H=median(found.items.map(x=>x.h));}
    else groups.push({base,H:hit.h,items:[hit]});
  }
  const rows=[];
  let rejected=0, ambiguous=0;
  for(const row of groups.sort((a,b)=>a.base-b.base)){
    const H=row.H;
    const notes=row.items.filter(x=>x.digit<=7&&x.confidence>=.63&&Math.abs(x.h-H)<Math.max(3,H*.46)).sort((a,b)=>a.x-b.x);
    // A printed tempo number or 4/4 is not a note row. A crop needs ≥ 3 recognizable notes in a row.
    if(notes.length<3) {
      if (notes.length && row.items.length>=2 && H>=12) rejected+=notes.length;
      continue;
    }
    const aside=row.items.filter(x=>x.digit>=8||x.confidence<.63);
    if(aside.length>notes.length)continue;
    const candidate=boxes.filter(c=>c.cy>row.base-H*1.8 && c.cy<row.base+H*.7 &&
      !row.items.some(n=>c.x===n.x&&c.y===n.y&&c.w===n.w&&c.h===n.h))
      .flatMap(c=>splitRules(c,mask,w,H));
    for(const n of notes){
      Object.assign(n,marks(candidate,n,notes,row,H));
      if(n.confidence<.94)ambiguous++;
    }
    const musicSpan=(c)=>c.cx>=notes[0].x+notes[0].w-H*.1&&c.cx<=notes.at(-1).x+notes.at(-1).w+H*2;
    const gaps=candidate.filter(c=>!c.used&&musicSpan(c)&&
      (c.w/c.h>=4&&c.w>=H*.3&&c.w<=H*1.1&&Math.abs(c.cy-(row.base-H*.46))<=H*.24||
       c.h/c.w>=5&&c.h>=H*.68&&c.h<=H*1.95&&Math.abs(c.cy-(row.base-H*.46))<=H*.38))
      .filter(c=>!notes.some(n=>c.cx>=n.x&&c.cx<=n.x+n.w));
    const tokenized=notes.map(n=>({...n,token:String(n.digit)+(n.octave>0?"'".repeat(n.octave):','.repeat(-n.octave))+'/'.repeat(n.beams)+'.'.repeat(n.dots)}));
    for(const c of gaps)tokenized.push({...c,kind:c.w>c.h?'extend':'bar',token:c.w>c.h?'-':'|'});
    rejected+=aside.length;
    rows.push(tokenized.sort((a,b)=>a.cx-b.cx));
  }
  if(!rows.length)throw new Error('没有找到足够清楚的数字音符。请裁切横向单声部印刷简谱，或手动录入。');
  const warnings=[];
  if(rejected||ambiguous)warnings.push('部分字符未录入或识别不确定，请对照原图校对。');
  return {kind:'简谱', warnings, text:rows.map(row=>row.map(x=>x.token).join(' ')).join('\n'), ambiguous, rejected};
}

const scoreAssets = new URL('../vendor/score/', import.meta.url);
async function asset(name) {
  const response = await fetch(new URL(name, scoreAssets));
  if (!response.ok) throw new Error('识谱模型加载失败，请联网重试。');
  return response;
}

// Humdrum kern already encodes the sounding accidental on each pitched token.
// Emit fixed-do C notation, so shifting the editor key transposes exactly once.
export function staffToJianpu(lines) {
  const output = [], warnings = new Set();
  let tie = null, beatsPerBar = 4, count = 0;
  for (const elements of lines) {
    const row = [];
    for (const el of elements) {
      if (el.kind === 'attribute') {
        if (el.time) {
          const beats = el.time.num*4/el.time.den;
          if (Number.isInteger(beats) && beats >= 2 && beats <= 8) beatsPerBar = beats;
          else warnings.add('请核对拍号。');
        }
        continue;
      }
      if (el.kind === 'barline') { if (row.length && row.at(-1)!=='|') row.push('|'); continue; }
      if (!['note','rest'].includes(el.kind)) { warnings.add('有符号未能识别。'); continue; }
      if (el.confidence < .78) warnings.add('有音符需要核对。');
      let token = '0';
      if (el.pitch) {
        const { step, alter, octave } = el.pitch;
        token = (alter<0?'b':'#').repeat(Math.abs(alter)) + ('CDEFGAB'.indexOf(step)+1)
          + (octave<4?',':"'").repeat(Math.abs(octave-4));
        count++;
      }
      const beats = el.duration.divisions/48;
      if (tie && tie.token===token && ['continue','stop'].includes(el.tie)) {
        tie.beats += beats;
      } else {
        if (tie || ['stop','continue'].includes(el.tie)) warnings.add('请核对跨小节延音。');
        tie = {token,beats};
        row.push(tie);
      }
      if (!['start','continue'].includes(el.tie)) tie = null;
    }
    output.push(row);
  }
  if (!count) throw new Error('未读到五线谱音符，请保留谱号，裁出清晰、水平的一行重试。');
  if (tie) warnings.add('末尾有未结束的延音。');
  function format(n) {
    if (typeof n === 'string') return n;
    const suffix = {1:'',1.5:'.',.75:'/.',.5:'/',.375:'//.',.25:'//',.125:'///'}[n.beats];
    if (suffix != null) return n.token+suffix;
    if (Number.isInteger(n.beats)) return n.token+' -'.repeat(n.beats-1);
    return n.token+':'+Number(n.beats.toFixed(6));
  }
  return {kind:'五线谱', text:output.map(row=>row.map(format).join(' ')).join('\n'),
    beatsPerBar, warnings:[...warnings]};
}

async function readStaff(inputs) {
  self.postMessage({progress:'正在加载五线谱识别模型与运行库…'});
  const runtime = new URL('../vendor/vocals/', import.meta.url);
  const [ort, decoder, weights, vocabulary] = await Promise.all([
    import('../vendor/vocals/ort.webgpu.bundle.min.mjs'),
    import('../vendor/score/omr-decode.js'),
    asset('omr-line.fp32.onnx').then(r=>r.arrayBuffer()),
    asset('vocab.json').then(r=>r.json())
  ]);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = runtime.href;
  const tokens = decoder.i2wFromVocab(vocabulary.tokens);
  const session = await ort.InferenceSession.create(new Uint8Array(weights), {executionProviders:['wasm']});
  const lines = [];
  try {
    for (const {box,data,height,width,truncated} of inputs) {
      if (truncated) throw new Error('谱行过长，请分段裁切后识别。');
      self.postMessage({progress:'正在读取五线谱第 '+(lines.length+1)+' / '+inputs.length+' 行…'});
      const input = new ort.Tensor('float32',data,[1,1,height,width]);
      const {logits} = await session.run({input});
      const events = decoder.decodeLine(logits.data, logits.dims[1], logits.dims[2], tokens);
      lines.push(decoder.lineFragment(events, {page:0,system:box.system,staffIndex:box.voice,
        lineSpacingPx:box.lineSpacing, normSpacing:10,bbox:[box.x,box.y,box.w,box.h]}));
      input.dispose();
      logits.dispose();
    }
  } finally { await session.release(); }
  const result = staffToJianpu(lines);
  if (inputs.some(i=>i.box.lineSpacing<5) || lines.some(line=>!line.some(e=>e.pitch))) {
    result.warnings.push('部分谱行较模糊或缺少音符。');
  }
  return result;
}

async function recognize({pixels,format}) {
  if (format !== 'digits') {
    const {detect,preprocessPage} = await import('../vendor/score/omr-preprocess.js');
    const {data,width,height} = pixels;
    const gray = new Float32Array(width*height);
    for(let i=0;i<gray.length;i++) gray[i]=(data[4*i]+2*data[4*i+1]+data[4*i+2])/1020;
    const {boxes} = detect(gray,width,height);
    if (boxes.length && boxes.some(b=>b.w/b.lineSpacing>=12)) {
      const primary = boxes.filter(b=>!b.voice);
      if (primary.length>32 || boxes.some(b=>b.lineSpacing<2 || b.w/b.lineSpacing>350))
        throw new Error('谱行太密或太长，请裁切单行五线谱后重试。');
      const {inputs} = preprocessPage(gray,width,height,{maxWidth:3500});
      const result = await readStaff(inputs.filter(i=>!i.box.voice));
      if (primary.length<boxes.length) result.warnings.push('检测到多个声部，仅读取每组最上方的旋律谱表。');
      return result;
    }
    if (format === 'staff') throw new Error('找不到五条平行谱线，请上传清晰、水平的印刷五线谱。');
  }
  const weights = new Float32Array(await (await asset('digits.bin')).arrayBuffer());
  return recognizeJianpuPixels(pixels,weights);
}

if (typeof self !== 'undefined') self.onmessage = async ({data}) => {
  try { self.postMessage({result:await recognize(data)}); }
  catch (error) { self.postMessage({error:error.message || '图片识谱失败'}); }
};
