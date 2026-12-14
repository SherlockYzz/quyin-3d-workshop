/**
 * QuYin 3D Instrument Workshop — Tiered Offline-First Service Worker (V07.21 · Atelier Vector UI)
 * - Lean SHELL_PRECACHE: core shell + JS modules + Three/Addons + Draco WASM + default venue, piano & 6 core piano samples
 * - Runtime Cache-First for all on-demand binary assets (other 5 venues, 7 instruments, 143 studio samples, MIDIs, Basic Pitch AI weights)
 * - Stale-While-Revalidate (wrapped in event.waitUntil) for app shell (.html/.css/.js) + offline navigate fallback
 * - One-Click Full Offline Pack (`CACHE_ALL_ASSETS` / `GET_CACHE_STATUS`: 8 GLBs + 6 venues + 41 core samples + 21 built-in MIDIs = 76 assets)
 */

const CACHE_NAME = 'quyin-workshop-v07.21';
const CORE_SHELL_PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './css/workshop.css',
  './js/app.js',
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

// Full Offline Pack (8 instrument GLBs + 6 venue GLBs + 41 core studio samples + 21 built-in MIDIs = 76 assets)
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
  ...Object.entries(OFFLINE_CORE_SAMPLE_MAP).flatMap(([inst, midis]) =>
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
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Strict precache for core HTML/CSS/JS shell so a flaky install never activates and wipes a good prior cache
    await cache.addAll(CORE_SHELL_PRECACHE);
    const extras = SHELL_PRECACHE.filter(u => !CORE_SHELL_PRECACHE.includes(u));
    await Promise.allSettled(extras.map(url => cache.add(url)));
    await self.skipWaiting();
  })());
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
  return /\.(?:glb|mp3|mid|midi|wasm|bin|onnx|png)$/i.test(pathname) || pathname.includes('/vendor/');
}

const SCOPE_API_PREFIX = `${new URL('./', self.location.href).pathname}api/`;

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // Let browser handle HTTP Range / 206 Partial Content requests directly (Cache API rejects 206!)
  if (req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept local Python transcription API endpoints (root or subpath deployment)
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith(SCOPE_API_PREFIX)) return;

  if (isBinaryAsset(url.pathname)) {
    // Cache-First for heavy models, studio samples, AI weights, and vendored libraries
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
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
    const cached = await caches.match(req)
      || (req.mode === 'navigate' ? await caches.match(resolveAssetUrl('./index.html')) : null);
    const netFetch = fetch(req)
      .then(async (resp) => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          const c = await caches.open(CACHE_NAME);
          await c.put(req, clone);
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
