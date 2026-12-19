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

export function gmProgramToInstrument(program, fallback = 'piano') {
  if (program === null || program === undefined || Number.isNaN(Number(program))) return fallback;
  const p = Number(program);
  if (p >= 0 && p <= 7) return 'piano';
  if (p >= 24 && p <= 31) return 'guitar';
  if ((p >= 40 && p <= 44) || (p >= 48 && p <= 51)) return 'violin';
  if (p === 45 || p === 46) return 'harp';
  if (p >= 56 && p <= 63) return 'horn';
  if (p >= 71 && p <= 79) return 'dizi';
  if (p >= 104 && p <= 111) return 'guzheng';
  return fallback;
}

function decodeMetaText(dataView, offset, len) {
  if (len <= 0 || offset + len > dataView.byteLength) return '';
  try {
    if (typeof TextDecoder !== 'undefined') {
      const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset + offset, len);
      const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      return raw.replace(/[\x00-\x1f\x7f\ufffd]/g, '').trim();
    }
  } catch {}
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = dataView.getUint8(offset + i);
    if (c >= 32 && c <= 126) s += String.fromCharCode(c);
  }
  return s.trim();
}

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
  const readStr = (n, limit = d.byteLength) => {
    let s = '';
    const endPos = Math.min(limit, d.byteLength);
    for (let i = 0; i < n && p < endPos; i++) s += String.fromCharCode(d.getUint8(p++));
    return s;
  };
  const readU32 = () => { if (p + 4 > d.byteLength) throw new Error('MIDI 数据意外截断'); const v = d.getUint32(p); p += 4; return v; };
  const readU16 = () => { if (p + 2 > d.byteLength) throw new Error('MIDI 数据意外截断'); const v = d.getUint16(p); p += 2; return v; };
  const readVLQ = (limit = d.byteLength) => {
    let v = 0, b = 0, guard = 0;
    const endPos = Math.min(limit, d.byteLength);
    while (p < endPos && guard < 4) {
      b = d.getUint8(p++);
      v = v * 128 + (b & 0x7f);
      guard++;
      if ((b & 0x80) === 0) break;
    }
    return Math.min(v, 0x0fffffff);
  };

  if (d.byteLength < 14 || readStr(4) !== 'MThd') throw new Error('无效的 MIDI 文件头');
  const hLen = readU32();
  const format = readU16();
  const nTracks = readU16();
  const rawDivision = readU16();
  if (!rawDivision) throw new Error('无效的 MIDI 时间分辨率');
  let tpq = rawDivision;
  let smpteTicksPerSec = 0;
  if (rawDivision & 0x8000) {
    // SMPTE timecode division: high byte is negative FPS (-24, -25, -29, -30), low byte is ticks/frame
    const fpsByte = (rawDivision >> 8) & 0xff;
    const fps = 256 - fpsByte;
    const tpf = rawDivision & 0xff;
    smpteTicksPerSec = Math.max(1, (fps === 29 ? 29.97 : fps) * Math.max(1, tpf));
    tpq = 480;
  }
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
    let instMetaName = '';
    let noteCount = 0;
    let pitchSum = 0;
    let minMidi = 127;
    let maxMidi = 0;
    let firstProgram = null;
    const programByChannel = new Map();
    const channelStats = new Map();
    const trEvents = [];

    while (p < end) {
      tick += readVLQ(end);
      if (p >= end) break;
      let st = d.getUint8(p);
      if (st < 0x80) {
        if (!runStatus) { p++; continue; }
        st = runStatus;
      } else {
        p++;
        if (st < 0xf0) runStatus = st;
        else if (st === 0xf0 || st === 0xf7 || st === 0xff || st < 0xf8) runStatus = 0;
      }

      if (st === 0xff) {
        if (p >= end) break;
        const metaType = d.getUint8(p++);
        if (p >= end) break;
        const mLen = readVLQ(end);
        const safeMLen = Math.min(mLen, Math.max(0, end - p));
        if (metaType === 0x51 && safeMLen === 3 && p + 3 <= end) {
          const uspb = (d.getUint8(p) << 16) | (d.getUint8(p + 1) << 8) | d.getUint8(p + 2);
          if (uspb > 0) {
            if (firstUspb === null) firstUspb = uspb;
            rawEvents.push({ tick, track: tr, trackIndex: tr, type: 'tempo', uspb });
          }
        } else if (metaType === 0x58 && safeMLen >= 2 && p + 2 <= end && !hasTimeSig) {
          const num = d.getUint8(p);
          const denPow = d.getUint8(p + 1);
          if (num >= 2 && num <= 12) beatsPerBar = num;
          beatUnit = Math.pow(2, Math.min(5, denPow));
          hasTimeSig = true;
        } else if (metaType === 0x59 && safeMLen === 2 && p + 2 <= end && !hasKeySig) {
          const sf = d.getInt8(p);
          const mi = d.getUint8(p + 1);
          const tbl = mi === 1 ? MINOR_KEYS_BY_SF : MAJOR_KEYS_BY_SF;
          if (tbl[String(sf)]) keySig = tbl[String(sf)];
          hasKeySig = true;
        } else if (metaType === 0x03 && safeMLen > 0 && p + safeMLen <= end && !trackName) {
          trackName = decodeMetaText(d, p, safeMLen);
        } else if (metaType === 0x04 && safeMLen > 0 && p + safeMLen <= end && !instMetaName) {
          instMetaName = decodeMetaText(d, p, safeMLen);
        }
        p += safeMLen;
      } else if (st === 0xf0 || st === 0xf7) {
        if (p >= end) break;
        const sysLen = readVLQ(end);
        p += Math.min(sysLen, Math.max(0, end - p));
      } else if (st >= 0xf1) {
        // System common (0xF1..0xF6) / realtime (0xF8..0xFE): consume exact payload bytes
        if (st === 0xf2) p = Math.min(end, p + 2);
        else if (st === 0xf1 || st === 0xf3) p = Math.min(end, p + 1);
      } else {
        const cmd = st & 0xf0;
        const ch = st & 0x0f;
        if (p >= end) break;
        const d1 = d.getUint8(p++);
        const d2 = (cmd === 0xc0 || cmd === 0xd0) ? 0 : (p < end ? d.getUint8(p++) : 0);
        const isDrum = ch === 9;
        if (cmd === 0xc0) {
          programByChannel.set(ch, d1);
          if (firstProgram === null) firstProgram = d1;
        } else if (cmd === 0x90 && d2 > 0) {
          const prog = isDrum ? 128 : (programByChannel.get(ch) ?? firstProgram ?? null);
          trEvents.push({ tick, track: tr, trackIndex: tr, channel: ch, isDrum, program: prog, type: 'on', note: d1, vel: d2 / 127 });
          noteCount++;
          pitchSum += d1;
          if (d1 < minMidi) minMidi = d1;
          if (d1 > maxMidi) maxMidi = d1;
          let cs = channelStats.get(ch);
          if (!cs) { cs = { count: 0, sum: 0, minMidi: 127, maxMidi: 0, isDrum }; channelStats.set(ch, cs); }
          cs.count++;
          cs.sum += d1;
          if (d1 < cs.minMidi) cs.minMidi = d1;
          if (d1 > cs.maxMidi) cs.maxMidi = d1;
        } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
          const prog = isDrum ? 128 : (programByChannel.get(ch) ?? firstProgram ?? null);
          trEvents.push({ tick, track: tr, trackIndex: tr, channel: ch, isDrum, program: prog, type: 'off', note: d1 });
        } else if (cmd === 0xb0 && d1 === 64 && !isDrum) {
          trEvents.push({ tick, track: tr, trackIndex: tr, channel: ch, type: 'sustain', value: d2, on: d2 >= 64 });
        }
      }
    }

    // Handle multi-channel single-track MIDIs (Format-0 or Format-1 with Track 0 meta + Track 1 mixed channels)
    if (noteCount > 0 && (nTracks === 1 || (nTracks === 2 && tr === 1 && trackMeta.length === 0)) && channelStats.size > 1) {
      const sortedChs = [...channelStats.entries()].sort((a, b) => a[0] - b[0]);
      for (const ev of trEvents) {
        if (ev.channel !== undefined) {
          ev.smfTrack = tr;
          ev.track = ev.channel;
          ev.trackIndex = ev.channel;
        }
        rawEvents.push(ev);
      }
      for (const [ch, cs] of sortedChs) {
        const prog = programByChannel.get(ch) ?? firstProgram ?? null;
        trackMeta.push({
          index: ch,
          track: ch,
          smfTrack: tr,
          name: trackName ? `${trackName} (Ch ${ch + 1})` : `通道 ${ch + 1}`,
          noteCount: cs.count,
          minMidi: cs.minMidi,
          maxMidi: cs.maxMidi,
          avgMidi: Math.round(cs.sum / cs.count),
          channel: ch,
          isDrum: ch === 9,
          program: prog,
          suggestedInstrument: ch === 9 ? 'drums' : gmProgramToInstrument(prog)
        });
      }
    } else {
      for (const ev of trEvents) rawEvents.push(ev);
      if (noteCount > 0) {
        let primaryCh = 0;
        let maxChCount = -1;
        channelStats.forEach((cs, ch) => {
          if (cs.count > maxChCount) { maxChCount = cs.count; primaryCh = ch; }
        });
        const isDrumTrack = primaryCh === 9;
        const prog = isDrumTrack ? 128 : (programByChannel.get(primaryCh) ?? firstProgram ?? null);
        trackMeta.push({
          index: tr,
          track: tr,
          name: trackName || instMetaName || (isDrumTrack ? '架子鼓 / 打击乐' : `音轨 ${trackMeta.length + 1}`),
          noteCount,
          minMidi,
          maxMidi,
          avgMidi: Math.round(pitchSum / noteCount),
          channel: primaryCh,
          isDrum: isDrumTrack,
          program: prog,
          suggestedInstrument: isDrumTrack ? 'drums' : gmProgramToInstrument(prog)
        });
      }
    }
    p = end;
  }

  // Ensure tempo events at identical ticks sort ahead of notes (strict weak ordering)
  rawEvents.sort((a, b) => a.tick - b.tick || ((a.type === 'tempo' ? 0 : 1) - (b.type === 'tempo' ? 0 : 1)));

  let curTick = 0, curSec = 0, uspb = 500000;
  const tempoMap = [];
  const events = rawEvents.map(ev => {
    if (smpteTicksPerSec > 0) {
      curSec = ev.tick / smpteTicksPerSec;
    } else {
      curSec += ((ev.tick - curTick) * uspb) / (tpq * 1e6);
    }
    curTick = ev.tick;
    if (ev.type === 'tempo') {
      uspb = ev.uspb;
      tempoMap.push({
        tick: ev.tick,
        timeMs: curSec * 1000,
        uspb,
        bpm: Math.max(30, Math.min(300, Math.round(60_000_000 / uspb)))
      });
    }
    return { ...ev, timeMs: curSec * 1000 };
  }).filter(ev => ev.type !== 'tempo');

  // Build paired note list carrying real SMF trackIndex alongside raw events
  const activeByKey = new Map();
  const notes = [];
  for (const ev of events) {
    const tIdx = ev.trackIndex ?? ev.track ?? 0;
    const key = `${tIdx}:${ev.channel ?? 0}:${ev.note}`;
    if (ev.type === 'on') {
      if (!activeByKey.has(key)) activeByKey.set(key, []);
      activeByKey.get(key).push(ev);
    } else if (ev.type === 'off') {
      const startEv = activeByKey.get(key)?.shift();
      if (startEv) {
        notes.push({
          midi: startEv.note,
          note: startEv.note,
          startMs: startEv.timeMs,
          endMs: Math.max(startEv.timeMs + 40, ev.timeMs),
          timeMs: startEv.timeMs,
          vel: startEv.vel,
          trackIndex: tIdx,
          track: tIdx,
          channel: startEv.channel ?? 0,
          program: startEv.program ?? null
        });
      }
    }
  }
  activeByKey.forEach(arr => arr.forEach(startEv => {
    const tIdx = startEv.trackIndex ?? startEv.track ?? 0;
    notes.push({
      midi: startEv.note,
      note: startEv.note,
      startMs: startEv.timeMs,
      endMs: startEv.timeMs + 450,
      timeMs: startEv.timeMs,
      vel: startEv.vel,
      trackIndex: tIdx,
      track: tIdx,
      channel: startEv.channel ?? 0,
      program: startEv.program ?? null
    });
  }));
  notes.sort((a, b) => a.startMs - b.startMs);

  const bpm = firstUspb ? Math.max(40, Math.min(240, Math.round(60_000_000 / firstUspb))) : 100;
  return {
    events,
    notes,
    tracks: trackMeta,
    meta: {
      format,
      bpm,
      beatsPerBar,
      beatUnit,
      hasTimeSig,
      keySig,
      tempoMap,
      tracks: trackMeta
    }
  };
}

// ============================================================
// 3. SMART RE-PEDALING, VOICING, HAND SPLIT & WATERFALL SPANS
// ============================================================
export function prepareMidiPerformance(
  rawEvents,
  inst = 'piano',
  { autoPedal = true, voiceBal = true, splitMidi = 60, tracksMeta = null } = {}
) {
  const vels = new Set();
  let cc64Count = 0;

  rawEvents.forEach(ev => {
    if (ev.type === 'on' && !ev.isDrum && ev.channel !== 9) vels.add(Math.round(ev.vel * 100));
    if (ev.type === 'sustain') cc64Count++;
  });
  const isFlatVel = vels.size <= 2;

  // Sort rawEvents chronologically first using a strict weak-order comparator!
  const TYPE_ORDER = { off: 0, sustain: 1, on: 2 };
  const sortedRaw = [...rawEvents].sort((a, b) => a.timeMs - b.timeMs || (TYPE_ORDER[a.type] ?? 1) - (TYPE_ORDER[b.type] ?? 1));

  // Detect and remove whole-track mirrored duplicates (e.g. fur_elise.mid tracks 3 & 4 mirroring tracks 1 & 2 with +/-4ms jitter)
  const onsByTrack = new Map();
  for (const ev of sortedRaw) {
    if (ev.type !== 'on') continue;
    const tr = ev.trackIndex ?? ev.track ?? 0;
    let info = onsByTrack.get(tr);
    if (!info) {
      info = { track: tr, program: ev.program ?? null, notes: [] };
      onsByTrack.set(tr, info);
    }
    info.notes.push(ev);
  }
  const droppedMirrorTracks = new Set();
  const orderedTracks = [...onsByTrack.values()].sort((a, b) => a.track - b.track);
  for (let i = 1; i < orderedTracks.length; i++) {
    const cand = orderedTracks[i];
    if (cand.notes.length < 4) continue;
    for (let j = 0; j < i; j++) {
      const ref = orderedTracks[j];
      if (droppedMirrorTracks.has(ref.track)) continue;
      const sameProg = (cand.program ?? 'default') === (ref.program ?? 'default');
      const invalidSynthProg = typeof cand.program === 'number' && cand.program > 127;
      if (cand.notes.length > ref.notes.length * 1.1) continue;
      // Two-pointer match: check whether >=92% (same program) or >=98% (exact synth clone) match ref within <=15ms
      let matched = 0;
      let rPtr = 0;
      for (const cn of cand.notes) {
        while (rPtr < ref.notes.length && ref.notes[rPtr].timeMs < cn.timeMs - 15) rPtr++;
        for (let k = rPtr; k < ref.notes.length && ref.notes[k].timeMs <= cn.timeMs + 15; k++) {
          if (ref.notes[k].note === cn.note) { matched++; break; }
        }
      }
      const matchRatio = matched / cand.notes.length;
      if ((sameProg && matchRatio >= 0.92) || (invalidSynthProg && matchRatio >= 0.92) || matchRatio >= 0.98) {
        droppedMirrorTracks.add(cand.track);
        break;
      }
    }
  }

  // Deduplicate identical simultaneous notes within the same track (mirror tracks are already stripped above)
  const dedupedRaw = [];
  const lastOnByKey = new Map();
  const lastOffByKey = new Map();
  for (const ev of sortedRaw) {
    const tr = ev.trackIndex ?? ev.track ?? 0;
    if (droppedMirrorTracks.has(tr)) continue;
    const progKey = ev.program ?? 'default';
    if (ev.type === 'on') {
      const k = `${tr}:${progKey}:${ev.note}`;
      const prevT = lastOnByKey.get(k);
      if (prevT !== undefined && Math.abs(ev.timeMs - prevT) <= 8) continue;
      lastOnByKey.set(k, ev.timeMs);
    } else if (ev.type === 'off') {
      const k = `${tr}:${progKey}:${ev.note}`;
      const prevT = lastOffByKey.get(k);
      if (prevT !== undefined && Math.abs(ev.timeMs - prevT) <= 8) continue;
      lastOffByKey.set(k, ev.timeMs);
    }
    dedupedRaw.push(ev);
  }

  // Compute post-dedup track statistics so mirrored duplicate tracks never pollute mixer or hand detection
  const trackStats = new Map();
  dedupedRaw.forEach(ev => {
    if (ev.type !== 'on') return;
    const tr = ev.trackIndex ?? ev.track ?? 0;
    let st = trackStats.get(tr);
    if (!st) {
      st = {
        index: tr,
        count: 0,
        sum: 0,
        minMidi: 127,
        maxMidi: 0,
        channel: ev.channel ?? 0,
        program: ev.program ?? null
      };
      trackStats.set(tr, st);
    }
    st.count++;
    st.sum += ev.note;
    if (ev.note < st.minMidi) st.minMidi = ev.note;
    if (ev.note > st.maxMidi) st.maxMidi = ev.note;
    if (st.program === null && ev.program !== undefined && ev.program !== null) st.program = ev.program;
  });

  // Detect natural 2-hand melodic tracks (excluding GM Ch 9 drum tracks so Melody+Drums is never misclassified as RH/LH!)
  let rhTrack = null;
  let lhTrack = null;
  const melodicEntries = [...trackStats.entries()]
    .filter(([, s]) => s.channel !== 9)
    .map(([tr, s]) => ({ tr, avg: s.sum / s.count }));
  if (melodicEntries.length === 2) {
    melodicEntries.sort((a, b) => b.avg - a.avg);
    if (melodicEntries[0].avg - melodicEntries[1].avg >= 7) {
      rhTrack = melodicEntries[0].tr;
      lhTrack = melodicEntries[1].tr;
    }
  }

  // Build normalized playable tracks list for Track Mixer UI (merging optional SMF tracksMeta)
  const metaByIndex = new Map();
  if (Array.isArray(tracksMeta)) {
    tracksMeta.forEach(tm => {
      if (tm && (tm.index !== undefined || tm.track !== undefined)) {
        metaByIndex.set(tm.index ?? tm.track, tm);
      }
    });
  }
  const tracks = [...trackStats.values()]
    .sort((a, b) => a.index - b.index)
    .map((st, listIdx) => {
      const m = metaByIndex.get(st.index);
      let defaultName;
      if (st.index === rhTrack) defaultName = '右手 / 主旋律';
      else if (st.index === lhTrack) defaultName = '左手 / 伴奏';
      else if (trackStats.size === 1) defaultName = '主声部';
      else defaultName = `音轨 ${listIdx + 1}`;
      const prog = m?.program ?? st.program ?? null;
      return {
        index: st.index,
        track: st.index,
        name: (m && m.name) ? m.name : ((st.channel === 9) ? '架子鼓 / 打击乐' : defaultName),
        noteCount: st.count,
        minMidi: st.minMidi,
        maxMidi: st.maxMidi,
        avgMidi: Math.round(st.sum / st.count),
        channel: m?.channel ?? st.channel ?? 0,
        isDrum: !!(m?.isDrum || st.channel === 9),
        program: prog,
        suggestedInstrument: (m?.isDrum || st.channel === 9) ? 'drums' : (m?.suggestedInstrument || gmProgramToInstrument(prog, inst))
      };
    });

  const classifyHand = (ev) => {
    const tr = ev.trackIndex ?? ev.track ?? 0;
    if (rhTrack !== null && tr === rhTrack) return 'rh';
    if (lhTrack !== null && tr === lhTrack) return 'lh';
    return ev.note >= splitMidi ? 'rh' : 'lh';
  };

  let onIdx = 0;
  let events = dedupedRaw.map(ev => {
    const trackIndex = ev.trackIndex ?? ev.track ?? 0;
    const isDrumEv = !!(ev.isDrum || ev.channel === 9);
    if (ev.type !== 'on') return { ...ev, track: trackIndex, trackIndex, isDrum: isDrumEv };
    let v = ev.vel;
    if (voiceBal && isFlatVel && !isDrumEv) {
      if (ev.note >= 67) v = Math.min(0.92, 0.76 + (ev.note - 67) * 0.004);
      else if (ev.note <= 50) v = 0.66;
      else v = 0.59;
      const phraseWave = Math.sin(onIdx * 0.65) * 0.025 + ((onIdx % 3) - 1) * 0.012;
      v = Math.max(0.22, Math.min(0.94, v + phraseWave));
    }
    onIdx++;
    return { ...ev, track: trackIndex, trackIndex, isDrum: isDrumEv, vel: v, hand: classifyHand(ev) };
  });

  if (inst === 'piano' && cc64Count === 0 && autoPedal && events.length > 0) {
    const firstOn = events.find(e => e.type === 'on' && !e.isDrum && e.channel !== 9);
    if (firstOn) {
      const pedalEvents = [{ timeMs: Math.max(0, firstOn.timeMs), type: 'sustain', on: true }];
      let lastPedalChange = firstOn.timeMs;
      let lastBassNote = -1;
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.type !== 'on' || ev.isDrum || ev.channel === 9) continue;
        const elapsed = ev.timeMs - lastPedalChange;
        const isNewBass = ev.note <= 56 && elapsed >= 420 && (ev.note !== lastBassNote || elapsed >= 900);
        const isLongHold = elapsed >= 2200;
        if (isNewBass || isLongHold) {
          // Concert syncopated (legato) re-pedaling: lift immediately AFTER new bass attacks so bass stays seamless!
          const liftMs = ev.timeMs + 6;
          const catchMs = ev.timeMs + 28;
          pedalEvents.push({ timeMs: liftMs, type: 'sustain', on: false });
          pedalEvents.push({ timeMs: catchMs, type: 'sustain', on: true });
          lastPedalChange = ev.timeMs;
          if (ev.note <= 56) lastBassNote = ev.note;
        } else if (ev.note <= 56 && lastBassNote < 0) {
          lastBassNote = ev.note;
        }
      }
      const lastMs = events[events.length - 1].timeMs;
      pedalEvents.push({ timeMs: lastMs + 650, type: 'sustain', on: false });
      events = events.concat(pedalEvents);
    }
  }

  events.sort((a, b) => a.timeMs - b.timeMs || (TYPE_ORDER[a.type] ?? 1) - (TYPE_ORDER[b.type] ?? 1));

  // Build note spans (preserving isDrum & channel pairing) and track maxNoteDurMs
  const activeStart = new Map();
  const spans = [];
  let maxMs = 0;
  let maxNoteDurMs = 600;
  events.forEach(ev => {
    if (ev.timeMs > maxMs) maxMs = ev.timeMs;
    const tr = ev.trackIndex ?? ev.track ?? 0;
    const isDrumEv = !!(ev.isDrum || ev.channel === 9);
    const ch = ev.channel ?? (isDrumEv ? 9 : 0);
    const key = `${tr}:${ch}:${ev.note}`;
    if (ev.type === 'on') {
      if (!activeStart.has(key)) activeStart.set(key, []);
      activeStart.get(key).push({ startMs: ev.timeMs, hand: ev.hand, track: tr, trackIndex: tr, midi: ev.note, isDrum: isDrumEv });
    } else if (ev.type === 'off') {
      const rec = activeStart.get(key)?.shift();
      if (rec !== undefined) {
        const endMs = Math.max(rec.startMs + 60, ev.timeMs);
        const dur = endMs - rec.startMs;
        if (dur > maxNoteDurMs) maxNoteDurMs = dur;
        spans.push({ midi: ev.note, startMs: rec.startMs, endMs, hand: rec.hand, track: rec.track, trackIndex: rec.trackIndex, isDrum: rec.isDrum });
      }
    }
  });
  activeStart.forEach(arr => arr.forEach(rec => {
    const endMs = rec.startMs + 450;
    if (endMs > maxMs) maxMs = endMs;
    if (450 > maxNoteDurMs) maxNoteDurMs = 450;
    spans.push({ midi: rec.midi, startMs: rec.startMs, endMs, hand: rec.hand, track: rec.track, trackIndex: rec.trackIndex, isDrum: rec.isDrum });
  }));
  spans.sort((a, b) => a.startMs - b.startMs);

  return { events, spans, tracks, maxNoteDurMs, durationMs: maxMs + 1200, hasNativePedal: cc64Count > 0 };
}
