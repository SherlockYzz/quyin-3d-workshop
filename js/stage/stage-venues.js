/**
 * Grand Concert Hall 3D Venue Engine (`StageVenueController` — v4.2):
 * - Manages 6 distinct architectural 3D concert hall venues (Draco GLBs, on-demand lazy loading):
 *   1. `gold`            -> `./assets/stages/phrolova_opera.glb`   (绯红殿 · 弗洛洛交响演奏厅)
 *   2. `moon_sakura`     -> `./assets/stages/moonlit_sakura.glb`   (胧月樱 · 晚樱听泉台)
 *   3. `mirror_lake`     -> `./assets/stages/mirror_lake.glb`      (镜星海 · 银河水上演奏台)
 *   4. `emerald`         -> `./assets/stages/qinglv_pavilion.glb`  (青绿亭 · 千里江山国乐亭)
 *   5. `spring_sakura`   -> `./assets/stages/spring_sakura.glb`    (落樱阁 · 暖阳樱吹雪)
 *   6. `baroque_library` -> `./assets/stages/baroque_library.glb`  (书韵殿 · 巴洛克典藏乐厅)
 * - Strict performance & VRAM budget:
 *   * The instrument gets first access to the shared Draco decoder.
 *   * LRU GPU cache retains 6 venues on desktop and at most 2 loaded venues on mobile (`<= 820px`); switching past the cap
 *     disposes the oldest venue's geometries, materials, and textures automatically.
 *   * Intent prefetch warms the byte cache; sustained desktop hover can decode the selected hall.
 * - Procedural atmospheric sky dome shader (Milky Way galaxy, soft full moon, crescent moon, sunlit spring clouds)
 * - Custom Mirror Lake starlight reflection & concentric golden water-ripple shader (`mirror_lake`)
 * - Fresnel-faded additive volumetric light shafts (3 cones) + filigree resonance ring + single-draw-call InstancedMesh particles
 */

import * as THREE from 'three';

const STAGE_Y = -0.58;
const TWO_PI = Math.PI * 2;
const DESKTOP_CACHED_VENUES = 6;
const MOBILE_CACHED_VENUES = 2;

const THEME_ALIASES = {
  gold: 'gold',
  opera: 'gold',
  moon_sakura: 'moon_sakura',
  moonlit_sakura: 'moon_sakura',
  mirror_lake: 'mirror_lake',
  moonlight: 'mirror_lake', // Smooth migration for legacy saved preferences
  moon: 'mirror_lake',
  emerald: 'emerald',
  jade: 'emerald',
  spring_sakura: 'spring_sakura',
  sunset: 'spring_sakura',  // Smooth migration for legacy saved preferences
  baroque_library: 'baroque_library',
  library: 'baroque_library'
};

export function normalizeVenueKey(key) {
  return Object.prototype.hasOwnProperty.call(THEME_ALIASES, key) ? THEME_ALIASES[key] : 'gold';
}

export const VENUE_SPECS = {
  gold: {
    id: 'gold',
    name: '绯红殿',
    fullName: '绯红殿 · 弗洛洛交响演奏厅',
    glbUrl: './assets/stages/phrolova_opera.glb',
    fogColor: 0x0e040a,
    fogDensity: 0.0175,
    exposure: 1.04,
    useMirrorLake: false,
    stagePalette: {
      bg: 0x080209,
      floor: 0x130811,
      dais: 0x190c16,
      ring: 0xebb85c,
      accent: 0xf2345e,
      hemiSky: 0xc28ea0,
      hemiGround: 0x16050d,
      hemiInt: 0.34,
      envInt: 1.08,
      keyColor: 0xffebd0,
      keyInt: 2.15,
      keyPos: [3.5, 6.0, 4.4],
      rimColor: 0xe62e58,
      rimInt: 1.72,
      rimPos: [-4.8, 3.9, -3.8],
      fillColor: 0xe8a454,
      fillInt: 0.50,
      warmColor: 0xffc268,
      warmInt: 1.38
    },
    sky: {
      zenith: 0x050209,
      mid: 0x190611,
      horizon: 0x3b0e1e,
      ground: 0x0a0308,
      horizonGlow: 0.16,
      backGlow: 0xc9284c,
      backGlowStrength: 0.52,
      glowElev: 0.20,
      starIntensity: 0.26,
      auraIntensity: 0.30,
      moonMode: 0.0,
      milkyWay: 0.0,
      dayCloud: 0.0,
      dawnMist: 0.0
    },
    beams: {
      layout: 'default',
      centerColor: 0xffe4b2,
      centerOpacity: 0.125,
      sideColor: 0xe42a56,
      sideOpacity: 0.108,
      slant: 0.0
    },
    accentLights: [
      { pos: [-5.6, 2.8, -4.2], color: 0xd81848, intensity: 7.2, distance: 16 },
      { pos: [5.6, 2.8, -4.2],  color: 0xe89634, intensity: 6.5, distance: 16 },
      { pos: [0.0, 4.8, -5.8],  color: 0xff8756, intensity: 5.2, distance: 16 }
    ],
    filigree: {
      primary: 0xf2c166,
      secondary: 0xee3862,
      opacity: 0.38,
      rotSpeed: 0.022
    },
    particles: {
      mode: 'petal',
      colors: [0xff2e58, 0xe81e46, 0xff8098, 0xffd170],
      scale: [0.078, 0.030, 0.032],
      opacity: 0.90
    }
  },

  moon_sakura: {
    id: 'moon_sakura',
    name: '胧月樱',
    fullName: '胧月夜樱庭 · 晚樱听泉台',
    glbUrl: './assets/stages/moonlit_sakura.glb',
    fogColor: 0x090f28,
    fogDensity: 0.0102,
    exposure: 1.03,
    useMirrorLake: false,
    stagePalette: {
      bg: 0x040718,
      floor: 0x140f20,
      dais: 0x1e1324,
      ring: 0xf4be74,
      accent: 0xff7eb8,
      hemiSky: 0x6280cc,
      hemiGround: 0x120a1a,
      hemiInt: 0.30,
      envInt: 1.04,
      keyColor: 0xffe4d4,
      keyInt: 1.92,
      keyPos: [3.4, 5.6, 4.4],
      rimColor: 0x76a8ff,
      rimInt: 1.62,
      rimPos: [-5.2, 5.0, -4.6],
      fillColor: 0xff76b8,
      fillInt: 0.56,
      warmColor: 0xffb260,
      warmInt: 1.48
    },
    sky: {
      zenith: 0x030718,
      mid: 0x0c163a,
      horizon: 0x1d2350,
      ground: 0x050918,
      horizonGlow: 0.12,
      backGlow: 0x7268e0,
      backGlowStrength: 0.34,
      glowElev: 0.16,
      starIntensity: 0.78,
      auraIntensity: 0.34,
      moonMode: 1.0, // Soft luminous full moon with misty layered night clouds upper-left (zero spikes!)
      milkyWay: 0.0,
      dayCloud: 0.0,
      dawnMist: 0.0
    },
    beams: {
      layout: 'moonlight',
      centerColor: 0xc4dfff,
      centerOpacity: 0.118,
      sideColor: 0xff82c2,
      sideOpacity: 0.095,
      slant: 0.16
    },
    accentLights: [
      { pos: [-4.6, 1.9, -3.2], color: 0xff982e, intensity: 8.2, distance: 15, flicker: 0.05 },
      { pos: [4.6, 1.9, -3.2],  color: 0xff982e, intensity: 8.2, distance: 15, flicker: 0.05 },
      { pos: [-2.6, 4.8, -5.4], color: 0x7ca4ff, intensity: 4.2, distance: 14 }
    ],
    filigree: {
      primary: 0xf6c278,
      secondary: 0xff7eb8,
      opacity: 0.32,
      rotSpeed: 0.018
    },
    particles: {
      mode: 'sakura_firefly',
      colors: [0xffb0d4, 0xffd6ea, 0xff86c0, 0xffdc66],
      scale: [0.072, 0.028, 0.032],
      opacity: 0.92
    }
  },

  mirror_lake: {
    id: 'mirror_lake',
    name: '镜星海',
    fullName: '镜湖星海 · 银河水上演奏台',
    glbUrl: './assets/stages/mirror_lake.glb',
    fogColor: 0x0a1638,
    fogDensity: 0.0042, // Dreamy luminescent sapphire starlight lake — crisp mountains + glowing cosmos!
    exposure: 1.10,
    useMirrorLake: true,
    stagePalette: {
      bg: 0x04091c,
      floor: 0x081230,
      dais: 0x0b1120,
      ring: 0xffd482,
      accent: 0x82d0ff,
      hemiSky: 0x72a0ec,
      hemiGround: 0x08122a,
      hemiInt: 0.40,
      envInt: 1.20,
      keyColor: 0xebf4ff,
      keyInt: 2.26,
      keyPos: [3.6, 5.8, 4.4],
      rimColor: 0x8a92ff,
      rimInt: 1.98,
      rimPos: [4.6, 4.4, -4.6],
      fillColor: 0x62b8ff,
      fillInt: 0.66,
      warmColor: 0xffcc74,
      warmInt: 1.65
    },
    sky: {
      zenith: 0x03081c,
      mid: 0x0a1842,
      horizon: 0x14285c,
      ground: 0x050d24,
      horizonGlow: 0.10,
      backGlow: 0x5c80f6,
      backGlowStrength: 0.38,
      glowElev: 0.16,
      starIntensity: 1.04,
      auraIntensity: 0.34,
      moonMode: 2.0, // Crisp silver-gold crescent moon upper-right right inside player camera!
      milkyWay: 0.86,
      dayCloud: 0.0,
      dawnMist: 0.0
    },
    beams: {
      layout: 'default',
      centerColor: 0xd4eaff,
      centerOpacity: 0.108,
      sideColor: 0x9c82ff,
      sideOpacity: 0.090,
      slant: 0.0
    },
    accentLights: [
      { pos: [-5.2, 1.5, -1.6], color: 0xffa652, intensity: 11.5, distance: 17 },
      { pos: [5.2, 1.5, -1.6],  color: 0xff88bc, intensity: 11.5, distance: 17 },
      { pos: [0.0, 4.4, -6.6],  color: 0x76a6ff, intensity: 10.0, distance: 18 }
    ],
    filigree: {
      primary: 0xffd482,
      secondary: 0x82d0ff,
      opacity: 0.14,
      rotSpeed: -0.018
    },
    particles: {
      mode: 'starlight',
      colors: [0xc4ecff, 0xe0ccff, 0xfff4d4, 0x84d2ff],
      scale: [0.046, 0.046, 0.046],
      opacity: 0.94
    }
  },

  emerald: {
    id: 'emerald',
    name: '青绿亭',
    fullName: '青绿亭 · 千里江山国乐亭',
    glbUrl: './assets/stages/qinglv_pavilion.glb',
    fogColor: 0x163434,
    fogDensity: 0.0102, // Poetic Song-dynasty emerald-twilight silk mist (zero chalky white marble!)
    exposure: 1.00,
    useMirrorLake: false,
    stagePalette: {
      bg: 0x0a2026,
      floor: 0x0e1f22,
      dais: 0x142a2d,
      ring: 0x5eead4,
      accent: 0xf4c872,
      hemiSky: 0x84bab0,
      hemiGround: 0x12221c,
      hemiInt: 0.34,
      envInt: 1.00,
      keyColor: 0xffecc8,
      keyInt: 1.85,
      keyPos: [3.8, 5.8, 4.2],
      rimColor: 0x4ee2c4,
      rimInt: 1.48,
      rimPos: [-4.6, 4.2, -4.4],
      fillColor: 0xeeb25c,
      fillInt: 0.52,
      warmColor: 0xffc66c,
      warmInt: 1.32
    },
    sky: {
      zenith: 0x325f7c,
      mid: 0x64a49f,
      horizon: 0xc1cdae,
      ground: 0x0c1f22,
      horizonGlow: 0.22, // Subtle luminous celadon-gold twilight dawn ribbon
      backGlow: 0xf8d890,
      backGlowStrength: 0.22,
      glowElev: 0.14,
      starIntensity: 0,
      auraIntensity: 0.18,
      moonMode: 0.0,
      milkyWay: 0.0,
      dayCloud: 0.0,
      dawnMist: 0.72 // Song-dynasty painted silk cloud scrolls!
    },
    beams: {
      layout: 'default',
      centerColor: 0xffeec0,
      centerOpacity: 0.118,
      sideColor: 0x64e8c8,
      sideOpacity: 0.092,
      slant: 0.16
    },
    accentLights: [
      { pos: [-5.0, 2.6, -3.6], color: 0xff9830, intensity: 7.8, distance: 15 },
      { pos: [5.0, 2.6, -3.6],  color: 0xff9830, intensity: 7.8, distance: 15 },
      { pos: [0.0, 3.8, -5.4],  color: 0x82deca, intensity: 5.5, distance: 15 }
    ],
    filigree: {
      primary: 0x5eead4,
      secondary: 0xf4c872,
      opacity: 0.34,
      rotSpeed: 0.016
    },
    particles: {
      mode: 'jade_motes',
      colors: [0x6cf0cc, 0xa4f6dc, 0xffde84, 0xe4faf0],
      scale: [0.080, 0.025, 0.025],
      opacity: 0.88
    }
  },

  spring_sakura: {
    id: 'spring_sakura',
    name: '落樱阁',
    fullName: '落樱春回廊 · 暖阳樱吹雪',
    glbUrl: './assets/stages/spring_sakura.glb',
    fogColor: 0x8c5268,
    fogDensity: 0.0082, // Makoto Shinkai golden-hour dusk rose-lavender cherry blossom dream!
    exposure: 1.01,
    useMirrorLake: false,
    stagePalette: {
      bg: 0x3b203a,
      floor: 0x422120,
      dais: 0x542b26,
      ring: 0xf4c06c,
      accent: 0xff82b6,
      hemiSky: 0xe6afc6,
      hemiGround: 0x3a1c1c,
      hemiInt: 0.36,
      envInt: 1.02,
      keyColor: 0xffe0c0,
      keyInt: 1.92,
      keyPos: [4.0, 5.8, 4.2],
      rimColor: 0xff82b8,
      rimInt: 1.58,
      rimPos: [-4.8, 4.4, -4.4],
      fillColor: 0xffaa68,
      fillInt: 0.56,
      warmColor: 0xffb66e,
      warmInt: 1.38
    },
    sky: {
      zenith: 0x6572b0,
      mid: 0xb695c4,
      horizon: 0xf9c7a9,
      ground: 0x422228,
      horizonGlow: 0.08,
      backGlow: 0xffa878,
      backGlowStrength: 0.19,
      glowElev: 0.17,
      starIntensity: 0,
      auraIntensity: 0.22,
      moonMode: 0.0,
      milkyWay: 0.0,
      dayCloud: 0.82,
      dawnMist: 0.0
    },
    beams: {
      layout: 'default',
      centerColor: 0xffdca8,
      centerOpacity: 0.115,
      sideColor: 0xff94be,
      sideOpacity: 0.090,
      slant: 0.24
    },
    accentLights: [
      { pos: [-5.2, 2.7, -3.4], color: 0xff984e, intensity: 7.4, distance: 15 },
      { pos: [5.2, 2.7, -3.4],  color: 0xff6ea8, intensity: 7.4, distance: 15 },
      { pos: [0.0, 6.1, -6.2],  color: 0xffcb9a, intensity: 4.8, distance: 14 }
    ],
    filigree: {
      primary: 0xf4c06c,
      secondary: 0xff82b6,
      opacity: 0.32,
      rotSpeed: 0.020
    },
    particles: {
      mode: 'sakura_snow',
      colors: [0xffaad0, 0xffd0e4, 0xffeef6, 0xff86b8],
      scale: [0.078, 0.028, 0.034],
      opacity: 0.92
    }
  },

  baroque_library: {
    id: 'baroque_library',
    name: '书韵殿',
    fullName: '烛光书韵殿 · 巴洛克典藏乐厅',
    glbUrl: './assets/stages/baroque_library.glb',
    fogColor: 0x160c06,
    fogDensity: 0.0108,
    exposure: 1.03,
    useMirrorLake: false,
    stagePalette: {
      bg: 0x0e0704,
      floor: 0x1e1109,
      dais: 0x28170c,
      ring: 0xf0bc58,
      accent: 0xffc864,
      hemiSky: 0xd0a876,
      hemiGround: 0x180c06,
      hemiInt: 0.32,
      envInt: 1.08,
      keyColor: 0xffdea2,
      keyInt: 1.98,
      keyPos: [2.8, 6.2, 3.8],
      rimColor: 0xffae44,
      rimInt: 1.65,
      rimPos: [-3.8, 5.2, -5.2],
      fillColor: 0xa48460,
      fillInt: 0.42,
      warmColor: 0xffb24c,
      warmInt: 1.52
    },
    sky: {
      zenith: 0x100804,
      mid: 0x281409,
      horizon: 0x623612,
      ground: 0x0e0704,
      horizonGlow: 0.20,
      backGlow: 0xffc45c,
      backGlowStrength: 0.62,
      glowElev: 0.28,
      starIntensity: 0.0,
      auraIntensity: 0.14,
      moonMode: 0.0,
      milkyWay: 0.0,
      dayCloud: 0.0,
      dawnMist: 0.0
    },
    beams: {
      layout: 'clerestory', // 3 dramatic angled golden-hour Tyndall shafts from arched clerestory windows!
      centerColor: 0xffe094,
      centerOpacity: 0.178,
      sideColor: 0xffbe5c,
      sideOpacity: 0.138,
      slant: 0.24
    },
    accentLights: [
      { pos: [-5.4, 2.4, -3.4], color: 0xff8e24, intensity: 8.8,  distance: 16, flicker: 0.08 },
      { pos: [5.4, 2.4, -3.4],  color: 0xff8e24, intensity: 8.8,  distance: 16, flicker: 0.08 },
      { pos: [0.0, 5.2, -6.2],  color: 0xffcc6c, intensity: 7.5, distance: 17, flicker: 0.03 }
    ],
    filigree: {
      primary: 0xf2be5c,
      secondary: 0xffd682,
      opacity: 0.32,
      rotSpeed: 0.014
    },
    particles: {
      mode: 'gold_dust',
      colors: [0xffe498, 0xffc65e, 0xfff2c8, 0xebac44],
      scale: [0.038, 0.038, 0.038],
      opacity: 0.90
    }
  }
};

// ============================================================
// LIGHTWEIGHT PROCEDURAL SHADERS (Zero Textures, 1 Draw Call Each)
// ============================================================

const SKY_VERT = /* glsl */ `
varying vec3 vRay;
void main() {
  // Camera-centred skybox: pin depth to the far plane so opaque surfaces
  // reject the expensive sky fragment shader even during long orbit shots.
  vRay = position;
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = clip.xyww;
}
`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uMidColor;
uniform vec3 uHorizonColor;
uniform vec3 uGroundColor;
uniform float uHorizonGlow;
uniform vec3 uBackGlowColor;
uniform float uBackGlowStrength;
uniform float uGlowElev;
uniform float uStarIntensity;
uniform float uAuraIntensity;
uniform float uMoonMode;   // 0=none, 1=full moon upper-left, 2=crescent moon upper-right
uniform float uMilkyWay;   // 0..1 diagonal violet-cyan-gold galaxy band
uniform float uDayCloud;   // 0..1 warm sunlit pastel spring clouds (zero sun disc!)
uniform float uDawnMist;   // 0..1 Song-dynasty celadon-gold dawn silk haze
uniform float uTime;
uniform float uEnergy;
varying vec3 vRay;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = p * 2.04 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v * (15.0 / 14.0);
}

void main() {
  vec3 dir = normalize(vRay);
  float y = dir.y;
  // Visual horizon sits slightly below 0.0 where distant lake & mountain bases meet sky
  float hy = y + 0.065;

  // Vertical atmospheric dome gradient
  vec3 col;
  if (hy < 0.0) {
    col = mix(uHorizonColor, uGroundColor, smoothstep(0.0, 0.32, -hy));
  } else {
    float t1 = smoothstep(0.0, 0.22, hy);
    float t2 = smoothstep(0.18, 0.68, hy);
    col = mix(uHorizonColor, uMidColor, t1);
    col = mix(col, uZenithColor, t2);
  }

  // Controlled horizon atmospheric mist ribbon (suppressed on mirror_lake -> zero white band!)
  if (uHorizonGlow > 0.005) {
    float horizonBand = exp(-abs(hy - 0.02) * 11.0);
    col += uHorizonColor * horizonBand * uHorizonGlow;
  }

  // Theatrical rear-stage glow halo behind -Z backdrop
  vec3 glowDir = normalize(vec3(0.0, uGlowElev, -1.0));
  float gDot = max(0.0, dot(dir, glowDir));
  float backGlow = pow(gDot, 5.0) * 0.55 + pow(gDot, 16.0) * 0.45;
  col += uBackGlowColor * backGlow * (uBackGlowStrength + uEnergy * 0.12);

  // Continuous world-space coordinates across both sides of the panorama.
  // atan jumps by 2*pi behind the player and would cut the cloud noise.
  float az = dir.x;
  float depth = 1.0 + dir.z;

  // Subtle flowing atmospheric drapery / aurora ribbons
  if (uAuraIntensity > 0.01 && hy > 0.0) {
    float ribbon = sin(az * 3.8 + depth * 2.4 + uTime * 0.14 + y * 5.2) * 0.5 + 0.5;
    float ribbonMask = smoothstep(0.0, 0.22, hy) * (1.0 - smoothstep(0.16, 0.68, hy));
    col += uBackGlowColor * ribbon * ribbonMask * uAuraIntensity * 0.14;
  }

  // Song-dynasty "千里江山" luminous pale gold-jade dawn silk mist scrolls (emerald)
  if (uDawnMist > 0.01 && hy > -0.02 && hy < 0.46) {
    vec2 muv = vec2(az * 2.1 + uTime * 0.007, hy * 6.8 + depth * 1.7);
    float m1 = fbm(muv);
    float m2 = fbm(muv * 2.1 + vec2(4.3 - uTime * 0.005, 1.7));
    float mistLayer = smoothstep(0.36, 0.78, m1 * 0.65 + m2 * 0.35);
    float elevFade = smoothstep(-0.01, 0.09, hy) * (1.0 - smoothstep(0.08, 0.46, hy));
    vec3 silkJade = vec3(0.76, 0.88, 0.82);
    vec3 silkGold = vec3(0.95, 0.88, 0.68);
    vec3 mistCol = mix(silkJade, silkGold, (1.0 - smoothstep(0.02, 0.18, hy)) * (0.45 + 0.55 * m2));
    col = mix(col, mistCol, mistLayer * elevFade * 0.52 * uDawnMist);
    // Gentle pale gold-jade horizon haze band (zero sun disc!)
    float dawnBand = exp(-abs(hy - 0.03) * 14.0) * (0.65 + 0.35 * pow(max(0.0, -dir.z), 2.0));
    col += vec3(0.88, 0.85, 0.66) * dawnBand * 0.26 * uDawnMist;
  }

  // Warm sunlit pastel spring clouds for Spring Sakura (STRICTLY ZERO sun disc or spikes!)
  if (uDayCloud > 0.01 && hy > 0.0 && hy < 0.75) {
    vec2 cuv = vec2(az * 2.0 + uTime * 0.009, hy * 4.8 + depth * 1.5);
    float cl1 = fbm(cuv);
    float cl2 = fbm(cuv * 2.2 + vec2(-uTime * 0.006, 2.4));
    float billow = cl1 * 0.68 + cl2 * 0.32;
    float clMask = smoothstep(0.36, 0.73, billow) * smoothstep(0.0, 0.14, hy) * (1.0 - smoothstep(0.18, 0.75, hy));
    vec3 cloudShadow = vec3(0.96, 0.72, 0.80);
    vec3 cloudLit = vec3(1.00, 0.93, 0.85);
    vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.44, 0.78, cl2 * 0.6 + cl1 * 0.4));
    col = mix(col, cloudCol, clMask * 0.62 * uDayCloud);
  }

  // Diagonal luminous violet-cyan-gold Milky Way Galaxy Band + wispy indigo night clouds (Mirror Lake)
  float mwBoost = 0.0;
  if (uMilkyWay > 0.01 && hy > -0.02) {
    // Sweeps diagonally from upper-left through center behind piano lid down to lower-right horizon
    float diag = (y - 0.075) + az * 0.42;
    float broadBand = exp(-diag * diag * 16.0) * smoothstep(0.0, 0.08, hy);
    float coreBand = exp(-diag * diag * 54.0) * smoothstep(0.0, 0.08, hy);

    // Domain-warped multi-octave cosmic nebula dust clouds
    vec2 gUv = vec2(az * 4.2 + depth * 2.7 - y * 2.6, diag * 6.5);
    float warp = vnoise(gUv * 0.85 + vec2(2.3, 5.1));
    float n1 = fbm(gUv + vec2(warp * 1.15, -warp * 0.85));
    float n2 = fbm(gUv * 2.35 + vec2(7.1, 3.4));
    float dustRift = smoothstep(0.44, 0.72, fbm(vec2(az * 5.6 - y * 3.0, diag * 14.0 + 1.9)));

    vec3 galOuter = vec3(0.32, 0.22, 0.78);  // Royal nebula violet
    vec3 galCyan  = vec3(0.34, 0.68, 1.00);  // Luminous sapphire-cyan
    vec3 galRose  = vec3(0.86, 0.52, 0.96);  // Cosmic magenta-lavender knots
    vec3 galGold  = vec3(1.00, 0.88, 0.72);  // Warm star-cluster golden core

    vec3 galCol = mix(galOuter, galCyan, smoothstep(0.32, 0.72, n1));
    galCol = mix(galCol, galRose, smoothstep(0.55, 0.86, n2) * 0.58);
    galCol = mix(galCol, galGold, smoothstep(0.62, 0.90, n1 * n2 * 1.45) * 0.65);

    float nebula = broadBand * (0.28 + 0.68 * n1) * (1.0 - dustRift * 0.52);
    float brightCore = coreBand * smoothstep(0.38, 0.82, n1 * 0.6 + n2 * 0.4) * (1.0 - dustRift * 0.38);
    col += galCol * (nebula * 0.82 + brightCore * 0.85) * uMilkyWay;
    mwBoost = clamp(broadBand * 1.3 + coreBand * 1.5, 0.0, 1.8) * uMilkyWay;

    // Delicate dark-indigo moonlit wisps flanking the lower sky (matching ref_02)
    vec2 wUv = vec2(az * 3.2 + uTime * 0.005, hy * 9.0 + depth * 2.5);
    float wisp = smoothstep(0.52, 0.84, vnoise(wUv));
    float wispMask = smoothstep(0.01, 0.09, hy) * (1.0 - smoothstep(0.08, 0.28, hy)) * smoothstep(0.18, 0.52, abs(az));
    col = mix(col, vec3(0.20, 0.34, 0.64), wisp * wispMask * 0.34 * uMilkyWay);
  }

  // Two-tier procedural twinkling starfield (dense cosmic dust + crisp sparkling hero stars)
  if (uStarIntensity > 0.01 && hy > 0.0) {
    float elevMask = smoothstep(0.0, 0.075, hy);

    // Tier 1: Fine dense starfield (denser inside Milky Way band)
    vec3 cell1 = floor(dir * 150.0);
    float r1 = hash31(cell1);
    float thresh1 = mix(0.974, 0.928, clamp(mwBoost * 0.65, 0.0, 1.0));
    if (r1 > thresh1) {
      vec3 c1 = normalize(cell1 + 0.5);
      float d1 = length(dir - c1) * 150.0;
      float s1 = 1.0 - smoothstep(0.03, 0.40, d1);
      float tw1 = 0.62 + 0.38 * sin(uTime * (1.3 + fract(r1 * 83.1) * 2.4) + r1 * 62.83);
      vec3 tint1 = mix(vec3(0.76, 0.88, 1.0), vec3(1.0, 0.92, 0.82), fract(r1 * 41.3));
      col += tint1 * s1 * tw1 * elevMask * uStarIntensity * (0.72 + mwBoost * 0.42);
    }

    // Tier 2: Bright hero stars with subtle twinkle
    vec3 cell2 = floor(dir * 66.0);
    float r2 = hash31(cell2);
    if (r2 > 0.986) {
      vec3 c2 = normalize(cell2 + 0.5);
      float d2 = length(dir - c2) * 66.0;
      float core2 = 1.0 - smoothstep(0.02, 0.32, d2);
      float glow2 = exp(-d2 * 4.2) * 0.42;
      float tw2 = 0.68 + 0.32 * sin(uTime * (1.6 + fract(r2 * 67.3) * 2.1) + r2 * 47.1);
      vec3 tint2 = mix(vec3(0.84, 0.94, 1.0), vec3(1.0, 0.94, 0.82), fract(r2 * 29.7));
      col += tint2 * (core2 + glow2) * tw2 * elevMask * uStarIntensity * 1.18;
    }
  }

  // Lunar Disks (Mode 1: Full Moon + misty layered clouds upper-left; Mode 2: Crescent Moon upper-right)
  if (uMoonMode > 0.5) {
    if (uMoonMode < 1.5) {
      // Full Moon framed cleanly inside upper-left of player sky (ref_01_moonlit_sakura)
      vec3 moonDir = normalize(vec3(-0.330, 0.122, -0.936));
      vec3 mRight = normalize(cross(vec3(0.0, 1.0, 0.0), moonDir));
      vec3 mUp = cross(moonDir, mRight);
      vec3 diff = dir - moonDir;
      vec2 mUv = vec2(dot(diff, mRight), dot(diff, mUp));
      float ang = acos(clamp(dot(dir, moonDir), -1.0, 1.0));

      // Layered silvery-blue atmospheric halo (zero spikes or hard rings!)
      float halo = exp(-ang * 6.8) * 0.46 + exp(-ang * 2.4) * 0.15;
      col += vec3(0.46, 0.62, 0.96) * halo;

      // Crisp-yet-soft lunar disc with realistic tangent-space lunar maria
      float disc = 1.0 - smoothstep(0.043, 0.049, ang);
      if (disc > 0.001) {
        float m1 = fbm(mUv * 36.0 + vec2(3.1, 1.7));
        float m2 = fbm(mUv * 72.0 + vec2(-2.4, 4.9));
        float maria = smoothstep(0.30, 0.78, m1 * 0.72 + m2 * 0.28);
        float limb = 1.0 - smoothstep(0.018, 0.049, ang);
        vec3 moonCol = mix(vec3(0.76, 0.83, 0.96), vec3(0.99, 0.99, 1.00), 0.42 + 0.58 * maria);
        moonCol *= (0.88 + 0.16 * limb);
        col = mix(col, moonCol, disc);
      }

      // Soft layered misty indigo clouds drifting around & gently veiling the moon's lower rim
      vec2 mcUv = vec2(az * 2.8 + uTime * 0.008, hy * 7.2 + depth * 2.0);
      float mc = fbm(mcUv) * 0.65 + fbm(mcUv * 2.3 + vec2(5.2, -1.3)) * 0.35;
      float mcMask = smoothstep(0.46, 0.82, mc) * smoothstep(0.02, 0.11, hy) * (1.0 - smoothstep(0.12, 0.36, hy));
      float moonRimLit = exp(-ang * 4.5);
      vec3 nightCloudCol = mix(vec3(0.07, 0.12, 0.28), vec3(0.56, 0.68, 0.94), moonRimLit * 0.85);
      col = mix(col, nightCloudCol, mcMask * 0.54);
    } else {
      // Crisp Silver-Gold Crescent Moon framed cleanly inside upper-right of player sky (ref_02_mirror_lake)
      vec3 moonDir = normalize(vec3(0.340, 0.122, -0.932));
      vec3 mRight = normalize(cross(vec3(0.0, 1.0, 0.0), moonDir));
      vec3 mUp = cross(moonDir, mRight);
      vec3 diff = dir - moonDir;
      vec2 mUv = vec2(dot(diff, mRight), dot(diff, mUp));

      float rOuter = length(mUv);
      float rInner = length(mUv - vec2(-0.0115, 0.0075));
      float angA = acos(clamp(dot(dir, moonDir), -1.0, 1.0));
      float halo = exp(-angA * 10.5) * 0.34 + exp(-angA * 3.8) * 0.10;
      float discA = 1.0 - smoothstep(0.0345, 0.038, rOuter);
      float discB = 1.0 - smoothstep(0.0310, 0.0345, rInner);
      float crescent = angA < 0.1 ? clamp(discA - discB, 0.0, 1.0) : 0.0;

      col += vec3(0.54, 0.72, 1.00) * halo;
      vec3 cresCol = mix(vec3(0.95, 0.96, 1.0), vec3(1.0, 0.96, 0.84), smoothstep(-0.02, 0.03, mUv.x));
      col = mix(col, cresCol, crescent);
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

// Custom Mirror Starlight Lake Physically-Aligned Reflection & Golden Ripple Shader (1 Draw Call!)
const MIRROR_LAKE_VERT = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const MIRROR_LAKE_FRAG = /* glsl */ `
uniform float uTime;
uniform float uEnergy;
uniform float uScale;
varying vec3 vWorldPos;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = p * 2.05 + vec2(11.3, 27.9);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 p = vWorldPos.xz;
  float r = length(p);

  // View vector & delicate glossy water normal micro-ripples
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float rippleRing = sin(r * 5.2 - uTime * 1.15) * 0.008;
  float w1 = vnoise(p * 1.65 + vec2(uTime * 0.10, -uTime * 0.08)) - 0.5;
  float w2 = vnoise(p * 4.40 + vec2(-uTime * 0.14, uTime * 0.11)) - 0.5;
  float scanRipple = sin(p.y * 18.0 + uTime * 1.8 + w1 * 6.0) * 0.0045;
  vec3 waterN = normalize(vec3(w1 * 0.022 + w2 * 0.011, 1.0, rippleRing + w2 * 0.016 + scanRipple));

  // Physically aligned reflected sky ray (scaled gently in pitch so moon & Milky Way shine crisply on lake)
  vec3 R = reflect(viewDir, waterN);
  vec3 skyDir = normalize(vec3(R.x, max(0.002, R.y * 0.72), R.z));
  float ry = skyDir.y;
  float az = skyDir.x;

  // Deep obsidian-sapphire base + reflected midnight sky dome
  vec3 obsidianBase = vec3(0.012, 0.026, 0.072);
  vec3 reflSky = mix(vec3(0.048, 0.105, 0.265), vec3(0.018, 0.046, 0.138), smoothstep(0.0, 0.24, ry));
  float fresnel = mix(0.52, 0.94, pow(1.0 - max(0.0, -viewDir.y), 2.6));
  vec3 col = mix(obsidianBase, reflSky, fresnel);

  // Reflected diagonal violet-cyan-rose Milky Way nebula (aligned to SKY_FRAG!)
  float diag = (ry - 0.075) + az * 0.42;
  float broadBand = exp(-diag * diag * 15.0) * smoothstep(2.4, 4.0, r);
  float coreBand = exp(-diag * diag * 48.0) * smoothstep(2.4, 4.0, r);
  vec2 gUv = vec2(az * 4.2 + (1.0 + skyDir.z) * 2.7 - ry * 2.6, diag * 6.5);
  float n1 = fbm(gUv + vec2(w1 * 0.35, -w2 * 0.25));
  float n2 = vnoise(gUv * 2.2 + vec2(7.1, 3.4));
  vec3 galCol = mix(vec3(0.32, 0.22, 0.78), vec3(0.34, 0.70, 1.00), smoothstep(0.30, 0.72, n1));
  galCol = mix(galCol, vec3(0.88, 0.56, 0.98), smoothstep(0.54, 0.85, n2) * 0.52);
  col += galCol * (broadBand * (0.24 + 0.46 * n1) + coreBand * 0.40) * fresnel;

  // Reflected crisp silver-gold crescent moon with subtle horizontal water-ripple slices (ref_02!)
  if (skyDir.z < 0.0) {
    vec3 moonDir = normalize(vec3(0.340, 0.122, -0.932));
    vec3 mRight = normalize(cross(vec3(0.0, 1.0, 0.0), moonDir));
    vec3 mUp = cross(moonDir, mRight);
    vec3 diff = skyDir - moonDir;
    vec2 mUv = vec2(dot(diff, mRight), dot(diff, mUp));
    mUv.x += scanRipple * 1.45;
    float rOuter = length(mUv);
    float rInner = length(mUv - vec2(-0.0115, 0.0075));
    float discA = 1.0 - smoothstep(0.036, 0.041, rOuter);
    float discB = 1.0 - smoothstep(0.032, 0.037, rInner);
    float crescent = clamp(discA - discB, 0.0, 1.0);
    float moonHalo = exp(-rOuter * 16.0) * 0.36 + exp(-rOuter * 5.5) * 0.12;
    float shimmerSlice = 0.76 + 0.24 * sin(p.y * 24.0 - uTime * 2.2);
    float waterMask = smoothstep(2.75, 3.25, r);
    col += vec3(0.56, 0.76, 1.0) * moonHalo * waterMask;
    col += vec3(1.0, 0.96, 0.84) * crescent * shimmerSlice * 0.92 * waterMask;
  }

  // Sparkling reflected stars across the glossy mirror lake
  vec3 sCell = floor(skyDir * 128.0);
  float sRnd = hash31(sCell);
  float sThresh = mix(0.968, 0.932, clamp(broadBand * 1.2, 0.0, 1.0));
  if (sRnd > sThresh) {
    vec3 sCtr = normalize(sCell + 0.5);
    float dS = length(skyDir - sCtr) * 128.0;
    float glint = (1.0 - smoothstep(0.02, 0.38, dS)) * (0.55 + 0.45 * sin(uTime * 2.4 + sRnd * 52.0));
    vec3 sTint = mix(vec3(0.80, 0.92, 1.0), vec3(1.0, 0.93, 0.80), fract(sRnd * 37.1));
    col += sTint * glint * 0.85 * smoothstep(2.6, 3.5, r);
  }

  // Soft warm golden-pink glow & gentle ripples across the floating lotus zone (r ≈ 5.2..10.5)
  float lotusDist = (r - 6.6) * 0.40;
  float lotusZone = exp(-lotusDist * lotusDist);
  float lotusWave = 0.55 + 0.45 * sin(atan(p.y, p.x) * 8.0 + w1 * 3.5);
  float lotusRipple = 0.72 + 0.28 * sin(r * 9.0 - uTime * 1.4);
  vec3 lotusWarm = mix(vec3(1.0, 0.66, 0.38), vec3(1.0, 0.62, 0.80), 0.42 + 0.35 * w2);
  col += lotusWarm * lotusZone * lotusWave * lotusRipple * (0.26 + uEnergy * 0.09);

  // Subtle dark mirror reflection tint directly around dais rim & delicate water caustics
  float caustic = smoothstep(0.06, 0.38, w2);
  col += vec3(0.14, 0.28, 0.58) * caustic * 0.075 * (1.0 - smoothstep(3.2, 13.0, r));

  // Three crisp luminous champagne-gold concentric water-ripple rings hugging the obsidian dais (ref_02!)
  float breath = sin(uTime * 1.35) * 0.032 + uEnergy * 0.075;
  float r1 = 1.0 - smoothstep(0.004, 0.032, abs(r - (2.98 + breath * 0.6)));
  float r2 = (1.0 - smoothstep(0.004, 0.026, abs(r - (3.52 + breath * 0.9)))) * 0.82;
  float r3 = (1.0 - smoothstep(0.004, 0.022, abs(r - (4.14 + breath * 1.2)))) * 0.60;
  float daisGlow = exp(-abs(r - 2.74) * 4.2) * 0.62;
  vec3 goldRing = vec3(1.0, 0.85, 0.48);
  col += goldRing * (r1 + r2 + r3) * (0.98 + uEnergy * 0.45);
  col += vec3(1.0, 0.75, 0.34) * daisGlow * (0.80 + uEnergy * 0.35);

  // Smooth circular alpha feather near far horizon edge so lake blends cleanly into midnight sky
  float edgeAlpha = 1.0 - smoothstep(13.6, 16.2, r / uScale);
  gl_FragColor = vec4(col, edgeAlpha);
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
  float ndv = abs(dot(normalize(vNormalView), viewDir));
  float edgeFade = pow(clamp(ndv, 0.0, 1.0), 2.15);
  float vertFade = smoothstep(0.0, 0.26, vUv.y) * (1.0 - smoothstep(0.16, 1.0, vUv.y));
  // Soft volumetric Tyndall God-ray striations (zero hard cone edges!)
  float rayA = 0.5 + 0.5 * sin(vUv.x * 18.8495 + uTime * 0.32);
  float rayB = 0.5 + 0.5 * sin(vUv.x * 31.4159 - uTime * 0.20 + vUv.y * 2.0);
  float shimmer = 0.76 + 0.24 * (rayA * 0.62 + rayB * 0.38);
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

  float ringA = 1.0 - smoothstep(0.004, 0.032, abs(nr - 0.14));
  float ringB = 1.0 - smoothstep(0.004, 0.026, abs(nr - 0.56));
  float ringC = 1.0 - smoothstep(0.004, 0.022, abs(nr - 0.88));
  float rosette = 1.0 - smoothstep(0.008, 0.045, abs(nr - (0.36 + 0.11 * cos(ang * 12.0))));
  float ticks = smoothstep(0.92, 0.99, abs(cos(ang * 24.0))) * smoothstep(0.56, 0.62, nr) * (1.0 - smoothstep(0.82, 0.88, nr));

  float wave = 0.5 + 0.5 * sin(nr * 14.0 - uTime * 1.4);
  float radialFade = smoothstep(0.0, 0.08, nr) * (1.0 - smoothstep(0.82, 1.0, nr));

  float pattern = clamp(ringA * 0.9 + ringB * 0.65 + ringC * 0.45 + rosette * 0.85 + ticks * 0.75, 0.0, 1.0);
  vec3 col = mix(uPrimary, uSecondary, clamp(rosette * 0.6 + nr * 0.45, 0.0, 1.0));
  float alpha = pattern * radialFade * (uOpacity + uEnergy * 0.32) * (0.82 + 0.18 * wave);

  if (alpha < 0.005) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

// Architecture is outside the instrument's shadow frustum. Use one shared
// lighting program for matte scenery, reserving full environment reflections
// for polished metal, glazed tile, the pond and the instruments.
const SCENERY_VERT = /* glsl */ `
attribute vec3 cavity;
uniform vec3 uSky, uKey, uRim;
uniform vec3 uLamp[3], uTint[3];
varying vec2 vUv;
varying vec3 vIrradiance, vN, vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vec3 n = normalize(mat3(modelMatrix) * normal);
  vec3 light = uSky * (0.34 + 0.17*n.y) + vec3(0.065, 0.055, 0.07);
  light += uKey * (0.12 + 0.58*max(0.0, dot(n, vec3(0.54,0.72,0.44))));
  light += uRim * (0.38*max(0.0, dot(n, vec3(-0.72,0.50,-0.48))));
  for (int i=0; i<3; ++i) {
    // Mirror the existing three local light pools into the audience gallery.
    vec3 d = uLamp[i] - vec3(w.xy, -abs(w.z));
    float d2 = dot(d,d) + 0.35;
    d.z *= clamp(-w.z, -1., 1.);
    light += uTint[i] * (0.12 + 0.88*max(0.0,dot(n,d)*inversesqrt(d2))) / d2;
  }
  vIrradiance = light * cavity;
  vWorld = w.xyz;
  vN = n;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const SCENERY_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec3 vIrradiance, vN, vWorld;
uniform sampler2D uMap, uNormal, uEmission, uOrm;
uniform vec3 uBase, uGlow;
uniform vec2 uBump;
uniform float uClip, uShine, uPulse;
uniform bool uHasMap, uHasEmission, uHasOrm;
void main() {
  vec4 texel = uHasMap ? texture2D(uMap, vUv) : vec4(1.0);
  if (texel.a < uClip) discard;
  vec3 n = normalize(vN);
  vec3 viewDir = normalize(cameraPosition-vWorld);
  vec3 orm = uHasOrm ? texture2D(uOrm, vUv).rgb : vec3(1.0, 1.0, 0.0);
  float relief = 1.0;
  if (uBump.x > 0.0) {
    vec3 dx = dFdx(vWorld), dy = dFdy(vWorld);
    vec2 du = dFdx(vUv), dv = dFdy(vUv);
    vec3 t = cross(dy,n)*du.x + cross(n,dx)*dv.x;
    vec3 b = cross(dy,n)*du.y + cross(n,dx)*dv.y;
    vec2 bump = (texture2D(uNormal,vUv).xy*2.0-1.0)*uBump;
    vec3 offset = (t*bump.x + b*bump.y)*inversesqrt(max(1e-12,max(dot(t,t),dot(b,b))));
    n = normalize(n+offset);
    relief += dot(offset,vec3(0.63,0.76,0.14));
  }
  float edge = 1.0 - abs(dot(n,viewDir));
  float rim = edge*edge*edge;
  float shine = pow(max(0.0,dot(n,normalize(viewDir+vec3(.54,.72,.44)))),32.0);
  vec3 c = uBase * texel.rgb * vIrradiance * orm.r * relief;
  c += (0.16*rim+0.28*shine)*uShine*(1.0-.45*orm.g)*vIrradiance;
  vec3 lamp = uHasEmission ? texture2D(uEmission,vUv).rgb : vec3(1.0);
  c += uGlow * lamp * uPulse;
  gl_FragColor = vec4(c,1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function sceneryMaterial(src, spec) {
  const p = spec.stagePalette;
  const material = new THREE.ShaderMaterial({
    vertexShader: SCENERY_VERT, fragmentShader: SCENERY_FRAG,
    side: src.side,
    uniforms: {
      uSky: { value: new THREE.Color(p.hemiSky) },
      uKey: { value: new THREE.Color(p.keyColor) },
      uRim: { value: new THREE.Color(p.rimColor) },
      uLamp: { value: spec.accentLights.map(l => new THREE.Vector3(...l.pos)) },
      uTint: { value: spec.accentLights.map(l => new THREE.Color(l.color).multiplyScalar(.34*l.intensity)) },
      uBase: { value: src.color }, uMap: { value: src.map }, uHasMap: { value: !!src.map },
      uNormal: { value: src.normalMap }, uBump: { value: src.normalMap ? src.normalScale : new THREE.Vector2() },
      uOrm: { value: src.aoMap }, uHasOrm: { value: !!src.aoMap },
      uClip: { value: src.alphaTest }, uShine: { value: 1-src.roughness },
      uGlow: { value: src.emissive }, uPulse: { value: src.emissiveIntensity },
      uEmission: { value: src.emissiveMap }, uHasEmission: { value: !!src.emissiveMap }
    }
  });
  material.name = src.name;
  material.defaultAttributeValues.cavity = [1, 1, 1];
  return material;
}

// Local light scatter at the actual lamp heights. All the halos share one
// additive draw, with normal depth testing against the instrument and railings.
function buildLampHalos(key) {
  const centers = [], offsets = [], sizes = [], indices = [];
  function add(x, height, z, radius, power) {
    const start = sizes.length / 2;
    for (const [u, v] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
      centers.push(x, height, z);
      offsets.push(u, v);
      sizes.push(radius, power);
    }
    indices.push(start, start+1, start+2, start, start+2, start+3);
  }
  function pair(degrees, distance, y, radius, power) {
    const theta = degrees * Math.PI / 180;
    for (const s of [-1, 1]) add(s*distance*Math.sin(theta), y, -distance*Math.cos(theta), radius, power);
  }
  switch (key) {
    case 'gold':
      for (const a of [28, 56, 84]) {
        pair(a, 5.58, 2.22, .93, .62);
        for (const side of [-1,1]) pair(a+side*2.84, 5.6, 2.10, .46, .38);
      }
      for (const a of [47, 69, 90]) pair(a, 8.37, 3.02, 1.4, .28);
      add(0, 3.75, -8.35, 3.5, .32);
      for (const a of [115, 141, 167]) pair(a, 8.37, 3.02, 1.36, .3);
      for (const a of [108, 122, 134, 148, 160, 174]) {
        pair(a, 7.42, 1.45, .72, .48);
        pair(a, 7.42, 5.23, .74, .48);
      }
      break;
    case 'moon_sakura':
      for (const s of [-1,1]) add(4.18*s, 1.32, -3.45, 1.03, .65);
      for (const a of [47.5,62.5,77.5,92.5]) pair(a, 6.92, 2.04, .66, .46);
      add(-4.72, 1.54, -6.45, .80, .55);
      add(1.85, .98, -7.65, .68, .55);
      pair(139, 6.04, 1.29, 1.1, .65);
      break;
    case 'mirror_lake':
      [110,132,153,174,194,218,239,254].forEach((a, i) => {
        const r = 5.98 + .46*(i%3), angle = a*Math.PI/180;
        add(r*Math.sin(angle), .11, -r*Math.cos(angle), .82, .46);
      });
      for (const [a, r] of [[44,5.96],[75,5.9],[55,6.8],[28,6.7],[40,7.8],[17,8.0],[72,7.8]]) {
        pair(a, r, .11, r < 6 ? .84 : .55, .48);
      }
      break;
    case 'emerald':
      for (const a of [16.5,34,52,80]) pair(a, 6.24, a < 20 ? 2.48 : 2.3, .88, .57);
      for (const a of [35,72,137]) pair(a, 5.65, 1.19, .62, .35);
      break;
    case 'spring_sakura':
      for (const a of [120,140,160]) pair(a, 6.9, 1.5, .92, .56);
      for (const a of [22,44,66,88]) pair(a, 6.5, a > 45 ? 2.12 : 2.32, 1.12, .54);
      break;
    case 'baroque_library':
      for (const a of [15.5,34,54,76]) {
        pair(a, 7.43, 1.84, 1.04, .74);
        pair(a, 7.43, 3.69, 1.02, .72);
      }
      for (const a of [24.75,44,64.5,86]) pair(a, 8.43, 5.55, 2.2, .38);
      add(0, 5.52, -8.43, 2.85, .48);
      for (const a of [108.25,128.75,149.25,169.75]) pair(a, 8.4, 5.44, 2.1, .38);
      for (let i = -3; i <= 3; ++i) {
        const a = (180 + i*20.5)*Math.PI/180;
        for (const h of [1.97, 3.81]) add(7.5*Math.sin(a), h, -7.5*Math.cos(a), .96, .62);
      }
      break;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(centers, 3));
  geometry.setAttribute('corner', new THREE.Float32BufferAttribute(offsets, 2));
  geometry.setAttribute('lamp', new THREE.Float32BufferAttribute(sizes, 2));
  geometry.setIndex(indices);
  const material = new THREE.ShaderMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    uniforms: { uPulse: { value: 1 } },
    vertexShader: `
      attribute vec2 corner, lamp;
      varying vec2 vCorner;
      varying float vLight;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position,1.);
        vCorner = corner;
        vLight = lamp.y * smoothstep(0.7, 2.4, -mv.z);
        mv.xy += corner * lamp.x;
        mv.z += min(0.4, lamp.x * 0.35);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec2 vCorner;
      varying float vLight;
      uniform float uPulse;
      void main() {
        float r2 = dot(vCorner,vCorner);
        float falloff = max(0.,1.-r2);
        float light = falloff*falloff/(1.+14.*r2);
        gl_FragColor = vec4(1.,0.48+0.27*light,0.19+0.21*light,light*vLight*uPulse);
      }`
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'LampHalos';
  mesh.renderOrder = 2;
  return mesh;
}

function createPetalParticleGeometry() {
  const positions = new Float32Array([
    0.0,   0.0,  -0.55,
   -0.46,  0.06,  0.02,
    0.46,  0.06,  0.02,
    0.0,   0.0,   0.58,
    0.0,  -0.06,  0.00
  ]);
  const indices = [0, 1, 4, 0, 4, 2, 1, 3, 4, 4, 3, 2];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function disposeObjectSubtree(root) {
  const disposedGeos = new Set();
  const disposedMats = new Set();
  const disposedTexs = new Set();
  root.traverse(obj => {
    if (obj.isInstancedMesh) obj.dispose();
    if (obj.geometry && !disposedGeos.has(obj.geometry)) {
      disposedGeos.add(obj.geometry);
      obj.geometry.dispose?.();
    }
    const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i];
      if (!mat || disposedMats.has(mat)) continue;
      disposedMats.add(mat);
      if (mat.uniforms) {
        for (const { value } of Object.values(mat.uniforms)) {
          if (value?.isTexture && !disposedTexs.has(value)) {
            disposedTexs.add(value);
            value.dispose();
          }
        }
      }
      for (const val of Object.values(mat)) {
        if (val && typeof val === 'object' && val.isTexture && !disposedTexs.has(val)) {
          disposedTexs.add(val);
          val.dispose?.();
        }
      }
      mat.dispose?.();
    }
  });
}

export class StageVenueController {
  constructor(scene, loader, { isMobile = false, reducedMotion = false, initialTheme = 'gold', abortSignal = null, onVenueReady = null } = {}) {
    this.scene = scene;
    this.loader = loader;
    this.isMobile = isMobile;
    this.reducedMotion = reducedMotion;
    this.abortSignal = abortSignal;
    this.onVenueReady = onVenueReady;
    this.disposed = false;
    this.maxCachedVenues = isMobile ? MOBILE_CACHED_VENUES : DESKTOP_CACHED_VENUES;

    this.currentKey = normalizeVenueKey(initialTheme);
    this._qualityScale = 1.0;

    // Reuse decoded halls on desktop; keep at most two on mobile.
    this.venues = new Map();
    this.venuePromises = new Map();
    this.venueLruOrder = []; // oldest -> newest
    this._prefetchedVenues = new Map();

    // Scratch objects hoisted to eliminate per-frame GC allocations
    this._dummyObj = new THREE.Object3D();
    this._tmpColor = new THREE.Color();

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'ConcertVenueRoot';
    this.scene.add(this.rootGroup);

    this._eye = new THREE.Vector3();
    this.glbContainer = new THREE.Group();
    this.glbContainer.name = 'ConcertVenueGLBs';
    this.rootGroup.add(this.glbContainer);

    this._buildSkyDome();
    this._buildMirrorLakeSurface();
    this._buildVolumetricBeams();
    this._buildFiligreeRing();
    this._buildAccentLights();
    this._buildAmbientParticles();
  }

  _buildSkyDome() {
    const geo = new THREE.BoxGeometry(2, 2, 2);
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
        uHorizonGlow: { value: 0.16 },
        uBackGlowColor: { value: new THREE.Color(0xc92a49) },
        uBackGlowStrength: { value: 0.52 },
        uGlowElev: { value: 0.24 },
        uStarIntensity: { value: 0.16 },
        uAuraIntensity: { value: 0.26 },
        uMoonMode: { value: 0.0 },
        uMilkyWay: { value: 0.0 },
        uDayCloud: { value: 0.0 },
        uDawnMist: { value: 0.0 },
        uTime: { value: 0 },
        uEnergy: { value: 0 }
      }
    });
    this.skyDome = new THREE.Mesh(geo, this.skyMat);
    this.skyDome.renderOrder = 100;
    this.skyDome.frustumCulled = false;
    this.rootGroup.add(this.skyDome);
  }

  _buildMirrorLakeSurface() {
    const geo = new THREE.CircleGeometry(16.2, 72);
    this.mirrorLakeMat = new THREE.ShaderMaterial({
      vertexShader: MIRROR_LAKE_VERT,
      fragmentShader: MIRROR_LAKE_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uScale: { value: 1 },
        uTime: { value: 0 },
        uEnergy: { value: 0 }
      }
    });
    this.mirrorLakeMesh = new THREE.Mesh(geo, this.mirrorLakeMat);
    this.mirrorLakeMesh.rotation.x = -Math.PI * 0.5;
    this.mirrorLakeMesh.position.y = STAGE_Y - 0.111;
    this.mirrorLakeMesh.renderOrder = 0;
    this.mirrorLakeMesh.visible = false;
    this.rootGroup.add(this.mirrorLakeMesh);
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

    const centerCone = new THREE.Mesh(new THREE.ConeGeometry(3.3, 8.6, 32, 1, true), this.centerBeamMat);
    centerCone.position.set(0, STAGE_Y + 4.0, 0);
    centerCone.renderOrder = 2;
    this.rootGroup.add(centerCone);

    const sideGeo = new THREE.ConeGeometry(2.15, 9.6, 24, 1, true);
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
    for (let i = 0; i < VENUE_SPECS.gold.accentLights.length; i++) {
      const light = new THREE.PointLight(0xffb84d, 7.5, 16, 1.65);
      light.castShadow = false;
      this.rootGroup.add(light);
      this.accentLights.push({ light, baseIntensity: 7.5, flicker: 0.0 });
    }
  }

  _buildAmbientParticles() {
    this._maxParticles = 112;
    const geo = createPetalParticleGeometry();
    this.particleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      forceSinglePass: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });
    this.particleMesh = new THREE.InstancedMesh(geo, this.particleMat, this._maxParticles);
    this._syncParticleCount();
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.renderOrder = 3;

    const n = this._maxParticles;
    this._pRadius = new Float32Array(n);
    this._pAngle = new Float32Array(n);
    this._pHeight = new Float32Array(n);
    this._pSpeed = new Float32Array(n);
    this._pPhase = new Float32Array(n);
    this._pSize = new Float32Array(n);
    this._pSpin = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      this._pRadius[i] = 2.20 + Math.random() * 6.20;
      this._pAngle[i] = Math.random() * TWO_PI;
      this._pHeight[i] = Math.random();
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
    this._particlesDirty = true;
    this._particleMode = particleCfg.mode;
    this._particleBaseScale = particleCfg.scale;
    this.particleMat.opacity = particleCfg.opacity;
    const palette = particleCfg.colors;
    const len = palette.length;
    for (let i = 0; i < this._maxParticles; i++) {
      this._tmpColor.setHex(palette[i % len]);
      const lum = 0.78 + ((i * 37) % 100) / 100 * 0.34;
      this._tmpColor.multiplyScalar(lum);
      this.particleMesh.setColorAt(i, this._tmpColor);
    }
    if (this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  _touchLru(key) {
    const idx = this.venueLruOrder.indexOf(key);
    if (idx >= 0) this.venueLruOrder.splice(idx, 1);
    this.venueLruOrder.push(key);
  }

  _evictOverflowVenues() {
    while (this.venues.size > this.maxCachedVenues) {
      // Pick the least-recently-used venue that is NOT the currently active venue
      const victimKey = this.venueLruOrder.find(k => k !== this.currentKey && this.venues.has(k));
      if (!victimKey) break;
      const entry = this.venues.get(victimKey);
      this.venues.delete(victimKey);
      this.venuePromises.delete(victimKey);
      const lIdx = this.venueLruOrder.indexOf(victimKey);
      if (lIdx >= 0) this.venueLruOrder.splice(lIdx, 1);
      if (entry && entry.group) {
        this.glbContainer.remove(entry.group);
        disposeObjectSubtree(entry.group);
      }
    }
  }

  setMobile(isMobile) {
    const nextMobile = !!isMobile;
    if (this.isMobile === nextMobile) return;
    this.isMobile = nextMobile;
    this.maxCachedVenues = nextMobile ? MOBILE_CACHED_VENUES : DESKTOP_CACHED_VENUES;
    this._syncParticleCount();
    this._evictOverflowVenues();
  }

  prefetchVenue(themeKey) {
    if (this.disposed) return Promise.resolve(false);
    const key = normalizeVenueKey(themeKey);
    if (this.venues.has(key) || this.venuePromises.has(key)) {
      return Promise.resolve(true);
    }
    if (this._prefetchedVenues.has(key)) return this._prefetchedVenues.get(key).then(Boolean);
    const spec = VENUE_SPECS[key];
    if (!spec || !spec.glbUrl) return Promise.resolve(false);

    const opts = { priority: 'low', credentials: 'same-origin' };
    if (this.abortSignal) opts.signal = this.abortSignal;
    const pending = fetch(spec.glbUrl, opts)
      .then(resp => resp.ok ? resp.arrayBuffer() : null)
      .catch(() => null)
      .then(bytes => {
        if (!bytes) this._prefetchedVenues.delete(key);
        return bytes;
      });
    this._prefetchedVenues.set(key, pending);
    return pending.then(Boolean);
  }

  setQualityScale(scale) {
    const clamped = Math.max(0.35, Math.min(1.0, scale));
    if (Math.abs(clamped - this._qualityScale) < 0.05) return;
    this._qualityScale = clamped;
    this._syncParticleCount();
  }

  _syncParticleCount() {
    const limit = this.isMobile ? 56 : this._maxParticles;
    this.particleMesh.count = Math.max(16, Math.round(limit * this._qualityScale));
    this._particlesDirty = true;
    this._particleElapsed = 0;
  }

  getActiveSpec() {
    return VENUE_SPECS[this.currentKey] || VENUE_SPECS.gold;
  }

  getCachedVenueCount() {
    return this.venues.size;
  }

  setVenue(themeKey, { loadGlb = true } = {}) {
    const key = normalizeVenueKey(themeKey);
    const spec = VENUE_SPECS[key] || VENUE_SPECS.gold;
    this.currentKey = key;
    if (this.venues.has(key)) this._touchLru(key);

    // 1. Update Sky Dome uniforms immediately (0ms transition)
    const su = this.skyMat.uniforms;
    su.uZenithColor.value.setHex(spec.sky.zenith);
    su.uMidColor.value.setHex(spec.sky.mid);
    su.uHorizonColor.value.setHex(spec.sky.horizon);
    su.uGroundColor.value.setHex(spec.sky.ground);
    su.uHorizonGlow.value = spec.sky.horizonGlow ?? 0.16;
    su.uBackGlowColor.value.setHex(spec.sky.backGlow);
    su.uBackGlowStrength.value = spec.sky.backGlowStrength;
    su.uGlowElev.value = spec.sky.glowElev;
    su.uStarIntensity.value = spec.sky.starIntensity;
    su.uAuraIntensity.value = spec.sky.auraIntensity;
    su.uMoonMode.value = spec.sky.moonMode ?? 0.0;
    su.uMilkyWay.value = spec.sky.milkyWay ?? 0.0;
    su.uDayCloud.value = spec.sky.dayCloud ?? 0.0;
    su.uDawnMist.value = spec.sky.dawnMist ?? 0.0;

    // 2. Toggle Mirror Lake custom reflection water shader
    if (this.mirrorLakeMesh) {
      this.mirrorLakeMesh.visible = !!spec.useMirrorLake;
    }

    // 3. Update Volumetric Beams & architectural light shaft layout (Clerestory Tyndall rays / Moonbeams / Sunbeams)
    this.centerBeamMat.uniforms.uColor.value.setHex(spec.beams.centerColor);
    this.centerBeamMat.uniforms.uOpacity.value = spec.beams.centerOpacity;
    this.sideBeamMat.uniforms.uColor.value.setHex(spec.beams.sideColor);
    this.sideBeamMat.uniforms.uOpacity.value = spec.beams.sideOpacity;
    const slant = spec.beams.slant || 0.0;
    const layout = spec.beams.layout || 'default';
    if (this.beamMeshes && this.beamMeshes.length === 3) {
      if (layout === 'clerestory') {
        // 3 dramatic golden-hour Tyndall shafts streaming down from arched clerestory windows onto the instrument
        this.beamMeshes[0].position.set(0.0, STAGE_Y + 3.45, -2.55);
        this.beamMeshes[0].rotation.set(0.48, 0, 0.06);
        this.beamMeshes[0].scale.set(0.86, 1.08, 0.86);

        this.beamMeshes[1].position.set(-2.35, STAGE_Y + 3.60, -2.85);
        this.beamMeshes[1].rotation.set(0.46, 0, -0.26);
        this.beamMeshes[1].scale.set(0.95, 1.06, 0.95);

        this.beamMeshes[2].position.set(2.35, STAGE_Y + 3.60, -2.85);
        this.beamMeshes[2].rotation.set(0.46, 0, 0.26);
        this.beamMeshes[2].scale.set(0.95, 1.06, 0.95);
      } else if (layout === 'moonlight') {
        // Diagonal moonbeams filtering down through weeping sakura canopy onto central piano
        this.beamMeshes[0].position.set(-0.55, STAGE_Y + 3.90, -1.15);
        this.beamMeshes[0].rotation.set(0.24, 0, -0.22);
        this.beamMeshes[0].scale.set(1.0, 1.02, 1.0);

        this.beamMeshes[1].position.set(-3.20, STAGE_Y + 4.30, -3.35);
        this.beamMeshes[1].rotation.set(0.20, 0, -0.28);
        this.beamMeshes[1].scale.set(1.0, 1.0, 1.0);

        this.beamMeshes[2].position.set(3.25, STAGE_Y + 4.30, -3.35);
        this.beamMeshes[2].rotation.set(0.20, 0, 0.24);
        this.beamMeshes[2].scale.set(1.0, 1.0, 1.0);
      } else {
        this.beamMeshes[0].position.set(0, STAGE_Y + 4.0, 0);
        this.beamMeshes[0].rotation.set(slant * 0.45, 0, slant);
        this.beamMeshes[0].scale.set(1.0, 1.0, 1.0);

        this.beamMeshes[1].position.set(-3.45, STAGE_Y + 4.45, -3.35);
        this.beamMeshes[1].rotation.set(0.14 + slant * 0.35, 0, -0.27 + slant * 0.85);
        this.beamMeshes[1].scale.set(1.0, 1.0, 1.0);

        this.beamMeshes[2].position.set(3.45, STAGE_Y + 4.45, -3.35);
        this.beamMeshes[2].rotation.set(0.14 + slant * 0.35, 0, 0.27 + slant * 0.85);
        this.beamMeshes[2].scale.set(1.0, 1.0, 1.0);
      }
    }

    // 4. Update Filigree Resonance Ring
    const fu = this.filigreeMat.uniforms;
    fu.uPrimary.value.setHex(spec.filigree.primary);
    fu.uSecondary.value.setHex(spec.filigree.secondary);
    fu.uOpacity.value = spec.filigree.opacity;
    this.filigreeRing.visible = !spec.useMirrorLake;

    // 5. Reposition & Recolor Shared Accent Lights (zero shader recompile!)
    for (let i = 0; i < this.accentLights.length; i++) {
      const cfg = spec.accentLights[i];
      const entry = this.accentLights[i];
      if (!cfg) {
        entry.light.intensity = 0;
        entry.baseIntensity = 0;
        entry.flicker = 0;
        continue;
      }
      entry.light.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      entry.light.color.setHex(cfg.color);
      entry.light.intensity = cfg.intensity;
      entry.light.distance = cfg.distance;
      entry.baseIntensity = cfg.intensity;
      entry.flicker = cfg.flicker || 0.0;
    }

    // 6. Switch Particle Palette & Motion Mode
    this._applyParticlePalette(spec.particles);

    // Keep cached halls out of Three's per-frame world-matrix traversal.
    for (const [k, entry] of this.venues) {
      entry.group.visible = (k === key);
      if (k === key && !entry.group.parent) this.glbContainer.add(entry.group);
      else if (k !== key) entry.group.removeFromParent();
      if (k === key && entry.revealProgress < 1.0) {
        entry.revealProgress = 0.0;
      }
    }

    // 8. Immediate on-demand load for active venue (zero extra microtask wait)
    if (loadGlb && !this.disposed) {
      this.ensureVenueLoaded(key);
    }

    return spec;
  }

  ensureVenueLoaded(themeKey) {
    const key = normalizeVenueKey(themeKey);
    if (this.venues.has(key)) {
      this._touchLru(key);
      return Promise.resolve(this.venues.get(key));
    }
    if (this.venuePromises.has(key)) return this.venuePromises.get(key);

    const spec = VENUE_SPECS[key];
    if (!spec || !spec.glbUrl || !this.loader) return Promise.resolve(null);
    const pending = this._prefetchedVenues.get(key);
    this._prefetchedVenues.delete(key);

    const promise = Promise.resolve(pending)
      .then(bytes => {
        if (this.disposed) return null;
        return bytes
          ? this.loader.parseAsync(bytes, THREE.LoaderUtils.extractUrlBase(spec.glbUrl))
          : this.loader.loadAsync(spec.glbUrl);
      })
      .then(gltf => {
          if (this.disposed) {
            if (gltf) disposeObjectSubtree(gltf.scene);
            return null;
          }
          const group = gltf.scene;
          group.name = `Venue_${key}`;
          group.position.set(0, STAGE_Y, 0);
          group.visible = (this.currentKey === key);

          const animated = {
            chandelier: [],
            lanterns: [],
            ripples: [],
            lotus: [],
            sconces: [],
            glowAccents: []
          };
          const emissiveMats = [];
          const materials = new Map();

          group.traverse(obj => {
            const nameLower = (obj.name || '').toLowerCase();
            const parentLower = (obj.parent?.name || '').toLowerCase();
            const isSconceNode = (
              nameLower === 'librarysconces' || nameLower === 'sakurastonelanterns' || nameLower === 'springlanterns' ||
              parentLower === 'librarysconces' || parentLower === 'sakurastonelanterns'
            );
            const isDarkMatteEnv = (
              nameLower.includes('mountain') || nameLower.includes('rock') ||
              nameLower.includes('cliff') || nameLower.includes('boulder') || nameLower.includes('stone')
            );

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
            // Spring's suspended and post-mounted lanterns share a single
            // emissive batch. Keep its cores seated against the fixed posts.
            else if (nameLower === 'palacelanterns') saveBase(animated.lanterns);
            else if (nameLower === 'lakeripples') saveBase(animated.ripples);
            else if (nameLower === 'lotuslanterns' || nameLower === 'lotuscores') saveBase(animated.lotus);
            else if (nameLower === 'librarysconces' || nameLower === 'sakurastonelanterns') saveBase(animated.sconces);
            else if (nameLower === 'organglow' || nameLower === 'operaroseglass' || nameLower === 'clerestorywindows' || nameLower === 'sakurawaterfall') {
              saveBase(animated.glowAccents);
            }

            if (!obj.isMesh) return;
            // Only these four animation tracks change local transforms. Parent
            // matrices still propagate the entrance animation to every mesh.
            if (this.reducedMotion || !(animated.chandelier.includes(obj) ||
                animated.lanterns.includes(obj) || animated.ripples.includes(obj) ||
                animated.lotus.includes(obj))) {
              obj.updateMatrix();
              obj.matrixAutoUpdate = false;
            }
            // Distant venue architecture NEVER casts or receives hero shadow map
            obj.castShadow = false;
            obj.receiveShadow = false;
            obj.frustumCulled = true;
            const { geometry } = obj;
            if (geometry.attributes.color) geometry.setAttribute('cavity', geometry.attributes.color);

            const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
            for (let i = 0; i < mats.length; i++) {
              const mat = mats[i];
              if (!mat) continue;
              if (materials.has(mat)) {
                mats[i] = materials.get(mat);
                continue;
              }
              if (mat.map) mat.map.anisotropy = this.isMobile ? 2 : 4;
              // Open mist strips and flat ripple decals have no inside surface.
              if (mat.transparent && mat.side === THREE.DoubleSide &&
                  (nameLower.includes('mist') || nameLower === 'lakeripples')) {
                mat.forceSinglePass = true;
              }
              if (nameLower.includes('foliage')) {
                mat.color.multiplyScalar(key === 'moon_sakura' ? 0.74 : 0.76);
                mat.roughness = 0.82;
              }
              const metal = typeof mat.metalness === 'number' ? mat.metalness : 0.0;
              const rough = typeof mat.roughness === 'number' ? mat.roughness : 0.6;
              if (metal > 0.55) {
                mat.envMapIntensity = 1.22;
              } else if (isDarkMatteEnv || (rough >= 0.72 && metal < 0.15)) {
                // Keep dark basalt rocks & distant mountains moody (never washed-out grey snowballs!)
                mat.envMapIntensity = 0.20;
              } else if (rough >= 0.45) {
                mat.envMapIntensity = 0.42;
              } else {
                mat.envMapIntensity = 0.68;
              }
              if (mat.isMeshStandardMaterial && !mat.transparent && metal < 0.5 &&
                  !/glazedroof|moonpond|obsidiandais/.test(nameLower)) {
                mats[i] = sceneryMaterial(mat, spec);
              }
              materials.set(mat, mats[i]);
              if (mat.emissive && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.03) {
                const baseInt = typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : 1.0;
                emissiveMats.push({ mat: mats[i], baseInt, isCandle: isSconceNode });
              }
            }
            if (!Array.isArray(obj.material)) obj.material = mats[0];
          });

          const halos = buildLampHalos(key);
          group.add(halos);
          emissiveMats.push({ mat: halos.material, baseInt: 1, isCandle: key === 'gold' || key === 'baroque_library' });
          if (group.visible) this.glbContainer.add(group);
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
          this._touchLru(key);
          this._evictOverflowVenues();

          if (this.onVenueReady) this.onVenueReady(key, entry);
          return entry;
      })
      .catch(err => {
        if (!this.disposed) console.warn(`Venue GLB fallback (${key}):`, err);
        this.venuePromises.delete(key);
        return null;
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

  // Keep distant ensemble and overhead shots inside the architecture.
  // Scale about the waterline, so lily pads and plinths stay grounded.
  fitCamera(position) {
    this._eye.copy(position);
    const floorY = STAGE_Y - .115;
    const scale = Math.max(1, Math.hypot(position.x, position.z) / 4.32,
      (position.y - floorY) / 4.05);
    if (scale !== this.glbContainer.scale.x) {
      this.glbContainer.scale.setScalar(scale);
      this.glbContainer.position.y = floorY * (1 - scale);
      this.mirrorLakeMesh.scale.setScalar(scale);
      this.mirrorLakeMat.uniforms.uScale.value = scale;
    }
  }

  update(dt, t, smoothEnergy) {
    if (this.disposed) return;

    if (this.reducedMotion) t = 0;
    this.skyMat.uniforms.uTime.value = t;
    this.skyMat.uniforms.uEnergy.value = smoothEnergy;

    if (this.mirrorLakeMesh && this.mirrorLakeMesh.visible) {
      this.mirrorLakeMat.uniforms.uTime.value = t;
      this.mirrorLakeMat.uniforms.uEnergy.value = smoothEnergy;
    }

    this.centerBeamMat.uniforms.uTime.value = t;
    this.centerBeamMat.uniforms.uEnergy.value = smoothEnergy;
    this.sideBeamMat.uniforms.uTime.value = t;
    this.sideBeamMat.uniforms.uEnergy.value = smoothEnergy;

    this.filigreeMat.uniforms.uTime.value = t;
    this.filigreeMat.uniforms.uEnergy.value = smoothEnergy;

    const spec = this.getActiveSpec();
    if (!this.reducedMotion && this.filigreeRing.visible) {
      this.filigreeRing.rotation.z = t * spec.filigree.rotSpeed;
    }

    const breath = 0.5 + 0.5 * Math.sin(t * 1.15);
    const lightBoost = 1.0 + breath * 0.06 + smoothEnergy * 0.34;
    for (let i = 0; i < this.accentLights.length; i++) {
      const a = this.accentLights[i];
      let flickerMul = 1.0;
      if (!this.reducedMotion && a.flicker > 0.001) {
        const fWave = Math.sin(t * 6.4 + i * 2.1) * 0.55 + Math.sin(t * 12.1 + i * 3.7) * 0.30 + Math.cos(t * 18.3 + i) * 0.15;
        flickerMul = 1.0 + fWave * a.flicker;
      }
      a.light.intensity = a.baseIntensity * lightBoost * flickerMul;
    }

    const activeEntry = this.venues.get(this.currentKey);
    if (activeEntry) {
      if (activeEntry.revealProgress < 1.0) {
        activeEntry.revealProgress = Math.min(1.0, activeEntry.revealProgress + dt * 2.8);
        const s = 0.988 + 0.012 * (1 - Math.pow(1 - activeEntry.revealProgress, 3));
        activeEntry.group.scale.setScalar(s);
      }

      const ems = activeEntry.emissiveMats;
      const emScale = 0.90 + breath * 0.06 + smoothEnergy * 0.28;
      for (let i = 0; i < ems.length; i++) {
        const item = ems[i];
        const cf = !this.reducedMotion && item.isCandle
          ? 1.0 + 0.085 * Math.sin(t * 6.2 + i * 1.7) + 0.048 * Math.sin(t * 11.4 + i * 2.9) + 0.028 * Math.cos(t * 17.1 + i)
          : 1;
        const intensity = item.baseInt * emScale * cf;
        if (item.mat.isShaderMaterial) item.mat.uniforms.uPulse.value = intensity;
        else item.mat.emissiveIntensity = intensity;
      }

      if (!this.reducedMotion) {
        const anim = activeEntry.animated;
        for (let i = 0; i < anim.chandelier.length; i++) {
          const obj = anim.chandelier[i];
          obj.rotation.y = obj.userData._baseRotY + t * 0.065;
          obj.position.y = obj.userData._baseY + Math.sin(t * 0.85 + i) * 0.045;
        }
        for (let i = 0; i < anim.lanterns.length; i++) {
          const obj = anim.lanterns[i];
          obj.position.y = obj.userData._baseY + Math.sin(t * 1.15 + i) * 0.016;
          obj.rotation.z = obj.userData._baseRotZ + Math.sin(t * 0.85 + i * 1.1) * 0.005;
          obj.rotation.x = obj.userData._baseRotX + Math.cos(t * 0.68 + i * 0.7) * 0.004;
        }
        for (let i = 0; i < anim.ripples.length; i++) {
          const obj = anim.ripples[i];
          const pulse = 1.0 + Math.sin(t * 1.35) * 0.012 + smoothEnergy * 0.032;
          obj.scale.set(
            obj.userData._baseScaleX * pulse,
            obj.userData._baseScaleY,
            obj.userData._baseScaleZ * pulse
          );
        }
        for (let i = 0; i < anim.lotus.length; i++) {
          const obj = anim.lotus[i];
          obj.position.y = obj.userData._baseY + Math.sin(t * 1.25 + i * 0.7) * 0.018;
        }
        // Sconces/lanterns rely purely on emissive candle-flicker (avoiding whole-mesh Y scaling that detaches flames from housings)
      }
    }

    this._updateParticles(dt, t, smoothEnergy);
  }

  _updateParticles(dt, t, smoothEnergy) {
    // Slow drifting particles can update less often than the instrument. Carry
    // elapsed time across skipped frames to keep fall speed frame-independent.
    this._particleElapsed += dt;
    const interval = this.reducedMotion ? 1 / 12 : (this.isMobile || this._qualityScale < .8 ? 1 / 24 : 1 / 30);
    if (!this._particlesDirty && this._particleElapsed < interval - .001) return;
    dt = this._particleElapsed;
    this._particleElapsed = 0;
    this._particlesDirty = false;
    const count = this.particleMesh.count;
    const dummy = this._dummyObj;
    const mode = this._particleMode;
    const sx = this._particleBaseScale[0];
    const sy = this._particleBaseScale[1];
    const sz = this._particleBaseScale[2];
    const eye = this._eye;
    const motionScale = this.reducedMotion ? 0 : 1;

    for (let i = 0; i < count; i++) {
      const r = this._pRadius[i];
      const sp = this._pSpeed[i];
      const ph = this._pPhase[i];
      const szMul = this._pSize[i];

      let h = this._pHeight[i];
      let ang = this._pAngle[i];

      const isFirefly = mode === 'sakura_firefly' && (i % 4 === 3);
      const isJadeMote = mode === 'jade_motes' && (i % 2 === 1);
      const isFallingPetal = (
        mode === 'petal' ||
        mode === 'sakura_snow' ||
        (mode === 'sakura_firefly' && !isFirefly)
      );
      const isFallingLeaf = mode === 'leaf' || (mode === 'jade_motes' && !isJadeMote);

      if (isFallingPetal) {
        const fallRate = mode === 'sakura_snow' ? 0.048 : 0.034;
        const swirlRate = mode === 'sakura_snow' ? (0.072 + 0.025 * Math.sin(t * 0.55 + ph)) : 0.044;
        h -= dt * fallRate * sp * motionScale;
        if (h < 0) h += 1.0;
        ang += dt * swirlRate * sp * motionScale;
      } else if (isFallingLeaf) {
        h -= dt * 0.028 * sp * motionScale;
        if (h < 0) h += 1.0;
        ang += dt * 0.062 * sp * motionScale;
      } else if (mode === 'gold_dust') {
        // Slow serene golden dust motes drifting lazily through Tyndall sunbeams
        h += dt * 0.011 * sp * motionScale;
        if (h > 1.0) h -= 1.0;
        ang += dt * 0.015 * sp * motionScale;
      } else {
        // starlight, warm fireflies & rising jade/gold silk motes
        h += dt * (isFirefly ? 0.019 : 0.022) * sp * motionScale;
        if (h > 1.0) h -= 1.0;
        ang += dt * (isFirefly ? -0.026 : 0.030) * sp * motionScale;
      }

      this._pHeight[i] = h;
      this._pAngle[i] = ang;

      const wobbleAmp = mode === 'sakura_snow' ? 0.36 : (isFirefly ? 0.34 : 0.24);
      const wobble = Math.sin(t * (0.9 + sp * 0.5) + ph) * wobbleAmp;
      // Concentrate Library gold dust motes slightly closer to the 3 clerestory Tyndall beams
      const curR = (mode === 'gold_dust' ? (r * 0.78) : r) + wobble;
      const y = STAGE_Y + 0.32 + h * 5.35 + (isFirefly ? Math.sin(t * 1.4 + ph) * 0.16 : 0.0);
      const x = Math.cos(ang) * curR;
      const z = Math.sin(ang) * curR;

      const boundFade = Math.min(1.0, h * 7.0) * Math.min(1.0, (1.0 - h) * 7.0);
      const eyeFade = Math.min(1, ((x-eye.x)**2 + (y-eye.y)**2 + (z-eye.z)**2) * .5);
      const isGlowingMote = (mode === 'starlight' || mode === 'gold_dust' || isFirefly || isJadeMote);
      const beamBoost = (mode === 'gold_dust' && Math.abs(x) < 3.4 && z < -0.5 && z > -5.5) ? 1.28 : 1.0;
      const twinkle = isGlowingMote
        ? (0.48 + 0.52 * Math.sin(t * (isFirefly ? 2.9 : 2.3) * sp + ph))
        : (0.86 + 0.14 * Math.sin(t * 1.5 + ph));
      const finalMul = szMul * boundFade * eyeFade * twinkle * beamBoost * (1.0 + smoothEnergy * 0.18);

      dummy.position.set(x, y, z);
      if (isFallingPetal || isFallingLeaf) {
        dummy.rotation.set(
          t * 0.88 * sp + ph,
          ang + t * this._pSpin[i],
          Math.sin(t * 1.35 + ph) * 0.72
        );
        dummy.scale.set(sx * finalMul, sy * finalMul, sz * finalMul);
      } else {
        dummy.rotation.set(t * 0.5 + ph, ang, t * 0.4);
        const dotS = isFirefly ? 0.048 : (isJadeMote ? 0.038 : sx);
        dummy.scale.set(dotS * finalMul, dotS * finalMul, dotS * finalMul);
      }
      dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, dummy.matrix);
    }

    this.particleMesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    try {
      for (const { group } of this.venues.values()) {
        if (!group.parent) disposeObjectSubtree(group);
      }
      disposeObjectSubtree(this.rootGroup);
      this.scene.remove(this.rootGroup);
      this.venues.clear();
      this.venuePromises.clear();
      this.venueLruOrder.length = 0;
      this._prefetchedVenues.clear();
    } catch {}
  }
}
