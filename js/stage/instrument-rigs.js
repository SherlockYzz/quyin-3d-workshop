/**
 * Pluggable Strategy-Driven 3D Instrument Rig Engine (v3.1):
 * - Extensible `RIG_STRATEGIES` + `registerRigStrategy(type, handler)` architecture:
 *   adding future instruments (erhu, cello, pipa, sax, etc.) requires ONLY `defs.js` config + GLB.
 * - `keyboard88`: Un-mirrored 88-key Open-Front Studio Upright Piano (A0 left -> C8 right), authentic downward key &
 *   3-pedal rotations, single-Draw-Call `THREE.InstancedMesh` 88-hammer & 88-wippen escapement strike animation,
 *   and subtle bass/treble string resonance glow.
 * - `pluckedStrings`: Un-mirrored 21-string Guzheng (switchable C/D/G tunings) & 28-string Concert Harp.
 * - `fluteHoles`: Chinese Bamboo Dizi with 6 translucent jade-gold 3D finger pads (`DiziFingerCap_0..5`),
 *   ref-counted held notes (>= 240ms hold), dynamic `tong5` / `tong2` fingering modes, and live reed shimmer.
 * - `brassValves`: Symphonic French Horn with authentic F-horn 3-valve combinations (`?? 0` so open
 *   harmonics keep all 3 valves raised) and acoustic bell/mouthpiece sparkles.
 * - `bowedStrings`: Stradivarius Violin with corrected string-crossing bow tilt `[+0.13, +0.045, -0.045, -0.13]`
 *   and Left-Hand Acoustic Intonation Stop Marker (`x_stop = L * (1 - 2^(-deltaN/12))`) + open-string nut glow.
 */

import * as THREE from 'three';
import { BLACK_SEMIS, GUZHENG_STRING_MIDIS, mapAnyMidiToDrumNote } from '../constants.js';
import {
  DIZI_FINGERING_MODES,
  HORN_VALVE_MASKS,
  getDiziFingeringInfo
} from '../instruments/defs.js';
import { getInstrument } from '../instruments/registry.js';

const UP_AXIS = new THREE.Vector3(0, 1, 0);

function findNearestIndex(arr, midi) {
  let best = 0;
  let bestDist = 999;
  for (let i = 0; i < arr.length; i++) {
    const d = Math.abs(arr[i] - midi);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/**
 * Construct a single concert grand piano wool felt hammerhead + slender wooden shank
 * geometry with pivot at local origin (0,0,0) and hammer crown extending toward -Z.
 * Positive X rotation swings the felt hammer crown upward (+Y) to strike the strings.
 */
function createPianoHammerGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0.000, -0.0032);
  shape.lineTo(0.030, -0.0032);
  shape.lineTo(0.034, -0.0115);
  shape.lineTo(0.056, -0.0095);
  shape.quadraticCurveTo(0.064, 0.004, 0.056, 0.0175);
  shape.quadraticCurveTo(0.047, 0.0225, 0.037, 0.0165);
  shape.lineTo(0.030, 0.0036);
  shape.lineTo(0.000, 0.0036);
  shape.closePath();

  const widthX = 0.0138;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: widthX,
    bevelEnabled: true,
    bevelThickness: 0.0014,
    bevelSize: 0.0014,
    bevelSegments: 1,
    curveSegments: 6
  });
  // Center extrusion along local Z, then rotate +90deg around Y so shape +X maps to -Z (into piano belly)
  geo.translate(0, 0, -widthX * 0.5);
  geo.rotateY(Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Construct a sleek domed jade-gold finger pad cap for Dizi tone holes.
 * Local +Y points outward along the hole normal.
 */
function createDiziFingerCapGeometry(radius = 0.0172, height = 0.0068) {
  const pts = [
    new THREE.Vector2(0.0001, 0.0),
    new THREE.Vector2(radius * 0.96, 0.0),
    new THREE.Vector2(radius * 1.02, height * 0.28),
    new THREE.Vector2(radius * 0.90, height * 0.72),
    new THREE.Vector2(radius * 0.52, height * 0.96),
    new THREE.Vector2(0.0001, height)
  ];
  const geo = new THREE.LatheGeometry(pts, 20);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Compute an object's bounding box converted into a given ancestor's local coordinate frame.
 */
function getBoundsInParentSpace(obj, targetParent) {
  obj.updateWorldMatrix(true, false);
  targetParent.updateWorldMatrix(true, false);
  const worldBox = new THREE.Box3().setFromObject(obj);
  if (worldBox.isEmpty()) return null;
  const invParent = new THREE.Matrix4().copy(targetParent.matrixWorld).invert();
  const localBox = worldBox.clone().applyMatrix4(invParent);
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  localBox.getCenter(center);
  localBox.getSize(size);
  return { box: localBox, center, size };
}

/**
 * Compute exact nut (high-Y) and bridge (low-Y mirror across midpoint origin) endpoints
 * for a ViolinString mesh in its parent's local frame.
 */
function extractStringEndpoints(stObj) {
  const posAttr = stObj.geometry?.attributes?.position;
  if (!posAttr || posAttr.count === 0) {
    return {
      pNut: stObj.position.clone().add(new THREE.Vector3(0, 0.35, 0)),
      pBridge: stObj.position.clone().add(new THREE.Vector3(0, -0.35, 0))
    };
  }
  let maxY = -Infinity;
  const v = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i);
    if (y > maxY) maxY = y;
  }
  const nutSum = new THREE.Vector3();
  let nutCount = 0;
  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i);
    if (v.y >= maxY - 0.012) {
      nutSum.add(v);
      nutCount++;
    }
  }
  const nutLocal = nutCount > 0 ? nutSum.divideScalar(nutCount) : new THREE.Vector3(0, maxY, 0);
  // ViolinString origin is placed at exact midpoint (p_bridge + p_nut) * 0.5 in build_3d_instruments.py
  const pNut = stObj.position.clone().add(nutLocal);
  const pBridge = stObj.position.clone().sub(nutLocal);
  return { pNut, pBridge };
}

/**
 * Estimate the flared bell opening center of HornMainBody by averaging vertices near max +X.
 */
function extractHornBellLocalCenter(bodyObj) {
  const posAttr = bodyObj.geometry?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return new THREE.Vector3(0.55, 0.72, -0.10);
  let maxX = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    if (x > maxX) maxX = x;
  }
  const sum = new THREE.Vector3();
  let count = 0;
  const v = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i);
    if (v.x >= maxX - 0.14) {
      sum.add(v);
      count++;
    }
  }
  const localBell = count > 0 ? sum.divideScalar(count) : new THREE.Vector3(maxX, 0.7, 0);
  return localBell.add(bodyObj.position);
}

function computeUprightActionX(index, scale = 0.00145) {
  let group = 0;
  if (index >= 21) group++;
  if (index >= 43) group++;
  if (index >= 66) group++;
  return ((index - 43.5) * 15.57 + (group - 1.5) * 20.7) * scale;
}

// ============================================================
// PLUGGABLE RIG STRATEGY REGISTRY
// ============================================================
export const RIG_STRATEGIES = {};

export function registerRigStrategy(type, handler) {
  if (!type || !handler) throw new Error('Rig strategy requires a type and handler');
  RIG_STRATEGIES[type] = handler;
  return handler;
}

// ============================================================
// STRATEGY 1: keyboard88 (Grand Piano — B1 + F2)
// ============================================================
// Idle keys share one draw per shape. Keep the named originals for picking,
// pivot animation and individual emissive materials during a strike/release.
function batchIdleKeys(keys) {
  const groups = new Map();
  for (const { obj } of keys) {
    if (!groups.has(obj.geometry)) groups.set(obj.geometry, []);
    groups.get(obj.geometry).push(obj);
  }
  const slots = new Map();
  for (const members of groups.values()) {
    const first = members[0];
    if (members.length < 2 || members.some(k => k.parent !== first.parent || k.material !== first.material)) continue;
    const batch = new THREE.InstancedMesh(first.geometry, first.material, members.length);
    batch.name = `IdleKeys_${first.name}`;
    batch.receiveShadow = first.receiveShadow;
    batch.castShadow = first.castShadow;
    batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    members.forEach((key, index) => {
      key.updateMatrix();
      batch.setMatrixAt(index, key.matrix);
      slots.set(key, { batch, members, index });
      key.visible = false;
    });
    batch.computeBoundingSphere();
    first.parent.add(batch);
  }
  return slots;
}

function setKeyActive(state, key, active) {
  const slot = state.keySlots.get(key);
  if (!slot || key.visible === active) return;
  const { batch, members, index } = slot;
  key.visible = active;
  if (active) {
    // Fill the hole with the last idle key, keeping the instance range dense.
    const last = members.pop();
    if (last !== key) {
      members[index] = last;
      state.keySlots.get(last).index = index;
      batch.setMatrixAt(index, last.matrix);
    }
  } else {
    key.updateMatrix();
    slot.index = members.length;
    batch.setMatrixAt(slot.index, key.matrix);
    members.push(key);
  }
  batch.count = members.length;
  batch.instanceMatrix.needsUpdate = true;
}

registerRigStrategy('keyboard88', {
  setup({ root, cfg, meshByName, hitboxes, controller }) {
    const keyPrefix = cfg.keyPrefix || 'Key_';
    const pedalNames = cfg.pedals || {
      sustain: 'Pedal_Sustain',
      sostenuto: 'Pedal_Sostenuto',
      unaCorda: 'Pedal_UnaCorda'
    };

    const state = {
      keyMeshes: new Map(),
      keyBaseRotX: new Map(),
      keyTargetRot: new Map(),
      keyTargetEmissive: new Map(),
      keyCurEmissive: new Map(),
      dirtyKeys: new Set(),
      whiteStaticMat: null,
      blackStaticMat: null,
      whiteGlowPool: [],
      blackGlowPool: [],
      activeKeyMats: new Map(),
      pedals: {
        sustain:   { mesh: null, target: 0 },
        sostenuto: { mesh: null, target: 0 },
        unaCorda:  { mesh: null, target: 0 }
      },
      pedalList: [],
      // F2: 88-Hammer & 88-Wippen single-Draw-Call InstancedMesh state
      isUpright: !!cfg.isUpright,
      hammerInstMesh: null,
      wippenInstMesh: null,
      hammerStartMidi: cfg.hammerStartMidi ?? 21,
      hammerCount: cfg.hammerCount ?? 88,
      hammerXs: new Float32Array(cfg.hammerCount ?? 88),
      hammerStates: [],
      dirtyHammers: new Set(),
      hammerDummy: new THREE.Object3D(),
      hammerColor: new THREE.Color(),
      hammerRestColor: new THREE.Color(cfg.isUpright ? 0xffffff : 0xeee8da),
      hammerStrikeColor: new THREE.Color(cfg.isUpright ? 1.24 : 1.55, cfg.isUpright ? 1.12 : 1.24, cfg.isUpright ? 0.80 : 0.62),
      // Subtle resonant string glow
      trebleStringsMesh: null,
      bassStringsMesh: null,
      trebleGlow: 0,
      bassGlow: 0
    };
    state.pedalList = [state.pedals.sustain, state.pedals.sostenuto, state.pedals.unaCorda];

    const keyNodes = [];
    root.traverse(obj => {
      if (!obj.isMesh) return;
      if (obj.name.startsWith(keyPrefix)) {
        const midi = parseInt(obj.name.slice(keyPrefix.length), 10);
        if (!Number.isFinite(midi)) return;
        const isBlack = BLACK_SEMIS.has(((midi % 12) + 12) % 12);
        // Share 2 static key materials across all 88 idle keys; borrow from a small glowing pool only while lit!
        if (isBlack) {
          if (!state.blackStaticMat) state.blackStaticMat = obj.material;
          obj.material = state.blackStaticMat;
        } else {
          if (!state.whiteStaticMat) state.whiteStaticMat = obj.material;
          obj.material = state.whiteStaticMat;
        }
        state.keyMeshes.set(midi, obj);
        state.keyBaseRotX.set(midi, obj.rotation.x);
        state.keyTargetRot.set(midi, 0);
        state.keyTargetEmissive.set(midi, 0);
        state.keyCurEmissive.set(midi, 0);
        obj.userData.midi = midi;
        obj.userData.isBlackKey = isBlack;
        keyNodes.push({ obj, midi, isBlack });
      } else if (obj.name === pedalNames.sustain) {
        state.pedals.sustain.mesh = obj;
        obj.userData.baseRotX = obj.rotation.x;
        controller.addLocalBoxHitbox(obj, 0.04, 0.05, 0.08, { pedal: 'sustain' }, hitboxes);
      } else if (obj.name === pedalNames.sostenuto) {
        state.pedals.sostenuto.mesh = obj;
        obj.userData.baseRotX = obj.rotation.x;
        controller.addLocalBoxHitbox(obj, 0.04, 0.05, 0.08, { pedal: 'sostenuto' }, hitboxes);
      } else if (obj.name === pedalNames.unaCorda) {
        state.pedals.unaCorda.mesh = obj;
        obj.userData.baseRotX = obj.rotation.x;
        controller.addLocalBoxHitbox(obj, 0.04, 0.05, 0.08, { pedal: 'unaCorda' }, hitboxes);
      }
    });

    // Prioritize black keys ahead of white keys in hitbox list
    keyNodes.sort((a, b) => (b.isBlack ? 1 : 0) - (a.isBlack ? 1 : 0));
    keyNodes.forEach(({ obj, midi, isBlack }) => {
      controller.addLocalBoxHitbox(
        obj,
        isBlack ? 0.008 : 0.003,
        0.032,
        0.025,
        { midi, isBlackKey: isBlack },
        hitboxes
      );
    });

    state.keySlots = batchIdleKeys(keyNodes);

    // Clone string materials for subtle acoustic resonance glow on noteOn
    const trebleMesh = meshByName.get(cfg.trebleStringsMeshName || 'TrebleStrings');
    if (trebleMesh && trebleMesh.isMesh && trebleMesh.material) {
      trebleMesh.material = trebleMesh.material.clone();
      if (trebleMesh.material.emissive) {
        trebleMesh.material.emissive.setHex(0xf6ca72);
        trebleMesh.material.emissiveIntensity = 0;
      }
      state.trebleStringsMesh = trebleMesh;
    }
    const bassMesh = meshByName.get(cfg.bassStringsMeshName || 'BassStrings');
    if (bassMesh && bassMesh.isMesh && bassMesh.material) {
      bassMesh.material = bassMesh.material.clone();
      if (bassMesh.material.emissive) {
        bassMesh.material.emissive.setHex(0xffa85c);
        bassMesh.material.emissiveIntensity = 0;
      }
      state.bassStringsMesh = bassMesh;
    }

    // F2: Replace static/prototype PianoHammers with a single 88-instance THREE.InstancedMesh (1 Draw Call!)
    const hammersName = cfg.hammersMeshName || 'PianoHammers';
    const origHammers = meshByName.get(hammersName);
    const hammerParent = origHammers?.parent || root;
    const origBounds = origHammers ? getBoundsInParentSpace(origHammers, hammerParent) : null;

    const useProtoHammer = !!(cfg.isUpright && origHammers?.geometry);
    const hammerGeo = useProtoHammer ? origHammers.geometry.clone() : createPianoHammerGeometry();
    const hammerMat = (origHammers?.material?.clone?.()) || new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.0
    });
    // Use pure white base color so vertexColors / instanceColor drive crisp multi-material & warm strike glow cleanly
    if (hammerMat.color) hammerMat.color.setHex(0xffffff);
    if (!useProtoHammer) {
      hammerMat.roughness = 0.80;
      hammerMat.metalness = 0.02;
    }

    const count = state.hammerCount;
    const instMesh = new THREE.InstancedMesh(hammerGeo, hammerMat, count);
    instMesh.name = hammersName;
    if (useProtoHammer) {
      instMesh.position.copy(origHammers.position);
    } else {
      const baseY = origBounds ? origBounds.center.y : 0.910;
      const baseZ = origBounds ? origBounds.center.z : 0.150;
      instMesh.position.set(0, baseY - 0.006, baseZ + 0.044);
    }
    instMesh.castShadow = !cfg.isUpright;
    instMesh.receiveShadow = true;
    instMesh.frustumCulled = false;
    instMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const startMidi = state.hammerStartMidi;
    const dummy = state.hammerDummy;
    const actionScale = cfg.actionScale ?? 0.00145;
    const minClampX = -1.145;
    const maxClampX = 1.145;
    for (let i = 0; i < count; i++) {
      const midi = startMidi + i;
      const keyObj = state.keyMeshes.get(midi);
      const fallbackX = -1.12 + (i / Math.max(1, count - 1)) * 2.24;
      const hx = cfg.isUpright
        ? computeUprightActionX(i, actionScale)
        : (keyObj ? Math.max(minClampX, Math.min(maxClampX, keyObj.position.x)) : fallbackX);
      state.hammerXs[i] = hx;
      state.hammerStates.push({
        phase: 0,      // 0=idle, 1=strike-up, 2=escapement rebound/check, 3=settle
        pos: 0,        // 0..1 normalized lift
        strikeT: 0,
        reboundT: 0,
        strikeAmp: 1,
        flash: 0,
        held: false
      });

      dummy.position.set(hx, 0, 0);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      instMesh.setMatrixAt(i, dummy.matrix);
      instMesh.setColorAt(i, state.hammerRestColor);
    }
    instMesh.instanceMatrix.needsUpdate = true;
    if (instMesh.instanceColor) instMesh.instanceColor.needsUpdate = true;

    if (origHammers) {
      origHammers.parent?.remove(origHammers);
      origHammers.geometry?.dispose?.();
      if (Array.isArray(origHammers.material)) origHammers.material.forEach(m => m?.dispose?.());
      else origHammers.material?.dispose?.();
    }
    hammerParent.add(instMesh);
    meshByName.set(hammersName, instMesh);
    state.hammerInstMesh = instMesh;

    // Upright 88-Wippen + Backcheck + Jack InstancedMesh (1 Draw Call!)
    const wippensName = cfg.wippenMeshName || 'PianoWippens';
    const origWippens = meshByName.get(wippensName);
    if (origWippens && origWippens.isMesh && origWippens.geometry) {
      const wipParent = origWippens.parent || root;
      const wipGeo = origWippens.geometry.clone();
      const wipMat = origWippens.material?.clone?.() || new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.58 });
      if (wipMat.color) wipMat.color.setHex(0xffffff);
      const wipInst = new THREE.InstancedMesh(wipGeo, wipMat, count);
      wipInst.name = wippensName;
      wipInst.position.copy(origWippens.position);
      wipInst.castShadow = false;
      wipInst.receiveShadow = true;
      wipInst.frustumCulled = false;
      wipInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < count; i++) {
        dummy.position.set(state.hammerXs[i], 0, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        wipInst.setMatrixAt(i, dummy.matrix);
      }
      wipInst.instanceMatrix.needsUpdate = true;
      origWippens.parent?.remove(origWippens);
      origWippens.geometry?.dispose?.();
      if (Array.isArray(origWippens.material)) origWippens.material.forEach(m => m?.dispose?.());
      else origWippens.material?.dispose?.();
      wipParent.add(wipInst);
      meshByName.set(wippensName, wipInst);
      state.wippenInstMesh = wipInst;
    }

    // Pre-warm small glowing material pool (10 white + 6 black) instead of 88 per-key clones
    if (state.whiteStaticMat) {
      for (let i = 0; i < 10; i++) state.whiteGlowPool.push(state.whiteStaticMat.clone());
    }
    if (state.blackStaticMat) {
      for (let i = 0; i < 6; i++) state.blackGlowPool.push(state.blackStaticMat.clone());
    }

    return state;
  },

  setPedal(state, pedalType, on, cfg) {
    const p = state.pedals[pedalType];
    if (!p) return;
    const pressRot = cfg.pedalPressRotX ?? 0.18;
    p.target = on ? pressRot : 0;
  },

  noteOn(state, midi, vel, { cfg, controller, root }) {
    const mesh = state.keyMeshes.get(midi);
    if (!mesh) return;
    const isBlack = BLACK_SEMIS.has(((midi % 12) + 12) % 12);
    const pressRot = cfg.keyPressRotX ?? 0.105;
    state.keyTargetRot.set(midi, pressRot);
    setKeyActive(state, mesh, true);
    // Acquire a pooled glowing material only while key is illuminated
    let matSlot = state.activeKeyMats.get(midi);
    if (!matSlot) {
      const pool = isBlack ? state.blackGlowPool : state.whiteGlowPool;
      const baseMat = isBlack ? state.blackStaticMat : state.whiteStaticMat;
      const mat = pool.length ? pool.pop() : (baseMat ? baseMat.clone() : mesh.material);
      matSlot = { mat, isBlack };
      state.activeKeyMats.set(midi, matSlot);
      mesh.material = mat;
    }
    if (mesh.material.emissive) {
      mesh.material.emissive.setHex(isBlack ? (cfg.blackGlowHex ?? 0x38bdf8) : (cfg.whiteGlowHex ?? 0xf8ca6d));
    }
    const targetGlow = (isBlack ? 0.62 : 0.48) + vel * 0.52;
    state.keyTargetEmissive.set(midi, targetGlow);
    state.keyCurEmissive.set(midi, targetGlow);
    state.dirtyKeys.add(midi);
    mesh.material.emissiveIntensity = targetGlow;

    // Trigger corresponding hammer escapement throw
    const hIdx = midi - state.hammerStartMidi;
    if (hIdx >= 0 && hIdx < state.hammerCount) {
      const h = state.hammerStates[hIdx];
      h.held = true;
      h.phase = 1;
      h.strikeT = 0;
      h.reboundT = 0;
      h.strikeAmp = 0.62 + Math.max(0, Math.min(1, vel)) * 0.38;
      h.flash = 1.0;
      state.dirtyHammers.add(hIdx);
    }

    // Subtle acoustic string glow
    const bassSplit = cfg.bassSplitMidi ?? 52;
    if (midi < bassSplit) {
      state.bassGlow = Math.min(0.85, state.bassGlow + 0.28 + vel * 0.26);
    } else {
      state.trebleGlow = Math.min(0.85, state.trebleGlow + 0.24 + vel * 0.24);
    }

    const wp = controller._tmpVec;
    mesh.getWorldPosition(wp);
    const scale = root?.scale?.x || 1;
    wp.z += (state.isUpright ? (isBlack ? 0.16 : 0.25) : (isBlack ? 0.11 : 0.25)) * scale;
    wp.y += (state.isUpright ? 0.028 : 0.036) * scale;
    controller.spawnBurst(wp, isBlack ? (cfg.blackSparkHex ?? 0x4cc2ff) : (cfg.whiteSparkHex ?? 0xf6ca72));
  },

  noteOff(state, midi) {
    if (state.keyMeshes.has(midi)) {
      state.keyTargetRot.set(midi, 0);
      state.keyTargetEmissive.set(midi, 0);
      state.dirtyKeys.add(midi);
    }
    const hIdx = midi - state.hammerStartMidi;
    if (hIdx >= 0 && hIdx < state.hammerCount) {
      const h = state.hammerStates[hIdx];
      h.held = false;
      if (h.phase === 2 || h.pos > 0.002) {
        if (h.phase !== 1) h.phase = 3;
        state.dirtyHammers.add(hIdx);
      }
    }
  },

  update(state, safeDt, _t, _smoothEnergy, ctx) {
    const cfg = ctx?.cfg || {};
    // 1. Dirty-key rotation, glow interpolation & synchronized upright Wippen rocking
    if (state.dirtyKeys.size > 0) {
      const keyAlpha = 1 - Math.exp(-safeDt * 28);
      const glowAlpha = 1 - Math.exp(-safeDt * 16);
      const pressRot = cfg.keyPressRotX ?? (state.isUpright ? 0.048 : 0.105);
      const wipDummy = state.wippenInstMesh ? state.hammerDummy : null;
      let wippenMoved = false;
      for (const midi of state.dirtyKeys) {
        const mesh = state.keyMeshes.get(midi);
        if (!mesh) { state.dirtyKeys.delete(midi); continue; }
        const baseX = state.keyBaseRotX.get(midi) || 0;
        const target = baseX + (state.keyTargetRot.get(midi) || 0);
        let rotDone = false;
        if (Math.abs(target - mesh.rotation.x) > 0.0004) {
          mesh.rotation.x += (target - mesh.rotation.x) * keyAlpha;
        } else {
          mesh.rotation.x = target;
          rotDone = true;
        }
        if (wipDummy) {
          const wIdx = midi - state.hammerStartMidi;
          if (wIdx >= 0 && wIdx < state.hammerCount) {
            const normDip = pressRot > 1e-5 ? Math.max(0, Math.min(1.15, (mesh.rotation.x - baseX) / pressRot)) : 0;
            wipDummy.position.set(state.hammerXs[wIdx], 0, 0);
            wipDummy.rotation.set(-0.105 * normDip, 0, 0);
            wipDummy.scale.set(1, 1, 1);
            wipDummy.updateMatrix();
            state.wippenInstMesh.setMatrixAt(wIdx, wipDummy.matrix);
            wippenMoved = true;
          }
        }
        const targetEm = state.keyTargetEmissive.get(midi) || 0;
        const curEm = state.keyCurEmissive.get(midi) || 0;
        let emDone = false;
        if (Math.abs(targetEm - curEm) > 0.004) {
          const nextEm = curEm + (targetEm - curEm) * glowAlpha;
          state.keyCurEmissive.set(midi, nextEm);
          mesh.material.emissiveIntensity = nextEm;
        } else {
          state.keyCurEmissive.set(midi, targetEm);
          if (targetEm <= 0) {
            // Return glowing material back to pool & restore shared static material on idle key
            const matSlot = state.activeKeyMats.get(midi);
            if (matSlot) {
              matSlot.mat.emissiveIntensity = 0;
              mesh.material = matSlot.isBlack ? state.blackStaticMat : state.whiteStaticMat;
              (matSlot.isBlack ? state.blackGlowPool : state.whiteGlowPool).push(matSlot.mat);
              state.activeKeyMats.delete(midi);
            } else {
              mesh.material.emissiveIntensity = 0;
            }
          } else {
            mesh.material.emissiveIntensity = targetEm;
          }
          emDone = true;
        }
        if (rotDone && emDone) {
          if (targetEm === 0) setKeyActive(state, mesh, false);
          state.dirtyKeys.delete(midi);
        }
      }
      if (wippenMoved && state.wippenInstMesh) {
        state.wippenInstMesh.instanceMatrix.needsUpdate = true;
      }
    }

    // 2. Three concert pedals (zero per-frame Object.values allocation)
    const pedalAlpha = 1 - Math.exp(-safeDt * 22);
    for (let i = 0; i < state.pedalList.length; i++) {
      const p = state.pedalList[i];
      if (!p.mesh) continue;
      const baseX = p.mesh.userData.baseRotX || 0;
      p.mesh.rotation.x += ((baseX + p.target) - p.mesh.rotation.x) * pedalAlpha;
    }

    // 3. F2: 88-Hammer Escapement Strike & Damped Rebound (1 Draw Call, dirty-only updates)
    if (state.hammerInstMesh && state.dirtyHammers.size > 0) {
      const dummy = state.hammerDummy;
      const col = state.hammerColor;
      const restCol = state.hammerRestColor;
      const strikeCol = state.hammerStrikeColor;
      const settleAlpha = 1 - Math.exp(-safeDt * 18);

      for (const idx of state.dirtyHammers) {
        const h = state.hammerStates[idx];
        let done = false;

        if (h.phase === 1) {
          // Fast upward throw to string impact (~46ms)
          h.strikeT += safeDt;
          const u = Math.min(1, h.strikeT / 0.046);
          const easeOut = 1 - (1 - u) * (1 - u) * (1 - u);
          h.pos = h.strikeAmp * easeOut;
          h.flash = Math.min(1, 0.45 + easeOut * 0.65);
          if (u >= 1) {
            h.phase = 2;
            h.reboundT = 0;
          }
        } else if (h.phase === 2) {
          // Escapement rebound off strings onto backcheck (damped bounce)
          h.reboundT += safeDt;
          const checkHeight = h.held ? h.strikeAmp * 0.26 : 0.0;
          const decay = Math.exp(-h.reboundT * 14.5);
          const bounce = Math.cos(h.reboundT * 26.0);
          h.pos = Math.max(0, checkHeight + (h.strikeAmp - checkHeight) * decay * Math.max(-0.18, bounce));
          h.flash *= Math.exp(-safeDt * 11.5);
          if (h.reboundT >= 0.34) {
            h.pos = checkHeight;
            h.flash = h.held ? 0.12 : 0;
            if (!h.held) h.phase = 3;
            else done = true;
          }
        } else {
          // Return smoothly to rest rail when key released
          h.pos += (0 - h.pos) * settleAlpha;
          h.flash += (0 - h.flash) * settleAlpha;
          if (h.pos < 0.002 && h.flash < 0.005) {
            h.pos = 0;
            h.flash = 0;
            h.phase = 0;
            done = true;
          }
        }

        // Apply physical pivot tilt (upright swings backward -X into vertical strings; grand swings upward +X)
        const throwRad = (cfg.hammerThrowSign ?? (state.isUpright ? -1 : 1)) * (cfg.hammerThrowRad ?? (state.isUpright ? 0.29 : 0.78));
        dummy.position.set(state.hammerXs[idx], state.isUpright ? 0 : h.pos * 0.032, 0);
        dummy.rotation.set(h.pos * throwRad, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        state.hammerInstMesh.setMatrixAt(idx, dummy.matrix);

        col.copy(restCol).lerp(strikeCol, Math.max(0, Math.min(1, h.flash)));
        state.hammerInstMesh.setColorAt(idx, col);

        if (done) state.dirtyHammers.delete(idx);
      }

      state.hammerInstMesh.instanceMatrix.needsUpdate = true;
      if (state.hammerInstMesh.instanceColor) state.hammerInstMesh.instanceColor.needsUpdate = true;
    }

    // 4. Subtle Bass & Treble String Glow decay
    const strDecay = Math.pow(0.055, safeDt);
    if (state.trebleGlow > 0.004) {
      state.trebleGlow *= strDecay;
      if (state.trebleStringsMesh?.material?.emissive) {
        state.trebleStringsMesh.material.emissiveIntensity = state.trebleGlow * 0.72;
      }
    } else if (state.trebleGlow > 0) {
      state.trebleGlow = 0;
      if (state.trebleStringsMesh?.material?.emissive) {
        state.trebleStringsMesh.material.emissiveIntensity = 0;
      }
    }
    if (state.bassGlow > 0.004) {
      state.bassGlow *= strDecay;
      if (state.bassStringsMesh?.material?.emissive) {
        state.bassStringsMesh.material.emissiveIntensity = state.bassGlow * 0.78;
      }
    } else if (state.bassGlow > 0) {
      state.bassGlow = 0;
      if (state.bassStringsMesh?.material?.emissive) {
        state.bassStringsMesh.material.emissiveIntensity = 0;
      }
    }
  }
});

// ============================================================
// STRATEGY 2: pluckedStrings (Guzheng & Harp — B1)
// ============================================================
registerRigStrategy('pluckedStrings', {
  setup({ root, cfg, hitboxes, controller }) {
    const prefix = cfg.stringPrefix || 'String_';
    const count = cfg.stringCount || (cfg.midis ? cfg.midis.length : 21);
    const initialMidis = Array.isArray(cfg.midis) ? [...cfg.midis] : [];
    const axis = cfg.vibrateAxis || 'y';
    const hitKey = cfg.hitUserDataKey || 'stringIdx';
    const fallbackEmHex = cfg.fallbackEmissiveHex ?? 0xf4c672;

    const state = {
      strings: new Array(count).fill(null),
      hitboxes: new Array(count).fill(null),
      midis: initialMidis,
      anim: new Float32Array(count),
      axis
    };

    root.traverse(obj => {
      if (!obj.isMesh || !obj.name.startsWith(prefix)) return;
      const idx = parseInt(obj.name.slice(prefix.length), 10);
      if (!Number.isFinite(idx) || idx < 0 || idx >= count) return;
      obj.material = obj.material.clone();
      if (obj.material.emissive && obj.material.emissive.getHex() === 0) {
        obj.material.emissive.setHex(fallbackEmHex);
      }
      state.strings[idx] = obj;
      obj.userData.baseAxisPos = obj.position[axis];
      const midi = state.midis[idx] ?? 60;
      const ud = { midi, [hitKey]: idx };
      if (cfg.hitboxMode === 'cylinder') {
        const cyl = controller.addHarpStringCylinderHitbox(obj, ud, hitboxes);
        state.hitboxes[idx] = cyl;
      } else {
        const pad = cfg.hitboxPad || [0.0, 0.045, 0.011];
        const hb = controller.addLocalBoxHitbox(obj, pad[0], pad[1], pad[2], ud, hitboxes);
        state.hitboxes[idx] = hb;
      }
    });

    return state;
  },

  setMidis(state, midis) {
    if (!Array.isArray(midis) || midis.length !== state.strings.length) return;
    state.midis = [...midis];
    for (let i = 0; i < state.hitboxes.length; i++) {
      const hb = state.hitboxes[i];
      if (hb && hb.userData) hb.userData.midi = state.midis[i] ?? 60;
    }
  },

  noteOn(state, midi, _vel, { cfg, controller }) {
    if (!state.midis.length) return;
    const idx = findNearestIndex(state.midis, midi);
    state.anim[idx] = 1.0;
    const st = state.strings[idx];
    if (st) {
      const wp = controller._tmpVec;
      st.getWorldPosition(wp);
      controller.spawnBurst(wp, cfg.sparkHex ?? 0xf6ca72);
    }
  },

  noteOff() {},

  update(state, safeDt, t, _smoothEnergy, { cfg }) {
    const axis = state.axis;
    const amp = cfg.vibrateAmp ?? 0.010;
    const freq = cfg.vibrateFreq ?? 100;
    const decayBase = cfg.decayBase ?? 0.035;
    const baseEm = cfg.baseEmissive ?? 0.18;
    const peakEm = cfg.peakEmissive ?? 2.8;

    for (let i = 0; i < state.strings.length; i++) {
      const st = state.strings[i];
      if (!st) continue;
      if (state.anim[i] > 0.005) {
        state.anim[i] *= Math.pow(decayBase, safeDt);
        st.position[axis] = st.userData.baseAxisPos + Math.sin(t * freq + i) * amp * state.anim[i];
        st.material.emissiveIntensity = baseEm + state.anim[i] * peakEm;
      } else {
        st.position[axis] = st.userData.baseAxisPos;
        st.material.emissiveIntensity = baseEm;
      }
    }
  }
});

// ============================================================
// STRATEGY 3: fluteHoles (Chinese Bamboo Dizi — B2 + F1)
// ============================================================
registerRigStrategy('fluteHoles', {
  setup({ root, cfg, hitboxes, controller }) {
    const holePrefix = cfg.holePrefix || 'DiziHole_';
    const holeCount = cfg.holeCount || 6;
    const capPrefix = cfg.fingerCapPrefix || 'DiziFingerCap_';
    const modeId = DIZI_FINGERING_MODES[controller.diziFingeringMode]
      ? controller.diziFingeringMode
      : (cfg.defaultFingeringMode || 'tong5');
    const modeCfg = DIZI_FINGERING_MODES[modeId] || DIZI_FINGERING_MODES.tong5;

    const normalArr = cfg.holeNormalGltf || [0, Math.sin((52 * Math.PI) / 180), Math.cos((52 * Math.PI) / 180)];
    const holeNormal = new THREE.Vector3(normalArr[0], normalArr[1], normalArr[2]).normalize();
    const capGeo = createDiziFingerCapGeometry(cfg.capRadius ?? 0.0172, cfg.capHeight ?? 0.0068);
    const capQuat = new THREE.Quaternion().setFromUnitVectors(UP_AXIS, holeNormal);

    const state = {
      holes: new Array(holeCount).fill(null),
      holeHitboxes: new Array(holeCount).fill(null),
      fingerCaps: new Array(holeCount).fill(null),
      curSeal: new Float32Array(holeCount),
      activeNotes: new Map(), // midi -> { count, minUntilMs, released }
      fingeringMode: modeId,
      holeNormal,
      membraneMesh: null,
      membraneBaseScale: new THREE.Vector3(1, 1, 1)
    };

    const foundHoles = [];
    root.traverse(obj => {
      if (!obj.isMesh) return;
      if (obj.name.startsWith(holePrefix)) {
        const idx = parseInt(obj.name.slice(holePrefix.length), 10);
        if (!Number.isFinite(idx) || idx < 0 || idx >= holeCount) return;
        obj.material = obj.material.clone();
        if (obj.material.emissive) {
          obj.material.emissive.setHex(cfg.closedEmissiveHex ?? 0x2de3a8);
          obj.material.emissiveIntensity = 0.06;
        }
        state.holes[idx] = obj;
        foundHoles.push({ idx, obj });
      } else if (obj.name === (cfg.membraneMeshName || 'DiziMembraneSkin')) {
        obj.material = obj.material.clone();
        if (obj.material.emissive) obj.material.emissive.setHex(0x7ef0c7);
        // Re-center geometry around its local bounding-box center so scale shimmer stays locked inside the collar
        if (obj.geometry) {
          const origGeo = obj.geometry;
          const centeredGeo = origGeo.clone();
          centeredGeo.computeBoundingBox();
          if (centeredGeo.boundingBox && !centeredGeo.boundingBox.isEmpty()) {
            const center = centeredGeo.boundingBox.getCenter(new THREE.Vector3());
            centeredGeo.translate(-center.x, -center.y, -center.z);
            obj.geometry = centeredGeo;
            origGeo.dispose();
            center.multiply(obj.scale).applyQuaternion(obj.quaternion);
            obj.position.add(center);
          } else {
            centeredGeo.dispose();
          }
        }
        state.membraneMesh = obj;
        state.membraneBaseScale.copy(obj.scale);
      }
    });

    // Build hitboxes and translucent jade-gold 3D finger pads (DiziFingerCap_0..5) outside traverse
    const openOffset = cfg.capOpenOffset ?? 0.026;
    for (const { idx, obj } of foundHoles) {
      const midi = modeCfg.holeMidis[idx] ?? 67;
      const hb = controller.addLocalBoxHitbox(obj, 0.045, 0.05, 0.05, { midi, diziHole: idx }, hitboxes);
      state.holeHitboxes[idx] = hb;

      const capMat = new THREE.MeshStandardMaterial({
        color: cfg.closedHex ?? 0x62f2c4,
        emissive: cfg.closedEmissiveHex ?? 0x2de3a8,
        emissiveIntensity: 0.0,
        roughness: 0.24,
        metalness: 0.22,
        transparent: true,
        opacity: 0.0,
        depthWrite: false
      });
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.name = `${capPrefix}${idx}`;
      cap.quaternion.copy(capQuat);
      cap.userData.basePos = obj.position.clone();
      cap.position.copy(obj.position).addScaledVector(holeNormal, openOffset);
      cap.visible = false;
      cap.castShadow = false;
      cap.receiveShadow = true;
      (obj.parent || root).add(cap);
      state.fingerCaps[idx] = cap;
    }

    return state;
  },

  setFingeringMode(state, mode) {
    const valid = DIZI_FINGERING_MODES[mode] ? mode : 'tong5';
    state.fingeringMode = valid;
    const modeCfg = DIZI_FINGERING_MODES[valid];
    for (let i = 0; i < state.holeHitboxes.length; i++) {
      const hb = state.holeHitboxes[i];
      if (hb && hb.userData) {
        hb.userData.midi = modeCfg.holeMidis[i] ?? 67;
      }
    }
  },

  noteOn(state, midi, _vel, { cfg, controller }) {
    const now = performance.now();
    const minHoldMs = cfg.minHoldMs ?? 260;
    // Re-insert so the newest sounding note sits at the end of Map iteration order;
    // keep binary active state (not unbounded refcount) so mismatched multi-source noteOffs can never leak stuck caps.
    state.activeNotes.delete(midi);
    state.activeNotes.set(midi, {
      minUntilMs: now + minHoldMs,
      released: false
    });

    const info = getDiziFingeringInfo(midi, state.fingeringMode);
    let burstHoleIdx = -1;
    for (let h = 0; h < state.holes.length; h++) {
      if (info.mask & (1 << h)) {
        burstHoleIdx = h;
      }
    }
    const targetObj = (burstHoleIdx >= 0 ? state.holes[burstHoleIdx] : null)
      || state.membraneMesh
      || state.holes[0];
    if (targetObj) {
      const wp = controller._tmpVec;
      targetObj.getWorldPosition(wp);
      controller.spawnBurst(wp, cfg.sparkHex ?? 0x4ae8c3);
    }
  },

  noteOff(state, midi) {
    const rec = state.activeNotes.get(midi);
    if (!rec) return;
    rec.released = true;
  },

  update(state, safeDt, t, smoothEnergy, { cfg }) {
    const now = performance.now();
    // Prune released notes whose minimum 240ms+ readability hold has elapsed
    let activeHeldMidi = null;
    let activeGraceMidi = null;
    for (const [m, rec] of state.activeNotes) {
      if (rec.released && now >= rec.minUntilMs) {
        state.activeNotes.delete(m);
        continue;
      }
      if (!rec.released) activeHeldMidi = m;
      else activeGraceMidi = m;
    }

    const displayMidi = activeHeldMidi !== null ? activeHeldMidi : activeGraceMidi;
    const hasActive = displayMidi !== null;
    const targetMask = hasActive
      ? getDiziFingeringInfo(displayMidi, state.fingeringMode).mask
      : 0;

    const closedOffset = cfg.capClosedOffset ?? 0.0052;
    const openOffset = cfg.capOpenOffset ?? 0.026;
    const sealDownAlpha = 1 - Math.exp(-safeDt * 26);
    const liftUpAlpha = 1 - Math.exp(-safeDt * 15);

    for (let i = 0; i < state.holes.length; i++) {
      const wantSealed = hasActive && ((targetMask & (1 << i)) !== 0) ? 1 : 0;
      const cur = state.curSeal[i];
      const alpha = wantSealed > cur ? sealDownAlpha : liftUpAlpha;
      let next = cur + (wantSealed - cur) * alpha;
      if (Math.abs(wantSealed - next) < 0.004) next = wantSealed;
      state.curSeal[i] = next;

      const hole = state.holes[i];
      if (hole && hole.material) {
        hole.material.emissiveIntensity = 0.06 + next * 2.1;
      }

      const cap = state.fingerCaps[i];
      if (cap) {
        const offset = openOffset + (closedOffset - openOffset) * next;
        cap.position.copy(cap.userData.basePos).addScaledVector(state.holeNormal, offset);
        cap.visible = next > 0.02;
        const sc = 0.80 + next * 0.24;
        cap.scale.set(sc, 0.88 + next * 0.14, sc);
        cap.material.opacity = next * 0.92;
        cap.material.depthWrite = next > 0.65;
        cap.material.emissiveIntensity = next * 1.45;
      }
    }

    // Audio-reactive reed membrane micro-shimmer (centered inside golden membrane collar)
    if (state.membraneMesh) {
      const vib = smoothEnergy > 0.015 ? Math.sin(t * 72) * smoothEnergy * 0.022 : 0;
      state.membraneMesh.scale.set(
        state.membraneBaseScale.x * (1 + vib),
        state.membraneBaseScale.y * (1 + Math.abs(vib) * 1.35),
        state.membraneBaseScale.z * (1 + vib)
      );
      if (state.membraneMesh.material?.emissive) {
        state.membraneMesh.material.emissiveIntensity = 0.06 + smoothEnergy * 1.65;
      }
    }
  }
});

// ============================================================
// STRATEGY 4: brassValves (French Horn — B7)
// ============================================================
function syncBrassValves(state, cfg) {
  let unionMask = 0;
  state.activeNotes.forEach(mask => { unionMask |= mask; });
  const pressRot = cfg.pressRotX ?? 0.24;
  const glowHex = cfg.glowHex ?? 0xf8ca6d;
  for (let i = 0; i < state.valves.length; i++) {
    const pressed = !!(unionMask & (1 << i));
    state.valveTargetRotX[i] = pressed ? pressRot : 0;
    const v = state.valves[i];
    if (v && v.material) {
      if (pressed) v.material.emissive.setHex(glowHex);
      v.material.emissiveIntensity = pressed ? 0.58 : 0;
    }
  }
}

registerRigStrategy('brassValves', {
  setup({ root, cfg, meshByName, hitboxes, controller }) {
    const valvePrefix = cfg.valvePrefix || 'Valve_';
    const valveCount = cfg.valveCount || 3;
    const valveMidis = cfg.valveMidis || [67, 64, 61];

    const state = {
      valves: new Array(valveCount).fill(null),
      valveTargetRotX: new Float32Array(valveCount),
      activeNotes: new Map(), // midi -> bitmask
      bellAnchor: null,
      mouthpieceAnchor: null
    };

    root.traverse(obj => {
      if (!obj.isMesh || !obj.name.startsWith(valvePrefix)) return;
      const idx = parseInt(obj.name.slice(valvePrefix.length), 10);
      if (!Number.isFinite(idx) || idx < 0 || idx >= valveCount) return;
      obj.material = obj.material.clone();
      state.valves[idx] = obj;
      obj.userData.baseRotX = obj.rotation.x;
      controller.addLocalBoxHitbox(
        obj, 0.06, 0.09, 0.11,
        { midi: valveMidis[idx] ?? 67, valveIdx: idx },
        hitboxes
      );
    });

    // Anchor acoustic spark origins at flared bell opening & mouthpiece for open harmonics (0b000)
    const bodyObj = meshByName.get(cfg.bellMeshName || 'HornMainBody');
    if (bodyObj && bodyObj.isMesh) {
      const bellAnchor = new THREE.Object3D();
      bellAnchor.name = 'HornBellAnchor';
      bellAnchor.position.copy(extractHornBellLocalCenter(bodyObj));
      (bodyObj.parent || root).add(bellAnchor);
      state.bellAnchor = bellAnchor;
    }
    const mpObj = meshByName.get(cfg.mouthpieceMeshName || 'HornMouthpiece');
    if (mpObj && mpObj.isMesh) {
      const mpParent = mpObj.parent || root;
      const bounds = getBoundsInParentSpace(mpObj, mpParent);
      if (bounds) {
        const mpAnchor = new THREE.Object3D();
        mpAnchor.name = 'HornMouthpieceAnchor';
        mpAnchor.position.copy(bounds.center);
        mpParent.add(mpAnchor);
        state.mouthpieceAnchor = mpAnchor;
      }
    }

    return state;
  },

  noteOn(state, midi, _vel, { cfg, controller }) {
    const masks = cfg.valveMasks || HORN_VALVE_MASKS;
    const pc = ((midi % 12) + 12) % 12;
    // B7 FIX: use nullish coalescing so 0b000 (open harmonics C/F/A) keeps all 3 valves raised!
    const mask = masks[pc] ?? 0;
    state.activeNotes.set(midi, mask);
    syncBrassValves(state, cfg);

    const wp = controller._tmpVec;
    const sparkHex = cfg.sparkHex ?? 0xf6ca72;
    if (mask === 0) {
      // Open natural harmonic: acoustic spark burst from flared bell & mouthpiece (zero false valve press)
      if (state.bellAnchor) {
        state.bellAnchor.getWorldPosition(wp);
        controller.spawnBurst(wp, sparkHex);
      }
      if (state.mouthpieceAnchor) {
        state.mouthpieceAnchor.getWorldPosition(wp);
        controller.spawnBurst(wp, 0xffe4a0);
      }
    } else {
      const burstIdx = (mask & 1) ? 0 : ((mask & 2) ? 1 : 2);
      const v = state.valves[burstIdx] || state.valves[0];
      if (v) {
        v.getWorldPosition(wp);
        controller.spawnBurst(wp, sparkHex);
      }
      if (state.bellAnchor) {
        state.bellAnchor.getWorldPosition(wp);
        controller.spawnBurst(wp, sparkHex);
      }
    }
  },

  noteOff(state, midi, { cfg }) {
    if (state.activeNotes.has(midi)) {
      state.activeNotes.delete(midi);
      syncBrassValves(state, cfg);
    }
  },

  update(state, safeDt) {
    const valveAlpha = 1 - Math.exp(-safeDt * 24);
    for (let i = 0; i < state.valves.length; i++) {
      const v = state.valves[i];
      if (!v) continue;
      const base = v.userData.baseRotX || 0;
      v.rotation.x += ((base + state.valveTargetRotX[i]) - v.rotation.x) * valveAlpha;
    }
  }
});

// ============================================================
// STRATEGY 5: bowedStrings (Violin — B7 + F3)
// ============================================================
registerRigStrategy('bowedStrings', {
  setup({ root, cfg, hitboxes, controller }) {
    const prefix = cfg.stringPrefix || 'ViolinString_';
    const openMidis = Array.isArray(cfg.openMidis) && cfg.openMidis.length
      ? [...cfg.openMidis]
      : [55, 62, 69, 76];
    const count = openMidis.length;
    const axis = cfg.vibrateAxis || 'x';
    const fallbackEmHex = cfg.fallbackEmissiveHex ?? 0xf4c672;

    const state = {
      strings: new Array(count).fill(null),
      stringEndpoints: new Array(count).fill(null),
      openMidis,
      anim: new Float32Array(count),
      bowObj: null,
      bowBaseX: 0,
      bowBaseRotZ: 0,
      bowTargetX: 0,
      bowTargetTiltZ: 0,
      bowDir: 1,
      idleTimer: 0,
      // F3: Left-Hand Acoustic Intonation Stop Marker & Open-String Nut Glow
      activeNotes: new Map(), // midi -> { vIdx, deltaN, minUntilMs, released }
      stopMarkerGroup: null,
      stopCoreMat: null,
      stopHaloMat: null,
      stopCurPos: new THREE.Vector3(),
      stopTargetPos: new THREE.Vector3(),
      stopInitialized: false,
      stopAlpha: 0,
      nutGlowMesh: null,
      nutGlowMat: null,
      nutTargetPos: new THREE.Vector3(),
      nutAlpha: 0
    };

    let stringParent = root;
    root.traverse(obj => {
      if (!obj.isMesh) return;
      if (obj.name.startsWith(prefix)) {
        const idx = parseInt(obj.name.slice(prefix.length), 10);
        if (!Number.isFinite(idx) || idx < 0 || idx >= count) return;
        obj.material = obj.material.clone();
        if (obj.material.emissive && obj.material.emissive.getHex() === 0) {
          obj.material.emissive.setHex(fallbackEmHex);
        }
        state.strings[idx] = obj;
        state.stringEndpoints[idx] = extractStringEndpoints(obj);
        obj.userData.baseAxisPos = obj.position[axis];
        if (obj.parent) stringParent = obj.parent;
        const midi = openMidis[idx] ?? 69;
        controller.addLocalBoxHitbox(obj, 0.022, 0.03, 0.03, { midi, vStr: idx }, hitboxes);
      } else if (obj.name === (cfg.bowMeshName || 'ViolinBow')) {
        state.bowObj = obj;
        state.bowBaseX = obj.position.x;
        state.bowBaseRotZ = obj.rotation.z;
      }
    });

    // Build F3 Left-Hand Acoustic Intonation Stop Marker & Nut Glow
    const smCfg = cfg.stopMarker || {};
    if (smCfg.enabled !== false) {
      const stopGroup = new THREE.Group();
      stopGroup.name = 'ViolinStopMarker';
      const r = smCfg.radius ?? 0.0155;
      const coreMat = new THREE.MeshStandardMaterial({
        color: smCfg.colorHex ?? 0xffcf6e,
        emissive: smCfg.emissiveHex ?? 0xffb338,
        emissiveIntensity: 1.55,
        roughness: 0.22,
        metalness: 0.12,
        transparent: true,
        opacity: 0.0,
        depthWrite: false
      });
      const coreMesh = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), coreMat);
      coreMesh.scale.set(1.0, 1.15, 0.72);
      stopGroup.add(coreMesh);

      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffe49e,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const haloMesh = new THREE.Mesh(new THREE.RingGeometry(r * 1.12, r * 1.78, 24), haloMat);
      haloMesh.position.z = 0.004;
      stopGroup.add(haloMesh);

      stopGroup.visible = false;
      stringParent.add(stopGroup);
      state.stopMarkerGroup = stopGroup;
      state.stopCoreMat = coreMat;
      state.stopHaloMat = haloMat;

      // Subtle warm nut glow bar for open strings (G3 / D4 / A4 / E5)
      const nutMat = new THREE.MeshStandardMaterial({
        color: 0xffe29a,
        emissive: 0xffc048,
        emissiveIntensity: 1.35,
        roughness: 0.28,
        metalness: 0.15,
        transparent: true,
        opacity: 0.0,
        depthWrite: false
      });
      const nutMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0062, 0.0062, 0.046, 12), nutMat);
      nutMesh.name = 'ViolinNutGlow';
      nutMesh.rotation.z = Math.PI * 0.5;
      nutMesh.visible = false;
      stringParent.add(nutMesh);
      state.nutGlowMesh = nutMesh;
      state.nutGlowMat = nutMat;
    }

    return state;
  },

  noteOn(state, midi, _vel, { cfg, controller }) {
    const openMidis = state.openMidis;
    let vIdx = 0;
    for (let s = openMidis.length - 1; s >= 0; s--) {
      if (midi >= openMidis[s]) {
        vIdx = s;
        break;
      }
    }
    const deltaN = Math.max(0, midi - openMidis[vIdx]);
    const now = performance.now();
    const minHoldMs = cfg.stopMarker?.minHoldMs ?? 260;

    state.activeNotes.delete(midi);
    state.activeNotes.set(midi, {
      vIdx,
      deltaN,
      minUntilMs: now + minHoldMs,
      released: false
    });

    state.anim[vIdx] = 1.0;
    state.bowDir = -state.bowDir;
    state.bowTargetX = state.bowDir * (cfg.bowStrokeAmp ?? 0.26) * (.58+.46*(_vel??.8));

    // B7 FIX: corrected realistic string-crossing bow tilt across G, D, A, E strings
    const tiltMap = cfg.bowTiltMap || [0.13, 0.045, -0.045, -0.13];
    state.bowTargetTiltZ = tiltMap[vIdx] ?? 0;
    state.idleTimer = 2.0;

    const st = state.strings[vIdx];
    if (st) {
      const wp = controller._tmpVec;
      st.getWorldPosition(wp);
      controller.spawnBurst(wp, cfg.sparkHex ?? 0xf6ca72);
    }
  },

  noteOff(state, midi) {
    const rec = state.activeNotes.get(midi);
    if (rec) rec.released = true;
  },

  update(state, safeDt, t, _smoothEnergy, { cfg }) {
    const axis = cfg.vibrateAxis || 'x';
    const amp = cfg.vibrateAmp ?? 0.006;
    const freq = cfg.vibrateFreq ?? 115;
    const decayBase = cfg.decayBase ?? 0.06;
    const baseEm = cfg.baseEmissive ?? 0.10;
    const peakEm = cfg.peakEmissive ?? 2.4;

    for (let i = 0; i < state.strings.length; i++) {
      const st = state.strings[i];
      if (!st) continue;
      if (state.anim[i] > 0.005) {
        state.anim[i] *= Math.pow(decayBase, safeDt);
        st.position[axis] = st.userData.baseAxisPos + Math.sin(t * freq + i) * amp * state.anim[i];
        st.material.emissiveIntensity = baseEm + state.anim[i] * peakEm;
      } else {
        st.position[axis] = st.userData.baseAxisPos;
        st.material.emissiveIntensity = baseEm;
      }
    }

    let shadowMoved = false;
    if (state.bowObj) {
      if (state.idleTimer > 0) {
        state.idleTimer = Math.max(0, state.idleTimer - safeDt);
      } else {
        state.bowTargetX = 0;
        state.bowTargetTiltZ = 0;
      }
      const bowAlpha = 1 - Math.exp(-safeDt * 7.5);
      const tiltAlpha = 1 - Math.exp(-safeDt * 11);
      const dxBow = (state.bowBaseX + state.bowTargetX) - state.bowObj.position.x;
      const dzTilt = (state.bowBaseRotZ + state.bowTargetTiltZ) - state.bowObj.rotation.z;
      if (Math.abs(dxBow) > 0.002 || Math.abs(dzTilt) > 0.002) {
        state.bowObj.position.x += dxBow * bowAlpha;
        state.bowObj.rotation.z += dzTilt * tiltAlpha;
        shadowMoved = true;
      }
    }

    // F3: Update Left-Hand Acoustic Intonation Stop Marker (`x_stop = L * (1 - 2^(-deltaN/12))`)
    if (state.stopMarkerGroup) {
      const now = performance.now();
      let heldRec = null;
      let graceRec = null;
      for (const [m, rec] of state.activeNotes) {
        if (rec.released && now >= rec.minUntilMs) {
          state.activeNotes.delete(m);
          continue;
        }
        if (!rec.released) heldRec = rec;
        else graceRec = rec;
      }
      const activeRec = heldRec || graceRec;

      let wantStop = 0;
      let wantNut = 0;
      if (activeRec) {
        const ep = state.stringEndpoints[activeRec.vIdx];
        if (ep) {
          if (activeRec.deltaN > 0) {
            // Exact physical vibrating string-length formula: x_stop / L = 1 - 2^(-deltaN / 12)
            const maxRatio = cfg.stopMarker?.maxStopRatio ?? 0.82;
            const ratio = Math.min(maxRatio, 1 - Math.pow(2, -activeRec.deltaN / 12));
            state.stopTargetPos.copy(ep.pNut).lerp(ep.pBridge, ratio);
            // Nestle cleanly between string and ebony fingerboard
            state.stopTargetPos.z -= 0.002;
            if (!state.stopInitialized || state.stopAlpha < 0.05) {
              state.stopCurPos.copy(state.stopTargetPos);
              state.stopInitialized = true;
            }
            wantStop = 1;
          } else {
            // Open string: hide stop marker & softly illuminate nut glow
            state.nutTargetPos.copy(ep.pNut);
            wantNut = 1;
          }
        }
      }

      const posAlpha = 1 - Math.exp(-safeDt * 24);
      const fadeAlpha = 1 - Math.exp(-safeDt * 18);
      state.stopAlpha += (wantStop - state.stopAlpha) * fadeAlpha;
      state.nutAlpha += (wantNut - state.nutAlpha) * fadeAlpha;

      if (state.stopAlpha > 0.015) {
        state.stopCurPos.lerp(state.stopTargetPos, posAlpha);
        state.stopMarkerGroup.position.copy(state.stopCurPos);
        const pulse = 1.0 + Math.sin(t * 8.5) * 0.06;
        state.stopMarkerGroup.scale.setScalar((0.76 + state.stopAlpha * 0.24) * pulse);
        state.stopCoreMat.opacity = state.stopAlpha * 0.94;
        state.stopCoreMat.emissiveIntensity = 1.15 + state.stopAlpha * 0.75;
        state.stopHaloMat.opacity = state.stopAlpha * 0.56;
        state.stopMarkerGroup.visible = true;
      } else {
        state.stopAlpha = 0;
        state.stopMarkerGroup.visible = false;
      }

      if (state.nutGlowMesh) {
        if (state.nutAlpha > 0.015) {
          state.nutGlowMesh.position.copy(state.nutTargetPos);
          state.nutGlowMat.opacity = state.nutAlpha * 0.82;
          state.nutGlowMat.emissiveIntensity = 0.8 + state.nutAlpha * 0.95;
          state.nutGlowMesh.visible = true;
        } else {
          state.nutAlpha = 0;
          state.nutGlowMesh.visible = false;
        }
      }
    }
    return shadowMoved;
  }
});

// ============================================================
// STRATEGY 6: frettedStrings (6-String Les Paul Guitar — v3.2)
// ============================================================
const _scratchOccupiedStrings = new Set();
function allocateGuitarStringAndFret(midi, openMidis, maxFret, activeNotes) {
  _scratchOccupiedStrings.clear();
  const now = performance.now();
  for (const [, rec] of activeNotes) {
    if (!rec.released || now < rec.minUntilMs) _scratchOccupiedStrings.add(rec.sIdx);
  }
  let best = null;
  let bestCost = 1e9;
  for (let s = 0; s < openMidis.length; s++) {
    const fret = midi - openMidis[s];
    if (fret < 0 || fret > maxFret) continue;
    // Prefer open strings & ergonomic lower-neck positions (0..9), penalize colliding on an already held string
    let cost = fret <= 5 ? fret * 0.9 : (fret <= 12 ? 4.5 + (fret - 5) * 1.15 : 13 + (fret - 12) * 1.9);
    if (fret === 0) cost -= 1.2;
    if (_scratchOccupiedStrings.has(s)) cost += 9.5;
    if (cost < bestCost) {
      bestCost = cost;
      best = { sIdx: s, fret };
    }
  }
  if (best) return best;
  // Clamp gracefully outside standard E2..D6 guitar span
  if (midi < openMidis[0]) return { sIdx: 0, fret: 0 };
  const topIdx = openMidis.length - 1;
  return { sIdx: topIdx, fret: Math.max(0, Math.min(maxFret, midi - openMidis[topIdx])) };
}

registerRigStrategy('frettedStrings', {
  setup({ root, cfg, hitboxes, controller }) {
    const prefix = cfg.stringPrefix || 'GuitarString_';
    const openMidis = Array.isArray(cfg.openMidis) && cfg.openMidis.length
      ? [...cfg.openMidis]
      : [40, 45, 50, 55, 59, 64];
    const count = openMidis.length;
    const axis = cfg.vibrateAxis || 'x';
    const fallbackEmHex = cfg.fallbackEmissiveHex ?? 0xf4c672;

    const state = {
      strings: new Array(count).fill(null),
      stringEndpoints: new Array(count).fill(null),
      openMidis,
      maxFret: cfg.maxFret ?? 22,
      anim: new Float32Array(count),
      activeNotes: new Map(), // midi -> { sIdx, fret, minUntilMs, released }
      fretMarkers: new Array(count).fill(null),
      fretAlphas: new Float32Array(count),
      fretCurPos: Array.from({ length: count }, () => new THREE.Vector3()),
      fretTargetPos: Array.from({ length: count }, () => new THREE.Vector3()),
      fretInit: new Uint8Array(count),
      nutGlowMesh: null,
      nutGlowMat: null,
      nutAlpha: 0
    };

    let stringParent = root;
    root.traverse(obj => {
      if (!obj.isMesh || !obj.name.startsWith(prefix)) return;
      const idx = parseInt(obj.name.slice(prefix.length), 10);
      if (!Number.isFinite(idx) || idx < 0 || idx >= count) return;
      obj.material = obj.material.clone();
      if (obj.material.emissive && obj.material.emissive.getHex() === 0) {
        obj.material.emissive.setHex(fallbackEmHex);
      }
      state.strings[idx] = obj;
      state.stringEndpoints[idx] = extractStringEndpoints(obj);
      obj.userData.baseAxisPos = obj.position[axis];
      if (obj.parent) stringParent = obj.parent;
      const midi = openMidis[idx] ?? 52;
      controller.addLocalBoxHitbox(obj, 0.018, 0.025, 0.032, { midi, gStr: idx }, hitboxes);
    });

    const fmCfg = cfg.fretMarker || {};
    if (fmCfg.enabled !== false) {
      const r = fmCfg.radius ?? 0.0145;
      const coreGeo = new THREE.SphereGeometry(r, 14, 10);
      const haloGeo = new THREE.RingGeometry(r * 1.15, r * 1.85, 20);
      for (let i = 0; i < count; i++) {
        const g = new THREE.Group();
        g.name = `GuitarFretMarker_${i}`;
        const coreMat = new THREE.MeshStandardMaterial({
          color: fmCfg.colorHex ?? 0xffd36e,
          emissive: fmCfg.emissiveHex ?? 0xffb338,
          emissiveIntensity: 1.6,
          roughness: 0.22,
          metalness: 0.14,
          transparent: true,
          opacity: 0.0,
          depthWrite: false
        });
        const core = new THREE.Mesh(coreGeo, coreMat);
        core.scale.set(1.0, 1.05, 0.72);
        g.add(core);

        const haloMat = new THREE.MeshBasicMaterial({
          color: 0xffe6a6,
          transparent: true,
          opacity: 0.0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending
        });
        const halo = new THREE.Mesh(haloGeo, haloMat);
        halo.position.z = 0.004;
        g.add(halo);

        g.visible = false;
        stringParent.add(g);
        state.fretMarkers[i] = { group: g, coreMat, haloMat };
      }

      // Open-string nut glow bar spanning all 6 strings at nut position
      const epMidL = state.stringEndpoints[0];
      const epMidR = state.stringEndpoints[count - 1];
      if (epMidL && epMidR) {
        const nutMat = new THREE.MeshStandardMaterial({
          color: 0xffe6a0,
          emissive: 0xffc048,
          emissiveIntensity: 1.4,
          roughness: 0.24,
          metalness: 0.18,
          transparent: true,
          opacity: 0.0,
          depthWrite: false
        });
        const nutLen = Math.max(0.068, epMidL.pNut.distanceTo(epMidR.pNut) * 1.18);
        const nutMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0065, 0.0065, nutLen, 12), nutMat);
        nutMesh.name = 'GuitarNutGlow';
        nutMesh.rotation.z = Math.PI * 0.5;
        nutMesh.position.copy(epMidL.pNut).lerp(epMidR.pNut, 0.5);
        nutMesh.visible = false;
        stringParent.add(nutMesh);
        state.nutGlowMesh = nutMesh;
        state.nutGlowMat = nutMat;
      }
    }

    return state;
  },

  noteOn(state, midi, _vel, { cfg, controller }) {
    const { sIdx, fret } = allocateGuitarStringAndFret(midi, state.openMidis, state.maxFret, state.activeNotes);
    const now = performance.now();
    const minHoldMs = cfg.fretMarker?.minHoldMs ?? 260;

    state.activeNotes.delete(midi);
    state.activeNotes.set(midi, {
      sIdx,
      fret,
      minUntilMs: now + minHoldMs,
      released: false
    });

    state.anim[sIdx] = 1.0;
    const st = state.strings[sIdx];
    if (st) {
      const wp = controller._tmpVec;
      const ep = state.stringEndpoints[sIdx];
      if (ep) {
        // Spark burst right over the pickups / plucking zone
        wp.copy(ep.pBridge).lerp(ep.pNut, 0.16);
        (st.parent || st).localToWorld(wp);
      } else {
        st.getWorldPosition(wp);
      }
      controller.spawnBurst(wp, cfg.sparkHex ?? 0xf6ca72);
    }
  },

  noteOff(state, midi) {
    const rec = state.activeNotes.get(midi);
    if (rec) rec.released = true;
  },

  update(state, safeDt, t, _smoothEnergy, { cfg }) {
    const axis = cfg.vibrateAxis || 'x';
    const amp = cfg.vibrateAmp ?? 0.0085;
    const freq = cfg.vibrateFreq ?? 112;
    const decayBase = cfg.decayBase ?? 0.042;
    const baseEm = cfg.baseEmissive ?? 0.14;
    const peakEm = cfg.peakEmissive ?? 2.9;

    for (let i = 0; i < state.strings.length; i++) {
      const st = state.strings[i];
      if (!st) continue;
      if (state.anim[i] > 0.005) {
        state.anim[i] *= Math.pow(decayBase, safeDt);
        st.position[axis] = st.userData.baseAxisPos + Math.sin(t * freq + i * 1.1) * amp * state.anim[i];
        st.material.emissiveIntensity = baseEm + state.anim[i] * peakEm;
      } else {
        st.position[axis] = st.userData.baseAxisPos;
        st.material.emissiveIntensity = baseEm;
      }
    }

    // Update per-string left-hand fret markers (exact acoustic fret formula x_fret = L * (1 - 2^(-fret/12)))
    const now = performance.now();
    if (!state._activeByString || state._activeByString.length !== state.strings.length) {
      state._activeByString = new Array(state.strings.length).fill(null);
    }
    const activeByString = state._activeByString;
    activeByString.fill(null);
    let anyOpenString = false;

    for (const [m, rec] of state.activeNotes) {
      if (rec.released && now >= rec.minUntilMs) {
        state.activeNotes.delete(m);
        continue;
      }
      if (rec.fret === 0) {
        anyOpenString = true;
      } else {
        activeByString[rec.sIdx] = rec;
      }
    }

    const posAlpha = 1 - Math.exp(-safeDt * 24);
    const fadeAlpha = 1 - Math.exp(-safeDt * 18);

    for (let i = 0; i < state.fretMarkers.length; i++) {
      const fm = state.fretMarkers[i];
      if (!fm) continue;
      const rec = activeByString[i];
      const ep = state.stringEndpoints[i];
      let want = 0;
      if (rec && ep && rec.fret > 0) {
        // Place glowing fret press marker centered between fret (f-1) and fret f on the ebony fingerboard
        const rPrev = 1 - Math.pow(2, -(rec.fret - 1) / 12);
        const rCur = 1 - Math.pow(2, -rec.fret / 12);
        const ratio = Math.min(0.75, 0.5 * (rPrev + rCur));
        state.fretTargetPos[i].copy(ep.pNut).lerp(ep.pBridge, ratio);
        state.fretTargetPos[i].z += 0.002;
        if (!state.fretInit[i] || state.fretAlphas[i] < 0.05) {
          state.fretCurPos[i].copy(state.fretTargetPos[i]);
          state.fretInit[i] = 1;
        }
        want = 1;
      }

      state.fretAlphas[i] += (want - state.fretAlphas[i]) * fadeAlpha;
      const a = state.fretAlphas[i];
      if (a > 0.015) {
        state.fretCurPos[i].lerp(state.fretTargetPos[i], posAlpha);
        fm.group.position.copy(state.fretCurPos[i]);
        const pulse = 1.0 + Math.sin(t * 9.0 + i) * 0.06;
        fm.group.scale.setScalar((0.76 + a * 0.24) * pulse);
        fm.coreMat.opacity = a * 0.94;
        fm.coreMat.emissiveIntensity = 1.2 + a * 0.85;
        fm.haloMat.opacity = a * 0.58;
        fm.group.visible = true;
      } else {
        state.fretAlphas[i] = 0;
        fm.group.visible = false;
      }
    }

    if (state.nutGlowMesh) {
      state.nutAlpha += ((anyOpenString ? 1 : 0) - state.nutAlpha) * fadeAlpha;
      if (state.nutAlpha > 0.015) {
        state.nutGlowMat.opacity = state.nutAlpha * 0.88;
        state.nutGlowMat.emissiveIntensity = 0.85 + state.nutAlpha * 1.15;
        state.nutGlowMesh.visible = true;
      } else {
        state.nutAlpha = 0;
        state.nutGlowMesh.visible = false;
      }
    }
  }
});

// ============================================================
// STRATEGY 7: percussionKit (Black-Gold Acoustic Drum Kit — v3.3)
// ============================================================
const DRUM_NOTE_TO_PIECE = {
  36: 'kick',
  37: 'snare',
  38: 'snare',
  42: 'hihat',
  45: 'tom_low',
  46: 'hihat',
  47: 'tom_mid',
  49: 'crash',
  50: 'tom_hi',
  51: 'ride',
  57: 'crash2'
};

registerRigStrategy('percussionKit', {
  setup({ root, cfg, meshByName, hitboxes, controller }) {
    const piecesCfg = cfg.pieces || {};
    const state = {
      pieces: new Map(), // pieceKey -> { mesh, kind, sparkHex, basePos, baseRot, baseScale, energy, phase, wobbleAmp, baseEmissive }
      beater: null,
      beaterBaseRotX: 0,
      beaterEnergy: 0,
      stickL: null,
      stickR: null,
      stickLBasePos: new THREE.Vector3(),
      stickRBasePos: new THREE.Vector3(),
      stickLBaseRot: new THREE.Euler(),
      stickRBaseRot: new THREE.Euler(),
      stickLTargetPos: new THREE.Vector3(),
      stickRTargetPos: new THREE.Vector3(),
      stickLStrike: 0,
      stickRStrike: 0,
      stickToggle: 0
    };

    for (const [pieceKey, pCfg] of Object.entries(piecesCfg)) {
      const mesh = meshByName.get(pCfg.meshName);
      if (!mesh || !mesh.isMesh) continue;
      mesh.material = mesh.material.clone();
      const baseEmissive = mesh.material.emissiveIntensity ?? 0.06;
      const entry = {
        key: pieceKey,
        mesh,
        kind: pCfg.kind || 'drum',
        sparkHex: pCfg.sparkHex ?? 0xf4c672,
        basePos: mesh.position.clone(),
        baseRot: mesh.rotation.clone(),
        baseScale: mesh.scale.clone(),
        baseEmissive,
        energy: 0,
        phase: 0,
        wobbleAmp: 0
      };
      state.pieces.set(pieceKey, entry);
      const pad = pCfg.kind === 'cymbal' ? 0.045 : 0.035;
      controller.addLocalBoxHitbox(
        mesh, pad, pad + 0.02, pad,
        { midi: pCfg.midi ?? 38, drumPiece: pieceKey },
        hitboxes
      );
    }

    const beater = meshByName.get(cfg.beaterMeshName || 'DrumBeater');
    if (beater) {
      state.beater = beater;
      state.beaterBaseRotX = beater.rotation.x;
    }
    const sL = meshByName.get(cfg.stickLName || 'DrumStick_L');
    if (sL) {
      state.stickL = sL;
      state.stickLBasePos.copy(sL.position);
      state.stickLBaseRot.copy(sL.rotation);
      state.stickLTargetPos.copy(sL.position);
    }
    const sR = meshByName.get(cfg.stickRName || 'DrumStick_R');
    if (sR) {
      state.stickR = sR;
      state.stickRBasePos.copy(sR.position);
      state.stickRBaseRot.copy(sR.rotation);
      state.stickRTargetPos.copy(sR.position);
    }

    return state;
  },

  noteOn(state, midi, vel, { controller }) {
    const gmNote = mapAnyMidiToDrumNote(midi);
    const pieceKey = DRUM_NOTE_TO_PIECE[gmNote] || 'snare';
    const entry = state.pieces.get(pieceKey);
    if (!entry) return;
    const v = Math.max(0.35, Math.min(1.0, vel || 0.85));
    entry.energy = Math.min(1.35, Math.max(entry.energy * 0.45, v * 1.15));
    entry.phase = 0;

    if (entry.kind === 'cymbal') {
      // Closed hi-hat (42) produces crisp tight choke; open hi-hat (46) & crashes sway expressively
      entry.wobbleAmp = gmNote === 42 ? (0.045 * v) : (0.19 * v);
    } else if (entry.kind === 'kick') {
      state.beaterEnergy = .45+.55*v;
    } else {
      entry.wobbleAmp = 0.08 * v;
    }

    // Animate left or right hickory drumstick swinging cleanly toward the struck drum/cymbal
    if (entry.kind !== 'kick') {
      const useLeft = (pieceKey === 'snare' || pieceKey === 'hihat' || pieceKey === 'crash')
        ? (pieceKey === 'snare' ? (state.stickToggle++ % 2 === 0) : true)
        : (pieceKey === 'tom_hi' ? (state.stickToggle++ % 2 === 0) : false);
      const p = entry.basePos;
      if (useLeft && state.stickL) {
        state.stickLTargetPos.set(p.x * 0.62 - 0.14, p.y + 0.16, p.z + 0.34);
        state.stickLStrike = .55+.45*v;
      } else if (state.stickR) {
        state.stickRTargetPos.set(p.x * 0.62 + 0.14, p.y + 0.16, p.z + 0.34);
        state.stickRStrike = .55+.45*v;
      }
    }

    const wp = controller._tmpVec;
    entry.mesh.getWorldPosition(wp);
    wp.y += 0.03;
    controller.spawnBurst(wp, entry.sparkHex);
  },

  noteOff() {},

  update(state, safeDt) {
    let shadowMoved = false;
    for (const entry of state.pieces.values()) {
      if (entry.energy <= 0.002 && entry.wobbleAmp <= 0.001) {
        if (entry.mesh.material?.emissive) {
          entry.mesh.material.emissiveIntensity = entry.baseEmissive;
        }
        continue;
      }
      shadowMoved = true;
      entry.phase += safeDt;
      const decay = entry.kind === 'cymbal' ? Math.pow(0.16, safeDt) : Math.pow(0.018, safeDt);
      entry.energy *= decay;
      entry.wobbleAmp *= (entry.kind === 'cymbal' ? Math.pow(0.24, safeDt) : Math.pow(0.025, safeDt));

      if (entry.energy < 0.002) entry.energy = 0;
      if (entry.wobbleAmp < 0.001) entry.wobbleAmp = 0;

      if (entry.mesh.material?.emissive) {
        entry.mesh.material.emissiveIntensity = entry.baseEmissive + entry.energy * (entry.kind === 'cymbal' ? 1.9 : 2.3);
      }

      if (entry.kind === 'cymbal') {
        const sw = Math.sin(entry.phase * 14.5) * entry.wobbleAmp;
        const sw2 = Math.cos(entry.phase * 11.2) * entry.wobbleAmp * 0.55;
        entry.mesh.rotation.set(entry.baseRot.x + sw, entry.baseRot.y, entry.baseRot.z + sw2);
      } else if (entry.kind === 'kick') {
        const punch = 1.0 + entry.energy * 0.048;
        entry.mesh.scale.set(entry.baseScale.x * punch, entry.baseScale.y * punch, entry.baseScale.z);
        entry.mesh.position.z = entry.basePos.z + entry.energy * 0.014;
      } else {
        const recoil = entry.energy * 0.014;
        const spread = 1.0 + entry.energy * 0.032;
        entry.mesh.position.y = entry.basePos.y - recoil;
        entry.mesh.scale.set(entry.baseScale.x * spread, entry.baseScale.y, entry.baseScale.z * spread);
      }
    }

    if (state.beater) {
      if (state.beaterEnergy > 0.002) {
        shadowMoved = true;
        state.beaterEnergy *= Math.pow(0.006, safeDt);
        state.beater.rotation.x = state.beaterBaseRotX + state.beaterEnergy * 0.42;
      } else if (state.beater.rotation.x !== state.beaterBaseRotX) {
        state.beaterEnergy = 0;
        state.beater.rotation.x = state.beaterBaseRotX;
        shadowMoved = true;
      }
    }

    const stickAlpha = 1 - Math.exp(-safeDt * 20);
    const stickReturn = 1 - Math.exp(-safeDt * 8);
    if (state.stickL) {
      if (state.stickLStrike > 0.01) {
        shadowMoved = true;
        state.stickLStrike *= Math.pow(0.012, safeDt);
        state.stickL.position.lerp(state.stickLTargetPos, stickAlpha);
        state.stickL.rotation.x = state.stickLBaseRot.x + (1.08 * Math.sqrt(state.stickLStrike) - 1.38 * state.stickLStrike);
      } else if (state.stickL.position.distanceToSquared(state.stickLBasePos) > 1e-5 || Math.abs(state.stickL.rotation.x - state.stickLBaseRot.x) > 0.002) {
        shadowMoved = true;
        state.stickLStrike = 0;
        state.stickL.position.lerp(state.stickLBasePos, stickReturn);
        state.stickL.rotation.x += (state.stickLBaseRot.x - state.stickL.rotation.x) * stickReturn;
      } else {
        state.stickLStrike = 0;
      }
    }
    if (state.stickR) {
      if (state.stickRStrike > 0.01) {
        shadowMoved = true;
        state.stickRStrike *= Math.pow(0.012, safeDt);
        state.stickR.position.lerp(state.stickRTargetPos, stickAlpha);
        state.stickR.rotation.x = state.stickRBaseRot.x + (1.08 * Math.sqrt(state.stickRStrike) - 1.38 * state.stickRStrike);
      } else if (state.stickR.position.distanceToSquared(state.stickRBasePos) > 1e-5 || Math.abs(state.stickR.rotation.x - state.stickRBaseRot.x) > 0.002) {
        shadowMoved = true;
        state.stickRStrike = 0;
        state.stickR.position.lerp(state.stickRBasePos, stickReturn);
        state.stickR.rotation.x += (state.stickRBaseRot.x - state.stickR.rotation.x) * stickReturn;
      } else {
        state.stickRStrike = 0;
      }
    }
    return shadowMoved;
  }
});

// ============================================================
// STRATEGY ORCHESTRATOR: InstrumentRigController
// ============================================================
export class InstrumentRigController {
  constructor(invisibleMat, spawnBurstFn) {
    this.invisibleMat = invisibleMat;
    this.spawnBurst = spawnBurstFn;
    this._tmpVec = new THREE.Vector3();

    this.hitboxes = {};
    this.hotspotAnchors = {}; // inst -> [{ def, obj }]
    this.rigStates = new Map(); // inst -> { type, handler, cfg, state, root }

    // Persistent settings applied before or after model lazy-loading
    this.guzhengMidis = [...GUZHENG_STRING_MIDIS];
    this.diziFingeringMode = 'tong5';
    this.pedalState = { sustain: false, sostenuto: false, unaCorda: false };
  }

  getHitboxes(inst) {
    return this.hitboxes[inst] || [];
  }

  getHitboxesForInstruments(instList) {
    if (!Array.isArray(instList) || instList.length === 0) return [];
    if (instList.length === 1) return this.hitboxes[instList[0]] || [];
    if (!this._scratchHitboxes) this._scratchHitboxes = [];
    const out = this._scratchHitboxes;
    out.length = 0;
    for (let i = 0; i < instList.length; i++) {
      const list = this.hitboxes[instList[i]];
      if (list && list.length) {
        for (let j = 0; j < list.length; j++) out.push(list[j]);
      }
    }
    return out;
  }

  clearNotes(inst, { immediate = false } = {}) {
    const rec = this.rigStates.get(inst);
    if (!rec) return;
    const st = rec.state;
    const cfg = rec.cfg || {};
    if (rec.type === 'keyboard88') {
      st.keyMeshes.forEach((mesh, midi) => {
        st.keyTargetRot.set(midi, 0);
        st.keyTargetEmissive.set(midi, 0);
        if (immediate) {
          mesh.rotation.x = st.keyBaseRotX.get(midi) || 0;
          st.keyCurEmissive.set(midi, 0);
          setKeyActive(st, mesh, false);
          const slot = st.activeKeyMats?.get(midi);
          if (slot) {
            slot.mat.emissiveIntensity = 0;
            mesh.material = slot.isBlack ? st.blackStaticMat : st.whiteStaticMat;
            (slot.isBlack ? st.blackGlowPool : st.whiteGlowPool).push(slot.mat);
            st.activeKeyMats.delete(midi);
          }
        } else if (mesh.rotation.x !== st.keyBaseRotX.get(midi) || st.activeKeyMats?.has(midi)) {
          st.dirtyKeys.add(midi);
        }
      });
      if (immediate) {
        st.dirtyKeys?.clear?.();
        st.trebleGlow = 0;
        st.bassGlow = 0;
        if (st.trebleMesh?.material?.emissive) st.trebleMesh.material.emissiveIntensity = 0.08;
        if (st.bassMesh?.material?.emissive) st.bassMesh.material.emissiveIntensity = 0.06;
      }
      const dummy = st.hammerInstMesh ? this._tmpDummy || (this._tmpDummy = new THREE.Object3D()) : null;
      let hammersSnapped = false;
      for (let i = 0; i < st.hammerStates.length; i++) {
        const h = st.hammerStates[i];
        if (immediate) {
          if (h.held || h.pos > 0.0001 || h.phase !== 0) {
            h.held = false;
            h.pos = 0;
            h.phase = 0;
            h.flash = 0;
            if (st.hammerInstMesh && dummy) {
              dummy.position.set(st.hammerXs ? st.hammerXs[i] : 0, 0, 0);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(1, 1, 1);
              dummy.updateMatrix();
              st.hammerInstMesh.setMatrixAt(i, dummy.matrix);
              st.hammerInstMesh.setColorAt(i, st.hammerRestColor);
              hammersSnapped = true;
            }
          }
        } else if (h.held || h.pos > 0.002) {
          h.held = false;
          h.phase = 3;
          st.dirtyHammers.add(i);
        }
      }
      if (immediate) {
        st.dirtyHammers?.clear?.();
        if (hammersSnapped && st.hammerInstMesh) {
          st.hammerInstMesh.instanceMatrix.needsUpdate = true;
          if (st.hammerInstMesh.instanceColor) st.hammerInstMesh.instanceColor.needsUpdate = true;
        }
        if (st.wippenInstMesh && dummy) {
          for (let i = 0; i < st.hammerCount; i++) {
            dummy.position.set(st.hammerXs ? st.hammerXs[i] : 0, 0, 0);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            st.wippenInstMesh.setMatrixAt(i, dummy.matrix);
          }
          st.wippenInstMesh.instanceMatrix.needsUpdate = true;
        }
      }
    } else if (rec.type === 'pluckedStrings') {
      const baseEm = cfg.baseEmissive ?? 0.18;
      for (let i = 0; i < st.strings.length; i++) {
        st.anim[i] = 0;
        const s = st.strings[i];
        if (s) {
          s.position[st.axis] = s.userData.baseAxisPos;
          if (s.material?.emissive) s.material.emissiveIntensity = baseEm;
        }
      }
    } else if (rec.type === 'fluteHoles') {
      st.activeNotes?.clear?.();
      if (immediate) {
        for (let i = 0; i < st.holes.length; i++) {
          st.curSeal[i] = 0;
          if (st.holes[i]?.material?.emissive) st.holes[i].material.emissiveIntensity = 0.06;
          if (st.fingerCaps[i]) st.fingerCaps[i].visible = false;
        }
        if (st.membraneMesh) {
          st.membraneMesh.scale.copy(st.membraneBaseScale);
          if (st.membraneMesh.material?.emissive) st.membraneMesh.material.emissiveIntensity = 0.06;
        }
      }
    } else if (rec.type === 'bowedStrings') {
      st.activeNotes?.clear?.();
      if (immediate) {
        const axis = cfg.vibrateAxis || 'x';
        const baseEm = cfg.baseEmissive ?? 0.10;
        for (let i = 0; i < st.strings.length; i++) {
          st.anim[i] = 0;
          const s = st.strings[i];
          if (s) {
            s.position[axis] = s.userData.baseAxisPos;
            if (s.material?.emissive) s.material.emissiveIntensity = baseEm;
          }
        }
        st.idleTimer = 0;
        st.bowTargetX = 0;
        st.bowTargetTiltZ = 0;
        if (st.bowObj) {
          st.bowObj.position.x = st.bowBaseX;
          st.bowObj.rotation.z = st.bowBaseRotZ;
        }
        st.stopAlpha = 0;
        st.nutAlpha = 0;
        if (st.stopMarkerGroup) st.stopMarkerGroup.visible = false;
        if (st.nutGlowMesh) st.nutGlowMesh.visible = false;
      }
    } else if (rec.type === 'frettedStrings') {
      st.activeNotes?.clear?.();
      if (immediate) {
        const axis = cfg.vibrateAxis || 'x';
        const baseEm = cfg.baseEmissive ?? 0.12;
        for (let i = 0; i < st.strings.length; i++) {
          st.anim[i] = 0;
          st.fretAlphas[i] = 0;
          const s = st.strings[i];
          if (s) {
            s.position[axis] = s.userData.baseAxisPos;
            if (s.material?.emissive) s.material.emissiveIntensity = baseEm;
          }
          if (st.fretMarkers[i]) st.fretMarkers[i].visible = false;
        }
        st.nutAlpha = 0;
        if (st.nutGlowMesh) st.nutGlowMesh.visible = false;
      }
    } else if (rec.type === 'brassValves') {
      st.activeNotes?.clear?.();
      syncBrassValves(st, rec.cfg);
      if (immediate && st.valves) {
        for (let i = 0; i < st.valves.length; i++) {
          const v = st.valves[i];
          if (!v) continue;
          v.rotation.x = v.userData.baseRotX ?? v.rotation.x;
        }
      }
    } else if (rec.type === 'percussionKit') {
      st.pieces?.forEach(entry => {
        entry.energy = 0;
        entry.wobbleAmp = 0;
        entry.mesh.position.copy(entry.basePos);
        entry.mesh.rotation.copy(entry.baseRot);
        entry.mesh.scale.copy(entry.baseScale);
        if (entry.mesh.material?.emissive) entry.mesh.material.emissiveIntensity = entry.baseEmissive;
      });
      st.beaterEnergy = 0;
      if (st.beater) st.beater.rotation.x = st.beaterBaseRotX;
      st.stickLStrike = 0;
      st.stickRStrike = 0;
      if (st.stickL) {
        st.stickL.position.copy(st.stickLBasePos);
        st.stickL.rotation.copy(st.stickLBaseRot);
      }
      if (st.stickR) {
        st.stickR.position.copy(st.stickRBasePos);
        st.stickR.rotation.copy(st.stickRBaseRot);
      }
    }
  }

  setStringMidis(inst, midis) {
    if (!Array.isArray(midis)) return;
    if (inst === 'guzheng') this.guzhengMidis = [...midis];
    const rec = this.rigStates.get(inst);
    if (rec && typeof rec.handler.setMidis === 'function') {
      rec.handler.setMidis(rec.state, midis);
    }
  }

  setGuzhengMidis(midis) {
    if (!Array.isArray(midis) || midis.length !== 21) return;
    this.setStringMidis('guzheng', midis);
  }

  setDiziFingering(mode) {
    const valid = DIZI_FINGERING_MODES[mode] ? mode : 'tong5';
    this.diziFingeringMode = valid;
    for (const rec of this.rigStates.values()) {
      if (rec.type === 'fluteHoles' && typeof rec.handler.setFingeringMode === 'function') {
        rec.handler.setFingeringMode(rec.state, valid);
      }
    }
    return valid;
  }

  getDiziFingering() {
    return this.diziFingeringMode;
  }

  setPedal(type, on) {
    if (!(type in this.pedalState)) return;
    this.pedalState[type] = !!on;
    for (const rec of this.rigStates.values()) {
      if (typeof rec.handler.setPedal === 'function') {
        rec.handler.setPedal(rec.state, type, !!on, rec.cfg);
      }
    }
  }

  addLocalBoxHitbox(targetObj, padX, padY, padZ, userData, list) {
    targetObj.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(targetObj);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const hb = new THREE.Mesh(
      new THREE.BoxGeometry(size.x + padX, size.y + padY, size.z + padZ),
      this.invisibleMat
    );
    targetObj.parent.worldToLocal(center);
    hb.position.copy(center);
    hb.userData = userData;
    targetObj.parent.add(hb);
    list.push(hb);
    return hb;
  }

  addHarpStringCylinderHitbox(stObj, userData, list) {
    const posAttr = stObj.geometry.attributes.position;
    let maxDistSq = 0;
    const endPt = new THREE.Vector3();
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i);
      const dSq = v.lengthSq();
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        endPt.copy(v);
      }
    }
    const halfLen = Math.sqrt(maxDistSq);
    const dir = endPt.normalize();
    const cyl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.014, Math.max(0.1, halfLen * 2.02), 6),
      this.invisibleMat
    );
    cyl.position.copy(stObj.position);
    cyl.quaternion.setFromUnitVectors(UP_AXIS, dir);
    cyl.userData = userData;
    stObj.parent.add(cyl);
    list.push(cyl);
    return cyl;
  }

  rig(inst, root) {
    this.hitboxes[inst] = [];
    const list = this.hitboxes[inst];
    const meshByName = new Map();
    root.traverse(obj => { if (obj.name) meshByName.set(obj.name, obj); });

    const def = getInstrument(inst);
    const cfg = def?.rigConfig || {};
    const handler = cfg.type ? RIG_STRATEGIES[cfg.type] : null;

    // Build hitboxes & internal rigs in un-rotated local frame first so AABBs stay tight
    root.rotation.y = 0;
    root.updateMatrixWorld(true);

    // Snapshot initial GLTF materials before rig setup clones any per-part materials,
    // so any orphaned originals with zero remaining mesh references are cleanly disposed.
    const preSetupMats = new Set();
    root.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      if (Array.isArray(obj.material)) obj.material.forEach(m => m && preSetupMats.add(m));
      else preSetupMats.add(obj.material);
    });

    if (handler) {
      const state = handler.setup({
        inst,
        root,
        cfg,
        def,
        meshByName,
        hitboxes: list,
        controller: this
      });
      this.rigStates.set(inst, { type: cfg.type, handler, cfg, state, root });

      const postSetupMats = new Set();
      root.traverse(obj => {
        if (!obj.isMesh || !obj.material) return;
        if (Array.isArray(obj.material)) obj.material.forEach(m => m && postSetupMats.add(m));
        else postSetupMats.add(obj.material);
      });
      preSetupMats.forEach(m => {
        if (m !== this.invisibleMat && !postSetupMats.has(m)) {
          try { m.dispose?.(); } catch {}
        }
      });

      // Apply any persisted state configured prior to GLB load
      if (inst === 'guzheng' && typeof handler.setMidis === 'function') {
        handler.setMidis(state, this.guzhengMidis);
      }
      if (cfg.type === 'fluteHoles' && typeof handler.setFingeringMode === 'function') {
        handler.setFingeringMode(state, this.diziFingeringMode);
      }
      if (typeof handler.setPedal === 'function') {
        for (const [pType, pOn] of Object.entries(this.pedalState)) {
          if (pOn) handler.setPedal(state, pType, true, cfg);
        }
      }
    }

    // Tag each hitbox with its owning instrument id for multi-instrument stage raycasting
    for (let i = 0; i < list.length; i++) {
      if (list[i]?.userData) list[i].userData.inst = inst;
    }

    // Apply declarative orientation from instrument rigConfig (0 for un-mirrored piano/guzheng)
    root.rotation.y = cfg.rotationY ?? 0;
    root.updateMatrixWorld(true);

    // Bind 3D Museum Hotspots to real named GLB mesh bounding-box centers (not raw node origin [0,0,0]!)
    const anchors = [];
    const tmpBox = new THREE.Box3();
    const tmpWorldCenter = new THREE.Vector3();
    (def?.hotspots || []).forEach(h => {
      const obj = meshByName.get(h.meshName) || root;
      let localCenter = new THREE.Vector3(0, 0, 0);
      if (obj.isMesh && obj.geometry) {
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        if (obj.geometry.boundingBox && !obj.geometry.boundingBox.isEmpty()) {
          obj.geometry.boundingBox.getCenter(localCenter);
        }
      } else {
        tmpBox.setFromObject(obj);
        if (!tmpBox.isEmpty()) {
          tmpBox.getCenter(tmpWorldCenter);
          obj.worldToLocal(localCenter.copy(tmpWorldCenter));
        }
      }
      anchors.push({ def: h, obj, localCenter });
    });
    this.hotspotAnchors[inst] = anchors;
  }

  triggerNoteOn(inst, midi, vel = 0.85) {
    const rec = this.rigStates.get(inst);
    if (!rec) return;
    rec.handler.noteOn(rec.state, midi, vel, {
      inst,
      cfg: rec.cfg,
      root: rec.root,
      controller: this
    });
  }

  triggerNoteOff(inst, midi) {
    const rec = this.rigStates.get(inst);
    if (!rec) return;
    rec.handler.noteOff(rec.state, midi, {
      inst,
      cfg: rec.cfg,
      root: rec.root,
      controller: this
    });
  }

  disposeRig(inst) {
    const rec = this.rigStates.get(inst);
    if (rec?.type === 'keyboard88') {
      const st = rec.state;
      st.whiteGlowPool?.forEach(m => m?.dispose?.());
      st.blackGlowPool?.forEach(m => m?.dispose?.());
      st.activeKeyMats?.forEach(slot => slot?.mat?.dispose?.());
      st.whiteGlowPool = [];
      st.blackGlowPool = [];
      st.activeKeyMats?.clear?.();
    }
    this.rigStates.delete(inst);
    delete this.hitboxes[inst];
    delete this.hotspotAnchors[inst];
  }

  update(models, safeDt, t, smoothEnergy) {
    if (!this._updateCtx) this._updateCtx = { inst: '', cfg: null, root: null, controller: this };
    const ctx = this._updateCtx;
    let shadowMoved = false;
    for (const [inst, rec] of this.rigStates) {
      const model = models[inst];
      if (!model || !model.visible) continue;
      ctx.inst = inst;
      ctx.cfg = rec.cfg;
      ctx.root = rec.root;
      if (rec.handler.update(rec.state, safeDt, t, smoothEnergy, ctx) === true) {
        shadowMoved = true;
      }
    }
    return shadowMoved;
  }

  projectHotspots(inst, camera, width, height) {
    const anchors = this.hotspotAnchors[inst] || [];
    if (!anchors.length) return [];
    if (!this._projVec) this._projVec = new THREE.Vector3();
    if (!this._hotspotResults) this._hotspotResults = [];
    const results = this._hotspotResults;
    results.length = anchors.length;
    for (let i = 0; i < anchors.length; i++) {
      const { def, obj, localCenter } = anchors[i];
      if (localCenter) {
        this._projVec.copy(localCenter);
        obj.localToWorld(this._projVec);
      } else {
        obj.getWorldPosition(this._projVec);
      }
      this._projVec.project(camera);
      const visible = this._projVec.z >= -1 && this._projVec.z <= 1;
      const entry = results[i] || (results[i] = { def: null, x: 0, y: 0, visible: false });
      entry.def = def;
      entry.x = (this._projVec.x * 0.5 + 0.5) * width;
      entry.y = (-this._projVec.y * 0.5 + 0.5) * height;
      entry.visible = visible;
    }
    return results;
  }
}
