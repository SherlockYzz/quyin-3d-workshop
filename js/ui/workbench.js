import {unpackNotes,packNotes,reviewNotes,phraseNotes,replacePhrase,audioExcerpt,sameKeyCollision} from '../midi/score-edit.js';
import {saveUserLibraryItem,transcribeAudioFile} from '../midi/audio-transcriber.js';
import {midiToName} from '../constants.js';
import {collection} from './collection.js';
import {concert,coach,configureConcert} from './concert.js';

export function initWorkbench(ctx) {
  const {$,playback}=ctx, dlg=$('qyPanel'),body=$('qyBody');
  const views={concert,coach,library:collection,edit:editor};
  const names={concert:'演奏设置',coach:'练习记录',library:'我的曲库',edit:'卷帘校谱'};
  let dispose,guard,view;
  function close(){
    if(guard && !guard()) return;
    dlg.close();
  }
  function show(which) {
    if(dlg.open && (which===view || (guard && !guard()))) return;
    dispose?.(); guard=null;
    view=which;
    $('qyHeading').textContent=names[which];
    for(const btn of dlg.querySelectorAll('[data-qy]')) btn.setAttribute('aria-pressed',btn.dataset.qy===which);
    body.replaceChildren();
    body.scrollTop=0;
    if(!dlg.open) dlg.showModal();
    const notice=t=>{if(view===which && dlg.open) $('qyStatus').textContent=t;};
    notice('');
    dispose=views[which]({...ctx,show,body,close,notice,setGuard:f=>guard=f});
  }
  dlg.oncancel=e=>{ e.preventDefault();close(); };
  dlg.onclose=()=>{if(dlg.open)return;dispose?.();guard=dispose=view=null; body.replaceChildren();};
  $('qyClose').onclick=close;
  for(const btn of dlg.querySelectorAll('[data-qy]')) btn.onclick=()=>show(btn.dataset.qy);
  for(const [id,which] of Object.entries({qyDesk:'concert',qyEdit:'edit',qyCoach:'coach',qyLibrary:'library'}))
    $(id).onclick=()=>show(which);
  configureConcert(ctx);
  return ()=>dispose?.();
}

function editor({$,body,notice,close,setGuard,playback:pb,audio,panel,source,currentInst}) {
  if(!pb.rawEvents.length) {
    body.innerHTML='<h3>载入一首作品开始校谱</h3><p>可从曲库播放曲目，或导入音频和 MIDI。校谱完成后会另存新版本。</p><button class="gold">选择文件</button>';
    body.querySelector('button').onclick=()=>{close();$('midiFileInput').click();};
    return;
  }
  const stopped=pb.playheadMs;
  if(pb.isPlaying) {pb.pause();pb.seek(stopped);}
  const original=pb.rawEvents, meta=pb.sourceMeta||{}, title=pb.title||'未命名作品', id=pb.activeKey;
  const inst=currentInst(), tracks=(pb.tracksMeta?.length?pb.tracksMeta:pb.tracks).map(t=>({...t,index:t.index??t.track??0}));
  let notes=unpackNotes(original),flags,selected,drag,dirty=false,request,closed=false;
  const recent=source(), parent=panel.getAudioUserLibraryItems().find(x=>x.id===id);
  let file=meta.originalFile || (recent && (recent.id===id && id || recent.meta===meta)?recent.file:null);
  const undo=[],redo=[],baselineNotes=notes;
  const offset=meta.sourceOffset||0;
  // Playback includes pedal/reverb tails. They are not extra source audio.
  const sourceLength=meta.sourceEnd>offset ? meta.sourceEnd-offset
    : meta.songMode && meta.durationSec>0 ? meta.durationSec : 0;
  const lastEvent=notes.reduce((m,n)=>Math.max(m,n.end/1000),0);
  const duration=Math.max(.3,lastEvent,sourceLength || pb.durationMs/1000);
  let url,player,playing,baseSeconds=0,startTime=0,frame,tick,reviewCursor=0;
  const time=()=>playing==='ref' ? player.currentTime-offset : playing ? baseSeconds+(performance.now()-startTime)/1000 : baseSeconds;
  body.innerHTML='<div class="qy-row"><strong id="edTitle"></strong><select id="edTrack" aria-label="编辑音轨"></select>'+
    '<button id="edSolo" aria-pressed="false">独奏本轨</button><button id="edUndo">撤销</button><button id="edRedo">重做</button><button id="edSave" class="gold">另存新版本</button></div>'+
    '<div class="qy-row"><label>起点 s <input id="edA" type="number" min="0" step=".1"></label><label>终点 s <input id="edB" type="number" min="0" step=".1"></label>'+
    '<button id="edPrev">上一段</button><button id="edNext">下一段</button><button id="edListen">试听谱面</button><button id="edRef">切到原曲</button><button id="edStop">停止</button>'+
    '<button id="edReview">检查提示</button></div>'+
    '<canvas id="edGrid" height="340" aria-label="钢琴卷帘，横向为时间，纵向为音高"></canvas>'+
    '<div class="qy-row"><label>音高 <input id="edPitch" type="number" min="0" max="127"></label><label>起音 ms <input id="edOn" type="number" min="0"></label>'+
    '<label>时长 ms <input id="edLen" type="number" min="25"></label><label>力度 <input id="edVel" type="number" min="1" max="127"></label>'+
    '<button id="edApply">应用</button><button id="edAdd">加音</button><button id="edDel">删音</button></div>'+
    '<div class="qy-row"><button id="edLink">关联原曲</button><input id="edFile" type="file" accept="audio/*" hidden>'+
    '<select id="edPreset" aria-label="重识别精度"><option value="balanced">均衡</option><option value="detailed">精细</option><option value="clean">保守</option></select>'+
    '<button id="edRetry">重新识别本段本轨</button><span class="qy-hint">拖动改音高与起点，拖右端改时长。橙色提示短弱音或大跳。</span></div>';
  $('edTitle').textContent=title;
  for(const n of notes) if(!tracks.some(t=>t.index===n.track)) tracks.push({index:n.track,name:'音轨 '+(n.track+1),isDrum:n.event.isDrum});
  const sel=$('edTrack'),canvas=$('edGrid'),g=canvas.getContext('2d');
  for(const t of tracks) if(notes.some(n=>n.track===t.index)) sel.add(new Option(t.name||'音轨 '+(t.index+1),t.index));
  const track=()=>Number(sel.value);
  const current=()=>tracks.find(t=>t.index===track());
  const inTrack=n=>n.track===track();
  const a=()=>Number($('edA').value);
  const b=()=>Number($('edB').value);
  function range(lo,hi){
    lo=Math.max(0,Math.min(duration-.3,lo));
    $('edA').value=lo.toFixed(3);
    $('edB').value=Math.min(duration,Math.max(lo+.3,hi)).toFixed(3);
  }
  range(Math.floor(stopped/12000)*12,Math.floor(stopped/12000)*12+12);
  let rects=[],scale=1,row=10,top=84;
  function paint() {
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w || !h) return;
    const dpr=Math.min(devicePixelRatio,2);
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)) {
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    }
    g.setTransform(dpr,0,0,dpr,0,0);
    const left=a(),right=b();
    scale=(w-54)/Math.max(.1,right-left);
    const visible=notes.filter(n=>inTrack(n)&&n.end>left*1000&&n.start<right*1000);
    if(!drag) {
      const low=Math.max(0,visible.reduce((m,n)=>Math.min(m,n.midi),60)-3);
      top=Math.min(127,visible.reduce((m,n)=>Math.max(m,n.midi),72)+3);
      row=(h-23)/(top-low+1);
    }
    g.fillStyle='#101923';g.fillRect(0,0,w,h);
    g.font='11px system-ui';g.textBaseline='middle';
    for(let i=top;i>=0 && (top-i)*row<h-23;i--) {
      const y=23+(top-i)*row;
      g.fillStyle=[1,3,6,8,10].includes(i%12)?'#14212c':'#1d2c38';g.fillRect(0,y,w,row-.5);
      if(i%12===0 || row>=13){g.fillStyle='#bbc6cc';g.fillText(midiToName(i),6,y+row/2);}
    }
    const step=Math.max(1,Math.ceil(60/scale));
    for(let s=Math.ceil(left);s<right;s+=step) {
      const x=50+(s-left)*scale;
      g.fillStyle='#98a8b4';g.fillText(s+'s',x,12);g.fillStyle='#ffffff18';g.fillRect(x,23,1,h);
    }
    rects=[];
    for(const n of visible) {
      const x=50+(n.start/1000-left)*scale, y=23+(top-n.midi)*row;
      const end=x+Math.max(4,(n.end-n.start)*scale/1000);
      g.fillStyle=n===selected?'#ffe3a4':flags.has(n)?'#e69a6d':'#72ccbd';
      g.fillRect(Math.max(50,x),y+1,end-Math.max(50,x),Math.max(2,row-2));
      g.fillStyle='#ffffff88';g.fillRect(end-2,y+1,2,row-2);
      rects.push({n,x,y,end});
    }
    if(playing){g.fillStyle='#ffdf97';g.fillRect(50+(time()-left)*scale,0,2,h);}
  }
  function stop(){
    clearInterval(tick);cancelAnimationFrame(frame);
    player?.pause();playing=null;
    for(const t of tracks) audio.releaseTrackVoices('preview/'+t.index);
    if(!closed) paint();
  }
  function update(){
    if(selected && (!inTrack(selected) || selected.end<=a()*1000 || selected.start>=b()*1000)) selected=null;
    flags=reviewNotes(notes);
    $('edUndo').disabled=!undo.length;
    $('edRedo').disabled=!redo.length;
    $('edRef').disabled=$('edRetry').disabled=!file;
    $('edReview').textContent='复核 '+notes.filter(n=>inTrack(n)&&flags.has(n)).length+' 音';
    for(const s of ['Apply','Del','On','Len','Pitch','Vel']) $('ed'+s).disabled=!selected;
    if(!selected) for(const s of ['On','Len','Pitch','Vel']) $('ed'+s).value='';
    if(selected){
      $('edPitch').value=selected.midi;$('edOn').value=Math.round(selected.start);
      $('edLen').value=Math.round(selected.end-selected.start);$('edVel').value=Math.round(selected.vel*127);
    }
    paint();
    notice((file?'已关联原曲':'可关联原曲进行对照')+' · '+notes.length+' 音'+(dirty?' · 尚未另存':'')+
      (selected?' · '+midiToName(selected.midi)+' '+(flags.get(selected)||''):''));
  }
  function commit(next,n=null){
    stop();
    if(n && sameKeyCollision(next,n)){update();notice('同轨同音高出现重叠，请调整位置');return;}
    undo.push(notes);if(undo.length>45) undo.shift();
    redo.length=0;notes=next;selected=n;dirty=true;update();
  }
  function history(from,to) {
    if(!from.length)return;
    stop();to.push(notes);notes=from.pop();dirty=notes!==baselineNotes;selected=null;update();
  }
  $('edUndo').onclick=()=>history(undo,redo);
  $('edRedo').onclick=()=>history(redo,undo);
  sel.onchange=()=>{stop();reviewCursor=0;selected=null;update();};
  for(const id of ['edA','edB']) $(id).onchange=()=>{stop();range(a(),b());update();};
  $('edNext').onclick=()=>{stop();if(b()<duration-.001)range(b(),2*b()-a());update();};
  $('edPrev').onclick=()=>{stop();range(2*a()-b(),a() || b());update();};
  $('edReview').onclick=()=>{
    const list=notes.filter(n=>inTrack(n)&&flags.has(n)).sort((x,y)=>x.start-y.start);
    if(!list.length)return;
    stop();selected=list[reviewCursor++%list.length];
    range(selected.start/1000-2,selected.start/1000+5);update();
  };
  $('edSolo').onclick=e=>{
    e.target.setAttribute('aria-pressed',e.target.getAttribute('aria-pressed')!=='true');
    if(playing==='score') listen('score',time());
  };
  function insert(start,midi) {
    const n={track:track(),midi,start,end:start+200,vel:.75};
    commit([...notes,n],n);
  }
  $('edAdd').onclick=()=>insert(Math.round(a()*1000),current()?.isDrum?36:60);
  $('edDel').onclick=()=>{if(selected)commit(notes.filter(n=>n!==selected));};
  $('edApply').onclick=()=>{
    const [midi,start,len,v]=['Pitch','On','Len','Vel'].map(s=>Math.round($('ed'+s).valueAsNumber));
    if(![midi,start,len,v].every(Number.isFinite) || midi<0 || midi>127 || start<0 || start>=duration*1000 || len<25 || len>60000 || v<1 || v>127) return notice('请检查音高、起点、时长和力度');
    const n={...selected,midi,start,end:start+len,vel:v/127};
    commit(notes.map(p=>p===selected?n:p),n);
  };
  canvas.onpointerdown=e=>{
    stop();
    const x=e.offsetX,y=e.offsetY;
    const hit=rects.findLast(r=>x>=r.x && x<=r.end && y>=r.y && y<r.y+row);
    if(!hit) {
      if(x>=50&&x<canvas.clientWidth-4&&y>=23) insert(Math.round(1000*(a()+(x-50)/scale)),Math.max(0,top-Math.floor((y-23)/row)));
      return;
    }
    selected=hit.n;
    drag={x,y,resize:x>hit.end-Math.min(8,(hit.end-hit.x)*.35),base:notes,old:selected};
    canvas.setPointerCapture(e.pointerId);update();
  };
  canvas.onpointermove=e=>{
    if(!drag)return;
    const d=drag, n={...d.old}, dt=Math.round(1000*(e.offsetX-d.x)/scale);
    if(d.resize)n.end=Math.min(n.start+60000,Math.max(n.start+25,n.end+dt));
    else {
      n.start=Math.max(0,Math.min(Math.ceil(duration*1000)-1,n.start+dt)); n.end+=n.start-d.old.start;
      n.midi=Math.max(0,Math.min(127,n.midi-Math.round((e.offsetY-d.y)/row)));
    }
    selected=n;notes=d.base.map(p=>p===d.old?n:p);paint();
  };
  canvas.onpointercancel=()=>{if(drag){notes=drag.base;selected=drag.old;drag=null;update();}};
  canvas.onpointerup=()=>{
    if(!drag)return;
    const next=notes,n=selected;notes=drag.base;selected=drag.old;drag=null;
    if(n.start!==selected.start||n.end!==selected.end||n.midi!==selected.midi)commit(next,n);
    else update();
  };
  function listen(mode, pos=playing && playing!==mode?time():a()) {
    stop();audio.unlock();baseSeconds=Math.max(a(),Math.min(b(),pos));
    playing=mode;startTime=performance.now();
    if(mode==='ref'){
      if(!url) {url=URL.createObjectURL(file);player=new Audio(url);}
      player.volume=audio.isMuted?0:Math.min(1,audio.masterVolume*.65);
      player.currentTime=baseSeconds+offset;
      player.play().catch(()=>{if(!closed && playing==='ref'){stop();notice('原曲播放失败，请重新关联文件');}});
    } else {
      const solo=$('edSolo').getAttribute('aria-pressed')==='true',queue=[];
      for(const n of notes) if((!solo || inTrack(n))&&n.end>baseSeconds*1000 && n.start<b()*1000) {
        const t=tracks.find(t=>t.index===n.track);
        const opts={trackKey:'preview/'+n.track,instOverride:t?.isDrum?'drums':inst,bend:n.event?.bend};
        queue.push({at:n.start,n,opts,on:true},{at:n.end,n,opts,on:false});
      }
      queue.sort((x,y)=>x.at-y.at || Number(x.on)-Number(y.on));
      let i=0;
      const run=()=>{
        const now=time()*1000;
        while(i<queue.length && queue[i].at<=now+45) {
          const {n,opts,on,at}=queue[i++];
          opts.when=(audio.audioCtx?.currentTime||0)+Math.max(0,(at-now)/1000);
          if(on)audio.playNote(n.midi,n.vel,{...opts});else audio.releaseNote(n.midi,{...opts});
        }
      };
      run();tick=setInterval(run,20);
    }
    function loop(){
      if(time()>=b() || (playing==='ref'&&player.ended))return stop();
      paint();frame=requestAnimationFrame(loop);
    }
    loop();
  }
  $('edRef').onclick=()=>listen('ref');$('edListen').onclick=()=>listen('score');$('edStop').onclick=stop;
  $('edLink').onclick=()=>$('edFile').click();
  $('edFile').onchange=e=>{
    const f=e.target.files[0];e.target.value='';if(!f)return;
    if(meta.originalName && (f.name!==meta.originalName || f.size!==meta.originalSize) &&
       !confirm('文件与导入时的名称或大小不同，仍使用它作为对照？'))return;
    request?.abort();stop();if(url)URL.revokeObjectURL(url);url=null;player=null;file=f;update();
  };
  $('edPreset').value=meta.preset||'balanced';
  $('edRetry').onclick=async()=>{
    if(request){request.abort();return;}
    stop();
    const run=request=new AbortController(),lo=a(),hi=b(),t=current(),initial=notes,sourceFile=file;
    $('edRetry').textContent='取消识别';
    try {
      const end=sourceLength?Math.min(hi,sourceLength):hi;
      if(end-lo<.299999) throw Error('请在原曲范围内选择至少 0.3 秒');
      const clip=await audioExcerpt(file,offset+lo,offset+end,run.signal);
      const songMode=meta.songMode||'full';
      const parsed=await transcribeAudioFile(clip,{songMode,targetInst:meta.targetInst||inst,
        engine:meta.engine||'auto',
        includeDrums:!!t.isDrum,preset:$('edPreset').value,signal:run.signal,
        onProgress:p=>notice(p.text+' '+Math.round(p.percent)+'%')});
      if(closed||run.signal.aborted)return;
      if(sourceFile!==file || initial!==notes || current()!==t || a()!==lo || b()!==hi) throw Error('编辑状态已变化，请重新识别');
      const shift=parsed.meta.leadOffsetMs||0;
      const incoming=phraseNotes(parsed,t,songMode,tracks.length===1).map(n=>({
        ...n,event:n.event?.bend?{bend:n.event.bend}:undefined,start:n.start+shift,end:n.end+shift}));
      if(!incoming.length) throw Error('没有找到对应声部，保留原谱');
      commit(replacePhrase(notes,incoming,lo*1000,end*1000,t.index));
      notice('已更新本段本轨，可撤销。其他声部和原唱保持不变');
    }catch(e){if(!closed)notice(run.signal.aborted?'已取消':e.message);}
    finally{request=null;if(!closed)$('edRetry').textContent='重新识别本段本轨';}
  };
  $('edSave').onclick=async()=>{
    if(request || !notes.length) return notice('请先完成识别并保留至少一个音符');
    stop();
    const data=packNotes(notes,original,tracks);
    const nextTracks=tracks.map(t=>({...t,noteCount:notes.filter(n=>n.track===t.index).length})).filter(t=>t.noteCount);
    const editedMidi=meta.editedMidi||!meta.songMode && !meta.engineLabel;
    const newMeta={...meta,tracks:nextTracks,editedMidi,version:'10.0',parentId:id,
      includeDrums:nextTracks.some(t=>t.isDrum),source:editedMidi?'midi':'audio_transcribe'};
    const btn=$('edSave');btn.disabled=true;
    const baseline=notes;
    const saved=await saveUserLibraryItem({title:title.slice(0,60)+' · 修订 '+new Date().toLocaleTimeString(),
      inst,sourceType:'audio',engineLabel:parent?.engineLabel||'卷帘校谱',meta:newMeta,events:data,tracks:nextTracks});
    btn.disabled=false;
    if(!saved)return notice('无法保存，请检查站点存储空间');
    await panel.refreshUserLibrary();
    if(closed || baseline!==notes)return;
    dirty=false;close();await panel.playUserLibraryRecord(saved,{autoPlay:false});
  };
  const protect=e=>{if(dirty){e.preventDefault();e.returnValue='';}};
  window.addEventListener('beforeunload',protect);
  setGuard(()=>!dirty || confirm('放弃本次未另存的改动？'));
  const observer=new ResizeObserver(paint);observer.observe(canvas);
  update();
  return ()=>{closed=true;window.removeEventListener('beforeunload',protect);request?.abort();observer.disconnect();stop();if(url)URL.revokeObjectURL(url);};
}
