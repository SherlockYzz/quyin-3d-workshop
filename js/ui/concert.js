import {midiToName} from '../constants.js';
const logKey='quyin.practice.10',settingsKey='quyin.performance.10';
const read=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))||fallback;}catch{return fallback;}};

export function rememberPractice(summary,pb) {
  const day=new Date().toLocaleDateString();
  const log=read(logKey,[]);
  log.unshift({...summary,day,at:Date.now(),key:pb.activeKey,speed:pb.speed,hand:pb.practice.handMode});
  try {localStorage.setItem(logKey,JSON.stringify(log.slice(0,240)));return true;}catch{return false;}
}

export function configureConcert({stage,audio}) {
  const prefs=read(settingsKey,{});
  stage.musicLight=prefs.musicLight!==false;
  stage.shotList=Array.isArray(prefs.shots)?prefs.shots: [];
  stage.setQuality(prefs.quality||'auto');
  audio.expression={...prefs.expression};
}

const shots={stage:'全景',player:'演奏席',closeup:'近景',detail:'细节'};
const colors=[
  ['piano','钢琴 · 半踏板余韵'],['violin','小提琴 · 连弓滑入'],['guitar','吉他 · 强拨亮度'],
  ['palm','吉他 · 掌根闷音'],['stringBend','吉他 · 推弦'],
  ['dizi','竹笛 · 花舌'],['harp','竖琴 · 制音'],['guzheng','古筝 · 按滑音'],
  ['horn','圆号 · 强奏亮度'],['drums','鼓组 · 重复击打变化']
];
export function concert({$,stage,audio,body,notice,close}) {
  body.innerHTML='<div class="qy-cards"><article><h3>舞台与灯光</h3><label>画质 <select id="qyQuality"><option value="eco">轻量</option><option value="auto">标准 · 自适应</option><option value="film">电影 · 景深</option></select></label>'+
    '<label><input type="checkbox" id="qyLight"> 音乐灯光</label><label><input type="checkbox" id="qyDirector"> 智能导演</label>'+
    '<p class="qy-hint">低音推动环境光，鼓点突出轮廓。电影画质根据镜头焦距虚化远景，建议在独立显卡上使用。</p></article>'+
    '<article><h3>镜头顺序</h3><div id="qyShots"></div><div id="qyShotButtons" class="qy-row"></div><button id="qyShotClear">恢复智能切换</button>'+
    '<p class="qy-hint">点击机位加入顺序，开启导演后按乐句能量自动切换。留空时按演奏状态选取机位。</p></article></div>'+
    '<h3>演奏细节</h3><div class="qy-controls" id="qyKnobs"></div><div class="qy-row"><button id="qyReset">重置技法</button><button id="qyRecord" class="gold">进入成片导出</button></div>';
  const quality=$('qyQuality'),light=$('qyLight'),director=$('qyDirector');
  quality.value=stage.quality;
  light.checked=stage.musicLight;
  director.checked=stage.directorMode;director.disabled=stage.reducedMotion;
  function persist(){
    try{localStorage.setItem(settingsKey,JSON.stringify({quality:stage.quality,musicLight:stage.musicLight,
      shots:stage.shotList,expression:audio.expression}));}catch{notice('设置仅本次有效');}
  }
  quality.onchange=()=>{stage.setQuality(quality.value);persist();};
  light.onchange=()=>{stage.musicLight=light.checked;persist();};
  director.onchange=()=>{if(stage.directorMode!==director.checked)$('btnDirector').click();director.checked=stage.directorMode;};
  function refresh(){ $('qyShots').textContent=stage.shotList.map(k=>shots[k]).join(' → ')||'智能选景';stage._directorIdx=-1; }
  for(const [k,label] of Object.entries(shots)) {
    const button=document.createElement('button');
    button.textContent='+ '+label;
    button.onclick=()=>{
      if(stage.shotList.length>=12)return notice('镜头序列最多 12 个');
      stage.shotList.push(k);stage.applyCameraPreset(k);refresh();persist();
    };
    $('qyShotButtons').append(button);
  }
  $('qyShotClear').onclick=()=>{stage.shotList=[];refresh();persist();};
  refresh();
  for(const [inst,name] of colors) {
    const label=document.createElement('label');
    label.innerHTML='<span></span><output></output><input type="range" min="0" max="100">';
    label.firstChild.textContent=name;
    const input=label.lastChild;
    input.value=audio.expression[inst]??(inst==='drums'?65:0);
    const sync=()=>{
      label.children[1].textContent=input.value+'%';
      input.style.setProperty('--slider-progress',input.value+'%');
    };
    input.oninput=()=>{audio.expression[inst]=Number(input.value);sync();persist();};
    sync();$('qyKnobs').append(label);
  }
  $('qyReset').onclick=()=>{audio.expression={};persist();concert({$,stage,audio,body,notice,close});};
  $('qyRecord').onclick=()=>{close();$('btnOpenExportMenu').click();};
  notice(stage.reducedMotion?'系统已启用减少动态效果，自动运镜与灯光律动已停用。':'技法从下一个音开始生效。画质与技法会保存在这台设备上。');
}

export function coach({$,playback:pb,body,panel,close,notice}) {
  const log=read(logKey,[]);
  body.innerHTML='<div class="qy-row"><strong id="coachTitle"></strong><label>声部 <select id="coachPart"><option value="rh">右手</option><option value="lh">左手</option><option value="both">双手</option></select></label>'+
    '<button id="coachWait">等待跟弹</button><button id="coachTimed" class="gold">跟拍测评</button><button id="coachExit">结束练习</button></div>'+
    '<p class="qy-hint">跟拍测评时，所选声部由你演奏，其他声部自动伴奏。每个目标只匹配一次，误差在 ±100 毫秒内计为合拍。等待跟弹只评音高。</p>'+
    '<div class="qy-cards"><article><h3>最近练习日</h3><div id="coachDays"></div></article><article><h3>常错目标音</h3><div id="coachErrors"></div></article></div><h3>练习历史</h3><div id="coachLog"></div>';
  $('coachTitle').textContent=pb.title||'请先载入曲目';
  $('coachPart').value=pb.practice.handMode;
  function start(timed){
    if(!pb.events.length)return notice('先从曲库选择一首曲子');
    pb.stop();pb.loopA=pb.loopB=null;panel.updateLoopButtons();
    pb.setPracticeHandMode($('coachPart').value);
    $('practiceHandSelect').value=pb.practice.handMode;
    $('chkWaitMode').checked=!timed;
    $('chkWaitMode').dispatchEvent(new Event('change'));
    if(timed && !pb.startTimed()) return notice('该声部无可演奏音符，请换一个声部');
    close();pb.play();
  }
  $('coachWait').onclick=()=>start(false);
  $('coachTimed').onclick=()=>start(true);
  $('coachExit').onclick=()=>{
    pb.stop();$('chkWaitMode').checked=false;$('chkWaitMode').dispatchEvent(new Event('change'));close();
  };
  const days=new Map(),wrong=new Map();
  for(const rec of log){
    if(!days.has(rec.day))days.set(rec.day,[]);
    days.get(rec.day).push(rec.accuracy);
    for(const [note,n] of Object.entries(rec.wrong||{}))wrong.set(note,(wrong.get(note)||0)+n);
  }
  for(const [date,list] of [...days].slice(0,7)){
    const v=Math.round(list.reduce((s,n)=>s+n,0)/list.length);
    const row=document.createElement('div');row.className='qy-day';
    row.textContent=date+'　'+list.length+' 次　'+v+'%';
    const bar=document.createElement('progress');bar.max=100;bar.value=v;row.append(bar);$('coachDays').append(row);
  }
  $('coachErrors').textContent=[...wrong].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([m,n])=>midiToName(+m)+' × '+n).join('　')||'暂无错音';
  if(!log.length)$('coachDays').textContent='完成一次练习后显示每日平均命中率。';
  for(const rec of log) {
    const row=document.createElement('div');row.className='qy-row qy-result';
    const t=document.createElement('strong');t.textContent=rec.title;
    row.append(t,rec.day+'　'+rec.speed+'×　音高 '+rec.accuracy+'%　'+
      (rec.rhythm==null?'等待跟弹':'合拍 '+rec.rhythm+'%')+'　错漏 '+rec.misses+' 音');
    if(rec.suggestedLoop && rec.key && panel.isValidPieceKey(rec.key)){
      const loop=document.createElement('button');loop.textContent='复练难点';
      loop.onclick=async()=>{
        close();await panel.playByKey(rec.key,{autoPlay:false});
        if(pb.activeKey!==rec.key)return;
        pb.setPracticeHandMode(rec.hand);$('practiceHandSelect').value=rec.hand;
        $('chkWaitMode').checked=true;$('chkWaitMode').dispatchEvent(new Event('change'));
        pb.loopA=rec.suggestedLoop.a;pb.loopB=Math.min(pb.durationMs,rec.suggestedLoop.b);
        panel.updateLoopButtons();pb.seek(pb.loopA);pb.play();
      };
      row.append(loop);
    }
    $('coachLog').append(row);
  }
  notice('本机保留最近 240 次完整练习。跟拍测评中请保持速度并从头弹到曲末。');
}
