/**
 * High-Performance Concert Hall 3D Stage (v3.2):
 * - Local Offline Draco + WebP GLB Loader (zero external CDN)
 * - 6 Grand Architectural Concert Hall Venues via StageVenueController
 * - Plugin-driven model URLs & cameras via Instrument Registry
 * - Zero-Remesh 3D mechanical rigs (3 Piano pedals, Dizi membrane shimmer, Violin bow tilt, real fingerings)
 * - Single-Draw-Call InstancedMesh musical spark bursts + InstancedMesh ambient venue particles
 * - Zero per-frame GC allocations, cached canvas rect (zero layout thrash), tab-visibility GPU guard,
 *   on-demand shadow map refresh & adaptive smoothness governor
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { STAGE_THEMES } from '../constants.js';
import { getInstrument, getInstrumentIds } from '../instruments/registry.js';
import { InstrumentRigController } from './instrument-rigs.js';
import { StageVenueController, normalizeVenueKey } from './stage-venues.js';

const STAGE_Y = -0.58;
const DIRECTOR_SHOTS = ['player', 'closeup', 'detail', 'stage'];

// Fine non-structural meshes that skip expensive 2048px shadow casting (55-70% less shadow-pass vertex work)
const NO_SHADOW_MESH_RE = /^(?:Key_|HarpString_|GuzhengString_|ViolinString_|GuitarString_|TrebleStrings|BassStrings|TuningPins|DiziHole_|DiziMembrane|GuitarFret|GuitarNut|Pedal_)/i;
// Only rigs with large moving shadow-casting appendages (bow/sticks/cymbals) need shadow redraw on notes
const SHADOW_MOVING_INSTS = new Set(['violin', 'drums']);

// Local floor contacts [x, z, radiusX, radiusZ, opacity]. Bake the falloff
// into a few vertex rings per model, without a texture or extra shadow pass.
const FLOOR_CONTACTS = {
  piano: [[0, -0.23, 1.49, 0.61, 0.55], [0, 0.845, 0.68, 0.43, 0.36],
          ...[-1, 1].flatMap(s => [[s * 1.07, -0.07, 0.16, 0.67, 0.58],
            [s * 0.364, 0.669, 0.12, 0.11, 0.66], [s * 0.364, 1.021, 0.12, 0.11, 0.66]])],
  harp: [[-0.04, 0, 0.92, 0.47, 0.72]],
  violin: [[0, -0.05, 0.46, 0.46, 0.84]],
  dizi: [[0, 0, 1, 0.18, 0.34], [-0.66, 0, 0.14, 0.29, 0.64], [0.72, 0, 0.14, 0.29, 0.64]],
  guitar: [[0, -0.09, 0.57, 0.58, 0.48], [-0.22, -0.10, 0.14, 0.47, 0.51], [0.22, -0.10, 0.14, 0.47, 0.51]],
  guzheng: [[0, 0, 1.86, 0.68, 0.32], [-0.92, 0, 0.22, 0.62, 0.51], [0.92, 0, 0.22, 0.62, 0.51]],
  horn: [[0, -0.06, 0.49, 0.49, 0.84]],
  drums: [[0, 0, 1.55, 1.07, 0.46], [0, 0.06, 0.6, 0.57, 0.61]]
};

function addFloorContacts(root, inst) {
  const pads = FLOOR_CONTACTS[inst];
  if (!pads) return;
  const points = [], colors = [], indices = [];
  const sides = 20;
  for (const [x, z, rx, rz, opacity] of pads) {
    const center = points.length / 3;
    points.push(x, 0, z);
    colors.push(0, 0, 0, opacity);
    for (const [radius, alpha] of [[0.38, 0.73], [0.72, 0.19], [1, 0]]) {
      const start = points.length / 3;
      for (let i = 0; i < sides; i++) {
        const angle = 2 * Math.PI * i / sides;
        points.push(x + Math.cos(angle) * rx * radius, 0, z + Math.sin(angle) * rz * radius);
        colors.push(0, 0, 0, opacity * alpha);
        const a = start + i, b = start + (i + 1) % sides;
        if (start === center + 1) indices.push(center, b, a);
        else indices.push(a - sides, b - sides, b, a - sides, b, a);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  geometry.setIndex(indices);
  const shadow = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, toneMapped: false
  }));
  shadow.raycast = () => {};
  root.add(shadow);
}

const VENUE_ENV_PALETTES = {
  gold:            { bg: 0x0b0712, top: 0xfff3de, rear: 0xffc688, left: 0xc2d8ff, right: 0xffd088, front: 0xfff0dc, bounce: 0x56322c },
  moon_sakura:     { bg: 0x060b1c, top: 0xdeeaff, rear: 0xffc2dc, left: 0x8eb8ff, right: 0xf4b6d4, front: 0xeaf0ff, bounce: 0x26324d },
  mirror_lake:     { bg: 0x040918, top: 0xe6f0ff, rear: 0x7ea8ff, left: 0x8cbcff, right: 0xffe0a8, front: 0xecf4ff, bounce: 0x1a2c48 },
  emerald:         { bg: 0x061312, top: 0xf4fae8, rear: 0x88ebd2, left: 0x8adbc8, right: 0xffdf9e, front: 0xf2faec, bounce: 0x22463c },
  spring_sakura:   { bg: 0x1e1116, top: 0xfff4ea, rear: 0xffbed2, left: 0xffd2be, right: 0xffe4b8, front: 0xfff5ec, bounce: 0x5c3638 },
  baroque_library: { bg: 0x140b06, top: 0xffebd0, rear: 0xffc272, left: 0xffcf94, right: 0xffb866, front: 0xfff0d8, bounce: 0x4f2e18 }
};

// Back-to-front symphonic stage priority (tallest/deepest anchors in rear arc, low horizontal pieces in front)
const ENSEMBLE_BACK_PRIORITY = {
  piano: 0,
  drums: 1,
  harp: 2,
  horn: 3,
  guitar: 4,
  violin: 5,
  guzheng: 6,
  dizi: 7
};

// Harmonious per-instrument stage scale factors for N=2..8 multi-instrument ensembles
function getEnsembleScale(instId, count) {
  if (count <= 1) return 1.0;
  const tables = {
    2: { piano: 0.72, drums: 0.76, harp: 0.78, guitar: 0.88, guzheng: 0.64, violin: 0.78, dizi: 0.76, horn: 0.80 },
    3: { piano: 0.68, drums: 0.72, harp: 0.75, guitar: 0.84, guzheng: 0.60, violin: 0.74, dizi: 0.72, horn: 0.76 },
    4: { piano: 0.66, drums: 0.68, harp: 0.72, guitar: 0.82, guzheng: 0.58, violin: 0.72, dizi: 0.68, horn: 0.74 },
    5: { piano: 0.64, drums: 0.66, harp: 0.70, guitar: 0.80, guzheng: 0.56, violin: 0.70, dizi: 0.66, horn: 0.72 },
    6: { piano: 0.62, drums: 0.64, harp: 0.68, guitar: 0.78, guzheng: 0.54, violin: 0.68, dizi: 0.62, horn: 0.70 }
  };
  const tbl = tables[Math.min(6, Math.max(2, count))] || tables[6];
  return tbl[instId] ?? 0.68;
}

/**
 * Compute collision-free symphonic semicircle coordinates on the 2.38m golden concert dais.
 * Returns Map<instId, { x, y, z, rotY, scale, pan }>.
 */
function computeEnsembleFormation(instList) {
  const unique = [...new Set(instList || [])].filter(Boolean);
  const n = unique.length;
  const out = new Map();
  if (n === 0) return out;

  const baseRot = (id) => getInstrument(id)?.rigConfig?.rotationY ?? 0;
  const setSlot = (id, x, z, yaw = 0, customScale = null) => {
    const scale = customScale ?? getEnsembleScale(id, n);
    out.set(id, {
      x,
      y: STAGE_Y,
      z,
      rotY: baseRot(id) + yaw,
      scale,
      pan: n <= 1 ? 0 : Math.max(-0.68, Math.min(0.68, x / 2.45))
    });
  };

  if (n === 1) {
    setSlot(unique[0], 0, 0, 0, 1.0);
    return out;
  }

  const sorted = [...unique].sort(
    (a, b) => (ENSEMBLE_BACK_PRIORITY[a] ?? 10) - (ENSEMBLE_BACK_PRIORITY[b] ?? 10)
  );
  const has = (id) => unique.includes(id);

  if (n === 2) {
    const [a, b] = sorted;
    if (a === 'piano' && b === 'guzheng') {
      setSlot('piano', -0.52, -0.78, 0.12);
      setSlot('guzheng', 0.46, 0.78, -0.10);
    } else if (a === 'piano') {
      setSlot('piano', -0.68, -0.44, 0.16);
      setSlot(b, 1.24, 0.36, -0.24);
    } else if (a === 'guzheng' && b === 'dizi') {
      setSlot('guzheng', -0.44, -0.40, 0.10);
      setSlot('dizi', 0.56, 0.62, -0.14);
    } else if (b === 'guzheng') {
      setSlot(a, -0.98, -0.46, 0.22);
      setSlot('guzheng', 0.54, 0.56, -0.14);
    } else {
      setSlot(a, -1.06, -0.06, 0.22);
      setSlot(b, 1.06, 0.06, -0.22);
    }
    return out;
  }

  if (n === 3) {
    const [back, fl, fr] = sorted;
    setSlot(back, 0.0, -0.86, 0.0);
    if (fl === 'guzheng' && fr === 'dizi') {
      setSlot('guzheng', -0.78, 0.72, 0.12);
      setSlot('dizi', 1.18, 1.00, -0.18);
    } else {
      setSlot(fl, fl === 'guzheng' ? -1.04 : -1.46, fl === 'guzheng' ? 0.68 : 0.52, 0.26);
      setSlot(fr, fr === 'guzheng' ? 1.04 : 1.46, fr === 'guzheng' ? 0.68 : 0.52, -0.26);
    }
    return out;
  }

  if (n === 4) {
    const [b1, b2, f1, f2] = sorted;
    if (b1 === 'piano') {
      setSlot('piano', -0.66, -0.94, 0.14);
      setSlot(b2, 1.38, -0.76, -0.28);
    } else {
      setSlot(b1, -1.18, -0.76, 0.22);
      setSlot(b2, 1.18, -0.76, -0.22);
    }
    if (f1 === 'guzheng' && f2 === 'dizi') {
      setSlot('guzheng', -0.76, 0.76, 0.12);
      setSlot('dizi', 1.18, 1.06, -0.18);
    } else {
      setSlot(f1, f1 === 'guzheng' ? -1.00 : -1.44, f1 === 'guzheng' ? 0.74 : 0.64, 0.28);
      setSlot(f2, f2 === 'guzheng' ? 1.00 : 1.38, f2 === 'guzheng' ? 0.74 : 0.66, -0.26);
    }
    return out;
  }

  if (n === 5) {
    const [bc, bl, br, fl, fr] = sorted;
    setSlot(bc, 0.0, -0.98, 0.0);
    setSlot(bl, -1.66, -0.74, 0.32);
    setSlot(br, 1.66, -0.74, -0.32);
    if (fl === 'guzheng' && fr === 'dizi') {
      setSlot('guzheng', -0.74, 0.84, 0.12);
      setSlot('dizi', 1.18, 1.12, -0.18);
    } else {
      setSlot(fl, fl === 'guzheng' ? -0.98 : -1.36, 0.74, 0.26);
      setSlot(fr, fr === 'guzheng' ? 0.98 : 1.36, 0.74, -0.26);
    }
    return out;
  }

  if (n === 6) {
    // Keep Guzheng in center/front rather than outer +-2.08 wings, and split Piano+Drums cleanly in back row
    if (has('piano') && has('drums')) {
      const rest = sorted.filter(id => id !== 'piano' && id !== 'drums');
      const gzIdx = rest.indexOf('guzheng');
      const fc = gzIdx >= 0 ? rest.splice(gzIdx, 1)[0] : rest.pop();
      setSlot('piano', -0.92, -1.04, 0.14, 0.58);
      setSlot('drums', +0.86, -1.06, -0.14, 0.58);
      if (rest[0]) setSlot(rest[0], -1.86, -0.16, 0.34, 0.66);
      if (rest[1]) setSlot(rest[1], +1.86, -0.16, -0.34, 0.66);
      if (rest[2]) setSlot(rest[2], -1.48, 0.86, 0.24, 0.66);
      if (fc) setSlot(fc, fc === 'guzheng' ? 0.24 : 0.85, 1.02, -0.06, fc === 'guzheng' ? 0.54 : 0.66);
      return out;
    }
    const pool = [...sorted];
    const gzIdx = pool.indexOf('guzheng');
    const fc = gzIdx >= 0 ? pool.splice(gzIdx, 1)[0] : pool.pop();
    const [bc, bl, br, ml, mr] = pool;
    setSlot(bc, 0.0, -1.02, 0.0);
    setSlot(bl, -1.58, -0.80, 0.28);
    setSlot(br, 1.58, -0.80, -0.28);
    setSlot(ml, -1.94, 0.34, 0.36);
    setSlot(mr, 1.94, 0.34, -0.36);
    setSlot(fc, 0.0, 1.04, 0.0);
    return out;
  }

  // Full 8-Instrument Grand Symphony Orchestra + Drum Riser (collision-free staggered wings inside r <= 2.55m dais)
  if (n === 8 && has('piano') && has('drums') && has('harp') && has('horn') && has('violin') && has('guitar') && has('guzheng') && has('dizi')) {
    setSlot('piano', -0.92, -1.06, 0.14, 0.56);
    setSlot('drums', +0.76, -1.10, -0.12, 0.56);
    setSlot('harp', -1.86, -0.56, 0.34, 0.64);
    setSlot('horn', +1.72, -0.56, -0.30, 0.62);
    setSlot('violin', -1.92, 0.46, 0.36, 0.64);
    setSlot('guitar', +2.14, 0.46, -0.40, 0.72);
    setSlot('guzheng', -0.56, 0.98, 0.08, 0.52);
    setSlot('dizi', +1.06, 1.14, -0.18, 0.58);
    return out;
  }

  // Any 7-Instrument Symphony Orchestra (supports both with-drums and legacy without-drums with zero collisions)
  if (n === 7) {
    if (!has('drums') && has('piano') && has('harp') && has('horn') && has('violin') && has('guitar') && has('guzheng') && has('dizi')) {
      setSlot('piano', 0.0, -1.02, 0.0, 0.64);
      setSlot('harp', -1.56, -0.84, 0.28, 0.70);
      setSlot('horn', 1.56, -0.80, -0.28, 0.70);
      setSlot('violin', -1.98, 0.34, 0.36, 0.66);
      setSlot('guitar', 1.98, 0.36, -0.34, 0.74);
      setSlot('guzheng', -0.62, 0.96, 0.08, 0.54);
      setSlot('dizi', 1.10, 1.14, -0.18, 0.60);
      return out;
    }
    // Reuse exact collision-free 8-slot orchestral template for any 7-piece subset (e.g. 8-piece minus 1)
    const eightSlots = {
      piano:   [-0.92, -1.06,  0.14, 0.58],
      drums:   [+0.78, -1.10, -0.12, 0.58],
      harp:    [-1.86, -0.56,  0.34, 0.66],
      horn:    [+1.72, -0.56, -0.30, 0.64],
      violin:  [-1.92,  0.46,  0.36, 0.66],
      guitar:  [+2.14,  0.46, -0.40, 0.74],
      guzheng: [-0.56,  0.98,  0.08, 0.53],
      dizi:    [+1.06,  1.14, -0.18, 0.60]
    };
    const fallbackCoords = Object.values(eightSlots);
    const usedSlots = new Set();
    sorted.forEach(id => {
      if (eightSlots[id]) {
        const [x, z, rotY, sc] = eightSlots[id];
        setSlot(id, x, z, rotY, sc);
        usedSlots.add(id);
      }
    });
    const freeCoords = Object.entries(eightSlots).filter(([k]) => !usedSlots.has(k)).map(([, v]) => v);
    let fi = 0;
    sorted.forEach(id => {
      if (!out.has(id)) {
        const [x, z, rotY, sc] = freeCoords[fi++] || fallbackCoords[fi % fallbackCoords.length];
        setSlot(id, x, z, rotY, sc);
      }
    });
    return out;
  }

  // Generic N >= 7 fallback arc for future plugin instruments
  sorted.forEach((id, i) => {
    const t = n > 1 ? i / (n - 1) : 0.5;
    const ang = (t - 0.5) * Math.PI * 0.92;
    const r = i % 2 === 0 ? 1.85 : 1.15;
    setSlot(id, Math.sin(ang) * r, -Math.cos(ang) * r + 0.15, -ang * 0.55);
  });
  return out;
}

function getCameraFov(aspect) {
  if (aspect < 0.60) return 48;
  if (aspect < 0.85) return 45;
  return 41.5;
}

export class ConcertStage3D {
  constructor(containerEl, { abortSignal, initialTheme = 'gold', initialInst = 'piano', onNoteOn, onNoteOff, onPedalToggle, onModelState, onContextLost, onContextRestored, onHotspotsFrame } = {}) {
    this.containerEl = containerEl;
    this.abortSignal = abortSignal;
    this.onNoteOn = onNoteOn || (() => {});
    this.onNoteOff = onNoteOff || (() => {});
    this.onPedalToggle = onPedalToggle || (() => {});
    this.onModelState = onModelState || (() => {});
    this.onContextLost = onContextLost || (() => {});
    this.onHotspotsFrame = onHotspotsFrame || null;

    this.isMobile = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;
    // Start the decoder itself before WebGL setup. Its promise is shared by
    // every GLB, including when a service worker serves the decoder files.
    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath(typeof WebAssembly === 'object' ? {
      js: './vendor/three/draco/gltf/draco_wasm_wrapper.js',
      wasm: './vendor/three/draco/gltf/draco_decoder.wasm'
    } : './vendor/three/draco/gltf/');
    this.dracoLoader.setWorkerLimit(this.isMobile ? 1 : 2);
    this.dracoLoader.preload();

    this.poolSize = this.isMobile ? 96 : 220;
    this._ownedTextures = [];
    this._envRenderTarget = null;
    this._envTargets = new Map();
    this._modelLastUsed = new Map();

    // Hoisted scratch objects to keep update() & interaction paths 100% GC-free
    this._tmpColor = new THREE.Color();
    this._starlightColor = new THREE.Color(0xfff6e0);
    this._tmpNeutralTarget = new THREE.Vector3();
    this._tmpCamOffset = new THREE.Vector3();
    this._tmpCamTarget = new THREE.Vector3();
    this._burstDummy = new THREE.Object3D();
    this._burstColor = new THREE.Color();

    this._smoothEnergy = 0;
    this._orbiting = false;
    this._hasPendingHover = false;
    this._pendingHoverX = 0;
    this._pendingHoverY = 0;
    this._canvasRect = null;
    this._shadowCooldown = 0;
    this._shadowDirty = true;
    this._frameTimeAvg = 16.6;
    this._slowFrames = 0;
    this._fastFrames = 0;
    this._dprScale = 1.0;
    this._particleQuality = 1.0;

    const bootInst = initialInst || 'piano';
    const bootTheme = normalizeVenueKey(initialTheme || 'gold');
    this.currentInst = bootInst;
    this.activeInsts = [bootInst];
    this._ensembleLayout = computeEnsembleFormation(this.activeInsts);
    this._transformAnimating = false;
    this.currentCamPreset = 'player';
    this.currentTheme = bootTheme;
    this.hudCollapsed = false;
    this.hudBottomPx = 140;
    this.hudScorePx = 0;
    this.directorMode = false;
    this._directorTimer = 0;
    this._directorIdx = 0;
    this._shortEnergy = 0;
    this._longEnergy = 0;
    this.tourVisible = false;
    this.isClosing = false;

    const theme = STAGE_THEMES.gold;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(theme.bg);
    this.scene.fog = new THREE.FogExp2(theme.fog, 0.020);

    const aspect = Math.max(0.3, window.innerWidth / Math.max(1, window.innerHeight));
    this.camera = new THREE.PerspectiveCamera(getCameraFov(aspect), aspect, 0.08, 120);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isMobile || window.devicePixelRatio < 2,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false
    });
    this.renderer.setPixelRatio(this._renderRatio());
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = theme.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Smart on-demand shadow updates cut GPU shadow passes by 50–80% with zero visual loss
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    containerEl.appendChild(this.renderer.domElement);
    this.updateCanvasRect();

    const ctxLostOpts = this.abortSignal ? { signal: this.abortSignal } : false;
    this.renderer.domElement.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      this.releaseActive3DDrag();
      this.onContextLost();
    }, ctxLostOpts);
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      if (this.isClosing) return;
      // Three re-uploads geometry and source textures, but the contents of
      // GPU-generated PMREM targets and cached shadow maps have been lost.
      // Old handles were invalidated by the loss. Never delete them on the new context.
      this._shaderJobs?.clear();
      this._envTargets.clear();
      this._pmrem = null;
      this.scene.environment = this.getOrCreateVenueEnvironment(this.currentTheme);
      this.renderer.shadowMap.needsUpdate = true;
      onContextRestored?.();
    }, ctxLostOpts);

    this.scene.environmentIntensity = 1.05;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxDistance = 13.8;
    this.controls.minDistance = 1.15;
    this.controls.maxPolarAngle = Math.PI * 0.492;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 0.68;

    // 4-Point Warm/Cool Concert Hall Hero Lighting Rig
    this.hemiLight = new THREE.HemisphereLight(theme.hemiSky, theme.hemiGround, 0.56);
    this.scene.add(this.hemiLight);

    const shadowRes = this.isMobile ? 1024 : 2048;
    this.keyLight = new THREE.DirectionalLight(theme.keyColor, theme.keyInt);
    this.keyLight.position.set(3.5, 6.0, 4.4);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.keyLight.shadow.camera.near = 0.8;
    this.keyLight.shadow.camera.far = 16;
    this.keyLight.shadow.camera.left = -3.1;
    this.keyLight.shadow.camera.right = 3.1;
    this.keyLight.shadow.camera.top = 3.1;
    this.keyLight.shadow.camera.bottom = -3.1;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.015;
    this.keyLight.shadow.radius = 2.6;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(theme.rimColor, theme.rimInt);
    this.rimLight.position.set(-4.8, 3.9, -3.8);
    this.scene.add(this.rimLight);

    this.coolFillLight = new THREE.DirectionalLight(theme.accent || theme.rimColor, 0.78);
    this.coolFillLight.position.set(4.5, 2.7, -3.9);
    this.scene.add(this.coolFillLight);

    this.lidWarmLight = new THREE.PointLight(theme.warmColor, theme.warmInt, 9.5, 1.35);
    this.lidWarmLight.position.set(-0.35, 1.62, 0.72);
    this.scene.add(this.lidWarmLight);

    this.buildConcertStageArchitecture();

    // Single-Draw-Call Billboarded InstancedMesh for Musical Note Spark Bursts
    this._sparkTexture = this.createSoftGlowTexture(128, 0.14);
    this._buildBurstPool();

    // Instrument containers & modular rig controller
    this.models = Object.fromEntries(getInstrumentIds().map(id => [id, null]));
    this.modelPromises = new Map();
    this._modelPrefetches = new Map();
    this._heroBootComplete = false;
    this._deferredVenueKey = bootTheme;
    this._deferredVenueTimer = null;
    this.invisibleMat = new THREE.MeshBasicMaterial({ visible: false });
    this.rigs = new InstrumentRigController(this.invisibleMat, (wp, hex) => this.spawnBurst(wp, hex));

    // GLTF + Local Offline Draco WASM Loader (shared by hero instruments & concert hall venues)
    this.loader = new GLTFLoader();
    this.loader.setDRACOLoader(this.dracoLoader);

    // Grand Concert Hall 3D Architectural Venue Controller (6 venues + sky dome + volumetric beams + particles)
    this.venue = new StageVenueController(this.scene, this.loader, {
      isMobile: this.isMobile,
      reducedMotion: this.reducedMotion,
      initialTheme: bootTheme,
      onVenueReady: (_, entry) => this._warmShaders(entry.group),
      abortSignal: this.abortSignal
    });
    // Defer the probe until the first frame so it doesn't block Draco startup.
    this.setStageTheme(bootTheme, { deferGlb: true });

    // Camera tween
    this.camGoalPos = new THREE.Vector3();
    this.camGoalTarget = new THREE.Vector3();
    this.camTweening = false;
    this.applyCameraPreset('player', true);

    this.controls.addEventListener('start', () => {
      this.camTweening = false;
      this._orbiting = true;
      this._hasPendingHover = false;
      this.containerEl.classList.remove('hover-playable');
    });
    this.controls.addEventListener('end', () => {
      this._orbiting = false;
    });

    // Raycasting & 3D glissando
    this.raycaster = new THREE.Raycaster();
    this.pointerNDC = new THREE.Vector2();
    this.isDraggingPlayable = false;
    this.active3DMidi = null;
    this.active3DInst = null;
    this._active3DPointerId = null;
    this.bindPointerEvents();

    // Give the instrument first access to Draco. On multi-worker devices,
    // overlap the venue decode with the instrument's texture and rig setup.
    const hero = this.ensureModelLoaded(bootInst);
    this._firstDrawDeadline = performance.now() + 140;
    this._deferredVenueTimer = setTimeout(() => this._mountDeferredVenue(), this.isMobile ? 450 : 64);
    hero.finally(() => this._mountDeferredVenue());
  }

  _mountDeferredVenue() {
    if (this.isClosing) return;
    if (this._deferredVenueTimer) {
      clearTimeout(this._deferredVenueTimer);
      this._deferredVenueTimer = null;
    }
    if (this._heroBootComplete) return;
    this._heroBootComplete = true;
    const key = this._deferredVenueKey || this.currentTheme;
    this._deferredVenueKey = null;
    if (key && this.venue) {
      this.venue.ensureVenueLoaded(key);
    }
  }

  getCanvas() {
    return this.renderer?.domElement || null;
  }

  updateCanvasRect() {
    const canvas = this.renderer?.domElement;
    if (!canvas) return;
    this._canvasRect = canvas.getBoundingClientRect();
  }

  createSoftGlowTexture(size = 128, coreRadius = 0.14) {
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    const c = size * 0.5;
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(coreRadius, 'rgba(255, 252, 240, 0.92)');
    grad.addColorStop(0.42, 'rgba(255, 240, 210, 0.34)');
    grad.addColorStop(0.74, 'rgba(255, 225, 180, 0.08)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    this._ownedTextures.push(tex);
    return tex;
  }

  createHaloRingTexture(size = 256) {
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    const c = size * 0.5;
    const grad = ctx.createRadialGradient(c, c, c * 0.52, c, c, c);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.22)');
    grad.addColorStop(0.56, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.72, 'rgba(255, 255, 255, 0.30)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    this._ownedTextures.push(tex);
    return tex;
  }

  // Staggered stone/wood courses under the galleries. Repeat in world
  // units so a distant ensemble shot doesn't stretch the floor pattern.
  paintFloor(key, palette) {
    const texture = this.floorMat.map;
    const g = texture.image.getContext('2d');
    const wood = ['baroque_library', 'spring_sakura', 'moon_sakura'].includes(key);
    const rows = wood ? 16 : 6, columns = wood ? 3 : 6;
    const width = 512 / columns, height = 512 / rows;
    const color = hex => '#' + hex.toString(16).padStart(6, '0');
    g.fillStyle = '#0a070d';
    g.fillRect(0, 0, 512, 512);
    for (let row = 0; row < rows; row++) {
      for (let col = -1; col < columns; col++) {
        const x = (col + .5*(row%2))*width, y = row*height;
        const tone = Math.sin(row*19 + (col < 0 ? columns-1 : col)*7);
        g.fillStyle = color(palette.floor);
        g.fillRect(x+1, y+1, width-2, height-2);
        g.fillStyle = color(palette.ring);
        g.globalAlpha = .065 + .036*tone;
        g.fillRect(x+1, y+1, width-2, height-2);
        g.globalAlpha = .22;
        g.fillRect(x+1, y+1, width-2, 1);
        if (wood) {
          g.globalAlpha = .045;
          for (let i = 0; i < 6; i++) {
            g.fillRect(x+2, y+height*(.5+.42*Math.sin(i*7+tone)), width-4, 1);
          }
        } else {
          g.globalAlpha = .55;
          g.save();
          g.translate(x, y);
          g.rotate(Math.PI/4);
          g.fillRect(-3, -3, 6, 6);
          g.restore();
        }
        g.globalAlpha = 1;
      }
    }
    texture.needsUpdate = true;
  }

  // One reusable top-disc texture. The marquetry is painted only on a venue
  // change, so fine linework survives camera zoom without extra scene nodes.
  paintDais(key, palette) {
    const canvas = this.daisMat.map.image;
    const g = canvas.getContext('2d');
    const css = hex => `#${hex.toString(16).padStart(6, '0')}`;
    const tau = Math.PI * 2;
    const [bays, motif, wood] = {
      gold: [24, 'lancet', false], moon_sakura: [20, 'blossom', true],
      mirror_lake: [32, 'compass', false], emerald: [24, 'lattice', false],
      spring_sakura: [16, 'blossom', true], baroque_library: [20, 'scroll', true]
    }[key];
    g.save();
    g.scale(canvas.width / 1024, canvas.width / 1024);
    g.translate(512, 512);
    g.fillStyle = css(palette.dais || palette.floor);
    g.fillRect(-512, -512, 1024, 1024);
    const ink = css(palette.ring);
    const circle = (x, y, r) => {
      g.beginPath(); g.arc(x, y, r, 0, tau); g.stroke();
    };
    g.save();
    g.beginPath(); g.arc(0, 0, 373, 0, tau); g.clip();
    g.rotate(wood ? -.34 : .53);
    if (wood) {
      for (let i = -12; i < 12; i++) {
        g.fillStyle = i % 2 ? '#08041140' : '#ffd09309';
        g.fillRect(-512, i*36, 1024, 36);
        g.fillStyle = '#120a1399';
        g.fillRect(-512, i*36, 1024, 2);
        g.fillRect(Math.sin(i*3.71)*303, i*36, 2, 36);
      }
    }
    for (let i = 0; i < 260; i++) {
      const y = Math.sin(i*31.7)*387;
      g.strokeStyle = i%3 ? '#00000029' : '#ffebb713';
      g.lineWidth = i%4 + .6;
      g.beginPath(); g.moveTo(-420, y);
      const sway = (wood ? 6 : 108) * Math.cos(i*3.2);
      g.bezierCurveTo(-120, y+sway, 120, y-sway, 420, y+sway*.3);
      g.stroke();
    }
    g.restore();
    const shade = g.createRadialGradient(0, 0, 60, 0, 0, 512);
    shade.addColorStop(0, '#05021165'); shade.addColorStop(.65, '#00000004');
    shade.addColorStop(.76, '#05020c88'); shade.addColorStop(.95, '#09061220'); shade.addColorStop(1, '#00000099');
    g.fillStyle = shade; g.fillRect(-512,-512,1024,1024);
    g.strokeStyle = ink;
    g.lineWidth = 2.4;
    g.globalAlpha = .6;
    for (const r of [364, 378, 386, 476, 490, 504]) circle(0, 0, r);
    const w = Math.PI*430/bays;
    for (let i=0; i<bays; i++) {
      g.save(); g.rotate(i*tau/bays); g.translate(0, 431);
      g.globalAlpha = .46;
      g.lineWidth = 2.6;
      g.beginPath(); g.moveTo(-w, 0);
      if (motif === 'lancet') {
        for (const s of [-1, 1]) {
          g.moveTo(0, -36);
          g.quadraticCurveTo(44*s, -7, 16*s, 23);
          g.lineTo(0, 35);
          g.moveTo(s*w, 0);
          g.quadraticCurveTo(34*s, -25, s*18, -12);
          g.moveTo(s*w, 0);
          g.quadraticCurveTo(34*s, 25, s*18, 12);
        }
      } else if (motif === 'lattice') {
        for (const y of [-1, 1]) {
          g.moveTo(-w, 0); g.lineTo(-w*.55, 0); g.lineTo(-w*.55, y*26);
          g.lineTo(w*.55, y*26); g.lineTo(w*.55, 0); g.lineTo(w, 0);
          g.moveTo(-32, 0); g.lineTo(0, y*35); g.lineTo(32, 0);
        }
      } else if (motif === 'compass') {
        g.lineTo(-9,-6); g.lineTo(0,i%4 ? -26 : -65); g.lineTo(9,-6);
        g.lineTo(w,0); g.lineTo(9,6); g.lineTo(0,36); g.lineTo(-9,6); g.closePath();
      } else {
        for (const s of [-1, 1]) {
          g.moveTo(-w,0);
          g.bezierCurveTo(-w*.6,s*6,-w*.48,s*38,0,s*38);
          g.bezierCurveTo(w*.48,s*38,w*.6,s*6,w,0);
          if (motif === 'scroll') {
            g.moveTo(s*w,0); g.bezierCurveTo(s*25,-s*55,s*14,s*32,s*39,s*4);
          }
        }
      }
      g.stroke();
      if (motif === 'blossom') {
        g.strokeStyle = css(palette.accent);
        for (let j=0; j<5; j++) {
          g.rotate(tau/5);
          g.beginPath(); g.moveTo(0,0); g.bezierCurveTo(-17,26,17,26,0,0); g.stroke();
        }
      }
      g.globalAlpha=.8; g.fillStyle=ink; g.rotate(Math.PI/4); g.fillRect(-4,-4,8,8);
      g.restore();
    }
    g.restore();
    this.daisMat.map.needsUpdate = true;
  }

  buildConcertStageArchitecture() {
    const theme = STAGE_THEMES.gold;
    // Both the floor and the dais use one map-only Standard shader variant.
    const tile = document.createElement('canvas');
    tile.width = tile.height = 512;
    const floorMap = new THREE.CanvasTexture(tile);
    floorMap.colorSpace = THREE.SRGBColorSpace;
    floorMap.wrapS = floorMap.wrapT = THREE.RepeatWrapping;
    floorMap.repeat.set(16, 16);
    floorMap.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    this.floorMat = new THREE.MeshStandardMaterial({
      metalness: .13, roughness: .48, map: floorMap, envMapIntensity: .28
    });
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(48, 72), this.floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = STAGE_Y - 0.115;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    this.lowerDaisMat = new THREE.MeshStandardMaterial({ color: theme.floor, metalness: 0.24, roughness: 0.48, envMapIntensity: 0.82 });
    const lowerDais = new THREE.Mesh(new THREE.CylinderGeometry(2.68, 2.84, 0.056, 72), this.lowerDaisMat);
    lowerDais.position.y = STAGE_Y - 0.087;
    lowerDais.receiveShadow = true;
    this.scene.add(lowerDais);

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = this.isMobile ? 768 : 1024;
    const marquetry = new THREE.CanvasTexture(canvas);
    marquetry.colorSpace = THREE.SRGBColorSpace;
    marquetry.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    this.daisMat = new THREE.MeshStandardMaterial({ map: marquetry, metalness: 0.22, roughness: 0.44, envMapIntensity: 0.85 });
    const dais = new THREE.Mesh(new THREE.CylinderGeometry(2.38, 2.48, 0.058, 72), this.daisMat);
    dais.position.y = STAGE_Y - 0.031;
    dais.receiveShadow = true;
    this.scene.add(dais);

    this.ringMat = new THREE.MeshStandardMaterial({ color: theme.ring, metalness: 0.90, roughness: 0.19, envMapIntensity: 1.48 });
    const trim = mergeGeometries([
      new THREE.TorusGeometry(2.382, .011, 5, 96).rotateX(Math.PI/2).translate(0,-.004,0),
      new THREE.TorusGeometry(2.684, .013, 5, 96).rotateX(Math.PI/2).translate(0,-.060,0),
      new THREE.RingGeometry(1.74, 1.758, 96).rotateX(-Math.PI/2),
      new THREE.RingGeometry(2.26, 2.275, 96).rotateX(-Math.PI/2)
    ]);
    this.brassFloorRing = new THREE.Mesh(trim, this.ringMat);
    this.brassFloorRing.position.y = STAGE_Y;
    this.scene.add(this.brassFloorRing);

    const haloTex = this.createHaloRingTexture(256);
    this.haloMat = new THREE.MeshBasicMaterial({
      color: theme.ring, map: haloTex, transparent: true, opacity: 0.22,
      depthWrite: false, blending: THREE.AdditiveBlending
    });
    this.stageHalo = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 7.2), this.haloMat);
    this.stageHalo.rotation.x = -Math.PI / 2;
    this.stageHalo.position.y = STAGE_Y - 0.111;
    this.scene.add(this.stageHalo);

    this.haloPulseMat = new THREE.MeshBasicMaterial({
      color: theme.accent || theme.ring, transparent: true, opacity: 0.14,
      depthWrite: false, blending: THREE.AdditiveBlending
    });
    this.haloPulseRing = new THREE.Mesh(new THREE.RingGeometry(2.39, 2.52, 84), this.haloPulseMat);
    this.haloPulseRing.rotation.x = -Math.PI / 2;
    this.haloPulseRing.position.y = STAGE_Y - 0.056;
    this.scene.add(this.haloPulseRing);
  }

  _buildBurstPool() {
    const geo = new THREE.PlaneGeometry(1, 1);
    this.burstMat = new THREE.MeshBasicMaterial({
      map: this._sparkTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      forceSinglePass: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });
    this.burstMesh = new THREE.InstancedMesh(geo, this.burstMat, this.poolSize);
    this.burstMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.burstMesh.frustumCulled = false;
    this.burstMesh.count = 0;
    this.burstMesh.visible = false;
    this.burstMesh.renderOrder = 4;
    // Pre-allocate instanceColor buffer at startup so first note press triggers zero shader recompile
    this._burstColor.setHex(0xf4c672);
    this.burstMesh.setColorAt(0, this._burstColor);
    if (this.burstMesh.instanceColor) {
      this.burstMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.burstMesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.burstMesh);

    this.burstPool = new Array(this.poolSize);
    this.poolCursor = 0;
    for (let i = 0; i < this.poolSize; i++) {
      this.burstPool[i] = {
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        color: new THREE.Color(0xf4c672),
        age: 0,
        maxLife: 0,
        baseScale: 0.11,
        swirlPhase: 0,
        swirlAmp: 0
      };
    }
  }

  createConcertEnvironment(rendererRef, paletteKey = 'gold') {
    const pal = VENUE_ENV_PALETTES[paletteKey] || VENUE_ENV_PALETTES.gold;
    const pmrem = this._pmrem ??= new THREE.PMREMGenerator(rendererRef);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(pal.bg);

    const mkLightCard = (w, h, color, intensity, pos, rot) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide })
      );
      m.position.set(...pos); m.rotation.set(...rot);
      envScene.add(m);
    };
    // Overhead elongated rim-arch softbox: paints sweeping specular contour curves across piano lid & Les Paul carved archtop
    mkLightCard(13.5, 3.6, pal.top, 4.4, [0, 8.2, 2.6], [Math.PI * 0.44, 0, 0]);
    mkLightCard(8.5, 2.4, pal.rear, 2.8, [0, 7.6, -3.8], [Math.PI * 0.62, 0, 0]);
    // Diagonal key-edge softbox strips tinted to the active concert hall atmosphere
    mkLightCard(6.8, 8.5, pal.left, 2.2, [-8.4, 4.4, 2.8], [0, Math.PI * 0.36, 0]);
    mkLightCard(6.8, 6.2, pal.right, 3.5, [8.0, 4.5, 4.2], [0, -Math.PI * 0.34, 0]);
    // Front-upper pearl-catch softbox: illuminates Les Paul open-book headstock, pearl inlays & carved ebony belly from +Z
    mkLightCard(6.2, 3.4, pal.front, 2.35, [0.6, 4.2, 8.4], [Math.PI * 0.12, Math.PI, 0]);
    mkLightCard(5.2, 3.2, pal.left, 1.75, [-4.8, 3.0, 7.4], [0, Math.PI * 0.78, 0]);
    // Capture the opposite gallery in the existing reflection probe. Rear
    // lacquer and brass retain edge highlights throughout an orbit.
    mkLightCard(9, 1.85, pal.rear, 1.65, [0, 2.6, -8], [0, 0, 0]);
    mkLightCard(1.4, 6, pal.left, 1.4, [-6.6, 1.5, -5.6], [0, .8, 0]);
    // Stage-floor bounce tinted to active hall tone
    mkLightCard(12, 5, pal.bounce, 1.15, [0, -2.5, 5.4], [-Math.PI * 0.26, 0, 0]);

    // This Three release clamps cube faces to at least 256px. Skip the two
    // extra full-resolution blur passes on phones; retain roughness mipmaps.
    const rt = pmrem.fromScene(envScene, this.isMobile ? 0 : 0.028);
    envScene.traverse(obj => {
      if (obj.isMesh) { obj.geometry?.dispose?.(); obj.material?.dispose?.(); }
    });
    return rt;
  }

  getOrCreateVenueEnvironment(themeKey) {
    const key = VENUE_ENV_PALETTES[themeKey] ? themeKey : 'gold';
    let rt = this._envTargets.get(key);
    if (rt) {
      // Refresh LRU order
      this._envTargets.delete(key);
      this._envTargets.set(key, rt);
    } else {
      rt = this.createConcertEnvironment(this.renderer, key);
      this._envTargets.set(key, rt);
      this._trimEnvironmentCache();
    }
    this._envRenderTarget = rt;
    return rt.texture;
  }

  _trimEnvironmentCache() {
    // The active probe is always the last item, including after cache hits.
    while (this._envTargets.size > (this.isMobile ? 2 : 6)) {
      const oldest = this._envTargets.keys().next().value;
      this._envTargets.get(oldest).dispose();
      this._envTargets.delete(oldest);
    }
  }

  _disposeObjectTree(root) {
    if (!root) return;
    const geos = new Set();
    const mats = new Set();
    const texs = new Set();
    root.traverse(obj => {
      if (obj.isInstancedMesh) obj.dispose();
      if (obj.geometry && typeof obj.geometry.dispose === 'function') geos.add(obj.geometry);
      const list = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || m === this.invisibleMat) continue;
        mats.add(m);
        for (const val of Object.values(m)) {
          if (val && typeof val === 'object' && val.isTexture && typeof val.dispose === 'function') {
            texs.add(val);
          }
        }
      }
    });
    geos.forEach(g => g.dispose());
    texs.forEach(t => t.dispose());
    mats.forEach(m => m.dispose?.());
  }

  _evictStaleModelsLRU() {
    const activeSet = new Set(this.activeInsts);
    const maxCached = this.isMobile ? Math.max(2, activeSet.size) : Math.max(4, activeSet.size);
    const loadedIds = Object.keys(this.models).filter(id => !!this.models[id]);
    if (loadedIds.length <= maxCached) return;
    const inactive = loadedIds
      .filter(id => !activeSet.has(id))
      .sort((a, b) => (this._modelLastUsed.get(a) || 0) - (this._modelLastUsed.get(b) || 0));
    let excess = loadedIds.length - maxCached;
    for (let i = 0; i < inactive.length && excess > 0; i++) {
      const id = inactive[i];
      const m = this.models[id];
      if (!m) continue;
      this.scene.remove(m);
      this.rigs.disposeRig(id);
      this._disposeObjectTree(m);
      this.models[id] = null;
      this.modelPromises.delete(id);
      excess--;
    }
  }

  _syncInstrumentLighting() {
    const spec = this.venue?.getActiveSpec?.();
    const baseEnv = spec?.stagePalette?.envInt ?? 1.12;
    const isEnsemble = this.activeInsts.length > 1;
    const isGuitar = !isEnsemble && this.currentInst === 'guitar';
    this.scene.environmentIntensity = baseEnv + (isGuitar ? 0.16 : (isEnsemble && this.activeInsts.includes('guitar') ? 0.10 : 0.0));
    if (this.lidWarmLight) {
      if (isEnsemble) {
        this.lidWarmLight.position.set(0.0, 2.05, 1.20);
      } else if (isGuitar) {
        this.lidWarmLight.position.set(0.55, 1.32, 1.48);
      } else {
        this.lidWarmLight.position.set(-0.35, 1.62, 0.72);
      }
    }
    if (this.keyLight?.shadow?.camera) {
      const span = isEnsemble ? 4.3 : 3.1;
      const sc = this.keyLight.shadow.camera;
      if (sc.right !== span) {
        sc.left = -span;
        sc.right = span;
        sc.top = span;
        sc.bottom = -span;
        sc.updateProjectionMatrix();
      }
    }
  }

  setStageTheme(themeKey, { deferGlb = false } = {}) {
    const canonicalKey = normalizeVenueKey(themeKey);
    const baseTheme = STAGE_THEMES[canonicalKey] || STAGE_THEMES.gold;
    this.currentTheme = canonicalKey;

    if (deferGlb) {
      this._deferredVenueKey = canonicalKey;
    } else {
      if (this._deferredVenueTimer) {
        clearTimeout(this._deferredVenueTimer);
        this._deferredVenueTimer = null;
      }
      this._heroBootComplete = true;
      this._deferredVenueKey = null;
    }

    const venueSpec = this.venue ? this.venue.setVenue(canonicalKey, { loadGlb: !deferGlb }) : null;
    const p = venueSpec?.stagePalette || baseTheme;

    this.scene.background.setHex(p.bg ?? baseTheme.bg);
    this.scene.fog.color.setHex(venueSpec?.fogColor ?? baseTheme.fog);
    this.scene.fog.density = venueSpec?.fogDensity ?? 0.018;

    const isMirrorLake = !!venueSpec?.useMirrorLake;
    if (this.floor) this.floor.visible = !isMirrorLake;
    if (this.stageHalo) this.stageHalo.visible = !isMirrorLake;
    if (this.lowerDaisMat) {
      this.lowerDaisMat.color.setHex(p.floor ?? baseTheme.floor);
      this.lowerDaisMat.roughness = isMirrorLake ? 0.15 : 0.48;
      this.lowerDaisMat.metalness = isMirrorLake ? 0.36 : 0.24;
      this.lowerDaisMat.envMapIntensity = isMirrorLake ? 1.32 : 0.82;
    }
    if (this.daisMat) {
      if (this._paintedTheme !== canonicalKey) {
        if (!isMirrorLake) this.paintFloor(canonicalKey, p);
        this.paintDais(canonicalKey, p);
        this._paintedTheme = canonicalKey;
      }
      this.daisMat.roughness = isMirrorLake ? 0.29 : 0.49;
      this.daisMat.metalness = isMirrorLake ? 0.38 : 0.22;
      this.daisMat.envMapIntensity = isMirrorLake ? 1.38 : 0.85;
    }
    this.ringMat.color.setHex(p.ring ?? baseTheme.ring);
    if (this.ringMat.emissive) {
      this.ringMat.emissive.setHex(isMirrorLake ? (p.ring ?? 0xf6cf7c) : 0x000000);
      this.ringMat.emissiveIntensity = isMirrorLake ? 1.05 : 0.0;
    }
    this.haloMat.color.setHex(p.ring ?? baseTheme.ring);
    if (this.haloPulseMat) this.haloPulseMat.color.setHex(p.accent ?? baseTheme.accent ?? baseTheme.ring);

    this.hemiLight.color.setHex(p.hemiSky ?? baseTheme.hemiSky);
    this.hemiLight.groundColor.setHex(p.hemiGround ?? baseTheme.hemiGround);
    this.hemiLight.intensity = p.hemiInt ?? baseTheme.hemiInt ?? 0.42;

    this.keyLight.color.setHex(p.keyColor ?? baseTheme.keyColor);
    this.keyLight.intensity = p.keyInt ?? baseTheme.keyInt;
    if (p.keyPos) this.keyLight.position.set(p.keyPos[0], p.keyPos[1], p.keyPos[2]);
    else this.keyLight.position.set(3.5, 6.0, 4.4);

    this.rimLight.color.setHex(p.rimColor ?? baseTheme.rimColor);
    this.rimLight.intensity = p.rimInt ?? baseTheme.rimInt;
    if (p.rimPos) this.rimLight.position.set(p.rimPos[0], p.rimPos[1], p.rimPos[2]);
    else this.rimLight.position.set(-4.8, 3.9, -3.8);

    if (this.coolFillLight) {
      this.coolFillLight.color.setHex(p.fillColor ?? p.accent ?? baseTheme.rimColor);
      this.coolFillLight.intensity = p.fillInt ?? 0.62;
    }
    this.lidWarmLight.color.setHex(p.warmColor ?? baseTheme.warmColor);
    this.lidWarmLight.intensity = p.warmInt ?? baseTheme.warmInt;
    this.renderer.toneMappingExposure = venueSpec?.exposure ?? baseTheme.exposure;
    if (!deferGlb || this.scene.environment) {
      this.scene.environment = this.getOrCreateVenueEnvironment(canonicalKey);
    }
    this.baseLighting={rim:this.rimLight.intensity,fill:this.coolFillLight.intensity,warm:this.lidWarmLight.intensity};
    this._syncInstrumentLighting();
    this.requestShadowRefresh();
  }

  requestShadowRefresh() {
    this._shadowDirty = true;
  }

  setAutoOrbit(enabled) {
    this.controls.autoRotate = !!enabled && !this.reducedMotion;
  }

  setDirectorMode(enabled) {
    this.directorMode = !!enabled && !this.reducedMotion;
    this._directorTimer = 0;
    this.controls.autoRotate = this.directorMode;
    this.controls.autoRotateSpeed = this.directorMode ? 0.48 : 0.68;
  }

  setTourVisible(visible) {
    this.tourVisible = !!visible;
  }

  setGuzhengMidis(midis) {
    this.rigs.setGuzhengMidis(midis);
  }

  setStringMidis(inst, midis) {
    this.rigs.setStringMidis(inst, midis);
  }

  setDiziFingering(mode) {
    const valid = this.rigs.setDiziFingering(mode);
    this.requestShadowRefresh();
    return valid;
  }

  getDiziFingering() {
    return this.rigs.getDiziFingering();
  }

  setHudMetrics({ collapsed, bottomPx, scorePx } = {}) {
    let changed = false;
    if (typeof collapsed === 'boolean' && this.hudCollapsed !== collapsed) {
      this.hudCollapsed = collapsed; changed = true;
    }
    if (typeof bottomPx === 'number' && Math.abs(this.hudBottomPx - bottomPx) > 32) {
      this.hudBottomPx = bottomPx; changed = true;
    }
    if (typeof scorePx === 'number' && Math.abs(this.hudScorePx - scorePx) > 28) {
      this.hudScorePx = scorePx; changed = true;
    }
    if (changed) this.applyCameraPreset(this.currentCamPreset, false);
  }

  prefetchInstrument(instId) {
    if (this.isClosing || !instId) return Promise.resolve(false);
    if (this.models[instId] || this.modelPromises.has(instId)) {
      return Promise.resolve(true);
    }
    const pending = this._modelPrefetches.get(instId);
    if (pending) return pending.then(Boolean);
    const url = getInstrument(instId)?.modelUrl;
    if (!url) return Promise.resolve(false);

    const opts = { priority: 'low', credentials: 'same-origin' };
    if (this.abortSignal) opts.signal = this.abortSignal;
    // Keep the in-flight bytes until first use, not just an HTTP cache hint.
    const bytes = fetch(url, opts)
      .then(resp => resp.ok ? resp.arrayBuffer() : null)
      .catch(() => null)
      .then(data => {
        if (!data) this._modelPrefetches.delete(instId);
        return data;
      });
    this._modelPrefetches.set(instId, bytes);
    return bytes.then(Boolean);
  }

  prefetchVenue(themeKey) {
    if (!this.isClosing && this.venue) {
      return this.venue.prefetchVenue(themeKey);
    }
    return Promise.resolve(false);
  }

  setHudCollapsed(collapsed) {
    this.setHudMetrics({ collapsed });
  }

  applyCameraPreset(preset = this.currentCamPreset, instant = false) {
    this.currentCamPreset = preset;
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const isEnsemble = this.activeInsts.length > 1;
    let spec;
    let isTallInst = false;

    if (isEnsemble) {
      const n = this.activeInsts.length;
      const spread = n <= 2 ? 0.88 : (n <= 4 ? 1.0 : 1.12);
      const ensembleCams = {
        player:  { pos: [0.0, 2.04 * spread, 5.88 * spread], target: [0.0, 0.28, -0.06] },
        closeup: { pos: [0.0, 1.34 * spread, 4.05 * spread], target: [0.0, 0.24, 0.24] },
        detail:  { pos: [3.10 * spread, 2.18 * spread, 3.62 * spread], target: [0.0, 0.26, -0.08] },
        stage:   { pos: [-3.35 * spread, 2.34 * spread, 4.92 * spread], target: [0.0, 0.30, -0.14] }
      };
      spec = ensembleCams[preset] || ensembleCams.player;
    } else {
      const def = getInstrument(this.currentInst);
      const cams = def?.cameras || getInstrument('piano').cameras;
      spec = cams[preset] || cams.player;
      isTallInst = this.currentInst === 'harp' || this.currentInst === 'guitar';
    }

    const isCloseup = preset === 'closeup';
    const vh = Math.max(320, window.innerHeight);
    const bottomFrac = this.hudCollapsed ? 0.04 : Math.min(0.40, this.hudBottomPx / vh);
    const topScoreFrac = this.isMobile ? Math.min(0.24, this.hudScorePx / vh) : 0;

    let distScale = 1.0;
    if (aspect < 0.60) distScale = isEnsemble ? (this.activeInsts.length >= 5 ? 1.76 : 1.50) : (isTallInst ? 1.44 : 1.64);
    else if (aspect < 0.85) distScale = isEnsemble ? (this.activeInsts.length >= 5 ? 1.42 : 1.30) : (isTallInst ? 1.28 : 1.38);
    else if (aspect < 1.15) distScale = 1.12;
    if (aspect < .5 && isEnsemble && this.activeInsts.length >= 5 && preset === 'player') {
      distScale = Math.min(1.97, distScale * .5 / aspect);
    }

    // Dynamically frame instrument(s) cleanly above bottom dock & below mobile score strip
    let hudShiftY = -(bottomFrac * (isTallInst ? 1.55 : 1.42)) + topScoreFrac * 0.45;
    if (this.hudCollapsed) hudShiftY = aspect < 0.85 ? -0.05 : 0.0;
    if (isCloseup) hudShiftY *= 0.55;

    // Zero-allocation camera framing math using hoisted scratch vectors
    const neutralTarget = this._tmpNeutralTarget.set(spec.target[0], spec.target[1], spec.target[2]);
    const offset = this._tmpCamOffset.set(spec.pos[0], spec.pos[1], spec.pos[2]).sub(neutralTarget).multiplyScalar(distScale);

    // Concert-hall vista elevation polish so moons, Milky Way, sakura canopy & clerestory shine in player/stage view
    if (isEnsemble && preset === 'player' && aspect >= 0.85) {
      offset.y *= 0.84;
    } else if (!isEnsemble && this.currentInst === 'piano' && preset === 'player') {
      if (aspect >= 0.85) {
        offset.y *= 0.56;
        offset.z *= 1.05;
      } else {
        offset.y *= 0.72;
      }
    } else if (!isEnsemble && this.currentInst === 'piano' && preset === 'stage' && aspect >= 0.85) {
      offset.y *= 0.72;
      offset.x *= 1.05;
      offset.z *= 1.05;
    }

    const target = this._tmpCamTarget.copy(neutralTarget);
    target.y += hudShiftY;

    this.camGoalTarget.copy(target);
    this.camGoalPos.copy(target).add(offset);
    this.camGoalPos.y -= hudShiftY * 0.12;

    if (instant || this.reducedMotion) {
      this.camera.position.copy(this.camGoalPos);
      this.controls.target.copy(this.camGoalTarget);
      this.camTweening = false;
    } else {
      this.camTweening = true;
    }
  }

  releaseActive3DDrag() {
    this.controls.enabled = true;
    this.isDraggingPlayable = false;
    this._active3DPointerId = null;
    if (this.active3DMidi !== null) {
      const prevMidi = this.active3DMidi;
      const prevInst = this.active3DInst;
      this.active3DMidi = null;
      this.active3DInst = null;
      this.onNoteOff(prevMidi, '3d', prevInst);
    }
  }

  getEnsembleStagePans() {
    const pans = {};
    this._ensembleLayout.forEach((slot, id) => {
      pans[id] = slot.pan;
    });
    return pans;
  }

  _applyInstantTransform(inst, model) {
    const slot = this._ensembleLayout.get(inst);
    if (!slot || !model) return;
    model.position.set(slot.x, slot.y, slot.z);
    model.rotation.y = slot.rotY;
    model.scale.setScalar(slot.scale);
    model.updateMatrixWorld(true);
  }

  _setModelVisible(model, visible) {
    // Three updates even invisible descendants' world matrices. Park unused
    // models outside the scene graph until the next switch or LRU eviction.
    model.visible = visible;
    if (visible && !model.parent) this.scene.add(model);
    else if (!visible && model.parent) model.removeFromParent();
  }

  async setEnsembleInstruments(instList, primaryInst = null, { instant = false } = {}) {
    const nextList = [...new Set((instList || []).filter(Boolean))];
    if (!nextList.length) nextList.push('piano');
    const prevSet = new Set(this.activeInsts);
    const nextSet = new Set(nextList);

    this.releaseActive3DDrag();
    this.activeInsts = nextList;
    this.currentInst = (primaryInst && nextSet.has(primaryInst)) ? primaryInst : nextList[0];
    this._ensembleLayout = computeEnsembleFormation(nextList);
    this._transformAnimating = !instant && !this.reducedMotion;

    for (const k in this.models) {
      const m = this.models[k];
      if (!m) continue;
      const shouldShow = nextSet.has(k);
      if (!shouldShow && prevSet.has(k)) {
        this.rigs.clearNotes(k, { immediate: true });
      }
      const wasHidden = !m.visible;
      this._setModelVisible(m, shouldShow);
      if (shouldShow && (instant || this.reducedMotion || wasHidden)) {
        this._applyInstantTransform(k, m);
      }
    }

    const now = performance.now();
    for (let i = 0; i < nextList.length; i++) this._modelLastUsed.set(nextList[i], now);
    this._syncInstrumentLighting();
    this.applyCameraPreset(this.currentCamPreset, instant);
    this.requestShadowRefresh();

    await Promise.all(nextList.map(id => this.ensureModelLoaded(id)));
    if (this.isClosing) return;

    const currentSet = new Set(this.activeInsts);
    for (const id of nextList) {
      if (currentSet.has(id) && this.models[id]) {
        const wasHidden = !this.models[id].visible;
        this._setModelVisible(this.models[id], true);
        if (wasHidden || instant || this.reducedMotion) {
          this._applyInstantTransform(id, this.models[id]);
        }
      }
    }
    this._evictStaleModelsLRU();
    this.requestShadowRefresh();
  }

  async setInstrument(inst) {
    return this.setEnsembleInstruments([inst], inst);
  }

  clearInstrumentVisuals(inst, { immediate = false } = {}) {
    if (!inst) return;
    this.rigs.clearNotes(inst, { immediate });
    this.requestShadowRefresh();
  }

  setSustainPedal(on) { this.rigs.setPedal('sustain', on); this.requestShadowRefresh(); }
  setSostenutoPedal(on) { this.rigs.setPedal('sostenuto', on); this.requestShadowRefresh(); }
  setUnaCordaPedal(on) { this.rigs.setPedal('unaCorda', on); this.requestShadowRefresh(); }

  spawnBurst(worldPos, colorHex) {
    if (this.reducedMotion) return;
    const isEnsemble = this.activeInsts.length >= 3;
    const count = isEnsemble ? (this.isMobile ? 2 : 3) : (this.isMobile ? 4 : 6);
    for (let i = 0; i < count; i++) {
      const slot = this.burstPool[this.poolCursor];
      this.poolCursor = (this.poolCursor + 1) % this.poolSize;

      const angle = Math.random() * Math.PI * 2;
      const spread = 0.008 + Math.random() * 0.018;
      slot.pos.set(
        worldPos.x + Math.cos(angle) * 0.025,
        worldPos.y + Math.random() * 0.02,
        worldPos.z + Math.sin(angle) * 0.025
      );

      this._tmpColor.setHex(colorHex);
      if (i % 3 === 0) this._tmpColor.lerp(this._starlightColor, 0.45);
      slot.color.copy(this._tmpColor);

      slot.baseScale = (this.isMobile ? 0.095 : 0.115) * (isEnsemble ? 0.84 : 1.0) * (0.65 + Math.random() * 0.7);
      slot.vel.set(Math.cos(angle) * spread, 0.024 + Math.random() * 0.032, Math.sin(angle) * spread);
      slot.age = 0;
      slot.maxLife = 0.52 + Math.random() * 0.38;
      slot.swirlPhase = Math.random() * Math.PI * 2;
      slot.swirlAmp = 0.004 + Math.random() * 0.006;
    }
  }

  triggerVisualNoteOn(midi, vel = 0.85, targetInst = null) {
    const inst=targetInst || this.currentInst;
    if(inst==='drums') this.drumPulse=Math.max(this.drumPulse||0,vel);
    else if(vel>.45) {
      this.featured=inst;
      this.featureTime=performance.now();
    }
    if (targetInst) {
      if (this.models[targetInst]?.visible) {
        this.rigs.triggerNoteOn(targetInst, midi, vel);
        if (SHADOW_MOVING_INSTS.has(targetInst)) this._shadowDirty = true;
      }
      return;
    }
    const targets = this.activeInsts.length > 0 ? this.activeInsts : [this.currentInst];
    let dirtyShadow = false;
    for (let i = 0; i < targets.length; i++) {
      const id = targets[i];
      if (this.models[id]?.visible) {
        this.rigs.triggerNoteOn(id, midi, vel);
        if (SHADOW_MOVING_INSTS.has(id)) dirtyShadow = true;
      }
    }
    if (dirtyShadow) this._shadowDirty = true;
  }

  triggerVisualNoteOff(midi, targetInst = null) {
    if (targetInst) {
      this.rigs.triggerNoteOff(targetInst, midi);
      if (this.models[targetInst]?.visible && SHADOW_MOVING_INSTS.has(targetInst)) this._shadowDirty = true;
      return;
    }
    const targets = this.activeInsts.length > 0 ? this.activeInsts : [this.currentInst];
    let dirtyShadow = false;
    for (let i = 0; i < targets.length; i++) {
      const id = targets[i];
      this.rigs.triggerNoteOff(id, midi);
      if (this.models[id]?.visible && SHADOW_MOVING_INSTS.has(id)) dirtyShadow = true;
    }
    if (dirtyShadow) this._shadowDirty = true;
  }

  polishMaterialsAndShadows(root, inst = '') {
    const isGuitar = inst === 'guitar';
    // One white texel per GLB keeps clear-coated, normal-mapped parts on the
    // same shader even when the bench lacks ORM or the lacquer lacks albedo.
    // Each model owns its fallback so LRU eviction never invalidates another.
    let white;
    root.traverse(obj => {
      if (!obj.isMesh) return;
      // Only major body/frame/stand/bow/drum meshes cast shadows; skip micro strings/keys/pins
      let shouldCast = !NO_SHADOW_MESH_RE.test(obj.name || '');
      if (shouldCast && obj.geometry) {
        if (!obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere();
        if ((obj.geometry.boundingSphere?.radius ?? 1) < 0.045) shouldCast = false;
      }
      obj.castShadow = shouldCast;
      obj.receiveShadow = true;
      const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];
        if (!mat) continue;
        if (mat.isMeshPhysicalMaterial && mat.normalMap && mat.clearcoat > 0 &&
            (!mat.map || !mat.aoMap || !mat.roughnessMap || !mat.metalnessMap)) {
          if (!white) {
            white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
            white.needsUpdate = true;
          }
          mat.map ??= white;
          mat.aoMap ??= white;
          mat.roughnessMap ??= white;
          mat.metalnessMap ??= white;
        }
        const metal = typeof mat.metalness === 'number' ? mat.metalness : 0;
        const rough = typeof mat.roughness === 'number' ? mat.roughness : 0.5;
        const hasCoat = typeof mat.clearcoat === 'number' && mat.clearcoat > 0.15;
        if (metal > 0.55) {
          // Dramatic 24K gold hardware / brass / pickup gleam (extra punch on Black-Gold Les Paul)
          mat.envMapIntensity = Math.max(isGuitar ? 1.92 : 1.58, mat.envMapIntensity || 1.58);
        } else if (rough < 0.34 || hasCoat) {
          // Highlight glossy black archtop curvature, clearcoat lacquer & mother-of-pearl shimmer
          mat.envMapIntensity = Math.max(isGuitar ? 1.78 : 1.45, mat.envMapIntensity || 1.45);
        } else {
          mat.envMapIntensity = Math.max(isGuitar ? 1.32 : 1.20, mat.envMapIntensity || 1.20);
        }
      }
    });
  }

  ensureModelLoaded(inst) {
    if (this.models[inst]) {
      this._modelLastUsed.set(inst, performance.now());
      return Promise.resolve(this.models[inst]);
    }
    if (this.modelPromises.has(inst)) return this.modelPromises.get(inst);

    const url = getInstrument(inst)?.modelUrl;
    if (!url) return Promise.resolve(null);
    this.onModelState(inst, 'loading', 0);
    const prefetch = this._modelPrefetches.get(inst);
    this._modelPrefetches.delete(inst);
    const promise = (async () => {
      let g;
      try {
        const bytes = await prefetch;
        if (this.isClosing) return null;
        const gltf = bytes
          ? await this.loader.parseAsync(bytes, THREE.LoaderUtils.extractUrlBase(url))
          : await this.loader.loadAsync(url, xhr => {
              if (xhr.lengthComputable && xhr.total > 0) {
                this.onModelState(inst, 'loading', Math.min(99, Math.round((xhr.loaded / xhr.total) * 100)));
              }
            });
        g = gltf.scene;
        if (this.isClosing) {
          this._disposeObjectTree(g);
          return null;
        }
        g.position.set(0, STAGE_Y, 0);
        g.rotation.y = 0;
        g.visible = this.activeInsts.includes(inst);
        this.polishMaterialsAndShadows(g, inst);
        this.rigs.rig(inst, g);
        addFloorContacts(g, inst);
        if (g.visible) {
          this.scene.add(g);
          this._warmShaders(g);
        }
        if (this._ensembleLayout.has(inst)) this._applyInstantTransform(inst, g);
        else g.updateMatrixWorld(true);
        this.models[inst] = g;
        this._modelLastUsed.set(inst, performance.now());
        this._evictStaleModelsLRU();
        this.requestShadowRefresh();
        this.onModelState(inst, 'ready', 100);
        return g;
      } catch (err) {
        if (g) {
          this.scene.remove(g);
          this.rigs.disposeRig(inst);
          this._disposeObjectTree(g);
          this.models[inst] = null;
        }
        this.modelPromises.delete(inst);
        if (!this.isClosing) {
          console.warn(`GLB load warning (${inst}):`, err);
          this.onModelState(inst, 'error', 0);
        }
        return null;
      }
    })();

    this.modelPromises.set(inst, promise);
    return promise;
  }

  hitTest3D(clientX, clientY) {
    const canvas = this.renderer?.domElement;
    if (!canvas) return null;
    let rect = this._canvasRect;
    if (!rect || !rect.width || !rect.height) {
      rect = canvas.getBoundingClientRect();
      this._canvasRect = rect;
    }
    if (!rect.width || !rect.height) return null;
    this.pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const targets = this.rigs.getHitboxesForInstruments(this.activeInsts);
    if (!targets.length) return null;
    const hits = this.raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;

    // Select closest hitbox, preferring raised black keys on the SAME instrument near a shared white/black edge
    let chosen = hits[0];
    const firstInst = chosen.object.userData?.inst;
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      if (h.object.userData?.isBlackKey && h.object.userData?.inst === firstInst && h.distance <= hits[0].distance + 0.045) {
        chosen = h;
        break;
      }
    }

    // Occlusion guard: reject hitboxes hidden strictly behind a closer opaque instrument body/lid
    if (!this._scratchVisibleModels) this._scratchVisibleModels = [];
    const visModels = this._scratchVisibleModels;
    visModels.length = 0;
    for (let i = 0; i < this.activeInsts.length; i++) {
      const m = this.models[this.activeInsts[i]];
      if (m && m.visible) visModels.push(m);
    }
    if (visModels.length > 0) {
      const bodyHits = this.raycaster.intersectObjects(visModels, true);
      for (let i = 0; i < bodyHits.length; i++) {
        const bh = bodyHits[i];
        if (!bh.object?.isMesh || bh.object.material === this.invisibleMat || !bh.object.visible) continue;
        // Ignore thin strings/keys/pedals/holes belonging to the chosen instrument itself; only block on closer opaque hull/lid
        if (bh.distance < chosen.distance - 0.085) {
          return null;
        }
        break;
      }
    }
    return chosen.object.userData;
  }

  bindPointerEvents() {
    const downOpts = this.abortSignal ? { capture: true, signal: this.abortSignal } : true;
    const moveOpts = this.abortSignal ? { signal: this.abortSignal, passive: true } : { passive: true };
    this.renderer.domElement.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const hit = this.hitTest3D(e.clientX, e.clientY);
      if (hit && hit.pedal) {
        e.stopImmediatePropagation();
        this.onPedalToggle(hit.pedal);
        return;
      }
      if (hit && hit.midi !== undefined) {
        e.stopImmediatePropagation();
        // Release any previous active 3D drag/note on re-entrant or multi-touch down
        if (this.active3DMidi !== null) {
          this.onNoteOff(this.active3DMidi, '3d', this.active3DInst);
          this.active3DMidi = null;
          this.active3DInst = null;
        }
        this.controls.enabled = false;
        this.isDraggingPlayable = true;
        this._active3DPointerId = e.pointerId;
        this.active3DMidi = hit.midi;
        this.active3DInst = hit.inst || null;
        this.onNoteOn(hit.midi, 0.90, '3d', hit.inst || null);
      }
    }, downOpts);

    this.renderer.domElement.addEventListener('pointermove', e => {
      if (this.isDraggingPlayable) {
        if (this._active3DPointerId !== null && e.pointerId !== this._active3DPointerId) return;
        const hit = this.hitTest3D(e.clientX, e.clientY);
        this.containerEl.classList.toggle('hover-playable', !!hit);
        const hitInst = hit?.inst || null;
        if (hit && hit.midi !== undefined && (hit.midi !== this.active3DMidi || hitInst !== this.active3DInst)) {
          if (this.active3DMidi !== null) this.onNoteOff(this.active3DMidi, '3d', this.active3DInst);
          this.active3DMidi = hit.midi;
          this.active3DInst = hitInst;
          this.onNoteOn(hit.midi, 0.85, '3d', hitInst);
        }
      } else if (!this.isMobile && !this._orbiting && e.buttons === 0) {
        this._hasPendingHover = true;
        this._pendingHoverX = e.clientX;
        this._pendingHoverY = e.clientY;
      }
    }, moveOpts);

    const releaseIfMatched = (e) => {
      if (this._active3DPointerId !== null && e && e.pointerId !== undefined && e.pointerId !== this._active3DPointerId) {
        return;
      }
      this.releaseActive3DDrag();
    };
    const releaseAll = () => this.releaseActive3DDrag();
    const onScroll = () => this.updateCanvasRect();

    const winOpts = this.abortSignal ? { signal: this.abortSignal } : undefined;
    const passiveOpts = this.abortSignal ? { signal: this.abortSignal, passive: true } : { passive: true };
    window.addEventListener('pointerup', releaseIfMatched, winOpts);
    window.addEventListener('pointercancel', releaseIfMatched, winOpts);
    window.addEventListener('blur', releaseAll, winOpts);
    window.addEventListener('scroll', onScroll, passiveOpts);
  }

  getPerfStats() {
    const info = this.renderer?.info;
    return {
      calls: info?.render?.calls ?? 0,
      triangles: info?.render?.triangles ?? 0,
      geometries: info?.memory?.geometries ?? 0,
      textures: info?.memory?.textures ?? 0,
      dpr: this.renderer?.getPixelRatio?.() ?? 1,
      frameMs: Number(this._frameTimeAvg.toFixed(2)),
      venue: this.currentTheme,
      venueLoaded: this.venue ? this.venue.isActiveVenueLoaded() : false,
      cachedVenues: this.venue ? this.venue.getCachedVenueCount() : 0,
      activeParticles: this.venue ? this.venue.getActiveParticleCount() : 0,
      activeInsts: [...this.activeInsts],
      visibleModels: Object.entries(this.models).filter(([, m]) => m?.visible).map(([k]) => k)
    };
  }

  // Let the GPU link new programs while input and the audio scheduler run.
  // Before the first environment probe, the full-scene pass covers new meshes.
  _warmShaders(root) {
    if (!root.visible || !this.scene.environment || this.isClosing ||
        !this.renderer.extensions.has('KHR_parallel_shader_compile')) return;
    const pending = this._shaderJobs ??= new Set();
    const token = {};
    pending.add(token);
    const finish = () => pending.delete(token);
    try {
      const task = this.renderer.compileAsync(root, this.camera, this.scene);
      const timer = setTimeout(finish, 4000);
      task.catch(() => {}).finally(() => { clearTimeout(timer); finish(); });
    } catch { finish(); } // Fall back to the normal render path.
  }

  update(dt, t, audioEnergy = 0, { isIdle = false } = {}) {
    // Tab-visibility & context-loss guard: 0% GPU work when hidden
    if (this.isClosing || document.hidden || this.renderer.getContext()?.isContextLost?.()) return;
    if (!this.scene.environment) {
      // Give cached models a chance to join the first draw. A slow or failed
      // network request must never hold the background indefinitely.
      if (!this.models[this.currentInst] && performance.now() < this._firstDrawDeadline) return;
      this.scene.environment = this.getOrCreateVenueEnvironment(this.currentTheme);
      this._warmShaders(this.scene);
    }
    if (this._shaderJobs?.size) return;
    const safeDt = Math.min(Math.max(dt || 0.016, 0.001), isIdle ? 0.1 : 0.05);

    // Phrase & Energy-Aware Smart Auto-Director: cuts to closeup/detail on energetic climaxes,
    // pulls back to stage vista during quiet lyrical breaths, with subtle cinematic camera sway
    this._shortEnergy += (audioEnergy - this._shortEnergy) * (1 - Math.exp(-safeDt * 6.0));
    this._longEnergy += (audioEnergy - this._longEnergy) * (1 - Math.exp(-safeDt * 0.65));

    if(this.baseLighting){
      const enabled=this.musicLight && !this.reducedMotion;
      const bass=enabled ? this.lowBand||0 : 0;
      this.drumPulse=(this.drumPulse||0)*Math.exp(-9*safeDt);
      this.glow=(this.glow||0)+(bass-(this.glow||0))*(1-Math.exp(-safeDt*5));
      const light=this.baseLighting;
      this.rimLight.intensity=light.rim*(1+(enabled ? .26*this.drumPulse:0));
      this.coolFillLight.intensity=light.fill*(1+.28*this.glow);
      this.lidWarmLight.intensity=light.warm*(1+(enabled ? .23*this._longEnergy:0));
    }
    if (this.directorMode && !this._orbiting) {
      this._directorTimer += safeDt;
      const climax = this._shortEnergy > Math.max(0.24, this._longEnergy * 1.38);
      const quietPhrase = this._shortEnergy < 0.08;
      const minHold = climax ? 4.4 : 6.2;
      const maxHold = quietPhrase ? 9.0 : 7.4;
      if (this._directorTimer >= maxHold || (climax && this._directorTimer >= minHold)) {
        this._directorTimer = 0;
        let nextShot;
        if(this.shotList?.length){
          this._directorIdx=(this._directorIdx+1)%this.shotList.length;
          nextShot=this.shotList[this._directorIdx];
        } else if (climax) {
          nextShot = this.currentCamPreset === 'closeup' ? 'detail' : 'closeup';
        } else if (quietPhrase) {
          nextShot = this.currentCamPreset === 'stage' ? 'player' : 'stage';
        } else {
          this._directorIdx = (this._directorIdx + 1) % DIRECTOR_SHOTS.length;
          nextShot = DIRECTOR_SHOTS[this._directorIdx];
        }
        this.applyCameraPreset(nextShot, false);
        if (nextShot==='closeup' && this.activeInsts.length>1 && performance.now()-this.featureTime<1500) {
          const model=this.models[this.featured];
          if(model?.visible){
            const delta=this._tmpCamOffset.subVectors(this.camGoalPos,this.camGoalTarget).multiplyScalar(.65);
            this.camGoalTarget.x=model.position.x;
            this.camGoalTarget.z=model.position.z;
            this.camGoalPos.copy(this.camGoalTarget).add(delta);
          }
        }
      }
      if (!this.reducedMotion && !this.camTweening) {
        const sway = Math.sin(t * 0.34) * 0.0022;
        this.camera.position.x += sway;
      }
    }

    if (this.camTweening) {
      const camAlpha = 1 - Math.exp(-safeDt * (this.directorMode ? 2.6 : 6.2));
      this.camera.position.lerp(this.camGoalPos, camAlpha);
      this.controls.target.lerp(this.camGoalTarget, camAlpha);
      if (this.camera.position.distanceTo(this.camGoalPos) < 0.015 && this.controls.target.distanceTo(this.camGoalTarget) < 0.015) {
        this.camera.position.copy(this.camGoalPos);
        this.controls.target.copy(this.camGoalTarget);
        this.camTweening = false;
      }
    }

    // Smoothly glide instruments into symphonic formation when adding/removing ensemble members
    if (this._transformAnimating) {
      const tAlpha = 1 - Math.exp(-safeDt * 8.5);
      let stillMoving = false;
      for (let i = 0; i < this.activeInsts.length; i++) {
        const id = this.activeInsts[i];
        const m = this.models[id];
        const slot = this._ensembleLayout.get(id);
        if (!m || !m.visible || !slot) continue;
        const dx = slot.x - m.position.x;
        const dy = slot.y - m.position.y;
        const dz = slot.z - m.position.z;
        const dr = slot.rotY - m.rotation.y;
        const ds = slot.scale - m.scale.x;
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) + Math.abs(dr) + Math.abs(ds) > 0.003) {
          m.position.x += dx * tAlpha;
          m.position.y += dy * tAlpha;
          m.position.z += dz * tAlpha;
          m.rotation.y += dr * tAlpha;
          const ns = m.scale.x + ds * tAlpha;
          m.scale.setScalar(ns);
          stillMoving = true;
        } else {
          m.position.set(slot.x, slot.y, slot.z);
          m.rotation.y = slot.rotY;
          m.scale.setScalar(slot.scale);
        }
      }
      this._shadowDirty = true;
      if (!stillMoving) this._transformAnimating = false;
    }

    // Pause OrbitControls autoRotate while camera is tweening to prevent infinite tug-of-war freeze,
    // and pass safeDt so 120Hz/144Hz monitors orbit at consistent angular speed.
    const savedAutoRotate = this.controls.autoRotate;
    if (this.camTweening && savedAutoRotate) this.controls.autoRotate = false;
    this.controls.update(safeDt);
    if (this.camTweening && savedAutoRotate) this.controls.autoRotate = savedAutoRotate;

    if (this._hasPendingHover && !this._orbiting && !this.isDraggingPlayable) {
      this._hasPendingHover = false;
      const hit = this.hitTest3D(this._pendingHoverX, this._pendingHoverY);
      this.containerEl.classList.toggle('hover-playable', !!hit);
    }

    const energyAlpha = 1 - Math.exp(-safeDt * 11.5);
    this._smoothEnergy += (audioEnergy - this._smoothEnergy) * energyAlpha;

    if (!this.reducedMotion) {
      const idleBreath = 0.5 + 0.5 * Math.sin(t * 1.15);
      const e = this._smoothEnergy;
      const haloScale = 1.0 + idleBreath * 0.02 + e * 0.14;
      this.stageHalo.scale.set(haloScale, haloScale, 1);
      this.haloMat.opacity = 0.18 + idleBreath * 0.04 + e * 0.44;

      if (this.haloPulseRing) {
        const pulseScale = 1.0 + e * 0.09;
        this.haloPulseRing.scale.set(pulseScale, pulseScale, 1);
        this.haloPulseMat.opacity = 0.10 + e * 0.46;
      }
    }

    // Update 3D Architectural Concert Hall Venue (sky dome, beams, filigree, GLB accents, particles)
    if (this.venue) {
      this.venue.fitCamera(this.camera.position);
      this.venue.update(safeDt, t, this._smoothEnergy);
    }

    if (this.rigs.update(this.models, safeDt, t, this._smoothEnergy) === true) {
      this._shadowDirty = true;
    }

    // Update Single-Draw-Call Billboarded Musical Spark Bursts (0 allocs/frame)
    const stepScale = safeDt * 60;
    const dummy = this._burstDummy;
    const camQuat = this.camera.quaternion;
    let activeBursts = 0;

    for (let i = 0; i < this.poolSize; i++) {
      const b = this.burstPool[i];
      if (b.maxLife <= 0) continue;
      b.age += safeDt;
      if (b.age >= b.maxLife) { b.maxLife = 0; continue; }

      const p = b.age / b.maxLife;
      const easeOut = 1 - (1 - p) * (1 - p);
      b.pos.x += (b.vel.x + Math.sin(t * 5.2 + b.swirlPhase) * b.swirlAmp) * stepScale;
      b.pos.y += b.vel.y * (1 - p * 0.45) * stepScale;
      b.pos.z += (b.vel.z + Math.cos(t * 4.8 + b.swirlPhase) * b.swirlAmp) * stepScale;

      const scaleEnv = p < 0.18 ? (0.35 + (p / 0.18) * 0.65) : (1 - easeOut * 0.85);
      const s = Math.max(0.015, b.baseScale * scaleEnv);
      const alpha = (1 - p) * (1 - p) * 0.92;

      dummy.position.copy(b.pos);
      dummy.quaternion.copy(camQuat);
      dummy.scale.set(s, s, 1);
      dummy.updateMatrix();
      this.burstMesh.setMatrixAt(activeBursts, dummy.matrix);

      // Under AdditiveBlending, modulating RGB by alpha is mathematically identical to per-sprite opacity
      this._burstColor.copy(b.color).multiplyScalar(alpha);
      this.burstMesh.setColorAt(activeBursts, this._burstColor);
      activeBursts++;
    }

    this.burstMesh.count = activeBursts;
    this.burstMesh.visible = activeBursts > 0;
    if (activeBursts > 0) {
      this.burstMesh.instanceMatrix.needsUpdate = true;
      if (this.burstMesh.instanceColor) this.burstMesh.instanceColor.needsUpdate = true;
    }

    // Adaptive smoothness governor: skip sampling during intentional idle power-saving,
    // and recover BOTH _dprScale and _particleQuality symmetrically when frame times are fast.
    if (!isIdle && dt > 0 && dt < 0.25 && this.quality!=='eco') {
      this._frameTimeAvg = this._frameTimeAvg * 0.94 + dt * 1000 * 0.06;
      if (this._frameTimeAvg > 25.5) {
        this._slowFrames++;
        this._fastFrames = 0;
        // Sustained overload should react in about a second, even at 15 fps.
        if (this._slowFrames >= (this._frameTimeAvg > 36 ? 14 : 32)) {
          this._slowFrames = 0;
          if (this._particleQuality > 0.45) {
            this._particleQuality = Math.max(0.45, this._particleQuality - 0.20);
            this.venue?.setQualityScale(this._particleQuality);
          }
          if (this._dprScale > 0.72) {
            this._dprScale = Math.max(0.72, this._dprScale * 0.86);
            this.renderer.setPixelRatio(this._renderRatio());
          }
        }
      } else {
        this._slowFrames = Math.max(0, this._slowFrames - 1);
        if (this._frameTimeAvg < 18.2 && (this._particleQuality < 1.0 || this._dprScale < 1.0)) {
          this._fastFrames++;
          if (this._fastFrames > 240) {
            this._fastFrames = 0;
            if (this._dprScale < 1.0) {
              this._dprScale = Math.min(1.0, this._dprScale / 0.86);
              this.renderer.setPixelRatio(this._renderRatio());
            } else if (this._particleQuality < 1.0) {
              this._particleQuality = Math.min(1.0, this._particleQuality + 0.15);
              this.venue?.setQualityScale(this._particleQuality);
            }
          }
        }
      }
    }

    // Throttled shadow-map refresh (~15Hz max while animating, 0Hz when idle)
    if (this._shadowCooldown > 0) this._shadowCooldown -= safeDt;
    if (this._shadowDirty && this._shadowCooldown <= 0) {
      this.renderer.shadowMap.needsUpdate = true;
      this._shadowDirty = false;
      this._shadowCooldown = this.isMobile ? 0.10 : 0.066;
    }

    if(this.quality==='film') this.renderFocus();
    else this.renderer.render(this.scene, this.camera);

    if (this.tourVisible && this.onHotspotsFrame) {
      const projected = this.rigs.projectHotspots(this.currentInst, this.camera, window.innerWidth, window.innerHeight);
      this.onHotspotsFrame(projected);
    }
  }

  setQuality(mode) {
    this.quality=['eco','auto','film'].includes(mode)?mode:'auto';
    this._particleQuality=this.quality==='eco' ? .45:1;
    this._dprScale=1;
    this.venue?.setQualityScale(this._particleQuality);
    if(this.quality!=='film') this.disposeFocus();
    this.resize();
  }

  disposeFocus() {
    if(!this.focusPass)return;
    const {mesh,target}=this.focusPass;
    mesh.geometry.dispose();mesh.material.dispose();target.dispose();this.focusPass=null;
  }

  renderFocus() {
    const r=this.renderer, {width:w,height:h}=r.domElement;
    if(!this.focusPass) {
      const target=new THREE.WebGLRenderTarget(w,h,{
        type:r.extensions.has('EXT_color_buffer_float')?THREE.HalfFloatType:THREE.UnsignedByteType,
        depthTexture:new THREE.DepthTexture(w,h)
      });
      const mesh=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({
        depthTest:false,depthWrite:false,
        uniforms:{rgb:{value:target.texture},depthMap:{value:target.depthTexture},pixel:{value:new THREE.Vector2()},
          focus:{value:1},nearZ:{value:this.camera.near},farZ:{value:this.camera.far}},
        vertexShader:'varying vec2 coord; void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader:`
          varying vec2 coord;
          uniform sampler2D rgb,depthMap;
          uniform vec2 pixel;
          uniform float focus,nearZ,farZ;
          float distanceZ(vec2 p){
            return nearZ*farZ/(farZ-texture2D(depthMap,p).x*(farZ-nearZ));
          }
          void main(){
            float z=distanceZ(coord);
            float blur=smoothstep(0.2,0.93,abs(1.-focus/z))*4.2;
            vec3 col=texture2D(rgb,coord).rgb;
            float count=1.;
            if(blur>.1){
              for(int i=1;i<=12;i++){
                float a=float(i)*2.39996;
                vec2 p=coord+vec2(cos(a),sin(a))*sqrt(float(i)/12.)*pixel*blur;
                float weight=smoothstep(.6,.94,distanceZ(p)/z);
                col+=texture2D(rgb,p).rgb*weight;
                count+=weight;
              }
            }
            gl_FragColor=vec4(col/count,1.);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`
      }));
      mesh.frustumCulled=false;
      const scene=new THREE.Scene();
      scene.add(mesh);
      this.focusPass={target,mesh,scene,camera:new THREE.OrthographicCamera(-1,1,1,-1,0,1)};
    }
    const {target,mesh,scene,camera}=this.focusPass;
    if(target.width!==w || target.height!==h)target.setSize(w,h);
    const u=mesh.material.uniforms;
    u.pixel.value.set(1/w,1/h);
    u.focus.value=this.camera.position.distanceTo(this.controls.target);
    r.setRenderTarget(target);
    try { r.render(this.scene,this.camera); } finally {r.setRenderTarget(null);}
    r.render(scene,camera);
  }

  _renderRatio() {
    const pixels = Math.max(1, window.innerWidth * window.innerHeight);
    if (this.quality === 'eco') return Math.min(1, Math.sqrt(540000 / pixels));
    const cap = this.isMobile ? 1.5 : this.quality === 'film' ? 2.5 : 2;
    const native = Math.min(window.devicePixelRatio || 1, cap);
    // Keep the 2D HUD at native resolution. Only scale the 3D canvas.
    if (this.quality === 'film') return Math.max(1, native * this._dprScale);
    return Math.min(native, Math.sqrt(3200000 / pixels)) * this._dprScale;
  }

  resize() {
    if (this.isClosing || window.innerWidth <= 0 || window.innerHeight <= 0) return;
    const wasMobile = this.isMobile;
    this.isMobile = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820;
    this.venue?.setMobile?.(this.isMobile);
    if (!wasMobile && this.isMobile) this._trimEnvironmentCache();
    const aspect = window.innerWidth / window.innerHeight;
    this.camera.aspect = aspect;
    this.camera.fov = getCameraFov(aspect);
    this.camera.updateProjectionMatrix();
    const ratio = this._renderRatio();
    if (ratio !== this.renderer.getPixelRatio()) this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.updateCanvasRect();
    this.applyCameraPreset(this.currentCamPreset, true);
  }

  dispose() {
    this.isClosing = true;
    this.disposeFocus();
    if (this._deferredVenueTimer) {
      clearTimeout(this._deferredVenueTimer);
      this._deferredVenueTimer = null;
    }
    this._modelPrefetches.clear();
    try {
      this.venue?.dispose();
      for (const [id, model] of Object.entries(this.models)) {
        this.rigs?.disposeRig?.(id);
        if (model && !model.parent) this._disposeObjectTree(model);
      }
      this._disposeObjectTree(this.scene);
      this.invisibleMat?.dispose?.();
      this._envTargets?.forEach(rt => rt?.dispose?.());
      this._envTargets?.clear?.();
      this._pmrem?.dispose();
      this._pmrem = null;
      this._envRenderTarget = null;
      this._ownedTextures.forEach(tex => tex.dispose());
      this._ownedTextures.length = 0;
      this.dracoLoader.dispose();
      this.controls.dispose();
      this.renderer.dispose();
    } catch {}
  }
}
