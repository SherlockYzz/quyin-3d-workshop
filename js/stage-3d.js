/**
 * High-Performance Concert Hall 3D Stage:
 * - Draco + WebP GLB Loader with STRICT on-demand lazy loading (first load = 202KB only!)
 * - Adaptive Mobile GPU scaling (DPR, shadow map size, portrait camera framing)
 * - Sculpted multi-tier concert plinth, volumetric spotlight beam & audio-reactive stage halo
 * - Enhanced PBR material polish & per-part cloned emissive rigs
 * - Pooled 3D note spark bursts (zero runtime GC allocation)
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

export class ConcertStage3D {
  constructor(containerEl, { onNoteOn, onNoteOff, onModelState, onContextLost } = {}) {
    this.containerEl = containerEl;
    this.onNoteOn = onNoteOn || (() => {});
    this.onNoteOff = onNoteOff || (() => {});
    this.onModelState = onModelState || (() => {});
    this.onContextLost = onContextLost || (() => {});

    this.isMobile = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;
    this.poolSize = this.isMobile ? 64 : 120;

    this.currentInst = 'piano';
    this.currentCamPreset = 'player';
    this.currentTheme = 'gold';
    this.isClosing = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(STAGE_THEMES.gold.bg);
    this.scene.fog = new THREE.FogExp2(STAGE_THEMES.gold.fog, 0.038);

    const aspect = Math.max(0.3, window.innerWidth / Math.max(1, window.innerHeight));
    this.camera = new THREE.PerspectiveCamera(aspect < 0.85 ? 46 : 39, aspect, 0.08, 100);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isMobile || window.devicePixelRatio < 2,
      powerPreference: 'high-performance'
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = STAGE_THEMES.gold.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    containerEl.appendChild(this.renderer.domElement);

    this.renderer.domElement.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      this.onContextLost();
    }, false);

    this.scene.environment = this.createConcertEnvironment(this.renderer);
    this.scene.environmentIntensity = 1.18;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxDistance = 13;
    this.controls.minDistance = 1.15;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 0.72;

    // Stage Lights
    this.hemiLight = new THREE.HemisphereLight(STAGE_THEMES.gold.hemiSky, STAGE_THEMES.gold.hemiGround, 0.76);
    this.scene.add(this.hemiLight);

    const shadowRes = this.isMobile ? 1024 : 2048;
    this.keyLight = new THREE.DirectionalLight(STAGE_THEMES.gold.keyColor, STAGE_THEMES.gold.keyInt);
    this.keyLight.position.set(3.6, 5.8, 4.3);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.keyLight.shadow.camera.near = 0.8;
    this.keyLight.shadow.camera.far = 16;
    this.keyLight.shadow.camera.left = -3.0;
    this.keyLight.shadow.camera.right = 3.0;
    this.keyLight.shadow.camera.top = 3.0;
    this.keyLight.shadow.camera.bottom = -3.0;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.015;
    this.keyLight.shadow.radius = 2.5;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(STAGE_THEMES.gold.rimColor, STAGE_THEMES.gold.rimInt);
    this.rimLight.position.set(-4.6, 3.8, -3.6);
    this.scene.add(this.rimLight);

    this.lidWarmLight = new THREE.PointLight(STAGE_THEMES.gold.warmColor, STAGE_THEMES.gold.warmInt, 9.0, 1.4);
    this.lidWarmLight.position.set(-0.35, 1.55, 0.65);
    this.scene.add(this.lidWarmLight);

    // Sculpted Multi-Tier Concert Plinth + Double Brass Inlay + Audio-Reactive Stage Halo + Volumetric Beam
    this.buildConcertStageArchitecture();

    // Ambient Dust Motes
    const moteCount = this.isMobile ? 48 : 96;
    const moteGeo = new THREE.BufferGeometry();
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      motePos[i * 3] = (Math.random() - 0.5) * 11;
      motePos[i * 3 + 1] = -0.1 + Math.random() * 4.8;
      motePos[i * 3 + 2] = (Math.random() - 0.5) * 9;
    }
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    this.moteMat = new THREE.PointsMaterial({ color: STAGE_THEMES.gold.moteColor, size: 0.032, transparent: true, opacity: 0.48 });
    this.motes = new THREE.Points(moteGeo, this.moteMat);
    this.scene.add(this.motes);

    // Pooled 3D Note Spark Bursts
    this.burstGeo = new THREE.SphereGeometry(0.022, 8, 8);
    this.burstPool = [];
    this.poolCursor = 0;
    for (let i = 0; i < this.poolSize; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xf4c672, transparent: true, opacity: 0 });
      const mesh = new THREE.Mesh(this.burstGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.burstPool.push({ mesh, vel: new THREE.Vector3(), life: 0 });
    }

    // Instrument containers & rig state
    this.models = { piano: null, violin: null, dizi: null, harp: null, guzheng: null, horn: null };
    this.modelPromises = new Map();
    this.hitboxes = { piano: [], violin: [], dizi: [], harp: [], guzheng: [], horn: [] };
    this.invisibleMat = new THREE.MeshBasicMaterial({ visible: false });

    this.pianoKeyMeshes = new Map();
    this.pianoKeyTargetRot = new Map();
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

  buildConcertStageArchitecture() {
    // Main polished concert stage floor
    this.floorMat = new THREE.MeshStandardMaterial({
      color: STAGE_THEMES.gold.floor,
      metalness: 0.30,
      roughness: 0.36
    });
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(10.5, 72), this.floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = STAGE_Y;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    // Subtle elevated dark-marble inner dais (flush at STAGE_Y top so models sit solidly!)
    this.daisMat = new THREE.MeshStandardMaterial({
      color: 0x1a2030,
      metalness: 0.28,
      roughness: 0.28
    });
    const dais = new THREE.Mesh(new THREE.CylinderGeometry(2.38, 2.52, 0.08, 72), this.daisMat);
    dais.position.y = STAGE_Y - 0.041;
    dais.receiveShadow = true;
    this.scene.add(dais);

    // Double recessed brass inlay rings
    this.ringMat = new THREE.MeshStandardMaterial({
      color: STAGE_THEMES.gold.ring,
      metalness: 0.88,
      roughness: 0.24
    });
    this.brassFloorRing = new THREE.Mesh(new THREE.RingGeometry(2.35, 2.40, 96), this.ringMat);
    this.brassFloorRing.rotation.x = -Math.PI / 2;
    this.brassFloorRing.position.y = STAGE_Y + 0.0018;
    this.scene.add(this.brassFloorRing);

    const innerRing = new THREE.Mesh(new THREE.RingGeometry(1.76, 1.78, 72), this.ringMat);
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = STAGE_Y + 0.0014;
    this.scene.add(innerRing);

    // Audio-reactive glowing stage halo
    this.haloMat = new THREE.MeshBasicMaterial({
      color: STAGE_THEMES.gold.ring,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.stageHalo = new THREE.Mesh(new THREE.RingGeometry(2.41, 2.66, 96), this.haloMat);
    this.stageHalo.rotation.x = -Math.PI / 2;
    this.stageHalo.position.y = STAGE_Y + 0.0022;
    this.scene.add(this.stageHalo);

    // Soft overhead volumetric spotlight cone (adds true concert hall depth!)
    this.beamMat = new THREE.MeshBasicMaterial({
      color: STAGE_THEMES.gold.keyColor,
      transparent: true,
      opacity: 0.032,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const beam = new THREE.Mesh(new THREE.ConeGeometry(3.2, 7.6, 40, 1, true), this.beamMat);
    beam.position.set(0, STAGE_Y + 3.8, 0);
    this.scene.add(beam);
  }

  createConcertEnvironment(rendererRef) {
    const pmrem = new THREE.PMREMGenerator(rendererRef);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x0b101b);

    const mkLightCard = (w, h, color, intensity, pos, rot) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide })
      );
      m.position.set(...pos);
      m.rotation.set(...rot);
      envScene.add(m);
    };
    mkLightCard(10, 6, 0xfff1d6, 3.4, [0, 8.0, 2.0], [Math.PI * 0.42, 0, 0]);
    mkLightCard(6, 8, 0x99ccff, 2.2, [-8.5, 4.0, -3.5], [0, Math.PI * 0.42, 0]);
    mkLightCard(6, 5, 0xf6cf88, 2.6, [8.0, 4.2, 4.0], [0, -Math.PI * 0.36, 0]);
    mkLightCard(12, 4, 0x4b5c82, 1.1, [0, -2.5, 6.0], [-Math.PI * 0.25, 0, 0]);
    const rt = pmrem.fromScene(envScene, 0.035);
    pmrem.dispose();
    return rt.texture;
  }

  setStageTheme(themeKey) {
    const t = STAGE_THEMES[themeKey] || STAGE_THEMES.gold;
    this.currentTheme = themeKey;
    this.scene.background.setHex(t.bg);
    this.scene.fog.color.setHex(t.fog);
    this.floorMat.color.setHex(t.floor);
    this.ringMat.color.setHex(t.ring);
    this.haloMat.color.setHex(t.ring);
    this.beamMat.color.setHex(t.keyColor);
    this.hemiLight.color.setHex(t.hemiSky);
    this.hemiLight.groundColor.setHex(t.hemiGround);
    this.keyLight.color.setHex(t.keyColor);
    this.keyLight.intensity = t.keyInt;
    this.rimLight.color.setHex(t.rimColor);
    this.rimLight.intensity = t.rimInt;
    this.lidWarmLight.color.setHex(t.warmColor);
    this.lidWarmLight.intensity = t.warmInt;
    this.moteMat.color.setHex(t.moteColor);
    this.renderer.toneMappingExposure = t.exposure;
  }

  setAutoOrbit(enabled) {
    this.controls.autoRotate = !!enabled && !this.reducedMotion;
  }

  applyCameraPreset(preset = this.currentCamPreset, instant = false) {
    this.currentCamPreset = preset;
    const spec = (CAM_PRESETS[this.currentInst] || CAM_PRESETS.piano)[preset] || CAM_PRESETS.piano.player;
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    // Pull camera back gracefully on portrait phones so full instrument fits cleanly above bottom HUD!
    const distScale = aspect < 0.72 ? 1.48 : (aspect < 0.95 ? 1.24 : 1.0);
    const yOffset = aspect < 0.72 ? -0.18 : 0.0;

    const target = new THREE.Vector3(spec.target[0], spec.target[1] + yOffset, spec.target[2]);
    const pos = new THREE.Vector3(...spec.pos);
    const offset = pos.clone().sub(target).multiplyScalar(distScale);
    this.camGoalTarget.copy(target);
    this.camGoalPos.copy(target).add(offset);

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
    const count = this.isMobile ? 3 : 4;
    for (let i = 0; i < count; i++) {
      const slot = this.burstPool[this.poolCursor];
      this.poolCursor = (this.poolCursor + 1) % this.poolSize;
      slot.mesh.position.copy(worldPos);
      slot.mesh.material.color.setHex(colorHex);
      slot.mesh.material.opacity = 0.88;
      slot.mesh.scale.setScalar(1.0);
      slot.mesh.visible = true;
      slot.vel.set(
        (Math.random() - 0.5) * 0.028,
        0.016 + Math.random() * 0.034,
        (Math.random() - 0.5) * 0.028
      );
      slot.life = 1.0;
    }
  }

  triggerVisualNoteOn(midi, vel = 0.85) {
    if (this.currentInst === 'piano' && this.pianoKeyMeshes.has(midi)) {
      const mesh = this.pianoKeyMeshes.get(midi);
      this.pianoKeyTargetRot.set(midi, -0.095);
      mesh.material.emissive.setHex(BLACK_SEMIS.has(midi % 12) ? 0x38bdf8 : 0xf4c672);
      mesh.material.emissiveIntensity = 0.42 + vel * 0.42;
      const wp = new THREE.Vector3();
      mesh.getWorldPosition(wp);
      wp.z += 0.24; wp.y += 0.04;
      this.spawnBurst(wp, BLACK_SEMIS.has(midi % 12) ? 0x4cc2ff : 0xf4c672);
    } else if (this.currentInst === 'harp') {
      const sIdx = findNearestIndex(HARP_STRING_MIDIS, midi);
      this.harpAnim[sIdx] = 1.0;
      if (this.harpStrings[sIdx]) {
        const wp = new THREE.Vector3();
        this.harpStrings[sIdx].getWorldPosition(wp);
        this.spawnBurst(wp, 0xf4c672);
      }
    } else if (this.currentInst === 'guzheng') {
      const best = findNearestIndex(GUZHENG_STRING_MIDIS, midi);
      this.guzhengAnim[best] = 1.0;
      if (this.guzhengStrings[best]) {
        const wp = new THREE.Vector3();
        this.guzhengStrings[best].getWorldPosition(wp);
        this.spawnBurst(wp, 0x47e3bf);
      }
    } else if (this.currentInst === 'horn') {
      const vIdx = ((midi % 3) + 3) % 3;
      const v = this.hornValves[vIdx];
      if (v) {
        this.hornValveTargetRotX[vIdx] = 0.22;
        v.material.emissive.setHex(0xf4c672);
        v.material.emissiveIntensity = 0.45;
        const wp = new THREE.Vector3();
        v.getWorldPosition(wp);
        this.spawnBurst(wp, 0xf4c672);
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
        const wp = new THREE.Vector3();
        this.violinStrings[vIdx].getWorldPosition(wp);
        this.spawnBurst(wp, 0xf4c672);
      }
    } else if (this.currentInst === 'dizi') {
      const deg = ((midi - 62) % 12 + 12) % 12;
      const openCount = Math.min(6, Math.max(1, Math.round((deg / 11) * 6)));
      for (let h = 0; h < openCount; h++) this.diziAnim[h] = 1.0;
      const targetHole = this.diziHoles[openCount - 1];
      if (targetHole) {
        const wp = new THREE.Vector3();
        targetHole.getWorldPosition(wp);
        this.spawnBurst(wp, 0x47e3bf);
      }
    }
  }

  triggerVisualNoteOff(midi) {
    if (this.pianoKeyMeshes.has(midi)) {
      this.pianoKeyTargetRot.set(midi, 0);
      this.pianoKeyMeshes.get(midi).material.emissiveIntensity = 0;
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
      if (obj.material) {
        obj.material.envMapIntensity = Math.max(1.15, obj.material.envMapIntensity || 1.15);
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

    if (this.camTweening) {
      this.camera.position.lerp(this.camGoalPos, 0.095);
      this.controls.target.lerp(this.camGoalTarget, 0.095);
      if (this.camera.position.distanceTo(this.camGoalPos) < 0.015) this.camTweening = false;
    }
    this.controls.update();

    // Audio-reactive stage halo & volumetric beam breathing
    if (!this.reducedMotion) {
      const targetScale = 1.0 + audioEnergy * 0.14;
      const curS = this.stageHalo.scale.x;
      const nextS = curS + (targetScale - curS) * 0.18;
      this.stageHalo.scale.set(nextS, nextS, 1);
      this.haloMat.opacity = 0.14 + audioEnergy * 0.42;
      this.beamMat.opacity = 0.028 + audioEnergy * 0.036;
      this.motes.rotation.y = t * 0.02;
    }

    // Instrument animations
    if (this.models.piano && this.models.piano.visible) {
      this.pianoKeyMeshes.forEach((mesh, midi) => {
        const target = this.pianoKeyTargetRot.get(midi) || 0;
        mesh.rotation.x += (target - mesh.rotation.x) * 0.40;
      });
      if (this.sustainPedalMesh) {
        const baseX = this.sustainPedalMesh.userData.baseRotX || 0;
        this.sustainPedalMesh.rotation.x += ((baseX + this.sustainTargetRotX) - this.sustainPedalMesh.rotation.x) * 0.32;
      }
    }

    if (this.models.harp && this.models.harp.visible) {
      for (let i = 0; i < 28; i++) {
        const st = this.harpStrings[i]; if (!st) continue;
        if (this.harpAnim[i] > 0.005) {
          this.harpAnim[i] *= Math.pow(0.035, dt);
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
          this.guzhengAnim[i] *= Math.pow(0.035, dt);
          st.position.y = st.userData.baseY + Math.sin(t * 108 + i) * 0.010 * this.guzhengAnim[i];
          st.material.emissiveIntensity = 0.18 + this.guzhengAnim[i] * 2.8;
        } else {
          st.position.y = st.userData.baseY;
          st.material.emissiveIntensity = 0.18;
        }
      }
    }

    if (this.models.horn && this.models.horn.visible) {
      for (let i = 0; i < 3; i++) {
        const v = this.hornValves[i]; if (!v) continue;
        const base = v.userData.baseRotX || 0;
        v.rotation.x += ((base + this.hornValveTargetRotX[i]) - v.rotation.x) * 0.36;
      }
    }

    if (this.models.violin && this.models.violin.visible) {
      for (let i = 0; i < 4; i++) {
        const st = this.violinStrings[i]; if (!st) continue;
        if (this.violinAnim[i] > 0.005) {
          this.violinAnim[i] *= Math.pow(0.06, dt);
          st.position.x = st.userData.baseX + Math.sin(t * 115 + i) * 0.006 * this.violinAnim[i];
          st.material.emissiveIntensity = 0.10 + this.violinAnim[i] * 2.4;
        } else {
          st.position.x = st.userData.baseX;
          st.material.emissiveIntensity = 0.10;
        }
      }
      if (this.violinBowObj) {
        this.violinBowObj.position.x += ((this.violinBowBaseX + this.violinBowTargetX) - this.violinBowObj.position.x) * 0.10;
      }
    }

    if (this.models.dizi && this.models.dizi.visible) {
      for (let i = 0; i < 6; i++) {
        const hole = this.diziHoles[i]; if (!hole) continue;
        if (this.diziAnim[i] > 0.005) {
          this.diziAnim[i] *= Math.pow(0.08, dt);
          hole.material.emissiveIntensity = 0.08 + this.diziAnim[i] * 2.5;
        } else {
          hole.material.emissiveIntensity = 0.08;
        }
      }
    }

    for (let i = 0; i < this.poolSize; i++) {
      const b = this.burstPool[i];
      if (b.life <= 0) continue;
      b.mesh.position.add(b.vel);
      b.life -= dt * 1.9;
      if (b.life <= 0) {
        b.life = 0;
        b.mesh.visible = false;
      } else {
        b.mesh.material.opacity = b.life * 0.88;
        b.mesh.scale.setScalar(Math.max(0.05, b.life));
      }
    }

    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    if (this.isClosing || window.innerWidth <= 0 || window.innerHeight <= 0) return;
    const aspect = window.innerWidth / window.innerHeight;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.85 ? 46 : 39;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.applyCameraPreset(this.currentCamPreset, true);
  }

  dispose() {
    this.isClosing = true;
    try {
      this.dracoLoader.dispose();
      this.controls.dispose();
      this.renderer.dispose();
    } catch {}
  }
}
