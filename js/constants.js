/**
 * Core musical constants, scales, acoustic temperaments,
 * chord pads, keyboard layout, and stage lighting themes.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const SOLFEGE = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'];

export const LYRE_ROWS = [
  { tag: '高音', isMid: false, oct: 5, keys: ['Q', 'W', 'E', 'R', 'T', 'Y', 'U'], alt: ['8', '', '', '', '', '', ''], semis: [0, 2, 4, 5, 7, 9, 11] },
  { tag: '中音★', isMid: true,  oct: 4, keys: ['1', '2', '3', '4', '5', '6', '7'], alt: ['A', 'S', 'D', 'F', 'G', 'H', 'J'], semis: [0, 2, 4, 5, 7, 9, 11] },
  { tag: '低音', isMid: false, oct: 3, keys: ['Z', 'X', 'C', 'V', 'B', 'N', 'M'], alt: ['', '', '', '', '', '', ''], semis: [0, 2, 4, 5, 7, 9, 11] }
];

export const MIDI_TO_LABEL = {};
LYRE_ROWS.forEach(row => {
  row.semis.forEach((semi, i) => {
    MIDI_TO_LABEL[(row.oct + 1) * 12 + semi] = row.alt[i] ? `${row.keys[i]}/${row.alt[i]}` : row.keys[i];
  });
});

export const CODE_TO_WHITE_MIDI = {
  Digit1: 60, Digit2: 62, Digit3: 64, Digit4: 65, Digit5: 67, Digit6: 69, Digit7: 71, Digit8: 72,
  KeyA: 60, KeyS: 62, KeyD: 64, KeyF: 65, KeyG: 67, KeyH: 69, KeyJ: 71,
  KeyQ: 72, KeyW: 74, KeyE: 76, KeyR: 77, KeyT: 79, KeyY: 81, KeyU: 83,
  KeyZ: 48, KeyX: 50, KeyC: 52, KeyV: 53, KeyB: 55, KeyN: 57, KeyM: 59
};

export const HAS_SHARP = new Set([0, 2, 5, 7, 9]);
export const BLACK_SEMIS = new Set([1, 3, 6, 8, 10]);

// 28-string Harp diatonic tuning (C2..B5; red C, blue F match 3D GLB string materials)
export const HARP_STRING_MIDIS = [];
for (let oct = 2; oct <= 5; oct++) {
  [0, 2, 4, 5, 7, 9, 11].forEach(s => HARP_STRING_MIDIS.push((oct + 1) * 12 + s));
}

// 21-string Guzheng pentatonic tunings (C / D / G major pentatonic; green tonic strings i=2,7,12,17)
export const GUZHENG_TUNINGS = {
  C: { label: 'C调五声', midis: [43, 45, 48, 50, 52, 55, 57, 60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88, 91] },
  D: { label: 'D调五声 (传统)', midis: [45, 47, 50, 52, 54, 57, 59, 62, 64, 66, 69, 71, 74, 76, 78, 81, 83, 86, 88, 90, 93] },
  G: { label: 'G调五声', midis: [38, 40, 43, 45, 47, 50, 52, 55, 57, 59, 62, 64, 67, 69, 71, 74, 76, 79, 81, 83, 86] }
};
export const GUZHENG_STRING_MIDIS = GUZHENG_TUNINGS.C.midis;

// Standard Concert Violin 4 open strings (G3, D4, A4, E5)
export const VIOLIN_STRING_MIDIS = [55, 62, 69, 76];

// Authentic C-Key 6-Hole Bamboo Dizi playable hole pitches (DiziHole_0 tail -> DiziHole_5 head)
// - tong5 (筒音作 5, default): G4(5/Sol), A4(6/La), B4(7/Si), C5(1/Do), D5(2/Re), E5(3/Mi)
// - tong2 (筒音作 2):          D4(2/Re),  E4(3/Mi), F4(4/Fa), G4(5/Sol), A4(6/La), B4(7/Si)
export const DIZI_HOLE_MIDIS_BY_MODE = {
  tong5: [67, 69, 71, 72, 74, 76],
  tong2: [62, 64, 65, 67, 69, 71]
};
export const DIZI_HOLE_MIDIS = DIZI_HOLE_MIDIS_BY_MODE.tong5;

// Sample point maps (115 total studio recordings)
export const PIANO_88_MIDIS = [21,24,27,30,33,36,39,42,45,48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96,99,102,105,108];
export const PIANO_CORE_MIDIS = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];
export const PIANO_EXT_MIDIS = [21, 24, 27, 30, 33, 36, 39, 42, 45, 87, 90, 93, 96, 99, 102, 105, 108];
export const SAMPLE_MIDIS_36_84 = [36, 39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];
export const SAMPLE_MIDIS_48_84 = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];
export const SAMPLE_MIDIS_48_96 = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90, 93, 96];

// Scale Highlight & Scale-Lock presets (pitch classes relative to C; shifts with global transpose!)
export const SCALES = {
  off:         { label: '关闭音阶引导', pcs: null },
  major:       { label: 'C 大调自然音阶', pcs: [0, 2, 4, 5, 7, 9, 11] },
  minor:       { label: 'A 自然小调',     pcs: [0, 2, 4, 5, 7, 9, 11] },
  pentatonic:  { label: '中国五声宫调式', pcs: [0, 2, 4, 7, 9] },
  miyako:      { label: '东方都节调式',   pcs: [0, 1, 5, 7, 8] },
  blues:       { label: '布鲁斯蓝调音阶', pcs: [0, 3, 5, 6, 7, 10] }
};

// Acoustic Reference Tuning (A4 Hz) & Temperaments
export const TUNING_A4_PRESETS = [
  { hz: 440, label: '440Hz (现代音乐会)' },
  { hz: 432, label: '432Hz (温润疗愈)' },
  { hz: 415, label: '415Hz (巴洛克古乐)' }
];

// Pythagorean / 五度相生律 cents offset relative to 12-TET (root C=0)
export const PYTHAGOREAN_CENTS = [
  0.0,   // C  (1/1)
  13.7,  // C# (2187/2048)
  3.9,   // D  (9/8)
  -5.9,  // D# (32/27)
  7.8,   // E  (81/64)
  -2.0,  // F  (4/3)
  11.7,  // F# (729/512)
  2.0,   // G  (3/2)
  15.7,  // G# (6561/4096)
  5.9,   // A  (27/16)
  -3.9,  // A# (16/9)
  9.8    // B  (243/128)
];

// Touch / Keyboard Velocity Curve Presets
export const VELOCITY_CURVES = {
  soft:   { label: '柔触 (轻柔)', exp: 1.45, scale: 0.85 },
  normal: { label: '标准 (均衡)', exp: 1.0,  scale: 1.0  },
  hard:   { label: '强奏 (明快)', exp: 0.72, scale: 1.08 }
};

// Golden 8 One-Tap Chord Pads (relative to C major; transposed automatically!)
export const CHORD_PADS = [
  { id: 'I',    label: 'C',     roman: 'I',    notes: [48, 55, 60, 64, 67] },
  { id: 'V',    label: 'G',     roman: 'V',    notes: [43, 50, 55, 59, 62] },
  { id: 'vi',   label: 'Am',    roman: 'vi',   notes: [45, 52, 57, 60, 64] },
  { id: 'iii',  label: 'Em',    roman: 'iii',  notes: [40, 47, 52, 55, 59] },
  { id: 'IV',   label: 'F',     roman: 'IV',   notes: [41, 48, 53, 57, 60] },
  { id: 'ii',   label: 'Dm',    roman: 'ii',   notes: [50, 57, 62, 65, 69] },
  { id: 'V7',   label: 'G7',    roman: 'V7',   notes: [43, 50, 53, 59, 62] },
  { id: 'IVM7', label: 'Fmaj7', roman: 'IV7',  notes: [41, 48, 52, 57, 60] }
];

export const LAYER_PRESETS = [
  { value: 'none',   label: '关闭叠音 (独奏纯净)' },
  { value: 'violin', label: '+ 弦乐小提琴交响垫音' },
  { value: 'harp',   label: '+ 交响竖琴梦幻泛音' },
  { value: 'dizi',   label: '+ 江南竹笛国风合奏' },
  { value: 'piano',  label: '+ 音乐会钢琴温暖伴奏' },
  { value: 'guzheng', label: '+ 红木古筝丝竹和鸣' },
  { value: 'horn',   label: '+ 法国圆号交响铜管' }
];

export function midiToName(midi) {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function midiToFreq(m, a4Hz = 440, temperament = 'equal') {
  const baseFreq = a4Hz * Math.pow(2, (m - 69) / 12);
  if (temperament === 'pythagorean') {
    const pc = ((m % 12) + 12) % 12;
    return baseFreq * Math.pow(2, PYTHAGOREAN_CENTS[pc] / 1200);
  }
  return baseFreq;
}

export function quantizeMidiToScale(midi, scaleKey, transpose = 0) {
  const sc = SCALES[scaleKey];
  if (!sc || !sc.pcs) return midi;
  const pcSet = new Set(sc.pcs);
  const t = Number.isFinite(Number(transpose)) ? Math.trunc(Number(transpose)) : 0;
  // Quantize raw input midi so the actual sounding pitch (midi + transpose) lands inside the scale
  const relPc = (((midi + t) % 12) + 12) % 12;
  if (pcSet.has(relPc)) return midi;
  for (let delta = 1; delta <= 6; delta++) {
    if (pcSet.has((relPc + delta) % 12) && midi + delta <= 127) return midi + delta;
    if (pcSet.has((relPc - delta + 12) % 12) && midi - delta >= 0) return midi - delta;
  }
  return midi;
}

export const STAGE_THEMES = {
  gold: {
    name: '维也纳金厅',
    bg: 0x060911,
    fog: 0x060911,
    floor: 0x131826,
    dais: 0x181f30,
    ring: 0xe3b45a,
    accent: 0x67c5ff,
    hemiSky: 0xdfebff,
    hemiGround: 0x1a1420,
    keyColor: 0xffebd0,
    keyInt: 2.75,
    rimColor: 0x6cbfff,
    rimInt: 1.85,
    warmColor: 0xffc971,
    warmInt: 1.90,
    moteColor: 0xfae09e,
    exposure: 1.18
  },
  moonlight: {
    name: '月光星海',
    bg: 0x040714,
    fog: 0x040714,
    floor: 0x0e1529,
    dais: 0x131c36,
    ring: 0x7cc8ff,
    accent: 0xa78bfa,
    hemiSky: 0xc2dbff,
    hemiGround: 0x0c1026,
    keyColor: 0xe2f0ff,
    keyInt: 2.55,
    rimColor: 0x7c7aff,
    rimInt: 2.10,
    warmColor: 0x7dd3fc,
    warmInt: 1.70,
    moteColor: 0xb4e1ff,
    exposure: 1.16
  },
  emerald: {
    name: '江南青绿',
    bg: 0x050e11,
    fog: 0x050e11,
    floor: 0x0e1f22,
    dais: 0x13292c,
    ring: 0x4ae8c3,
    accent: 0xf4c672,
    hemiSky: 0xd4fafe,
    hemiGround: 0x0d1c19,
    keyColor: 0xfff2da,
    keyInt: 2.60,
    rimColor: 0x47e8c4,
    rimInt: 1.95,
    warmColor: 0x5eead4,
    warmInt: 1.60,
    moteColor: 0x7ef0c7,
    exposure: 1.17
  },
  sunset: {
    name: '落日海滨',
    bg: 0x110811,
    fog: 0x110811,
    floor: 0x20131f,
    dais: 0x2a1828,
    ring: 0xf6a93b,
    accent: 0xf472b6,
    hemiSky: 0xffddb5,
    hemiGround: 0x21111e,
    keyColor: 0xffc68f,
    keyInt: 2.80,
    rimColor: 0xf472b6,
    rimInt: 1.85,
    warmColor: 0xfb923c,
    warmInt: 2.05,
    moteColor: 0xfdc588,
    exposure: 1.18
  }
};
