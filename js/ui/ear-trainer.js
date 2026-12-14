/**
 * F5: Interactive Concert Ear Trainer UI Module
 * Supports 3 training modes reusing the active 3D instrument's concert samples:
 * - Single Note (Major / Pentatonic)
 * - Interval Recognition (m3 / M3 / P4 / P5 / M6 / P8)
 * - Chord Quality Recognition (Maj / Min / Dom7 / Maj7)
 * Accepts answers via interactive choice buttons OR direct 3D/2D/keyboard/MIDI playing.
 */

import { midiToName } from '../constants.js';

const NOTE_POOLS = {
  major: [
    { id: '0',  midi: 60, pc: 0,  label: '1 Do (C)',  short: 'Do (C)' },
    { id: '2',  midi: 62, pc: 2,  label: '2 Re (D)',  short: 'Re (D)' },
    { id: '4',  midi: 64, pc: 4,  label: '3 Mi (E)',  short: 'Mi (E)' },
    { id: '5',  midi: 65, pc: 5,  label: '4 Fa (F)',  short: 'Fa (F)' },
    { id: '7',  midi: 67, pc: 7,  label: '5 Sol (G)', short: 'Sol (G)' },
    { id: '9',  midi: 69, pc: 9,  label: '6 La (A)',  short: 'La (A)' },
    { id: '11', midi: 71, pc: 11, label: '7 Si (B)',  short: 'Si (B)' }
  ],
  pentatonic: [
    { id: '0', midi: 60, pc: 0, label: '1 宫 (C)', short: '宫 (C)' },
    { id: '2', midi: 62, pc: 2, label: '2 商 (D)', short: '商 (D)' },
    { id: '4', midi: 64, pc: 4, label: '3 角 (E)', short: '角 (E)' },
    { id: '7', midi: 67, pc: 7, label: '5 徵 (G)', short: '徵 (G)' },
    { id: '9', midi: 69, pc: 9, label: '6 羽 (A)', short: '羽 (A)' }
  ]
};

const INTERVAL_POOL = [
  { id: 'm3', semi: 3,  label: '小三度', short: 'm3' },
  { id: 'M3', semi: 4,  label: '大三度', short: 'M3' },
  { id: 'P4', semi: 5,  label: '纯四度', short: 'P4' },
  { id: 'P5', semi: 7,  label: '纯五度', short: 'P5' },
  { id: 'M6', semi: 9,  label: '大六度', short: 'M6' },
  { id: 'P8', semi: 12, label: '纯八度', short: 'P8' }
];

const CHORD_POOL = [
  { id: 'maj',  offsets: [0, 4, 7],     label: '大三和弦', short: 'Maj' },
  { id: 'min',  offsets: [0, 3, 7],     label: '小三和弦', short: 'Min' },
  { id: 'dom7', offsets: [0, 4, 7, 10], label: '属七和弦', short: 'Dom7' },
  { id: 'maj7', offsets: [0, 4, 7, 11], label: '大七和弦', short: 'Maj7' }
];

const INTERVAL_ROOTS = [60, 62, 64, 65, 67];
const CHORD_ROOTS = [57, 60, 62, 65, 67];

function pickRandom(list, excludeId = null) {
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  let item = list[Math.floor(Math.random() * list.length)];
  if (excludeId !== null && item.id === excludeId) {
    item = list[(list.indexOf(item) + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length];
  }
  return item;
}

export class EarTrainerUI {
  constructor({
    detailsEl,
    badgeEl,
    modeSelectEl,
    scaleSelectEl,
    nextBtnEl,
    replayBtnEl,
    streakEl,
    accuracyEl,
    feedbackEl,
    choicesEl,
    playAudioOnly,
    stopAudio,
    onStatus
  } = {}) {
    this.detailsEl = detailsEl;
    this.badgeEl = badgeEl;
    this.modeSelectEl = modeSelectEl;
    this.scaleSelectEl = scaleSelectEl;
    this.nextBtnEl = nextBtnEl;
    this.replayBtnEl = replayBtnEl;
    this.streakEl = streakEl;
    this.accuracyEl = accuracyEl;
    this.feedbackEl = feedbackEl;
    this.choicesEl = choicesEl;
    this.playAudioOnly = playAudioOnly || (() => {});
    this.stopAudio = stopAudio || (() => {});
    this.onStatus = onStatus || (() => {});

    this.mode = 'note';       // 'note' | 'interval' | 'chord'
    this.scale = 'major';     // 'major' | 'pentatonic'
    this.currentQuestion = null;
    this.lastQuestionId = null;

    this.attempts = 0;
    this.correct = 0;
    this.streak = 0;
    this.timers = new Set();

    this._bindEvents();
    this._syncModeControls();
    this._renderChoices();
    this._syncStats();
  }

  _bindEvents() {
    this.modeSelectEl?.addEventListener('change', (e) => {
      this.mode = e.target.value || 'note';
      this.currentQuestion = null;
      this.lastQuestionId = null;
      this._clearTimers();
      this._syncModeControls();
      this._renderChoices();
      if (this.replayBtnEl) this.replayBtnEl.disabled = true;
      if (this.nextBtnEl) { this.nextBtnEl.dataset.ico = 'music'; this.nextBtnEl.textContent = '出题'; }
      this._setFeedback('已切换模式，点击「出题」开始听辨', '');
    });

    this.scaleSelectEl?.addEventListener('change', (e) => {
      this.scale = e.target.value || 'major';
      this.currentQuestion = null;
      this.lastQuestionId = null;
      this._clearTimers();
      this._renderChoices();
      if (this.replayBtnEl) this.replayBtnEl.disabled = true;
      if (this.nextBtnEl) { this.nextBtnEl.dataset.ico = 'music'; this.nextBtnEl.textContent = '出题'; }
      this._setFeedback('已切换音阶范围，点击「出题」开始听辨', '');
    });

    this.nextBtnEl?.addEventListener('click', () => {
      this.nextQuestion();
    });

    this.replayBtnEl?.addEventListener('click', () => {
      this.replayQuestion();
    });
  }

  _clearTimers() {
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.stopAudio();
  }

  stopPlayback() {
    this._clearTimers();
  }

  _schedule(delayMs, fn) {
    const tid = setTimeout(() => {
      this.timers.delete(tid);
      fn();
    }, delayMs);
    this.timers.add(tid);
  }

  _syncModeControls() {
    if (this.scaleSelectEl) {
      this.scaleSelectEl.classList.toggle('hidden', this.mode !== 'note');
    }
  }

  _getCurrentChoices() {
    if (this.mode === 'note') {
      return NOTE_POOLS[this.scale] || NOTE_POOLS.major;
    }
    if (this.mode === 'interval') return INTERVAL_POOL;
    return CHORD_POOL;
  }

  _renderChoices() {
    if (!this.choicesEl) return;
    this.choicesEl.innerHTML = '';
    const choices = this._getCurrentChoices();
    choices.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ear-choice-btn';
      btn.dataset.choiceId = item.id;
      btn.textContent = this.mode === 'note' ? item.label : `${item.label}`;
      btn.title = this.mode === 'note' ? `选择 ${item.label}` : `${item.label} (${item.short})`;
      btn.addEventListener('click', () => this.submitChoice(item.id));
      this.choicesEl.appendChild(btn);
    });
  }

  _clearChoiceHighlights() {
    this.choicesEl?.querySelectorAll('.ear-choice-btn').forEach((btn) => {
      btn.classList.remove('is-correct', 'is-wrong');
    });
  }

  _setFeedback(msg, tone = '') {
    if (!this.feedbackEl) return;
    this.feedbackEl.textContent = msg;
    this.feedbackEl.classList.toggle('is-correct', tone === 'correct');
    this.feedbackEl.classList.toggle('is-wrong', tone === 'wrong');
  }

  _syncStats() {
    const accPct = this.attempts > 0 ? `${Math.round((this.correct / this.attempts) * 100)}%` : '--';
    if (this.streakEl) this.streakEl.textContent = `连击 ${this.streak}`;
    if (this.accuracyEl) this.accuracyEl.textContent = `正确率 ${accPct}`;
    if (this.badgeEl) {
      this.badgeEl.textContent = this.attempts > 0 ? `连击 ${this.streak} · ${accPct}` : '连击 0';
    }
  }

  nextQuestion() {
    this._clearTimers();
    this._clearChoiceHighlights();
    const choices = this._getCurrentChoices();
    const picked = pickRandom(choices, this.lastQuestionId);
    if (!picked) return;
    this.lastQuestionId = picked.id;

    if (this.mode === 'note') {
      this.currentQuestion = {
        mode: 'note',
        answerId: picked.id,
        answerLabel: picked.label,
        midi: picked.midi,
        pc: picked.pc,
        solved: false
      };
      this._setFeedback('请听单音，直接在 3D/2D 乐器演奏或点击下方音名作答', '');
    } else if (this.mode === 'interval') {
      const root = INTERVAL_ROOTS[Math.floor(Math.random() * INTERVAL_ROOTS.length)];
      this.currentQuestion = {
        mode: 'interval',
        answerId: picked.id,
        answerLabel: `${picked.label} (${picked.short})`,
        root,
        upperMidi: root + picked.semi,
        semi: picked.semi,
        solved: false
      };
      this._setFeedback(`根音 ${midiToName(root)} · 请辨别音程或弹奏上方音`, '');
    } else {
      const root = CHORD_ROOTS[Math.floor(Math.random() * CHORD_ROOTS.length)];
      const notes = picked.offsets.map(o => root + o);
      this.currentQuestion = {
        mode: 'chord',
        answerId: picked.id,
        answerLabel: `${picked.label} (${picked.short})`,
        root,
        notes,
        solved: false
      };
      this._setFeedback(`根音 ${midiToName(root)} · 请听辨和弦色彩并选择答案`, '');
    }

    if (this.replayBtnEl) this.replayBtnEl.disabled = false;
    if (this.nextBtnEl) { this.nextBtnEl.dataset.ico = 'music'; this.nextBtnEl.textContent = '换一题'; }
    this.replayQuestion();
  }

  replayQuestion() {
    const q = this.currentQuestion;
    if (!q) return;
    this._clearTimers();
    if (!q.solved) this._clearChoiceHighlights();

    if (q.mode === 'note') {
      this.playAudioOnly(q.midi, 0.86, 860);
    } else if (q.mode === 'interval') {
      this.playAudioOnly(q.root, 0.82, 390);
      this._schedule(430, () => {
        this.playAudioOnly(q.upperMidi, 0.86, 460);
      });
      this._schedule(960, () => {
        this.playAudioOnly(q.root, 0.76, 820);
        this.playAudioOnly(q.upperMidi, 0.82, 820);
      });
    } else if (q.mode === 'chord') {
      q.notes.forEach((m, idx) => {
        this._schedule(idx * 135, () => {
          this.playAudioOnly(m, 0.76 + idx * 0.03, 420);
        });
      });
      this._schedule(q.notes.length * 135 + 260, () => {
        q.notes.forEach((m, idx) => {
          this.playAudioOnly(m, 0.72 + idx * 0.02, 920);
        });
      });
    }
  }

  submitChoice(choiceId) {
    const q = this.currentQuestion;
    if (!q) {
      this._setFeedback('请先点击「出题」播放题目', '');
      return;
    }
    if (q.solved) return;

    this.attempts++;
    const btn = this.choicesEl?.querySelector(`.ear-choice-btn[data-choice-id="${choiceId}"]`);
    if (choiceId === q.answerId) {
      q.solved = true;
      this.correct++;
      this.streak++;
      this._clearChoiceHighlights();
      btn?.classList.add('is-correct');
      if (this.nextBtnEl) { this.nextBtnEl.dataset.ico = 'music'; this.nextBtnEl.textContent = '下一题'; }
      const detail = q.mode === 'note'
        ? `${q.answerLabel}`
        : (q.mode === 'interval' ? `${midiToName(q.root)} → ${midiToName(q.upperMidi)} · ${q.answerLabel}` : `${midiToName(q.root)} ${q.answerLabel}`);
      this._setFeedback(`回答正确 · ${detail}`, 'correct');
      this.onStatus(`听音训练答对：${detail}（连击 ${this.streak}）`);
    } else {
      this.streak = 0;
      btn?.classList.add('is-wrong');
      this._schedule(650, () => btn?.classList.remove('is-wrong'));
      this._setFeedback('差一点，点「重听」再辨别一次或继续作答', 'wrong');
    }
    this._syncStats();
  }

  /**
   * Called whenever the user plays a note on 3D/2D/keyboard/MIDI.
   * Evaluates automatically when the Ear Trainer panel is open and an unsolved question is active.
   */
  handleUserSoundingNote(soundingMidi) {
    if (!this.detailsEl?.open) return false;
    // Do not intercept free playing if the Studio tab is hidden or the drawer is closed!
    if (this.detailsEl.offsetParent === null || this.detailsEl.closest('.drawer-closed, .hidden')) return false;
    const q = this.currentQuestion;
    if (!q || q.solved) return false;

    if (q.mode === 'note') {
      const playedPc = ((soundingMidi % 12) + 12) % 12;
      const matched = (NOTE_POOLS[this.scale] || NOTE_POOLS.major).find(item => item.pc === playedPc);
      if (matched) {
        this.submitChoice(matched.id);
      } else {
        this.attempts++;
        this.streak = 0;
        this._setFeedback(`弹奏了 ${midiToName(soundingMidi)}（调外音），再听一次试试`, 'wrong');
        this._syncStats();
      }
      return true;
    }

    if (q.mode === 'interval') {
      // Allow playing the root note freely as an ear reference without penalizing
      if (soundingMidi === q.root) return false;
      const diff = soundingMidi - q.root;
      if (diff <= 0) return false;
      const matched = INTERVAL_POOL.find(item =>
        diff === item.semi || (item.semi !== 12 && (diff % 12) === item.semi)
      );
      if (matched) {
        this.submitChoice(matched.id);
        return true;
      }
      this._setFeedback(`提示：${midiToName(soundingMidi)} 与根音相差 ${diff} 半音，不在本题选项池内，可再试其他音`, '');
      return false;
    }

    // In chord mode, let users freely audition notes on the instrument while choosing buttons
    return false;
  }

  dispose() {
    this._clearTimers();
  }
}
