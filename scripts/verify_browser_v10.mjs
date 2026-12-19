// Optional browser regression run. All data lives in fresh, temporary Chrome profiles.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const origin = 'http://127.0.0.1:' + Number(process.argv[2] || 19001) + '/';
const browser = await chromium.launch({
  channel: 'chrome', headless: true, args: ['--enable-gpu','--autoplay-policy=no-user-gesture-required']
});
const errors = [];
async function openWorkshop() {
  const page = await browser.newPage({ viewport: {width:1366,height:820} });
  page.setDefaultTimeout(60000);
  page.on('pageerror', e=>errors.push(e.message));
  page.on('console', m=>{ if (m.type()==='error') errors.push(m.text()); });
  await page.goto(origin,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getQuYinWorkshopStats?.().visibleModels.includes('piano'));
  return page;
}

try {
  const page=await openWorkshop();
  const click=selector=>page.locator(selector).first().click();
  const wait=condition=>page.waitForFunction(condition);
  const status=()=>page.textContent('#qyStatus');
  // A tiny local sample only exercises the dialog. Do not send it to an AI endpoint.
  const sample=fileURLToPath(new URL('../assets/samples/piano/60.mp3',import.meta.url));
  for(let i=0;i<2;i++){
    await page.setInputFiles('#midiFileInput',sample);
    await wait(()=>document.querySelector('#audioImportDialog').open && !document.querySelector('#btnAudioStart').disabled);
    assert.equal(await page.isChecked('#keepOriginal'),false);
    await page.check('#keepOriginal');
    await click('#btnAudioImportClose');
  }
  console.log('[PASS] Per-import original file opt-in');
  const midi=fileURLToPath(new URL('../assets/midi/fuwa_fuwa_time.mid',import.meta.url));
  await page.setInputFiles('#midiFileInput',midi);
  await wait(()=>window.getQuYinWorkshopStats().duration>0);
  await click('#qyEdit');
  await click('#edAdd');
  assert(await page.isEnabled('#edUndo'));
  await click('#edNext');
  assert(await page.isDisabled('#edDel'));
  await click('#edUndo');
  await click('#edRedo');
  await click('#edSave');
  await wait(()=>window.getQuYinWorkshopStats().userAudioCount===1 && !document.querySelector('#qyPanel').open);
  console.log('[PASS] Roll editing, selection on navigation, undo, redo and save');
  await click('#qyLibrary');
  const star='#libRows button[aria-label="收藏"]';
  const folder='#libRows input[aria-label="文件夹"]';
  await page.locator(folder).first().fill('练习');
  await click(star);
  assert.equal(await page.locator(star).first().getAttribute('aria-pressed'),'true');
  await page.selectOption('#libFilter','folder/练习');
  assert.equal(await page.locator('#libRows .qy-piece').count(),1);
  await page.selectOption('#libFilter','');
  const ready=page.waitForEvent('download');
  await click('#libExport');
  const file=await (await ready).path();
  for(const i of [0,1]){
    if(i) await page.evaluate(()=>document.getElementById('qyStatus').textContent='');
    await page.setInputFiles('#libFile',file);
    await wait(()=>document.getElementById('qyStatus').textContent.includes('跳过'));
    assert.match(await status(),/跳过 2 首/);
  }
  const clean=await openWorkshop();
  await clean.click('#qyLibrary');
  await clean.setInputFiles('#libFile',file);
  await clean.waitForFunction(()=>window.getQuYinWorkshopStats().userAudioCount===1 &&
    window.getQuYinWorkshopStats().userMidiCount===1 && document.querySelectorAll('#libRows .qy-piece').length===2);
  assert.equal(await clean.locator(folder).first().inputValue(),'练习');
  assert.equal(await clean.locator(star).first().getAttribute('aria-pressed'),'true');
  await clean.close();
  console.log('[PASS] Folder + favorite click, repeated and cross-profile restores');

  await click('#qyClose');
  await wait(()=>navigator.serviceWorker.controller);
  await click('#btnStudioMenu');
  await click('#btnOfflineCacheAll');
  await page.waitForFunction(()=>window.getQuYinWorkshopStats().offlineAllCached,null,{timeout:180000});
  await page.context().setOffline(true);
  await page.reload({waitUntil:'domcontentloaded'});
  await wait(()=>window.getQuYinWorkshopStats?.().visibleModels.includes('piano') &&
    window.getQuYinWorkshopStats().userMidiCount===1 && window.getQuYinWorkshopStats().userAudioCount===1);
  await page.setViewportSize({width:390,height:844});
  await click('#qyDesk');
  for(const section of ['concert','edit','coach','library']){
    await click('[data-qy="'+section+'"]');
    assert(await page.evaluate(()=>{
      const panel=document.querySelector('#qyPanel'), box=panel.getBoundingClientRect();
      return box.left>=-1 && box.right<=innerWidth+1 && box.top>=-1 && box.bottom<=innerHeight+1;
    }));
  }
  assert.deepEqual(errors,[]);
  console.log('[PASS] Offline reload, library persistence and mobile dialog bounds');
} finally {
  await browser.close();
}
