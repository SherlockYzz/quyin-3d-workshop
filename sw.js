/**
 * QuYin 3D Instrument Workshop — Tiered Offline-First Service Worker
 * - Lean SHELL_PRECACHE: core shell + JS modules + Three/Addons + Draco WASM + default venue, piano & 6 core piano samples
 * - Runtime Cache-First for on-demand models, samples, MIDIs and Basic Pitch AI weights
 * - Stale-While-Revalidate (wrapped in event.waitUntil) for app shell (.html/.css/.js) + offline navigate fallback
 * - Optional performance pack: 8 instruments + 6 venues + 264 samples + 21 MIDIs
 */

const CACHE_NAME = 'quyin-workshop-v10.0-r3';
// BEGIN SHELL
const CORE_SHELL_PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './css/workshop.css',
  './js/app.js',
  './js/midi/score-edit.js',
  './js/ui/workbench.js',
  './js/ui/collection.js',
  './js/ui/concert.js',
  './js/constants.js',
  './js/audio/arranger.js',
  './js/audio/audio-engine.js',
  './js/audio/pitch-tuner.js',
  './js/audio/recorders.js',
  './js/instruments/defs.js',
  './js/instruments/registry.js',
  './js/midi/audio-transcriber.js',
  './js/midi/jianpu-parser.js',
  './js/midi/playback-clock.js',
  './js/midi/repertoire.js',
  './js/midi/smf-parser.js',
  './js/midi/user-midi-store.js',
  './js/stage/instrument-rigs.js',
  './js/stage/stage-3d.js',
  './js/stage/stage-venues.js',
  './js/ui/capture-share.js',
  './js/ui/ear-trainer.js',
  './js/ui/import-controller.js',
  './js/ui/input-bindings.js',
  './js/ui/keyboard-dock.js',
  './js/ui/offline-pwa.js',
  './js/ui/repertoire-panel.js',
  './js/ui/score-renderer.js',
  './js/ui/studio-modals.js',
  './js/ui/track-mixer.js',
  './js/ui/waterfall.js',
  './vendor/three/build/three.module.min.js',
  './vendor/three/build/three.core.min.js',
  './vendor/three/addons/controls/OrbitControls.js',
  './vendor/three/addons/loaders/GLTFLoader.js',
  './vendor/three/addons/loaders/DRACOLoader.js',
  './vendor/three/addons/utils/BufferGeometryUtils.js',
  './vendor/three/addons/utils/SkeletonUtils.js',
  './vendor/three/draco/gltf/draco_wasm_wrapper.js',
  './vendor/three/draco/gltf/draco_decoder.wasm'
];

const SHELL_PRECACHE = [
  ...CORE_SHELL_PRECACHE,
  './assets/stages/phrolova_opera.glb',
  './assets/grand_piano.glb',
  './assets/samples/piano/36.mp3',
  './assets/samples/piano/48.mp3',
  './assets/samples/piano/57.mp3',
  './assets/samples/piano/63.mp3',
  './assets/samples/piano/72.mp3',
  './assets/samples/piano/84.mp3'
];

// END SHELL

// Download the full banks only on explicit request, never at SW install.
const OFFLINE_INSTRUMENT_GLBS = [
  './assets/grand_piano.glb',
  './assets/harp_lyre.glb',
  './assets/violin.glb',
  './assets/dizi.glb',
  './assets/guitar.glb',
  './assets/guzheng.glb',
  './assets/french_horn.glb',
  './assets/drum_kit.glb'
];

const OFFLINE_VENUE_GLBS = [
  './assets/stages/phrolova_opera.glb',
  './assets/stages/moonlit_sakura.glb',
  './assets/stages/mirror_lake.glb',
  './assets/stages/qinglv_pavilion.glb',
  './assets/stages/spring_sakura.glb',
  './assets/stages/baroque_library.glb'
];

const roots = (first, length = 17) => Array.from({ length }, (_, i) => first + 3 * i);
const OFFLINE_SAMPLE_MAP = {
  piano: roots(21, 30),
  'piano/pp': roots(21, 30),
  'piano/ff': roots(21, 30),
  'piano/rel': [21, 24, 27, 33, 36, 39, 45, 48, 51, 57, 60, 63, 69, 72, 75, 81, 84],
  'piano/mech': ['key_low', 'key_mid', 'key_high', 'pedal_down', 'pedal_up'],
  harp: roots(36),
  violin: roots(48),
  dizi: roots(48),
  guitar: roots(40),
  'guitar/pp': roots(40),
  guzheng: roots(36),
  horn: roots(36),
  'drums/pp': [36, 37, 38, 42, 45, 46, 47, 49, 50, 51, 57],
  'drums/rr': [36, 37, 38, 42, 45, 46, 47, 49, 50, 51, 57],
  drums: [36, 37, 38, 42, 45, 46, 47, 49, 50, 51, 57]
};

const OFFLINE_BUILTIN_MIDIS = [
  './assets/midi/always_with_me.mid',
  './assets/midi/blue_and_white.mid',
  './assets/midi/bubugao.mid',
  './assets/midi/canon_in_d.mid',
  './assets/midi/castle_in_sky.mid',
  './assets/midi/flower_dance.mid',
  './assets/midi/fur_elise.mid',
  './assets/midi/fuwa_fuwa_time.mid',
  './assets/midi/guitar_loneliness_blue_planet.mid',
  './assets/midi/gusu.mid',
  './assets/midi/if_i_could_be_a_constellation.mid',
  './assets/midi/moonlight.mid',
  './assets/midi/mozart_horn4_rondo.mid',
  './assets/midi/ode_to_joy.mid',
  './assets/midi/seishun_complex.mid',
  './assets/midi/sparkle.mid',
  './assets/midi/summer.mid',
  './assets/midi/tenshi_ni_fureta_yo.mid',
  './assets/midi/the_swan.mid',
  './assets/midi/utauyo_miracle.mid',
  './assets/midi/vivaldi_spring.mid'
];

const OFFLINE_FULL_PACK_ASSETS = [
  ...OFFLINE_INSTRUMENT_GLBS,
  ...OFFLINE_VENUE_GLBS,
  ...Object.entries(OFFLINE_SAMPLE_MAP).flatMap(([inst, midis]) =>
    midis.map((midi) => `./assets/samples/${inst}/${midi}.mp3`)
  ),
  ...OFFLINE_BUILTIN_MIDIS
];

const CACHE_ALL_CONCURRENCY = 3;

let activePreCachePromise = null;
let activePreCacheState = null;
const activePreCacheListeners = new Set();

function resolveAssetUrl(relPath) {
  return new URL(relPath, self.location.href).href;
}

function broadcastPreCache(payload) {
  for (const fn of activePreCacheListeners) {
    try { fn(payload); } catch {}
  }
}

// Read the cache index once; avoid opening hundreds of Response streams at boot.
async function missingPackUrls(cache) {
  const present = new Set((await cache.keys()).map(req => req.url));
  return OFFLINE_FULL_PACK_ASSETS.map(resolveAssetUrl).filter(url => !present.has(url));
}

async function getFullPackStatus() {
  const missing = await missingPackUrls(await caches.open(CACHE_NAME));
  const total = OFFLINE_FULL_PACK_ASSETS.length;
  const cached = total - missing.length;
  return {
    type: 'CACHE_STATUS',
    cacheName: CACHE_NAME,
    cached,
    total,
    complete: cached === total,
    inProgress: !!activePreCachePromise
  };
}

function cacheAllOfflineAssets(notify) {
  if (typeof notify === 'function') {
    activePreCacheListeners.add(notify);
  }
  if (activePreCachePromise) {
    if (activePreCacheState && typeof notify === 'function') {
      try { notify({ type: 'CACHE_ALL_PROGRESS', ...activePreCacheState }); } catch {}
    }
    return activePreCachePromise;
  }

  activePreCachePromise = (async () => {
    const cache = await caches.open(CACHE_NAME);
    const total = OFFLINE_FULL_PACK_ASSETS.length;
    const missing = await missingPackUrls(cache);
    let cached = total - missing.length;
    let failed = 0;
    let done = cached;

    activePreCacheState = { done, total, cached, failed };
    broadcastPreCache({ type: 'CACHE_ALL_PROGRESS', done, total, cached, failed });

    let cursor = 0;
    const workerCount = Math.min(CACHE_ALL_CONCURRENCY, missing.length);
    const workers = [];

    for (let w = 0; w < workerCount; w++) {
      workers.push((async () => {
        while (cursor < missing.length) {
          const url = missing[cursor++];
          let stored = false;
          for (let attempt=0; attempt<3; attempt++) {
            try {
              const resp = await fetch(url, { credentials:'same-origin', cache:assetCacheMode(url) });
              if (resp.status===200) {
                await cache.put(url,resp);
                stored=true;
                break;
              }
              if (resp.status<500 && resp.status!==429 && resp.status!==408) break;
            } catch (err) {
              if (err?.name==='QuotaExceededError') break;
            }
            if (attempt<2) await new Promise(resolve=>setTimeout(resolve,250*3**attempt));
          }
          if (stored) cached++;
          else failed++;
          done++;
          activePreCacheState = { done, total, cached, failed };
          broadcastPreCache({ type: 'CACHE_ALL_PROGRESS', done, total, cached, failed });
        }
      })());
    }

    await Promise.all(workers);

    const finalPayload = {
      type: 'CACHE_ALL_DONE',
      done,
      total,
      cached,
      failed,
      complete: failed === 0 && cached === total
    };
    broadcastPreCache(finalPayload);
    return finalPayload;
  })().catch(() => {
    const total = OFFLINE_FULL_PACK_ASSETS.length;
    const failure = { type: 'CACHE_ALL_DONE', done: total, total, cached: 0, failed: total, complete: false };
    broadcastPreCache(failure);
    return failure;
  }).finally(() => {
    activePreCachePromise = null;
    activePreCacheState = null;
    activePreCacheListeners.clear();
  });

  return activePreCachePromise;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Strict precache for core HTML/CSS/JS shell so a flaky install never activates and wipes a good prior cache
    const installShell=()=>cache.addAll(CORE_SHELL_PRECACHE.map(url=>new Request(resolveAssetUrl(url),{cache:url.includes('?v=') ? 'default' : 'no-cache'})));
    try { await installShell(); }
    catch (error) {
      if (error?.name==='QuotaExceededError') throw error;
      await new Promise(resolve=>setTimeout(resolve,650));
      await installShell();
    }
    const extras = SHELL_PRECACHE.filter(u => !CORE_SHELL_PRECACHE.includes(u));
    await Promise.allSettled(extras.map(async (url) => {
      const resp = await fetch(url, { cache: 'default', priority: 'low' });
      if (resp && resp.ok) await cache.put(url, resp);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async()=>{
    const old=(await caches.keys()).filter(k=>k.startsWith('quyin-workshop-') && k!==CACHE_NAME);
    const cache=await caches.open(CACHE_NAME);
    // Preserve downloaded instruments and unchanged V10 model files.
    // The app shell always comes from the current successful install.
    const installed=new Set((await cache.keys()).map(r=>r.url));
    const modelPaths=['./vendor/basic-pitch/','./vendor/vocals/','./vendor/score/','./vendor/game/'].map(resolveAssetUrl);
    const allowed=new Set(OFFLINE_FULL_PACK_ASSETS.map(resolveAssetUrl));
    const modelWorkers=new Set(['./workers/score.js','./workers/singing.js','./workers/vocals.js'].map(resolveAssetUrl));
    for(const name of old.sort((a,b)=>b.localeCompare(a, 'en', {numeric:true}))){
      const sameRelease=/^quyin-workshop-v10\.0(?:-r\d+)?$/.test(name);
      if(sameRelease || name==='quyin-workshop-v8.1'){
        try {
          const prior=await caches.open(name);
          const urls=await prior.keys();
          for(const req of urls) {
            if(installed.has(req.url)) continue;
            if(!allowed.has(req.url) && !(sameRelease && (modelWorkers.has(req.url) || modelPaths.some(p=>req.url.startsWith(p))))) continue;
            const resp=await prior.match(req);
            if(resp?.ok) {
              await cache.put(req,resp);
              installed.add(req.url);
            }
          }
          const migrated=new Set(urls.map(r=>r.url));
          if(!sameRelease && OFFLINE_FULL_PACK_ASSETS.filter(u=>!u.includes('/drums/pp/') && !u.includes('/drums/rr/'))
              .every(u=>migrated.has(resolveAssetUrl(u)))) {
            const missing=await missingPackUrls(cache);
            for(const url of missing) await cache.add(url);
          }
        } catch { continue; }
      }
      await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  const reply = (payload) => {
    try {
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage(payload);
      } else if (event.source && typeof event.source.postMessage === 'function') {
        event.source.postMessage(payload);
      }
    } catch {}
  };

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'GET_CACHE_STATUS') {
    // A tab reopened mid-download must also receive the final completion event.
    if (activePreCachePromise) {
      event.waitUntil(cacheAllOfflineAssets(reply));
      return;
    }
    event.waitUntil(
      getFullPackStatus()
        .then(reply)
        .catch(() => reply({
          type: 'CACHE_STATUS',
          cacheName: CACHE_NAME,
          cached: 0,
          total: OFFLINE_FULL_PACK_ASSETS.length,
          complete: false,
          inProgress: false
        }))
    );
    return;
  }

  if (data.type === 'CACHE_ALL_ASSETS') {
    event.waitUntil(cacheAllOfflineAssets(reply));
  }
});

function isBinaryAsset(pathname) {
  return /\.(?:glb|mp3|mid|midi|wasm|bin|onnx|png)$/i.test(pathname) || pathname.includes('/vendor/');
}

// Stable asset URLs need revalidation on the new pack's first cache miss.
function assetCacheMode(url) {
  return /\.(?:glb|mid|mp3)$/i.test(new URL(url).pathname) ? 'no-cache' : 'default';
}

const SCOPE_API_PREFIX = `${new URL('./', self.location.href).pathname}api/`;

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // Let browser handle HTTP Range / 206 Partial Content requests directly (Cache API rejects 206!)
  if (req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // The installer guide is a separate document with live release links.
  if (url.pathname.endsWith('/download.html')) return;
  // Never intercept local Python transcription API endpoints (root or subpath deployment)
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith(SCOPE_API_PREFIX)) return;

  if (isBinaryAsset(url.pathname) || (url.searchParams.has('v') && url.pathname.endsWith('/js/ui/workshop.js'))) {
    // Cache-First for heavy models, studio samples, AI weights, and vendored libraries
    event.respondWith(
      caches.match(req, { cacheName: CACHE_NAME }).then((cached) => {
        if (cached) return cached;
        return fetch(req, { cache: assetCacheMode(req.url) }).then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            event.waitUntil(caches.open(CACHE_NAME).then(c => c.put(req, clone)).catch(() => {}));
          }
          return resp;
        }).catch(() => new Response('Offline asset unavailable', { status: 503 }));
      })
    );
    return;
  }

  // Stale-While-Revalidate for HTML/CSS/JS -> 0ms cached startup while refreshing reliably in background
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    if (!cache) return fetch(req);
    const cached = await cache.match(req)
      || (req.mode === 'navigate' ? await cache.match(resolveAssetUrl('./index.html')) : null);
    const netFetch = fetch(req)
      .then(async (resp) => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          await cache.put(req, clone).catch(() => {});
        }
        return resp;
      })
      .catch(() => cached || new Response('Offline', { status: 503 }));
    if (cached) {
      event.waitUntil(netFetch.catch(() => {}));
      return cached;
    }
    return netFetch;
  })());
});
