/**
 * Virtual-Window Live Sheet Music Renderer (v3):
 * - Zero truncation! Virtual bar-window pagination handles 3,600+ note concert scores at 60fps
 * - Jianpu (Default): bar numbers, rests, eighth/sixteenth underlines, rhythm dots, sustain dashes,
 *   plus Movable-Do (首调) / Fixed-Do (固定调) toggle synced with key signature + global transpose
 * - Staff SVG: Sticky Treble Clef & Time Signature + horizontally scrolling notes with flags & dots
 * - Verified vertical auto-scroll (Jianpu) & `.staff-wrap` horizontal auto-scroll (Staff)
 */

import { MIDI_TO_LABEL, CHROMATIC_MIDI_TO_LABEL, NOTE_NAMES } from '../constants.js';
import { keySigToRootPc } from '../midi/smf-parser.js';

const PC_TO_JIANPU = [
  { num: '1', sharp: false }, // 0
  { num: '1', sharp: true  }, // 1
  { num: '2', sharp: false }, // 2
  { num: '2', sharp: true  }, // 3
  { num: '3', sharp: false }, // 4
  { num: '4', sharp: false }, // 5
  { num: '4', sharp: true  }, // 6
  { num: '5', sharp: false }, // 7
  { num: '5', sharp: true  }, // 8
  { num: '6', sharp: false }, // 9
  { num: '6', sharp: true  }, // 10
  { num: '7', sharp: false }  // 11
];

const PC_TO_DIATONIC = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const SVG_NS = 'http://www.w3.org/2000/svg';
const BARS_PER_PAGE = 20;

function midiToDiatonicStep(midi) {
  const oct = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  return oct * 7 + PC_TO_DIATONIC[pc];
}

function getKeyHint(rawMidi, kbdLayout = 'chromatic') {
  if (kbdLayout === 'chromatic') {
    return CHROMATIC_MIDI_TO_LABEL[rawMidi] || '';
  }
  if (MIDI_TO_LABEL[rawMidi]) return MIDI_TO_LABEL[rawMidi];
  if (MIDI_TO_LABEL[rawMidi - 1]) return `⇧${MIDI_TO_LABEL[rawMidi - 1]}`;
  return '';
}

function getLocalBpmAt(timeMs, fallbackBpm, tempoMap) {
  if (!Array.isArray(tempoMap) || !tempoMap.length) return fallbackBpm;
  let bpm = fallbackBpm;
  for (let i = 0; i < tempoMap.length; i++) {
    if (tempoMap[i].timeMs <= timeMs + 1) bpm = tempoMap[i].bpm || bpm;
    else break;
  }
  return bpm;
}

function extractFullScoreItems(spans, bpm = 100, beatsPerBar = 4, beatUnit = 4, tempoMap = null) {
  if (!spans || !spans.length) return { items: [], bars: [] };
  const safeFallbackBpm = Math.max(40, bpm || 100);
  const safeBeats = Math.max(2, beatsPerBar || 4);
  const unitScale = 4 / Math.max(1, beatUnit || 4);
  const barQuarterBeats = safeBeats * unitScale;

  // Group simultaneous onsets (within 42ms so fast 16th-note runs aren't swallowed) and prefer top melody note
  const buckets = [];
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    const last = buckets[buckets.length - 1];
    if (last && s.startMs - last.startMs <= 42) {
      if (s.midi > last.midi) {
        last.midi = s.midi;
        last.endMs = s.endMs;
      }
      last.chordSize++;
    } else {
      buckets.push({
        midi: s.midi,
        startMs: s.startMs,
        endMs: s.endMs,
        chordSize: 1
      });
    }
  }

  // Integrate quarter-beat timeline across tempo changes if tempoMap exists
  const msToQuarterBeats = (ms) => {
    if (!Array.isArray(tempoMap) || tempoMap.length <= 1) {
      return ms / (60000 / safeFallbackBpm);
    }
    let qBeats = 0;
    let prevT = 0;
    let curBpm = tempoMap[0].timeMs <= 1 ? (tempoMap[0].bpm || safeFallbackBpm) : safeFallbackBpm;
    for (let i = 0; i < tempoMap.length; i++) {
      const segT = tempoMap[i].timeMs;
      if (segT >= ms) break;
      if (segT > prevT) {
        qBeats += (segT - prevT) / (60000 / curBpm);
        prevT = segT;
      }
      curBpm = tempoMap[i].bpm || curBpm;
    }
    qBeats += Math.max(0, ms - prevT) / (60000 / curBpm);
    return qBeats;
  };

  const items = buckets.map((b, idx) => {
    const nextStart = idx + 1 < buckets.length ? buckets[idx + 1].startMs : b.endMs;
    const localBpm = getLocalBpmAt(b.startMs, safeFallbackBpm, tempoMap);
    const beatMs = (60000 / Math.max(40, localBpm)) * unitScale;
    const gapAfterMs = Math.max(0, nextStart - b.endMs);
    const effectiveDur = Math.min(b.endMs - b.startMs, Math.max(90, nextStart - b.startMs));
    const beats = effectiveDur / beatMs;
    const barIdx = Math.floor((msToQuarterBeats(b.startMs + 20)) / barQuarterBeats);
    const nextBarIdx = idx + 1 < buckets.length
      ? Math.floor((msToQuarterBeats(buckets[idx + 1].startMs + 20)) / barQuarterBeats)
      : barIdx;
    const hasRestAfter = nextBarIdx === barIdx && gapAfterMs >= beatMs * 0.72;
    return {
      idx,
      rawMidi: b.midi,
      startMs: b.startMs,
      endMs: b.endMs,
      beats,
      barIdx,
      hasRestAfter
    };
  });

  // Group into sequential bar chunks for virtual pagination
  const bars = [];
  let curBar = null;
  for (const it of items) {
    if (!curBar || curBar.barIdx !== it.barIdx) {
      curBar = {
        barIdx: it.barIdx,
        barNum: bars.length + 1,
        items: [],
        startMs: it.startMs,
        endMs: it.endMs
      };
      bars.push(curBar);
    }
    curBar.items.push(it);
    if (it.endMs > curBar.endMs) curBar.endMs = it.endMs;
  }

  return { items, bars };
}

export class ScoreRenderer {
  constructor(containerEl, { onNoteClick, onPageChange } = {}) {
    this.container = containerEl;
    this.onNoteClick = onNoteClick || (() => {});
    this.onPageChange = onPageChange || (() => {});

    this.mode = 'jianpu';       // 'jianpu' | 'staff'
    this.doSystem = 'movable';  // 'movable' (首调) | 'fixed' (固定调)
    this.kbdLayout = 'chromatic'; // 'chromatic' | 'jianpu'
    this.transpose = 0;
    this.bpm = 100;
    this.beatsPerBar = 4;
    this.beatUnit = 4;
    this.tempoMap = null;
    this.title = '';
    this.keySig = 'C';
    this.spans = [];
    this.items = [];
    this.bars = [];
    this.pageIdx = 0;
    this.totalPages = 1;
    this.pageElMap = new Map(); // global item idx -> DOM element on current page
    this.staffWrapEl = null;
    this.activeIdx = -1;
    this.lastScrollMs = 0;

    this.renderEmpty();
  }

  getKeyRootPc() {
    if (this.doSystem === 'fixed') return 0;
    const basePc = keySigToRootPc(this.keySig);
    return ((basePc + this.transpose) % 12 + 12) % 12;
  }

  getTransposedKeyLabel() {
    if (this.doSystem === 'fixed') {
      const trTag = this.transpose ? ` (${this.transpose > 0 ? '+' : ''}${this.transpose})` : '';
      return `固定 1=C${trTag}`;
    }
    const rootPc = this.getKeyRootPc();
    return `首调 1=${NOTE_NAMES[rootPc]}`;
  }

  getMetaText() {
    const sig = `${this.beatsPerBar}/${this.beatUnit || 4}`;
    if (!this.title) return `未载入曲目 · ${this.getTransposedKeyLabel()} ${sig}`;
    return `${this.title} · ${this.getTransposedKeyLabel()} ${sig}`;
  }

  getPageInfo() {
    if (!this.bars.length) return { page: 1, totalPages: 1, barRange: '' };
    const startBar = this.pageIdx * BARS_PER_PAGE;
    const endBar = Math.min(this.bars.length, startBar + BARS_PER_PAGE);
    return {
      page: this.pageIdx + 1,
      totalPages: this.totalPages,
      barRange: `小节 ${startBar + 1}–${endBar}`
    };
  }

  setScore({ spans = [], title = '', bpm = 100, beatsPerBar = 4, beatUnit = 4, keySig = 'C', tempoMap = null, transpose = 0 } = {}) {
    this.spans = spans;
    this.title = title;
    this.bpm = bpm || 100;
    this.beatsPerBar = beatsPerBar || 4;
    this.beatUnit = beatUnit || 4;
    this.keySig = keySig || 'C';
    this.tempoMap = Array.isArray(tempoMap) ? tempoMap : null;
    this.transpose = transpose || 0;
    this.activeIdx = -1;

    const melodicSpans = Array.isArray(spans) ? spans.filter(s => !s?.isDrum) : [];
    this._drumOnlyScore = Array.isArray(spans) && spans.length > 0 && melodicSpans.length === 0;
    const extracted = extractFullScoreItems(melodicSpans, this.bpm, this.beatsPerBar, this.beatUnit, this.tempoMap);
    this.items = extracted.items;
    this.bars = extracted.bars;
    this.pageIdx = 0;
    this.totalPages = Math.max(1, Math.ceil(this.bars.length / BARS_PER_PAGE));

    this.render();
    this.onPageChange(this.getPageInfo());
  }

  setKbdLayout(layout) {
    const next = layout === 'jianpu' ? 'jianpu' : 'chromatic';
    if (this.kbdLayout === next) return;
    this.kbdLayout = next;
    if (this.mode === 'jianpu' && this.bars.length) {
      const prevActive = this.activeIdx;
      this.activeIdx = -1;
      this.render();
      if (prevActive >= 0 && prevActive < this.items.length) this.setActiveIndex(prevActive, false);
    }
  }

  setMode(mode) {
    const next = mode === 'staff' ? 'staff' : 'jianpu';
    if (this.mode === next && this.pageElMap.size > 0) return;
    this.mode = next;
    const prevActive = this.activeIdx;
    this.activeIdx = -1;
    this.render();
    if (prevActive >= 0 && prevActive < this.items.length) {
      this.setActiveIndex(prevActive, true);
    }
  }

  setDoSystem(sys) {
    const next = sys === 'fixed' ? 'fixed' : 'movable';
    if (this.doSystem === next) return;
    this.doSystem = next;
    const prevActive = this.activeIdx;
    this.activeIdx = -1;
    this.render();
    if (prevActive >= 0 && prevActive < this.items.length) {
      this.setActiveIndex(prevActive, false);
    }
  }

  setTranspose(transpose) {
    if (this.transpose === transpose) return;
    this.transpose = transpose;
    const prevActive = this.activeIdx;
    this.activeIdx = -1;
    this.render();
    if (prevActive >= 0 && prevActive < this.items.length) {
      this.setActiveIndex(prevActive, false);
    }
  }

  goToPage(nextPageIdx) {
    const clamped = Math.max(0, Math.min(this.totalPages - 1, nextPageIdx));
    if (clamped === this.pageIdx && this.pageElMap.size > 0) return;
    this.pageIdx = clamped;
    const prevActive = this.activeIdx;
    this.render();
    if (prevActive >= 0 && this.pageElMap.has(prevActive)) {
      this.pageElMap.get(prevActive).classList.add('active');
    }
    this.onPageChange(this.getPageInfo());
  }

  prevPage() { this.goToPage(this.pageIdx - 1); }
  nextPage() { this.goToPage(this.pageIdx + 1); }

  clear() {
    this.spans = [];
    this.items = [];
    this.bars = [];
    this.pageElMap.clear();
    this.staffWrapEl = null;
    this.title = '';
    this.pageIdx = 0;
    this.totalPages = 1;
    this.activeIdx = -1;
    this.renderEmpty();
    this.onPageChange(this.getPageInfo());
  }

  renderEmpty() {
    if (!this.container) return;
    this.pageElMap.clear();
    this.staffWrapEl = null;
    const msg = this._drumOnlyScore
      ? '本曲为纯打击乐节奏曲，可跟随 3D 鼓组与下方打击垫演奏'
      : '点击右侧曲库任意曲目，即可同步显示全曲简谱 / 五线谱并跟随高亮';
    this.container.innerHTML = `<div class="score-empty">${msg}</div>`;
  }

  _getCurrentPageBars() {
    const start = this.pageIdx * BARS_PER_PAGE;
    return this.bars.slice(start, start + BARS_PER_PAGE);
  }

  render() {
    if (!this.container) return;
    if (!this.bars.length) {
      this.renderEmpty();
      return;
    }
    this.container.scrollLeft = 0;
    this.container.scrollTop = 0;
    this.pageElMap.clear();
    if (this.mode === 'staff') this.renderStaff();
    else this.renderJianpu();
  }

  renderJianpu() {
    this.staffWrapEl = null;
    const pageBars = this._getCurrentPageBars();
    const frag = document.createDocumentFragment();
    const wrap = document.createElement('div');
    wrap.className = 'jp-flow';

    const tonicOffset = this.doSystem === 'movable' ? keySigToRootPc(this.keySig) : 0;

    for (const bar of pageBars) {
      const barEl = document.createElement('div');
      barEl.className = 'jp-bar';

      if (bar.barNum === 1 || (bar.barNum - 1) % 4 === 0) {
        const numBadge = document.createElement('span');
        numBadge.className = 'jp-bar-num';
        numBadge.textContent = String(bar.barNum);
        barEl.appendChild(numBadge);
      }

      for (const it of bar.items) {
        const soundingMidi = it.rawMidi + this.transpose;
        // Relative pitch in Movable-Do removes piece key root so key signature becomes 1
        const relMidi = this.doSystem === 'movable' ? (it.rawMidi - tonicOffset) : soundingMidi;
        const pc = ((relMidi % 12) + 12) % 12;
        const jp = PC_TO_JIANPU[pc];
        const octDiff = Math.floor(relMidi / 12) - 5; // C4 (60) => 0

        const noteEl = document.createElement('button');
        noteEl.type = 'button';
        let durClass = '';
        if (it.beats <= 0.36) durClass = ' jp-sixteenth';
        else if (it.beats <= 0.68) durClass = ' jp-eighth';
        noteEl.className = 'jp-note' + durClass;
        noteEl.dataset.idx = String(it.idx);

        const soundPc = ((soundingMidi % 12) + 12) % 12;
        noteEl.title = `${NOTE_NAMES[soundPc]}${Math.floor(soundingMidi / 12) - 1} · 第${bar.barNum}小节 · 点击跳转/试听`;

        const hiDots = octDiff > 0 ? '•'.repeat(Math.min(2, octDiff)) : '';
        const loDots = octDiff < 0 ? '•'.repeat(Math.min(2, -octDiff)) : '';
        const keyHint = getKeyHint(it.rawMidi, this.kbdLayout);
        const isDotted = (it.beats >= 1.32 && it.beats < 1.68) || (it.beats >= 2.72 && it.beats < 3.25) || (it.beats >= 0.68 && it.beats < 0.85);

        const dotHiEl = document.createElement('span');
        dotHiEl.className = 'jp-dot-hi';
        dotHiEl.textContent = hiDots;

        const numEl = document.createElement('span');
        numEl.className = 'jp-num';
        if (jp.sharp) {
          const acc = document.createElement('sup');
          acc.className = 'jp-acc';
          acc.textContent = '#';
          numEl.appendChild(acc);
        }
        numEl.appendChild(document.createTextNode(jp.num));
        if (isDotted) {
          const rDot = document.createElement('span');
          rDot.className = 'jp-rdot';
          rDot.textContent = '·';
          numEl.appendChild(rDot);
        }

        const dotLoEl = document.createElement('span');
        dotLoEl.className = 'jp-dot-lo';
        dotLoEl.textContent = loDots;

        const keyEl = document.createElement('span');
        keyEl.className = 'jp-key';
        keyEl.textContent = keyHint;

        noteEl.appendChild(dotHiEl);
        noteEl.appendChild(numEl);
        noteEl.appendChild(dotLoEl);
        noteEl.appendChild(keyEl);
        noteEl.addEventListener('click', () => this.onNoteClick(it));

        barEl.appendChild(noteEl);
        this.pageElMap.set(it.idx, noteEl);

        const dashes = it.beats >= 3.25 ? 3 : (it.beats >= 2.2 ? 2 : (it.beats >= 1.68 ? 1 : 0));
        for (let d = 0; d < dashes; d++) {
          const dash = document.createElement('span');
          dash.className = 'jp-dash';
          dash.textContent = '-';
          dash.setAttribute('aria-hidden', 'true');
          barEl.appendChild(dash);
        }

        if (it.hasRestAfter) {
          const rest = document.createElement('span');
          rest.className = 'jp-rest';
          rest.textContent = '0';
          rest.setAttribute('aria-hidden', 'true');
          barEl.appendChild(rest);
        }
      }
      wrap.appendChild(barEl);
    }

    frag.appendChild(wrap);
    this.container.innerHTML = '';
    this.container.appendChild(frag);
  }

  renderStaff() {
    const pageBars = this._getCurrentPageBars();
    const pageItems = pageBars.flatMap(b => b.items);
    if (!pageItems.length) {
      this.renderEmpty();
      return;
    }

    const STEP_X = 32;
    const BAR_PAD = 18;
    const LEFT_PAD = 18;
    const SVG_H = 112;
    const LINE_YS = [38, 46, 54, 62, 70]; // F5, D5, B4, G4, E4 (generous headroom/footroom for ledger lines)

    // 1) Fixed Sticky Clef + Time Signature SVG on the left
    const clefSvg = document.createElementNS(SVG_NS, 'svg');
    clefSvg.setAttribute('class', 'staff-clef-sticky');
    clefSvg.setAttribute('width', '54');
    clefSvg.setAttribute('height', String(SVG_H));
    clefSvg.setAttribute('viewBox', `0 0 54 ${SVG_H}`);
    clefSvg.setAttribute('aria-hidden', 'true');
    LINE_YS.forEach(y => {
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', '2');
      line.setAttribute('x2', '54');
      line.setAttribute('y1', String(y));
      line.setAttribute('y2', String(y));
      line.setAttribute('class', 'staff-line');
      clefSvg.appendChild(line);
    });
    const clef = document.createElementNS(SVG_NS, 'text');
    clef.setAttribute('x', '6');
    clef.setAttribute('y', '70');
    clef.setAttribute('class', 'staff-clef');
    clef.textContent = '𝄞';
    clefSvg.appendChild(clef);

    const tsTop = document.createElementNS(SVG_NS, 'text');
    tsTop.setAttribute('x', '34');
    tsTop.setAttribute('y', '51');
    tsTop.setAttribute('class', 'staff-timesig');
    tsTop.textContent = String(this.beatsPerBar);
    clefSvg.appendChild(tsTop);

    const tsBot = document.createElementNS(SVG_NS, 'text');
    tsBot.setAttribute('x', '34');
    tsBot.setAttribute('y', '66');
    tsBot.setAttribute('class', 'staff-timesig');
    tsBot.textContent = String(this.beatUnit || 4);
    clefSvg.appendChild(tsBot);

    // 2) Horizontally scrolling note strip SVG
    const xs = new Array(pageItems.length);
    const barLines = [];
    let curX = LEFT_PAD;
    let prevBar = pageItems[0].barIdx;

    for (let i = 0; i < pageItems.length; i++) {
      const it = pageItems[i];
      if (i > 0 && it.barIdx !== prevBar) {
        barLines.push({ x: curX - STEP_X * 0.35, barNum: pageBars.find(b => b.barIdx === it.barIdx)?.barNum });
        curX += BAR_PAD;
        prevBar = it.barIdx;
      }
      xs[i] = curX;
      curX += STEP_X;
    }
    const totalW = Math.max(320, curX + 24);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'staff-svg');
    svg.setAttribute('width', String(totalW));
    svg.setAttribute('height', String(SVG_H));
    svg.setAttribute('viewBox', `0 0 ${totalW} ${SVG_H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${this.title || '乐谱'} 五线谱`);

    LINE_YS.forEach(y => {
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', '0');
      line.setAttribute('x2', String(totalW - 6));
      line.setAttribute('y1', String(y));
      line.setAttribute('y2', String(y));
      line.setAttribute('class', 'staff-line');
      svg.appendChild(line);
    });

    barLines.forEach(({ x, barNum }) => {
      const bl = document.createElementNS(SVG_NS, 'line');
      bl.setAttribute('x1', String(x));
      bl.setAttribute('x2', String(x));
      bl.setAttribute('y1', String(LINE_YS[0]));
      bl.setAttribute('y2', String(LINE_YS[4]));
      bl.setAttribute('class', 'staff-barline');
      svg.appendChild(bl);
      if (barNum && (barNum === 1 || (barNum - 1) % 4 === 0)) {
        const bn = document.createElementNS(SVG_NS, 'text');
        bn.setAttribute('x', String(x + 3));
        bn.setAttribute('y', '13');
        bn.setAttribute('class', 'staff-barnum');
        bn.textContent = String(barNum);
        svg.appendChild(bn);
      }
    });

    const E4_Y = LINE_YS[4]; // 70
    for (let i = 0; i < pageItems.length; i++) {
      const it = pageItems[i];
      const m = it.rawMidi + this.transpose;
      const pc = ((m % 12) + 12) % 12;
      const sharp = PC_TO_JIANPU[pc].sharp;
      const step = midiToDiatonicStep(m);
      const clampedStep = Math.max(22, Math.min(43, step));
      const cy = E4_Y - (clampedStep - 30) * 4;
      const cx = xs[i];

      const g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'staff-note');
      g.dataset.idx = String(it.idx);

      const titleEl = document.createElementNS(SVG_NS, 'title');
      titleEl.textContent = `${NOTE_NAMES[pc]}${Math.floor(m / 12) - 1} · 点击跳转/试听`;
      g.appendChild(titleEl);

      if (clampedStep <= 28) {
        for (let s = 28; s >= clampedStep; s -= 2) {
          const ly = E4_Y - (s - 30) * 4;
          const led = document.createElementNS(SVG_NS, 'line');
          led.setAttribute('x1', String(cx - 8));
          led.setAttribute('x2', String(cx + 8));
          led.setAttribute('y1', String(ly));
          led.setAttribute('y2', String(ly));
          led.setAttribute('class', 'staff-ledger');
          g.appendChild(led);
        }
      }
      if (clampedStep >= 40) {
        for (let s = 40; s <= clampedStep; s += 2) {
          const ly = E4_Y - (s - 30) * 4;
          const led = document.createElementNS(SVG_NS, 'line');
          led.setAttribute('x1', String(cx - 8));
          led.setAttribute('x2', String(cx + 8));
          led.setAttribute('y1', String(ly));
          led.setAttribute('y2', String(ly));
          led.setAttribute('class', 'staff-ledger');
          g.appendChild(led);
        }
      }

      if (sharp) {
        const acc = document.createElementNS(SVG_NS, 'text');
        acc.setAttribute('x', String(cx - 11));
        acc.setAttribute('y', String(cy + 3.5));
        acc.setAttribute('class', 'staff-acc');
        acc.textContent = '#';
        g.appendChild(acc);
      }

      const isWhole = it.beats >= 3.25;
      const isHalf = it.beats >= 1.65;
      const isEighth = it.beats <= 0.65;
      const isDotted = (it.beats >= 1.32 && it.beats < 1.65) || (it.beats >= 2.72 && it.beats < 3.25);

      const head = document.createElementNS(SVG_NS, 'ellipse');
      head.setAttribute('cx', String(cx));
      head.setAttribute('cy', String(cy));
      head.setAttribute('rx', '4.8');
      head.setAttribute('ry', '3.3');
      head.setAttribute('transform', `rotate(-18 ${cx} ${cy})`);
      head.setAttribute('class', isHalf ? 'staff-head hollow' : 'staff-head');
      g.appendChild(head);

      if (isDotted) {
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', String(cx + 8.2));
        dot.setAttribute('cy', String(cy - 1));
        dot.setAttribute('r', '1.4');
        dot.setAttribute('class', 'staff-head');
        g.appendChild(dot);
      }

      if (!isWhole) {
        const stemDown = clampedStep >= 34;
        const sx = stemDown ? cx - 4.3 : cx + 4.3;
        const sy2 = stemDown ? cy + 22 : cy - 22;
        const stem = document.createElementNS(SVG_NS, 'line');
        stem.setAttribute('x1', String(sx));
        stem.setAttribute('x2', String(sx));
        stem.setAttribute('y1', String(cy));
        stem.setAttribute('y2', String(sy2));
        stem.setAttribute('class', 'staff-stem');
        g.appendChild(stem);

        if (isEighth) {
          const flag = document.createElementNS(SVG_NS, 'path');
          const d = stemDown
            ? `M ${sx} ${sy2} Q ${sx + 7} ${sy2 - 5} ${sx + 5} ${sy2 - 11}`
            : `M ${sx} ${sy2} Q ${sx + 7} ${sy2 + 5} ${sx + 5} ${sy2 + 11}`;
          flag.setAttribute('d', d);
          flag.setAttribute('fill', 'none');
          flag.setAttribute('class', 'staff-stem');
          g.appendChild(flag);
        }
      }

      g.addEventListener('click', () => this.onNoteClick(it));
      svg.appendChild(g);
      this.pageElMap.set(it.idx, g);
    }

    const staffShell = document.createElement('div');
    staffShell.className = 'staff-shell';
    const staffWrap = document.createElement('div');
    staffWrap.className = 'staff-wrap';
    staffWrap.appendChild(svg);
    staffShell.appendChild(clefSvg);
    staffShell.appendChild(staffWrap);

    this.staffWrapEl = staffWrap;
    this.container.innerHTML = '';
    this.container.appendChild(staffShell);
    staffWrap.scrollLeft = 0;
  }

  _findPageForItemIdx(idx) {
    if (idx < 0 || idx >= this.items.length) return 0;
    const targetBarIdx = this.items[idx].barIdx;
    const barPos = this.bars.findIndex(b => b.barIdx === targetBarIdx);
    if (barPos < 0) return 0;
    return Math.floor(barPos / BARS_PER_PAGE);
  }

  setActiveIndex(idx, allowScroll = true) {
    if (idx === this.activeIdx && (idx < 0 || this.pageElMap.has(idx))) return;
    const prevIdx = this.activeIdx;
    if (prevIdx >= 0 && this.pageElMap.has(prevIdx)) {
      this.pageElMap.get(prevIdx).classList.remove('active');
    }

    // Auto-flip virtual page when playhead enters a new bar window or resets to beginning
    if (idx < 0 && this.pageIdx !== 0) {
      this.pageIdx = 0;
      this.render();
      this.onPageChange(this.getPageInfo());
    } else if (idx >= 0 && !this.pageElMap.has(idx)) {
      const targetPage = this._findPageForItemIdx(idx);
      if (targetPage !== this.pageIdx) {
        this.pageIdx = targetPage;
        this.render();
        this.onPageChange(this.getPageInfo());
      }
    }

    this.activeIdx = idx;
    const el = idx >= 0 ? this.pageElMap.get(idx) : null;
    if (el) {
      el.classList.add('active');
      if (allowScroll && this.container) {
        const now = performance.now();
        const isLargeJump = prevIdx < 0 || Math.abs(idx - prevIdx) > 4;
        if (isLargeJump || now - this.lastScrollMs > 120) {
          this.lastScrollMs = now;
          const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
          if (this.mode === 'staff') {
            const scroller = this.staffWrapEl || this.container;
            const cRect = scroller.getBoundingClientRect();
            const nRect = el.getBoundingClientRect();
            const relX = nRect.left - cRect.left + scroller.scrollLeft;
            const targetScroll = Math.max(0, relX - cRect.width * 0.35);
            if (isLargeJump || Math.abs(targetScroll - scroller.scrollLeft) > 36) {
              scroller.scrollTo({ left: targetScroll, behavior });
            }
          } else {
            const cRect = this.container.getBoundingClientRect();
            const nRect = el.getBoundingClientRect();
            if (isLargeJump || nRect.top < cRect.top + 10 || nRect.bottom > cRect.bottom - 10) {
              const relY = nRect.top - cRect.top + this.container.scrollTop;
              const targetTop = Math.max(0, relY - cRect.height * 0.30);
              if (isLargeJump || Math.abs(targetTop - this.container.scrollTop) > 12) {
                this.container.scrollTo({ top: targetTop, behavior });
              }
            }
          }
        }
      }
    }
  }

  updatePlayhead(playheadMs) {
    if (!this.items.length) return;
    if (
      this.activeIdx >= 0 &&
      this.activeIdx < this.items.length &&
      this.items[this.activeIdx].startMs <= playheadMs + 35 &&
      (this.activeIdx + 1 >= this.items.length || this.items[this.activeIdx + 1].startMs > playheadMs + 35)
    ) {
      return;
    }

    let lo = 0, hi = this.items.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.items[mid].startMs <= playheadMs + 35) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    this.setActiveIndex(ans, true);
  }
}
