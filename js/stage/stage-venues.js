/**
 * Grand Concert Hall 3D Venue Engine (`StageVenueController`):
 * - Manages 4 distinct architectural 3D concert hall venues (Draco GLBs):
 *   1. `gold`      -> `./assets/stages/phrolova_opera.glb` (绯红歌剧殿 · 弗洛洛交响演奏厅)
 *   2. `moonlight` -> `./assets/stages/moonlit_cathedral.glb` (月影星穹殿)
 *   3. `emerald`   -> `./assets/stages/qinglv_pavilion.glb` (青绿雅乐亭)
 *   4. `sunset`    -> `./assets/stages/sunset_amphitheater.glb` (落日海滨剧场)
 * - Procedural atmospheric concert sky dome (1 draw call, twinkling starfield + rear horizon halo)
 * - Fresnel-faded additive volumetric spotlight shafts (3 light cones, zero hard edges)
 * - Procedural filigree resonance floor ring around the performance podium (1 draw call)
 * - Single-draw-call `THREE.InstancedMesh` ambient particles (petals / starlight / bamboo leaves / embers)
 * - Instant startup for active venue + idle sequential prefetch for remaining 3 venues
 * - Zero per-frame GC allocations & adaptive smoothness particle throttling
 */

import * as THREE from 'three';

const STAGE_Y = -0.58;
const TWO_PI = Math.PI * 2;

const THEME_ALIASES = {
  gold: 'gold',
  opera: 'gold',
  moonlight: 'moonlight',
  moon: 'moonlight',
  emerald: 'emerald',
  jade: 'emerald',
  sunset: 'sunset'
};

export function normalizeVenueKey(key) {
  return THEME_ALIASES[key] || 'gold';
}

export const VENUE_SPECS = {
  gold: {
    id: 'gold',
    name: '绯红歌剧殿',
    fullName: '绯红歌剧殿 · 弗洛洛交响演奏厅',
    glbUrl: './assets/stages/phrolova_opera.glb',
    fogColor: 0x0f040b,
    fogDensity: 0.024,
    exposure: 1.06,
    stagePalette: {
      bg: 0x090309,
      floor: 0x140912,
      dais: 0x1a0d16,
      ring: 0xe6b55c,
      accent: 0xe63956,
      hemiSky: 0xd9a8b2,
      hemiGround: 0x1c0710,
      keyColor: 0xffebd0,
      keyInt: 2.35,
      rimColor: 0xe63956,
      rimInt: 1.75,
      fillColor: 0xe8a85c,
      fillInt: 0.62,
      warmColor: 0xffc66e,
      warmInt: 1.45
    },
    sky: {
      zenith: 0x050209,
      mid: 0x1b0612,
      horizon: 0x3e0f20,
      ground: 0x0b0308,
      backGlow: 0xc92a49,
      backGlowStrength: 0.56,
      glowElev: 0.24,
      starIntensity: 0.18,
      auraIntensity: 0.30
    },
    beams: {
      centerColor: 0xffe6b8,
      centerOpacity: 0.135,
      sideColor: 0xe12d54,
      sideOpacity: 0.115
    },
    accentLights: [
      { pos: [-5.8, 2.8, -4.4], color: 0xe6224e, intensity: 3.2, distance: 16 },
      { pos: [5.8, 2.8, -4.4],  color: 0xf0a848, intensity: 2.8, distance: 16 },
      { pos: [0.0, 4.8, -5.8],  color: 0xff4d6a, intensity: 3.6, distance: 18 }
    ],
    filigree: {
      primary: 0xf2c166,
      secondary: 0xe63956,
      opacity: 0.36,
      rotSpeed: 0.022
    },
    particles: {
      mode: 'petal',
      colors: [0xff2e58, 0xe81e46, 0xff8088, 0xffd170],
      scale: [0.078, 0.030, 0.032],
      opacity: 0.88
    }
  },
  moonlight: {
    id: 'moonlight',
    name: '月影星穹殿',
    fullName: '月影星穹殿 · 圣殿星象音乐厅',
    glbUrl: './assets/stages/moonlit_cathedral.glb',
    fogColor: 0x050b1c,
    fogDensity: 0.024,
    exposure: 1.04,
    stagePalette: {
      bg: 0x030714,
      floor: 0x0c1326,
      dais: 0x111b34,
      ring: 0x80ccff,
      accent: 0xa78bfa,
      hemiSky: 0x8fb2e8,
      hemiGround: 0x090d22,
      keyColor: 0xdcecff,
      keyInt: 2.15,
      rimColor: 0x7c80ff,
      rimInt: 1.75,
      fillColor: 0x6cb8f5,
      fillInt: 0.56,
      warmColor: 0x8cd6ff,
      warmInt: 1.35
    },
    sky: {
      zenith: 0x020410,
      mid: 0x081330,
      horizon: 0x172950,
      ground: 0x040816,
      backGlow: 0x7cc8ff,
      backGlowStrength: 0.54,
      glowElev: 0.34,
      starIntensity: 0.96,
      auraIntensity: 0.24
    },
    beams: {
      centerColor: 0xd8f0ff,
      centerOpacity: 0.130,
      sideColor: 0x8b7bff,
      sideOpacity: 0.105
    },
    accentLights: [
      { pos: [-5.8, 2.8, -4.4], color: 0x66b8ff, intensity: 2.8, distance: 16 },
      { pos: [5.8, 2.8, -4.4],  color: 0x9878f5, intensity: 2.8, distance: 16 },
      { pos: [0.0, 4.0, -6.2],  color: 0x9bd6ff, intensity: 3.4, distance: 18 }
    ],
    filigree: {
      primary: 0x84ceff,
      secondary: 0xa78bfa,
      opacity: 0.34,
      rotSpeed: -0.026
    },
    particles: {
      mode: 'starlight',
      colors: [0xb4e3ff, 0xd4c2ff, 0xffffff, 0x7cc4ff],
      scale: [0.044, 0.044, 0.044],
      opacity: 0.90
    }
  },
  emerald: {
    id: 'emerald',
    name: '青绿雅乐亭',
    fullName: '青绿雅乐亭 · 千里江山国乐亭',
    glbUrl: './assets/stages/qinglv_pavilion.glb',
    fogColor: 0x07171b,
    fogDensity: 0.025,
    exposure: 1.03,
    stagePalette: {
      bg: 0x040e12,
      floor: 0x0c1b1e,
      dais: 0x112528,
      ring: 0x4ce8c4,
      accent: 0xf4c672,
      hemiSky: 0x8ecbc4,
      hemiGround: 0x0b1815,
      keyColor: 0xfff0d4,
      keyInt: 2.08,
      rimColor: 0x3ed9b8,
      rimInt: 1.55,
      fillColor: 0xf0ad58,
      fillInt: 0.52,
      warmColor: 0x5eead4,
      warmInt: 1.25
    },
    sky: {
      zenith: 0x041016,
      mid: 0x0b252d,
      horizon: 0x224a44,
      ground: 0x061316,
      backGlow: 0x4fd9bf,
      backGlowStrength: 0.46,
      glowElev: 0.22,
      starIntensity: 0.16,
      auraIntensity: 0.28
    },
    beams: {
      centerColor: 0xfff0cc,
      centerOpacity: 0.125,
      sideColor: 0x47e8c4,
      sideOpacity: 0.098
    },
    accentLights: [
      { pos: [-5.4, 3.0, -4.2], color: 0xf09c42, intensity: 2.4, distance: 15 },
      { pos: [5.4, 3.0, -4.2],  color: 0xf09c42, intensity: 2.4, distance: 15 },
      { pos: [0.0, 2.8, -7.4],  color: 0x3ed9b8, intensity: 3.0, distance: 18 }
    ],
    filigree: {
      primary: 0x4ee8c4,
      secondary: 0xf4c672,
      opacity: 0.34,
      rotSpeed: 0.018
    },
    particles: {
      mode: 'leaf',
      colors: [0x5ef0cb, 0x8ef5dc, 0xffd57a, 0x34d399],
      scale: [0.086, 0.026, 0.024],
      opacity: 0.86
    }
  },
  sunset: {
    id: 'sunset',
    name: '落日海滨剧场',
    fullName: '落日海滨剧场 · 暮光露天音乐厅',
    glbUrl: './assets/stages/sunset_amphitheater.glb',
    fogColor: 0x190b1a,
    fogDensity: 0.023,
    exposure: 1.04,
    stagePalette: {
      bg: 0x110713,
      floor: 0x1e111d,
      dais: 0x271525,
      ring: 0xf6a93b,
      accent: 0xf472b6,
      hemiSky: 0xdba688,
      hemiGround: 0x1e0d1a,
      keyColor: 0xffc688,
      keyInt: 2.15,
      rimColor: 0xe664a8,
      rimInt: 1.60,
      fillColor: 0xf28d38,
      fillInt: 0.58,
      warmColor: 0xfb923c,
      warmInt: 1.40
    },
    sky: {
      zenith: 0x11071c,
      mid: 0x3d1430,
      horizon: 0xb04824,
      ground: 0x160914,
      backGlow: 0xffa038,
      backGlowStrength: 0.62,
      glowElev: 0.16,
      starIntensity: 0.28,
      auraIntensity: 0.30
    },
    beams: {
      centerColor: 0xffd599,
      centerOpacity: 0.130,
      sideColor: 0xf97352,
      sideOpacity: 0.110
    },
    accentLights: [
      { pos: [-5.6, 2.6, -4.4], color: 0xf0822c, intensity: 2.6, distance: 16 },
      { pos: [5.6, 2.6, -4.4],  color: 0xd9569a, intensity: 2.4, distance: 16 },
      { pos: [0.0, 2.8, -7.8],  color: 0xff9e38, intensity: 3.4, distance: 19 }
    ],
    filigree: {
      primary: 0xffb84d,
      secondary: 0xf472b6,
      opacity: 0.36,
      rotSpeed: 0.020
    },
    particles: {
      mode: 'ember',
      colors: [0xff9e3d, 0xff6b5c, 0xffd27a, 0xf472b6],
      scale: [0.050, 0.060, 0.050],
      opacity: 0.88
    }
  }
};

const VENUE_ORDER = ['gold', 'moonlight', 'emerald', 'sunset'];

// ============================================================
// LIGHTWEIGHT PROCEDURAL SHADERS (Zero Textures, 1 Draw Call Each)
// ============================================================

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uMidColor;
uniform vec3 uHorizonColor;
uniform vec3 uGroundColor;
uniform vec3 uBackGlowColor;
uniform float uBackGlowStrength;
uniform float uGlowElev;
uniform float uStarIntensity;
uniform float uAuraIntensity;
uniform float uTime;
uniform float uEnergy;
varying vec3 vDir;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

void main() {
  vec3 dir = normalize(vDir);
  float y = dir.y;

  // Vertical atmospheric dome gradient
  vec3 col;
  if (y < 0.0) {
    col = mix(uHorizonColor, uGroundColor, smoothstep(0.0, -0.35, y));
  } else {
    float t1 = smoothstep(0.0, 0.34, y);
    float t2 = smoothstep(0.30, 0.92, y);
    col = mix(uHorizonColor, uMidColor, t1);
    col = mix(col, uZenithColor, t2);
  }

  // Soft horizon atmospheric mist ribbon
  float horizonBand = exp(-abs(y - 0.03) * 8.5);
  col += uHorizonColor * horizonBand * 0.24;

  // Theatrical rear-stage glow halo behind -Z backdrop
  vec3 glowDir = normalize(vec3(0.0, uGlowElev, -1.0));
  float gDot = max(0.0, dot(dir, glowDir));
  float backGlow = pow(gDot, 4.5) * 0.55 + pow(gDot, 16.0) * 0.45;
  col += uBackGlowColor * backGlow * (uBackGlowStrength + uEnergy * 0.14);

  // Subtle flowing atmospheric drapery / aurora ribbons
  if (uAuraIntensity > 0.01 && y > -0.05) {
    float az = atan(dir.x, -dir.z);
    float ribbon = sin(az * 4.0 + uTime * 0.14 + y * 5.0) * 0.5 + 0.5;
    float ribbonMask = smoothstep(-0.02, 0.25, y) * smoothstep(0.75, 0.18, y);
    col += uBackGlowColor * ribbon * ribbonMask * uAuraIntensity * 0.18;
  }

  // Procedural twinkling concert-dome starfield (zero texture cost)
  if (uStarIntensity > 0.01 && y > 0.05) {
    vec3 cell = floor(dir * 78.0);
    float rnd = hash31(cell);
    if (rnd > 0.986) {
      vec3 cellCenter = normalize(cell + 0.5);
      float d = length(dir - cellCenter) * 78.0;
      float star = smoothstep(0.42, 0.04, d);
      float twinkle = 0.62 + 0.38 * sin(uTime * (1.2 + fract(rnd * 97.3) * 2.2) + rnd * 62.83);
      float elevMask = smoothstep(0.06, 0.28, y);
      col += vec3(0.92, 0.96, 1.0) * star * twinkle * elevMask * uStarIntensity * 1.15;
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

const BEAM_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewPos;
void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPosition.xyz;
  vNormalView = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const BEAM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uTime;
uniform float uEnergy;
varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewPos;

void main() {
  vec3 viewDir = normalize(vViewPos);
  // Soft silhouette fresnel attenuation -> completely eliminates hard cone edges
  float ndv = abs(dot(normalize(vNormalView), viewDir));
  float edgeFade = pow(clamp(ndv, 0.0, 1.0), 1.95);
  // Smooth vertical beam falloff from emitter apex (vUv.y = 1) to stage floor (vUv.y = 0)
  float vertFade = smoothstep(0.0, 0.24, vUv.y) * smoothstep(1.0, 0.18, vUv.y);
  float shimmer = 0.90 + 0.10 * sin(uTime * 0.65 + vUv.x * 12.56637);
  float alpha = edgeFade * vertFade * shimmer * (uOpacity + uEnergy * 0.045);
  gl_FragColor = vec4(uColor, alpha);
}
`;

const FILIGREE_VERT = /* glsl */ `
varying vec2 vPos;
void main() {
  vPos = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FILIGREE_FRAG = /* glsl */ `
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uOpacity;
uniform float uTime;
uniform float uEnergy;
varying vec2 vPos;

void main() {
  float r = length(vPos);
  float innerR = 2.86;
  float outerR = 4.35;
  float nr = clamp((r - innerR) / (outerR - innerR), 0.0, 1.0);
  float ang = atan(vPos.y, vPos.x);

  // Concentric fine brass/jade filigree hairlines
  float ringA = smoothstep(0.032, 0.004, abs(nr - 0.14));
  float ringB = smoothstep(0.026, 0.004, abs(nr - 0.56));
  float ringC = smoothstep(0.022, 0.004, abs(nr - 0.88));

  // Baroque rosette petals & harmonic radial ticks
  float rosette = smoothstep(0.045, 0.008, abs(nr - (0.36 + 0.11 * cos(ang * 12.0))));
  float ticks = smoothstep(0.92, 0.99, abs(cos(ang * 24.0))) * smoothstep(0.56, 0.62, nr) * smoothstep(0.88, 0.82, nr);

  // Subtle music-reactive outward shimmer wave
  float wave = 0.5 + 0.5 * sin(nr * 14.0 - uTime * 1.4);
  float radialFade = smoothstep(0.0, 0.08, nr) * smoothstep(1.0, 0.82, nr);

  float pattern = clamp(ringA * 0.9 + ringB * 0.65 + ringC * 0.45 + rosette * 0.85 + ticks * 0.75, 0.0, 1.0);
  vec3 col = mix(uPrimary, uSecondary, clamp(rosette * 0.6 + nr * 0.45, 0.0, 1.0));
  float alpha = pattern * radialFade * (uOpacity + uEnergy * 0.32) * (0.82 + 0.18 * wave);

  if (alpha < 0.005) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

function createPetalParticleGeometry() {
  // Sculpted slightly curved 4-triangle diamond/petal micro-mesh (zero texture needed)
  const positions = new Float32Array([
    0.0,   0.0,  -0.55,   // 0: back tip
   -0.46,  0.06,  0.02,   // 1: left wing (slightly cupped)
    0.46,  0.06,  0.02,   // 2: right wing
    0.0,   0.0,   0.58,   // 3: front tip
    0.0,  -0.06,  0.00    // 4: central rib
  ]);
  const indices = [
    0, 1, 4,
    0, 4, 2,
    1, 3, 4,
    4, 3, 2
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class StageVenueController {
  constructor(scene, loader, { isMobile = false, reducedMotion = false, onVenueReady = null } = {}) {
    this.scene = scene;
    this.loader = loader;
    this.isMobile = isMobile;
    this.reducedMotion = reducedMotion;
    this.onVenueReady = onVenueReady;
    this.disposed = false;

    this.currentKey = 'gold';
    this._qualityScale = 1.0;
    this._prefetchStarted = false;
    this._prefetchTimer = null;

    // Loaded venue entries: Map<key, { group, animated, emissiveMats, revealProgress }>
    this.venues = new Map();
    this.venuePromises = new Map();

    // Scratch objects hoisted to eliminate per-frame GC allocations
    this._dummyObj = new THREE.Object3D();
    this._tmpColor = new THREE.Color();

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'ConcertVenueRoot';
    this.scene.add(this.rootGroup);

    this.glbContainer = new THREE.Group();
    this.glbContainer.name = 'ConcertVenueGLBs';
    this.rootGroup.add(this.glbContainer);

    this._buildSkyDome();
    this._buildVolumetricBeams();
    this._buildFiligreeRing();
    this._buildAccentLights();
    this._buildAmbientParticles();

    // Apply initial procedural atmosphere immediately (0ms); GLB load is microtask-deferred
    // so synchronous saved-theme restoration in app.js loads only the active venue first
    this.setVenue('gold', { loadGlb: true });
  }

  _buildSkyDome() {
    const geo = new THREE.SphereGeometry(46, 32, 20);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenithColor: { value: new THREE.Color(0x06030a) },
        uMidColor: { value: new THREE.Color(0x1f0815) },
        uHorizonColor: { value: new THREE.Color(0x451224) },
        uGroundColor: { value: new THREE.Color(0x0d0409) },
        uBackGlowColor: { value: new THREE.Color(0xc92a49) },
        uBackGlowStrength: { value: 0.52 },
        uGlowElev: { value: 0.24 },
        uStarIntensity: { value: 0.16 },
        uAuraIntensity: { value: 0.26 },
        uTime: { value: 0 },
        uEnergy: { value: 0 }
      }
    });
    this.skyDome = new THREE.Mesh(geo, this.skyMat);
    this.skyDome.renderOrder = -10;
    this.skyDome.frustumCulled = false;
    this.rootGroup.add(this.skyDome);
  }

  _buildVolumetricBeams() {
    const makeBeamMat = (colorHex, opacity) => new THREE.ShaderMaterial({
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      uniforms: {
        uColor: { value: new THREE.Color(colorHex) },
        uOpacity: { value: opacity },
        uTime: { value: 0 },
        uEnergy: { value: 0 }
      }
    });

    this.centerBeamMat = makeBeamMat(0xffe6b8, 0.115);
    this.sideBeamMat = makeBeamMat(0xd93054, 0.095);

    const centerCone = new THREE.Mesh(new THREE.ConeGeometry(3.3, 8.2, 32, 1, true), this.centerBeamMat);
    centerCone.position.set(0, STAGE_Y + 4.0, 0);
    centerCone.renderOrder = 2;
    this.rootGroup.add(centerCone);

    const sideGeo = new THREE.ConeGeometry(2.15, 9.4, 24, 1, true);
    const leftBeam = new THREE.Mesh(sideGeo, this.sideBeamMat);
    leftBeam.position.set(-3.45, STAGE_Y + 4.45, -3.35);
    leftBeam.rotation.set(0.14, 0, -0.27);
    leftBeam.renderOrder = 2;
    this.rootGroup.add(leftBeam);

    const rightBeam = new THREE.Mesh(sideGeo, this.sideBeamMat);
    rightBeam.position.set(3.45, STAGE_Y + 4.45, -3.35);
    rightBeam.rotation.set(0.14, 0, 0.27);
    rightBeam.renderOrder = 2;
    this.rootGroup.add(rightBeam);

    this.beamMeshes = [centerCone, leftBeam, rightBeam];
  }

  _buildFiligreeRing() {
    const geo = new THREE.RingGeometry(2.86, 4.35, 72, 1);
    this.filigreeMat = new THREE.ShaderMaterial({
      vertexShader: FILIGREE_VERT,
      fragmentShader: FILIGREE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uPrimary: { value: new THREE.Color(0xf2c166) },
        uSecondary: { value: new THREE.Color(0xe63956) },
        uOpacity: { value: 0.34 },
        uTime: { value: 0 },
        uEnergy: { value: 0 }
      }
    });
    this.filigreeRing = new THREE.Mesh(geo, this.filigreeMat);
    this.filigreeRing.rotation.x = -Math.PI * 0.5;
    this.filigreeRing.position.y = STAGE_Y - 0.107;
    this.filigreeRing.renderOrder = 1;
    this.rootGroup.add(this.filigreeRing);
  }

  _buildAccentLights() {
    this.accentLights = [];
    for (let i = 0; i < 3; i++) {
      const light = new THREE.PointLight(0xffb84d, 3.0, 16, 1.85);
      light.castShadow = false;
      this.rootGroup.add(light);
      this.accentLights.push({ light, baseIntensity: 3.0 });
    }
  }

  _buildAmbientParticles() {
    this._maxParticles = this.isMobile ? 48 : 96;
    const geo = createPetalParticleGeometry();
    this.particleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });
    this.particleMesh = new THREE.InstancedMesh(geo, this.particleMat, this._maxParticles);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.renderOrder = 3;

    // Flat typed arrays for zero-GC particle simulation
    const n = this._maxParticles;
    this._pRadius = new Float32Array(n);
    this._pAngle = new Float32Array(n);
    this._pHeight = new Float32Array(n);
    this._pSpeed = new Float32Array(n);
    this._pPhase = new Float32Array(n);
    this._pSize = new Float32Array(n);
    this._pSpin = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      this._pRadius[i] = 2.45 + Math.random() * 5.85;
      this._pAngle[i] = Math.random() * TWO_PI;
      this._pHeight[i] = Math.random(); // normalized 0..1 within vertical span
      this._pSpeed[i] = 0.45 + Math.random() * 0.85;
      this._pPhase[i] = Math.random() * TWO_PI;
      this._pSize[i] = 0.65 + Math.random() * 0.90;
      this._pSpin[i] = (Math.random() - 0.5) * 1.8;
    }

    this._particleMode = 'petal';
    this._particleBaseScale = [0.056, 0.022, 0.024];
    this.rootGroup.add(this.particleMesh);
  }

  _applyParticlePalette(particleCfg) {
    this._particleMode = particleCfg.mode;
    this._particleBaseScale = particleCfg.scale;
    this.particleMat.opacity = particleCfg.opacity;
    const palette = particleCfg.colors;
    const len = palette.length;
    for (let i = 0; i < this._maxParticles; i++) {
      this._tmpColor.setHex(palette[i % len]);
      // Subtle per-instance luminance variation
      const lum = 0.78 + ((i * 37) % 100) / 100 * 0.34;
      this._tmpColor.multiplyScalar(lum);
      this.particleMesh.setColorAt(i, this._tmpColor);
    }
    if (this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  setQualityScale(scale) {
    const clamped = Math.max(0.35, Math.min(1.0, scale));
    if (Math.abs(clamped - this._qualityScale) < 0.05) return;
    this._qualityScale = clamped;
    this.particleMesh.count = Math.max(16, Math.round(this._maxParticles * clamped));
  }

  getActiveSpec() {
    return VENUE_SPECS[this.currentKey] || VENUE_SPECS.gold;
  }

  setVenue(themeKey, { loadGlb = true } = {}) {
    const key = normalizeVenueKey(themeKey);
    const spec = VENUE_SPECS[key] || VENUE_SPECS.gold;
    this.currentKey = key;

    // 1. Update Sky Dome uniforms
    const su = this.skyMat.uniforms;
    su.uZenithColor.value.setHex(spec.sky.zenith);
    su.uMidColor.value.setHex(spec.sky.mid);
    su.uHorizonColor.value.setHex(spec.sky.horizon);
    su.uGroundColor.value.setHex(spec.sky.ground);
    su.uBackGlowColor.value.setHex(spec.sky.backGlow);
    su.uBackGlowStrength.value = spec.sky.backGlowStrength;
    su.uGlowElev.value = spec.sky.glowElev;
    su.uStarIntensity.value = spec.sky.starIntensity;
    su.uAuraIntensity.value = spec.sky.auraIntensity;

    // 2. Update Volumetric Beams
    this.centerBeamMat.uniforms.uColor.value.setHex(spec.beams.centerColor);
    this.centerBeamMat.uniforms.uOpacity.value = spec.beams.centerOpacity;
    this.sideBeamMat.uniforms.uColor.value.setHex(spec.beams.sideColor);
    this.sideBeamMat.uniforms.uOpacity.value = spec.beams.sideOpacity;

    // 3. Update Filigree Resonance Ring
    const fu = this.filigreeMat.uniforms;
    fu.uPrimary.value.setHex(spec.filigree.primary);
    fu.uSecondary.value.setHex(spec.filigree.secondary);
    fu.uOpacity.value = spec.filigree.opacity;

    // 4. Reposition & Recolor Shared Accent Lights (zero shader recompile!)
    for (let i = 0; i < this.accentLights.length; i++) {
      const cfg = spec.accentLights[i];
      const entry = this.accentLights[i];
      if (!cfg) continue;
      entry.light.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      entry.light.color.setHex(cfg.color);
      entry.light.intensity = cfg.intensity;
      entry.light.distance = cfg.distance;
      entry.baseIntensity = cfg.intensity;
    }

    // 5. Switch Particle Palette & Motion Mode
    this._applyParticlePalette(spec.particles);

    // 6. Toggle loaded GLB visibility immediately
    for (const [k, entry] of this.venues) {
      entry.group.visible = (k === key);
      if (k === key && entry.revealProgress < 1.0) {
        entry.revealProgress = 0.0;
      }
    }

    // 7. Load active venue GLB (microtask-deferred on startup so restored prefs load directly), then idle-prefetch others
    if (loadGlb) {
      queueMicrotask(() => {
        if (this.disposed || this.currentKey !== key) return;
        this.ensureVenueLoaded(key).then(() => {
          if (!this.disposed && !this._prefetchStarted) {
            this._prefetchStarted = true;
            this._scheduleIdlePrefetch(key);
          }
        });
      });
    }

    return spec;
  }

  _scheduleIdlePrefetch(alreadyLoadedKey) {
    const remaining = VENUE_ORDER.filter(k => k !== alreadyLoadedKey && !this.venues.has(k));
    if (!remaining.length) return;

    const loadNext = () => {
      if (this.disposed || !remaining.length) return;
      const nextKey = remaining.shift();
      this.ensureVenueLoaded(nextKey).finally(() => {
        if (this.disposed || !remaining.length) return;
        this._queueIdle(loadNext, 650);
      });
    };

    // Wait briefly so the hero instrument GLB & audio samples get first priority on startup
    this._queueIdle(loadNext, 1400);
  }

  _queueIdle(fn, delayMs) {
    if (this._prefetchTimer !== null) clearTimeout(this._prefetchTimer);
    this._prefetchTimer = setTimeout(() => {
      this._prefetchTimer = null;
      if (this.disposed) return;
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => { if (!this.disposed) fn(); }, { timeout: 2500 });
      } else {
        fn();
      }
    }, delayMs);
  }

  ensureVenueLoaded(themeKey) {
    const key = normalizeVenueKey(themeKey);
    if (this.venues.has(key)) return Promise.resolve(this.venues.get(key));
    if (this.venuePromises.has(key)) return this.venuePromises.get(key);

    const spec = VENUE_SPECS[key];
    if (!spec || !spec.glbUrl || !this.loader) return Promise.resolve(null);

    const promise = new Promise(resolve => {
      this.loader.load(
        spec.glbUrl,
        gltf => {
          if (this.disposed) { resolve(null); return; }
          const group = gltf.scene;
          group.name = `Venue_${key}`;
          // All 4 venues are authored in STAGE_Y-relative glTF Y-up coordinates (floor at local y = -0.115)
          group.position.set(0, STAGE_Y, 0);
          group.visible = (this.currentKey === key);

          const animated = {
            chandelier: [],
            astrolabeOuter: [],
            astrolabeInner: [],
            lanterns: [],
            sunDisc: [],
            flames: [],
            glowAccents: []
          };
          const emissiveMats = [];
          const seenMats = new Set();

          group.traverse(obj => {
            const nameLower = (obj.name || '').toLowerCase();

            // Record initial local transform for drift-free animation
            const saveBase = (arr) => {
              obj.userData._baseY = obj.position.y;
              obj.userData._baseRotX = obj.rotation.x;
              obj.userData._baseRotY = obj.rotation.y;
              obj.userData._baseRotZ = obj.rotation.z;
              obj.userData._baseScaleX = obj.scale.x;
              obj.userData._baseScaleY = obj.scale.y;
              obj.userData._baseScaleZ = obj.scale.z;
              arr.push(obj);
            };

            if (nameLower === 'chandelierring' || nameLower.includes('chandelier')) saveBase(animated.chandelier);
            else if (nameLower === 'astrolabeouter' || nameLower.includes('astrolabe_outer')) saveBase(animated.astrolabeOuter);
            else if (nameLower === 'astrolabeinner' || nameLower.includes('astrolabe_inner')) saveBase(animated.astrolabeInner);
            else if (nameLower === 'palacelanterns' || nameLower.includes('lantern')) saveBase(animated.lanterns);
            else if (nameLower === 'sundisc' || nameLower === 'moonemblem' || nameLower.includes('sun_disc')) saveBase(animated.sunDisc);
            else if (nameLower === 'brazierflames' || nameLower.includes('flame')) saveBase(animated.flames);
            else if (nameLower === 'organglow' || nameLower === 'operaroseglass') saveBase(animated.glowAccents);

            if (!obj.isMesh) return;
            // Strict shadow budget: distant venue architecture NEVER casts or receives hero shadow map
            obj.castShadow = false;
            obj.receiveShadow = false;
            obj.frustumCulled = true;

            const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
            for (let i = 0; i < mats.length; i++) {
              const mat = mats[i];
              if (!mat || seenMats.has(mat)) continue;
              seenMats.add(mat);
              if (typeof mat.metalness === 'number' && mat.metalness > 0.55) {
                mat.envMapIntensity = 1.15;
              } else {
                // Keep architectural backdrop slightly lower IBL than hero instrument for rich theatrical contrast
                mat.envMapIntensity = 0.58;
              }
              if (mat.emissive && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.03) {
                const baseInt = typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : 1.0;
                emissiveMats.push({ mat, baseInt });
              }
            }
          });

          this.glbContainer.add(group);
          const entry = {
            key,
            group,
            animated,
            emissiveMats,
            revealProgress: this.reducedMotion ? 1.0 : 0.0
          };
          if (!this.reducedMotion) {
            group.scale.setScalar(0.988);
          }
          this.venues.set(key, entry);
          if (this.onVenueReady) this.onVenueReady(key, entry);
          resolve(entry);
        },
        undefined,
        err => {
          if (!this.disposed) console.warn(`Venue GLB fallback (${key}):`, err);
          this.venuePromises.delete(key);
          resolve(null);
        }
      );
    });

    this.venuePromises.set(key, promise);
    return promise;
  }

  isActiveVenueLoaded() {
    return this.venues.has(this.currentKey);
  }

  getActiveParticleCount() {
    return this.particleMesh ? this.particleMesh.count : 0;
  }

  update(dt, t, smoothEnergy) {
    if (this.disposed) return;

    // 1. Update Sky, Beams & Filigree Shader Uniforms (zero allocation)
    this.skyMat.uniforms.uTime.value = t;
    this.skyMat.uniforms.uEnergy.value = smoothEnergy;

    this.centerBeamMat.uniforms.uTime.value = t;
    this.centerBeamMat.uniforms.uEnergy.value = smoothEnergy;
    this.sideBeamMat.uniforms.uTime.value = t;
    this.sideBeamMat.uniforms.uEnergy.value = smoothEnergy;

    this.filigreeMat.uniforms.uTime.value = t;
    this.filigreeMat.uniforms.uEnergy.value = smoothEnergy;

    const spec = this.getActiveSpec();
    if (!this.reducedMotion) {
      this.filigreeRing.rotation.z = t * spec.filigree.rotSpeed;
    }

    // 2. Audio-reactive venue accent light breathing
    const breath = 0.5 + 0.5 * Math.sin(t * 1.15);
    const lightBoost = 1.0 + breath * 0.06 + smoothEnergy * 0.36;
    for (let i = 0; i < this.accentLights.length; i++) {
      const a = this.accentLights[i];
      a.light.intensity = a.baseIntensity * lightBoost;
    }

    // 3. Animate loaded active venue GLB nodes & emissive glow
    const activeEntry = this.venues.get(this.currentKey);
    if (activeEntry) {
      // Smooth reveal settle on first display
      if (activeEntry.revealProgress < 1.0) {
        activeEntry.revealProgress = Math.min(1.0, activeEntry.revealProgress + dt * 2.8);
        const s = 0.988 + 0.012 * (1 - Math.pow(1 - activeEntry.revealProgress, 3));
        activeEntry.group.scale.setScalar(s);
      }

      // Music-reactive emissive glow on chandeliers, organ pipes, lanterns, braziers & sun disc
      const ems = activeEntry.emissiveMats;
      const emScale = 1.0 + breath * 0.08 + smoothEnergy * 0.48;
      for (let i = 0; i < ems.length; i++) {
        ems[i].mat.emissiveIntensity = ems[i].baseInt * emScale;
      }

      if (!this.reducedMotion) {
        const anim = activeEntry.animated;
        // Opera chandelier gentle float + majestic rotation
        for (let i = 0; i < anim.chandelier.length; i++) {
          const obj = anim.chandelier[i];
          obj.rotation.y = obj.userData._baseRotY + t * 0.065;
          obj.position.y = obj.userData._baseY + Math.sin(t * 0.85 + i) * 0.045;
        }
        // Celestial Astrolabe counter-rotating rings
        for (let i = 0; i < anim.astrolabeOuter.length; i++) {
          const obj = anim.astrolabeOuter[i];
          obj.rotation.y = obj.userData._baseRotY + t * 0.14;
          obj.rotation.z = obj.userData._baseRotZ + Math.sin(t * 0.28) * 0.12;
        }
        for (let i = 0; i < anim.astrolabeInner.length; i++) {
          const obj = anim.astrolabeInner[i];
          obj.rotation.y = obj.userData._baseRotY - t * 0.22;
          obj.rotation.x = obj.userData._baseRotX + Math.cos(t * 0.35) * 0.16;
        }
        // Qinglv Palace Lanterns gentle breeze sway (subtle around shared eaves pivot)
        for (let i = 0; i < anim.lanterns.length; i++) {
          const obj = anim.lanterns[i];
          obj.position.y = obj.userData._baseY + Math.sin(t * 1.15 + i) * 0.018;
          obj.rotation.z = obj.userData._baseRotZ + Math.sin(t * 0.85 + i * 1.1) * 0.005;
          obj.rotation.x = obj.userData._baseRotX + Math.cos(t * 0.68 + i * 0.7) * 0.004;
        }
        // Sunset SunDisc / Cathedral MoonEmblem subtle harmonic pulse
        for (let i = 0; i < anim.sunDisc.length; i++) {
          const obj = anim.sunDisc[i];
          const pulse = 1.0 + breath * 0.014 + smoothEnergy * 0.036;
          obj.scale.set(
            obj.userData._baseScaleX * pulse,
            obj.userData._baseScaleY * pulse,
            obj.userData._baseScaleZ * pulse
          );
        }
        // Brazier flames gentle warm vertical flicker
        for (let i = 0; i < anim.flames.length; i++) {
          const obj = anim.flames[i];
          const fl = 0.96 + 0.06 * Math.sin(t * 5.2 + i * 1.7) + smoothEnergy * 0.11;
          obj.scale.set(
            obj.userData._baseScaleX,
            obj.userData._baseScaleY * fl,
            obj.userData._baseScaleZ
          );
        }
      }
    }

    // 4. Update single-draw-call InstancedMesh ambient particles (zero per-frame alloc)
    this._updateParticles(dt, t, smoothEnergy);
  }

  _updateParticles(dt, t, smoothEnergy) {
    const count = this.particleMesh.count;
    const dummy = this._dummyObj;
    const mode = this._particleMode;
    const sx = this._particleBaseScale[0];
    const sy = this._particleBaseScale[1];
    const sz = this._particleBaseScale[2];
    const energyLift = 1.0 + smoothEnergy * 0.55;
    const motionScale = this.reducedMotion ? 0.08 : 1.0;

    for (let i = 0; i < count; i++) {
      const r = this._pRadius[i];
      const sp = this._pSpeed[i];
      const ph = this._pPhase[i];
      const szMul = this._pSize[i];

      let h = this._pHeight[i];
      let ang = this._pAngle[i];

      if (mode === 'petal') {
        // Gothic crimson-gold lycoris petals: slow spiral descent + graceful flutter
        h -= dt * 0.038 * sp * motionScale;
        if (h < 0) h += 1.0;
        ang += dt * 0.045 * sp * motionScale;
      } else if (mode === 'starlight') {
        // Moonlit starlight motes: serene slow orbit + gentle upward float
        h += dt * 0.022 * sp * motionScale;
        if (h > 1.0) h -= 1.0;
        ang += dt * 0.032 * sp * motionScale;
      } else if (mode === 'leaf') {
        // Qinglv jade bamboo leaves: gentle diagonal breeze drift
        h -= dt * 0.030 * sp * motionScale;
        if (h < 0) h += 1.0;
        ang += dt * 0.068 * sp * motionScale;
      } else {
        // Sunset warm embers: steady buoyant updraft with swirl
        h += dt * 0.056 * sp * energyLift * motionScale;
        if (h > 1.0) h -= 1.0;
        ang -= dt * 0.042 * sp * motionScale;
      }

      this._pHeight[i] = h;
      this._pAngle[i] = ang;

      const wobble = Math.sin(t * (0.9 + sp * 0.5) + ph) * 0.24;
      const curR = r + wobble;
      const y = STAGE_Y + 0.35 + h * 5.45;
      const x = Math.cos(ang) * curR;
      const z = Math.sin(ang) * curR - 1.65; // frame the concert hall & sides without crossing close to the lens

      // Smooth fade at top & bottom vertical bounds (and softly fade any particle drifting near front camera)
      const boundFade = Math.min(1.0, h * 7.0) * Math.min(1.0, (1.0 - h) * 7.0);
      const frontFade = z > 1.6 ? Math.max(0.0, 1.0 - (z - 1.6) * 0.65) : 1.0;
      const twinkle = mode === 'starlight'
        ? (0.65 + 0.35 * Math.sin(t * 2.4 * sp + ph))
        : (0.86 + 0.14 * Math.sin(t * 1.5 + ph));
      const finalMul = szMul * boundFade * frontFade * twinkle * (1.0 + smoothEnergy * 0.18);

      dummy.position.set(x, y, z);
      if (mode === 'petal' || mode === 'leaf') {
        dummy.rotation.set(
          t * 0.85 * sp + ph,
          ang + t * this._pSpin[i],
          Math.sin(t * 1.3 + ph) * 0.65
        );
      } else {
        dummy.rotation.set(t * 0.5 + ph, ang, t * 0.4);
      }
      dummy.scale.set(sx * finalMul, sy * finalMul, sz * finalMul);
      dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, dummy.matrix);
    }

    this.particleMesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    if (this._prefetchTimer !== null) {
      clearTimeout(this._prefetchTimer);
      this._prefetchTimer = null;
    }
    try {
      this.rootGroup.traverse(obj => {
        if (obj.geometry && typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
        for (let i = 0; i < mats.length; i++) {
          const mat = mats[i];
          for (const val of Object.values(mat)) {
            if (val && typeof val === 'object' && val.isTexture && typeof val.dispose === 'function') {
              val.dispose();
            }
          }
          mat.dispose?.();
        }
      });
      this.scene.remove(this.rootGroup);
      this.venues.clear();
      this.venuePromises.clear();
    } catch {}
  }
}
