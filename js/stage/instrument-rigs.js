/**
 * Per-Instrument 3D Rigs & Zero-Remesh Physical Animations:
 * - Grand Piano: 88 independent keys (dirty-key set), 3 interactive pedals (Sustain / Sostenuto / Una Corda)
 * - Violin: 4 vibrating strings + Pernambuco bow string-crossing tilt & smooth alternating stroke
 * - Bamboo Dizi: Authentic 6-hole fingering mask + live audio-reactive `DiziMembraneSkin` shimmer
 * - French Horn: Authentic 12-semitone 3-valve combination fingerings with ref-counted release
 * - Harp (28 strings) & Guzheng (21 strings w/ switchable C/D/G pentatonic tunings)
 * - Real-mesh-anchored 3D Museum Hotspot projection
 */

import * as THREE from 'three';
import {
  BLACK_SEMIS,
  DIZI_HOLE_MIDIS,
  GUZHENG_STRING_MIDIS,
  HARP_STRING_MIDIS,
  VIOLIN_STRING_MIDIS
} from '../constants.js';
import { DIZI_HOLE_MASKS, HORN_VALVE_MASKS } from '../instruments/defs.js';
import { getInstrument } from '../instruments/registry.js';

function findNearestIndex(arr, midi) {
  let best = 0, bestDist = 999;
  for (let i = 0; i < arr.length; i++) {
    const d = Math.abs(arr[i] - midi);
    if (d < bestDist) { bestDist = d; best = i; }
  }
  return best;
}

export class InstrumentRigController {
  constructor(invisibleMat, spawnBurstFn) {
    this.invisibleMat = invisibleMat;
    this.spawnBurst = spawnBurstFn;
    this._tmpVec = new THREE.Vector3();

    this.hitboxes = {};
    this.hotspotAnchors = {}; // inst -> [{ def, obj }]

    // Piano
    this.pianoKeyMeshes = new Map();
    this.pianoKeyTargetRot = new Map();
    this.pianoKeyTargetEmissive = new Map();
    this.pianoKeyCurEmissive = new Map();
    this.dirtyPianoKeys = new Set();
    this.pedals = {
      sustain:   { mesh: null, target: 0 },
      sostenuto: { mesh: null, target: 0 },
      unaCorda:  { mesh: null, target: 0 }
    };

    // Harp
    this.harpStrings = [];
    this.harpAnim = new Float32Array(28);

    // Guzheng
    this.guzhengStrings = [];
    this.guzhengHitboxes = [];
    this.guzhengMidis = [...GUZHENG_STRING_MIDIS];
    this.guzhengAnim = new Float32Array(21);

    // French Horn (ref-counted 3-valve combinations)
    this.hornValves = [];
    this.hornValveTargetRotX = [0, 0, 0];
    this.hornActiveNotes = new Map(); // midi -> bitmask

    // Violin (string-crossing tilt + smooth stroke)
    this.violinStrings = [];
    this.violinAnim = new Float32Array(4);
    this.violinBowObj = null;
    this.violinBowBaseX = 0;
    this.violinBowBaseRotZ = 0;
    this.violinBowTargetX = 0;
    this.violinBowTargetTiltZ = 0;
    this.violinBowDir = 1;
    this.violinIdleTimer = 0;

    // Dizi (authentic 6-hole mask + vibrating reed membrane)
    this.diziHoles = [];
    this.diziAnim = new Float32Array(6);
    this.diziMembraneMesh = null;
    this.diziMembraneBaseScale = new THREE.Vector3(1, 1, 1);
  }

  getHitboxes(inst) {
    return this.hitboxes[inst] || [];
  }

  setGuzhengMidis(midis) {
    if (!Array.isArray(midis) || midis.length !== 21) return;
    this.guzhengMidis = [...midis];
    this.guzhengHitboxes.forEach((hb, idx) => {
      if (hb && hb.userData) hb.userData.midi = this.guzhengMidis[idx] ?? 60;
    });
  }

  setPedal(type, on) {
    if (!this.pedals[type]) return;
    this.pedals[type].target = on ? -0.18 : 0;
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

  rig(inst, g) {
    this.hitboxes[inst] = [];
    const list = this.hitboxes[inst];
    const meshByName = new Map();
    g.traverse(obj => { if (obj.name) meshByName.set(obj.name, obj); });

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
          this.pedals.sustain.mesh = obj;
          obj.userData.baseRotX = obj.rotation.x;
          this.addLocalBoxHitbox(obj, 0.04, 0.05, 0.08, { pedal: 'sustain' }, list);
        } else if (obj.name === 'Pedal_Sostenuto') {
          this.pedals.sostenuto.mesh = obj;
          obj.userData.baseRotX = obj.rotation.x;
          this.addLocalBoxHitbox(obj, 0.04, 0.05, 0.08, { pedal: 'sostenuto' }, list);
        } else if (obj.name === 'Pedal_UnaCorda') {
          this.pedals.unaCorda.mesh = obj;
          obj.userData.baseRotX = obj.rotation.x;
          this.addLocalBoxHitbox(obj, 0.04, 0.05, 0.08, { pedal: 'unaCorda' }, list);
        }
      });
      keyNodes.sort((a, b) => (BLACK_SEMIS.has(b.midi % 12) ? 1 : 0) - (BLACK_SEMIS.has(a.midi % 12) ? 1 : 0));
      keyNodes.forEach(({ obj, midi }) => {
        const isBlack = BLACK_SEMIS.has(midi % 12);
        this.addLocalBoxHitbox(obj, isBlack ? 0.008 : 0.003, 0.032, 0.025, { midi }, list);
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
          this.addHarpStringCylinderHitbox(obj, { midi, stringIdx: idx }, list);
        }
      });
      g.rotation.y = Math.PI * 0.43;
    } else if (inst === 'guzheng') {
      this.guzhengHitboxes = [];
      g.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.name.startsWith('GuzhengString_')) {
          const idx = parseInt(obj.name.split('_')[1], 10);
          obj.material = obj.material.clone();
          if (obj.material.emissive && obj.material.emissive.getHex() === 0) obj.material.emissive.setHex(0x47e3bf);
          this.guzhengStrings[idx] = obj;
          obj.userData.baseY = obj.position.y;
          const midi = this.guzhengMidis[idx] ?? 60;
          const hb = this.addLocalBoxHitbox(obj, 0.0, 0.045, 0.011, { midi, gzIdx: idx }, list);
          this.guzhengHitboxes[idx] = hb;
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
          this.addLocalBoxHitbox(obj, 0.06, 0.09, 0.11, { midi: valveMidis[idx] || 60, valveIdx: idx }, list);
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
          this.addLocalBoxHitbox(obj, 0.022, 0.03, 0.03, { midi, vStr: idx }, list);
        } else if (obj.name === 'ViolinBow') {
          this.violinBowObj = obj;
          this.violinBowBaseX = obj.position.x;
          this.violinBowBaseRotZ = obj.rotation.z;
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
          this.addLocalBoxHitbox(obj, 0.045, 0.05, 0.05, { midi, diziHole: idx }, list);
        } else if (obj.name === 'DiziMembraneSkin') {
          obj.material = obj.material.clone();
          if (obj.material.emissive) obj.material.emissive.setHex(0x7ef0c7);
          this.diziMembraneMesh = obj;
          this.diziMembraneBaseScale.copy(obj.scale);
        }
      });
    }

    // Bind 3D Museum Hotspots to real named GLB meshes
    const def = getInstrument(inst);
    const anchors = [];
    (def?.hotspots || []).forEach(h => {
      const obj = meshByName.get(h.meshName) || g;
      anchors.push({ def: h, obj });
    });
    this.hotspotAnchors[inst] = anchors;
  }

  _syncHornValves() {
    let unionMask = 0;
    this.hornActiveNotes.forEach(mask => { unionMask |= mask; });
    for (let i = 0; i < 3; i++) {
      const pressed = !!(unionMask & (1 << i));
      this.hornValveTargetRotX[i] = pressed ? 0.24 : 0;
      const v = this.hornValves[i];
      if (v && v.material) {
        if (pressed) v.material.emissive.setHex(0xf8ca6d);
        v.material.emissiveIntensity = pressed ? 0.58 : 0;
      }
    }
  }

  triggerNoteOn(inst, midi, vel = 0.85) {
    const wp = this._tmpVec;
    if (inst === 'piano' && this.pianoKeyMeshes.has(midi)) {
      const mesh = this.pianoKeyMeshes.get(midi);
      const isBlack = BLACK_SEMIS.has(((midi % 12) + 12) % 12);
      this.pianoKeyTargetRot.set(midi, -0.105);
      mesh.material.emissive.setHex(isBlack ? 0x38bdf8 : 0xf8ca6d);
      const targetGlow = (isBlack ? 0.62 : 0.48) + vel * 0.52;
      this.pianoKeyTargetEmissive.set(midi, targetGlow);
      this.pianoKeyCurEmissive.set(midi, targetGlow);
      this.dirtyPianoKeys.add(midi);
      mesh.material.emissiveIntensity = targetGlow;
      mesh.getWorldPosition(wp);
      wp.z += 0.24; wp.y += 0.045;
      this.spawnBurst(wp, isBlack ? 0x4cc2ff : 0xf6ca72);
    } else if (inst === 'harp') {
      const sIdx = findNearestIndex(HARP_STRING_MIDIS, midi);
      this.harpAnim[sIdx] = 1.0;
      if (this.harpStrings[sIdx]) {
        this.harpStrings[sIdx].getWorldPosition(wp);
        this.spawnBurst(wp, 0xf6ca72);
      }
    } else if (inst === 'guzheng') {
      const best = findNearestIndex(this.guzhengMidis, midi);
      this.guzhengAnim[best] = 1.0;
      if (this.guzhengStrings[best]) {
        this.guzhengStrings[best].getWorldPosition(wp);
        this.spawnBurst(wp, 0x4ae8c3);
      }
    } else if (inst === 'horn') {
      const pc = ((midi % 12) + 12) % 12;
      const mask = HORN_VALVE_MASKS[pc] || 0b001; // open notes gently highlight valve 0 if none pressed
      this.hornActiveNotes.set(midi, mask);
      this._syncHornValves();
      const burstIdx = mask & 1 ? 0 : (mask & 2 ? 1 : 2);
      const v = this.hornValves[burstIdx] || this.hornValves[0];
      if (v) {
        v.getWorldPosition(wp);
        this.spawnBurst(wp, 0xf6ca72);
      }
    } else if (inst === 'violin') {
      let vIdx = 0;
      if (midi >= 76) vIdx = 3;
      else if (midi >= 69) vIdx = 2;
      else if (midi >= 62) vIdx = 1;
      this.violinAnim[vIdx] = 1.0;
      this.violinBowDir = -this.violinBowDir;
      this.violinBowTargetX = this.violinBowDir * 0.26;
      // Realistic string-crossing bow plane angle across G, D, A, E strings
      const tiltMap = [-0.14, -0.045, 0.045, 0.14];
      this.violinBowTargetTiltZ = tiltMap[vIdx] || 0;
      this.violinIdleTimer = 2.0;
      if (this.violinStrings[vIdx]) {
        this.violinStrings[vIdx].getWorldPosition(wp);
        this.spawnBurst(wp, 0xf6ca72);
      }
    } else if (inst === 'dizi') {
      const deg = ((midi - 62) % 12 + 12) % 12;
      const mask = DIZI_HOLE_MASKS[deg] ?? 0b111000;
      let lastLit = 0;
      for (let h = 0; h < 6; h++) {
        if (mask & (1 << h)) {
          this.diziAnim[h] = 1.0;
          lastLit = h;
        }
      }
      const targetHole = this.diziHoles[lastLit] || this.diziHoles[0];
      if (targetHole) {
        targetHole.getWorldPosition(wp);
        this.spawnBurst(wp, 0x4ae8c3);
      }
    }
  }

  triggerNoteOff(inst, midi) {
    if (this.pianoKeyMeshes.has(midi)) {
      this.pianoKeyTargetRot.set(midi, 0);
      this.pianoKeyTargetEmissive.set(midi, 0);
      this.dirtyPianoKeys.add(midi);
    }
    if (inst === 'horn' && this.hornActiveNotes.has(midi)) {
      this.hornActiveNotes.delete(midi);
      this._syncHornValves();
    }
  }

  update(models, safeDt, t, smoothEnergy) {
    // Piano (dirty-key iteration + all 3 pedals)
    if (models.piano && models.piano.visible) {
      if (this.dirtyPianoKeys.size > 0) {
        const keyAlpha = 1 - Math.exp(-safeDt * 28);
        const glowAlpha = 1 - Math.exp(-safeDt * 16);
        for (const midi of this.dirtyPianoKeys) {
          const mesh = this.pianoKeyMeshes.get(midi);
          if (!mesh) { this.dirtyPianoKeys.delete(midi); continue; }
          const target = this.pianoKeyTargetRot.get(midi) || 0;
          let rotDone = false;
          if (Math.abs(target - mesh.rotation.x) > 0.0004) {
            mesh.rotation.x += (target - mesh.rotation.x) * keyAlpha;
          } else {
            mesh.rotation.x = target;
            rotDone = true;
          }
          const targetEm = this.pianoKeyTargetEmissive.get(midi) || 0;
          const curEm = this.pianoKeyCurEmissive.get(midi) || 0;
          let emDone = false;
          if (Math.abs(targetEm - curEm) > 0.004) {
            const nextEm = curEm + (targetEm - curEm) * glowAlpha;
            this.pianoKeyCurEmissive.set(midi, nextEm);
            mesh.material.emissiveIntensity = nextEm;
          } else {
            this.pianoKeyCurEmissive.set(midi, targetEm);
            mesh.material.emissiveIntensity = targetEm;
            emDone = true;
          }
          if (rotDone && emDone) this.dirtyPianoKeys.delete(midi);
        }
      }
      const pedalAlpha = 1 - Math.exp(-safeDt * 22);
      for (const p of Object.values(this.pedals)) {
        if (!p.mesh) continue;
        const baseX = p.mesh.userData.baseRotX || 0;
        p.mesh.rotation.x += ((baseX + p.target) - p.mesh.rotation.x) * pedalAlpha;
      }
    }

    if (models.harp && models.harp.visible) {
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

    if (models.guzheng && models.guzheng.visible) {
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

    if (models.horn && models.horn.visible) {
      const valveAlpha = 1 - Math.exp(-safeDt * 24);
      for (let i = 0; i < 3; i++) {
        const v = this.hornValves[i]; if (!v) continue;
        const base = v.userData.baseRotX || 0;
        v.rotation.x += ((base + this.hornValveTargetRotX[i]) - v.rotation.x) * valveAlpha;
      }
    }

    if (models.violin && models.violin.visible) {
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
        if (this.violinIdleTimer > 0) {
          this.violinIdleTimer = Math.max(0, this.violinIdleTimer - safeDt);
        } else {
          this.violinBowTargetX = 0;
          this.violinBowTargetTiltZ = 0;
        }
        const bowAlpha = 1 - Math.exp(-safeDt * 7.5);
        this.violinBowObj.position.x += ((this.violinBowBaseX + this.violinBowTargetX) - this.violinBowObj.position.x) * bowAlpha;
        this.violinBowObj.rotation.z += ((this.violinBowBaseRotZ + this.violinBowTargetTiltZ) - this.violinBowObj.rotation.z) * (1 - Math.exp(-safeDt * 11));
      }
    }

    if (models.dizi && models.dizi.visible) {
      for (let i = 0; i < 6; i++) {
        const hole = this.diziHoles[i]; if (!hole) continue;
        if (this.diziAnim[i] > 0.005) {
          this.diziAnim[i] *= Math.pow(0.08, safeDt);
          hole.material.emissiveIntensity = 0.08 + this.diziAnim[i] * 2.5;
        } else {
          hole.material.emissiveIntensity = 0.08;
        }
      }
      // Audio-reactive reed membrane micro-shimmer
      if (this.diziMembraneMesh) {
        const vib = smoothEnergy > 0.015 ? Math.sin(t * 72) * smoothEnergy * 0.045 : 0;
        this.diziMembraneMesh.scale.set(
          this.diziMembraneBaseScale.x * (1 + vib),
          this.diziMembraneBaseScale.y * (1 + Math.abs(vib) * 2.2),
          this.diziMembraneBaseScale.z * (1 + vib)
        );
        if (this.diziMembraneMesh.material?.emissive) {
          this.diziMembraneMesh.material.emissiveIntensity = 0.06 + smoothEnergy * 1.65;
        }
      }
    }
  }

  projectHotspots(inst, camera, width, height) {
    const anchors = this.hotspotAnchors[inst] || [];
    if (!anchors.length) return [];
    const results = [];
    for (const { def, obj } of anchors) {
      obj.getWorldPosition(this._tmpVec);
      const proj = this._tmpVec.clone().project(camera);
      const visible = proj.z >= -1 && proj.z <= 1;
      results.push({
        def,
        x: (proj.x * 0.5 + 0.5) * width,
        y: (-proj.y * 0.5 + 0.5) * height,
        visible
      });
    }
    return results;
  }
}
