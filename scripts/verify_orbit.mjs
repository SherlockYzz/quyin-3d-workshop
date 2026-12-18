// Test the shipped, quantized GLBs with the same decoder and front-face
// convention as the browser. Exclude fog, cutout foliage and transparent decals.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/build/three.module.min.js';
import createDraco from '../vendor/three/draco/gltf/draco_wasm_wrapper.js';

function geometryFor(api, decoder, bytes, ext) {
  const mesh = new api.Mesh();
  const coords = new api.DracoFloat32Array();
  const face = new api.DracoInt32Array();
  try {
    const status = decoder.DecodeArrayToMesh(bytes, bytes.length, mesh);
    assert(status.ok(), status.error_msg());
    const attr = decoder.GetAttributeByUniqueId(mesh, ext.attributes.POSITION);
    assert(decoder.GetAttributeFloatForAllPoints(mesh, attr, coords));
    const points = Float32Array.from({ length: coords.size() }, (_, i) => coords.GetValue(i));
    const indices = new Uint32Array(3 * mesh.num_faces());
    for (let i = 0; i < mesh.num_faces(); i++) {
      decoder.GetFaceFromMesh(mesh, i, face);
      for (let j = 0; j < 3; j++) indices[3*i+j] = face.GetValue(j);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    return geometry;
  } finally {
    for (const resource of [mesh, coords, face]) api.destroy(resource);
  }
}

function checkVenue(api, decoder, file) {
  const bytes = fs.readFileSync(file);
  const end = 20 + bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.subarray(20, end));
  const scene = new THREE.Group();
  const material = new THREE.MeshBasicMaterial();
  function visit(index, parent) {
    const node = gltf.nodes[index];
    const group = new THREE.Group();
    parent.add(group);
    if (node.matrix) group.applyMatrix4(new THREE.Matrix4().fromArray(node.matrix));
    if (node.translation) group.position.fromArray(node.translation);
    if (node.rotation) group.quaternion.fromArray(node.rotation);
    if (node.scale) group.scale.fromArray(node.scale);
    for (const child of node.children ?? []) visit(child, group);
    for (const prim of gltf.meshes[node.mesh]?.primitives ?? []) {
      if ((gltf.materials[prim.material].alphaMode ?? 'OPAQUE') !== 'OPAQUE') continue;
      const ext = prim.extensions.KHR_draco_mesh_compression;
      const view = gltf.bufferViews[ext.bufferView];
      const start = end + 8 + (view.byteOffset ?? 0);
      const data = bytes.subarray(start, start + view.byteLength);
      group.add(new THREE.Mesh(geometryFor(api, decoder, data, ext), material));
    }
  }
  for (const root of gltf.scenes[gltf.scene ?? 0].nodes) visit(root, scene);
  scene.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, .2, 0));
  for (let i = 0; i < 360; ++i) {
    const angle = i * Math.PI / 180;
    ray.ray.direction.set(Math.sin(angle), 0, -Math.cos(angle));
    const hit = ray.intersectObject(scene, true)[0];
    assert(hit && hit.distance > 4.4, file + ' horizon or clearance failure at ' + i + '°');
  }
}

export async function verifyOrbit(files) {
  const wasm = new URL('../vendor/three/draco/gltf/draco_decoder.wasm', import.meta.url);
  const api = await createDraco({ wasmBinary: fs.readFileSync(wasm) });
  const decoder = new api.Decoder();
  try {
    for (const file of files) checkVenue(api, decoder, file);
  } finally {
    api.destroy(decoder);
  }
}
