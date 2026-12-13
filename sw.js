/**
 * QuYin 3D Instrument Workshop — Lightweight Offline-First Service Worker (v3.1.2)
 * - Cache-First for binary static assets (/vendor/, /assets/ .glb/.mp3/.mid/.wasm)
 * - Network-First with cache fallback for app shell (.html/.css/.js)
 */

const CACHE_NAME = 'quyin-workshop-v3.1.2';
const SHELL_PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/workshop.css',
  './js/app.js',
  './js/constants.js',
  './js/audio/audio-engine.js',
  './js/audio/recorders.js',
  './js/instruments/defs.js',
  './js/instruments/registry.js',
  './js/midi/playback-clock.js',
  './js/midi/repertoire.js',
  './js/midi/smf-parser.js',
  './js/stage/instrument-rigs.js',
  './js/stage/stage-3d.js',
  './js/stage/stage-venues.js',
  './js/ui/score-renderer.js',
  './js/ui/waterfall.js',
  './js/ui/track-mixer.js',
  './js/ui/ear-trainer.js',
  './vendor/three/build/three.module.min.js',
  './vendor/three/build/three.core.min.js',
  './vendor/three/draco/gltf/draco_wasm_wrapper.js',
  './vendor/three/draco/gltf/draco_decoder.wasm',
  './assets/stages/phrolova_opera.glb',
  './assets/stages/moonlit_cathedral.glb',
  './assets/stages/qinglv_pavilion.glb',
  './assets/stages/sunset_amphitheater.glb',
  './assets/midi/always_with_me.mid',
  './assets/midi/blue_and_white.mid',
  './assets/midi/bubugao.mid',
  './assets/midi/canon_in_d.mid',
  './assets/midi/castle_in_sky.mid',
  './assets/midi/flower_dance.mid',
  './assets/midi/fur_elise.mid',
  './assets/midi/gusu.mid',
  './assets/midi/moonlight.mid',
  './assets/midi/mozart_horn4_rondo.mid',
  './assets/midi/ode_to_joy.mid',
  './assets/midi/sparkle.mid',
  './assets/midi/summer.mid',
  './assets/midi/the_swan.mid',
  './assets/midi/vivaldi_spring.mid'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_PRECACHE).catch(() => {}))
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

  // Network-First for HTML/CSS/JS so local edits & deployments take effect immediately
  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, clone)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(req))
  );
});
