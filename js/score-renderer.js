/**
 * Live Sheet Music Renderer — Jianpu (简谱, Default) & Treble Staff (五线谱) SVG
 * Works seamlessly with all 16 built-in pieces AND any user-imported .mid file!
 */

import { MIDI_TO_LABEL, NOTE_NAMES } from './constants.js';

const PC_TO_JIANPU = [
  { num: '1', sharp: false }, // C
  { num: '1', sharp: true  }, // C#
  { num: '2', sharp: false }, // D
  { num: '2', sharp: true  }, // D#
  { num: '3', sharp: false }, // E
  { num: '4', sharp: false }, // F
  { num: '4', sharp: true  }, // F#
  { num: '5', sharp: false }, // G
  { num: '5', sharp: true  }, // G#
  { num: '6', sharp: false }, // A
  { num: '6', sharp: true  }, // A#
  { num: '7', sharp: false }  // B
];

const PC_TO_DIATONIC = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const SVG_NS = 'http://www.w3.org/2000/svg';

function midiToDiatonicStep(midi) {
  const oct = Math.floor(midi / 12) - 1;
  const pc = ((midi % 12) + 12) % 12;
  return oct * 7 + PC_TO_DIATONIC[pc];
}

function getKeyHint(rawMidi) {
  if (MIDI_TO_LABEL[rawMidi]) return MIDI_TO_LABEL[rawMidi];
  if (MIDI_TO_LABEL[rawMidi - 1]) return `⇧${MIDI_TO_LABEL[rawMidi - 1]}`;
  return '';
}

function extractMelodyEvents(spans, bpm = 100, beatsPerBar = 4) {
  if (!spans || !spans.length) return [];
  const beatMs = 60000 / Math.max(40, bpm || 100);
  const barMs = beatMs * Math.max(2, beatsPerBar || 4);

  // Group simultaneous onsets (within 55ms) and extract top melody pitch
  const buckets = [];
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    const last = buckets[buckets.length - 1];
    if (last && s.startMs - last.startMs <= 55) {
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

  // Cap very long dense concert MIDI extractions cleanly so DOM/SVG stays 60fps
  const MAX_ITEMS = 560;
  const list = buckets.length > MAX_ITEMS ? buckets.slice(0, MAX_ITEMS) : buckets;

  return list.map((b, idx) => {
    const nextStart = idx + 1 < list.length ? list[idx + 1].startMs : b.endMs;
    const effectiveDur = Math.min(b.endMs - b.startMs, Math.max(120, nextStart - b.startMs));
    const beats = effectiveDur / beatMs;
    const barIdx = Math.floor((b.startMs + 25) / barMs);
    return {
      idx,
      rawMidi: b.midi,
      startMs: b.startMs,
      endMs: b.endMs,
      beats,
      barIdx
    };
  });
}

export class ScoreRenderer {
  constructor(containerEl, { onNoteClick } = {}) {
    this.container = containerEl;
    this.onNoteClick = onNoteClick || (() => {});

    this.mode = 'jianpu';
    this.transpose = 0;
    this.bpm = 100;
    this.beatsPerBar = 4;
    this.title = '';
    this.keySig = 'C';
    this.spans = [];
    this.items = [];
    this.itemEls = [];
    this.activeIdx = -1;
    this.lastScrollMs = 0;

    this.renderEmpty();
  }

  getTransposedKeyLabel() {
    const idx = ((this.transpose % 12) + 12) % 12;
    return `1=${NOTE_NAMES[idx]}`;
  }

  getMetaText() {
    if (!this.title) return `未载入曲目 · ${this.getTransposedKeyLabel()} ${this.beatsPerBar}/4`;
    return `${this.title} · ${this.getTransposedKeyLabel()} ${this.beatsPerBar}/4`;
  }

  setScore({ spans = [], title = '', bpm = 100, beatsPerBar = 4, keySig = 'C', transpose = 0 } = {}) {
    this.spans = spans;
    this.title = title;
    this.bpm = bpm || 100;
    this.beatsPerBar = beatsPerBar || 4;
    this.keySig = keySig || 'C';
    this.transpose = transpose || 0;
    this.activeIdx = -1;
    this.items = extractMelodyEvents(this.spans, this.bpm, this.beatsPerBar);
    this.render();
  }

  setMode(mode) {
    const next = mode === 'staff' ? 'staff' : 'jianpu';
    if (this.mode === next && this.itemEls.length > 0) return;
    this.mode = next;
    const prevActive = this.activeIdx;
    this.activeIdx = -1;
    this.render();
    if (prevActive >= 0 && prevActive < this.itemEls.length) {
      this.setActiveIndex(prevActive, true);
    }
  }

  setTranspose(transpose) {
    if (this.transpose === transpose) return;
    this.transpose = transpose;
    const prevActive = this.activeIdx;
    this.activeIdx = -1;
    this.render();
    if (prevActive >= 0 && prevActive < this.itemEls.length) {
      this.setActiveIndex(prevActive, false);
    }
  }

  clear() {
    this.spans = [];
    this.items = [];
    this.itemEls = [];
    this.title = '';
    this.activeIdx = -1;
    this.renderEmpty();
  }

  renderEmpty() {
    if (!this.container) return;
    this.itemEls = [];
    this.container.innerHTML = '<div class="score-empty">点击右侧曲库任意曲目，即可同步显示简谱 / 五线谱并跟随高亮</div>';
  }

  render() {
    if (!this.container) return;
    if (!this.items.length) {
      this.renderEmpty();
      return;
    }
    this.container.scrollLeft = 0;
    this.container.scrollTop = 0;
    if (this.mode === 'staff') this.renderStaff();
    else this.renderJianpu();
  }

  renderJianpu() {
    const frag = document.createDocumentFragment();
    const wrap = document.createElement('div');
    wrap.className = 'jp-flow';
    this.itemEls = new Array(this.items.length);

    let currentBar = -1;
    let barEl = null;

    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.barIdx !== currentBar) {
        currentBar = it.barIdx;
        barEl = document.createElement('div');
        barEl.className = 'jp-bar';
        wrap.appendChild(barEl);
      }

      const m = it.rawMidi + this.transpose;
      const pc = ((m % 12) + 12) % 12;
      const jp = PC_TO_JIANPU[pc];
      const octDiff = Math.floor(m / 12) - 5; // C4 (60) => 0

      const noteEl = document.createElement('button');
      noteEl.type = 'button';
      noteEl.className = 'jp-note';
      noteEl.dataset.idx = String(i);
      noteEl.title = `${NOTE_NAMES[pc]}${Math.floor(m / 12) - 1} · 点击跳转/试听`;

      const hiDots = octDiff > 0 ? '•'.repeat(Math.min(2, octDiff)) : '';
      const loDots = octDiff < 0 ? '•'.repeat(Math.min(2, -octDiff)) : '';
      const keyHint = getKeyHint(it.rawMidi);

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
      this.itemEls[i] = noteEl;

      // Sustain dashes for half / dotted-half / whole notes
      const dashes = it.beats >= 3.2 ? 3 : (it.beats >= 2.2 ? 2 : (it.beats >= 1.55 ? 1 : 0));
      for (let d = 0; d < dashes; d++) {
        const dash = document.createElement('span');
        dash.className = 'jp-dash';
        dash.textContent = '-';
        dash.setAttribute('aria-hidden', 'true');
        barEl.appendChild(dash);
      }
    }

    frag.appendChild(wrap);
    this.container.innerHTML = '';
    this.container.appendChild(frag);
  }

  renderStaff() {
    const STEP_X = 32;
    const BAR_PAD = 18;
    const LEFT_MARGIN = 62;
    const SVG_H = 88;
    const LINE_YS = [26, 34, 42, 50, 58]; // F5, D5, B4, G4, E4

    // Precompute x positions and barline x positions
    const xs = new Array(this.items.length);
    const barLines = [];
    let curX = LEFT_MARGIN;
    let prevBar = this.items[0].barIdx;

    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (i > 0 && it.barIdx !== prevBar) {
        barLines.push(curX - STEP_X * 0.35);
        curX += BAR_PAD;
        prevBar = it.barIdx;
      }
      xs[i] = curX;
      curX += STEP_X;
    }
    const totalW = Math.max(360, curX + 26);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'staff-svg');
    svg.setAttribute('width', String(totalW));
    svg.setAttribute('height', String(SVG_H));
    svg.setAttribute('viewBox', `0 0 ${totalW} ${SVG_H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${this.title || '乐谱'} 五线谱`);

    // 5 staff lines
    LINE_YS.forEach(y => {
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', '8');
      line.setAttribute('x2', String(totalW - 8));
      line.setAttribute('y1', String(y));
      line.setAttribute('y2', String(y));
      line.setAttribute('class', 'staff-line');
      svg.appendChild(line);
    });

    // Treble Clef & Time Signature
    const clef = document.createElementNS(SVG_NS, 'text');
    clef.setAttribute('x', '12');
    clef.setAttribute('y', '58');
    clef.setAttribute('class', 'staff-clef');
    clef.textContent = '𝄞';
    svg.appendChild(clef);

    const tsTop = document.createElementNS(SVG_NS, 'text');
    tsTop.setAttribute('x', '38');
    tsTop.setAttribute('y', '39');
    tsTop.setAttribute('class', 'staff-timesig');
    tsTop.textContent = String(this.beatsPerBar);
    svg.appendChild(tsTop);

    const tsBot = document.createElementNS(SVG_NS, 'text');
    tsBot.setAttribute('x', '38');
    tsBot.setAttribute('y', '54');
    tsBot.setAttribute('class', 'staff-timesig');
    tsBot.textContent = '4';
    svg.appendChild(tsBot);

    // Barlines
    barLines.forEach(bx => {
      const bl = document.createElementNS(SVG_NS, 'line');
      bl.setAttribute('x1', String(bx));
      bl.setAttribute('x2', String(bx));
      bl.setAttribute('y1', String(LINE_YS[0]));
      bl.setAttribute('y2', String(LINE_YS[4]));
      bl.setAttribute('class', 'staff-barline');
      svg.appendChild(bl);
    });

    // Notes
    this.itemEls = new Array(this.items.length);
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const m = it.rawMidi + this.transpose;
      const pc = ((m % 12) + 12) % 12;
      const sharp = PC_TO_JIANPU[pc].sharp;
      const step = midiToDiatonicStep(m);
      // Clamp visual y inside SVG bounds cleanly (extreme low/high notes)
      const clampedStep = Math.max(22, Math.min(44, step));
      const cy = 58 - (clampedStep - 30) * 4;
      const cx = xs[i];

      const g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'staff-note');
      g.dataset.idx = String(i);

      const titleEl = document.createElementNS(SVG_NS, 'title');
      titleEl.textContent = `${NOTE_NAMES[pc]}${Math.floor(m / 12) - 1} · 点击跳转/试听`;
      g.appendChild(titleEl);

      // Ledger lines below (C4 = step 28, A3 = 26, ...)
      if (clampedStep <= 28) {
        for (let s = 28; s >= clampedStep; s -= 2) {
          const ly = 58 - (s - 30) * 4;
          const led = document.createElementNS(SVG_NS, 'line');
          led.setAttribute('x1', String(cx - 8));
          led.setAttribute('x2', String(cx + 8));
          led.setAttribute('y1', String(ly));
          led.setAttribute('y2', String(ly));
          led.setAttribute('class', 'staff-ledger');
          g.appendChild(led);
        }
      }
      // Ledger lines above (A5 = step 40, C6 = 42, ...)
      if (clampedStep >= 40) {
        for (let s = 40; s <= clampedStep; s += 2) {
          const ly = 58 - (s - 30) * 4;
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

      const isWhole = it.beats >= 3.2;
      const isHalf = it.beats >= 1.55;

      const head = document.createElementNS(SVG_NS, 'ellipse');
      head.setAttribute('cx', String(cx));
      head.setAttribute('cy', String(cy));
      head.setAttribute('rx', '4.8');
      head.setAttribute('ry', '3.3');
      head.setAttribute('transform', `rotate(-18 ${cx} ${cy})`);
      head.setAttribute('class', isHalf ? 'staff-head hollow' : 'staff-head');
      g.appendChild(head);

      if (!isWhole) {
        const stemDown = clampedStep >= 34; // B4 and above -> stem down
        const sx = stemDown ? cx - 4.3 : cx + 4.3;
        const sy2 = stemDown ? cy + 22 : cy - 22;
        const stem = document.createElementNS(SVG_NS, 'line');
        stem.setAttribute('x1', String(sx));
        stem.setAttribute('x2', String(sx));
        stem.setAttribute('y1', String(cy));
        stem.setAttribute('y2', String(sy2));
        stem.setAttribute('class', 'staff-stem');
        g.appendChild(stem);
      }

      g.addEventListener('click', () => this.onNoteClick(it));
      svg.appendChild(g);
      this.itemEls[i] = g;
    }

    const staffWrap = document.createElement('div');
    staffWrap.className = 'staff-wrap';
    staffWrap.appendChild(svg);
    this.container.innerHTML = '';
    this.container.appendChild(staffWrap);
  }

  setActiveIndex(idx, allowScroll = true) {
    if (idx === this.activeIdx) return;
    if (this.activeIdx >= 0 && this.itemEls[this.activeIdx]) {
      this.itemEls[this.activeIdx].classList.remove('active');
    }
    this.activeIdx = idx;
    if (idx >= 0 && this.itemEls[idx]) {
      const el = this.itemEls[idx];
      el.classList.add('active');
      if (allowScroll && this.container) {
        const now = performance.now();
        if (now - this.lastScrollMs > 120) {
          this.lastScrollMs = now;
          if (this.mode === 'staff') {
            const cRect = this.container.getBoundingClientRect();
            const nRect = el.getBoundingClientRect();
            const relX = nRect.left - cRect.left + this.container.scrollLeft;
            const targetScroll = Math.max(0, relX - cRect.width * 0.35);
            if (Math.abs(targetScroll - this.container.scrollLeft) > 36) {
              this.container.scrollTo({ left: targetScroll, behavior: 'smooth' });
            }
          } else {
            const cRect = this.container.getBoundingClientRect();
            const nRect = el.getBoundingClientRect();
            if (nRect.left < cRect.left + 20 || nRect.right > cRect.right - 20) {
              const relX = nRect.left - cRect.left + this.container.scrollLeft;
              this.container.scrollTo({ left: Math.max(0, relX - cRect.width * 0.32), behavior: 'smooth' });
            }
          }
        }
      }
    }
  }

  updatePlayhead(playheadMs) {
    if (!this.items.length) return;
    // Fast incremental check first
    if (
      this.activeIdx >= 0 &&
      this.activeIdx < this.items.length &&
      this.items[this.activeIdx].startMs <= playheadMs + 35 &&
      (this.activeIdx + 1 >= this.items.length || this.items[this.activeIdx + 1].startMs > playheadMs + 35)
    ) {
      return;
    }

    // Binary search for latest item with startMs <= playheadMs + 35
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
