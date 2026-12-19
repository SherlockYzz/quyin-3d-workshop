import { getUserMidi,saveUserMidi } from '../midi/user-midi-store.js';
import { getUserLibraryItem,saveUserLibraryItem } from '../midi/audio-transcriber.js';
import { parseMidiFile } from '../midi/smf-parser.js';
import { hasInstrument } from '../instruments/registry.js';

const key='quyin.collections.10';
function getTags(){
  try { return new Map(JSON.parse(localStorage.getItem(key)||'[]')); } catch { return new Map(); }
}

// A small JSON index followed by raw, individually addressable audio and MIDI.
// Keep blobs binary so saving long performances does not build base64 strings.
export function packLibrary(entries) {
  const parts=[], offsets=new Map();
  let pos=0;
  const header=JSON.stringify({format:'QuYin/10',entries},(name,v)=>{
    if(!(v instanceof Blob || v instanceof ArrayBuffer)) return v;
    if(offsets.has(v)) return offsets.get(v);
    const info={offset:pos,bytes:v.size??v.byteLength,type:v.type||''};
    parts.push(v);
    offsets.set(v,info);
    pos+=info.bytes;
    return info;
  });
  const index=new TextEncoder().encode(header);
  const size=new DataView(new ArrayBuffer(4));
  size.setUint32(0,index.length,true);
  return new Blob([size.buffer,index,...parts],{type:'application/octet-stream'});
}

export async function unpackLibrary(file) {
  const invalid=()=>{throw Error('备份损坏或版本不符');};
  if(file.size<8) invalid();
  const n=new DataView(await file.slice(0,4).arrayBuffer()).getUint32(0,true);
  if(n>file.size-4 || n>256*1024*1024) invalid();
  const header=JSON.parse(await file.slice(4,n+4).text());
  if (header.format!=='QuYin/10' || !Array.isArray(header.entries)) invalid();
  function part(p) {
    if (!Number.isSafeInteger(p.offset) || !Number.isSafeInteger(p.bytes) || p.offset<0 ||
        p.bytes<=0 || p.offset+p.bytes>file.size-n-4) invalid();
    return file.slice(n+4+p.offset,n+4+p.offset+p.bytes,p.type);
  }
  for(const {kind,record:r} of header.entries) {
    if(!r || typeof r.title!=='string' || typeof r.id!=='string' || !hasInstrument(r.inst)) invalid();
    if(kind==='midi') {
      r.buffer=await part(r.buffer).arrayBuffer();
      if(!parseMidiFile(r.buffer).events.some(e=>e.type==='on')) invalid();
    } else if(kind==='score') {
      if(!Array.isArray(r.events) || !r.events.some(e=>e.type==='on') || !r.meta ||
         !r.events.every(e=>Number.isFinite(e.timeMs) && e.timeMs>=0 && e.timeMs<86400000 &&
          (e.type!=='on' && e.type!=='off' || (Number.isInteger(e.note) && e.note>=0 && e.note<=127)))) invalid();
      if(r.tracks && (!Array.isArray(r.tracks) || !r.tracks.every(t=>typeof t?.name==='string'))) invalid();
      for(const field of ['originalFile','voiceBlob']) if(r.meta[field]) r.meta[field]=part(r.meta[field]);
    } else invalid();
  }
  return header.entries;
}

export function collection({$,panel,body,notice,downloadBlob,close}) {
  body.innerHTML='<div class="qy-row"><input id="libSearch" type="search" placeholder="搜索标题、原文件或文件夹" aria-label="搜索曲库">'+
    '<select id="libFilter" aria-label="筛选曲库"></select><button id="libAll">全选当前列表</button><button id="libExport" class="gold">备份全部</button>'+
    '<button id="libRestore">从备份追加</button><input hidden id="libFile" type="file" accept=".quyin"></div>'+
    '<p class="qy-hint" id="libUsage">备份包含所选曲目的音轨、原唱、已保存的原文件和分组。恢复只追加，不会删除现有作品。</p><div id="libRows"></div>';
  const tags=getTags(),selected=new Set();
  let rows=[],busy=false;
  const items=()=>[
    ...panel.getUserMidis().map(r=>({id:'user:'+r.id,kind:'midi',r})),
    ...panel.getAudioUserLibraryItems().map(r=>({id:r.id,kind:'score',r}))
  ];
  function sync() {
    try {localStorage.setItem(key,JSON.stringify([...tags]));} catch { notice('无法保存分组，浏览器存储受限'); }
  }
  function count() {
    $('libExport').textContent=selected.size?'备份已选 ('+selected.size+')':'备份全部';
  }
  function refreshFolders() {
    const filter=$('libFilter'),old=filter.value;
    const folders=new Set(items().map(x=>tags.get(x.id)?.folder).filter(Boolean));
    filter.replaceChildren(new Option('全部作品',''),new Option('★ 收藏','star'),
      ...[...folders].map(f=>new Option(f,'folder/'+f)));
    filter.value=[...filter.options].some(o=>o.value===old)?old:'';
  }
  function render() {
    refreshFolders();
    const filter=$('libFilter');
    const term=$('libSearch').value.toLowerCase();
    const list=$('libRows');
    list.replaceChildren();
    rows=items().filter(({id,r})=>{
      const info=tags.get(id)||{};
      return (!filter.value || (filter.value==='star'?info.star:filter.value==='folder/'+info.folder)) &&
        [r.title,r.fileName,r.meta?.originalName,info.folder].join(' ').toLowerCase().includes(term);
    });
    for(const {id,r,kind} of rows){
      const info=tags.get(id)||{};
      const row=document.createElement('div');
      row.className='qy-piece';
      row.innerHTML='<input type="checkbox" aria-label="加入备份"><button aria-label="收藏"></button><div><strong></strong><small></small></div><input placeholder="文件夹" aria-label="文件夹" maxlength="32"><button>载入</button>';
      const [check,star,desc,folder,play]=row.children;
      check.checked=selected.has(id);
      check.onchange=()=>{ if(check.checked) selected.add(id); else selected.delete(id); count(); };
      star.textContent=info.star?'★':'☆';
      star.setAttribute('aria-pressed',!!info.star);
      star.onclick=()=>{info.star=!info.star;tags.set(id,info);sync();render();};
      desc.firstChild.textContent=r.title;
      desc.lastChild.textContent=(kind==='midi'?'MIDI':'谱面 · '+r.noteCount+' 音')+
        (r.meta?.originalFile?' · 含原曲':'')+' · '+new Date(r.createdAt||r.savedAt).toLocaleString();
      folder.value=info.folder||'';
      // A blur/change fires before the next click. Replacing the rows here
      // would remove the button that the user is about to activate.
      folder.onchange=()=>{
        folder.value=info.folder=folder.value.trim();
        tags.set(id,info);sync();refreshFolders();
      };
      play.onclick=()=>{close(); panel.playByKey(id,{autoPlay:false}).catch(e=>notice(e.message));};
      list.append(row);
    }
    if(!rows.length) list.textContent='没有匹配的作品。可先拖入 MIDI 或音频。';
    count();
  }
  $('libSearch').oninput=render;
  $('libFilter').onchange=render;
  $('libAll').onclick=()=>{
    const clear=rows.every(x=>selected.has(x.id));
    for(const x of rows) clear?selected.delete(x.id):selected.add(x.id);
    render();
  };
  $('libExport').onclick=async()=>{
    if(busy) return;
    busy=true;
    try {
      const chosen=items().filter(x=>!selected.size || selected.has(x.id));
      if(!chosen.length) throw Error('请先导入作品');
      const entries=[];
      for(const {id,kind,r} of chosen){
        const record=kind==='midi'?await getUserMidi(r.id):await getUserLibraryItem(r.id);
        if(!record) throw Error('读取失败，请刷新曲库再试');
        entries.push({kind,record,tags:tags.get(id)});
      }
      const blob=packLibrary(entries);
      downloadBlob(blob,'穹音曲库-'+Date.now()+'.quyin');
      notice('已生成 '+entries.length+' 首作品的备份，'+(blob.size/1048576).toFixed(2)+' MB');
    } catch(e) { notice(e.message); } finally { busy=false; }
  };
  $('libRestore').onclick=()=>$('libFile').click();
  $('libFile').onchange=async e=>{
    const file=e.target.files[0]; e.target.value='';
    if(!file || busy) return;
    let added=0,skipped=0;
    busy=true;
    try {
      const entries=await unpackLibrary(file);
      const existing=items();
      for(const {kind,record:r,tags:info} of entries){
        let id;
        if(kind==='score') {
          const same=existing.find(x=>x.id===r.id);
          if(same && same.r.createdAt===r.createdAt && same.r.title===r.title &&
            JSON.stringify((await getUserLibraryItem(r.id))?.events)===JSON.stringify(r.events)) { skipped++; continue; }
          const saved=await saveUserLibraryItem({...r,id:same?undefined:r.id});
          if(!saved) throw Error('写入失败，请检查剩余容量');
          id=saved.id;
        } else {
          const saved=await saveUserMidi({...r,restore:true});
          if(!saved.persisted) throw Error('无法写入 MIDI');
          if(saved.updated) {skipped++;continue;}
          id='user:'+saved.record.id;
        }
        if(info) tags.set(id,{star:!!info.star,folder:String(info.folder||'').slice(0,32)});
        added++;
      }
      notice('已追加 '+added+' 首，跳过 '+skipped+' 首重复作品');
    } catch(e) { notice('已追加 '+added+' 首。'+e.message); }
    finally {
      sync();busy=false;
      await Promise.all([panel.refreshUserMidis(),panel.refreshUserLibrary()]);
      if($('libRows')) render();
    }
  };
  render();
  const usage=$('libUsage');
  navigator.storage?.estimate?.().then(({usage:u,quota:q})=>{
    usage.textContent+='　站点用量 '+(u/1048576).toFixed(1)+' / '+(q/1048576).toFixed(0)+' MB';
  }).catch(()=>{});
}
