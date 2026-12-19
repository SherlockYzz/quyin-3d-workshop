/**
 * Offline PWA Cache Pack Manager, Service Worker Lifecycle & Dialog Polyfill.
 * Extracted from app.js with deterministic watchdog timer cleanup on unload.
 */

import { listInstruments } from '../instruments/registry.js';
import { PIANO_MECH_NAMES, PIANO_RESONANCE_MIDIS } from '../constants.js';
import { BUILTIN_MIDIS } from '../midi/repertoire.js';
import { VENUE_SPECS } from '../stage/stage-venues.js';

export const OFFLINE_CACHE_NAME = 'quyin-workshop-v10.0-r2';

export function createOfflinePwaController({
  $,
  signal,
  isPageClosing,
  isBusyPlayingOrRecording,
  setStatusText
}) {
  let swRegistrationRef = null;
  let offlineCacheRunning = false;
  let offlineAllCached = false;
  let offlineSwWatchdog = null;
  let offlineSwResponded = false;

  function clearWatchdog() {
    if (offlineSwWatchdog) {
      clearTimeout(offlineSwWatchdog);
      offlineSwWatchdog = null;
    }
  }

  function buildOfflineAssetUrls() {
    const urls = new Set();
    listInstruments().forEach(def => {
      if (def.modelUrl) urls.add(def.modelUrl);
      const base = def.samples?.baseUrl || `./assets/samples/${def.id}/`;
      const all = def.samples?.all || def.samples?.core || [];
      const addBank = (dir, names) => names.forEach(name => urls.add(`${base}${dir}${name}.mp3`));
      addBank('', all);
      if(def.id==='drums'){addBank('pp/',all);addBank('rr/',all);}
      if (def.id === 'piano' || def.id === 'guitar') addBank('pp/', all);
      if (def.id === 'piano') {
        addBank('ff/', all);
        addBank('rel/', PIANO_RESONANCE_MIDIS);
        addBank('mech/', PIANO_MECH_NAMES);
      }
    });
    Object.values(VENUE_SPECS || {}).forEach(spec => {
      if (spec?.glbUrl) urls.add(spec.glbUrl);
    });
    Object.values(BUILTIN_MIDIS || {}).forEach(item => {
      if (item?.url) urls.add(item.url);
    });
    return [...urls];
  }

  function updateOfflineCacheButtonUI({ running = false, done = 0, total = 0, cached = 0, failed = 0, allCached = false } = {}) {
    const btn = $('btnOfflineCacheAll');
    const lbl = $('offlineCacheLabel');
    if (!btn || !lbl) return;
    offlineCacheRunning = running;
    btn.disabled = running;
    if (running) {
      offlineAllCached = false;
      btn.classList.remove('is-cached');
      btn.dataset.ico = 'loader';
      lbl.textContent = total > 0 ? `下载离线演奏包 ${done}/${total}` : '正在检查离线资源…';
      return;
    }
    if (allCached || (total > 0 && failed === 0 && cached >= total)) {
      offlineAllCached = true;
      btn.classList.add('is-cached');
      btn.dataset.ico = 'check';
      lbl.textContent = `离线演奏包已就绪 (${cached}/${total})`;
    } else if (total > 0 && done > 0) {
      offlineAllCached = false;
      btn.classList.remove('is-cached');
      btn.dataset.ico = 'download';
      lbl.textContent = `离线预存 (${cached}/${total} · 点此补全)`;
    } else {
      offlineAllCached = false;
      btn.classList.remove('is-cached');
      btn.dataset.ico = 'download';
      lbl.textContent = '下载离线演奏包（约 12 MB）';
    }
  }

  async function runDirectCacheAllFallback() {
    if (!('caches' in window)) {
      updateOfflineCacheButtonUI({ running: false });
      setStatusText('当前环境暂不支持离线 Cache API');
      return;
    }
    const urls = buildOfflineAssetUrls();
    const total = urls.length;
    let done = 0;
    let cached = 0;
    let failed = 0;
    updateOfflineCacheButtonUI({ running: true, done: 0, total });
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const present = new Set((await cache.keys()).map(req => req.url));
      const queue = urls.filter(url => !present.has(new URL(url, document.baseURI).href));
      done = cached = total - queue.length;
      const worker = async () => {
        while (queue.length > 0 && !isPageClosing()) {
          const url = queue.pop();
          try {
            const resp = await fetch(url, { signal, cache: 'no-cache' });
            if (resp.status === 200) {
              await cache.put(url, resp);
              cached++;
            } else {
              failed++;
            }
          } catch {
            failed++;
          }
          done++;
          updateOfflineCacheButtonUI({ running: true, done, total, cached, failed });
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (isPageClosing()) return;
      handleSwCacheMessage({ type: 'CACHE_ALL_DONE', done, total, cached, failed });
    } catch {
      updateOfflineCacheButtonUI({ running: false, done, total, cached, failed });
      setStatusText('暂时无法写入离线演奏包，请检查浏览器存储空间后重试');
    }
  }

  function handleSwCacheMessage(d) {
    if (!d || typeof d !== 'object') return;
    if (d.type === 'CACHE_ALL_PROGRESS') {
      offlineSwResponded = true;
      clearWatchdog();
      updateOfflineCacheButtonUI({ running: true, done: d.done || 0, total: d.total || 0, cached: d.cached || 0, failed: d.failed || 0 });
    } else if (d.type === 'CACHE_ALL_DONE') {
      offlineSwResponded = true;
      clearWatchdog();
      const total = d.total || 0;
      const cached = d.cached || 0;
      const failed = d.failed || 0;
      const allCached = typeof d.complete === 'boolean' ? d.complete : (failed === 0 && total > 0 && cached >= total);
      updateOfflineCacheButtonUI({ running: false, done: d.done || total, total, cached, failed, allCached });
      setStatusText(allCached
        ? `离线演奏包已就绪 (${cached}/${total}) · 模型、音色和曲库可断网使用`
        : `离线预存完成：已缓存 ${cached}/${total}（${failed} 项待重试）`);
    } else if (d.type === 'CACHE_STATUS' || d.type === 'CACHE_ALL_STATUS') {
      const total = d.total || 0;
      const cached = d.cached || 0;
      if (d.inProgress) {
        updateOfflineCacheButtonUI({ running: true, done: cached, total, cached, failed: 0 });
        return;
      }
      const allCached = typeof d.complete === 'boolean'
        ? d.complete
        : (typeof d.allCached === 'boolean' ? d.allCached : (total > 0 && cached >= total));
      if (!offlineCacheRunning) updateOfflineCacheButtonUI({ total, cached, allCached });
    }
  }

  function postToServiceWorker(sw, msg) {
    if (!sw) return false;
    try {
      if (typeof MessageChannel === 'function') {
        const ch = new MessageChannel();
        ch.port1.onmessage = (ev) => {
          handleSwCacheMessage(ev.data);
          if (ev.data?.type === 'CACHE_ALL_DONE' || ev.data?.type === 'CACHE_STATUS') {
            try { ch.port1.close(); } catch {}
          }
        };
        sw.postMessage(msg, [ch.port2]);
        return true;
      }
      sw.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  async function queryOfflineCacheStatus() {
    const sw = navigator.serviceWorker?.controller || swRegistrationRef?.active;
    if (sw && postToServiceWorker(sw, { type: 'GET_CACHE_STATUS' })) {
      return;
    }
    if (!('caches' in window)) return;
    try {
      const urls = buildOfflineAssetUrls();
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const present = new Set((await cache.keys()).map(req => req.url));
      const cached = urls.filter(u => present.has(new URL(u, document.baseURI).href)).length;
      if (cached >= urls.length && urls.length > 0) {
        updateOfflineCacheButtonUI({ running: false, done: urls.length, total: urls.length, cached, failed: 0, allCached: true });
      }
    } catch {}
  }

  function init() {
    $('btnOfflineCacheAll')?.addEventListener('click', () => {
      if (offlineCacheRunning) return;
      const sw = navigator.serviceWorker?.controller || swRegistrationRef?.active;
      if (sw) {
        offlineSwResponded = false;
        updateOfflineCacheButtonUI({ running: true, done: 0, total: 0 });
        setStatusText('正在下载 8 件乐器、6 座音乐厅、全部实录音色与 21 首 MIDI…');
        clearWatchdog();
        offlineSwWatchdog = setTimeout(() => {
          offlineSwWatchdog = null;
          if (offlineCacheRunning && !offlineSwResponded) runDirectCacheAllFallback();
        }, 3500);
        if (postToServiceWorker(sw, { type: 'CACHE_ALL_ASSETS' })) return;
        clearWatchdog();
      }
      runDirectCacheAllFallback();
    }, { signal });

    // Progressive enhancement fallback for <dialog closedby="any"> on browsers without native support (e.g. Safari)
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
      const isOutsideDialog = (e, dlg) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dlg.addEventListener('pointerdown', (e) => { pressedOutside = isOutsideDialog(e, dlg); }, { signal });
        dlg.addEventListener('pointerup', (e) => {
          if (pressedOutside && isOutsideDialog(e, dlg)) dlg.close();
          pressedOutside = false;
        }, { signal });
      }
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        handleSwCacheMessage(event.data);
      }, { signal });

      window.addEventListener('load', () => {
        const hadController = !!navigator.serviceWorker.controller;
        let reloaded = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (!hadController || reloaded || isPageClosing()) return;
          reloaded = true;
          let recentlyReloaded = false;
          try {
            const lastTs = parseInt(sessionStorage.getItem('quyin_sw_reload_ts') || '0', 10);
            recentlyReloaded = Number.isFinite(lastTs) && (Date.now() - lastTs) < 12000;
          } catch {}
          if (!recentlyReloaded && !isBusyPlayingOrRecording()) {
            try { sessionStorage.setItem('quyin_sw_reload_ts', String(Date.now())); } catch {}
            setStatusText('检测到新版本 3D 乐器与音色，正在静默刷新激活...');
            setTimeout(() => {
              if (!isPageClosing() && !isBusyPlayingOrRecording()) location.reload();
            }, 350);
          } else {
            setStatusText('新版本资源已缓存就绪，下次刷新页面后自动生效');
          }
        }, { signal });

        navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
          swRegistrationRef = reg;
          const nudgeWaiting = (sw) => {
            try { sw?.postMessage({ type: 'SKIP_WAITING' }); } catch {}
          };
          if (reg.waiting) nudgeWaiting(reg.waiting);
          reg.addEventListener('updatefound', () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                nudgeWaiting(installing);
              }
            });
          });
          // A matching registered script URL can skip the browser's update check.
          if (reg.active && !reg.installing) reg.update().catch(() => {});
          setTimeout(() => { if (!isPageClosing()) queryOfflineCacheStatus(); }, 900);
        }).catch(() => {});
      }, { once: true });
    }
  }

  return {
    init,
    queryOfflineCacheStatus,
    isAllCached: () => offlineAllCached,
    dispose: clearWatchdog
  };
}
