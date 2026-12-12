/**
 * Plugin-style Instrument Definitions (Data-Driven Single Source of Truth).
 * Adding a new instrument (e.g. erhu, pipa, cello, sax) requires ONLY registering
 * a descriptor here — zero if/else edits in audio, stage, or UI controllers!
 */

import {
  PIANO_88_MIDIS,
  PIANO_CORE_MIDIS,
  PIANO_EXT_MIDIS,
  SAMPLE_MIDIS_36_84,
  SAMPLE_MIDIS_48_96
} from '../constants.js';

// Real 12-semitone F-Horn 3-valve combinations (bit0=Valve1, bit1=Valve2, bit2=Valve3)
export const HORN_VALVE_MASKS = [
  0b000, // C  (open)
  0b011, // C# (1+2)
  0b001, // D  (1)
  0b010, // Eb (2)
  0b000, // E  (open)
  0b001, // F  (1)
  0b010, // F# (2)
  0b000, // G  (open)
  0b110, // Ab (2+3)
  0b011, // A  (1+2)
  0b001, // Bb (1)
  0b010  // B  (2)
];

// Authentic 6-hole Bamboo Dizi fingering masks (筒音作5, D-major scale base; bit0=bottom hole .. bit5=top hole; 1=covered/active finger highlight)
export const DIZI_HOLE_MASKS = [
  0b111111, // 5 (all 6 covered)
  0b111110, // #5
  0b111110, // 6 (5 covered)
  0b111100, // b7
  0b111100, // 7 (4 covered)
  0b111000, // 1 (3 covered)
  0b110100, // #1
  0b110000, // 2 (2 covered)
  0b101000, // b3
  0b100000, // 3 (1 covered)
  0b011000, // 4 (fork fingering)
  0b000000  // #4 / high open
];

export const BUILTIN_INSTRUMENT_DEFS = [
  {
    id: 'piano',
    label: '钢琴',
    name: '音乐会三角钢琴',
    short: '钢琴 (88键)',
    category: 'keyboard',
    modelUrl: './assets/grand_piano.glb',
    defaultPiece: 'castle_in_sky',
    sampleLabel: 'Salamander Yamaha C5 全音域实录',
    range: 'A0 – C8 (88 键)',
    desc: '88 枚独立铰链下压琴键、镜面黑漆曲面琴壳、云杉音板、金色铸铁弦架、羊毛琴槌与真实联动三踏板（延音/保持/柔音）。',
    tip: '支持 Shift+白键弹黑键、Space 延音踏板、点击 3D 左柔音踏板（Una Corda）及触键位置力度感应。',
    samples: {
      all: PIANO_88_MIDIS,
      core: PIANO_CORE_MIDIS,
      ext: PIANO_EXT_MIDIS
    },
    acoustics: {
      attack: 0.003,
      release: 0.26,
      gainBoost: 1.04,
      panWidth: 0.58,
      panSpread: 34,
      noDamperAboveMidi: 90,
      naturalRing: false,
      sustainLoop: false,
      eq: { type: 'highshelf', freq: 3200, brightBase: 0.52, brightGain: 5.2, velGain: 4.5 },
      unaCorda: { gainScale: 0.78, lowpassFreq: 3400 }
    },
    cameras: {
      player:  { pos: [0.0, 2.08, 4.92], target: [0.0, 0.10, -0.06] },
      closeup: { pos: [0.0, 0.96, 2.24], target: [0.0, 0.10, 0.68] },
      detail:  { pos: [-1.82, 2.04, 1.62], target: [0.08, 0.26, -0.22] },
      stage:   { pos: [-3.10, 1.74, 3.65], target: [0.0, 0.18, -0.20] }
    },
    hotspots: [
      { id: 'soundboard', meshName: 'PianoSoundboard', label: '云杉共鸣音板', desc: '阿迪朗达克云杉拱形音板，将琴弦微小振动高效放大为宽广立体声场。', cam: 'detail', demoMidi: 60 },
      { id: 'hammers', meshName: 'PianoHammers', label: '羊毛击弦琴槌', desc: '紧密压制的羊毛毡槌头，随触键力度改变高次谐波明亮度。', cam: 'detail', demoMidi: 72 },
      { id: 'keys', meshName: 'Key_60', label: '88 键独立琴键', desc: '全音域 A0–C8 倒角 L 缺口独立铰链琴键，高音区 F#6 以上真实无制音器余韵。', cam: 'closeup', demoMidi: 64 },
      { id: 'pedals', meshName: 'Pedal_UnaCorda', label: '三踏板系统 (可点击)', desc: '右延音（Sustain）、中保持音（Sostenuto）、左柔音（Una Corda），均支持 3D 实时交互。', cam: 'player', demoMidi: 48 }
    ]
  },
  {
    id: 'violin',
    label: '小提琴',
    name: '标准 Stradivari 4/4 小提琴',
    short: '小提琴 (4弦)',
    category: 'orchestral',
    modelUrl: './assets/violin.glb',
    defaultPiece: 'liangzhu',
    sampleLabel: 'MusyngKite Violin 全音域实录',
    range: 'G3 – C7 (4 弦)',
    desc: '拱形云杉面板与虎纹枫木背侧板、F 孔与乌木指板，演奏时 G/D/A/E 弦发光震颤，Pernambuco 琴弓按换弦倾角交替推拉。',
    tip: '配置 46ms 弓弦咬合起音包络、可调自然揉弦及换弦运弓俯仰联动。',
    samples: {
      all: SAMPLE_MIDIS_48_96,
      core: SAMPLE_MIDIS_48_96,
      ext: []
    },
    acoustics: {
      attack: 0.046,
      release: 0.30,
      gainBoost: 1.02,
      panWidth: 0.32,
      panSpread: 32,
      naturalRing: false,
      sustainLoop: { startRatio: 0.28, endRatio: 0.72 },
      vibrato: { rate: 5.4, depthCents: 7.5, rampSec: 0.28 },
      eq: { type: 'highshelf', freq: 3100, brightBase: 0.50, brightGain: 4.5, velGain: 3.5 }
    },
    cameras: {
      player:  { pos: [0.0, 0.76, 3.16], target: [0.0, 0.20, 0.0] },
      closeup: { pos: [0.16, 0.58, 1.54], target: [0.0, 0.20, 0.02] },
      detail:  { pos: [-1.54, 0.88, 1.82], target: [0.0, 0.28, 0.0] },
      stage:   { pos: [2.02, 0.96, 2.92], target: [0.0, 0.18, 0.0] }
    },
    hotspots: [
      { id: 'bridge', meshName: 'ViolinBridge', label: '雕刻枫木琴码', desc: '将 4 根琴弦振动精准传导至云杉面板与内部音柱的核心桥梁。', cam: 'closeup', demoMidi: 69 },
      { id: 'bow', meshName: 'ViolinBow', label: 'Pernambuco 琴弓', desc: '演奏不同音区自动改变运弓换弦倾角（G/D/A/E）并交替上下弓。', cam: 'detail', demoMidi: 76 },
      { id: 'fingerboard', meshName: 'ViolinFingerboard', label: '乌木指板与四弦', desc: 'G3 / D4 / A4 / E5 四弦定音，支持实时揉弦深度与滑音控制。', cam: 'player', demoMidi: 62 }
    ]
  },
  {
    id: 'dizi',
    label: '竹笛',
    name: '标准六孔中国苦竹笛',
    short: '竹笛 (6孔)',
    category: 'folk',
    modelUrl: './assets/dizi.glb',
    defaultPiece: 'gusu',
    sampleLabel: 'MusicianExtended 中国竹笛实录',
    range: 'C3 – C7 (6 音孔)',
    desc: '6 节苦竹竹管、半透明芦苇笛膜、朱红丝线缠线、两端牛角护套与红木铜箍展示架；实时驱动筒音作 5 六孔指法与笛膜微震。',
    tip: '配置 3100Hz 笛膜共鸣峰、零 GC 预烘焙吹口气声（chiff）与自然气颤。',
    samples: {
      all: SAMPLE_MIDIS_48_96,
      core: SAMPLE_MIDIS_48_96,
      ext: []
    },
    acoustics: {
      attack: 0.022,
      release: 0.17,
      gainBoost: 1.0,
      panWidth: 0.32,
      panSpread: 32,
      naturalRing: false,
      sustainLoop: { startRatio: 0.22, endRatio: 0.70 },
      vibrato: { rate: 5.0, depthCents: 5.0, rampSec: 0.28 },
      breathChiff: true,
      eq: { type: 'peaking', freq: 3100, Q: 1.5, brightScale: 2.4, velGain: 2.0 }
    },
    cameras: {
      player:  { pos: [0.0, 0.92, 3.18], target: [0.0, -0.06, 0.0] },
      closeup: { pos: [-0.15, 0.58, 1.58], target: [-0.15, -0.06, 0.0] },
      detail:  { pos: [1.74, 0.76, 1.70], target: [0.20, -0.08, 0.0] },
      stage:   { pos: [-1.92, 0.90, 3.02], target: [0.0, -0.08, 0.0] }
    },
    hotspots: [
      { id: 'embouchure', meshName: 'DiziEmbouchureRim', label: '吹孔与气声瞬态', desc: '气流斜切吹孔边棱激发管柱驻波，形成清亮灵动的起音气声。', cam: 'closeup', demoMidi: 72 },
      { id: 'membrane', meshName: 'DiziMembraneSkin', label: '芦苇笛膜 (实时震颤)', desc: '中国竹笛标志性高频谐振源（~3.1kHz），吹奏时随音频能量实时微震反光。', cam: 'closeup', demoMidi: 74 },
      { id: 'holes', meshName: 'DiziHole_2', label: '六枚错落音孔', desc: '映射筒音作 5 标准六孔指法，支持直接点击笛孔试音。', cam: 'player', demoMidi: 67 }
    ]
  },
  {
    id: 'harp',
    label: '竖琴',
    name: '交响踏板竖琴',
    short: '竖琴 (28弦)',
    category: 'orchestral',
    modelUrl: './assets/harp_lyre.glb',
    defaultPiece: 'canon_harp',
    sampleLabel: 'Orchestral Harp 全音域实录 (C2–C6)',
    range: 'C2 – B5 (28 弦)',
    desc: '28 根红(C)/蓝(F)/金分色琴弦、16 槽鎏金凹纹立柱、新古典琴冠与 7 枚黄铜踏板，支持横向扫弦华丽琶音滑奏。',
    tip: '已补齐 C2–A2 浑厚低音采样，按住左键横扫 3D 弦列即可奏出音乐厅琶音滑奏。',
    samples: {
      all: SAMPLE_MIDIS_36_84,
      core: SAMPLE_MIDIS_36_84,
      ext: []
    },
    acoustics: {
      attack: 0.003,
      release: 0.85,
      gainBoost: 0.98,
      panWidth: 0.36,
      panSpread: 32,
      naturalRing: true,
      sustainLoop: false,
      pluckFallback: true,
      eq: { type: 'highshelf', freq: 3200, brightBase: 0.52, brightGain: 5.2, velGain: 4.5 }
    },
    cameras: {
      player:  { pos: [0.0, 1.12, 5.38], target: [0.0, 0.58, 0.0] },
      closeup: { pos: [0.22, 0.96, 2.58], target: [0.0, 0.72, 0.0] },
      detail:  { pos: [-1.68, 1.84, 2.75], target: [0.0, 1.12, 0.0] },
      stage:   { pos: [2.72, 1.28, 4.55], target: [0.0, 0.62, 0.0] }
    },
    hotspots: [
      { id: 'crown', meshName: 'HarpCrown', label: '新古典鎏金琴冠', desc: '连接 16 槽凹纹立柱与弯曲颈梁，承受整排琴弦数吨拉力。', cam: 'detail', demoMidi: 76 },
      { id: 'strings', meshName: 'HarpString_14', label: '28 根分色琴弦', desc: '红弦标示 C 音、蓝弦标示 F 音，便于大跨度琶音与滑奏定位。', cam: 'closeup', demoMidi: 60 },
      { id: 'soundbox', meshName: 'HarpSpruceFace', label: '倾斜云杉音箱', desc: '宽底窄顶的梯形共鸣箱，为 C2 低音弦提供丰满深沉的混响支撑。', cam: 'player', demoMidi: 48 }
    ]
  },
  {
    id: 'guzheng',
    label: '古筝',
    name: '红木二十一弦古筝',
    short: '古筝 (21弦)',
    category: 'folk',
    modelUrl: './assets/guzheng.glb',
    defaultPiece: 'jasmine',
    sampleLabel: 'Koto / Zither 全音域实录 (C2–C6)',
    range: 'G2 – G6 (21 弦五声调式)',
    desc: '21 根两段式琴弦（绿弦标示宫音）、沙漏形雁柱、烤焦梧桐弧面面板与红木雕刻首尾，支持 C/D/G 五声定弦切换。',
    tip: '支持一键五声上下行刮奏、按音滑音（Pitch Bend）与高频摇指连弹（Tremolo）。',
    samples: {
      all: SAMPLE_MIDIS_36_84,
      core: SAMPLE_MIDIS_36_84,
      ext: []
    },
    acoustics: {
      attack: 0.003,
      release: 0.85,
      gainBoost: 0.98,
      panWidth: 0.36,
      panSpread: 32,
      naturalRing: true,
      sustainLoop: false,
      pluckFallback: true,
      eq: { type: 'highshelf', freq: 3200, brightBase: 0.52, brightGain: 5.2, velGain: 4.5 }
    },
    cameras: {
      player:  { pos: [0.0, 1.90, 4.08], target: [0.0, 0.02, 0.0] },
      closeup: { pos: [-0.15, 0.90, 1.88], target: [0.0, 0.06, 0.0] },
      detail:  { pos: [1.85, 1.08, 1.82], target: [0.35, 0.08, 0.0] },
      stage:   { pos: [-2.28, 1.52, 3.48], target: [0.0, 0.04, 0.0] }
    },
    hotspots: [
      { id: 'body', meshName: 'GuzhengBody', label: '焦尾泡桐弧面音板', desc: '兰考泡桐天然疏松木纹赋予古筝清越悠扬的“松透”音色。', cam: 'detail', demoMidi: 60 },
      { id: 'strings', meshName: 'GuzhengString_7', label: '21 弦五声定弦', desc: '绿弦标示宫音，左侧按弦可滑出“以韵补声”的微音程滑音。', cam: 'closeup', demoMidi: 67 },
      { id: 'head', meshName: 'GuzhengHead', label: '红木岳山与调音盒', desc: '雕花红木首尾封装弦轴，稳固张力并饰以国风流苏。', cam: 'stage', demoMidi: 72 }
    ]
  },
  {
    id: 'horn',
    label: '圆号',
    name: '双排法国圆号',
    short: '法国圆号',
    category: 'orchestral',
    modelUrl: './assets/french_horn.glb',
    defaultPiece: 'hero_horn',
    sampleLabel: 'French Horn 交响实录 (C2–C6)',
    range: 'C2 – C6 (3 转阀)',
    desc: '连续扫掠吹管与 1.4 圈黄铜主管、指数扩散喇叭口、缝线皮革护手与 3 枚可动转阀，映射真实半音阶三阀指法。',
    tip: '已补齐 C2–A2 浑厚交响低音，点击转阀或使用键盘/外接 MIDI 奏出铜管史诗感。',
    samples: {
      all: SAMPLE_MIDIS_36_84,
      core: SAMPLE_MIDIS_36_84,
      ext: []
    },
    acoustics: {
      attack: 0.012,
      release: 0.26,
      gainBoost: 0.86,
      panWidth: 0.30,
      panSpread: 32,
      naturalRing: false,
      sustainLoop: { startRatio: 0.25, endRatio: 0.72 },
      eq: { type: 'highshelf', freq: 2900, brightBase: 0.52, brightGain: 4.8, velGain: 4.2 }
    },
    cameras: {
      player:  { pos: [0.0, 0.68, 3.28], target: [0.0, 0.12, 0.0] },
      closeup: { pos: [-0.24, 0.46, 1.58], target: [-0.04, 0.16, 0.0] },
      detail:  { pos: [1.54, 0.74, 1.60], target: [0.04, 0.16, 0.0] },
      stage:   { pos: [-1.82, 0.94, 3.02], target: [0.0, 0.12, 0.0] }
    },
    hotspots: [
      { id: 'mouthpiece', meshName: 'HornMouthpiece', label: '深漏斗形银号嘴', desc: '圆号标志性的深锥形杯口带来如丝绒般温润圆滑的铜管音色。', cam: 'closeup', demoMidi: 60 },
      { id: 'valves', meshName: 'Valve_1', label: '三枚旋转活塞转阀', desc: '通过 3 枚转阀组合改变管长（1 降全音 / 2 降半音 / 3 降小三度）。', cam: 'detail', demoMidi: 67 }
    ]
  }
];
