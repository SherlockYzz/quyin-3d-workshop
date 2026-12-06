/**
 * High-Performance Concert Hall 3D Stage:
 * - Draco + WebP GLB Loader with STRICT on-demand lazy loading (first load = 202KB only!)
 * - Adaptive Mobile GPU scaling (DPR <= 1.5, 1024 shadows, portrait camera framing)
 * - Sculpted multi-tier brass-trimmed concert plinth, soft volumetric spotlight beam
 *   & smooth audio-reactive radial stage halo
 * - Enhanced PBR studio environment, warm/cool rim contrast & per-part cloned emissive rigs
 * - Pooled luminous 3D musical spark bursts (100% pooled, zero runtime GC allocation)
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  BLACK_SEMIS,
  CAM_PRESETS,
  DIZI_HOLE_MIDIS,
  GUZHENG_STRING_MIDIS,
  HARP_STRING_MIDIS,
  STAGE_THEMES,
  VIOLIN_STRING_MIDIS
} from './constants.js';

const STAGE_Y = -0.58;
const MODEL_FILES = {
  piano: './assets/grand_piano.glb',
  harp: './assets/harp_lyre.glb',
  guzheng: './assets/guzheng.glb',
  horn: './assets/french_horn.glb',
  violin: './assets/violin.glb',
  dizi: './assets/dizi.glb'
};

function findNearestIndex(arr, midi) {
  let best = 0, bestDist = 999;
  for (let i = 0; i < arr.length; i++) {
    const d = Math.abs(arr[i] - midi);
    if (d < bestDist) { bestDist = d; best = i; }
  }
  return best;
}

function getCameraFov(aspect) {
  if (aspect < 0.60) return 48;
  if (aspect < 0.85) return 45;
  return 39;
}

export class ConcertStage3D {
  constructor(containerEl, { onNoteOn, onNoteOff, onModelState, onContextLost } = {}) {
    this.containerEl = containerEl;
    this.onNoteOn = onNoteOn || (() => {});
    this.onNoteOff = onNoteOff || (() => {});
    this.onModelState = onModelState || (() => {});
    this.onContextLost = onContextLost || (() => {});

    this.isMobile = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;
    this.poolSize = this.isMobile ? 72 : 140;
    this._ownedTextures = [];
    this._tmpVec = new THREE.Vector3();
    this._tmpColor = new THREE.Color();
    this._starlightColor = new THREE.Color(0xfff6e0);
    this._smoothEnergy = 0;

    this.currentInst = 'piano';
    this.currentCamPreset = 'player';
    this.currentTheme = 'gold';
    this.hudCollapsed = false;
    this.isClosing = false;

    const theme = STAGE_THEMES.gold;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(theme.bg);
    this.scene.fog = new THREE.FogExp2(theme.fog, 0.036);

    const aspect = Math.max(0.3, window.innerWidth / Math.max(1, window.innerHeight));
    this.camera = new THREE.PerspectiveCamera(getCameraFov(aspect), aspect, 0.08, 100);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isMobile || window.devicePixelRatio < 2,
      powerPreference: 'high-performance'
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = theme.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    containerEl.appendChild(this.renderer.domElement);

    this.renderer.domElement.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      this.onContextLost();
    }, false);

    this.scene.environment = this.createConcertEnvironment(this.renderer);
    this.scene.environmentIntensity = 1.24;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxDistance = 13.5;
    this.controls.minDistance = 1.15;
    this.controls.maxPolarAngle = Math.PI * 0.492;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 0.68;

    // Concert Hall 4-Point Warm/Cool Lighting Rig
    this.hemiLight = new THREE.HemisphereLight(theme.hemiSky, theme.hemiGround, 0.72);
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

    this.coolFillLight = new THREE.DirectionalLight(theme.accent || theme.rimColor, 0.68);
    this.coolFillLight.position.set(4.5, 2.7, -3.9);
    this.scene.add(this.coolFillLight);

    this.lidWarmLight = new THREE.PointLight(theme.warmColor, theme.warmInt, 9.5, 1.35);
    this.lidWarmLight.position.set(-0.35, 1.62, 0.72);
    this.scene.add(this.lidWarmLight);

    // Sculpted Multi-Tier Brass-Trimmed Plinth + Soft Volumetric Beam + Radial Stage Halo
    this.buildConcertStageArchitecture();

    // Soft Luminous Ambient Dust Motes
    this._sparkTexture = this.createSoftGlowTexture(128, 0.14);
    const moteCount = this.isMobile ? 48 : 96;
    const moteGeo = new THREE.BufferGeometry();
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      const r = 1.1 + Math.random() * 5.2;
      const theta = Math.random() * Math.PI * 2;
      motePos[i * 3] = Math.cos(theta) * r;
      motePos[i * 3 + 1] = -0.15 + Math.random() * 4.9;
      motePos[i * 3 + 2] = Math.sin(theta) * r;
    }
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    this.moteMat = new THREE.PointsMaterial({
      color: theme.moteColor,
      map: this._sparkTexture,
      size: this.isMobile ? 0.075 : 0.068,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    this.motes = new THREE.Points(moteGeo, this.moteMat);
    this.scene.add(this.motes);

    // Pooled Luminous 3D Note Spark Bursts (100% pre-allocated, zero runtime GC)
    this.burstPool = [];
    this.poolCursor = 0;
    for (let i = 0; i < this.poolSize; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this._sparkTexture,
        color: 0xf4c672,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.scene.add(sprite);
      this.burstPool.push({
        sprite,
        vel: new THREE.Vector3(),
        age: 0,
        maxLife: 0,
        baseScale: 0.11,
        swirlPhase: 0,
        swirlAmp: 0
      });
    }

    // Instrument containers & rig state
    this.models = { piano: null, violin: null, dizi: null, harp: null, guzheng: null, horn: null };
    this.modelPromises = new Map();
    this.hitboxes = { piano: [], violin: [], dizi: [], harp: [], guzheng: [], horn: [] };
    this.invisibleMat = new THREE.MeshBasicMaterial({ visible: false });

    this.pianoKeyMeshes = new Map();
    this.pianoKeyTargetRot = new Map();
    this.pianoKeyTargetEmissive = new Map();
    this.pianoKeyCurEmissive = new Map();
    this.sustainPedalMesh = null;
    this.sustainTargetRotX = 0;

    this.harpStrings = [];
    this.harpAnim = new Float32Array(28);

    this.guzhengStrings = [];
    this.guzhengAnim = new Float32Array(21);

    this.hornValves = [];
    this.hornValveTargetRotX = [0, 0, 0];

    this.violinStrings = [];
    this.violinAnim = new Float32Array(4);
    this.violinBowObj = null;
    this.violinBowBaseX = 0;
    this.violinBowTargetX = 0;
    this.violinBowDir = 1;

    this.diziHoles = [];
    this.diziAnim = new Float32Array(6);

    // GLTF + Draco Loader
    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/libs/draco/gltf/');
    this.dracoLoader.preload();
    this.loader = new GLTFLoader();
    this.loader.setDRACOLoader(this.dracoLoader);

    // Camera tween
    this.camGoalPos = new THREE.Vector3();
    this.camGoalTarget = new THREE.Vector3();
    this.camTweening = false;
    this.applyCameraPreset('player', true);

    this.controls.addEventListener('start', () => { this.camTweening = false; });

    // Raycasting & 3D glissando
    this.raycaster = new THREE.Raycaster();
    this.pointerNDC = new THREE.Vector2();
    this.isDraggingPlayable = false;
    this.active3DMidi = null;
    this.bindPointerEvents();

    // Load ONLY the initial instrument (grand_piano.glb = 202KB) for instant first paint!
    this.ensureModelLoaded('piano');
  }

  createSoftGlowTexture(size = 128, coreRadius = 0.14) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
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
    canvas.width = size;
    canvas.height = size;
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

  createSpotlightBeamTexture(w = 64, h = 256) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    grad.addColorStop(0.14, 'rgba(255, 255, 255, 0.55)');
    grad.addColorStop(0.42, 'rgba(255, 255, 255, 0.72)');
    grad.addColorStop(0.78, 'rgba(255, 255, 255, 0.18)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    this._ownedTextures.push(tex);
    return tex;
  }

  createFloorRoughnessTexture(size = 256) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const c = size * 0.5;

    // Glossy center under spotlight transitioning to satin outer concert floor
    const grad = ctx.createRadialGradient(c, c, c * 0.08, c, c, c);
    grad.addColorStop(0.0, '#363636');
    grad.addColorStop(0.38, '#4a4a4a');
    grad.addColorStop(0.72, '#787878');
    grad.addColorStop(1.0, '#b0b0b0');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle concentric concert-hall finish grain
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    for (let r = 14; r < c; r += 9) {
      ctx.beginPath();
      ctx.arc(c, c, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    this._ownedTextures.push(tex);
    return tex;
  }

  buildConcertStageArchitecture() {
    const theme = STAGE_THEMES.gold;
    const floorRoughMap = this.createFloorRoughnessTexture(256);

    // Main polished concert hall floor (sits cleanly below the two-tier plinth)
    const floorOpts = {
      color: theme.floor,
      metalness: 0.38,
      roughness: 0.72,
      roughnessMap: floorRoughMap,
      envMapIntensity: 1.35
    };
    this.floorMat = this.isMobile
      ? new THREE.MeshStandardMaterial(floorOpts)
      : new THREE.MeshPhysicalMaterial({
          ...floorOpts,
          clearcoat: 0.42,
          clearcoatRoughness: 0.24
        });

    this.floor = new THREE.Mesh(new THREE.CircleGeometry(12.0, 80), this.floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = STAGE_Y - 0.115;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    // Tier 1: Lower wide obsidian-marble concert step
    this.lowerDaisMat = new THREE.MeshStandardMaterial({
      color: theme.floor,
      metalness: 0.34,
      roughness: 0.28,
      envMapIntensity: 1.25
    });
    const lowerDais = new THREE.Mesh(new THREE.CylinderGeometry(2.68, 2.84, 0.056, 80), this.lowerDaisMat);
    lowerDais.position.y = STAGE_Y - 0.087;
    lowerDais.receiveShadow = true;
    this.scene.add(lowerDais);

    // Tier 2: Upper dark-marble solo dais (top flush just under STAGE_Y so instruments sit solidly)
    this.daisMat = new THREE.MeshStandardMaterial({
      color: theme.dais || 0x181f30,
      metalness: 0.30,
      roughness: 0.22,
      envMapIntensity: 1.32
    });
    const dais = new THREE.Mesh(new THREE.CylinderGeometry(2.38, 2.48, 0.058, 80), this.daisMat);
    dais.position.y = STAGE_Y - 0.031;
    dais.receiveShadow = true;
    this.scene.add(dais);

    // Sculpted brushed-brass trim moldings & recessed inlay rings
    this.ringMat = new THREE.MeshStandardMaterial({
      color: theme.ring,
      metalness: 0.90,
      roughness: 0.20,
      envMapIntensity: 1.45
    });

    // Upper dais beveled brass lip
    this.brassFloorRing = new THREE.Mesh(new THREE.TorusGeometry(2.382, 0.011, 12, 96), this.ringMat);
    this.brassFloorRing.rotation.x = Math.PI / 2;
    this.brassFloorRing.position.y = STAGE_Y - 0.004;
    this.scene.add(this.brassFloorRing);

    // Lower step beveled brass trim
    const lowerBrassTrim = new THREE.Mesh(new THREE.TorusGeometry(2.684, 0.013, 12, 96), this.ringMat);
    lowerBrassTrim.rotation.x = Math.PI / 2;
    lowerBrassTrim.position.y = STAGE_Y - 0.060;
    this.scene.add(lowerBrassTrim);

    // Fine recessed concentric brass medallion inlays (polygonOffset prevents any z-fighting)
    const inlayMat = this.ringMat.clone();
    inlayMat.polygonOffset = true;
    inlayMat.polygonOffsetFactor = -1;
    inlayMat.polygonOffsetUnits = -1;
    this.inlayMat = inlayMat;

    const innerRing = new THREE.Mesh(new THREE.RingGeometry(1.74, 1.768, 84), inlayMat);
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = STAGE_Y - 0.0012;
    this.scene.add(innerRing);

    const outerInlay = new THREE.Mesh(new THREE.RingGeometry(2.26, 2.282, 96), inlayMat);
    outerInlay.rotation.x = -Math.PI / 2;
    outerInlay.position.y = STAGE_Y - 0.0014;
    this.scene.add(outerInlay);

    // Audio-reactive soft radial stage halo (smooth CanvasTexture gradient, no hard polygon edges)
    const haloTex = this.createHaloRingTexture(256);
    this.haloMat = new THREE.MeshBasicMaterial({
      color: theme.ring,
      map: haloTex,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    this.stageHalo = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 7.2), this.haloMat);
    this.stageHalo.rotation.x = -Math.PI / 2;
    this.stageHalo.position.y = STAGE_Y - 0.111;
    this.scene.add(this.stageHalo);

    // Subtle upper rim accent glow ring (reacts crisply to musical transients)
    this.haloPulseMat = new THREE.MeshBasicMaterial({
      color: theme.accent || theme.ring,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    this.haloPulseRing = new THREE.Mesh(new THREE.RingGeometry(2.39, 2.52, 96), this.haloPulseMat);
    this.haloPulseRing.rotation.x = -Math.PI / 2;
    this.haloPulseRing.position.y = STAGE_Y - 0.056;
    this.scene.add(this.haloPulseRing);

    // Silky dual-layer volumetric spotlight beam (vertical gradient texture eliminates harsh cone edges)
    const beamTex = this.createSpotlightBeamTexture(64, 256);
    this.beamMat = new THREE.MeshBasicMaterial({
      color: theme.keyColor,
      map: beamTex,
      transparent: true,
      opacity: 0.055,
      side: THREE.FrontSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const outerBeam = new THREE.Mesh(new THREE.ConeGeometry(3.55, 7.8, 48, 1, true), this.beamMat);
    outerBeam.position.set(0, STAGE_Y + 3.82, 0);
    this.scene.add(outerBeam);

    this.innerBeamMat = new THREE.MeshBasicMaterial({
      color: theme.keyColor,
      map: beamTex,
      transparent: true,
      opacity: 0.038,
      side: THREE.FrontSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const innerBeam = new THREE.Mesh(new THREE.ConeGeometry(2.05, 7.6, 40, 1, true), this.innerBeamMat);
    innerBeam.position.set(0, STAGE_Y + 3.74, 0);
    this.scene.add(innerBeam);
  }

  createConcertEnvironment(rendererRef) {
    const pmrem = new THREE.PMREMGenerator(rendererRef);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x090e19);

    const mkLightCard = (w, h, color, intensity, pos, rot) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide })
      );
      m.position.set(...pos);
      m.rotation.set(...rot);
      envScene.add(m);
    };
    // Overhead warm concert hall canopy softbox (gives grand piano lid a crisp specular ribbon)
    mkLightCard(11, 5.5, 0xfff3dc, 3.8, [0, 8.2, 2.2], [Math.PI * 0.43, 0, 0]);
    mkLightCard(8, 2.2, 0xffe0a6, 2.6, [0, 7.5, -3.8], [Math.PI * 0.62, 0, 0]);
    // Cool sapphire left rim reflection card (separates dark piano lacquer & violin curves)
    mkLightCard(6.5, 8.5, 0x8bc9ff, 2.7, [-8.6, 4.2, -3.2], [0, Math.PI * 0.42, 0]);
    // Warm amber-gold right key reflection card (makes gold harp & French horn brass sing)
    mkLightCard(6.5, 5.5, 0xf8cf82, 3.0, [8.2, 4.2, 3.8], [0, -Math.PI * 0.36, 0]);
    // Subtle front-right fill strip for ebony/ivory key sheen
    mkLightCard(5.0, 3.0, 0xd8e8ff, 1.5, [4.8, 2.8, 7.5], [0, -Math.PI * 0.78, 0]);
    // Soft deep stage floor bounce
    mkLightCard(12, 5, 0x3b4d74, 1.15, [0, -2.6, 5.5], [-Math.PI * 0.26, 0, 0]);

    const rt = pmrem.fromScene(envScene, 0.032);
    pmrem.dispose();
    return rt.texture;
  }

  setStageTheme(themeKey) {
    const t = STAGE_THEMES[themeKey] || STAGE_THEMES.gold;
    this.currentTheme = themeKey;
    this.scene.background.setHex(t.bg);
    this.scene.fog.color.setHex(t.fog);
    this.floorMat.color.setHex(t.floor);
    if (this.lowerDaisMat) this.lowerDaisMat.color.setHex(t.floor);
    if (this.daisMat) this.daisMat.color.setHex(t.dais || t.floor);
    this.ringMat.color.setHex(t.ring);
    if (this.inlayMat) this.inlayMat.color.setHex(t.ring);
    this.haloMat.color.setHex(t.ring);
    if (this.haloPulseMat) this.haloPulseMat.color.setHex(t.accent || t.ring);
    this.beamMat.color.setHex(t.keyColor);
    if (this.innerBeamMat) this.innerBeamMat.color.setHex(t.keyColor);
    this.hemiLight.color.setHex(t.hemiSky);
    this.hemiLight.groundColor.setHex(t.hemiGround);
    this.keyLight.color.setHex(t.keyColor);
    this.keyLight.intensity = t.keyInt;
    this.rimLight.color.setHex(t.rimColor);
    this.rimLight.intensity = t.rimInt;
    if (this.coolFillLight) this.coolFillLight.color.setHex(t.accent || t.rimColor);
    this.lidWarmLight.color.setHex(t.warmColor);
    this.lidWarmLight.intensity = t.warmInt;
    this.moteMat.color.setHex(t.moteColor);
    this.renderer.toneMappingExposure = t.exposure;
  }

  setAutoOrbit(enabled) {
    this.controls.autoRotate = !!enabled && !this.reducedMotion;
  }

  setHudCollapsed(collapsed) {
    const next = !!collapsed;
    if (this.hudCollapsed === next) return;
    this.hudCollapsed = next;
    this.applyCameraPreset(this.currentCamPreset, false);
  }

  applyCameraPreset(preset = this.currentCamPreset, instant = false) {
    this.currentCamPreset = preset;
    const spec = (CAM_PRESETS[this.currentInst] || CAM_PRESETS.piano)[preset] || CAM_PRESETS.piano.player;
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);

    // Responsive framing so all 6 instruments (including Harp base/pedals & Piano pedals)
    // sit proudly above the bottom dock when expanded, and recenter smoothly when collapsed.
    const isTallInst = this.currentInst === 'harp';
    const isCloseup = preset === 'closeup';
    let distScale = 1.0;
    let hudShiftY = 0.0;

    if (aspect < 0.60) {
      distScale = isTallInst ? 1.44 : 1.64;
      hudShiftY = this.hudCollapsed ? -0.06 : (isTallInst ? -0.52 : -0.56);
    } else if (aspect < 0.85) {
      distScale = isTallInst ? 1.28 : 1.38;
      hudShiftY = this.hudCollapsed ? -0.04 : (isTallInst ? -0.42 : -0.44);
    } else if (aspect < 1.15) {
      distScale = 1.12;
      hudShiftY = this.hudCollapsed ? 0.0 : (isTallInst ? -0.36 : -0.34);
    } else {
      distScale = 1.0;
      hudShiftY = this.hudCollapsed ? 0.0 : (isTallInst ? -0.34 : -0.30);
    }

    if (isCloseup) hudShiftY *= 0.55;

    const neutralTarget = new THREE.Vector3(...spec.target);
    const offset = new THREE.Vector3(...spec.pos).sub(neutralTarget).multiplyScalar(distScale);
    const target = neutralTarget.clone();
    target.y += hudShiftY;

    this.camGoalTarget.copy(target);
    this.camGoalPos.copy(target).add(offset);
    // Keep slightly elevated sightline while lifting the instrument cleanly above the bottom dock
    this.camGoalPos.y -= hudShiftY * 0.18;

    if (instant || this.reducedMotion) {
      this.camera.position.copy(this.camGoalPos);
      this.controls.target.copy(this.camGoalTarget);
      this.camTweening = false;
    } else {
      this.camTweening = true;
    }
  }

  async setInstrument(inst) {
    this.currentInst = inst;
    Object.entries(this.models).forEach(([k, m]) => { if (m) m.visible = (k === inst); });
    this.applyCameraPreset(this.currentCamPreset);
    await this.ensureModelLoaded(inst);
    if (this.currentInst === inst && this.models[inst]) {
      this.models[inst].visible = true;
    }
  }

  setSustainPedal(on) {
    this.sustainTargetRotX = on ? -0.18 : 0;
  }

  spawnBurst(worldPos, colorHex) {
    if (this.reducedMotion) return;
    const count = this.isMobile ? 4 : 6;
    for (let i = 0; i < count; i++) {
      const slot = this.burstPool[this.poolCursor];
      this.poolCursor = (this.poolCursor + 1) % this.poolSize;

      const angle = Math.random() * Math.PI * 2;
      const spread = 0.008 + Math.random() * 0.018;
      slot.sprite.position.set(
        worldPos.x + Math.cos(angle) * 0.025,
        worldPos.y + Math.random() * 0.02,
        worldPos.z + Math.sin(angle) * 0.025
      );

      // Blend 1-in-3 sparks toward warm starlight white for luminous depth
      this._tmpColor.setHex(colorHex);
      if (i % 3 === 0) this._tmpColor.lerp(this._starlightColor, 0.45);
      slot.sprite.material.color.copy(this._tmpColor);
      slot.sprite.material.opacity = 0.92;

      slot.baseScale = (this.isMobile ? 0.095 : 0.115) * (0.65 + Math.random() * 0.7);
      slot.sprite.scale.setScalar(slot.baseScale * 0.35);
      slot.sprite.visible = true;

      slot.vel.set(
        Math.cos(angle) * spread,
        0.024 + Math.random() * 0.032,
        Math.sin(angle) * spread
      );
      slot.age = 0;
      slot.maxLife = 0.52 + Math.random() * 0.38;
      slot.swirlPhase = Math.random() * Math.PI * 2;
      slot.swirlAmp = 0.004 + Math.random() * 0.006;
    }
  }

  triggerVisualNoteOn(midi, vel = 0.85) {
    const wp = this._tmpVec;
    if (this.currentInst === 'piano' && this.pianoKeyMeshes.has(midi)) {
      const mesh = this.pianoKeyMeshes.get(midi);
      const isBlack = BLACK_SEMIS.has(midi % 12);
      this.pianoKeyTargetRot.set(midi, -0.105);
      mesh.material.emissive.setHex(isBlack ? 0x38bdf8 : 0xf8ca6d);
      const targetGlow = (isBlack ? 0.62 : 0.48) + vel * 0.52;
      this.pianoKeyTargetEmissive.set(midi, targetGlow);
      this.pianoKeyCurEmissive.set(midi, targetGlow);
      mesh.material.emissiveIntensity = targetGlow;
      mesh.getWorldPosition(wp);
      wp.z += 0.24; wp.y += 0.045;
      this.spawnBurst(wp, isBlack ? 0x4cc2ff : 0xf6ca72);
    } else if (this.currentInst === 'harp') {
      const sIdx = findNearestIndex(HARP_STRING_MIDIS, midi);
      this.harpAnim[sIdx] = 1.0;
      if (this.harpStrings[sIdx]) {
        this.harpStrings[sIdx].getWorldPosition(wp);
        this.spawnBurst(wp, 0xf6ca72);
      }
    } else if (this.currentInst === 'guzheng') {
      const best = findNearestIndex(GUZHENG_STRING_MIDIS, midi);
      this.guzhengAnim[best] = 1.0;
      if (this.guzhengStrings[best]) {
        this.guzhengStrings[best].getWorldPosition(wp);
        this.spawnBurst(wp, 0x4ae8c3);
      }
    } else if (this.currentInst === 'horn') {
      const vIdx = ((midi % 3) + 3) % 3;
      const v = this.hornValves[vIdx];
      if (v) {
        this.hornValveTargetRotX[vIdx] = 0.22;
        v.material.emissive.setHex(0xf8ca6d);
        v.material.emissiveIntensity = 0.55;
        v.getWorldPosition(wp);
        this.spawnBurst(wp, 0xf6ca72);
      }
    } else if (this.currentInst === 'violin') {
      let vIdx = 0;
      if (midi >= 76) vIdx = 3;
      else if (midi >= 69) vIdx = 2;
      else if (midi >= 62) vIdx = 1;
      this.violinAnim[vIdx] = 1.0;
      this.violinBowDir = -this.violinBowDir;
      this.violinBowTargetX = this.violinBowDir * 0.26;
      if (this.violinStrings[vIdx]) {
        this.violinStrings[vIdx].getWorldPosition(wp);
        this.spawnBurst(wp, 0xf6ca72);
      }
    } else if (this.currentInst === 'dizi') {
      const deg = ((midi - 62) % 12 + 12) % 12;
      const openCount = Math.min(6, Math.max(1, Math.round((deg / 11) * 6)));
      for (let h = 0; h < openCount; h++) this.diziAnim[h] = 1.0;
      const targetHole = this.diziHoles[openCount - 1];
      if (targetHole) {
        targetHole.getWorldPosition(wp);
        this.spawnBurst(wp, 0x4ae8c3);
      }
    }
  }

  triggerVisualNoteOff(midi) {
    if (this.pianoKeyMeshes.has(midi)) {
      this.pianoKeyTargetRot.set(midi, 0);
      this.pianoKeyTargetEmissive.set(midi, 0);
    }
    if (this.currentInst === 'horn') {
      const vIdx = ((midi % 3) + 3) % 3;
      const v = this.hornValves[vIdx];
      if (v) {
        this.hornValveTargetRotX[vIdx] = 0;
        v.material.emissiveIntensity = 0;
      }
    }
  }

  addLocalBoxHitbox(targetObj, padX, padY, padZ, userData, list) {
    targetObj.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(targetObj);
    const size = new THREE.Vector3(), center = new THREE.Vector3();
    box.getSize(size); box.getCenter(center);
    const hb = new THREE.Mesh(
      new THREE.BoxGeometry(size.x + padX, size.y + padY, size.z + padZ),
      this.invisibleMat
    );
    targetObj.parent.worldToLocal(center);
    hb.position.copy(center);
    hb.userData = userData;
    targetObj.parent.add(hb);
    list.push(hb);
  }

  addHarpStringCylinderHitbox(stObj, userData, list) {
    const posAttr = stObj.geometry.attributes.position;
    let maxDistSq = 0;
    const endPt = new THREE.Vector3();
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i);
      const dSq = v.lengthSq();
      if (dSq > maxDistSq) { maxDistSq = dSq; endPt.copy(v); }
    }
    const halfLen = Math.sqrt(maxDistSq);
    const dir = endPt.normalize();
    const cyl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.014, Math.max(0.1, halfLen * 2.02), 6),
      this.invisibleMat
    );
    cyl.position.copy(stObj.position);
    cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    cyl.userData = userData;
    stObj.parent.add(cyl);
    list.push(cyl);
  }

  polishMaterialsAndShadows(root) {
    root.traverse(obj => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      const mat = obj.material;
      if (!mat) return;
      if (typeof mat.metalness === 'number' && mat.metalness > 0.55) {
        mat.envMapIntensity = Math.max(1.45, mat.envMapIntensity || 1.45);
      } else if (typeof mat.roughness === 'number' && mat.roughness < 0.35) {
        mat.envMapIntensity = Math.max(1.36, mat.envMapIntensity || 1.36);
      } else {
        mat.envMapIntensity = Math.max(1.18, mat.envMapIntensity || 1.18);
      }
    });
  }

  ensureModelLoaded(inst) {
    if (this.models[inst]) return Promise.resolve(this.models[inst]);
    if (this.modelPromises.has(inst)) return this.modelPromises.get(inst);

    const url = MODEL_FILES[inst];
    if (!url) return Promise.resolve(null);

    this.onModelState(inst, 'loading', 0);

    const promise = new Promise(resolve => {
      this.loader.load(
        url,
        gltf => {
          if (this.isClosing) { resolve(null); return; }
          const g = gltf.scene;
          g.position.set(0, STAGE_Y, 0);
          g.rotation.y = 0;
          g.visible = (this.currentInst === inst);
          this.polishMaterialsAndShadows(g);
          this.scene.add(g);
          g.updateMatrixWorld(true);

          this.rigInstrument(inst, g);
          g.updateMatrixWorld(true);
          this.models[inst] = g;
          this.onModelState(inst, 'ready', 100);
          resolve(g);
        },
        xhr => {
          if (xhr.lengthComputable && xhr.total > 0) {
            this.onModelState(inst, 'loading', Math.min(99, Math.round((xhr.loaded / xhr.total) * 100)));
          }
        },
        err => {
          if (!this.isClosing) console.warn(`GLB load warning (${inst}):`, err);
          this.modelPromises.delete(inst);
          this.onModelState(inst, 'error', 0);
          resolve(null);
        }
      );
    });

    this.modelPromises.set(inst, promise);
    return promise;
  }

  rigInstrument(inst, g) {
    if (inst === 'piano') {
      const keyNodes = [];
      g.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.name.startsWith('Key_')) {
          const midi = parseInt(obj.name.split('_')[1], 10);
          obj.material = obj.material.clone();
          this.pianoKeyMeshes.set(midi, obj);
          this.pianoKeyTargetRot.set(midi, 0);
          this.pianoKeyTargetEmissive.set(midi, 0);
          this.pianoKeyCurEmissive.set(midi, 0);
          obj.userData.midi = midi;
          keyNodes.push({ obj, midi });
        } else if (obj.name === 'Pedal_Sustain') {
          this.sustainPedalMesh = obj;
          obj.userData.baseRotX = obj.rotation.x;
        }
      });
      keyNodes.sort((a, b) => (BLACK_SEMIS.has(b.midi % 12) ? 1 : 0) - (BLACK_SEMIS.has(a.midi % 12) ? 1 : 0));
      keyNodes.forEach(({ obj, midi }) => {
        const isBlack = BLACK_SEMIS.has(midi % 12);
        this.addLocalBoxHitbox(obj, isBlack ? 0.008 : 0.003, 0.032, 0.025, { midi }, this.hitboxes.piano);
      });
      g.rotation.y = Math.PI;
    } else if (inst === 'harp') {
      g.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.name.startsWith('HarpString_')) {
          const idx = parseInt(obj.name.split('_')[1], 10);
          obj.material = obj.material.clone();
          if (obj.material.emissive && obj.material.emissive.getHex() === 0) obj.material.emissive.setHex(0xf4c672);
          this.harpStrings[idx] = obj;
          obj.userData.baseX = obj.position.x;
          const midi = HARP_STRING_MIDIS[idx] ?? 60;
          this.addHarpStringCylinderHitbox(obj, { midi, stringIdx: idx }, this.hitboxes.harp);
        }
      });
      g.rotation.y = Math.PI * 0.43;
    } else if (inst === 'guzheng') {
      g.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.name.startsWith('GuzhengString_')) {
          const idx = parseInt(obj.name.split('_')[1], 10);
          obj.material = obj.material.clone();
          if (obj.material.emissive && obj.material.emissive.getHex() === 0) obj.material.emissive.setHex(0x47e3bf);
          this.guzhengStrings[idx] = obj;
          obj.userData.baseY = obj.position.y;
          const midi = GUZHENG_STRING_MIDIS[idx] ?? 60;
          this.addLocalBoxHitbox(obj, 0.0, 0.045, 0.011, { midi, gzIdx: idx }, this.hitboxes.guzheng);
        }
      });
      g.rotation.y = Math.PI;
    } else if (inst === 'horn') {
      const valveMidis = [60, 64, 67];
      g.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.name.startsWith('Valve_')) {
          const idx = parseInt(obj.name.split('_')[1], 10);
          obj.material = obj.material.clone();
          this.hornValves[idx] = obj;
          obj.userData.baseRotX = obj.rotation.x;
          this.addLocalBoxHitbox(obj, 0.06, 0.09, 0.11, { midi: valveMidis[idx] || 60, valveIdx: idx }, this.hitboxes.horn);
        }
      });
      g.rotation.y = -0.18;
    } else if (inst === 'violin') {
      g.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.name.startsWith('ViolinString_')) {
          const idx = parseInt(obj.name.split('_')[1], 10);
          obj.material = obj.material.clone();
          if (obj.material.emissive && obj.material.emissive.getHex() === 0) obj.material.emissive.setHex(0xf4c672);
          this.violinStrings[idx] = obj;
          obj.userData.baseX = obj.position.x;
          const midi = VIOLIN_STRING_MIDIS[idx] ?? 69;
          this.addLocalBoxHitbox(obj, 0.022, 0.03, 0.03, { midi, vStr: idx }, this.hitboxes.violin);
        } else if (obj.name === 'ViolinBow') {
          this.violinBowObj = obj;
          this.violinBowBaseX = obj.position.x;
        }
      });
      g.rotation.y = 0.08;
    } else if (inst === 'dizi') {
      g.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.name.startsWith('DiziHole_')) {
          const idx = parseInt(obj.name.split('_')[1], 10);
          obj.material = obj.material.clone();
          if (obj.material.emissive && obj.material.emissive.getHex() === 0) obj.material.emissive.setHex(0x47e3bf);
          this.diziHoles[idx] = obj;
          const midi = DIZI_HOLE_MIDIS[idx] ?? 67;
          this.addLocalBoxHitbox(obj, 0.045, 0.05, 0.05, { midi, diziHole: idx }, this.hitboxes.dizi);
        }
      });
    }
  }

  hitTest3D(clientX, clientY) {
    this.pointerNDC.x = (clientX / window.innerWidth) * 2 - 1;
    this.pointerNDC.y = -(clientY / window.innerHeight) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const targets = this.hitboxes[this.currentInst] || [];
    if (!targets.length) return null;
    const hits = this.raycaster.intersectObjects(targets, false);
    return hits.length > 0 ? hits[0].object.userData : null;
  }

  bindPointerEvents() {
    this.renderer.domElement.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const hit = this.hitTest3D(e.clientX, e.clientY);
      if (hit && hit.midi !== undefined) {
        e.stopImmediatePropagation();
        this.controls.enabled = false;
        this.isDraggingPlayable = true;
        this.active3DMidi = hit.midi;
        this.onNoteOn(hit.midi, 0.90, '3d');
      }
    }, true);

    this.renderer.domElement.addEventListener('pointermove', e => {
      if (!this.isMobile || this.isDraggingPlayable) {
        const hit = this.hitTest3D(e.clientX, e.clientY);
        this.containerEl.classList.toggle('hover-playable', !!hit);
        if (this.isDraggingPlayable && hit && hit.midi !== undefined && hit.midi !== this.active3DMidi) {
          if (this.active3DMidi !== null) this.onNoteOff(this.active3DMidi, '3d');
          this.active3DMidi = hit.midi;
          this.onNoteOn(hit.midi, 0.85, '3d');
        }
      }
    });

    const release3D = () => {
      this.controls.enabled = true;
      this.isDraggingPlayable = false;
      if (this.active3DMidi !== null) {
        this.onNoteOff(this.active3DMidi, '3d');
        this.active3DMidi = null;
      }
    };
    window.addEventListener('pointerup', release3D);
    window.addEventListener('pointercancel', release3D);
  }

  update(dt, t, audioEnergy = 0) {
    if (this.isClosing || this.renderer.getContext()?.isContextLost?.()) return;
    const safeDt = Math.min(Math.max(dt || 0.016, 0.001), 0.05);

    if (this.camTweening) {
      const camAlpha = 1 - Math.exp(-safeDt * 6.2);
      this.camera.position.lerp(this.camGoalPos, camAlpha);
      this.controls.target.lerp(this.camGoalTarget, camAlpha);
      if (this.camera.position.distanceTo(this.camGoalPos) < 0.012) this.camTweening = false;
    }
    this.controls.update();

    // Silky framerate-independent audio-reactive stage halo & volumetric beam breathing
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

      this.beamMat.opacity = 0.048 + idleBreath * 0.008 + e * 0.045;
      if (this.innerBeamMat) {
        this.innerBeamMat.opacity = 0.032 + e * 0.042;
      }

      this.motes.rotation.y = t * 0.018;
      this.motes.position.y = Math.sin(t * 0.45) * 0.06;
    }

    // Instrument animations (framerate-independent smoothing)
    if (this.models.piano && this.models.piano.visible) {
      const keyAlpha = 1 - Math.exp(-safeDt * 28);
      const glowAlpha = 1 - Math.exp(-safeDt * 16);
      this.pianoKeyMeshes.forEach((mesh, midi) => {
        const target = this.pianoKeyTargetRot.get(midi) || 0;
        if (Math.abs(target - mesh.rotation.x) > 0.0004) {
          mesh.rotation.x += (target - mesh.rotation.x) * keyAlpha;
        } else if (mesh.rotation.x !== target) {
          mesh.rotation.x = target;
        }

        const targetEm = this.pianoKeyTargetEmissive.get(midi) || 0;
        const curEm = this.pianoKeyCurEmissive.get(midi) || 0;
        if (Math.abs(targetEm - curEm) > 0.004) {
          const nextEm = curEm + (targetEm - curEm) * glowAlpha;
          this.pianoKeyCurEmissive.set(midi, nextEm);
          mesh.material.emissiveIntensity = nextEm;
        } else if (curEm !== targetEm) {
          this.pianoKeyCurEmissive.set(midi, targetEm);
          mesh.material.emissiveIntensity = targetEm;
        }
      });
      if (this.sustainPedalMesh) {
        const baseX = this.sustainPedalMesh.userData.baseRotX || 0;
        this.sustainPedalMesh.rotation.x += ((baseX + this.sustainTargetRotX) - this.sustainPedalMesh.rotation.x) * (1 - Math.exp(-safeDt * 22));
      }
    }

    if (this.models.harp && this.models.harp.visible) {
      for (let i = 0; i < 28; i++) {
        const st = this.harpStrings[i]; if (!st) continue;
        if (this.harpAnim[i] > 0.005) {
          this.harpAnim[i] *= Math.pow(0.035, safeDt);
          st.position.x = st.userData.baseX + Math.sin(t * 95 + i) * 0.012 * this.harpAnim[i];
          st.material.emissiveIntensity = 0.20 + this.harpAnim[i] * 2.8;
        } else {
          st.position.x = st.userData.baseX;
          st.material.emissiveIntensity = 0.20;
        }
      }
    }

    if (this.models.guzheng && this.models.guzheng.visible) {
      for (let i = 0; i < 21; i++) {
        const st = this.guzhengStrings[i]; if (!st) continue;
        if (this.guzhengAnim[i] > 0.005) {
          this.guzhengAnim[i] *= Math.pow(0.035, safeDt);
          st.position.y = st.userData.baseY + Math.sin(t * 108 + i) * 0.010 * this.guzhengAnim[i];
          st.material.emissiveIntensity = 0.18 + this.guzhengAnim[i] * 2.8;
        } else {
          st.position.y = st.userData.baseY;
          st.material.emissiveIntensity = 0.18;
        }
      }
    }

    if (this.models.horn && this.models.horn.visible) {
      const valveAlpha = 1 - Math.exp(-safeDt * 24);
      for (let i = 0; i < 3; i++) {
        const v = this.hornValves[i]; if (!v) continue;
        const base = v.userData.baseRotX || 0;
        v.rotation.x += ((base + this.hornValveTargetRotX[i]) - v.rotation.x) * valveAlpha;
      }
    }

    if (this.models.violin && this.models.violin.visible) {
      for (let i = 0; i < 4; i++) {
        const st = this.violinStrings[i]; if (!st) continue;
        if (this.violinAnim[i] > 0.005) {
          this.violinAnim[i] *= Math.pow(0.06, safeDt);
          st.position.x = st.userData.baseX + Math.sin(t * 115 + i) * 0.006 * this.violinAnim[i];
          st.material.emissiveIntensity = 0.10 + this.violinAnim[i] * 2.4;
        } else {
          st.position.x = st.userData.baseX;
          st.material.emissiveIntensity = 0.10;
        }
      }
      if (this.violinBowObj) {
        this.violinBowObj.position.x += ((this.violinBowBaseX + this.violinBowTargetX) - this.violinBowObj.position.x) * (1 - Math.exp(-safeDt * 7.5));
      }
    }

    if (this.models.dizi && this.models.dizi.visible) {
      for (let i = 0; i < 6; i++) {
        const hole = this.diziHoles[i]; if (!hole) continue;
        if (this.diziAnim[i] > 0.005) {
          this.diziAnim[i] *= Math.pow(0.08, safeDt);
          hole.material.emissiveIntensity = 0.08 + this.diziAnim[i] * 2.5;
        } else {
          hole.material.emissiveIntensity = 0.08;
        }
      }
    }

    // Update pooled musical note spark bursts (zero allocation)
    const stepScale = safeDt * 60;
    for (let i = 0; i < this.poolSize; i++) {
      const b = this.burstPool[i];
      if (b.maxLife <= 0) continue;
      b.age += safeDt;
      if (b.age >= b.maxLife) {
        b.maxLife = 0;
        b.sprite.visible = false;
        continue;
      }
      const p = b.age / b.maxLife;
      const easeOut = 1 - (1 - p) * (1 - p);
      b.sprite.position.x += (b.vel.x + Math.sin(t * 5.2 + b.swirlPhase) * b.swirlAmp) * stepScale;
      b.sprite.position.y += b.vel.y * (1 - p * 0.45) * stepScale;
      b.sprite.position.z += (b.vel.z + Math.cos(t * 4.8 + b.swirlPhase) * b.swirlAmp) * stepScale;

      // Crisp pop-in then silky ease-out taper
      const scaleEnv = p < 0.18 ? (0.35 + (p / 0.18) * 0.65) : (1 - easeOut * 0.85);
      b.sprite.scale.setScalar(Math.max(0.015, b.baseScale * scaleEnv));
      b.sprite.material.opacity = (1 - p) * (1 - p) * 0.92;
    }

    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    if (this.isClosing || window.innerWidth <= 0 || window.innerHeight <= 0) return;
    this.isMobile = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820;
    const aspect = window.innerWidth / window.innerHeight;
    this.camera.aspect = aspect;
    this.camera.fov = getCameraFov(aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.applyCameraPreset(this.currentCamPreset, true);
  }

  dispose() {
    this.isClosing = true;
    try {
      this._ownedTextures.forEach(tex => tex.dispose());
      this._ownedTextures.length = 0;
      this.dracoLoader.dispose();
      this.controls.dispose();
      this.renderer.dispose();
    } catch {}
  }
}
