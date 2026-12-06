/**
 * Core musical constants, instrument tunings, camera presets,
 * stage lighting themes, and instrument encyclopedia metadata.
 */

export const SAMPLE_RATE = 48000;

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

export const INSTRUMENTS = ['piano', 'violin', 'dizi', 'harp', 'guzheng', 'horn'];

// 28-string Harp diatonic tuning (C2..B5; red C, blue F match 3D GLB string materials)
export const HARP_STRING_MIDIS = [];
for (let oct = 2; oct <= 5; oct++) {
  [0, 2, 4, 5, 7, 9, 11].forEach(s => HARP_STRING_MIDIS.push((oct + 1) * 12 + s));
}

// 21-string Masterwork Guzheng pentatonic tuning (Green tonic strings i=2,7,12,17 -> C3,C4,C5,C6)
export const GUZHENG_STRING_MIDIS = [
  43, 45, 48, 50, 52, 55, 57, 60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88, 91
];

// Standard Concert Violin 4 open strings (G3, D4, A4, E5)
export const VIOLIN_STRING_MIDIS = [55, 62, 69, 76];

// Standard 6-hole Bamboo Flute / Dizi fingering holes (D4..B4 ascending)
export const DIZI_HOLE_MIDIS = [62, 64, 66, 67, 69, 71];

// Sample point maps
export const PIANO_88_MIDIS = [21,24,27,30,33,36,39,42,45,48,51,54,57,60,63,66,69,72,75,78,81,84,87,90,93,96,99,102,105,108];
export const SAMPLE_MIDIS_84 = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];
export const SAMPLE_MIDIS_96 = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90, 93, 96];

export const PIANO_CORE_MIDIS = [48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84];
export const PIANO_EXT_MIDIS = [21, 24, 27, 30, 33, 36, 39, 42, 45, 87, 90, 93, 96, 99, 102, 105, 108];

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
  { value: 'piano',  label: '+ 音乐会钢琴温暖伴奏' }
];

export function getInstMidis(inst) {
  if (inst === 'piano') return PIANO_88_MIDIS;
  if (inst === 'violin' || inst === 'dizi') return SAMPLE_MIDIS_96;
  return SAMPLE_MIDIS_84;
}

export function midiToName(midi) {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function midiToFreq(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

export const INST_INFO = {
  piano: {
    name: '音乐会三角钢琴',
    short: '钢琴 (88键)',
    sampleLabel: 'Salamander Yamaha C5 全音域实录',
    range: 'A0 – C8 (88 键)',
    desc: '88 枚独立铰链下压琴键、镜面黑漆曲面琴壳、云杉音板、金色铸铁弦架、72 枚羊毛琴槌与真实联动延音踏板。',
    tip: '支持 Shift+白键弹黑键、Space 踩延音踏板，以及 88 全键与 36 键聚焦视图切换。'
  },
  violin: {
    name: '标准 Stradivari 4/4 小提琴',
    short: '小提琴 (4弦)',
    sampleLabel: 'MusyngKite Violin 全音域实录',
    range: 'G3 – C7 (4 弦)',
    desc: '拱形云杉面板与虎纹枫木背侧板、F 孔与乌木指板，演奏时 G/D/A/E 弦独立发光震颤，Pernambuco 琴弓交替推拉。',
    tip: '配置 46ms 弓弦咬合起音包络与 5.4Hz 延时渐入自然揉弦。'
  },
  dizi: {
    name: '标准六孔中国苦竹笛',
    short: '竹笛 (6孔)',
    sampleLabel: 'MusicianExtended 中国竹笛实录',
    range: 'C3 – C7 (6 音孔)',
    desc: '6 节苦竹竹管、半透明芦苇笛膜、朱红丝线缠线、两端牛角护套与红木铜箍展示架；演奏时实时高亮 6 孔指法。',
    tip: '配置 3100Hz 笛膜共鸣峰、柔顺吹口气声瞬态（chiff）与自然气颤。'
  },
  harp: {
    name: '交响踏板竖琴',
    short: '竖琴 (28弦)',
    sampleLabel: 'Orchestral Harp 实录',
    range: 'C2 – B5 (28 弦)',
    desc: '28 根红(C)/蓝(F)/金分色琴弦、16 槽鎏金凹纹立柱、新古典琴冠与 7 枚黄铜踏板，支持鼠标横扫 3D 弦列滑奏。',
    tip: '按住左键横向扫过 3D 竖琴弦列，即可奏出华丽的音乐厅琶音滑奏（Glissando）。'
  },
  guzheng: {
    name: '红木二十一弦古筝',
    short: '古筝 (21弦)',
    sampleLabel: 'Koto / Zither 实录',
    range: 'G2 – G6 (21 弦五声调式)',
    desc: '21 根两段式琴弦（绿弦标示 C3–C6 宫音）、沙漏形雁柱、烤焦梧桐弧面面板与红木雕刻首尾。',
    tip: '五声调式定弦，在 3D 筝弦上自由刮奏即可轻松弹出国风意境。'
  },
  horn: {
    name: '双排法国圆号',
    short: '法国圆号',
    sampleLabel: 'French Horn 交响实录',
    range: 'C3 – C6 (3 转阀)',
    desc: '连续扫掠吹管与 1.4 圈黄铜主管、指数扩散喇叭口、缝线皮革护手与 3 枚可动转阀刮片。',
    tip: '点击 3 枚黄铜转阀或使用键盘/外接 MIDI，体验温暖浑厚的交响铜管张力。'
  }
};

export const CAM_PRESETS = {
  piano: {
    player:  { pos: [0.0, 2.04, 4.42], target: [0.0, 0.20, -0.05] },
    closeup: { pos: [0.0, 0.94, 2.08], target: [0.0, 0.16, 0.72] },
    detail:  { pos: [-1.72, 2.04, 1.48], target: [0.08, 0.34, -0.22] },
    stage:   { pos: [-2.85, 1.68, 3.35], target: [0.0, 0.28, -0.22] }
  },
  violin: {
    player:  { pos: [0.0, 0.72, 2.75], target: [0.0, 0.24, 0.0] },
    closeup: { pos: [0.16, 0.56, 1.38], target: [0.0, 0.25, 0.02] },
    detail:  { pos: [-1.45, 0.85, 1.65], target: [0.0, 0.35, 0.0] },
    stage:   { pos: [1.85, 0.92, 2.65], target: [0.0, 0.22, 0.0] }
  },
  dizi: {
    player:  { pos: [0.0, 0.92, 2.85], target: [0.0, -0.04, 0.0] },
    closeup: { pos: [-0.15, 0.54, 1.45], target: [-0.15, -0.02, 0.0] },
    detail:  { pos: [1.65, 0.72, 1.55], target: [0.20, -0.06, 0.0] },
    stage:   { pos: [-1.75, 0.85, 2.75], target: [0.0, -0.04, 0.0] }
  },
  harp: {
    player:  { pos: [0.0, 1.12, 4.55], target: [0.0, 0.96, 0.0] },
    closeup: { pos: [0.22, 0.95, 2.25], target: [0.0, 0.85, 0.0] },
    detail:  { pos: [-1.55, 1.80, 2.45], target: [0.0, 1.25, 0.0] },
    stage:   { pos: [2.45, 1.28, 3.95], target: [0.0, 0.88, 0.0] }
  },
  guzheng: {
    player:  { pos: [0.0, 1.88, 3.65], target: [0.0, 0.08, 0.0] },
    closeup: { pos: [-0.15, 0.86, 1.72], target: [0.0, 0.12, 0.0] },
    detail:  { pos: [1.75, 1.05, 1.65], target: [0.35, 0.12, 0.0] },
    stage:   { pos: [-2.10, 1.45, 3.15], target: [0.0, 0.10, 0.0] }
  },
  horn: {
    player:  { pos: [0.0, 0.65, 2.95], target: [0.0, 0.16, 0.0] },
    closeup: { pos: [-0.24, 0.42, 1.45], target: [-0.04, 0.22, 0.0] },
    detail:  { pos: [1.45, 0.72, 1.45], target: [0.04, 0.22, 0.0] },
    stage:   { pos: [-1.65, 0.92, 2.75], target: [0.0, 0.18, 0.0] }
  }
};

export const STAGE_THEMES = {
  gold: {
    name: '维也纳金厅',
    bg: 0x070a12,
    fog: 0x070a12,
    floor: 0x151a27,
    ring: 0xd9a84e,
    hemiSky: 0xd9e6ff,
    hemiGround: 0x16121c,
    keyColor: 0xffe9c4,
    keyInt: 2.55,
    rimColor: 0x7cc4ff,
    rimInt: 1.45,
    warmColor: 0xffce7d,
    warmInt: 1.65,
    moteColor: 0xf6d88d,
    exposure: 1.15
  },
  moonlight: {
    name: '月光星海',
    bg: 0x050816,
    fog: 0x050816,
    floor: 0x10162b,
    ring: 0x7cc4ff,
    hemiSky: 0xb8d4ff,
    hemiGround: 0x0c1024,
    keyColor: 0xdcecff,
    keyInt: 2.35,
    rimColor: 0x6366f1,
    rimInt: 1.85,
    warmColor: 0x7dd3fc,
    warmInt: 1.50,
    moteColor: 0xa5d8ff,
    exposure: 1.12
  },
  emerald: {
    name: '江南青绿',
    bg: 0x061012,
    fog: 0x061012,
    floor: 0x102022,
    ring: 0x47e3bf,
    hemiSky: 0xcffafe,
    hemiGround: 0x0d1b18,
    keyColor: 0xfff0d4,
    keyInt: 2.40,
    rimColor: 0x47e3bf,
    rimInt: 1.75,
    warmColor: 0x5eead4,
    warmInt: 1.40,
    moteColor: 0x6ee7b7,
    exposure: 1.14
  },
  sunset: {
    name: '落日海滨',
    bg: 0x120911,
    fog: 0x120911,
    floor: 0x221520,
    ring: 0xf59e0b,
    hemiSky: 0xfed7aa,
    hemiGround: 0x1f111c,
    keyColor: 0xffc085,
    keyInt: 2.65,
    rimColor: 0xf472b6,
    rimInt: 1.55,
    warmColor: 0xfb923c,
    warmInt: 1.85,
    moteColor: 0xfdba74,
    exposure: 1.16
  }
};
