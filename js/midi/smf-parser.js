/**
 * Standard MIDI File (SMF Type 0/1) Parser with full Meta Extraction
 * (Tempo 0x51, Time Signature 0x58, Key Signature 0x59, Track Info),
 * Smart Re-Pedaling, Hand/Voice Separation & Real-Time Chord Recognition.
 */

import { NOTE_NAMES } from '../constants.js';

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
      if (!tpl.intervals.every(iv => rel.has(iv))) continue;
      const extra = rel.size - tpl.intervals.length;
      if (extra > 1) continue;
      let score = tpl.intervals.length * 10 - extra * 6;
      if (root === bassPc) score += 5;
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
const MAJOR_KEYS_BY_SF = {
  '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F',
  '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#'
};
const MINOR_KEYS_BY_SF = {
  '-7': 'Abm', '-6': 'Ebm', '-5': 'Bbm', '-4': 'Fm', '-3': 'Cm', '-2': 'Gm', '-1': 'Dm',
  '0': 'Am', '1': 'Em', '2': 'Bm', '3': 'F#m', '4': 'C#m', '5': 'G#m', '6': 'D#m', '7': 'A#m'
};

export function keySigToRootPc(keySig) {
  if (!keySig) return 0;
  const m = String(keySig).trim().match(/^([A-G])([#b]?)(m?)$/i);
  if (!m) return 0;
  const baseMap = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let pc = baseMap[m[1].toUpperCase()] ?? 0;
  if (m[2] === '#') pc = (pc + 1) % 12;
  else if (m[2] === 'b') pc = (pc + 11) % 12;
  // Relative major tonic for minor keys in movable-do Jianpu (Am -> 1=C)
  if (m[3] === 'm') pc = (pc + 3) % 12;
  return pc;
}

export function parseMidiFile(arrayBuffer) {
  const d = new DataView(arrayBuffer);
  let p = 0;
  const readStr = n => { let s = ''; for (let i = 0; i < n && p < d.byteLength; i++) s += String.fromCharCode(d.getUint8(p++)); return s; };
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

  let firstUspb = null;
  let beatsPerBar = 4;
  let beatUnit = 4;
  let keySig = 'C';
  let hasTimeSig = false;
  let hasKeySig = false;

  const rawEvents = [];
  const trackMeta = [];

  for (let tr = 0; tr < nTracks; tr++) {
    if (p + 8 > d.byteLength) break;
    const id = readStr(4), len = readU32(), end = Math.min(d.byteLength, p + len);
    if (id !== 'MTrk') { p = end; continue; }
    let tick = 0, runStatus = 0;
    let trackName = '';
    let noteCount = 0;
    let pitchSum = 0;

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
          if (uspb > 0) {
            if (firstUspb === null) firstUspb = uspb;
            rawEvents.push({ tick, track: tr, type: 'tempo', uspb });
          }
        } else if (metaType === 0x58 && mLen >= 2 && p + 2 <= end && !hasTimeSig) {
          const num = d.getUint8(p);
          const denPow = d.getUint8(p + 1);
          if (num >= 2 && num <= 12) beatsPerBar = num;
          beatUnit = Math.pow(2, Math.min(5, denPow));
          hasTimeSig = true;
        } else if (metaType === 0x59 && mLen === 2 && p + 2 <= end && !hasKeySig) {
          const sf = d.getInt8(p);
          const mi = d.getUint8(p + 1);
          const tbl = mi === 1 ? MINOR_KEYS_BY_SF : MAJOR_KEYS_BY_SF;
          if (tbl[String(sf)]) keySig = tbl[String(sf)];
          hasKeySig = true;
        } else if (metaType === 0x03 && mLen > 0 && p + mLen <= end && !trackName) {
          let name = '';
          for (let i = 0; i < mLen; i++) {
            const c = d.getUint8(p + i);
            if (c >= 32 && c <= 126) name += String.fromCharCode(c);
          }
          trackName = name.trim();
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
        if (cmd === 0x90 && d2 > 0) {
          rawEvents.push({ tick, track: tr, type: 'on', note: d1, vel: d2 / 127 });
          noteCount++;
          pitchSum += d1;
        } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
          rawEvents.push({ tick, track: tr, type: 'off', note: d1 });
        } else if (cmd === 0xb0 && d1 === 64) {
          rawEvents.push({ tick, track: tr, type: 'sustain', on: d2 >= 64 });
        }
      }
    }
    if (noteCount > 0) {
      trackMeta.push({
        track: tr,
        name: trackName || `音轨 ${trackMeta.length + 1}`,
        noteCount,
        avgMidi: Math.round(pitchSum / noteCount)
      });
    }
    p = end;
  }

  // Ensure tempo events at identical ticks sort ahead of notes
  rawEvents.sort((a, b) => a.tick - b.tick || (a.type === 'tempo' ? -1 : b.type === 'tempo' ? 1 : 0));

  let curTick = 0, curSec = 0, uspb = 500000;
  const events = rawEvents.map(ev => {
    curSec += ((ev.tick - curTick) * uspb) / (tpq * 1e6);
    curTick = ev.tick;
    if (ev.type === 'tempo') uspb = ev.uspb;
    return { ...ev, timeMs: curSec * 1000 };
  }).filter(ev => ev.type !== 'tempo');

  const bpm = firstUspb ? Math.max(40, Math.min(240, Math.round(60_000_000 / firstUspb))) : 100;
  return {
    events,
    meta: {
      bpm,
      beatsPerBar,
      beatUnit,
      keySig,
      tracks: trackMeta
    }
  };
}

// ============================================================
// 3. SMART RE-PEDALING, VOICING, HAND SPLIT & WATERFALL SPANS
// ============================================================
export function prepareMidiPerformance(rawEvents, inst = 'piano', { autoPedal = true, voiceBal = true, splitMidi = 60 } = {}) {
  const vels = new Set();
  let cc64Count = 0;
  const trackStats = new Map();

  rawEvents.forEach(ev => {
    if (ev.type === 'on') {
      vels.add(Math.round(ev.vel * 100));
      const tr = ev.track ?? 0;
      const st = trackStats.get(tr) || { count: 0, sum: 0 };
      st.count++;
      st.sum += ev.note;
      trackStats.set(tr, st);
    }
    if (ev.type === 'sustain') cc64Count++;
  });
  const isFlatVel = vels.size <= 2;

  // Detect natural 2-hand MIDI tracks (e.g., Piano RH Track + LH Track) when pitch centers clearly separate
  let rhTrack = null;
  let lhTrack = null;
  if (trackStats.size === 2) {
    const entries = [...trackStats.entries()].map(([tr, s]) => ({ tr, avg: s.sum / s.count }));
    entries.sort((a, b) => b.avg - a.avg);
    if (entries[0].avg - entries[1].avg >= 7) {
      rhTrack = entries[0].tr;
      lhTrack = entries[1].tr;
    }
  }

  const classifyHand = (ev) => {
    if (rhTrack !== null && ev.track === rhTrack) return 'rh';
    if (lhTrack !== null && ev.track === lhTrack) return 'lh';
    return ev.note >= splitMidi ? 'rh' : 'lh';
  };

  let onIdx = 0;
  let events = rawEvents.map(ev => {
    if (ev.type !== 'on') return { ...ev };
    let v = ev.vel;
    if (voiceBal && isFlatVel) {
      if (ev.note >= 67) v = Math.min(0.94, 0.78 + (ev.note - 67) * 0.004);
      else if (ev.note <= 50) v = 0.68;
      else v = 0.61;
      const phraseWave = Math.sin(onIdx * 0.65) * 0.025 + ((onIdx % 3) - 1) * 0.012;
      v = Math.max(0.22, Math.min(0.96, v + phraseWave));
    }
    onIdx++;
    return { ...ev, vel: v, hand: classifyHand(ev) };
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

  // Build note spans and track maxNoteDurMs so waterfall binary search never drops long notes
  const activeStart = new Map();
  const spans = [];
  let maxMs = 0;
  let maxNoteDurMs = 600;
  events.forEach(ev => {
    if (ev.timeMs > maxMs) maxMs = ev.timeMs;
    if (ev.type === 'on') {
      if (!activeStart.has(ev.note)) activeStart.set(ev.note, []);
      activeStart.get(ev.note).push({ startMs: ev.timeMs, hand: ev.hand, track: ev.track ?? 0 });
    } else if (ev.type === 'off') {
      const rec = activeStart.get(ev.note)?.shift();
      if (rec !== undefined) {
        const endMs = Math.max(rec.startMs + 60, ev.timeMs);
        const dur = endMs - rec.startMs;
        if (dur > maxNoteDurMs) maxNoteDurMs = dur;
        spans.push({ midi: ev.note, startMs: rec.startMs, endMs, hand: rec.hand, track: rec.track });
      }
    }
  });
  activeStart.forEach((arr, midi) => arr.forEach(rec => {
    const endMs = rec.startMs + 450;
    if (endMs > maxMs) maxMs = endMs;
    if (450 > maxNoteDurMs) maxNoteDurMs = 450;
    spans.push({ midi, startMs: rec.startMs, endMs, hand: rec.hand, track: rec.track });
  }));
  spans.sort((a, b) => a.startMs - b.startMs);

  return { events, spans, maxNoteDurMs, durationMs: maxMs + 1200, hasNativePedal: cc64Count > 0 };
}
