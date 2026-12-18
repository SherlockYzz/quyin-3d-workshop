/**
 * Text Jianpu (Numbered Musical Notation) & Chord Quick Composer Parser:
 * Converts clean human-readable Jianpu notation into standard concert MIDI events & note spans.
 *
 * Supported syntax:
 * - Scale degrees: `1`..`7` (major scale relative to `keySig`), `0` (rest)
 * - Accidentals: `#4`, `b7`
 * - Octave shifts: `'` or `+` (+12 per mark), `,` (-12 per mark), e.g. `1'`, `5,`
 * - Duration modifiers:
 *     `/` or `_`   -> eighth note (0.5 beat)
 *     `//` or `__` -> sixteenth note (0.25 beat)
 *     `.` or `·`   -> dotted duration (x1.5)
 *     `-`          -> extend previous note by +1 beat (standalone token)
 * - Chords: `[1 3 5]` or `[6, 1 3]` (simultaneous notes sharing one duration)
 * - Barlines: `|` (visual separator & bar counter)
 */

const MAJOR_SEMITONES = {
  1: 0,
  2: 2,
  3: 4,
  4: 5,
  5: 7,
  6: 9,
  7: 11
};

const KEY_OFFSETS = {
  C: 0, 'C#': 1, Db: 1,
  D: 2, 'D#': 3, Eb: 3,
  E: 4,
  F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8,
  A: 9, 'A#': 10, Bb: 10,
  B: 11,
  Am: 0, Em: 7, Dm: 5, Gm: 10, Cm: 3, Bm: 2, 'F#m': 9, 'C#m': 4
};

export const JIANPU_PRESETS = [
  {
    id: 'jasmine_jianpu',
    title: '《茉莉花》简谱示例',
    inst: 'guzheng',
    keySig: 'C',
    bpm: 88,
    beatsPerBar: 4,
    text: [
      '3 3/ 5/ 6/ 1\'/ 1\'/ 6/ | 5 5/ 6/ 5 - |',
      '3 3/ 5/ 6/ 1\'/ 1\'/ 6/ | 5 5/ 6/ 5 - |',
      '5 5 5 3/ 5/ | 6 6 5 - |',
      '3 2/ 3/ 5 3/ 2/ | [1, 5, 1 3 5 1\'] - - - |'
    ].join('\n')
  },
  {
    id: 'xiaoao_jianpu',
    title: '《沧海一声笑》五声宫调',
    inst: 'dizi',
    keySig: 'G',
    bpm: 108,
    beatsPerBar: 4,
    text: [
      '6. 5/ 3 2 | 1 - - - |',
      '3. 2/ 1 6, | 5, - - - |',
      '5, 6, 5,/ 6,/ 1/ 2/ | 3 5 6. 5/ |',
      '3 2 1/ 2/ 1/ 6,/ | 5, - - - |'
    ].join('\n')
  },
  {
    id: 'pop_chords_jianpu',
    title: '《卡农和声》四小节织体',
    inst: 'piano',
    keySig: 'D',
    bpm: 96,
    beatsPerBar: 4,
    text: [
      '[1, 5, 1 3] 5/ 1\'/ 3\' 2\'/ 1\'/ | [5,, 2, 5, 7,] 2/ 5/ 7 6/ 5/ |',
      '[6,, 3, 6, 1] 3/ 6/ 1\' 7/ 6/ | [3,, 7,, 3, 5,] 7,/ 3/ 5 4/ 3/ |',
      '[4,, 1, 4, 6,] 1/ 4/ 6 5/ 4/ | [1,, 5,, 1, 3,] 5,/ 1/ 3 4/ 5/ |',
      '[4,, 1, 4, 6,] 6 5 4 | [5,, 2, 5, 7,] - [1, 5, 1 3 5] - |'
    ].join('\n')
  }
];

function parseSingleNoteSpec(raw, tonicMidi) {
  const s = raw.trim();
  if (!s) return null;
  if (s[0] === '0') {
    return { isRest: true, midi: null, durMult: parseDurationSuffix(s.slice(1)) };
  }

  let idx = 0;
  let accidental = 0;
  while (idx < s.length && (s[idx] === '#' || s[idx] === 'b' || s[idx] === '♯' || s[idx] === '♭')) {
    if (s[idx] === '#' || s[idx] === '♯') accidental += 1;
    else accidental -= 1;
    idx++;
  }

  const degChar = s[idx];
  const deg = Number(degChar);
  if (!(deg >= 1 && deg <= 7)) return null;
  idx++;

  let octaveShift = 0;
  while (idx < s.length) {
    const ch = s[idx];
    if (ch === '\'' || ch === '+' || ch === '^' || ch === '’') {
      octaveShift += 12;
      idx++;
    } else if (ch === ',' || ch === '，') {
      octaveShift -= 12;
      idx++;
    } else {
      break;
    }
  }

  const durMult = parseDurationSuffix(s.slice(idx));
  const midi = Math.max(21, Math.min(108, tonicMidi + MAJOR_SEMITONES[deg] + accidental + octaveShift));
  return { isRest: false, midi, durMult };
}

function parseDurationSuffix(suffix) {
  if (!suffix) return 1.0;
  // Precise quarter-note units for ties and tuplets from printed scores.
  if (/^:\d+(?:\.\d+)?$/.test(suffix)) return Math.min(64, Math.max(.0625, Number(suffix.slice(1))));
  let dur = 1.0;
  let slashes = 0;
  let dotted = false;
  for (let i = 0; i < suffix.length; i++) {
    const ch = suffix[i];
    if (ch === '/' || ch === '_') slashes++;
    else if (ch === '.' || ch === '·' || ch === '*') dotted = true;
  }
  if (slashes === 1) dur = 0.5;
  else if (slashes === 2) dur = 0.25;
  else if (slashes >= 3) dur = 0.125;
  if (dotted) dur *= 1.5;
  return dur;
}

function tokenizeJianpu(text) {
  const tokens = [];
  const src = String(text || '').replace(/\r/g, '\n');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === ';') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '|') {
      tokens.push({ kind: 'bar' });
      i++;
      continue;
    }
    if (ch === '[' || ch === '(') {
      const close = ch === '[' ? ']' : ')';
      let j = i + 1;
      while (j < src.length && src[j] !== close) j++;
      const inner = src.slice(i + 1, j);
      let k = j + 1;
      let trailing = '';
      while (k < src.length && /[\/_\.·*]/.test(src[k])) {
        trailing += src[k];
        k++;
      }
      tokens.push({ kind: 'chord', inner, trailing });
      i = k;
      continue;
    }
    if (ch === ']' || ch === ')') { i++; continue; }
    let j = i;
    while (j < src.length && !/[\s|\[\]\(\);]/.test(src[j])) j++;
    const word = src.slice(i, j);
    if (word === '-' || word === '—') {
      tokens.push({ kind: 'extend' });
    } else {
      tokens.push({ kind: 'note', raw: word });
    }
    i = j;
  }
  return tokens;
}

export function parseJianpuText(text, {
  keySig = 'C',
  bpm = 100,
  beatsPerBar = 4,
  octaveBase = 4
} = {}) {
  const safeBpm = Math.max(40, Math.min(240, Number(bpm) || 100));
  const safeBeats = Math.max(2, Math.min(8, Number(beatsPerBar) || 4));
  const keyOff = KEY_OFFSETS[keySig] ?? 0;
  const tonicMidi = (octaveBase + 1) * 12 + keyOff; // C4 = 60
  const beatMs = 60_000 / safeBpm;

  const tokens = tokenizeJianpu(text);
  const scheduled = []; // [{ startBeat, durBeats, midis, vel }]
  let cursorBeat = 0;
  let barCount = 1;
  let lastWasRest = false;

  for (const tok of tokens) {
    if (tok.kind === 'bar') {
      barCount++;
      continue;
    }
    if (tok.kind === 'extend') {
      if (!lastWasRest && scheduled.length > 0 && scheduled[scheduled.length - 1].midis.length > 0) {
        scheduled[scheduled.length - 1].durBeats += 1.0;
      }
      cursorBeat += 1.0;
      continue;
    }
    if (tok.kind === 'chord') {
      const parts = tok.inner.trim().split(/\s+/).filter(Boolean);
      const parsed = parts.map(p => parseSingleNoteSpec(p, tonicMidi)).filter(p => p && !p.isRest);
      const dur = parseDurationSuffix(tok.trailing);
      if (parsed.length > 0) {
        scheduled.push({
          startBeat: cursorBeat,
          durBeats: dur,
          midis: parsed.map(p => p.midi),
          vel: 0.80
        });
        lastWasRest = false;
      } else {
        lastWasRest = true;
      }
      cursorBeat += dur;
      continue;
    }
    if (tok.kind === 'note') {
      const parsed = parseSingleNoteSpec(tok.raw, tonicMidi);
      if (!parsed) continue;
      if (!parsed.isRest) {
        scheduled.push({
          startBeat: cursorBeat,
          durBeats: parsed.durMult,
          midis: [parsed.midi],
          vel: 0.84
        });
        lastWasRest = false;
      } else {
        lastWasRest = true;
      }
      cursorBeat += parsed.durMult;
    }
  }

  const events = [];
  const spans = [];
  let noteCount = 0;

  for (const item of scheduled) {
    const startMs = item.startBeat * beatMs;
    const rawDurMs = item.durBeats * beatMs;
    const gateMs = Math.max(55, rawDurMs * 0.92);
    const isChord = item.midis.length > 1;
    item.midis.forEach((midi, idx) => {
      const hand = midi < 60 ? 'lh' : 'rh';
      const vel = isChord ? Math.max(0.58, item.vel - (idx === 0 ? 0.04 : 0.08)) : item.vel;
      const onMs = startMs + (isChord ? idx * 8 : 0);
      const offMs = Math.max(onMs + 45, startMs + gateMs);
      events.push({ timeMs: onMs, track: hand === 'lh' ? 1 : 0, type: 'on', note: midi, vel, hand });
      events.push({ timeMs: offMs, track: hand === 'lh' ? 1 : 0, type: 'off', note: midi, hand });
      spans.push({ startMs: onMs, endMs: offMs, midi, note: midi, vel, hand });
      noteCount++;
    });
  }

  const TYPE_ORDER = { off: 0, sustain: 1, on: 2 };
  events.sort((a, b) => a.timeMs - b.timeMs || (TYPE_ORDER[a.type] ?? 1) - (TYPE_ORDER[b.type] ?? 1));
  const durationMs = Math.max(cursorBeat * beatMs, events.length ? events[events.length - 1].timeMs + 180 : 0);

  return {
    events,
    spans,
    durationMs,
    noteCount,
    barCount: Math.max(1, Math.ceil(cursorBeat / safeBeats), barCount - 1),
    meta: { keySig, bpm: safeBpm, beatsPerBar: safeBeats }
  };
}

export async function recognizeJianpuImage(file, {signal, format='auto', onProgress} = {}) {
  if (!file || !/^image\/(png|jpeg|webp)$/i.test(file.type) || file.size>12*1024*1024) {
    throw new Error('请选择不超过 12 MB 的 PNG、JPEG 或 WebP 图片。');
  }
  const check = () => { if (signal?.aborted) throw new DOMException('已取消识谱','AbortError'); };
  check();
  let image, url, worker, cancel;
  try {
    if (typeof createImageBitmap === 'function') image = await createImageBitmap(file);
    else {
      url = URL.createObjectURL(file);
      image = new Image();
      image.src = url;
      await image.decode();
    }
    check();
    const scale = Math.min(1, 2600/Math.max(image.width,image.height),
      Math.sqrt(4900000/(image.width*image.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(image.width*scale);
    canvas.height = Math.ceil(image.height*scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const pixels = ctx.getImageData(0,0,canvas.width,canvas.height);
    image.close?.();
    image = null;
    worker = new Worker(new URL('../../workers/score.js', import.meta.url), {type:'module'});
    return await new Promise((resolve,reject) => {
      cancel = () => reject(new DOMException('已取消识谱','AbortError'));
      signal?.addEventListener('abort',cancel,{once:true});
      worker.onmessage = ({data}) => {
        if (data.progress) onProgress?.(data.progress);
        else if (data.error) reject(new Error(data.error));
        else resolve(data.result);
      };
      worker.onerror = () => reject(new Error('图片识谱引擎未加载，请刷新或检查离线缓存。'));
      worker.postMessage({pixels,format},[pixels.data.buffer]);
    });
  } finally {
    signal?.removeEventListener('abort',cancel);
    worker?.terminate();
    image?.close?.();
    if (url) URL.revokeObjectURL(url);
  }
}
