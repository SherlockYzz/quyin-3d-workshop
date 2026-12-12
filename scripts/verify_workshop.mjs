/**
 * Automated Integrity & Smoke Verification Script for QuYin 3D Instrument Workshop (v3).
 * Run: node scripts/verify_workshop.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

// 1. JS Syntax Check + Modular Budget Check (10-15 modules, no over-fragmentation)
const appJsFiles = walkFiles(path.join(ROOT, 'js'), f => /\.(m?js)$/.test(f));
const extraJsFiles = [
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
    fail(`Syntax error in ${path.relative(ROOT, fp)}: ${err.stderr?.toString()?.trim() || err.message}`);
  }
}
if (syntaxOk === allJsFiles.length) ok(`JS syntax check passed (${syntaxOk} files, js/ has ${appJsFiles.length} modules)`);
if (appJsFiles.length > 16) fail(`Over-fragmentation guardrail breached: js/ has ${appJsFiles.length} files (limit <= 16)`);

// 2. Zero external CDN dependencies in index.html, css/, js/, sw.js
const scanTargets = [
  path.join(ROOT, 'index.html'),
  path.join(ROOT, 'sw.js'),
  ...walkFiles(path.join(ROOT, 'css'), f => f.endsWith('.css')),
  ...appJsFiles
].filter(f => fs.existsSync(f));
const cdnRe = /https?:\/\/(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)/i;
const cdnHits = [];
for (const fp of scanTargets) {
  const txt = fs.readFileSync(fp, 'utf8');
  if (cdnRe.test(txt)) cdnHits.push(path.relative(ROOT, fp));
}
if (cdnHits.length === 0) ok('Zero external CDN links in index.html / css / js / sw.js');
else fail(`External CDN reference found in: ${cdnHits.join(', ')}`);

// 3. Offline vendor/three integrity
const requiredVendor = [
  'vendor/three/build/three.module.min.js',
  'vendor/three/build/three.core.min.js',
  'vendor/three/addons/controls/OrbitControls.js',
  'vendor/three/addons/loaders/GLTFLoader.js',
  'vendor/three/addons/loaders/DRACOLoader.js',
  'vendor/three/addons/utils/BufferGeometryUtils.js',
  'vendor/three/draco/gltf/draco_wasm_wrapper.js',
  'vendor/three/draco/gltf/draco_decoder.wasm'
];
const missingVendor = requiredVendor.filter(rel => !fs.existsSync(path.join(ROOT, rel)));
if (missingVendor.length === 0) ok(`Offline vendor/three files complete (${requiredVendor.length} core files)`);
else fail(`Missing vendor files: ${missingVendor.join(', ')}`);

// 4. PWA manifest & Service Worker check
const manifestPath = path.join(ROOT, 'manifest.webmanifest');
const swPath = path.join(ROOT, 'sw.js');
try {
  const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!mf.name || !mf.start_url || !fs.existsSync(swPath)) throw new Error('Incomplete PWA files');
  ok(`PWA manifest & sw.js valid (${mf.short_name || mf.name})`);
} catch (err) {
  fail(`PWA check failed: ${err.message}`);
}

// 5. 3D GLB models exist & respect Draco+WebP size guardrail
const expectedGlbs = [
  'assets/grand_piano.glb',
  'assets/violin.glb',
  'assets/dizi.glb',
  'assets/harp_lyre.glb',
  'assets/guzheng.glb',
  'assets/french_horn.glb'
];
let totalGlbBytes = 0;
let glbOk = true;
for (const rel of expectedGlbs) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) { fail(`Missing GLB model: ${rel}`); glbOk = false; continue; }
  const sz = fs.statSync(full).size;
  totalGlbBytes += sz;
  if (sz > 350 * 1024) {
    fail(`GLB exceeds 350 KB guardrail: ${rel} = ${(sz / 1024).toFixed(1)} KB`);
    glbOk = false;
  }
}
if (totalGlbBytes > 1050 * 1024) { fail(`Total GLB size exceeds 1.05 MB budget: ${(totalGlbBytes / 1024).toFixed(1)} KB`); glbOk = false; }
if (glbOk) ok(`All 6 GLB models verified (total ${(totalGlbBytes / 1024).toFixed(1)} KB <= 1050 KB)`);

// 6. Audio samples check (115 studio MP3s including C2-A2 low extensions + dizi budget)
const lowExt36 = [36,39,42,45,48,51,54,57,60,63,66,69,72,75,78,81,84];
const expectedSamples = {
  piano: [21,24,27,30,33,36,39,42,45,48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96,99,102,105,108],
  violin: [48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96],
  dizi: [48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96],
  harp: lowExt36,
  guzheng: lowExt36,
  horn: lowExt36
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
if (diziBytes > 900 * 1024) { fail(`Dizi sample bank exceeds 900 KB budget: ${(diziBytes / 1024).toFixed(1)} KB`); sampleOk = false; }
if (sampleOk) ok(`All ${sampleCount} required studio samples present (dizi = ${(diziBytes / 1024).toFixed(1)} KB)`);

// 7. Built-in MIDI files header check
const expectedMidis = ['assets/midi/sparkle.mid', 'assets/midi/flower_dance.mid', 'assets/midi/fur_elise.mid'];
let midiOk = true;
for (const rel of expectedMidis) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full) || fs.readFileSync(full).subarray(0, 4).toString('ascii') !== 'MThd') {
    fail(`Missing or invalid SMF MIDI file: ${rel}`);
    midiOk = false;
  }
}
if (midiOk) ok(`All ${expectedMidis.length} built-in SMF MIDI files valid`);

// 8. Virtual Score & Scroll + Blender Export Guardrail checks
const scoreSrc = fs.readFileSync(path.join(ROOT, 'js', 'ui', 'score-renderer.js'), 'utf8');
if (scoreSrc.includes('this.staffWrapEl') && scoreSrc.includes('this.container.scrollTop') && scoreSrc.includes('BARS_PER_PAGE') && !scoreSrc.includes('MAX_ITEMS = 560')) {
  ok('ScoreRenderer virtual bar pagination + Jianpu vertical & Staff horizontal scroll verified');
} else {
  fail('ScoreRenderer v3 virtual pagination or scroll check failed');
}

const blenderSrc = fs.readFileSync(path.join(ROOT, 'build_3d_instruments.py'), 'utf8');
if (blenderSrc.includes('export_draco_mesh_compression_enable') && blenderSrc.includes('WEBP')) {
  ok('Blender build_3d_instruments.py Draco+WebP export guardrail verified');
} else {
  fail('Blender Draco+WebP export guardrail missing in build_3d_instruments.py');
}

console.log(`\nSummary: ${passes.length} passed, ${failures.length} failed.`);
if (failures.length > 0) process.exit(1);
