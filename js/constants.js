/**
 * Core musical constants, scales, acoustic temperaments,
 * chord pads, keyboard layout, and stage lighting themes.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const SOLFEGE = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'];

export const LYRE_ROWS = [
  { tag: '高音', isMid: false, oct: 5, keys: ['Q', 'W', 'E', 'R', 'T', 'Y', 'U'], alt: ['8', '', '', '', '', '', ''], semis: [0, 2, 4, 5, 7, 9, 11] },
  { tag: '中音', isMid: true,  oct: 4, keys: ['1', '2', '3', '4', '5', '6', '7'], alt: ['A', 'S', 'D', 'F', 'G', 'H', 'J'], semis: [0, 2, 4, 5, 7, 9, 11] },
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

// Direct Chromatic Full-Piano Keyboard Layout (Ableton / FL Studio / GarageBand geometry):
// Lower Octave (C3–B3): White Z X C V B N M | Black S D   G H J
// Upper Octave (C4–E5): White Q W E R T Y U I O P | Black 2 3   5 6 7   9 0
export const CODE_TO_CHROMATIC_MIDI = {
  KeyZ: 48, KeyS: 49, KeyX: 50, KeyD: 51, KeyC: 52, KeyV: 53, KeyG: 54,
  KeyB: 55, KeyH: 56, KeyN: 57, KeyJ: 58, KeyM: 59,
  KeyQ: 60, Digit2: 61, KeyW: 62, Digit3: 63, KeyE: 64, KeyR: 65, Digit5: 66,
  KeyT: 67, Digit6: 68, KeyY: 69, Digit7: 70, KeyU: 71,
  KeyI: 72, Digit9: 73, KeyO: 74, Digit0: 75, KeyP: 76
};

export const CHROMATIC_MIDI_TO_LABEL = {
  48: 'Z', 49: 'S', 50: 'X', 51: 'D', 52: 'C', 53: 'V', 54: 'G', 55: 'B', 56: 'H', 57: 'N', 58: 'J', 59: 'M',
  60: 'Q', 61: '2', 62: 'W', 63: '3', 64: 'E', 65: 'R', 66: '5', 67: 'T', 68: '6', 69: 'Y', 70: '7', 71: 'U',
  72: 'I', 73: '9', 74: 'O', 75: '0', 76: 'P'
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

// Standard 6-String Electric Guitar open strings (E2, A2, D3, G3, B3, E4)
export const GUITAR_STRING_MIDIS = [40, 45, 50, 55, 59, 64];

// Authentic C-Key 6-Hole Bamboo Dizi playable hole pitches (DiziHole_0 tail -> DiziHole_5 head)
// - tong5 (筒音作 5, default): G4(5/Sol), A4(6/La), B4(7/Si), C5(1/Do), D5(2/Re), E5(3/Mi)
// - tong2 (筒音作 2):          D4(2/Re),  E4(3/Mi), F4(4/Fa), G4(5/Sol), A4(6/La), B4(7/Si)
export const DIZI_HOLE_MIDIS_BY_MODE = {
  tong5: [67, 69, 71, 72, 74, 76],
  tong2: [62, 64, 65, 67, 69, 71]
};
export const DIZI_HOLE_MIDIS = DIZI_HOLE_MIDIS_BY_MODE.tong5;

// Sample point maps (143 total studio recordings across 8 instruments)
// Lean 5–6 anchor `core` sets load in ONE parallel wave (~140–240 KB, <300ms) for instant real-instrument playback,
// while intermediate `ext` points decode silently in low-priority background tasks.
export const PIANO_88_MIDIS = [21,24,27,30,33,36,39,42,45,48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96,99,102,105,108];
export const PIANO_CORE_MIDIS = [36, 48, 57, 63, 72, 84];
export const PIANO_EXT_MIDIS = PIANO_88_MIDIS.filter(m => !PIANO_CORE_MIDIS.includes(m));
export const PIANO_RESONANCE_MIDIS = [21, 24, 27, 33, 36, 39, 45, 48, 51, 57, 60, 63, 69, 72, 75, 81, 84];
export const PIANO_MECH_NAMES = ['key_low', 'key_mid', 'key_high', 'pedal_down', 'pedal_up'];
export const SAMPLE_MIDIS_36_84 = [36, 39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];
export const SAMPLE_CORE_36_84 = [36, 48, 60, 72, 84];
export const SAMPLE_EXT_36_84 = SAMPLE_MIDIS_36_84.filter(m => !SAMPLE_CORE_36_84.includes(m));
export const SAMPLE_MIDIS_48_84 = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];
export const SAMPLE_MIDIS_48_96 = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90, 93, 96];
export const SAMPLE_CORE_48_96 = [48, 60, 72, 84, 96];
export const SAMPLE_EXT_48_96 = SAMPLE_MIDIS_48_96.filter(m => !SAMPLE_CORE_48_96.includes(m));
export const SAMPLE_MIDIS_GUITAR = [40, 43, 46, 49, 52, 55, 58, 61, 64, 67, 70, 73, 76, 79, 82, 85, 88];
export const SAMPLE_CORE_GUITAR = [40, 52, 64, 76, 88];
export const SAMPLE_EXT_GUITAR = SAMPLE_MIDIS_GUITAR.filter(m => !SAMPLE_CORE_GUITAR.includes(m));
export const DRUM_KIT_MIDIS = [36, 37, 38, 42, 45, 46, 47, 49, 50, 51, 57];
export const DRUM_CORE_MIDIS = [36, 38, 42, 46, 49];
export const DRUM_EXT_MIDIS = DRUM_KIT_MIDIS.filter(m => !DRUM_CORE_MIDIS.includes(m));

// BEGIN measured samples
// Generated by scripts/calibrate_samples.py. Roots spaced every three semitones.
export const SAMPLE_CALIBRATION = {
  'piano': {
    first: 21, cents: [-15.3, -24.5, -16.1, -10.2, -8.1, -9.0, -4.2, -6.4, -5.6, -11.6, -0.7, -6.8, 0.7, -1.9, 0.7, -2.6, 3.4, 3.2, 3.2, 4.5, 7.6, 7.6, 9.3, 13.8, 11.2, 22.3, 18.2, 26.6, 38.0, 99.3],
    trimDb: [-0.02, 0.1, -0.07, -0.03, 0.02, 0.33, 0.1, -0.53, 0.47, -0.03, -0.27, 0.11, 0.25, -0.48, 0.88, -0.5, 0.07, -0.11, 0.1, -1.33, 0.82, 0.2, -1.21, 0.98, -0.85, 0.21, -0.46, 0.49, -0.12, 0.03],
    skipMs: [2.1, 15.2, 6.2, 6.8, 3.2, 3.3, 2.2, 2.9, 5.6, 4.6, 2.6, 3.9, 3.1, 1.1, 1.1, 1.0, 0.2, 0.2, 0.1, 0.1, 0.2, 1.0, 2.7, 2.5, 0.3, 0.0, 2.1, 4.0, 0.2, 3.3],
  },
  'piano/pp': {
    first: 21, cents: [-17.7, -24.0, -15.9, -10.9, -8.2, -8.4, -4.8, -6.8, -5.7, -9.6, -1.1, -7.8, 0.6, -2.0, 0.7, -2.6, 3.3, 3.4, 3.3, 4.5, 7.6, 8.0, 9.2, 14.1, 13.7, 22.6, 18.5, 28.3, 38.4, 99.5],
    trimDb: [-0.64, -0.36, -0.07, -0.31, -0.86, 0.17, 0.02, -0.82, 0.31, -0.43, -0.42, 0.18, -1.26, -0.66, 0.68, -0.84, -0.34, -0.28, 0.21, -1.07, -0.11, 1.8, -0.68, 0.37, -0.12, 0.09, -0.16, 0.69, -0.34, -0.11],
    skipMs: [2.4, 5.7, 4.8, 4.4, 2.1, 4.7, 4.5, 2.1, 0.6, 0.3, 2.2, 5.3, 2.7, 1.7, 0.8, 0.8, 1.6, 0.2, 0.3, 0.2, 14.7, 2.2, 2.4, 6.5, 3.0, 0.0, 6.5, 6.1, 6.2, 7.9],
  },
  'piano/ff': {
    first: 21, cents: [-15.3, -23.5, -15.7, -9.8, -7.7, -8.9, -4.0, -6.6, -5.7, -12.0, -0.4, -6.8, 0.7, -1.8, 1.3, -2.4, 3.6, 3.3, 3.7, 4.5, 7.7, 7.6, 9.4, 13.6, 11.1, 21.7, 19.2, 27.7, 37.6, 98.6],
    trimDb: [0.33, 0.72, -0.13, 0.19, 0.9, 0.03, -0.14, 0.07, 0.43, 0.76, 0.25, 0.09, 1.11, -0.21, 0.81, -0.36, 0.67, 0.55, 0.37, -1.06, 1.47, 0.45, -0.91, 1.17, -0.88, 0.59, -0.03, -0.08, -0.13, 1.8],
    skipMs: [1.6, 0.0, 4.8, 1.7, 0.9, 1.9, 1.6, 4.5, 0.3, 3.3, 0.0, 3.0, 0.0, 0.0, 0.2, 0.0, 0.0, 0.0, 0.9, 0.0, 3.2, 0.0, 1.6, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  },
  'guitar': {
    first: 40, cents: [-0.4, 5.5, -1.2, -2.5, -2.0, 0.4, -0.2, 2.4, -0.2, -2.8, -2.2, -0.5, -0.4, -0.0, 0.6, 1.4, 1.2],
    trimDb: [-0.92, -0.91, -0.88, -0.92, -0.91, -0.9, -0.91, -0.93, -0.98, -0.97, -0.89, -1.0, -0.9, -0.92, -1.01, -0.92, -0.92],
  },
  'guitar/pp': {
    first: 40, cents: [-3.1, -2.1, -1.8, -1.3, -1.6, -2.1, -0.2, 0.5, -0.6, -2.0, -2.4, -0.9, -0.1, 0.0, 0.5, 0.5, 0.5],
    trimDb: [0.93, 0.89, 0.9, 0.88, 0.93, 0.91, 0.93, 0.92, 0.94, 0.95, 0.9, 1.0, 0.96, 0.93, 0.88, 0.93, 0.99],
  },
  'harp': {
    first: 36, cents: [2.3, 1.6, -0.0, -0.2, -3.4, -4.0, -4.6, -5.3, 0.2, 0.7, 2.0, -0.5, 0.7, 0.5, 1.0, 1.2, -4.2],
    trimDb: [0.02, 0.02, -0.02, -0.32, 0.49, -0.16, -0.05, 0.31, -0.7, 0.29, 0.18, -0.18, 0.04, -0.99, 1.2, -0.38, 0.26],
  },
  'violin': {
    first: 48, cents: [6.9, 6.7, 15.0, 12.0, -1.1, 1.3, -1.3, -0.4, 0.7, 0.5, 0.4, -0.4, -9.5, -6.3, 0.7, -0.9, -0.0],
    trimDb: [-0.07, 0.07, 0.22, -0.28, 0.04, 0.08, -0.05, -0.07, 0.17, -0.43, 0.35, 0.02, 0.03, 0.16, -0.33, 0.02, 0.07],
    slurMs: [180, 220, 240, 200, 220, 80, 280, 80, 80, 240, 260, 260, 140, 80, 160, 80, 80],
  },
  'dizi': {
    first: 48, cents: [15.0, 15.0, 15.0, 15.0, 15.0, 9.8, 4.8, 15.0, 15.0, -1.3, 1.2, 7.0, 3.5, 0.5, 1.9, 3.8, 3.0],
    trimDb: [0.08, 0.21, 0.11, -0.41, 0.5, -0.98, 0.7, -0.17, -0.01, 0.07, -0.11, 0.12, -0.09, 0.26, -0.37, 0.13, -0.05],
    slurMs: [180, 100, 80, 80, 80, 60, 60, 80, 60, 60, 60, 80, 60, 60, 140, 120, 120],
  },
  'horn': {
    first: 36, cents: [-4.1, -2.2, -2.2, 0.2, -2.7, -1.7, -1.1, -2.0, 3.0, 2.7, -2.6, -0.8, 1.0, 6.1, 9.4, 8.8, 2.4],
    trimDb: [0.06, -0.09, -0.12, -0.43, 0.56, 0.55, -0.54, -0.15, 0.43, -0.59, 0.23, 0.21, 0.08, 0.09, -0.16, -0.2, 0.05],
    slurMs: [100, 300, 180, 220, 260, 220, 300, 240, 100, 120, 100, 160, 260, 220, 180, 140, 260],
  },
  'guzheng': {
    first: 36, cents: [-3.4, -3.6, -1.0, -2.7, -3.9, -2.7, -1.7, -1.9, 0.6, -1.4, -2.6, -3.2, -3.0, -10.9, -10.9, -10.5, -9.4],
    trimDb: [-0.06, 0.1, 0.09, -0.33, -0.7, 1.28, -0.03, -1.33, 0.89, 0.66, -0.23, -0.56, -0.56, 0.62, -0.04, -0.12, 0.32],
  },
};
// END measured samples

// Concert 10-Pad Drum Kit Layout (GM Percussion MIDI + Ergonomic Keyboard Mapping)
export const DRUM_PADS = [
  { midi: 36, piece: 'kick',   label: '底鼓',   en: 'Kick',     key: 'Z', code: 'KeyZ', pan:  0.00, color: '#f5b856' },
  { midi: 38, piece: 'snare',  label: '军鼓',   en: 'Snare',    key: 'X', code: 'KeyX', pan: -0.18, color: '#ffd97d' },
  { midi: 37, piece: 'snare',  label: '边击',   en: 'Rim',      key: 'A', code: 'KeyA', pan: -0.22, color: '#fcd34d' },
  { midi: 42, piece: 'hihat',  label: '闭镲',   en: 'Hi-Hat',   key: 'C', code: 'KeyC', pan: -0.44, color: '#5eead4' },
  { midi: 46, piece: 'hihat',  label: '开镲',   en: 'Open HH',  key: 'V', code: 'KeyV', pan: -0.42, color: '#38bdf8' },
  { midi: 50, piece: 'tom_hi', label: '高通鼓', en: 'Hi Tom',   key: 'S', code: 'KeyS', pan: -0.16, color: '#60a5fa' },
  { midi: 47, piece: 'tom_mid',label: '中通鼓', en: 'Mid Tom',  key: 'D', code: 'KeyD', pan:  0.16, color: '#4ade80' },
  { midi: 45, piece: 'tom_low',label: '落地鼓', en: 'Floor',    key: 'F', code: 'KeyF', pan:  0.38, color: '#fb7185' },
  { midi: 49, piece: 'crash',  label: '吊镲',   en: 'Crash',    key: 'Q', code: 'KeyQ', pan: -0.36, color: '#f4c672' },
  { midi: 51, piece: 'ride',   label: '叮叮镲', en: 'Ride',     key: 'E', code: 'KeyE', pan:  0.42, color: '#fbbf24' }
];

export const DRUM_CODE_TO_MIDI = Object.fromEntries(DRUM_PADS.map(p => [p.code, p.midi]));

/**
 * Map any General MIDI drum note (35..81) or melodic pitch to one of our 11 genuine studio drum samples.
 */
export function mapAnyMidiToDrumNote(rawMidi) {
  const m = Math.round(Number(rawMidi) || 36);
  if (DRUM_KIT_MIDIS.includes(m)) return m;
  if (m === 35) return 36;                     // Acoustic Bass Drum -> Kick
  if (m === 39 || m === 40) return 38;         // Hand Clap / Electric Snare -> Snare
  if (m === 44) return 42;                     // Pedal Hi-Hat -> Closed HH
  if (m === 41 || m === 43) return 45;         // Low Floor Toms -> Floor Tom
  if (m === 48) return 47;                     // Hi-Mid Tom -> Mid Tom
  if (m === 52 || m === 55) return 49;         // Chinese / Splash -> Crash
  if (m === 53 || m === 59) return 51;         // Ride Bell / Ride 2 -> Ride
  if (m >= 54 && m <= 58) return 57;           // Tambourine / Cowbell / Crash 2 -> Accent Bell/Crash2
  if (m > 59 && m <= 81) {
    // Upper GM percussion fallback (bongos/congas/woodblocks/triangles -> musical kit mapping)
    const mod = ((m - 60) % 7 + 7) % 7;
    return [36, 38, 42, 50, 47, 45, 51][mod];
  }
  // Low or arbitrary pitch fallback
  const idx = ((m % 10) + 10) % 10;
  return DRUM_PADS[idx].midi;
}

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
  { value: 'none',    label: '关闭叠音 (独奏纯净)' },
  { value: 'piano',   label: '+ 音乐会钢琴温暖伴奏' },
  { value: 'harp',    label: '+ 交响竖琴梦幻泛音' },
  { value: 'violin',  label: '+ 弦乐小提琴交响垫音' },
  { value: 'dizi',    label: '+ 江南竹笛国风合奏' },
  { value: 'guitar',  label: '+ 舞台电吉他律动伴奏' },
  { value: 'guzheng', label: '+ 红木古筝丝竹和鸣' },
  { value: 'horn',    label: '+ 法国圆号交响铜管' }
];

// Curated Multi-Instrument Symphonic Ensemble Presets (drives quick ensemble bar)
export const ENSEMBLE_PRESETS = [
  { id: 'chamber',   label: '交响室乐', desc: '钢琴 · 小提琴 · 竖琴 · 圆号', insts: ['piano', 'violin', 'harp', 'horn'] },
  { id: 'guofeng',   label: '国风丝竹', desc: '古筝 · 竹笛 · 竖琴',          insts: ['guzheng', 'dizi', 'harp'] },
  { id: 'jrock_band',label: '轻音乐队', desc: '电吉他 · 钢琴 · 架子鼓',       insts: ['guitar', 'piano', 'drums'] },
  { id: 'rock_sym',  label: '摇滚交响', desc: '电吉他 · 小提琴 · 架子鼓',     insts: ['guitar', 'violin', 'drums'] },
  { id: 'all_eight', label: '八器齐鸣', desc: '全部八大乐器满编交响合奏',     insts: ['piano', 'harp', 'violin', 'dizi', 'guitar', 'guzheng', 'horn', 'drums'] }
];

export const ENSEMBLE_PLAY_STYLES = {
  symphony: { id: 'symphony', label: '交响分部', desc: '智能分声部编配：主旋律、和声琶音与低音基底各司其职' },
  unison:   { id: 'unison',   label: '全员齐奏', desc: '所选乐器同步齐奏全曲，气势磅礴（管乐仍保持单音旋律清晰）' }
};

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

export function quantizeMidiToScale(midi, scaleKey, _transpose = 0) {
  const sc = SCALES[scaleKey];
  if (!sc || !sc.pcs) return midi;
  const pcSet = new Set(sc.pcs);
  // Quantize raw key pitch-class relative to Do (C) so global transpose cleanly shifts the whole scale key
  const relPc = ((midi % 12) + 12) % 12;
  if (pcSet.has(relPc)) return midi;
  for (let delta = 1; delta <= 6; delta++) {
    if (pcSet.has((relPc + delta) % 12) && midi + delta <= 127) return midi + delta;
    if (pcSet.has((relPc - delta + 12) % 12) && midi - delta >= 0) return midi - delta;
  }
  return midi;
}

export const STAGE_THEMES = {
  gold: {
    name: '绯红殿',
    bg: 0x090309,
    fog: 0x0e040a,
    floor: 0x140912,
    dais: 0x1a0d16,
    ring: 0xe6b55c,
    accent: 0xe63956,
    hemiSky: 0xc89aa6,
    hemiGround: 0x18060e,
    hemiInt: 0.38,
    keyColor: 0xffebd0,
    keyInt: 2.38,
    rimColor: 0xe63956,
    rimInt: 1.75,
    warmColor: 0xffc66e,
    warmInt: 1.50,
    moteColor: 0xfae09e,
    exposure: 1.06
  },
  moon_sakura: {
    name: '胧月樱',
    bg: 0x040817,
    fog: 0x080f26,
    floor: 0x151121,
    dais: 0x201522,
    ring: 0xf2bf78,
    accent: 0xf48fb1,
    hemiSky: 0x5c78ba,
    hemiGround: 0x0c0816,
    hemiInt: 0.28,
    keyColor: 0xffe6d2,
    keyInt: 2.08,
    rimColor: 0x8cb8ff,
    rimInt: 1.58,
    warmColor: 0xffba6a,
    warmInt: 1.68,
    moteColor: 0xffb7d5,
    exposure: 1.04
  },
  mirror_lake: {
    name: '镜星海',
    bg: 0x030716,
    fog: 0x071028,
    floor: 0x060e24,
    dais: 0x080c16,
    ring: 0xf6cf7c,
    accent: 0x7cc8ff,
    hemiSky: 0x5a82c8,
    hemiGround: 0x050b1c,
    hemiInt: 0.30,
    keyColor: 0xe8f2ff,
    keyInt: 2.18,
    rimColor: 0x7e8cff,
    rimInt: 1.72,
    warmColor: 0xffcb72,
    warmInt: 1.48,
    moteColor: 0xb8e4ff,
    exposure: 1.05
  },
  emerald: {
    name: '青绿亭',
    bg: 0x0c242b,
    fog: 0x1e3c3b,
    floor: 0x102225,
    dais: 0x162d2f,
    ring: 0x5eead4,
    accent: 0xf4cc78,
    hemiSky: 0xaadbd0,
    hemiGround: 0x18251f,
    hemiInt: 0.44,
    keyColor: 0xfff2d6,
    keyInt: 2.25,
    rimColor: 0x5eead4,
    rimInt: 1.40,
    warmColor: 0xffd27c,
    warmInt: 1.38,
    moteColor: 0x86f5d4,
    exposure: 1.06
  },
  spring_sakura: {
    name: '落樱阁',
    bg: 0x623b56,
    fog: 0xc98ea0,
    floor: 0x542e28,
    dais: 0x693a2e,
    ring: 0xf6c978,
    accent: 0xffa8cc,
    hemiSky: 0xffe8f0,
    hemiGround: 0x522d26,
    hemiInt: 0.54,
    keyColor: 0xfff0dc,
    keyInt: 2.38,
    rimColor: 0xffb2d0,
    rimInt: 1.56,
    warmColor: 0xffc988,
    warmInt: 1.50,
    moteColor: 0xffc8de,
    exposure: 1.06
  },
  baroque_library: {
    name: '书韵殿',
    bg: 0x100805,
    fog: 0x1a0f08,
    floor: 0x22140b,
    dais: 0x2e1b0f,
    ring: 0xf0be5c,
    accent: 0xffcf70,
    hemiSky: 0xdcb886,
    hemiGround: 0x1b0e07,
    hemiInt: 0.38,
    keyColor: 0xffe2a8,
    keyInt: 2.46,
    rimColor: 0xffb84d,
    rimInt: 1.75,
    warmColor: 0xffbc58,
    warmInt: 1.76,
    moteColor: 0xffe49e,
    exposure: 1.07
  }
};
