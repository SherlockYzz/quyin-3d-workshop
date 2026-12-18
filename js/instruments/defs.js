/**
 * Plugin-style Instrument Definitions (Data-Driven Single Source of Truth).
 * Adding a new instrument (e.g. erhu, pipa, cello, sax) requires ONLY registering
 * a descriptor here — zero if/else edits in audio, stage, or UI controllers!
 */

import {
  DRUM_CORE_MIDIS,
  DRUM_EXT_MIDIS,
  DRUM_KIT_MIDIS,
  GUITAR_STRING_MIDIS,
  GUZHENG_STRING_MIDIS,
  HARP_STRING_MIDIS,
  PIANO_88_MIDIS,
  PIANO_CORE_MIDIS,
  PIANO_EXT_MIDIS,
  SAMPLE_CORE_36_84,
  SAMPLE_CORE_48_96,
  SAMPLE_CORE_GUITAR,
  SAMPLE_EXT_36_84,
  SAMPLE_EXT_48_96,
  SAMPLE_EXT_GUITAR,
  SAMPLE_MIDIS_36_84,
  SAMPLE_MIDIS_48_96,
  SAMPLE_MIDIS_GUITAR,
  VIOLIN_STRING_MIDIS
} from '../constants.js';

// Authentic Concert-Pitch F French Horn 3-valve combinations (bit0=Valve1, bit1=Valve2, bit2=Valve3)
// F Horn sounds a perfect 5th below written pitch (Concert C = Written G = Open; Concert F = Written C = Open)
export const HORN_VALVE_MASKS = [
  0b000, // Concert C  (Written G  -> Open)
  0b110, // Concert C# (Written G# -> 2+3)
  0b011, // Concert D  (Written A  -> 1+2)
  0b001, // Concert Eb (Written Bb -> 1)
  0b010, // Concert E  (Written B  -> 2)
  0b000, // Concert F  (Written C  -> Open)
  0b011, // Concert F# (Written C# -> 1+2)
  0b001, // Concert G  (Written D  -> 1)
  0b010, // Concert Ab (Written Eb -> 2)
  0b000, // Concert A  (Written E  -> Open)
  0b001, // Concert Bb (Written F  -> 1)
  0b010  // Concert B  (Written F# -> 2)
];

// Authentic C-Key 6-Hole Chinese Bamboo Dizi Fingering Masks — Standard 筒音作 5 (Sol)
// Indexed by semitone offset from G (5 / Sol = index 0):
//   bit5 = DiziHole_5 (最靠近吹孔/笛膜 — 上手第1孔 / 前第1孔)
//   bit4 = DiziHole_4 (上手第2孔 / 前第2孔)
//   bit3 = DiziHole_3 (上手第3孔 / 前第3孔)
//   bit2 = DiziHole_2 (下手第1孔 / 后第1孔)
//   bit1 = DiziHole_1 (下手第2孔 / 后第2孔)
//   bit0 = DiziHole_0 (最靠近笛尾 — 下手第3孔 / 后第3孔)
// 1 = 按闭 (covered), 0 = 放开 (open)
export const DIZI_HOLE_MASKS = [
  0b111111, // 0: G  (5 / Sol) — 六孔全按 ●●●●●●
  0b111110, // 1: G# (#5)      — 半开第1孔
  0b111110, // 2: A  (6 / La)  — 按前五孔 ●●●●●○
  0b111100, // 3: Bb (b7)      — 半开第2孔
  0b111100, // 4: B  (7 / Si)  — 按前四孔 ●●●●○○
  0b111000, // 5: C  (1 / Do)  — 按前三孔 ●●●○○○
  0b110100, // 6: C# (#1)      — 叉指 ●●○●○○
  0b110000, // 7: D  (2 / Re)  — 按前两孔 ●●○○○○
  0b101100, // 8: Eb (b3)      — 叉指 ●○●●○○
  0b100000, // 9: E  (3 / Mi)  — 按前一孔 ●○○○○○
  0b011000, // 10: F (4 / Fa)  — 叉指 ○●●○○○ (放第6孔按第5/4孔)
  0b000000  // 11: F# (#4)     — 全放开 ○○○○○○
];

export function formatDiziMaskDots(mask) {
  let s = '';
  for (let bit = 5; bit >= 0; bit--) {
    s += (mask & (1 << bit)) ? '●' : '○';
  }
  return s;
}

// Authentic C-Key 6-Hole Chinese Bamboo Dizi Fingering Masks — 筒音作 2 (Re)
// Indexed by semitone offset from D (2 / Re = index 0), bit5=DiziHole_5 (nearest embouchure) .. bit0=DiziHole_0 (tail)
export const DIZI_TONG2_MASKS = [
  0b111111, // 0: D  (2 / Re)  — 六孔全按 ●●●●●●
  0b111110, // 1: Eb (#2 / b3) — 半开第1孔
  0b111110, // 2: E  (3 / Mi)  — 按前五孔 ●●●●●○
  0b111101, // 3: F  (4 / Fa)  — 叉指 ●●●●○● (开第2孔按第1孔)
  0b111100, // 4: F# (#4)      — 按前四孔 ●●●●○○
  0b111000, // 5: G  (5 / Sol) — 按前三孔 ●●●○○○
  0b110100, // 6: G# (#5)      — 叉指 ●●○●○○
  0b110000, // 7: A  (6 / La)  — 按前两孔 ●●○○○○
  0b101100, // 8: Bb (b7)      — 叉指 ●○●●○○
  0b100000, // 9: B  (7 / Si)  — 按前一孔 ●○○○○○
  0b011000, // 10: C (1 / Do)  — 叉指 ○●●○○○ (开第6孔按第5/4孔)
  0b000000  // 11: C# (#1)     — 全放开 ○○○○○○
];

export const DIZI_FINGERING_MODES = {
  tong5: {
    id: 'tong5',
    label: '筒音作 5',
    shortLabel: '筒音作5',
    desc: '标准 C 调指法：5 全按 · 1 按前三孔',
    baseMidi: 67,      // G4 (5 / Sol)
    overblowMidi: 79,  // G5+ 超吹高八度
    masks: DIZI_HOLE_MASKS,
    holeMidis: [67, 69, 71, 72, 74, 76] // DiziHole_0..5 (尾->首: G4 A4 B4 C5 D5 E5)
  },
  tong2: {
    id: 'tong2',
    label: '筒音作 2',
    shortLabel: '筒音作2',
    desc: '经典民乐指法：2 全按 · 5 按前三孔',
    baseMidi: 62,      // D4 (2 / Re)
    overblowMidi: 74,  // D5+ 超吹高八度
    masks: DIZI_TONG2_MASKS,
    holeMidis: [62, 64, 65, 67, 69, 71] // DiziHole_0..5 (尾->首: D4 E4 F4 G4 A4 B4)
  }
};

export function getDiziFingeringInfo(soundingMidi, mode = 'tong5') {
  const cfg = DIZI_FINGERING_MODES[mode] || DIZI_FINGERING_MODES.tong5;
  const midi = Number.isFinite(soundingMidi) ? Math.round(soundingMidi) : cfg.baseMidi;
  const deg = (((midi - cfg.baseMidi) % 12) + 12) % 12;
  const mask = cfg.masks[deg] ?? 0b111000;
  const isOverblow = midi >= cfg.overblowMidi;
  return {
    mask,
    dots: formatDiziMaskDots(mask),
    isOverblow,
    modeLabel: cfg.shortLabel,
    mode: cfg.id,
    baseMidi: cfg.baseMidi,
    deg
  };
}

export const BUILTIN_INSTRUMENT_DEFS = [
  {
    id: 'piano',
    label: '钢琴',
    name: '敞开式立式钢琴',
    short: '钢琴 (88键)',
    category: 'keyboard',
    modelUrl: './assets/grand_piano.glb',
    defaultPiece: 'castle_in_sky',
    sampleLabel: 'Salamander 3 力度层 + 机械共鸣实录',
    range: 'A0 – C8 (88 键)',
    desc: '敞开式音乐厅立式钢琴：外露 88 组白蜡木芯键、联动器（Wippen）、羊毛击弦琴槌、铸铁金框、铜缠斜跨低音弦、云杉音板与可点击三踏板（左柔音 / 中保持 / 右延音）。',
    tip: '在屏幕黑白键上方轻奏、下方强奏，可听到三档不同的击弦音色。按住延音踏板松键，再抬起踏板，听琴键回弹和琴弦止音的区别。',
    samples: {
      baseUrl: './assets/samples/piano/',
      all: PIANO_88_MIDIS,
      core: PIANO_CORE_MIDIS,
      ext: PIANO_EXT_MIDIS
    },
    acoustics: {
      attack: 0.0025,
      release: 0.56,
      damperTwoStage: true,
      minManualRingSec: 0.11,
      gainBoost: 1.18,
      // Leave room for the stereo image already present in the recordings.
      panWidth: 0.32,
      panSpread: 96,
      noDamperAboveMidi: 90,
      naturalRing: false,
      sustainLoop: false,
      velLowpass: { minFreq: 2600, maxFreq: 19000, attackOctaves: 0.15, settleMs: 90, softAttack: 0.15 },
      eq: { type: 'highshelf', freq: 3400, brightBase: 0.72, brightGain: 3.6, velGain: 2.4 },
      unaCorda: { gainScale: 0.76, lowpassFreq: 3100 },
      velocityLayers: true,
      releaseResonance: true,
      mechanicalNoise: true
    },
    cameras: {
      player:  { pos: [0.54, 1.08, 4.38], target: [0.0, 0.36, -0.06] },
      closeup: { pos: [0.18, 0.84, 1.92], target: [0.0, 0.46, -0.06] },
      detail:  { pos: [1.46, 1.08, 1.34], target: [-0.08, 0.60, -0.18] },
      stage:   { pos: [2.88, 1.38, 4.44], target: [0.0, 0.38, -0.08] }
    },
    rigConfig: {
      type: 'keyboard88',
      isUpright: true,
      rotationY: 0,
      keyPrefix: 'Key_',
      keyPressRotX: 0.048,
      pedalPressRotX: 0.18,
      hammerThrowSign: -1,
      hammerThrowRad: 0.29,
      actionScale: 0.00145,
      pedals: {
        sustain: 'Pedal_Sustain',
        sostenuto: 'Pedal_Sostenuto',
        unaCorda: 'Pedal_UnaCorda'
      },
      hammersMeshName: 'PianoHammers',
      wippenMeshName: 'PianoWippens',
      hammerCount: 88,
      hammerStartMidi: 21,
      trebleStringsMeshName: 'TrebleStrings',
      bassStringsMeshName: 'BassStrings',
      bassSplitMidi: 52,
      whiteGlowHex: 0xf8ca6d,
      blackGlowHex: 0x38bdf8,
      whiteSparkHex: 0xf6ca72,
      blackSparkHex: 0x4cc2ff
    },
    hotspots: [
      { id: 'soundboard', meshName: 'PianoSoundboard', label: '云杉音板与斜跨铜弦', desc: '阿迪朗达克云杉立式共鸣音板配合四分格铸铁金架与斜跨铜缠低音弦，外露呈现纯正机械声学结构。', cam: 'detail', demoMidi: 60 },
      { id: 'hammers', meshName: 'PianoHammers', label: '88 组外露击弦机', desc: '全套联动器（Wippen）、攀带、托木与羊毛毡锤头随触键实时击弦回弹。', cam: 'detail', demoMidi: 72 },
      { id: 'keys', meshName: 'Key_60', label: '88 键白蜡木芯琴键', desc: '全音域 A0（左）– C8（右）L 缺口象牙贴面与白蜡木芯独立铰链琴键，高音区 F#6 以上真实无制音器余韵。', cam: 'closeup', demoMidi: 60 },
      { id: 'pedals', meshName: 'Pedal_Sustain', label: '三踏板系统 (可点击)', desc: '左柔音（Una Corda）、中保持音（Sostenuto）、右延音（Sustain），均支持 3D 实时交互。', cam: 'player', demoMidi: 48 }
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
    sampleLabel: 'FluidR3 交响竖琴实录 (C2–C6)',
    range: 'C2 – B5 (28 弦)',
    desc: '28 根红(C)/蓝(F)/金分色琴弦、16 槽鎏金凹纹立柱、新古典琴冠与 7 枚黄铜踏板，支持横向扫弦华丽琶音滑奏。',
    tip: '采用丰满延音交响竖琴实录采样（含 C2–A2 低音），按住左键横扫 3D 弦列即可奏出音乐厅琶音滑奏。',
    samples: {
      baseUrl: './assets/samples/harp/',
      all: SAMPLE_MIDIS_36_84,
      core: SAMPLE_CORE_36_84,
      ext: SAMPLE_EXT_36_84
    },
    acoustics: {
      attack: 0.003,
      release: 1.24,
      gainBoost: 1.15,
      panWidth: 0.27,
      panSpread: 82,
      pluck: { softMs: 3.4, repeatMs: 1.8, bodyMs: 155, bodyRatio: .76 },
      naturalRing: true,
      sustainLoop: false,
      pluckFallback: true,
      crossDampMaxRing: 10,
      crossDampSec: 0.12,
      velLowpass: { minFreq: 1450, maxFreq: 17500, exponent: 1.45, attackOctaves: 0.48, settleMs: 125, softAttack: 0.28 },
      eq: { type: 'highshelf', freq: 3400, brightBase: 0.72, brightGain: 3.0, velGain: 2.2 }
    },
    cameras: {
      player:  { pos: [0.0, 1.16, 6.14], target: [0.0, 0.58, 0.0] },
      closeup: { pos: [0.22, 0.96, 2.58], target: [0.0, 0.72, 0.0] },
      detail:  { pos: [-1.68, 1.84, 2.75], target: [0.0, 1.12, 0.0] },
      stage:   { pos: [2.72, 1.28, 4.55], target: [0.0, 0.62, 0.0] }
    },
    rigConfig: {
      type: 'pluckedStrings',
      rotationY: 0.24,
      stringPrefix: 'HarpString_',
      stringCount: 28,
      midis: HARP_STRING_MIDIS,
      hitboxMode: 'cylinder',
      hitUserDataKey: 'stringIdx',
      vibrateAxis: 'x',
      vibrateAmp: 0.012,
      vibrateFreq: 95,
      decayBase: 0.035,
      baseEmissive: 0.20,
      peakEmissive: 2.8,
      fallbackEmissiveHex: 0xf4c672,
      sparkHex: 0xf6ca72
    },
    hotspots: [
      { id: 'crown', meshName: 'HarpCrown', label: '新古典鎏金琴冠', desc: '连接 16 槽凹纹立柱与弯曲颈梁，承受整排琴弦数吨拉力。', cam: 'detail', demoMidi: 76 },
      { id: 'strings', meshName: 'HarpString_14', label: '28 根分色琴弦', desc: '红弦标示 C 音、蓝弦标示 F 音，便于大跨度琶音与滑奏定位。', cam: 'closeup', demoMidi: 60 },
      { id: 'soundbox', meshName: 'HarpSpruceFace', label: '倾斜云杉音箱', desc: '宽底窄顶的梯形共鸣箱，为 C2 低音弦提供丰满深沉的混响支撑。', cam: 'player', demoMidi: 48 }
    ]
  },
  {
    id: 'violin',
    label: '小提琴',
    name: '标准 Stradivari 4/4 小提琴',
    short: '小提琴 (4弦)',
    category: 'orchestral',
    modelUrl: './assets/violin.glb',
    defaultPiece: 'vivaldi_spring',
    sampleLabel: 'MusyngKite Violin 全音域实录',
    range: 'G3 – C7 (4 弦)',
    desc: '拱形云杉面板与虎纹枫木背侧板、F 孔与乌木指板，演奏时 G/D/A/E 四弦震颤、指板声学按弦定位，Pernambuco 琴弓按换弦倾角交替推拉。',
    tip: '按住屏幕琴键向下滑动可渐强，向上滑动可渐弱。横滑到相邻琴键体验连弓，松开再按可重新起弓。',
    samples: {
      baseUrl: './assets/samples/violin/',
      all: SAMPLE_MIDIS_48_96,
      core: SAMPLE_CORE_48_96,
      ext: SAMPLE_EXT_48_96
    },
    acoustics: {
      attack: 0.028,
      release: 0.36,
      gainBoost: 1.10,
      panWidth: 0,
      slur: { maxStep: 5, gapMs: 22, fadeMs: 28, releaseHz: 1700 },
      naturalRing: false,
      maxPolyphony: 2,
      polyChokeSec: 0.036,
      sustainLoop: { startRatio: 0.28, endRatio: 0.72 },
      vibrato: { rate: 5.3, depthCents: 6.2, delaySec: 0.14, rampSec: 0.26 },
      velLowpass: { minFreq: 1850, maxFreq: 16000, exponent: 1.48, attackOctaves: -0.22, settleMs: 88, softAttack: 0.65 },
      eq: { type: 'highshelf', freq: 3600, brightBase: 0.72, brightGain: 2.4, velGain: 1.8 }
    },
    cameras: {
      player:  { pos: [0.0, 0.89, 4.58], target: [0.0, 0.45, 0.0] },
      closeup: { pos: [0.16, 0.72, 1.86], target: [0.0, 0.42, 0.02] },
      detail:  { pos: [-1.72, 1.04, 2.15], target: [0.0, 0.48, 0.0] },
      stage:   { pos: [2.42, 1.18, 3.76], target: [0.0, 0.50, 0.0] }
    },
    rigConfig: {
      type: 'bowedStrings',
      rotationY: 0.24,
      stringPrefix: 'ViolinString_',
      openMidis: VIOLIN_STRING_MIDIS,
      bowMeshName: 'ViolinBow',
      bowTiltMap: [0.13, 0.045, -0.045, -0.13],
      bowStrokeAmp: 0.26,
      vibrateAxis: 'x',
      vibrateAmp: 0.006,
      vibrateFreq: 115,
      decayBase: 0.06,
      baseEmissive: 0.10,
      peakEmissive: 2.4,
      fallbackEmissiveHex: 0xf4c672,
      sparkHex: 0xf6ca72,
      stopMarker: {
        enabled: true,
        maxStopRatio: 0.82,
        colorHex: 0xffcf6e,
        emissiveHex: 0xffb338,
        radius: 0.0155,
        minHoldMs: 260
      }
    },
    hotspots: [
      { id: 'bridge', meshName: 'ViolinBridge', label: '雕刻枫木琴码', desc: '将 4 根琴弦振动精准传导至云杉面板与内部音柱的核心桥梁。', cam: 'closeup', demoMidi: 69 },
      { id: 'bow', meshName: 'ViolinBow', label: 'Pernambuco 琴弓', desc: '演奏不同音区自动改变运弓换弦倾角（G/D/A/E）并交替上下弓。', cam: 'detail', demoMidi: 76 },
      { id: 'fingerboard', meshName: 'ViolinFingerboard', label: '乌木指板与四弦', desc: 'G3 / D4 / A4 / E5 四弦定音，演奏时实时标示左手声学按弦把位。', cam: 'player', demoMidi: 62 }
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
    sampleLabel: 'MusicianExtended 6秒中国竹笛实录',
    range: 'C3 – C7 (6 音孔)',
    desc: '6 节苦竹竹管、半透明芦苇笛膜、朱红丝线缠线、两端牛角护套与红木铜箍展示架；实时驱动 C 调筒音作 5 真实六孔按闭指法与笛膜微震。',
    tip: '支持「筒音作 5」和「筒音作 2」。按住屏幕琴键上下滑动可改变气息强弱，横滑到相邻音可连吹。',
    samples: {
      baseUrl: './assets/samples/dizi/',
      all: SAMPLE_MIDIS_48_96,
      core: SAMPLE_CORE_48_96,
      ext: SAMPLE_EXT_48_96
    },
    acoustics: {
      attack: 0.012,
      release: 0.22,
      gainBoost: 0.98,
      panWidth: 0,
      slur: { maxStep: 5, gapMs: 20, fadeMs: 14, releaseHz: 2300 },
      monophonic: true,
      monoChokeSec: 0.024,
      naturalRing: false,
      sustainLoop: { startRatio: 0.31, endRatio: 0.73 },
      vibrato: { rate: 4.9, depthCents: 4.0, delaySec: 0.16, rampSec: 0.26 },
      velLowpass: { minFreq: 2350, maxFreq: 17500, exponent: 1.52, attackOctaves: -0.32, settleMs: 72, softAttack: 0.5 },
      eq: { type: 'peaking', freq: 3000, Q: 1.2, brightScale: 1.2, velGain: 1.0 }
    },
    cameras: {
      player:  { pos: [0.0, 0.92, 3.18], target: [0.0, -0.06, 0.0] },
      closeup: { pos: [-0.15, 0.58, 1.58], target: [-0.15, -0.06, 0.0] },
      detail:  { pos: [1.74, 0.76, 1.70], target: [0.20, -0.08, 0.0] },
      stage:   { pos: [-1.92, 0.90, 3.02], target: [0.0, -0.08, 0.0] }
    },
    rigConfig: {
      type: 'fluteHoles',
      rotationY: 0,
      holePrefix: 'DiziHole_',
      holeCount: 6,
      membraneMeshName: 'DiziMembraneSkin',
      defaultFingeringMode: 'tong5',
      fingeringModes: DIZI_FINGERING_MODES,
      minHoldMs: 260,
      fingerCapPrefix: 'DiziFingerCap_',
      holeNormalGltf: [0, Math.sin(52 * Math.PI / 180), Math.cos(52 * Math.PI / 180)],
      capRadius: 0.0172,
      capHeight: 0.0068,
      capClosedOffset: 0.0052,
      capOpenOffset: 0.026,
      closedHex: 0x62f2c4,
      closedEmissiveHex: 0x2de3a8,
      openHex: 0xd8be78,
      sparkHex: 0x4ae8c3
    },
    hotspots: [
      { id: 'embouchure', meshName: 'DiziEmbouchureRim', label: '吹孔与气声瞬态', desc: '气流斜切吹孔边棱激发管柱驻波，形成清亮灵动的起音气声。', cam: 'closeup', demoMidi: 72 },
      { id: 'membrane', meshName: 'DiziMembraneSkin', label: '芦苇笛膜 (实时震颤)', desc: '中国竹笛标志性高频谐振源（~3.1kHz），吹奏时随音频能量实时微震反光。', cam: 'closeup', demoMidi: 74 },
      { id: 'holes', meshName: 'DiziHole_3', label: '六枚错落音孔 (筒音作5)', desc: '从靠近笛膜向前数：全按六孔为 5，按前三孔为 1（Do），按前二孔为 2，按前一孔为 3，叉指为 4。', cam: 'player', demoMidi: 60 }
    ]
  },
  {
    id: 'guitar',
    label: '吉他',
    name: '黑金 Les Paul 舞台电吉他',
    short: '吉他 (6弦)',
    category: 'guitar',
    modelUrl: './assets/guitar.glb',
    defaultPiece: 'seishun_complex',
    sampleLabel: 'FlameStudios Les Paul 琴桥实录 · 双级过载 + 4×12 V30 箱体',
    range: 'E2 – E6 (6 弦 22 品)',
    desc: '经典黑金单缺角拱面琴体、金边包边与双线圈镀金拾音器、22 品乌木指板镶嵌珍珠贝壳品记、6 根独立金属弦与舞台落地支架。采用 FlameStudios Gibson Les Paul 琴桥实录，逐音经过 8 倍过采样双级过载与双麦 4×12 Celestion V30 箱体卷积。轻拨清亮，重拨带有饱满的中频和绵长的延音。',
    tip: '内置动漫曲默认由一把电吉他独奏。快速乐句交替拨弦、击弦和勾弦，长音渐入揉弦。在「音轨混音」取消主音轨独奏，可加入节奏吉他。',
    samples: {
      baseUrl: './assets/samples/guitar/',
      all: SAMPLE_MIDIS_GUITAR,
      core: SAMPLE_CORE_GUITAR,
      ext: SAMPLE_EXT_GUITAR
    },
    acoustics: {
      attack: 0.006,
      release: 0.14,
      minManualRingSec: 0.24,
      gainBoost: 0.95,
      panWidth: 0,
      pluck: { softMs: 1.4, repeatMs: 1.1, bodyMs: 110, bodyRatio: .84 },
      naturalRing: false,
      ignoreSustain: true,
      maxPolyphony: 4,
      polyChokeSec: 0.028,
      reverbScale: 0.32,
      minPlayableMidi: 40,
      maxPlayableMidi: 86,
      sustainLoop: false,
      pluckFallback: false,
      crossDampMaxRing: 4,
      crossDampSec: 0.036,
      vibrato: { rate: 5.2, depthCents: 9, delaySec: 0.28, rampSec: 0.28, minMidi: 62 },
      velLowpass: { minFreq: 3200, maxFreq: 10000, attackOctaves: 0.24, settleMs: 64, softAttack: 0.28 },
      twinGuitar: {
        leadTrackKey: 'midi_0',
        rhythmTrackKey: 'midi_1',
        leadPan: 0.14,
        rhythmPan: -0.22,
        rhythmVelMin: 0.30,
        rhythmVelBoost: 0.96,
        rhythmGainScale: 0.72,
        leadMonoChokeSec: 0.032,
        rhythmMaxPoly: 2
      },
      cabBus: {
        linearOnly: true,
        hpfFreq: 65,
        midFreq: 1450,
        midQ: 0.75,
        midGain: 0.5,
        cabLpFreq: 5600,
        cabLpQ: 0.68,
        outGain: 0.96
      },
      eq: { type: 'highshelf', freq: 3100, brightBase: 0.72, brightGain: 2.2, velGain: 1.4 }
    },
    cameras: {
      player:  { pos: [0.64, 1.05, 4.65], target: [0.0, 0.45, 0.0] },
      closeup: { pos: [0.14, 0.76, 1.92], target: [0.0, 0.52, 0.02] },
      detail:  { pos: [-1.58, 0.94, 2.08], target: [0.0, 0.54, 0.0] },
      stage:   { pos: [2.36, 1.12, 3.68], target: [0.0, 0.52, 0.0] }
    },
    rigConfig: {
      type: 'frettedStrings',
      rotationY: 0,
      stringPrefix: 'GuitarString_',
      openMidis: GUITAR_STRING_MIDIS,
      maxFret: 22,
      vibrateAxis: 'x',
      vibrateAmp: 0.0085,
      vibrateFreq: 112,
      decayBase: 0.042,
      baseEmissive: 0.14,
      peakEmissive: 2.9,
      fallbackEmissiveHex: 0xf4c672,
      sparkHex: 0xf6ca72,
      fretMarker: {
        enabled: true,
        colorHex: 0xffd36e,
        emissiveHex: 0xffb338,
        radius: 0.0145,
        minHoldMs: 260
      }
    },
    hotspots: [
      { id: 'pickups', meshName: 'GuitarPickup_Bridge', label: '双线圈镀金拾音器', desc: 'Les Paul Custom 标志性双 Humbucker 拾音器与四枚金帽旋钮，兼具温润厚实中频与清澈颗粒感。', cam: 'closeup', demoMidi: 64 },
      { id: 'fretboard', meshName: 'GuitarFingerboard', label: '22 品乌木指板与品记', desc: '按声学十二平均律公式精准排布 22 枚金属品丝与珍珠贝壳块状品记，演奏时实时亮起左手按品光点。', cam: 'detail', demoMidi: 69 },
      { id: 'bridge', meshName: 'GuitarBridge', label: '6 弦 Tune-O-Matic 琴桥', desc: '独立 6 弦标准定音（E2/A2/D3/G3/B3/E4），支持 3D 拨弦与一键和弦扫弦。', cam: 'player', demoMidi: 52 }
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
    sampleLabel: 'MusicianExtended 中国古筝实录 (C2–C6)',
    range: 'G2 – G6 (21 弦五声调式)',
    desc: '21 根两段式琴弦（近身一弦为高音、远身二十一弦为低音，绿弦标示宫音）、S 曲雁柱、焦尾泡桐弧面面板与红木筝首筝尾。',
    tip: '采用纯正中国古筝实录采样，支持 C/D/G 五声定弦切换、一键五声刮奏、按音滑音（Pitch Bend）与摇指连弹（Tremolo）。',
    samples: {
      baseUrl: './assets/samples/guzheng/',
      all: SAMPLE_MIDIS_36_84,
      core: SAMPLE_CORE_36_84,
      ext: SAMPLE_EXT_36_84
    },
    acoustics: {
      attack: 0.0025,
      release: 1.18,
      gainBoost: 1.16,
      panWidth: 0.25,
      panSpread: 88,
      pluck: { softMs: 2.1, repeatMs: 1.25, bodyMs: 95, bodyRatio: .67 },
      naturalRing: true,
      sustainLoop: false,
      pluckFallback: true,
      velLowpass: { minFreq: 1750, maxFreq: 18000, exponent: 1.5, attackOctaves: 0.68, settleMs: 80, softAttack: 0.14 },
      eq: { type: 'highshelf', freq: 3500, brightBase: 0.72, brightGain: 2.8, velGain: 2.2 }
    },
    cameras: {
      player:  { pos: [0.55, 2.54, 3.52], target: [0.0, 0.02, 0.0] },
      closeup: { pos: [0.15, 0.90, 1.88], target: [0.0, 0.06, 0.0] },
      detail:  { pos: [1.85, 1.08, 1.82], target: [0.35, 0.08, 0.0] },
      stage:   { pos: [-2.28, 1.52, 3.48], target: [0.0, 0.04, 0.0] }
    },
    rigConfig: {
      type: 'pluckedStrings',
      rotationY: 0,
      stringPrefix: 'GuzhengString_',
      stringCount: 21,
      midis: GUZHENG_STRING_MIDIS,
      hitboxMode: 'box',
      hitboxPad: [0.0, 0.045, 0.011],
      hitUserDataKey: 'gzIdx',
      supportsDynamicTuning: true,
      vibrateAxis: 'y',
      vibrateAmp: 0.010,
      vibrateFreq: 108,
      decayBase: 0.035,
      baseEmissive: 0.18,
      peakEmissive: 2.8,
      fallbackEmissiveHex: 0x47e3bf,
      sparkHex: 0x4ae8c3
    },
    hotspots: [
      { id: 'body', meshName: 'GuzhengBody', label: '焦尾泡桐弧面音板', desc: '兰考泡桐天然疏松木纹赋予古筝清越悠扬的“松透”音色。', cam: 'detail', demoMidi: 60 },
      { id: 'strings', meshName: 'GuzhengString_12', label: '21 弦五声定弦', desc: '绿弦标示宫音，近身细弦为高音、远身粗弦为低音，左侧按弦可滑出韵味滑音。', cam: 'closeup', demoMidi: 67 },
      { id: 'head', meshName: 'GuzhengHead', label: '红木前岳山与筝首', desc: '右侧雕花红木筝首封装弦轴，稳固张力并垂饰国风丝绸流苏。', cam: 'detail', demoMidi: 72 }
    ]
  },
  {
    id: 'horn',
    label: '圆号',
    name: '双排法国圆号',
    short: '法国圆号',
    category: 'orchestral',
    modelUrl: './assets/french_horn.glb',
    defaultPiece: 'mozart_horn_rondo',
    sampleLabel: 'FluidR3 交响法国圆号实录 (C2–C6)',
    range: 'C2 – C6 (3 转阀)',
    desc: '连续扫掠吹管与 1.4 圈黄铜主管、指数扩散喇叭口、缝线皮革护手与 3 枚可动转阀，映射真实 F 调圆号三转阀指法（空管泛音全抬阀）。',
    tip: '点击转阀或使用外接 MIDI 演奏。按住屏幕琴键向下滑动，听圆号从柔和的弱奏逐渐变亮，向上滑动可收弱。',
    samples: {
      baseUrl: './assets/samples/horn/',
      all: SAMPLE_MIDIS_36_84,
      core: SAMPLE_CORE_36_84,
      ext: SAMPLE_EXT_36_84
    },
    acoustics: {
      attack: 0.014,
      release: 0.32,
      gainBoost: 1.06,
      panWidth: 0,
      slur: { maxStep: 7, gapMs: 28, fadeMs: 24, releaseHz: 920 },
      monophonic: true,
      monoChokeSec: 0.024,
      naturalRing: false,
      sustainLoop: { startRatio: 0.26, endRatio: 0.72 },
      vibrato: { rate: 4.6, depthCents: 2.8, delaySec: 0.24, rampSec: 0.30 },
      velLowpass: { minFreq: 880, maxFreq: 14500, exponent: 1.75, attackOctaves: -0.38, settleMs: 110, softAttack: 0.8 },
      eq: { type: 'highshelf', freq: 2900, brightBase: 0.72, brightGain: 2.6, velGain: 2.2 }
    },
    cameras: {
      player:  { pos: [1.16, 0.88, 3.04], target: [0.0, 0.12, 0.0] },
      closeup: { pos: [-0.24, 0.46, 1.58], target: [-0.04, 0.16, 0.0] },
      detail:  { pos: [1.54, 0.74, 1.60], target: [0.04, 0.16, 0.0] },
      stage:   { pos: [-1.82, 0.94, 3.02], target: [0.0, 0.12, 0.0] }
    },
    rigConfig: {
      type: 'brassValves',
      rotationY: -0.18,
      valvePrefix: 'Valve_',
      valveCount: 3,
      valveMidis: [67, 64, 61],
      valveMasks: HORN_VALVE_MASKS,
      pressRotX: 0.24,
      bellMeshName: 'HornMainBody',
      mouthpieceMeshName: 'HornMouthpiece',
      glowHex: 0xf8ca6d,
      sparkHex: 0xf6ca72
    },
    hotspots: [
      { id: 'mouthpiece', meshName: 'HornMouthpiece', label: '深漏斗形银号嘴', desc: '圆号标志性的深锥形杯口带来如丝绒般温润圆滑的铜管音色。', cam: 'closeup', demoMidi: 60 },
      { id: 'valves', meshName: 'Valve_1', label: '三枚旋转活塞转阀', desc: '通过 3 枚转阀组合改变管长（1 降全音 / 2 降半音 / 3 降小三度，自然泛音空管全抬）。', cam: 'detail', demoMidi: 67 }
    ]
  },
  {
    id: 'drums',
    label: '架子鼓',
    name: '黑金音乐会原声架子鼓',
    short: '架子鼓 (5鼓4镲)',
    category: 'percussion',
    modelUrl: './assets/drum_kit.glb',
    defaultPiece: 'drum_rock_groove',
    sampleLabel: 'Versilian Virtuosity Drums 多麦位 24-bit 实录 (11 鼓镲)',
    range: 'GM 打击乐 · 5 鼓 4 镲',
    desc: '22寸曜石黑金底鼓（配可动毛毡击锤）、14寸军鼓、双悬吊通鼓、16寸落地通鼓、4面手工车纹B20青铜镲片（踩镲/双吊镲/叮叮镲）与联动挥击胡桃木双鼓槌；全套 11 声部来自同一座波士顿现场实录原声枫木鼓组（近麦+立体声顶麦+厅堂麦相位融合）。',
    tip: '支持直接点击 3D 鼓面与青铜镲片、底部 10 枚触控打击垫、键盘快捷键（Z底鼓/X军鼓/C闭镲/V开镲/Q吊镲/E叮叮镲）及真实 GM 第 10 通道鼓轨合奏与智能伴奏律动。',
    samples: {
      baseUrl: './assets/samples/drums/',
      all: DRUM_KIT_MIDIS,
      core: DRUM_CORE_MIDIS,
      ext: DRUM_EXT_MIDIS
    },
    acoustics: {
      isPercussion: true,
      ignoreTranspose: true,
      ignoreSustain: true,
      attack: 0.0015,
      release: 0.28,
      gainBoost: 1.16,
      panWidth: 0.48,
      panSpread: 24,
      reverbScale: 0.34,
      naturalRing: true,
      sustainLoop: false,
      velLowpass: { minFreq: 4200, maxFreq: 19500, attackOctaves: 0.2, settleMs: 48, softAttack: 0 },
      eq: { type: 'highshelf', freq: 4200, brightBase: 0.72, brightGain: 2.4, velGain: 2.2 }
    },
    cameras: {
      player:  { pos: [0.0, 1.82, 4.18], target: [0.0, 0.56, 0.02] },
      closeup: { pos: [-0.26, 1.24, 2.18], target: [-0.14, 0.68, -0.04] },
      detail:  { pos: [1.88, 1.56, 2.08], target: [0.04, 0.68, 0.02] },
      stage:   { pos: [-2.42, 1.72, 3.62], target: [0.0, 0.60, 0.0] }
    },
    rigConfig: {
      type: 'percussionKit',
      rotationY: 0,
      beaterMeshName: 'DrumBeater',
      stickLName: 'DrumStick_L',
      stickRName: 'DrumStick_R',
      pieces: {
        kick:    { meshName: 'DrumHead_kick',    midi: 36, kind: 'kick',   sparkHex: 0xf5b856 },
        snare:   { meshName: 'DrumHead_snare',   midi: 38, kind: 'drum',   sparkHex: 0xffd97d },
        tom_hi:  { meshName: 'DrumHead_tom_hi',  midi: 50, kind: 'drum',   sparkHex: 0x60a5fa },
        tom_mid: { meshName: 'DrumHead_tom_mid', midi: 47, kind: 'drum',   sparkHex: 0x4ade80 },
        tom_low: { meshName: 'DrumHead_tom_low', midi: 45, kind: 'drum',   sparkHex: 0xfb7185 },
        hihat:   { meshName: 'DrumPiece_hihat',  midi: 42, kind: 'cymbal', sparkHex: 0x5eead4 },
        crash:   { meshName: 'DrumPiece_crash',  midi: 49, kind: 'cymbal', sparkHex: 0xf4c672 },
        ride:    { meshName: 'DrumPiece_ride',   midi: 51, kind: 'cymbal', sparkHex: 0xfbbf24 },
        crash2:  { meshName: 'DrumPiece_crash2', midi: 57, kind: 'cymbal', sparkHex: 0xffe49e }
      }
    },
    hotspots: [
      { id: 'kick', meshName: 'DrumHead_kick', label: '22寸曜石黑金底鼓', desc: '深邃有力的低频心跳核心，搭配脚踏毛毡击锤实时联动驱动全场律动。', cam: 'player', demoMidi: 36 },
      { id: 'snare', meshName: 'DrumHead_snare', label: '14寸清脆军鼓', desc: '涂白鼓皮配底部金属响弦，承载反拍重音、边击与爆发滚奏。', cam: 'closeup', demoMidi: 38 },
      { id: 'cymbals', meshName: 'DrumPiece_crash', label: 'B20 手工青铜套镲', desc: '踩镲支持闭镲即时消音（Hi-Hat Choke），吊镲与叮叮镲敲击时真实阻尼摇曳。', cam: 'detail', demoMidi: 49 },
      { id: 'toms', meshName: 'DrumHead_tom_hi', label: '三联音阶通鼓组', desc: '高/中/落地三只渐变音高通鼓，轻松奏出华丽摇滚过门（Fill-In）。', cam: 'closeup', demoMidi: 50 }
    ]
  }
];
