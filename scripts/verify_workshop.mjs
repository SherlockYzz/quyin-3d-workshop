/**
 * Automated Integrity & Architecture Guardrail Verification Script
 * for QuYin 3D Instrument Workshop (V07.21).
 * Run: node scripts/verify_workshop.mjs
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { verifyOrbit } from './verify_orbit.mjs';
import { verifyTimbre } from './verify_timbre.mjs';
import { verifyTranscription } from './verify_transcription.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const passes = [];

function ok(msg) { passes.push(msg); console.log(`[PASS] ${msg}`); }
function fail(msg) { failures.push(msg); console.error(`[FAIL] ${msg}`); }

function walkFiles(dir, extFilter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, extFilter));
    else if (!extFilter || extFilter(full)) out.push(full);
  }
  return out;
}

function stripJsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function toPosixRel(absPath) {
  return path.relative(ROOT, absPath).replace(/\\/g, '/');
}

// 1. JS Syntax Check + Modular Budget Check (<= 32 modules under js/)
const appJsFiles = walkFiles(path.join(ROOT, 'js'), f => /\.(m?js)$/.test(f));
const extraJsFiles = [
  ...walkFiles(path.join(ROOT, 'workers'), f => f.endsWith('.js')),
  path.join(ROOT, 'sw.js'),
  ...walkFiles(path.join(ROOT, 'scripts'), f => /\.(m?js)$/.test(f))
].filter(f => fs.existsSync(f));

const allJsFiles = [...appJsFiles, ...extraJsFiles];
let syntaxOk = 0;
for (const fp of allJsFiles) {
  try {
    execFileSync(process.execPath, ['--check', fp], { stdio: 'pipe' });
    syntaxOk++;
  } catch (err) {
    fail(`Syntax error in ${toPosixRel(fp)}: ${err.stderr?.toString()?.trim() || err.message}`);
  }
}
if (syntaxOk === allJsFiles.length) ok(`JS syntax check passed (${syntaxOk} files, js/ has ${appJsFiles.length} modules)`);
if (appJsFiles.length <= 32) ok(`Modular budget respected: js/ has ${appJsFiles.length} modules (<= 32)`);
else fail(`Over-fragmentation guardrail breached: js/ has ${appJsFiles.length} files (limit <= 32)`);

// 2. Single CSS File Guardrail
const cssFiles = walkFiles(path.join(ROOT, 'css'), f => f.endsWith('.css'));
if (cssFiles.length === 1 && toPosixRel(cssFiles[0]) === 'css/workshop.css') {
  ok('Single CSS file guardrail verified (css/workshop.css)');
} else {
  fail(`Single CSS file guardrail breached: found ${cssFiles.length} file(s): ${cssFiles.map(toPosixRel).join(', ')}`);
}

// 3. Zero External CDN Dependencies in index.html, css/, js/, sw.js
const scanTargets = [
  path.join(ROOT, 'index.html'),
  path.join(ROOT, 'sw.js'),
  ...cssFiles,
  ...appJsFiles
].filter(f => fs.existsSync(f));
const cdnHostRe = /https?:\/\/(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|cdn\.skypack\.dev|fonts\.googleapis\.com|fonts\.gstatic\.com|ajax\.googleapis\.com)/i;
const externalAssetRe = /(?:<(?:script|link|img)[^>]+(?:src|href)\s*=\s*['"]https?:\/\/|@import\s+(?:url\()?['"]https?:\/\/|\bimport\s+[^;]*from\s+['"]https?:\/\/)/i;
const cdnHits = [];
for (const fp of scanTargets) {
  const txt = fs.readFileSync(fp, 'utf8');
  if (cdnHostRe.test(txt) || externalAssetRe.test(txt)) cdnHits.push(toPosixRel(fp));
}
if (cdnHits.length === 0) ok('Zero external CDN links in index.html / css / js / sw.js');
else fail(`External CDN or remote asset reference found in: ${cdnHits.join(', ')}`);

// 4. Offline vendor/three integrity
const requiredVendor = [
  'vendor/three/build/three.module.min.js',
  'vendor/three/build/three.core.min.js',
  'vendor/three/addons/controls/OrbitControls.js',
  'vendor/three/addons/loaders/GLTFLoader.js',
  'vendor/three/addons/loaders/DRACOLoader.js',
  'vendor/three/addons/utils/BufferGeometryUtils.js',
  'vendor/three/addons/utils/SkeletonUtils.js',
  'vendor/three/draco/gltf/draco_wasm_wrapper.js',
  'vendor/three/draco/gltf/draco_decoder.wasm'
];
const missingVendor = requiredVendor.filter(rel => !fs.existsSync(path.join(ROOT, rel)));
if (missingVendor.length === 0) ok(`Offline vendor/three files complete (${requiredVendor.length} core files)`);
else fail(`Missing vendor files: ${missingVendor.join(', ')}`);

// 5. PWA manifest & Service Worker V07.21 Tiered Precache & Offline Pack Guardrail
const manifestPath = path.join(ROOT, 'manifest.webmanifest');
const swPath = path.join(ROOT, 'sw.js');
const EXPECTED_CACHE_NAME = 'quyin-workshop-v10.0-r2';
let swPrecacheEntries = new Set();
try {
  const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!mf.name || !mf.start_url || !fs.existsSync(swPath)) throw new Error('Incomplete PWA files');
  const swSrc = fs.readFileSync(swPath, 'utf8');
  const pwaSrc = fs.readFileSync(path.join(ROOT, 'js/ui/offline-pwa.js'), 'utf8');
  if (!pwaSrc.includes(`OFFLINE_CACHE_NAME = '${EXPECTED_CACHE_NAME}'`)) fail('Offline fallback and service worker cache names differ');
  const pack = runInNewContext(`${swSrc}\nOFFLINE_FULL_PACK_ASSETS`, {
    URL, self: { location: { href: 'https://example.invalid/workshop/sw.js' }, addEventListener() {} }
  });
  const packPaths = new Set(pack.map(u => u.replace(/^\.\//, '')));
  const expectedPaths = walkFiles(path.join(ROOT, 'assets'), file => /\.(?:mid|mp3|glb)$/.test(file)).map(toPosixRel);
  const missing = expectedPaths.filter(p => !packPaths.has(p));
  if (missing.length || packPaths.size !== pack.length || pack.length !== expectedPaths.length) {
    throw new Error(`Offline pack differs from shipped assets: ${pack.length}/${expectedPaths.length}; missing ${missing.join(', ')}`);
  }
  const cacheMatch = swSrc.match(/const\s+CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
  if (!cacheMatch || cacheMatch[1] !== EXPECTED_CACHE_NAME) {
    fail(`sw.js CACHE_NAME mismatch: expected '${EXPECTED_CACHE_NAME}', got '${cacheMatch ? cacheMatch[1] : 'missing'}'`);
  } else {
    ok(`sw.js CACHE_NAME verified ('${EXPECTED_CACHE_NAME}')`);
  }

  const coreMatch = swSrc.match(/const\s+CORE_SHELL_PRECACHE\s*=\s*\[([\s\S]*?)\];/);
  const precacheMatch = swSrc.match(/const\s+SHELL_PRECACHE\s*=\s*\[([\s\S]*?)\];/);
  if (!precacheMatch) {
    fail('sw.js SHELL_PRECACHE array not found');
  } else {
    const combinedSrc = `${coreMatch ? coreMatch[1] : ''}\n${precacheMatch[1]}`;
    swPrecacheEntries = new Set(
      Array.from(combinedSrc.matchAll(/['"]([^'"]+)['"]/g))
        .map(m => m[1].replace(/^\.\//, ''))
    );
    const missingJsPrecache = appJsFiles
      .map(toPosixRel)
      .filter(rel => !swPrecacheEntries.has(rel));
    const hasDefaultVenue = swPrecacheEntries.has('assets/stages/phrolova_opera.glb');
    const hasDefaultInst = swPrecacheEntries.has('assets/grand_piano.glb');
    const hasDefaultPianoSamples = [36, 48, 57, 63, 72, 84].every(m => swPrecacheEntries.has(`assets/samples/piano/${m}.mp3`));
    const hasDracoWasm = swPrecacheEntries.has('vendor/three/draco/gltf/draco_decoder.wasm')
      && swPrecacheEntries.has('vendor/three/draco/gltf/draco_wasm_wrapper.js')
      && swPrecacheEntries.has('vendor/three/addons/utils/BufferGeometryUtils.js')
      && swPrecacheEntries.has('vendor/three/addons/utils/SkeletonUtils.js')
      && swPrecacheEntries.has('assets/icons/icon-192.png')
      && swPrecacheEntries.has('assets/icons/icon-512.png');
    const hasIcons = fs.existsSync(path.join(ROOT, 'assets', 'icons', 'icon-192.png'))
      && fs.existsSync(path.join(ROOT, 'assets', 'icons', 'icon-512.png'));
    const hasLegacyDracoJs = swPrecacheEntries.has('vendor/three/draco/gltf/draco_decoder.js');
    const hasOfflinePackHandlers = swSrc.includes('CACHE_ALL_ASSETS')
      && swSrc.includes('GET_CACHE_STATUS')
      && swSrc.includes('OFFLINE_BUILTIN_MIDIS')
      && swSrc.includes('event.waitUntil(netFetch');
    const bloatedEntries = [...swPrecacheEntries].filter(rel =>
      (rel.startsWith('assets/stages/') && rel !== 'assets/stages/phrolova_opera.glb') ||
      (rel.startsWith('assets/') && rel.endsWith('.glb') && !rel.startsWith('assets/stages/') && rel !== 'assets/grand_piano.glb') ||
      rel.endsWith('.mid') ||
      rel.startsWith('vendor/basic-pitch/') || rel.startsWith('vendor/vocals/') || rel.startsWith('vendor/score/')
    );
    if (missingJsPrecache.length === 0 && hasDefaultVenue && hasDefaultInst && hasDefaultPianoSamples && hasDracoWasm && hasIcons && !hasLegacyDracoJs && hasOfflinePackHandlers && bloatedEntries.length === 0) {
      ok(`sw.js tiered SHELL_PRECACHE (all ${appJsFiles.length} js/ modules + Three addons + PWA PNG icons + Draco WASM + default venue, piano & 6 core samples, AI weights lazy) & ${pack.length}-asset offline pack verified (${mf.short_name || mf.name})`);
    } else {
      if (missingJsPrecache.length) fail(`sw.js SHELL_PRECACHE missing js/ module(s): ${missingJsPrecache.join(', ')}`);
      if (!hasDefaultVenue) fail('sw.js SHELL_PRECACHE missing default venue assets/stages/phrolova_opera.glb');
      if (!hasDefaultInst) fail('sw.js SHELL_PRECACHE missing default instrument assets/grand_piano.glb');
      if (!hasDefaultPianoSamples) fail('sw.js SHELL_PRECACHE missing default piano 6 core samples');
      if (!hasDracoWasm) fail('sw.js SHELL_PRECACHE missing Draco WASM, Three addons, or PWA PNG icons');
      if (!hasIcons) fail('Missing raster PWA icons assets/icons/icon-192.png or icon-512.png');
      if (hasLegacyDracoJs) fail('sw.js SHELL_PRECACHE must NOT precache 512 KB draco_decoder.js fallback');
      if (!hasOfflinePackHandlers) fail('sw.js missing CACHE_ALL_ASSETS / OFFLINE_BUILTIN_MIDIS / waitUntil SWR');
      if (bloatedEntries.length) fail(`sw.js SHELL_PRECACHE violates tiered lazy-load budget: ${bloatedEntries.join(', ')}`);
    }
  }
} catch (err) {
  fail(`PWA check failed: ${err.message}`);
}

// 6. 8 Instrument 3D GLB models exist & respect Draco+WebP size guardrail
const expectedGlbs = [
  { rel: 'assets/grand_piano.glb', maxKb: 350 },
  { rel: 'assets/harp_lyre.glb', maxKb: 220 },
  { rel: 'assets/guitar.glb', maxKb: 220 },
  { rel: 'assets/guzheng.glb', maxKb: 240 },
  { rel: 'assets/violin.glb', maxKb: 220 },
  { rel: 'assets/dizi.glb', maxKb: 220 },
  { rel: 'assets/french_horn.glb', maxKb: 220 },
  { rel: 'assets/drum_kit.glb', maxKb: 220 }
];
let totalGlbBytes = 0;
let glbOk = true;
for (const { rel, maxKb } of expectedGlbs) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) { fail(`Missing GLB model: ${rel}`); glbOk = false; continue; }
  const sz = fs.statSync(full).size;
  totalGlbBytes += sz;
  if (sz > maxKb * 1024) {
    fail(`GLB exceeds ${maxKb} KB guardrail: ${rel} = ${(sz / 1024).toFixed(1)} KB`);
    glbOk = false;
  }
}
if (totalGlbBytes > 1350 * 1024) { fail(`Total GLB size exceeds 1350 KB budget: ${(totalGlbBytes / 1024).toFixed(1)} KB`); glbOk = false; }
if (glbOk) ok(`All 8 instrument GLB models verified (total ${(totalGlbBytes / 1024).toFixed(1)} KB <= 1350 KB)`);

// 6b. 6 Poetic Concert Hall Venue GLBs & Legacy Removal Guardrail
const expectedStageGlbs = [
  'assets/stages/phrolova_opera.glb',
  'assets/stages/moonlit_sakura.glb',
  'assets/stages/mirror_lake.glb',
  'assets/stages/qinglv_pavilion.glb',
  'assets/stages/spring_sakura.glb',
  'assets/stages/baroque_library.glb'
];
const removedLegacyStages = [
  'assets/stages/moonlit_cathedral.glb',
  'assets/stages/sunset_amphitheater.glb'
];
const venueNodes = {
  phrolova_opera: ['ChandelierRing', 'OperaPipeOrgan', 'OrganGlow', 'OperaRoseGlass', 'RosePanes'],
  moonlit_sakura: ['SakuraStoneLanterns', 'SakuraWaterfall', 'TempleHills'],
  mirror_lake: ['LakeRipples', 'LotusCores', 'LotusLanterns', 'LakeMountains'],
  qinglv_pavilion: ['PalaceLanterns', 'JadeMountains', 'PavilionEmeraldBamboo'],
  spring_sakura: ['SpringLanterns', 'SpringPastelHills'],
  baroque_library: ['LibrarySconces', 'ClerestoryWindows', 'LibraryAntiqueBooks']
};
let totalStageGlbBytes = 0, stageTris = 0, stagePrimitives = 0;
let stageGlbOk = true;
for (const rel of expectedStageGlbs) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) { fail(`Missing stage venue GLB: ${rel}`); stageGlbOk = false; continue; }
  const sz = fs.statSync(full).size;
  totalStageGlbBytes += sz;
  const glb = readGlbJson(full);
  const nodes = new Set(glb.nodes.map(n => n.name));
  for (const name of venueNodes[path.basename(rel, '.glb')]) {
    if (!nodes.has(name)) { fail(`${rel}: missing venue node ${name}`); stageGlbOk = false; }
  }
  for (const mesh of glb.meshes) for (const prim of mesh.primitives) {
    stagePrimitives++;
    stageTris += glb.accessors[prim.indices ?? prim.attributes.POSITION].count / 3;
    if (!prim.extensions?.KHR_draco_mesh_compression || (prim.mode ?? 4) !== 4) {
      fail(`${rel}: expected Draco-compressed triangles`);
      stageGlbOk = false;
    }
  }
  if (sz > 180 * 1024) {
    fail(`Stage venue GLB exceeds 180 KB guardrail: ${rel} = ${(sz / 1024).toFixed(1)} KB`);
    stageGlbOk = false;
  }
}
for (const oldRel of removedLegacyStages) {
  if (fs.existsSync(path.join(ROOT, oldRel))) {
    fail(`Obsolete legacy venue GLB must be deleted: ${oldRel}`);
    stageGlbOk = false;
  }
}
if (totalStageGlbBytes > 800 * 1024) {
  fail(`Total stage venue GLB size exceeds 800 KB budget: ${(totalStageGlbBytes / 1024).toFixed(1)} KB`);
  stageGlbOk = false;
}
if (stageTris > 120000 || stagePrimitives > 60) {
  fail(`Venue geometry exceeds budget: ${stageTris}/120000 triangles, ${stagePrimitives}/60 primitives`);
  stageGlbOk = false;
}
if (stageGlbOk) {
  ok(`6 venue GLBs: named nodes, Draco, ${stageTris} triangles, ${stagePrimitives} primitives, ${(totalStageGlbBytes / 1024).toFixed(1)} KB <= 800 KB`);
}

if (stageGlbOk) {
  try {
    await verifyOrbit(expectedStageGlbs.map(rel => path.join(ROOT, rel)));
    ok('360° horizon and radial clearance checked on all six decoded venues');
  } catch (error) {
    fail(error.message);
  }
}

// 6c. V07.21 3D PBR Normal + ORM + Backface Culling Guardrail across all 14 GLBs
function readGlbJson(fullPath) {
  const buf = fs.readFileSync(fullPath);
  const jlen = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + jlen).toString('utf8'));
}
const pbrIssues = [];
for (const { rel } of expectedGlbs) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const g = readGlbJson(full);
  const mats = g.materials || [];
  const ds = mats.filter(m => m.doubleSided).length;
  const nm = mats.filter(m => m.normalTexture).length;
  const orm = mats.filter(m => m.occlusionTexture && m.pbrMetallicRoughness?.metallicRoughnessTexture).length;
  if (JSON.stringify(g).includes('"texCoord":-1')) pbrIssues.push(`${rel}: invalid texCoord -1`);
  if (ds > 0) pbrIssues.push(`${rel}: doubleSided=${ds} (expected 0)`);
  if (nm < 2) pbrIssues.push(`${rel}: normalMaps=${nm} (< 2)`);
  if (orm < 2) pbrIssues.push(`${rel}: ormMaps=${orm} (< 2)`);
}
for (const rel of expectedStageGlbs) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const g = readGlbJson(full);
  const mats = g.materials || [];
  const nm = mats.filter(m => m.normalTexture).length;
  const ds = mats.filter(m => m.doubleSided).length;
  if (JSON.stringify(g).includes('"texCoord":-1')) pbrIssues.push(`${rel}: invalid texCoord -1`);
  if (nm < 1) pbrIssues.push(`${rel}: normalMaps=${nm} (< 1)`);
  if ((rel.includes('phrolova_opera') || rel.includes('baroque_library')) && ds > 0) {
    pbrIssues.push(`${rel}: solid hall doubleSided=${ds} (expected 0)`);
  }
}
if (fs.existsSync(path.join(ROOT, 'assets', 'textures'))) {
  pbrIssues.push('Dead build-time assets/textures/ folder must be removed');
}
if (pbrIssues.length === 0) {
  ok('V07.21 3D PBR Normal + ORM + Backface Culling + zero dead assets/textures verified across all 14 GLBs');
} else {
  fail(`V07.21 3D PBR guardrail failed: ${pbrIssues.join('; ')}`);
}

// 7. Check every root, dynamics layer, piano resonance and mechanical sample.
const { PIANO_88_MIDIS, PIANO_RESONANCE_MIDIS, PIANO_MECH_NAMES } = await import('../js/constants.js');
const lowExt36 = [36,39,42,45,48,51,54,57,60,63,66,69,72,75,78,81,84];
const guitarExt40 = [40,43,46,49,52,55,58,61,64,67,70,73,76,79,82,85,88];
const drumsKit11 = [36,37,38,42,45,46,47,49,50,51,57];
const expectedSamples = {
  piano: PIANO_88_MIDIS,
  'piano/pp': PIANO_88_MIDIS,
  'piano/ff': PIANO_88_MIDIS,
  'piano/rel': PIANO_RESONANCE_MIDIS,
  'piano/mech': PIANO_MECH_NAMES,
  harp: lowExt36,
  guitar: guitarExt40,
  'guitar/pp': guitarExt40,
  guzheng: lowExt36,
  violin: [48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96],
  dizi: [48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96],
  horn: lowExt36,
  'drums/pp': drumsKit11,
  'drums/rr': drumsKit11,
  drums: drumsKit11
};
let sampleCount = 0;
let diziBytes = 0;
let sampleOk = true;
for (const [inst, midis] of Object.entries(expectedSamples)) {
  for (const m of midis) {
    const full = path.join(ROOT, 'assets', 'samples', inst, `${m}.mp3`);
    if (!fs.existsSync(full) || fs.statSync(full).size < 1024) {
      fail(`Missing or empty sample: assets/samples/${inst}/${m}.mp3`);
      sampleOk = false;
    } else {
      sampleCount++;
      if (inst === 'dizi') diziBytes += fs.statSync(full).size;
    }
  }
}
try {
  verifyTimbre();
  ok('Sample calibration, slurs, touch dynamics, pedals, piano warmup and cache limits, drum isolation and stereo loops at 44.1/48 kHz');
} catch (error) {
  fail(error.stack);
}
if (diziBytes > 900 * 1024) { fail(`Dizi sample bank exceeds 900 KB budget: ${(diziBytes / 1024).toFixed(1)} KB`); sampleOk = false; }
if (sampleOk) ok(`All ${sampleCount} required studio samples present (dizi = ${(diziBytes / 1024).toFixed(1)} KB)`);

try {
  await verifyTranscription();
  ok('Melody continuity, rests, quick repeats, instrumental gaps, original/backing separation and MIDI track isolation');
} catch (error) {
  fail(error.stack);
}

// 8. Authentic Repertoire, Built-in SMF MIDI & SW Precache Guardrail
try {
  const repUrl = pathToFileURL(path.join(ROOT, 'js', 'midi', 'repertoire.js')).href;
  const defsUrl = pathToFileURL(path.join(ROOT, 'js', 'instruments', 'defs.js')).href;
  const { BUILTIN_MIDIS } = await import(repUrl);
  const { BUILTIN_INSTRUMENT_DEFS } = await import(defsUrl);

  const instById = new Map(BUILTIN_INSTRUMENT_DEFS.map(d => [d.id, d]));
  const midiRels = [];
  const labelErrors = [];
  const coverage = new Map(BUILTIN_INSTRUMENT_DEFS.map(d => [d.id, 0]));

  for (const [key, item] of Object.entries(BUILTIN_MIDIS)) {
    const def = instById.get(item.inst);
    if (!def) {
      labelErrors.push(`${key}: unknown inst '${item.inst}'`);
      continue;
    }
    coverage.set(item.inst, (coverage.get(item.inst) || 0) + 1);
    if (!/^《[^》]+》\S/.test(item.title || '') || /Animenz|原版|江南竹韵|古筝原谱|国风旋律/i.test(item.title || '')) {
      labelErrors.push(`${key}: invalid title '${item.title}'`);
    }
    if (item.tag !== def.label) {
      labelErrors.push(`${key}: tag '${item.tag}' !== instrument label '${def.label}'`);
    }
    if (item.url) {
      midiRels.push(item.url.replace(/^\.\//, ''));
    } else if (typeof item.customFn !== 'function') {
      labelErrors.push(`${key}: missing url and customFn`);
    }
  }

  let midiOk = true;
  for (const rel of midiRels) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full) || fs.readFileSync(full).subarray(0, 4).toString('ascii') !== 'MThd') {
      fail(`Missing or invalid SMF MIDI file: ${rel}`);
      midiOk = false;
    }
  }
  const diskMidis = walkFiles(path.join(ROOT, 'assets', 'midi'), f => f.endsWith('.mid')).map(toPosixRel);
  const orphanMidis = diskMidis.filter(rel => !midiRels.includes(rel));
  if (orphanMidis.length > 0) {
    fail(`Unreferenced orphan MIDI file(s) in assets/midi/: ${orphanMidis.join(', ')}`);
    midiOk = false;
  }
  if (midiOk) ok(`All ${midiRels.length} built-in SMF MIDI files valid and referenced in repertoire.js`);

  // 8b. Bocchi the Rock! & K-ON! Les Paul Guitar MIDI Cleanliness Guardrail
  const smfUrl = pathToFileURL(path.join(ROOT, 'js', 'midi', 'smf-parser.js')).href;
  const { parseMidiFile } = await import(smfUrl);
  const guitarKeys = Object.entries(BUILTIN_MIDIS)
    .filter(([, item]) => item.inst === 'guitar' && item.url)
    .map(([k]) => k);
  const guitarMidiIssues = [];
  if (guitarKeys.length !== 6) {
    guitarMidiIssues.push(`expected 6 guitar .mid pieces, got ${guitarKeys.length}`);
  }
  if (fs.existsSync(path.join(ROOT, 'assets', 'midi', 'dont_say_lazy.mid'))) {
    guitarMidiIssues.push('obsolete dont_say_lazy.mid stub still on disk');
  }
  for (const key of guitarKeys) {
    const item = BUILTIN_MIDIS[key];
    const rel = item.url.replace(/^\.\//, '');
    const buf = fs.readFileSync(path.join(ROOT, rel));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const parsed = parseMidiFile(ab);
    const notes = parsed.notes || [];
    if (notes.length < 400) {
      guitarMidiIssues.push(`${key}: too few notes (${notes.length})`);
      continue;
    }
    let minM = 127, maxM = 0;
    const lead = notes.filter(n => n.trackIndex === parsed.tracks[0]?.index);
    if (!lead.length || parsed.tracks[0]?.name !== 'Lead Guitar' || parsed.tracks[1]?.name !== 'Rhythm Guitar') {
      guitarMidiIssues.push(`${key}: missing lead/rhythm pairing`);
    }
    if (parsed.meta.keySig !== item.keySig) guitarMidiIssues.push(`${key}: MIDI and score keys differ`);
    // These six solo arrangements have no overlapping lead notes or register
    // changes wider than an octave. Interleaved bass notes used to pass maxPoly.
    for (let i = 1; i < lead.length; i++) {
      const prev = lead[i - 1], cur = lead[i];
      if (prev.endMs > cur.startMs || Math.abs(cur.midi - prev.midi) > 12) {
        guitarMidiIssues.push(`${key}: check lead ${prev.midi} -> ${cur.midi} at ${Math.round(cur.startMs)}ms`);
        break;
      }
    }
    for (const n of notes) {
      if (n.midi < minM) minM = n.midi;
      if (n.midi > maxM) maxM = n.midi;
    }
    const activeMidi = new Map();
    let maxPoly = 0;
    for (const ev of (parsed.events || [])) {
      if (ev.type === 'on') {
        const k = `${ev.trackIndex ?? ev.track ?? 0}:${ev.note}`;
        activeMidi.set(k, (activeMidi.get(k) || 0) + 1);
        let total = 0;
        for (const c of activeMidi.values()) total += c;
        if (total > maxPoly) maxPoly = total;
      } else if (ev.type === 'off') {
        const k = `${ev.trackIndex ?? ev.track ?? 0}:${ev.note}`;
        const prev = activeMidi.get(k) || 0;
        if (prev <= 1) activeMidi.delete(k);
        else activeMidi.set(k, prev - 1);
      }
    }
    const bpm = Math.round(parsed.meta?.bpm || 0);
    if (minM < 40 || maxM > 88) guitarMidiIssues.push(`${key}: pitch ${minM}..${maxM} outside Les Paul 40..88`);
    if (maxPoly > 3) guitarMidiIssues.push(`${key}: polyphony ${maxPoly} > 3`);
    if (bpm < 100) guitarMidiIssues.push(`${key}: half-speed BPM ${bpm} < 100`);
    const pedalCount = (parsed.events || []).filter(e => e.type === 'sustain').length;
    if (pedalCount > 0) guitarMidiIssues.push(`${key}: unexpected CC64 pedal events (${pedalCount})`);
  }
  if (guitarMidiIssues.length === 0) {
    ok(`All ${guitarKeys.length} Bocchi/K-ON! guitar MIDIs verified clean (range 40..88, poly <= 3, BPM >= 100, 0 CC64 smear)`);
  } else {
    fail(`Guitar anime MIDI cleanliness failed: ${guitarMidiIssues.join('; ')}`);
  }

  const expectedOrder = ['piano', 'harp', 'violin', 'dizi', 'guitar', 'guzheng', 'horn', 'drums'];
  const actualOrder = BUILTIN_INSTRUMENT_DEFS.map(d => d.id);
  if (JSON.stringify(actualOrder) === JSON.stringify(expectedOrder)) {
    ok(`Instrument bar ordering verified: ${actualOrder.join(' -> ')}`);
  } else {
    fail(`Instrument bar order mismatch: expected [${expectedOrder.join(', ')}], got [${actualOrder.join(', ')}]`);
  }

  const missingDefaults = BUILTIN_INSTRUMENT_DEFS
    .filter(d => !BUILTIN_MIDIS[d.defaultPiece])
    .map(d => `${d.id}->${d.defaultPiece}`);
  const emptyInsts = [...coverage.entries()].filter(([, cnt]) => cnt < 1).map(([id]) => id);
  if (labelErrors.length === 0 && missingDefaults.length === 0 && emptyInsts.length === 0) {
    ok(`Repertoire labels, instrument-only tags & defaultPiece links verified (${Object.keys(BUILTIN_MIDIS).length} pieces across ${coverage.size} instruments)`);
  } else {
    if (labelErrors.length) fail(`Repertoire label/tag error(s): ${labelErrors.join('; ')}`);
    if (missingDefaults.length) fail(`Broken instrument defaultPiece(s): ${missingDefaults.join(', ')}`);
    if (emptyInsts.length) fail(`Instrument(s) with zero pieces: ${emptyInsts.join(', ')}`);
  }
} catch (err) {
  fail(`Repertoire/MIDI check failed: ${err.message}`);
}

// 9. Stage 3D Orientation Guardrail (No legacy rotation.y = Math.PI mirroring for piano/guzheng)
const stageJsFiles = walkFiles(path.join(ROOT, 'js', 'stage'), f => /\.(m?js)$/.test(f));
const mirrorHits = [];
const legacyMirrorRe = /\.rotation\.y\s*=\s*[-+]?Math\.PI\b(?!\s*[*\/])/;
for (const fp of stageJsFiles) {
  const code = stripJsComments(fs.readFileSync(fp, 'utf8'));
  if (legacyMirrorRe.test(code)) mirrorHits.push(toPosixRel(fp));
}
if (mirrorHits.length === 0) {
  ok('No legacy rotation.y = Math.PI mirroring found in js/stage/');
} else {
  fail(`Legacy rotation.y = Math.PI mirroring still present in: ${mirrorHits.join(', ')}`);
}

// 10. Authentic Dizi Fingering & Instrument Definitions Runtime Guardrail
try {
  const defsUrl = pathToFileURL(path.join(ROOT, 'js', 'instruments', 'defs.js')).href;
  const defs = await import(defsUrl);

  const masks = defs.DIZI_HOLE_MASKS;
  if (!Array.isArray(masks) || masks.length < 12) {
    fail('DIZI_HOLE_MASKS missing or incomplete in js/instruments/defs.js');
  } else {
    const solOk = masks[0] === 0b111111;
    const doOk = masks[5] === 0b111000;
    const dotsOk = typeof defs.formatDiziMaskDots === 'function'
      && defs.formatDiziMaskDots(masks[0]) === '●●●●●●'
      && defs.formatDiziMaskDots(masks[5]) === '●●●○○○';
    if (solOk && doOk && dotsOk) {
      ok('DIZI_HOLE_MASKS verified: [0]=0b111111 (G/Sol ●●●●●●), [5]=0b111000 (C/Do ●●●○○○)');
    } else {
      fail(`DIZI_HOLE_MASKS regression: [0]=0b${(masks[0] ?? 0).toString(2)} (expected 111111), [5]=0b${(masks[5] ?? 0).toString(2)} (expected 111000)`);
    }
  }

  // Verify piano/guzheng/guitar rigConfig does not mirror rotationY by Math.PI
  const instList = defs.BUILTIN_INSTRUMENT_DEFS || [];
  const mirroredDef = instList.filter(d =>
    (d.id === 'piano' || d.id === 'guzheng' || d.id === 'guitar') &&
    d.rigConfig &&
    Math.abs(Math.abs(Number(d.rigConfig.rotationY || 0)) - Math.PI) < 0.01
  );
  if (mirroredDef.length === 0) {
    ok('Instrument defs piano/guzheng/guitar orientation verified (un-mirrored)');
  } else {
    fail(`Instrument defs still mirror rotationY=Math.PI for: ${mirroredDef.map(d => d.id).join(', ')}`);
  }

  // Verify French Horn open harmonics (C=0, F=5, A=9) are 0b000
  const hornMasks = defs.HORN_VALVE_MASKS;
  if (Array.isArray(hornMasks) && hornMasks[0] === 0 && hornMasks[5] === 0 && hornMasks[9] === 0) {
    ok('HORN_VALVE_MASKS verified: open harmonics C/F/A === 0b000');
  } else {
    fail('HORN_VALVE_MASKS open harmonics (C/F/A) verification failed');
  }

  // Verify pure recorded timbre (zero breathChiff/synthetic puff noise) & monophonic wind/brass physics
  const engineCode = stripJsComments(fs.readFileSync(path.join(ROOT, 'js', 'audio', 'audio-engine.js'), 'utf8'));
  const defsCode = stripJsComments(fs.readFileSync(path.join(ROOT, 'js', 'instruments', 'defs.js'), 'utf8'));
  const hasChiffCode = /\b(?:breathChiff|getDiziChiffBuffer|diziNoiseBuf)\b/.test(engineCode)
    || /\bbreathChiff\b/.test(defsCode);
  const diziDef = instList.find(d => d.id === 'dizi');
  const hornDef = instList.find(d => d.id === 'horn');
  const violinDef = instList.find(d => d.id === 'violin');
  if (!hasChiffCode && diziDef?.acoustics?.monophonic === true && hornDef?.acoustics?.monophonic === true && violinDef?.acoustics?.maxPolyphony === 2) {
    ok('Pure recorded timbre (zero breathChiff noise) & monophonic Dizi/Horn + 2-voice Violin cap verified');
  } else {
    fail(`Audio purity/monophonic check failed: hasChiff=${hasChiffCode}, diziMono=${diziDef?.acoustics?.monophonic}, hornMono=${hornDef?.acoustics?.monophonic}, violinMaxPoly=${violinDef?.acoustics?.maxPolyphony}`);
  }

  // Verify Studio FlameStudios Gibson Les Paul samples, 100% linear zero-IMD cabBus & 6-string physics
  const guitarDef = instList.find(d => d.id === 'guitar');
  const dlSrc = fs.readFileSync(path.join(ROOT, 'download_samples.py'), 'utf8');
  const gAc = guitarDef?.acoustics || {};
  const guitarBusBodyMatch = engineCode.match(/_initGuitarAmpBus\s*\(\)\s*\{([\s\S]*?)\n\s*\}/);
  const guitarBusBody = guitarBusBodyMatch ? guitarBusBodyMatch[1] : '';
  const hasLinearCabBus = !!guitarBusBody && !/createWaveShaper/.test(guitarBusBody);
  const usesFlameStudios = dlSrc.includes('FLAMESTUDIOS_LESPAUL_SF3_URL')
    && dlSrc.includes('build_lespaul_guitar_samples')
    && !dlSrc.includes('overdriven_guitar-mp3');
  const guitarAudioOk = usesFlameStudios
    && gAc.ignoreSustain === true
    && typeof gAc.maxPolyphony === 'number' && gAc.maxPolyphony <= 4
    && gAc.minPlayableMidi === 40 && gAc.maxPlayableMidi <= 88
    && gAc.cabBus?.linearOnly === true
    && hasLinearCabBus;
  if (guitarAudioOk) {
    ok('Studio FlameStudios Gibson Les Paul samples, 100% linear zero-IMD cabBus & 6-string physics verified');
  } else {
    fail(`Les Paul guitar tone guardrail failed: flameStudios=${usesFlameStudios}, ignoreSustain=${gAc.ignoreSustain}, maxPoly=${gAc.maxPolyphony}, linearCabBus=${gAc.cabBus?.linearOnly === true && hasLinearCabBus}`);
  }

  // Verify v4.0/v4.1 additions: Unified Multi-Mic Virtuosity Drum Kit, Bridge Les Paul, Jianpu low-octave chords, Auto-Arranger & fast 5-6 anchor core samples
  const drumsDef = instList.find(d => d.id === 'drums');
  const { parseJianpuText, JIANPU_PRESETS } = await import(pathToFileURL(path.join(ROOT, 'js', 'midi', 'jianpu-parser.js')).href);
  const { staffToJianpu, recognizeJianpuPixels } = await import('../workers/score.js');
  const staffModel = fs.readFileSync(path.join(ROOT,'vendor/score/omr-line.fp32.onnx'));
  const digitModel = fs.readFileSync(path.join(ROOT,'vendor/score/digits.bin'));
  const weights = new Float32Array(digitModel.buffer,digitModel.byteOffset,digitModel.byteLength/4);
  const note = (step,octave,alter,divisions,tie=null) =>
    ({kind:'note', pitch:{step,octave,alter}, confidence:1, duration:{divisions}, tie});
  const score = staffToJianpu([[note('C',4,0,24),note('F',4,1,48,'start'),{kind:'barline'}],
    [note('F',4,1,24,'stop'),{kind:'rest',confidence:1,duration:{divisions:48}},note('B',3,-1,16)]]);
  const scoreMidi = parseJianpuText(score.text,{bpm:120});
  const blank = {data:new Uint8Array(120*40*4).fill(255),width:120,height:40};
  let rejected = false;
  try { recognizeJianpuPixels(blank,weights); } catch (err) { rejected = err.message.includes('数字音符'); }
  if (!rejected || score.warnings.length || scoreMidi.spans.map(n=>n.midi).join() !== '60,66,58'
      || Math.abs(scoreMidi.spans[2].startMs-1500)>.1 || parseJianpuText('1 ] 2 ) 3').noteCount!==3
      || createHash('sha256').update(staffModel).digest('hex') !== 'fc4c1e3af94076c1bab621cca0e88f0b8357ac88a36d2831025864e518a54850')
    throw new Error('Score model, pitch, tie, rest or image rejection failed');
  ok('Image score weights, empty-image rejection, staff pitches, ties and rests verified');
  const { ARRANGER_STYLES } = await import(pathToFileURL(path.join(ROOT, 'js', 'audio', 'arranger.js')).href);
  const jpTest = parseJianpuText('1 2 3 5 | [1, 5, 1 3 5] 1\'/ 2\'/ - |', { keySig: 'C', bpm: 100 });
  const lowOctOk = jpTest.events.some(e => e.type === 'on' && e.note === 48) && jpTest.events.some(e => e.type === 'on' && e.note === 55);
  const fastCoreOk = instList.every(d => Array.isArray(d.samples?.core) && d.samples.core.length >= 5 && d.samples.core.length <= 6);
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'workshop.css'), 'utf8');
  const uxV41Ok = htmlSrc.includes('id="volumePopover"')
    && htmlSrc.includes('id="btnTopVolume"')
    && htmlSrc.includes('id="btnPrevPiece"')
    && htmlSrc.includes('id="btnNextPiece"')
    && htmlSrc.includes('id="btnPlayMode"')
    && cssSrc.includes('.drawer-pane > *')
    && cssSrc.includes('min-block-size: 168px');
  const usesVirtuosityDrums = dlSrc.includes('VIRTUOSITY_DRUMS_BASE') && dlSrc.includes('build_virtuosity_drum_samples');
  const usesBridgeLesPaul = dlSrc.includes('Bridge%20Pickup%20Direct%20In');
  if (drumsDef?.acoustics?.isPercussion && drumsDef?.rigConfig?.type === 'percussionKit' && usesVirtuosityDrums && usesBridgeLesPaul && jpTest.noteCount >= 10 && lowOctOk && fastCoreOk && uxV41Ok && JIANPU_PRESETS.length >= 3 && ARRANGER_STYLES.length === 5) {
    ok(`v4.1 Virtuosity Drums + Bridge Les Paul + Fast 5-6 Core Anchors + Low-Octave Jianpu Chords + Top-Bar Volume & Prev/Next UX verified`);
  } else {
    fail(`v4.1 feature integrity check failed: drums=${usesVirtuosityDrums}, bridgeLesPaul=${usesBridgeLesPaul}, lowOct=${lowOctOk}, fastCore=${fastCoreOk}, uxV41=${uxV41Ok}`);
  }

  // Verify v4.2.0 additions: Preloads, Draco WASM-only, Chromatic Black+White Keys, Space Play/Pause, Tour Exit UI, Offline Pack UI & Anti-Glitch Ensemble Audio Ceiling
  const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
  const stage3dSrc = fs.readFileSync(path.join(ROOT, 'js', 'stage', 'stage-3d.js'), 'utf8');
  const constMod = await import(pathToFileURL(path.join(ROOT, 'js', 'constants.js')).href);
  const preloadsOk = appSrc.includes('getInstrument(BOOT_INST).modelUrl')
    && appSrc.includes('VENUE_SPECS[BOOT_THEME].glbUrl')
    && appSrc.includes("hint.rel = 'preload'")
    && stage3dSrc.includes('this.dracoLoader.preload()')
    && stage3dSrc.indexOf('this.dracoLoader.preload()') < stage3dSrc.indexOf('new THREE.WebGLRenderer')
    && stage3dSrc.includes('draco_wasm_wrapper.js');
  const dracoWasmOnlyOk = stage3dSrc.includes('draco_decoder.wasm')
    && stage3dSrc.includes('prefetchInstrument')
    && stage3dSrc.includes('prefetchVenue');
  const chromaticMap = constMod.CODE_TO_CHROMATIC_MIDI || {};
  const chromaticOk = chromaticMap.Digit2 === 61 && chromaticMap.Digit0 === 75
    && chromaticMap.KeyS === 49 && chromaticMap.KeyJ === 58
    && chromaticMap.KeyQ === 60 && chromaticMap.KeyP === 76
    && chromaticMap.KeyZ === 48 && chromaticMap.KeyM === 59
    && htmlSrc.includes('id="btnKbdLayout"');
  const inputBindingsPath = path.join(ROOT, 'js', 'ui', 'input-bindings.js');
  const shortcutsSrc = fs.existsSync(inputBindingsPath)
    ? `${appSrc}\n${fs.readFileSync(inputBindingsPath, 'utf8')}`
    : appSrc;
  const shortcutsTourOk = /e\.code === 'Space'[\s\S]{0,120}togglePlayPauseOrDefaultDemo/.test(shortcutsSrc)
    && shortcutsSrc.includes("e.code === 'Backquote'")
    && shortcutsSrc.includes("e.code === 'Backslash'")
    && htmlSrc.includes('id="tourExitBar"')
    && htmlSrc.includes('id="btnExitTourBar"')
    && htmlSrc.includes('id="btnCloseTourCard"')
    && htmlSrc.includes('id="btnExitTourFromCard"')
    && htmlSrc.includes('id="btnOfflineCacheAll"');
  const ensembleDspOk = engineCode.includes('maxGlobalVoices')
    && engineCode.includes('instBuses')
    && engineCode.includes('cleanupNodes')
    && instList.find(d => d.id === 'harp')?.acoustics?.crossDampMaxRing > 0;
  if (preloadsOk && dracoWasmOnlyOk && chromaticOk && shortcutsTourOk && ensembleDspOk) {
    ok('v4.2.0 preloads + Draco WASM-only + Chromatic black/white keys + Space play/pause + Tour exit bar + Offline precache UI + Ensemble anti-glitch DSP verified');
  } else {
    fail(`v4.2.0 integrity check failed: preloads=${preloadsOk}, dracoWasmOnly=${dracoWasmOnlyOk}, chromatic=${chromaticOk}, shortcutsTour=${shortcutsTourOk}, ensembleDsp=${ensembleDspOk}`);
  }

  // Verify V07.21 additions: Dual-Mode MP3/WAV AI Transcription, IndexedDB User MIDI Store, Basic Pitch offline weights, Jianpu rest-extension fix, 21-MIDI round-trip parse, 88-key pool & clean download_samples.py
  const requiredAiVendor = [
    'vendor/basic-pitch/nmp.onnx',
    'vendor/basic-pitch/tf.es2017.min.js',
    'vendor/basic-pitch/model/model.json',
    'vendor/basic-pitch/model/group1-shard1of1.bin',
    'vendor/basic-pitch/LICENSE.txt'
  ];
  const missingAiVendor = requiredAiVendor.filter(rel => !fs.existsSync(path.join(ROOT, rel)));
  const vocals = path.join(ROOT, 'vendor', 'vocals');
  for (const file of ['ort.webgpu.bundle.min.mjs','ort-wasm-simd-threaded.jsep.mjs',
                      'ort-wasm-simd-threaded.jsep.wasm','pffft.mjs','Kim_Vocal_2.onnx']) {
    if (!fs.existsSync(path.join(vocals,file))) throw new Error('Missing '+file);
  }
  const digest = createHash('sha256').update(fs.readFileSync(path.join(vocals,'Kim_Vocal_2.onnx'))).digest('hex');
  if (digest !== 'ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b') throw new Error('Wrong Kim Vocal 2 weights');
  ok('Kim Vocal 2 weights, WebGPU/WASM and PFFFT assets verified');
  const singingWeights = {
    bd2dur: '6672d56b00f27a20e9bfaa92801c15e394bb520e49031d3ed2515b0a6cf27402',
    encoder: 'a6868a702d9c88ccc06b19e54f49d88b7f8cba4a68517f20806bd81ef6f94e06',
    estimator: 'a84738b2504472a1f22773cc6b0eccad1353a8f36229ad490b8fea85388bb5e1',
    segmenter: '7724db4ba59a388fff5aba2f08f0ac025d4ca59caef80e7f474053a1455c88e5'
  };
  for (const [name, expected] of Object.entries(singingWeights)) {
    const file = path.join(ROOT, 'vendor', 'game', name+'.onnx');
    if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== expected)
      throw new Error('Invalid GAME model: '+name);
  }
  ok('GAME 1.0.3 singing model weights verified');
  const serveSrc = fs.readFileSync(path.join(ROOT, 'serve_workshop.py'), 'utf8');
  const rigsSrc = fs.readFileSync(path.join(ROOT, 'js', 'stage', 'instrument-rigs.js'), 'utf8');
  const userStorePath = path.join(ROOT, 'js', 'midi', 'user-midi-store.js');
  const userStoreSrc = fs.existsSync(userStorePath) ? fs.readFileSync(userStorePath, 'utf8') : '';
  const transcriberSrc = fs.readFileSync(path.join(ROOT, 'js', 'midi', 'audio-transcriber.js'), 'utf8');
  const userMidiStoreOk = userStoreSrc.includes("'quyin_3d_workshop_v1'")
    && userStoreSrc.includes("'user_midis'")
    && userStoreSrc.includes('export async function saveUserMidi')
    && userStoreSrc.includes('export async function renameUserMidi')
    && userStoreSrc.includes('export async function deleteUserMidi')
    && transcriberSrc.includes('if (!file || isSupportedMidiFile(file)) return false');
  const aiPipelineOk = missingAiVendor.length === 0
    && fs.existsSync(path.join(ROOT, 'scripts', 'local_transcriber.py'))
    && fs.existsSync(path.join(ROOT, 'js', 'midi', 'audio-transcriber.js'))
    && serveSrc.includes('/api/transcribe/capabilities')
    && serveSrc.includes('/api/transcribe')
    && htmlSrc.includes('id="audioImportDialog"');
  const jpRestTest = parseJianpuText('1 0 - 2', { keySig: 'C', bpm: 120 });
  const jpRestNotes = jpRestTest.spans.filter(s => s.midi !== null);
  const jpRestOk = jpRestNotes.length === 2
    && Math.round(jpRestNotes[0].endMs - jpRestNotes[0].startMs) <= 520
    && jpRestNotes[1].startMs >= 1450;
  const rendererV43Ok = rigsSrc.includes('whiteGlowPool')
    && rigsSrc.includes('disposeRig')
    && stage3dSrc.includes('getOrCreateVenueEnvironment')
    && stage3dSrc.includes('_evictStaleModelsLRU')
    && stage3dSrc.includes('NO_SHADOW_MESH_RE');
  const cleanDlScriptOk = !dlSrc.includes('127.0.0.1:7890') && !dlSrc.includes('C:\\Users\\Lenovo');

  const { parseMidiFile: parseAllMidi } = await import(pathToFileURL(path.join(ROOT, 'js', 'midi', 'smf-parser.js')).href);
  const allMidiRels = walkFiles(path.join(ROOT, 'assets', 'midi'), f => f.endsWith('.mid'));
  let allMidiParseOk = true;
  for (const full of allMidiRels) {
    const buf = fs.readFileSync(full);
    const parsed = parseAllMidi(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    if (!parsed.notes?.length || !parsed.events?.length || !parsed.meta?.tempoMap?.length) {
      allMidiParseOk = false;
      fail(`SMF parse round-trip failed for ${toPosixRel(full)}`);
    }
  }
  if (aiPipelineOk && userMidiStoreOk && jpRestOk && rendererV43Ok && cleanDlScriptOk && allMidiParseOk) {
    ok(`V07.21 Dual-Mode Audio-to-MIDI AI (${requiredAiVendor.length} offline Basic Pitch assets) + IndexedDB User MIDI Store + Jianpu rest fix + 21-MIDI parse + 88-key pool / Per-Venue IBL / LRU + clean scripts verified`);
  } else {
    fail(`V07.21 integrity check failed: aiPipeline=${aiPipelineOk} (missing=${missingAiVendor.join(',')}), userMidiStore=${userMidiStoreOk}, jpRest=${jpRestOk}, rendererV43=${rendererV43Ok}, cleanDl=${cleanDlScriptOk}, allMidiParse=${allMidiParseOk}`);
  }
} catch (err) {
  fail(`Failed to import js/instruments/defs.js for runtime check: ${err.message}`);
}

// 11. Virtual Score & Scroll + Blender Export & Un-mirroring Guardrail
const scoreSrc = fs.readFileSync(path.join(ROOT, 'js', 'ui', 'score-renderer.js'), 'utf8');
if (scoreSrc.includes('this.staffWrapEl') && scoreSrc.includes('this.container.scrollTop') && scoreSrc.includes('BARS_PER_PAGE') && !scoreSrc.includes('MAX_ITEMS = 560')) {
  ok('ScoreRenderer virtual bar pagination + Jianpu vertical & Staff horizontal scroll verified');
} else {
  fail('ScoreRenderer v3 virtual pagination or scroll check failed');
}

const blenderSrc = fs.readFileSync(path.join(ROOT, 'build_3d_instruments.py'), 'utf8');
if (blenderSrc.includes('export_draco_mesh_compression_enable') && blenderSrc.includes('WEBP') && blenderSrc.includes('def mirror_scene_y')) {
  ok('Blender build_3d_instruments.py Draco+WebP + mirror_scene_y() guardrail verified');
} else {
  fail('Blender guardrail missing Draco/WebP or mirror_scene_y() in build_3d_instruments.py');
}

const stageBlenderPath = path.join(ROOT, 'build_3d_stages.py');
if (fs.existsSync(stageBlenderPath)) {
  const stageBlenderSrc = fs.readFileSync(stageBlenderPath, 'utf8');
  const exporter = fs.readFileSync(path.join(ROOT, 'scripts/stages/stage_export.py'), 'utf8');
  if (stageBlenderSrc.includes('from stage_export import export_venue') &&
      exporter.includes('export_draco_mesh_compression_enable=True') && stageBlenderSrc.includes('phrolova_opera')) {
    ok('Blender build_3d_stages.py Draco concert hall venue generator verified');
  } else {
    fail('Blender build_3d_stages.py missing Draco compression or phrolova_opera venue builder');
  }
} else {
  fail('Missing build_3d_stages.py concert hall venue generator');
}

// 12. Security / Release Packaging / CSS Layer & Handoff Guardrail
const cssHeader = fs.readFileSync(path.join(ROOT, 'css', 'workshop.css'), 'utf8').slice(0, 120);
const appSrcFull = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
const batLocalPath = path.join(ROOT, '启动穹音3D乐器工坊.bat');
const batLanPath = path.join(ROOT, '启动局域网预览.bat');
const batClean = fs.existsSync(batLocalPath) && fs.existsSync(batLanPath)
  && !fs.readFileSync(batLocalPath, 'latin1').includes('F:\\')
  && !fs.readFileSync(batLanPath, 'latin1').includes('F:\\');
const cssLayerOrderOk = /@layer\s+reset,\s*tokens,\s*layout,\s*components,\s*overlays,\s*responsive\s*;/.test(cssHeader);
const appEnsembleApiOk = !appSrcFull.includes('setEnsembleSelection(');
if (cssLayerOrderOk && appEnsembleApiOk && batClean) {
  ok('Release packaging guardrail verified (CSS @layer responsive > overlays, zero setEnsembleSelection typo, clean dual .bat launchers)');
} else {
  fail(`Release packaging check failed: cssLayerOrder=${cssLayerOrderOk}, appEnsembleApi=${appEnsembleApiOk}, batClean=${batClean}`);
}

const handoffRels = ['docs/HANDOFF_AUDIO_3D_FIX.md', 'docs/HANDOFF_v3_2_VENUES_GUITAR_UX.md'];
for (const handoffRel of handoffRels) {
  try {
    execFileSync('git', ['check-ignore', '-q', handoffRel], { cwd: ROOT, stdio: 'pipe' });
    const tracked = execFileSync('git', ['ls-files', '--', handoffRel], { cwd: ROOT, encoding: 'utf8' }).trim();
    const staged = execFileSync('git', ['status', '--porcelain', '--', handoffRel], { cwd: ROOT, encoding: 'utf8' }).trim();
    if (!tracked && !staged) {
      ok(`${handoffRel} is git-ignored and neither tracked nor staged`);
    } else {
      fail(`${handoffRel} is tracked or staged in git! tracked='${tracked}' staged='${staged}'`);
    }
  } catch {
    fail(`${handoffRel} is NOT git-ignored (must remain in .gitignore and untracked)`);
  }
}

try {
  const {verifyV10}=await import('./verify_v10.mjs');
  await verifyV10();
  ok('V10 centre tracking, backing roles, piano roll, pedal, timed scoring, backup roundtrip and distinct drum takes');
} catch(e) {
  fail('V10 regression: '+e.stack);
}

console.log(`\nSummary: ${passes.length} passed, ${failures.length} failed.`);
if (failures.length > 0) process.exit(1);
