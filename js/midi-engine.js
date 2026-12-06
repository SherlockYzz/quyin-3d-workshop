/**
 * Standard MIDI File (SMF Type 0/1) Parser, Smart Re-Pedaling,
 * Real-Time Chord Recognition Engine, and Curated 8-Piece Concert Repertoire.
 */

import { NOTE_NAMES } from './constants.js';

// ============================================================
// 1. REAL-TIME CHORD RECOGNITION ENGINE
// ============================================================
const CHORD_TEMPLATES = [
  { name: '',      intervals: [0, 4, 7] },
  { name: 'm',     intervals: [0, 3, 7] },
  { name: 'maj7',  intervals: [0, 4, 7, 11] },
  { name: 'm7',    intervals: [0, 3, 7, 10] },
  { name: '7',     intervals: [0, 4, 7, 10] },
  { name: 'sus4',  intervals: [0, 5, 7] },
  { name: 'sus2',  intervals: [0, 2, 7] },
  { name: 'add9',  intervals: [0, 2, 4, 7] },
  { name: 'madd9', intervals: [0, 2, 3, 7] },
  { name: '6',     intervals: [0, 4, 7, 9] },
  { name: 'm6',    intervals: [0, 3, 7, 9] },
  { name: 'dim',   intervals: [0, 3, 6] },
  { name: 'dim7',  intervals: [0, 3, 6, 9] },
  { name: 'm7b5',  intervals: [0, 3, 6, 10] },
  { name: 'aug',   intervals: [0, 4, 8] },
  { name: 'maj9',  intervals: [0, 2, 4, 7, 11] },
  { name: 'm9',    intervals: [0, 2, 3, 7, 10] },
  { name: '9',     intervals: [0, 2, 4, 7, 10] },
  { name: '5',     intervals: [0, 7] }
];

export function detectChord(midiNotes) {
  if (!midiNotes || midiNotes.length < 2) return '';
  const sorted = [...midiNotes].sort((a, b) => a - b);
  const bassPc = ((sorted[0] % 12) + 12) % 12;
  const pcs = [...new Set(sorted.map(m => ((m % 12) + 12) % 12))];
  if (pcs.length < 2) return '';

  let best = null;
  let bestScore = -1;

  for (const root of pcs) {
    const rel = new Set(pcs.map(pc => (pc - root + 12) % 12));
    for (const tpl of CHORD_TEMPLATES) {
      if (tpl.intervals.length === 2 && pcs.length > 2) continue;
      const allPresent = tpl.intervals.every(iv => rel.has(iv));
      if (!allPresent) continue;
      const extra = rel.size - tpl.intervals.length;
      if (extra > 1) continue;
      let score = tpl.intervals.length * 10 - extra * 6;
      if (root === bassPc) score += 5; // Prefer root position
      if (score > bestScore) {
        bestScore = score;
        const slash = (root !== bassPc && tpl.intervals.length >= 3) ? `/${NOTE_NAMES[bassPc]}` : '';
        best = `${NOTE_NAMES[root]}${tpl.name}${slash}`;
      }
    }
  }
  return best || '';
}

// ============================================================
// 2. STANDARD MIDI FILE PARSER (SMF Type 0 & Type 1)
// ============================================================
export function parseMidiFile(arrayBuffer) {
  const d = new DataView(arrayBuffer);
  let p = 0;
  const readStr = n => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(p++)); return s; };
  const readU32 = () => { const v = d.getUint32(p); p += 4; return v; };
  const readU16 = () => { const v = d.getUint16(p); p += 2; return v; };
  const readVLQ = () => {
    let v = 0, b, guard = 0;
    do { b = d.getUint8(p++); v = (v << 7) | (b & 0x7f); } while ((b & 0x80) && ++guard < 5 && p < d.byteLength);
    return v;
  };

  if (d.byteLength < 14 || readStr(4) !== 'MThd') throw new Error('无效的 MIDI 文件头');
  const hLen = readU32();
  readU16(); // format
  const nTracks = readU16();
  const tpq = readU16();
  if (!tpq) throw new Error('无效的 MIDI 时间分辨率');
  p = 8 + hLen;

  const rawEvents = [];
  for (let tr = 0; tr < nTracks; tr++) {
    if (p + 8 > d.byteLength) break;
    const id = readStr(4), len = readU32(), end = Math.min(d.byteLength, p + len);
    if (id !== 'MTrk') { p = end; continue; }
    let tick = 0, runStatus = 0;
    while (p < end) {
      tick += readVLQ();
      if (p >= end) break;
      let st = d.getUint8(p);
      if (st < 0x80) st = runStatus;
      else { p++; if (st < 0xf0) runStatus = st; }

      if (st === 0xff) {
        if (p >= end) break;
        const metaType = d.getUint8(p++), mLen = readVLQ();
        if (metaType === 0x51 && mLen === 3 && p + 3 <= end) {
          const uspb = (d.getUint8(p) << 16) | (d.getUint8(p + 1) << 8) | d.getUint8(p + 2);
          rawEvents.push({ tick, type: 'tempo', uspb });
        }
        p += mLen;
      } else if (st === 0xf0 || st === 0xf7) {
        p += readVLQ();
      } else {
        const cmd = st & 0xf0;
        if (p >= end) break;
        const d1 = d.getUint8(p++);
        const d2 = (cmd === 0xc0 || cmd === 0xd0) ? 0 : (p < end ? d.getUint8(p++) : 0);
        if ((st & 0x0f) === 9) continue; // Skip GM drum channel 10
        if (cmd === 0x90 && d2 > 0) rawEvents.push({ tick, type: 'on', note: d1, vel: d2 / 127 });
        else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) rawEvents.push({ tick, type: 'off', note: d1 });
        else if (cmd === 0xb0 && d1 === 64) rawEvents.push({ tick, type: 'sustain', on: d2 >= 64 });
      }
    }
    p = end;
  }

  rawEvents.sort((a, b) => a.tick - b.tick);
  let curTick = 0, curSec = 0, uspb = 500000;
  return rawEvents.map(ev => {
    curSec += ((ev.tick - curTick) * uspb) / (tpq * 1e6);
    curTick = ev.tick;
    if (ev.type === 'tempo') uspb = ev.uspb;
    return { ...ev, timeMs: curSec * 1000 };
  }).filter(ev => ev.type !== 'tempo');
}

// ============================================================
// 3. SMART RE-PEDALING, VOICING & SAFE WATERFALL SPANS
// ============================================================
export function prepareMidiPerformance(rawEvents, inst = 'piano', { autoPedal = true, voiceBal = true } = {}) {
  const vels = new Set();
  let cc64Count = 0;
  rawEvents.forEach(ev => {
    if (ev.type === 'on') vels.add(Math.round(ev.vel * 100));
    if (ev.type === 'sustain') cc64Count++;
  });
  const isFlatVel = vels.size <= 2;

  let onIdx = 0;
  let events = rawEvents.map(ev => {
    if (ev.type !== 'on') return { ...ev };
    let v = ev.vel;
    if (voiceBal && isFlatVel) {
      if (ev.note >= 67) v = Math.min(0.94, 0.78 + (ev.note - 67) * 0.004);
      else if (ev.note <= 50) v = 0.68;
      else v = 0.61;
      // Subtle deterministic phrase-breathing contour for flat-velocity scores
      const phraseWave = Math.sin(onIdx * 0.65) * 0.025 + ((onIdx % 3) - 1) * 0.012;
      v = Math.max(0.22, Math.min(0.96, v + phraseWave));
    }
    onIdx++;
    return { ...ev, vel: v };
  });

  if (inst === 'piano' && cc64Count === 0 && autoPedal && events.length > 0) {
    const pedalEvents = [{ timeMs: Math.max(0, events[0].timeMs), type: 'sustain', on: true }];
    let lastPedalChange = events[0].timeMs;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type !== 'on') continue;
      const elapsed = ev.timeMs - lastPedalChange;
      const isNewBass = ev.note <= 55 && elapsed >= 360;
      const isLongHold = elapsed >= 1800;
      if (isNewBass || isLongHold) {
        const liftMs = Math.max(0, ev.timeMs - 18);
        const catchMs = Math.max(0, ev.timeMs - 2);
        pedalEvents.push({ timeMs: liftMs, type: 'sustain', on: false });
        pedalEvents.push({ timeMs: catchMs, type: 'sustain', on: true });
        lastPedalChange = ev.timeMs;
      }
    }
    const lastMs = events[events.length - 1].timeMs;
    pedalEvents.push({ timeMs: lastMs + 350, type: 'sustain', on: false });
    events = events.concat(pedalEvents);
  }

  events.sort((a, b) => a.timeMs - b.timeMs || (a.type === 'off' ? -1 : 1));

  // Build note spans and track maxNoteDurMs so waterfall binary search NEVER drops long notes!
  const activeStart = new Map();
  const spans = [];
  let maxMs = 0;
  let maxNoteDurMs = 600;
  events.forEach(ev => {
    if (ev.timeMs > maxMs) maxMs = ev.timeMs;
    if (ev.type === 'on') {
      if (!activeStart.has(ev.note)) activeStart.set(ev.note, []);
      activeStart.get(ev.note).push(ev.timeMs);
    } else if (ev.type === 'off') {
      const st = activeStart.get(ev.note)?.shift();
      if (st !== undefined) {
        const endMs = Math.max(st + 60, ev.timeMs);
        const dur = endMs - st;
        if (dur > maxNoteDurMs) maxNoteDurMs = dur;
        spans.push({ midi: ev.note, startMs: st, endMs });
      }
    }
  });
  activeStart.forEach((arr, midi) => arr.forEach(st => {
    const endMs = st + 450;
    if (endMs > maxMs) maxMs = endMs;
    if (450 > maxNoteDurMs) maxNoteDurMs = 450;
    spans.push({ midi, startMs: st, endMs });
  }));
  spans.sort((a, b) => a.startMs - b.startMs);

  return { events, spans, maxNoteDurMs, durationMs: maxMs + 1200, hasNativePedal: cc64Count > 0 };
}

// ============================================================
// 4. CURATED 8-PIECE BUILT-IN REPERTOIRE (ALL 6 INSTRUMENTS COVERED!)
// ============================================================
function notesToEvents(bpm, notes) {
  const spb = 60 / bpm;
  const ev = [];
  notes.forEach(([b, m, dur, v]) => {
    ev.push({ timeMs: b * spb * 1000, type: 'on', note: m, vel: v });
    ev.push({ timeMs: (b + dur) * spb * 1000, type: 'off', note: m });
  });
  return ev;
}

function buildJasmineEvents() {
  return notesToEvents(88, [
    [0,64,1.0,0.84],[1,64,0.5,0.80],[1.5,67,0.5,0.84],[2,69,0.5,0.86],[2.5,72,0.5,0.90],[3,72,0.5,0.86],[3.5,69,0.5,0.82],
    [4,67,1.0,0.86],[4,55,2.0,0.66],[5,67,0.5,0.80],[5.5,69,0.5,0.84],[6,67,2.0,0.86],[6,48,2.0,0.68],
    [8,64,1.0,0.84],[9,64,0.5,0.80],[9.5,67,0.5,0.84],[10,69,0.5,0.86],[10.5,72,0.5,0.90],[11,72,0.5,0.86],[11.5,69,0.5,0.82],
    [12,67,1.0,0.86],[12,55,2.0,0.66],[13,67,0.5,0.80],[13.5,69,0.5,0.84],[14,67,2.0,0.86],
    [16,67,1.0,0.86],[17,67,1.0,0.84],[18,67,1.0,0.84],[19,64,0.5,0.82],[19.5,67,0.5,0.86],
    [20,69,1.0,0.88],[20,57,2.0,0.66],[21,69,1.0,0.84],[22,67,2.0,0.86],
    [24,64,1.0,0.84],[25,62,0.5,0.80],[25.5,64,0.5,0.84],[26,67,1.0,0.86],[27,64,0.5,0.82],[27.5,62,0.5,0.80],
    [28,60,3.2,0.88],[28,48,3.2,0.68],[28.15,55,3.0,0.66],[28.30,64,2.8,0.74],[28.45,67,2.6,0.78],[28.60,72,2.5,0.86]
  ]);
}

function buildLiangzhuEvents() {
  return notesToEvents(68, [
    [0,67,1.5,0.78],[1.5,69,0.5,0.74],[2,71,2.0,0.84],[4,74,1.5,0.88],[5.5,71,0.5,0.76],[6,69,1.0,0.80],[7,67,1.0,0.78],
    [8,64,1.5,0.82],[9.5,67,0.5,0.76],[10,69,2.0,0.86],[12,67,1.0,0.78],[13,64,1.0,0.74],[14,62,2.0,0.80],
    [16,69,1.5,0.84],[17.5,71,0.5,0.80],[18,74,1.5,0.90],[19.5,76,0.5,0.86],[20,74,1.0,0.84],[21,71,1.0,0.80],[22,69,2.0,0.82],
    [24,76,1.5,0.90],[25.5,74,0.5,0.84],[26,71,1.0,0.82],[27,69,1.0,0.78],[28,67,3.5,0.86]
  ]);
}

function buildGusuEvents() {
  return notesToEvents(84, [
    [0,67,1.5,0.80],[1.5,69,0.5,0.78],[2,72,1.5,0.86],[3.5,74,0.5,0.84],[4,76,1.5,0.90],[5.5,74,0.5,0.82],[6,72,2.0,0.84],
    [8,69,1.0,0.82],[9,72,0.5,0.80],[9.5,74,0.5,0.82],[10,76,1.5,0.88],[11.5,79,0.5,0.92],[12,76,1.0,0.84],[13,74,1.0,0.80],[14,72,2.0,0.82],
    [16,74,0.5,0.82],[16.5,76,0.5,0.86],[17,79,1.0,0.90],[18,76,0.5,0.84],[18.5,74,0.5,0.80],[19,72,1.0,0.82],[20,69,1.0,0.80],[21,67,1.0,0.78],[22,64,2.0,0.80],
    [24,67,0.5,0.82],[24.5,69,0.5,0.84],[25,72,1.0,0.88],[26,74,1.0,0.86],[27,76,1.0,0.90],[28,72,3.2,0.88]
  ]);
}

// Concert Harp: Pachelbel Canon in C Arpeggio Etude (diatonic, idiomatic for 28-string harp!)
function buildCanonHarpEvents() {
  const prog = [
    [48, 55, 60, 64, 76], // C
    [43, 50, 55, 59, 74], // G
    [45, 52, 57, 60, 72], // Am
    [40, 47, 52, 55, 71], // Em
    [41, 48, 53, 57, 69], // F
    [48, 55, 60, 64, 67], // C
    [41, 48, 53, 57, 69], // F
    [43, 50, 55, 59, 71]  // G
  ];
  const notes = [];
  let beat = 0;
  // Pass 1: Flowing harp arpeggios
  prog.forEach(([b, m1, m2, m3, top]) => {
    notes.push([beat, b, 3.8, 0.72]);
    notes.push([beat, top, 3.5, 0.86]);
    notes.push([beat + 0.5, m1, 3.0, 0.68]);
    notes.push([beat + 1.0, m2, 2.5, 0.72]);
    notes.push([beat + 1.5, m3, 2.0, 0.76]);
    notes.push([beat + 2.0, top, 1.8, 0.84]);
    notes.push([beat + 2.5, m3, 1.4, 0.72]);
    notes.push([beat + 3.0, m2, 1.0, 0.70]);
    notes.push([beat + 3.5, m1, 0.8, 0.66]);
    beat += 4;
  });
  // Pass 2: Shimmering melodic variation + sweeping glissando finale
  const melody = [
    [76, 72, 74, 76], [74, 71, 72, 74], [72, 69, 71, 72], [71, 67, 69, 71],
    [69, 65, 67, 69], [67, 64, 65, 67], [69, 72, 74, 72], [71, 74, 76, 79]
  ];
  prog.forEach(([b, m1, m2, m3], idx) => {
    const mel = melody[idx];
    notes.push([beat, b, 3.8, 0.74]);
    notes.push([beat + 0.5, m1, 3.0, 0.65]);
    notes.push([beat + 1.5, m2, 2.0, 0.68]);
    notes.push([beat + 2.5, m3, 1.5, 0.70]);
    mel.forEach((n, j) => notes.push([beat + j, n, 1.2, 0.84 + j * 0.02]));
    beat += 4;
  });
  // C major ascending harp glissando
  const gliss = [48, 52, 55, 60, 64, 67, 72, 76, 79, 84];
  gliss.forEach((n, i) => notes.push([beat + i * 0.14, n, 3.8 - i * 0.12, 0.72 + i * 0.02]));
  return notesToEvents(96, notes);
}

// Concert French Horn: Heroic Symphonic Fanfare Theme
function buildHeroHornEvents() {
  return notesToEvents(86, [
    [0,55,0.75,0.82],[0.75,60,0.25,0.78],[1,60,2.0,0.90],[3,62,1.0,0.84],
    [4,64,2.5,0.92],[6.5,62,0.5,0.80],[7,60,1.0,0.84],
    [8,67,2.0,0.95],[10,65,1.0,0.86],[11,64,1.0,0.84],
    [12,62,3.0,0.88],[15,55,1.0,0.78],
    [16,60,1.5,0.88],[17.5,64,0.5,0.84],[18,67,2.0,0.94],
    [20,72,2.0,0.96],[22,71,1.0,0.88],[23,67,1.0,0.86],
    [24,69,1.5,0.90],[25.5,67,0.5,0.84],[26,64,1.0,0.86],[27,62,1.0,0.84],
    [28,60,3.8,0.92],[28,55,3.8,0.72]
  ]);
}

export const BUILTIN_MIDIS = {
  sparkle:      { title: '《Sparkle》Animenz 原版', url: './assets/midi/sparkle.mid', inst: 'piano', space: 'hall', tag: '.mid' },
  flower_dance: { title: '《花之舞》DJ Okawari',   url: './assets/midi/flower_dance.mid', inst: 'piano', space: 'hall', tag: '.mid' },
  fur_elise:    { title: '《致爱丽丝》Beethoven',  url: './assets/midi/fur_elise.mid', inst: 'piano', space: 'studio', tag: '.mid' },
  liangzhu:     { title: '《梁祝》化蝶主题',        url: null, customFn: buildLiangzhuEvents,  inst: 'violin',  space: 'hall', tag: '小提琴' },
  gusu:         { title: '《姑苏行》江南竹韵',      url: null, customFn: buildGusuEvents,      inst: 'dizi',    space: 'hall', tag: '竹笛' },
  jasmine:      { title: '《茉莉花》古筝原谱',      url: null, customFn: buildJasmineEvents,   inst: 'guzheng', space: 'hall', tag: '古筝' },
  canon_harp:   { title: '《卡农》竖琴琶音版',      url: null, customFn: buildCanonHarpEvents, inst: 'harp',    space: 'hall', tag: '竖琴' },
  hero_horn:    { title: '《星际远征》圆号主题',    url: null, customFn: buildHeroHornEvents,  inst: 'horn',    space: 'hall', tag: '圆号' }
};
