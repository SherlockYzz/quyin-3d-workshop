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
// 4. CURATED 16-PIECE BUILT-IN REPERTOIRE (ALL 6 INSTRUMENTS!)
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

// 9. Twinkle Twinkle Little Star (Piano Beginner Etude in C)
function buildTwinkleEvents() {
  const mel = [
    [0,60,1,0.82],[1,60,1,0.80],[2,67,1,0.86],[3,67,1,0.84],
    [4,69,1,0.88],[5,69,1,0.84],[6,67,2,0.86],
    [8,65,1,0.84],[9,65,1,0.82],[10,64,1,0.82],[11,64,1,0.80],
    [12,62,1,0.80],[13,62,1,0.78],[14,60,2,0.84],
    [16,67,1,0.86],[17,67,1,0.84],[18,65,1,0.84],[19,65,1,0.82],
    [20,64,1,0.82],[21,64,1,0.80],[22,62,2,0.82],
    [24,67,1,0.86],[25,67,1,0.84],[26,65,1,0.84],[27,65,1,0.82],
    [28,64,1,0.82],[29,64,1,0.80],[30,62,2,0.82],
    [32,60,1,0.82],[33,60,1,0.80],[34,67,1,0.86],[35,67,1,0.84],
    [36,69,1,0.88],[37,69,1,0.84],[38,67,2,0.86],
    [40,65,1,0.84],[41,65,1,0.82],[42,64,1,0.82],[43,64,1,0.80],
    [44,62,1,0.80],[45,62,1,0.78],[46,60,2.5,0.86]
  ];
  const bass = [
    [0,48,2,0.58],[2,52,2,0.56],[4,53,2,0.58],[6,52,2,0.56],
    [8,50,2,0.58],[10,48,2,0.56],[12,43,2,0.58],[14,48,2,0.60],
    [16,52,2,0.58],[18,50,2,0.56],[20,48,2,0.56],[22,43,2,0.58],
    [24,52,2,0.58],[26,50,2,0.56],[28,48,2,0.56],[30,43,2,0.58],
    [32,48,2,0.58],[34,52,2,0.56],[36,53,2,0.58],[38,52,2,0.56],
    [40,50,2,0.58],[42,48,2,0.56],[44,43,2,0.58],[46,48,2.5,0.62]
  ];
  return notesToEvents(104, mel.concat(bass));
}

// 10. Ode to Joy — Beethoven Symphony No. 9 (C Major)
function buildOdeToJoyEvents() {
  const mel = [
    [0,64,1,0.84],[1,64,1,0.82],[2,65,1,0.85],[3,67,1,0.88],
    [4,67,1,0.88],[5,65,1,0.84],[6,64,1,0.82],[7,62,1,0.80],
    [8,60,1,0.82],[9,60,1,0.80],[10,62,1,0.82],[11,64,1,0.86],
    [12,64,1.5,0.88],[13.5,62,0.5,0.78],[14,62,2,0.82],
    [16,64,1,0.84],[17,64,1,0.82],[18,65,1,0.85],[19,67,1,0.88],
    [20,67,1,0.88],[21,65,1,0.84],[22,64,1,0.82],[23,62,1,0.80],
    [24,60,1,0.82],[25,60,1,0.80],[26,62,1,0.82],[27,64,1,0.86],
    [28,62,1.5,0.86],[29.5,60,0.5,0.78],[30,60,2,0.84],
    [32,62,1,0.82],[33,62,1,0.80],[34,64,1,0.84],[35,60,1,0.80],
    [36,62,1,0.82],[37,64,0.5,0.82],[37.5,65,0.5,0.84],[38,64,1,0.84],[39,60,1,0.80],
    [40,62,1,0.82],[41,64,0.5,0.82],[41.5,65,0.5,0.84],[42,64,1,0.84],[43,62,1,0.80],
    [44,60,1,0.80],[45,62,1,0.82],[46,55,2,0.78],
    [48,64,1,0.86],[49,64,1,0.84],[50,65,1,0.86],[51,67,1,0.90],
    [52,67,1,0.90],[53,65,1,0.86],[54,64,1,0.84],[55,62,1,0.82],
    [56,60,1,0.84],[57,60,1,0.82],[58,62,1,0.84],[59,64,1,0.88],
    [60,62,1.5,0.88],[61.5,60,0.5,0.80],[62,60,2.5,0.88]
  ];
  const bass = [
    [0,48,4,0.62],[4,43,4,0.60],[8,48,4,0.62],[12,43,4,0.60],
    [16,48,4,0.62],[20,43,4,0.60],[24,48,2,0.62],[26,53,2,0.60],[28,43,2,0.60],[30,48,2,0.64],
    [32,43,4,0.58],[36,43,4,0.58],[40,43,4,0.58],[44,48,2,0.58],[46,43,2,0.60],
    [48,48,4,0.64],[52,43,4,0.62],[56,48,2,0.64],[58,53,2,0.62],[60,43,2,0.62],[62,48,2.5,0.66]
  ];
  return notesToEvents(112, mel.concat(bass));
}

// 11. Castle in the Sky (Laputa — Carrying You, Joe Hisaishi, Am)
function buildCastleInSkyEvents() {
  const mel = [
    [0,69,0.5,0.78],[0.5,71,0.5,0.80],
    [1,72,1.5,0.88],[2.5,71,0.5,0.80],[3,72,1,0.86],[4,76,1,0.90],
    [5,71,3,0.82],
    [8,64,1,0.76],[9,69,1.5,0.86],[10.5,67,0.5,0.78],[11,69,1,0.84],[12,72,1,0.88],
    [13,67,3,0.80],
    [16,64,1,0.76],[17,65,1.5,0.86],[18.5,64,0.5,0.78],[19,65,1,0.84],[20,72,1,0.88],
    [21,64,2,0.80],[23,72,0.5,0.84],[23.5,72,0.5,0.84],
    [24,72,0.5,0.86],[24.5,71,1.5,0.86],[26,66,0.5,0.78],[26.5,66,0.5,0.78],[27,71,1,0.86],
    [28,71,2.5,0.82],[31,69,0.5,0.80],[31.5,71,0.5,0.82],
    [32,72,1.5,0.90],[33.5,71,0.5,0.82],[34,72,1,0.88],[35,76,1,0.92],
    [36,71,3,0.84],
    [39,64,1,0.78],[40,69,1.5,0.88],[41.5,67,0.5,0.80],[42,69,1,0.86],[43,72,1,0.90],
    [44,67,3,0.82],
    [47,64,1,0.78],[48,65,1,0.86],[49,72,1,0.90],[50,71,1.5,0.88],[51.5,72,0.5,0.84],
    [52,74,1,0.90],[53,76,1,0.92],[54,72,2,0.88],
    [56,72,0.5,0.84],[56.5,71,0.5,0.82],[57,69,1,0.84],[58,71,1,0.86],[59,68,1,0.84],
    [60,69,3.5,0.88]
  ];
  const acc = [
    [1,45,3,0.58],[1.5,52,2.5,0.54],[2,57,2,0.56],
    [5,40,3,0.58],[5.5,47,2.5,0.54],[6,52,2,0.56],
    [9,41,3,0.58],[9.5,48,2.5,0.54],[10,53,2,0.56],
    [13,48,3,0.58],[13.5,55,2.5,0.54],[14,60,2,0.56],
    [17,50,3,0.58],[17.5,57,2.5,0.54],[18,62,2,0.56],
    [21,48,3,0.58],[21.5,55,2.5,0.54],
    [24.5,47,3,0.58],[25,54,2.5,0.54],[28,40,3,0.58],[28.5,47,2.5,0.54],[29,56,2,0.56],
    [32,45,3,0.60],[32.5,52,2.5,0.56],[33,57,2,0.58],
    [36,40,3,0.60],[36.5,47,2.5,0.56],[37,52,2,0.58],
    [40,41,3,0.60],[40.5,48,2.5,0.56],[41,53,2,0.58],
    [44,48,3,0.60],[44.5,55,2.5,0.56],[45,60,2,0.58],
    [48,50,2,0.60],[50,43,2,0.60],[52,48,2,0.60],[54,45,2,0.58],
    [56,50,2,0.58],[58,40,2,0.60],[60,45,3.5,0.64],[60.5,52,3,0.58],[61,57,2.5,0.58]
  ];
  return notesToEvents(78, mel.concat(acc));
}

// 12. Always With Me — Spirited Away (3/4 Harp Waltz in C)
function buildAlwaysWithMeEvents() {
  const mel = [
    [0,60,0.5,0.78],[0.5,62,0.5,0.80],[1,64,0.5,0.82],[1.5,60,0.5,0.78],
    [2,67,1.5,0.86],[3.5,64,0.5,0.80],[4,62,1,0.82],[5,67,1,0.86],
    [6,62,1.5,0.82],[7.5,60,0.5,0.78],[8,57,1,0.80],[9,64,1,0.84],
    [10,59,2,0.80],[12,57,0.5,0.76],[12.5,55,0.5,0.76],[13,57,0.5,0.78],[13.5,59,0.5,0.80],
    [14,60,1.5,0.84],[15.5,62,0.5,0.80],[16,64,1,0.84],[17,65,1,0.86],
    [18,65,0.5,0.84],[18.5,64,0.5,0.82],[19,62,0.5,0.80],[19.5,60,0.5,0.78],[20,62,2,0.84],
    [22,60,0.5,0.80],[22.5,62,0.5,0.82],[23,64,0.5,0.84],[23.5,60,0.5,0.80],
    [24,67,1.5,0.88],[25.5,64,0.5,0.82],[26,62,1,0.84],[27,67,1,0.88],
    [28,62,1.5,0.84],[29.5,60,0.5,0.80],[30,57,1,0.82],[31,64,1,0.86],
    [32,59,2,0.82],[34,57,0.5,0.78],[34.5,55,0.5,0.78],[35,57,0.5,0.80],[35.5,59,0.5,0.82],
    [36,60,1.5,0.86],[37.5,62,0.5,0.82],[38,64,1,0.86],[39,65,1,0.88],
    [40,65,0.5,0.86],[40.5,64,0.5,0.84],[41,62,0.5,0.82],[41.5,64,0.5,0.82],[42,60,3.2,0.88]
  ];
  const bass = [
    [2,48,2,0.58],[3,55,1,0.54],[4,43,2,0.58],[5,50,1,0.54],
    [6,45,2,0.58],[7,52,1,0.54],[10,40,2,0.58],[11,47,1,0.54],
    [14,41,2,0.58],[15,48,1,0.54],[18,43,2,0.58],[20,43,2,0.58],
    [24,48,2,0.60],[25,55,1,0.56],[26,43,2,0.60],[27,50,1,0.56],
    [28,45,2,0.60],[29,52,1,0.56],[32,40,2,0.60],[33,47,1,0.56],
    [36,41,2,0.60],[37,48,1,0.56],[40,43,2,0.60],[42,48,3.2,0.64],[42.2,55,3.0,0.58]
  ];
  return notesToEvents(118, mel.concat(bass));
}

// 13. Blue and White Porcelain — Pentatonic Bamboo Dizi Melody
function buildBlueAndWhiteEvents() {
  return notesToEvents(76, [
    [0,67,0.5,0.82],[0.5,64,0.5,0.80],[1,62,0.5,0.78],[1.5,64,0.5,0.82],
    [2,60,0.5,0.80],[2.5,62,0.5,0.82],[3,64,0.5,0.84],[3.5,67,0.5,0.86],
    [4,69,1,0.88],[5,67,0.5,0.84],[5.5,64,0.5,0.80],[6,62,0.5,0.78],[6.5,64,1.5,0.84],
    [8,67,0.5,0.84],[8.5,64,0.5,0.80],[9,62,0.5,0.78],[9.5,64,0.5,0.82],
    [10,60,0.5,0.80],[10.5,62,0.5,0.82],[11,67,0.5,0.86],[11.5,64,0.5,0.82],
    [12,62,3.2,0.82],
    [16,72,0.5,0.90],[16.5,71,0.5,0.86],[17,69,0.5,0.86],[17.5,67,0.5,0.84],
    [18,64,0.5,0.82],[18.5,67,0.5,0.84],[19,69,0.5,0.88],[19.5,67,0.5,0.84],
    [20,64,0.5,0.82],[20.5,62,0.5,0.80],[21,64,0.5,0.84],[21.5,67,0.5,0.86],[22,69,2,0.88],
    [24,72,0.5,0.90],[24.5,69,0.5,0.86],[25,67,0.5,0.84],[25.5,64,0.5,0.82],
    [26,62,0.5,0.80],[26.5,64,0.5,0.84],[27,67,0.5,0.86],[27.5,64,0.5,0.82],
    [28,62,0.5,0.80],[28.5,60,0.5,0.80],[29,62,3,0.84],
    [32,72,0.5,0.90],[32.5,69,0.5,0.88],[33,67,0.5,0.86],[33.5,69,0.5,0.88],
    [34,72,0.5,0.92],[34.5,74,0.5,0.92],[35,72,0.5,0.90],[35.5,69,0.5,0.86],
    [36,67,0.5,0.86],[36.5,64,0.5,0.84],[37,67,0.5,0.86],[37.5,69,0.5,0.88],[38,67,2,0.88],
    [40,64,0.5,0.84],[40.5,67,0.5,0.86],[41,69,0.5,0.88],[41.5,72,0.5,0.90],
    [42,74,0.5,0.92],[42.5,72,0.5,0.88],[43,69,0.5,0.86],[43.5,67,0.5,0.84],
    [44,64,0.5,0.82],[44.5,62,0.5,0.80],[45,60,3.2,0.88]
  ]);
}

// 14. Summer — Kikujiro (Joe Hisaishi, Bright Piano in C)
function buildSummerEvents() {
  const mel = [
    [0,64,0.5,0.84],[0.5,67,0.5,0.86],[1,69,0.5,0.88],[1.5,67,0.5,0.84],[2,64,0.5,0.82],[2.5,67,1.5,0.86],
    [4,69,0.5,0.88],[4.5,72,0.5,0.90],[5,69,0.5,0.86],[5.5,67,0.5,0.84],[6,64,2,0.86],
    [8,62,0.5,0.82],[8.5,64,0.5,0.84],[9,67,0.5,0.86],[9.5,64,0.5,0.82],[10,62,0.5,0.80],[10.5,60,1.5,0.84],
    [12,62,0.5,0.82],[12.5,64,0.5,0.84],[13,67,0.5,0.86],[13.5,69,0.5,0.88],[14,67,2,0.88],
    [16,64,0.5,0.86],[16.5,67,0.5,0.88],[17,69,0.5,0.90],[17.5,72,0.5,0.92],[18,74,0.5,0.92],[18.5,72,1.5,0.90],
    [20,69,0.5,0.88],[20.5,67,0.5,0.86],[21,64,0.5,0.84],[21.5,67,0.5,0.86],[22,69,2,0.88],
    [24,67,0.5,0.86],[24.5,69,0.5,0.88],[25,72,0.5,0.92],[25.5,74,0.5,0.94],[26,76,0.5,0.94],[26.5,74,1.5,0.90],
    [28,72,0.5,0.90],[28.5,69,0.5,0.86],[29,67,0.5,0.86],[29.5,69,0.5,0.88],[30,72,2.5,0.92]
  ];
  const bass = [
    [0,48,1,0.62],[1,55,0.5,0.58],[2,48,1,0.62],[3,55,0.5,0.58],
    [4,41,1,0.62],[5,48,0.5,0.58],[6,41,1,0.62],[7,48,0.5,0.58],
    [8,43,1,0.62],[9,50,0.5,0.58],[10,43,1,0.62],[11,50,0.5,0.58],
    [12,48,1,0.62],[13,55,0.5,0.58],[14,43,1.5,0.62],
    [16,41,1,0.64],[17,48,0.5,0.60],[18,43,1,0.64],[19,50,0.5,0.60],
    [20,45,1,0.64],[21,52,0.5,0.60],[22,40,1.5,0.62],
    [24,41,1,0.64],[25,48,0.5,0.60],[26,43,1,0.64],[27,50,0.5,0.60],
    [28,48,1,0.66],[29,55,0.5,0.62],[30,48,2.5,0.68]
  ];
  return notesToEvents(126, mel.concat(bass));
}

// 15. Moonlight Sonata Op.27 No.2 — 1st Movement (Beethoven, C# minor)
function buildMoonlightEvents() {
  const notes = [];
  // 8 iconic bars of hypnotic triplets + haunting dotted melody
  const bars = [
    { bass: [37, 49], trip: [56, 61, 64] }, // C#m
    { bass: [35, 47], trip: [56, 61, 64] }, // C#m/B
    { bass: [33, 45], trip: [57, 61, 64] }, // A
    { bass: [33, 45], trip: [57, 62, 66] }, // D/A (Neapolitan)
    { bass: [32, 44], trip: [56, 60, 66] }, // G#7
    { bass: [37, 49], trip: [56, 61, 64] }, // C#m
    { bass: [32, 44], trip: [56, 60, 63] }, // G#
    { bass: [37, 49], trip: [56, 61, 64] }  // C#m
  ];
  bars.forEach((bar, bIdx) => {
    const start = bIdx * 4;
    bar.bass.forEach(bn => notes.push([start, bn, 3.8, 0.56]));
    for (let beat = 0; beat < 4; beat++) {
      for (let t = 0; t < 3; t++) {
        const pos = start + beat + t / 3;
        notes.push([pos, bar.trip[t], 0.38, 0.52 + t * 0.03]);
      }
    }
  });
  // Haunting dotted upper melody entering from bar 5 (beat 16)
  const mel = [
    [15,68,0.75,0.82],[15.75,68,0.25,0.78],
    [16,68,3.0,0.86],[19,68,0.75,0.82],[19.75,68,0.25,0.78],
    [20,69,2.0,0.88],[22,69,2.0,0.84],
    [24,68,1.5,0.86],[25.5,66,0.5,0.80],[26,71,1.0,0.88],[27,69,1.0,0.84],
    [28,68,4.0,0.88]
  ];
  return notesToEvents(56, notes.concat(mel));
}

// 16. Fisherman's Song at Dusk — Classic Pentatonic Guzheng Piece
function buildFishermanEvents() {
  const mel = [
    [0,67,1.0,0.84],[1,69,0.5,0.82],[1.5,72,0.5,0.86],[2,69,1.0,0.84],[3,67,0.5,0.80],[3.5,64,0.5,0.78],
    [4,62,0.5,0.78],[4.5,64,0.5,0.80],[5,67,1.0,0.84],[6,69,0.5,0.86],[6.5,67,0.5,0.82],[7,64,1.0,0.80],
    [8,62,2.0,0.82],[10,60,0.5,0.78],[10.5,62,0.5,0.80],[11,64,0.5,0.82],[11.5,67,0.5,0.86],
    [12,69,1.0,0.88],[13,67,0.5,0.84],[13.5,64,0.5,0.80],[14,62,1.0,0.80],[15,60,1.0,0.82],
    [16,72,0.5,0.88],[16.5,74,0.5,0.90],[17,76,1.0,0.92],[18,74,0.5,0.88],[18.5,72,0.5,0.86],[19,69,1.0,0.86],
    [20,67,0.5,0.84],[20.5,69,0.5,0.86],[21,72,1.0,0.90],[22,69,0.5,0.86],[22.5,67,0.5,0.82],[23,64,1.0,0.82],
    [24,62,0.5,0.80],[24.5,64,0.5,0.82],[25,67,0.5,0.86],[25.5,69,0.5,0.88],[26,67,0.5,0.84],[26.5,64,0.5,0.80],[27,62,1.0,0.80],
    [28,60,3.5,0.88]
  ];
  // Pentatonic Guzheng open-string resonance & closing glissando
  const acc = [
    [0,48,2.5,0.62],[4,50,2.5,0.60],[8,55,2.5,0.60],[12,48,2.5,0.62],
    [16,48,2.5,0.64],[20,55,2.5,0.62],[24,50,2.5,0.60],
    [28,48,3.5,0.66],[28.2,52,3.2,0.64],[28.4,55,3.0,0.66],[28.6,60,2.8,0.70],[28.8,64,2.6,0.74],[29.0,67,2.4,0.78],[29.2,72,2.2,0.84]
  ];
  return notesToEvents(72, mel.concat(acc));
}

export const BUILTIN_MIDIS = {
  sparkle:        { title: '《Sparkle》Animenz 原版', url: './assets/midi/sparkle.mid',      inst: 'piano',   space: 'hall',   tag: '.mid',   bpm: 192, beatsPerBar: 4, keySig: 'B' },
  flower_dance:   { title: '《花之舞》DJ Okawari',      url: './assets/midi/flower_dance.mid', inst: 'piano',   space: 'hall',   tag: '.mid',   bpm: 100, beatsPerBar: 4, keySig: 'F' },
  fur_elise:      { title: '《致爱丽丝》Beethoven',     url: './assets/midi/fur_elise.mid',    inst: 'piano',   space: 'studio', tag: '.mid',   bpm: 120, beatsPerBar: 3, keySig: 'Am' },
  twinkle:        { title: '《小星星》钢琴入门',         url: null, customFn: buildTwinkleEvents,      inst: 'piano',   space: 'studio', tag: '入门',   bpm: 104, beatsPerBar: 4, keySig: 'C' },
  ode_to_joy:     { title: '《欢乐颂》贝多芬',           url: null, customFn: buildOdeToJoyEvents,     inst: 'piano',   space: 'hall',   tag: '古典',   bpm: 112, beatsPerBar: 4, keySig: 'C' },
  castle_in_sky:  { title: '《天空之城》久石让',         url: null, customFn: buildCastleInSkyEvents,  inst: 'piano',   space: 'hall',   tag: '久石让', bpm: 78,  beatsPerBar: 4, keySig: 'Am' },
  always_with_me: { title: '《永远同在》千与千寻',       url: null, customFn: buildAlwaysWithMeEvents, inst: 'harp',    space: 'hall',   tag: '竖琴',   bpm: 118, beatsPerBar: 3, keySig: 'C' },
  blue_and_white: { title: '《青花瓷》国风旋律',         url: null, customFn: buildBlueAndWhiteEvents, inst: 'dizi',    space: 'hall',   tag: '竹笛',   bpm: 76,  beatsPerBar: 4, keySig: 'C' },
  summer:         { title: '《Summer》菊次郎的夏天',     url: null, customFn: buildSummerEvents,       inst: 'piano',   space: 'beach',  tag: '久石让', bpm: 126, beatsPerBar: 4, keySig: 'C' },
  moonlight:      { title: '《月光奏鸣曲》第一乐章',     url: null, customFn: buildMoonlightEvents,    inst: 'piano',   space: 'hall',   tag: '贝多芬', bpm: 56,  beatsPerBar: 4, keySig: 'C#m' },
  fisherman:      { title: '《渔舟唱晚》古筝经典',       url: null, customFn: buildFishermanEvents,    inst: 'guzheng', space: 'hall',   tag: '古筝',   bpm: 72,  beatsPerBar: 4, keySig: 'C' },
  liangzhu:       { title: '《梁祝》化蝶主题',           url: null, customFn: buildLiangzhuEvents,     inst: 'violin',  space: 'hall',   tag: '小提琴', bpm: 68,  beatsPerBar: 4, keySig: 'G' },
  gusu:           { title: '《姑苏行》江南竹韵',         url: null, customFn: buildGusuEvents,         inst: 'dizi',    space: 'hall',   tag: '竹笛',   bpm: 84,  beatsPerBar: 4, keySig: 'C' },
  jasmine:        { title: '《茉莉花》古筝原谱',         url: null, customFn: buildJasmineEvents,      inst: 'guzheng', space: 'hall',   tag: '古筝',   bpm: 88,  beatsPerBar: 4, keySig: 'C' },
  canon_harp:     { title: '《卡农》竖琴琶音版',         url: null, customFn: buildCanonHarpEvents,    inst: 'harp',    space: 'hall',   tag: '竖琴',   bpm: 96,  beatsPerBar: 4, keySig: 'C' },
  hero_horn:      { title: '《星际远征》圆号主题',       url: null, customFn: buildHeroHornEvents,     inst: 'horn',    space: 'hall',   tag: '圆号',   bpm: 86,  beatsPerBar: 4, keySig: 'C' }
};
