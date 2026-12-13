/**
 * QuYin 3D Instrument Workshop — Tiered Offline-First Service Worker (v4.2.0)
 * - Lean SHELL_PRECACHE: core shell + 20 JS modules + Three/Addons + Draco WASM (zero 512 KB JS fallback) + default venue & piano
 * - Runtime Cache-First for all on-demand binary assets (other 5 venues, 7 other instruments, 143 studio samples, MIDIs)
 * - Stale-While-Revalidate for app shell (.html/.css/.js) -> 0ms instant repeat visits + silent background update
 * - One-Click Offline Full-Model Pre-Cache (`CACHE_ALL_ASSETS` / `GET_CACHE_STATUS` messages with batched concurrency = 3)
 */

const CACHE_NAME = 'quyin-workshop-v4.2.0';
const SHELL_PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/workshop.css',
  './js/app.js',
  './js/constants.js',
  './js/audio/arranger.js',
  './js/audio/audio-engine.js',
  './js/audio/pitch-tuner.js',
  './js/audio/recorders.js',
  './js/instruments/defs.js',
  './js/instruments/registry.js',
  './js/midi/jianpu-parser.js',
  './js/midi/playback-clock.js',
  './js/midi/repertoire.js',
  './js/midi/smf-parser.js',
  './js/stage/instrument-rigs.js',
  './js/stage/stage-3d.js',
  './js/stage/stage-venues.js',
  './js/ui/ear-trainer.js',
  './js/ui/score-renderer.js',
  './js/ui/studio-modals.js',
  './js/ui/track-mixer.js',
  './js/ui/waterfall.js',
  './vendor/three/build/three.module.min.js',
  './vendor/three/build/three.core.min.js',
  './vendor/three/addons/controls/OrbitControls.js',
  './vendor/three/addons/loaders/GLTFLoader.js',
  './vendor/three/addons/loaders/DRACOLoader.js',
  './vendor/three/draco/gltf/draco_wasm_wrapper.js',
  './vendor/three/draco/gltf/draco_decoder.wasm',
  './assets/stages/phrolova_opera.glb',
  './assets/grand_piano.glb'
];

// Full Offline Pack (8 instrument GLBs + 6 venue GLBs + 41 core studio samples across all 8 instruments = 55 assets)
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

const OFFLINE_CORE_SAMPLE_MAP = {
  piano:   [36, 48, 57, 63, 72, 84],
  harp:    [36, 48, 60, 72, 84],
  violin:  [48, 60, 72, 84, 96],
  dizi:    [48, 60, 72, 84, 96],
  guitar:  [40, 52, 64, 76, 88],
  guzheng: [36, 48, 60, 72, 84],
  horn:    [36, 48, 60, 72, 84],
  drums:   [36, 38, 42, 46, 49]
};

const OFFLINE_FULL_PACK_ASSETS = [
  ...OFFLINE_INSTRUMENT_GLBS,
  ...OFFLINE_VENUE_GLBS,
  ...Object.entries(OFFLINE_CORE_SAMPLE_MAP).flatMap(([inst, midis]) =>
    midis.map((midi) => `./assets/samples/${inst}/${midi}.mp3`)
  )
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

async function getFullPackStatus() {
  const cache = await caches.open(CACHE_NAME);
  const urls = OFFLINE_FULL_PACK_ASSETS.map(resolveAssetUrl);
  const matches = await Promise.all(urls.map((url) => cache.match(url)));
  let cached = 0;
  for (let i = 0; i < matches.length; i++) {
    if (matches[i]) cached++;
  }
  const total = urls.length;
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
    const urls = OFFLINE_FULL_PACK_ASSETS.map(resolveAssetUrl);
    const total = urls.length;

    const existing = await Promise.all(urls.map((url) => cache.match(url)));
    const missing = [];
    let cached = 0;
    let failed = 0;
    let done = 0;

    for (let i = 0; i < urls.length; i++) {
      if (existing[i]) {
        cached++;
        done++;
      } else {
        missing.push(urls[i]);
      }
    }

    activePreCacheState = { done, total, cached, failed };
    broadcastPreCache({ type: 'CACHE_ALL_PROGRESS', done, total, cached, failed });

    let cursor = 0;
    const workerCount = Math.min(CACHE_ALL_CONCURRENCY, missing.length);
    const workers = [];

    for (let w = 0; w < workerCount; w++) {
      workers.push((async () => {
        while (cursor < missing.length) {
          const url = missing[cursor++];
          try {
            const resp = await fetch(url, { credentials: 'same-origin' });
            if (resp && resp.ok) {
              await cache.put(url, resp);
              cached++;
            } else {
              failed++;
            }
          } catch {
            failed++;
          }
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
  })().finally(() => {
    activePreCachePromise = null;
    activePreCacheState = null;
    activePreCacheListeners.clear();
  });

  return activePreCachePromise;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(SHELL_PRECACHE.map(url => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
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
  return /\.(?:glb|mp3|mid|midi|wasm)$/i.test(pathname) || pathname.includes('/vendor/');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isBinaryAsset(url.pathname)) {
    // Cache-First for heavy models, studio samples, and vendored Three/Draco files
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then(c => c.put(req, clone)).catch(() => {});
          }
          return resp;
        });
      })
    );
    return;
  }

  // Stale-While-Revalidate for HTML/CSS/JS -> 0ms cached startup while refreshing quietly in background
  event.respondWith(
    caches.match(req).then((cached) => {
      const netFetch = fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then(c => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached);
      return cached || netFetch;
    })
  );
});
