/**
 * QuYin 3D Instrument Workshop — Tiered Offline-First Service Worker (v4.1.0)
 * - Lean SHELL_PRECACHE: core shell + 20 JS modules + Three/Addons/Draco + default venue (phrolova_opera) + default instrument (grand_piano)
 * - Runtime Cache-First for all on-demand binary assets (other 5 venues, 7 other instruments incl. drums, 143 v4.0 studio-mastered samples, MIDIs)
 * - Stale-While-Revalidate for app shell (.html/.css/.js) -> 0ms instant repeat visits + silent background update
 */

const CACHE_NAME = 'quyin-workshop-v4.1.0';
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
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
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
