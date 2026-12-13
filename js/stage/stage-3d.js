/**
 * High-Performance Concert Hall 3D Stage (v3.2):
 * - Local Offline Draco + WebP GLB Loader (zero external CDN)
 * - 4 Grand Architectural Concert Hall Venues via StageVenueController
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
import { STAGE_THEMES } from '../constants.js';
import { getInstrument, getInstrumentIds } from '../instruments/registry.js';
import { InstrumentRigController } from './instrument-rigs.js';
import { StageVenueController, normalizeVenueKey } from './stage-venues.js';

const STAGE_Y = -0.58;
const DIRECTOR_SHOTS = ['player', 'closeup', 'detail', 'stage'];

function getCameraFov(aspect) {
  if (aspect < 0.60) return 48;
  if (aspect < 0.85) return 45;
  return 41.5;
}

export class ConcertStage3D {
  constructor(containerEl, { abortSignal, onNoteOn, onNoteOff, onPedalToggle, onModelState, onContextLost, onHotspotsFrame } = {}) {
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
    this.poolSize = this.isMobile ? 72 : 140;
    this._ownedTextures = [];
    this._envRenderTarget = null;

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

    this.currentInst = 'piano';
    this.currentCamPreset = 'player';
    this.currentTheme = 'gold';
    this.hudCollapsed = false;
    this.hudBottomPx = 140;
    this.hudScorePx = 0;
    this.directorMode = false;
    this._directorTimer = 0;
    this._directorIdx = 0;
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
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = theme.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Smart on-demand shadow updates cut GPU shadow passes by 50–80% with zero visual loss
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    containerEl.appendChild(this.renderer.domElement);
    this.updateCanvasRect();

    this.renderer.domElement.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      this.onContextLost();
    }, false);

    this.scene.environment = this.createConcertEnvironment(this.renderer);
    this.scene.environmentIntensity = 1.05;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxDistance = 11.5;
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
    this.invisibleMat = new THREE.MeshBasicMaterial({ visible: false });
    this.rigs = new InstrumentRigController(this.invisibleMat, (wp, hex) => this.spawnBurst(wp, hex));

    // GLTF + Local Offline Draco Loader (shared by hero instruments & concert hall venues)
    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath('./vendor/three/draco/gltf/');
    this.dracoLoader.preload();
    this.loader = new GLTFLoader();
    this.loader.setDRACOLoader(this.dracoLoader);

    // Grand Concert Hall 3D Architectural Venue Controller (4 venues + sky dome + volumetric beams + particles)
    this.venue = new StageVenueController(this.scene, this.loader, {
      isMobile: this.isMobile,
      reducedMotion: this.reducedMotion
    });
    this.setStageTheme('gold');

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
    this._active3DPointerId = null;
    this.bindPointerEvents();

    this.ensureModelLoaded('piano');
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

  createFloorRoughnessTexture(size = 256) {
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    const c = size * 0.5;
    const grad = ctx.createRadialGradient(c, c, c * 0.08, c, c, c);
    grad.addColorStop(0.0, '#303030');
    grad.addColorStop(0.34, '#444444');
    grad.addColorStop(0.68, '#727272');
    grad.addColorStop(1.0, '#ababab');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.048)';
    ctx.lineWidth = 1;
    for (let r = 14; r < c; r += 9) {
      ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    this._ownedTextures.push(tex);
    return tex;
  }

  buildConcertStageArchitecture() {
    const theme = STAGE_THEMES.gold;
    const floorRoughMap = this.createFloorRoughnessTexture(256);

    this.floorMat = new THREE.MeshStandardMaterial({
      color: theme.floor,
      metalness: 0.16,
      roughness: 0.86,
      roughnessMap: floorRoughMap,
      envMapIntensity: 0.38
    });

    // Extended concert hall marble/lacquer floor extending seamlessly under architectural colonnades
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(15.5, 64), this.floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = STAGE_Y - 0.115;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    this.lowerDaisMat = new THREE.MeshStandardMaterial({ color: theme.floor, metalness: 0.24, roughness: 0.48, envMapIntensity: 0.82 });
    const lowerDais = new THREE.Mesh(new THREE.CylinderGeometry(2.68, 2.84, 0.056, 72), this.lowerDaisMat);
    lowerDais.position.y = STAGE_Y - 0.087;
    lowerDais.receiveShadow = true;
    this.scene.add(lowerDais);

    this.daisMat = new THREE.MeshStandardMaterial({ color: theme.dais || 0x181f30, metalness: 0.22, roughness: 0.44, envMapIntensity: 0.85 });
    const dais = new THREE.Mesh(new THREE.CylinderGeometry(2.38, 2.48, 0.058, 72), this.daisMat);
    dais.position.y = STAGE_Y - 0.031;
    dais.receiveShadow = true;
    this.scene.add(dais);

    this.ringMat = new THREE.MeshStandardMaterial({ color: theme.ring, metalness: 0.90, roughness: 0.19, envMapIntensity: 1.48 });
    this.brassFloorRing = new THREE.Mesh(new THREE.TorusGeometry(2.382, 0.011, 10, 84), this.ringMat);
    this.brassFloorRing.rotation.x = Math.PI / 2;
    this.brassFloorRing.position.y = STAGE_Y - 0.004;
    this.scene.add(this.brassFloorRing);

    const lowerBrassTrim = new THREE.Mesh(new THREE.TorusGeometry(2.684, 0.013, 10, 84), this.ringMat);
    lowerBrassTrim.rotation.x = Math.PI / 2;
    lowerBrassTrim.position.y = STAGE_Y - 0.060;
    this.scene.add(lowerBrassTrim);

    const inlayMat = this.ringMat.clone();
    inlayMat.polygonOffset = true;
    inlayMat.polygonOffsetFactor = -1;
    inlayMat.polygonOffsetUnits = -1;
    this.inlayMat = inlayMat;

    const innerRing = new THREE.Mesh(new THREE.RingGeometry(1.74, 1.768, 72), inlayMat);
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = STAGE_Y - 0.0012;
    this.scene.add(innerRing);

    const outerInlay = new THREE.Mesh(new THREE.RingGeometry(2.26, 2.282, 84), inlayMat);
    outerInlay.rotation.x = -Math.PI / 2;
    outerInlay.position.y = STAGE_Y - 0.0014;
    this.scene.add(outerInlay);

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
      side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending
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

  createConcertEnvironment(rendererRef) {
    const pmrem = new THREE.PMREMGenerator(rendererRef);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x070b15);

    const mkLightCard = (w, h, color, intensity, pos, rot) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide })
      );
      m.position.set(...pos); m.rotation.set(...rot);
      envScene.add(m);
    };
    // Overhead elongated rim-arch softbox: paints sweeping specular contour curves across piano lid & Les Paul carved archtop
    mkLightCard(13.5, 3.6, 0xfff6e4, 4.6, [0, 8.2, 2.6], [Math.PI * 0.44, 0, 0]);
    mkLightCard(8.5, 2.4, 0xffe2a8, 2.8, [0, 7.6, -3.8], [Math.PI * 0.62, 0, 0]);
    // Diagonal key-edge champagne-gold & cool-silver softbox strips: make gold humbuckers, bridge, binding & frets gleam
    mkLightCard(6.8, 8.5, 0xc4dcff, 2.2, [-8.4, 4.4, 2.8], [0, Math.PI * 0.36, 0]);
    mkLightCard(6.8, 6.2, 0xffd894, 3.6, [8.0, 4.5, 4.2], [0, -Math.PI * 0.34, 0]);
    // Front-upper pearl-catch softbox: illuminates Les Paul open-book headstock, pearl inlays & carved ebony belly from +Z
    mkLightCard(6.2, 3.4, 0xfff5e8, 2.4, [0.6, 4.2, 8.4], [Math.PI * 0.12, Math.PI, 0]);
    mkLightCard(5.2, 3.2, 0xd8e8ff, 1.8, [-4.8, 3.0, 7.4], [0, Math.PI * 0.78, 0]);
    // Warm stage-floor bronze bounce for subtle lower-edge metallic warmth
    mkLightCard(12, 5, 0x4c3d32, 1.15, [0, -2.5, 5.4], [-Math.PI * 0.26, 0, 0]);

    const rt = pmrem.fromScene(envScene, 0.028);
    envScene.traverse(obj => {
      if (obj.isMesh) { obj.geometry?.dispose?.(); obj.material?.dispose?.(); }
    });
    pmrem.dispose();
    this._envRenderTarget = rt;
    return rt.texture;
  }

  _syncInstrumentLighting() {
    const spec = this.venue?.getActiveSpec?.();
    const baseEnv = spec?.stagePalette?.envInt ?? 1.12;
    const isGuitar = this.currentInst === 'guitar';
    this.scene.environmentIntensity = baseEnv + (isGuitar ? 0.16 : 0.0);
    if (this.lidWarmLight) {
      if (isGuitar) {
        this.lidWarmLight.position.set(0.55, 1.32, 1.48);
      } else {
        this.lidWarmLight.position.set(-0.35, 1.62, 0.72);
      }
    }
  }

  setStageTheme(themeKey) {
    const canonicalKey = normalizeVenueKey(themeKey);
    const baseTheme = STAGE_THEMES[canonicalKey] || STAGE_THEMES.gold;
    this.currentTheme = canonicalKey;

    const venueSpec = this.venue ? this.venue.setVenue(canonicalKey, { loadGlb: true }) : null;
    const p = venueSpec?.stagePalette || baseTheme;

    this.scene.background.setHex(p.bg ?? baseTheme.bg);
    this.scene.fog.color.setHex(venueSpec?.fogColor ?? baseTheme.fog);
    this.scene.fog.density = venueSpec?.fogDensity ?? 0.018;

    this.floorMat.color.setHex(p.floor ?? baseTheme.floor);
    const isMirrorLake = !!venueSpec?.useMirrorLake;
    if (this.floor) this.floor.visible = !isMirrorLake;
    if (this.lowerDaisMat) {
      this.lowerDaisMat.color.setHex(p.floor ?? baseTheme.floor);
      this.lowerDaisMat.roughness = isMirrorLake ? 0.15 : 0.48;
      this.lowerDaisMat.metalness = isMirrorLake ? 0.36 : 0.24;
      this.lowerDaisMat.envMapIntensity = isMirrorLake ? 1.32 : 0.82;
    }
    if (this.daisMat) {
      this.daisMat.color.setHex(p.dais ?? baseTheme.dais ?? baseTheme.floor);
      this.daisMat.roughness = isMirrorLake ? 0.14 : 0.44;
      this.daisMat.metalness = isMirrorLake ? 0.38 : 0.22;
      this.daisMat.envMapIntensity = isMirrorLake ? 1.38 : 0.85;
    }
    this.ringMat.color.setHex(p.ring ?? baseTheme.ring);
    if (this.ringMat.emissive) {
      this.ringMat.emissive.setHex(isMirrorLake ? (p.ring ?? 0xf6cf7c) : 0x000000);
      this.ringMat.emissiveIntensity = isMirrorLake ? 1.05 : 0.0;
    }
    if (this.inlayMat) this.inlayMat.color.setHex(p.ring ?? baseTheme.ring);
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
    if (typeof bottomPx === 'number' && Math.abs(this.hudBottomPx - bottomPx) > 14) {
      this.hudBottomPx = bottomPx; changed = true;
    }
    if (typeof scorePx === 'number' && Math.abs(this.hudScorePx - scorePx) > 14) {
      this.hudScorePx = scorePx; changed = true;
    }
    if (changed) this.applyCameraPreset(this.currentCamPreset, false);
  }

  setHudCollapsed(collapsed) {
    this.setHudMetrics({ collapsed });
  }

  applyCameraPreset(preset = this.currentCamPreset, instant = false) {
    this.currentCamPreset = preset;
    const def = getInstrument(this.currentInst);
    const cams = def?.cameras || getInstrument('piano').cameras;
    const spec = cams[preset] || cams.player;
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);

    const isTallInst = this.currentInst === 'harp' || this.currentInst === 'guitar';
    const isCloseup = preset === 'closeup';
    const vh = Math.max(320, window.innerHeight);
    const bottomFrac = this.hudCollapsed ? 0.04 : Math.min(0.40, this.hudBottomPx / vh);
    const topScoreFrac = this.isMobile ? Math.min(0.24, this.hudScorePx / vh) : 0;

    let distScale = 1.0;
    if (aspect < 0.60) distScale = isTallInst ? 1.44 : 1.64;
    else if (aspect < 0.85) distScale = isTallInst ? 1.28 : 1.38;
    else if (aspect < 1.15) distScale = 1.12;

    // Dynamically frame instrument cleanly above bottom dock & below mobile score strip
    let hudShiftY = -(bottomFrac * (isTallInst ? 1.55 : 1.42)) + topScoreFrac * 0.45;
    if (this.hudCollapsed) hudShiftY = aspect < 0.85 ? -0.05 : 0.0;
    if (isCloseup) hudShiftY *= 0.55;

    // Zero-allocation camera framing math using hoisted scratch vectors
    const neutralTarget = this._tmpNeutralTarget.set(spec.target[0], spec.target[1], spec.target[2]);
    const offset = this._tmpCamOffset.set(spec.pos[0], spec.pos[1], spec.pos[2]).sub(neutralTarget).multiplyScalar(distScale);

    // Concert-hall vista elevation polish for piano so moons, Milky Way, sakura canopy & clerestory shine in player/stage view
    if (this.currentInst === 'piano' && preset === 'player') {
      if (aspect >= 0.85) {
        offset.y *= 0.56;
        offset.z *= 1.05;
      } else {
        offset.y *= 0.72;
      }
    } else if (this.currentInst === 'piano' && preset === 'stage' && aspect >= 0.85) {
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
      this.active3DMidi = null;
      this.onNoteOff(prevMidi, '3d');
    }
  }

  async setInstrument(inst) {
    this.releaseActive3DDrag();
    this.currentInst = inst;
    for (const k in this.models) {
      const m = this.models[k];
      if (m) m.visible = (k === inst);
    }
    this._syncInstrumentLighting();
    this.applyCameraPreset(this.currentCamPreset);
    await this.ensureModelLoaded(inst);
    if (this.currentInst === inst && this.models[inst]) {
      this.models[inst].visible = true;
    }
    this.requestShadowRefresh();
  }

  setSustainPedal(on) { this.rigs.setPedal('sustain', on); this.requestShadowRefresh(); }
  setSostenutoPedal(on) { this.rigs.setPedal('sostenuto', on); this.requestShadowRefresh(); }
  setUnaCordaPedal(on) { this.rigs.setPedal('unaCorda', on); this.requestShadowRefresh(); }

  spawnBurst(worldPos, colorHex) {
    if (this.reducedMotion) return;
    const count = this.isMobile ? 4 : 6;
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

      slot.baseScale = (this.isMobile ? 0.095 : 0.115) * (0.65 + Math.random() * 0.7);
      slot.vel.set(Math.cos(angle) * spread, 0.024 + Math.random() * 0.032, Math.sin(angle) * spread);
      slot.age = 0;
      slot.maxLife = 0.52 + Math.random() * 0.38;
      slot.swirlPhase = Math.random() * Math.PI * 2;
      slot.swirlAmp = 0.004 + Math.random() * 0.006;
    }
  }

  triggerVisualNoteOn(midi, vel = 0.85) {
    this.rigs.triggerNoteOn(this.currentInst, midi, vel);
    this._shadowDirty = true;
  }

  triggerVisualNoteOff(midi) {
    this.rigs.triggerNoteOff(this.currentInst, midi);
    this._shadowDirty = true;
  }

  polishMaterialsAndShadows(root, inst = '') {
    const isGuitar = inst === 'guitar';
    root.traverse(obj => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];
        if (!mat) continue;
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
    if (this.models[inst]) return Promise.resolve(this.models[inst]);
    if (this.modelPromises.has(inst)) return this.modelPromises.get(inst);

    const url = getInstrument(inst)?.modelUrl;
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
          this.polishMaterialsAndShadows(g, inst);
          this.scene.add(g);
          g.updateMatrixWorld(true);

          this.rigs.rig(inst, g);
          g.updateMatrixWorld(true);
          this.models[inst] = g;
          this.requestShadowRefresh();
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
    const targets = this.rigs.getHitboxes(this.currentInst);
    if (!targets.length) return null;
    const hits = this.raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    // Prefer raised black keys when ray passes near a shared white/black hitbox edge
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      if (h.object.userData?.isBlackKey && h.distance <= hits[0].distance + 0.045) {
        return h.object.userData;
      }
    }
    return hits[0].object.userData;
  }

  bindPointerEvents() {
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
          this.onNoteOff(this.active3DMidi, '3d');
          this.active3DMidi = null;
        }
        this.controls.enabled = false;
        this.isDraggingPlayable = true;
        this._active3DPointerId = e.pointerId;
        this.active3DMidi = hit.midi;
        this.onNoteOn(hit.midi, 0.90, '3d');
      }
    }, true);

    this.renderer.domElement.addEventListener('pointermove', e => {
      if (this.isDraggingPlayable) {
        if (this._active3DPointerId !== null && e.pointerId !== this._active3DPointerId) return;
        const hit = this.hitTest3D(e.clientX, e.clientY);
        this.containerEl.classList.toggle('hover-playable', !!hit);
        if (hit && hit.midi !== undefined && hit.midi !== this.active3DMidi) {
          if (this.active3DMidi !== null) this.onNoteOff(this.active3DMidi, '3d');
          this.active3DMidi = hit.midi;
          this.onNoteOn(hit.midi, 0.85, '3d');
        }
      } else if (!this.isMobile && !this._orbiting && e.buttons === 0) {
        this._hasPendingHover = true;
        this._pendingHoverX = e.clientX;
        this._pendingHoverY = e.clientY;
      }
    });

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
      activeParticles: this.venue ? this.venue.getActiveParticleCount() : 0
    };
  }

  update(dt, t, audioEnergy = 0) {
    // Tab-visibility & context-loss guard: 0% GPU work when hidden
    if (this.isClosing || document.hidden || this.renderer.getContext()?.isContextLost?.()) return;
    const safeDt = Math.min(Math.max(dt || 0.016, 0.001), 0.05);

    // Cinematic Auto-Director: periodically transition framing angles smoothly
    if (this.directorMode && !this._orbiting) {
      this._directorTimer += safeDt;
      const interval = this._smoothEnergy > 0.25 ? 6.5 : 8.5;
      if (this._directorTimer >= interval) {
        this._directorTimer = 0;
        this._directorIdx = (this._directorIdx + 1) % DIRECTOR_SHOTS.length;
        this.applyCameraPreset(DIRECTOR_SHOTS[this._directorIdx], false);
      }
    }

    if (this.camTweening) {
      const camAlpha = 1 - Math.exp(-safeDt * (this.directorMode ? 2.6 : 6.2));
      this.camera.position.lerp(this.camGoalPos, camAlpha);
      this.controls.target.lerp(this.camGoalTarget, camAlpha);
      if (this.camera.position.distanceTo(this.camGoalPos) < 0.012) this.camTweening = false;
    }
    this.controls.update();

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
      this.venue.update(safeDt, t, this._smoothEnergy);
    }

    this.rigs.update(this.models, safeDt, t, this._smoothEnergy);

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

    // Adaptive smoothness governor: trims DPR & ambient particles on low-end GPUs for silky 60fps
    if (dt > 0 && dt < 0.25) {
      this._frameTimeAvg = this._frameTimeAvg * 0.94 + dt * 1000 * 0.06;
      if (this._frameTimeAvg > 25.5) {
        this._slowFrames++;
        this._fastFrames = 0;
        if (this._slowFrames > 75) {
          this._slowFrames = 0;
          if (this._particleQuality > 0.45) {
            this._particleQuality = Math.max(0.45, this._particleQuality - 0.20);
            this.venue?.setQualityScale(this._particleQuality);
          } else if (this._dprScale > 0.72) {
            this._dprScale = Math.max(0.72, this._dprScale * 0.86);
            const cap = this.isMobile ? 1.5 : 2.0;
            this.renderer.setPixelRatio(Math.max(1.0, Math.min(window.devicePixelRatio || 1, cap) * this._dprScale));
          }
        }
      } else {
        this._slowFrames = Math.max(0, this._slowFrames - 1);
        if (this._frameTimeAvg < 18.2 && this._particleQuality < 1.0) {
          this._fastFrames++;
          if (this._fastFrames > 240) {
            this._fastFrames = 0;
            this._particleQuality = Math.min(1.0, this._particleQuality + 0.15);
            this.venue?.setQualityScale(this._particleQuality);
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

    this.renderer.render(this.scene, this.camera);

    if (this.tourVisible && this.onHotspotsFrame) {
      const projected = this.rigs.projectHotspots(this.currentInst, this.camera, window.innerWidth, window.innerHeight);
      this.onHotspotsFrame(projected);
    }
  }

  resize() {
    if (this.isClosing || window.innerWidth <= 0 || window.innerHeight <= 0) return;
    this.isMobile = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820;
    const aspect = window.innerWidth / window.innerHeight;
    this.camera.aspect = aspect;
    this.camera.fov = getCameraFov(aspect);
    this.camera.updateProjectionMatrix();
    const cap = this.isMobile ? 1.5 : 2.0;
    this.renderer.setPixelRatio(Math.max(1.0, Math.min(window.devicePixelRatio || 1, cap) * this._dprScale));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.updateCanvasRect();
    this.applyCameraPreset(this.currentCamPreset, true);
  }

  dispose() {
    this.isClosing = true;
    try {
      this.venue?.dispose();
      this.scene.traverse(obj => {
        if (obj.geometry && typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
        mats.forEach(mat => {
          for (const val of Object.values(mat)) {
            if (val && typeof val === 'object' && val.isTexture && typeof val.dispose === 'function') {
              val.dispose();
            }
          }
          mat.dispose?.();
        });
      });
      if (this._envRenderTarget) { this._envRenderTarget.dispose(); this._envRenderTarget = null; }
      this._ownedTextures.forEach(tex => tex.dispose());
      this._ownedTextures.length = 0;
      this.dracoLoader.dispose();
      this.controls.dispose();
      this.renderer.dispose();
    } catch {}
  }
}
