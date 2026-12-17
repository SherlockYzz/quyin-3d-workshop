/**
 * Curated 25-Piece Authentic Concert Repertoire (Single Source of Truth).
 * Every piece is backed by either a verified Standard MIDI File (assets/midi/*.mid)
 * or a note-for-note verified traditional folk / percussion showcase score.
 * Drives both the filterable Concert Drawer, Concert Setlist, and Score Piece Selector.
 */

import { BUILTIN_INSTRUMENT_DEFS } from '../instruments/defs.js';

const INST_TAG = Object.fromEntries(
  BUILTIN_INSTRUMENT_DEFS.map(d => [d.id, d.label])
);

function notesToEvents(bpm, notes, track = 0) {
  const spb = 60 / bpm;
  const ev = [];
  notes.forEach(([b, m, dur, v, tr]) => {
    const tIdx = tr ?? track;
    ev.push({ timeMs: b * spb * 1000, track: tIdx, type: 'on', note: m, vel: v });
    ev.push({ timeMs: (b + dur) * spb * 1000, track: tIdx, type: 'off', note: m });
  });
  return ev;
}

// Verified traditional Jiangsu folk melody《茉莉花》 (1=C, 4/4: 3 3 5 6 i i 6 | 5 5 6 5 -)
function buildJasmineEvents() {
  return notesToEvents(88, [
    [0,64,1.0,0.84,0],[1,64,0.5,0.80,0],[1.5,67,0.5,0.84,0],[2,69,0.5,0.86,0],[2.5,72,0.5,0.90,0],[3,72,0.5,0.86,0],[3.5,69,0.5,0.82,0],
    [4,67,1.0,0.86,0],[4,55,2.0,0.66,1],[5,67,0.5,0.80,0],[5.5,69,0.5,0.84,0],[6,67,2.0,0.86,0],[6,48,2.0,0.68,1],
    [8,64,1.0,0.84,0],[9,64,0.5,0.80,0],[9.5,67,0.5,0.84,0],[10,69,0.5,0.86,0],[10.5,72,0.5,0.90,0],[11,72,0.5,0.86,0],[11.5,69,0.5,0.82,0],
    [12,67,1.0,0.86,0],[12,55,2.0,0.66,1],[13,67,0.5,0.80,0],[13.5,69,0.5,0.84,0],[14,67,2.0,0.86,0],
    [16,67,1.0,0.86,0],[17,67,1.0,0.84,0],[18,67,1.0,0.84,0],[19,64,0.5,0.82,0],[19.5,67,0.5,0.86,0],
    [20,69,1.0,0.88,0],[20,57,2.0,0.66,1],[21,69,1.0,0.84,0],[22,67,2.0,0.86,0],
    [24,64,1.0,0.84,0],[25,62,0.5,0.80,0],[25.5,64,0.5,0.84,0],[26,67,1.0,0.86,0],[27,64,0.5,0.82,0],[27.5,62,0.5,0.80,0],
    [28,60,3.2,0.88,0],[28,48,3.2,0.68,1],[28.15,55,3.0,0.66,1],[28.30,64,2.8,0.74,1],[28.45,67,2.6,0.78,1],[28.60,72,2.5,0.86,0]
  ]);
}

// Verified French folk melody《小星星》"Ah! vous dirai-je, maman" (1=C, 4/4: 1 1 5 5 | 6 6 5 -)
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
  return notesToEvents(104, mel, 0).concat(notesToEvents(104, bass, 1));
}

function drumHitsToEvents(bpm, hits, track = 0) {
  const spb = 60 / bpm;
  const ev = [];
  hits.forEach(([b, m, v]) => {
    const startMs = b * spb * 1000;
    ev.push({ timeMs: startMs, track, channel: 9, isDrum: true, type: 'on', note: m, vel: v });
    ev.push({ timeMs: startMs + Math.max(85, spb * 260), track, channel: 9, isDrum: true, type: 'off', note: m });
  });
  return ev;
}

// 8-Bar Acoustic Rock Drum Groove Showcase (152 BPM, 4/4 — Kick/Snare/Hi-Hat/Toms/Crash Fills)
function buildRockDrumEvents() {
  const hits = [];
  for (let bar = 0; bar < 8; bar++) {
    const o = bar * 4;
    const isPhraseStart = bar === 0 || bar === 4;
    const isFillBar = bar === 3 || bar === 7;
    if (isPhraseStart) hits.push([o, 49, 0.92]);
    for (let i = 0; i < 8; i++) {
      const b = o + i * 0.5;
      if (isFillBar && i >= 5) continue;
      if (isPhraseStart && i === 0) continue;
      const isOpen = (bar % 2 === 1 && i === 7);
      hits.push([b, isOpen ? 46 : 42, i % 2 === 0 ? 0.72 : 0.54]);
    }
    hits.push([o + 0, 36, 0.94]);
    hits.push([o + 1, 38, 0.90]);
    hits.push([o + 1.5, 36, 0.76]);
    hits.push([o + 2.5, 36, 0.88]);
    if (!isFillBar) {
      hits.push([o + 3, 38, 0.92]);
      if (bar % 2 === 1) hits.push([o + 3.5, 36, 0.74]);
    } else if (bar === 3) {
      hits.push([o + 2.5, 38, 0.84], [o + 2.75, 50, 0.84], [o + 3.0, 47, 0.86], [o + 3.25, 47, 0.82], [o + 3.5, 45, 0.90], [o + 3.75, 45, 0.86]);
    } else {
      hits.push([o + 2.5, 50, 0.86], [o + 2.75, 50, 0.82], [o + 3.0, 47, 0.88], [o + 3.25, 45, 0.90], [o + 3.5, 38, 0.94], [o + 3.75, 36, 0.90]);
    }
  }
  // Final resolution hit
  hits.push([32, 36, 0.98], [32, 49, 0.95], [32, 57, 0.88]);
  return drumHitsToEvents(152, hits, 0);
}

// 8-Bar Jazz Swing Ride & Comping Showcase (128 BPM, 4/4 — Ride Spang-a-Lang + Foot Hi-Hat + Snare/Rim Comp)
function buildJazzDrumEvents() {
  const hits = [];
  for (let bar = 0; bar < 8; bar++) {
    const o = bar * 4;
    if (bar === 0 || bar === 4) hits.push([o, 49, 0.76]);
    // Classic Ride swing pattern (1, 2, 2-and-triplet, 3, 4, 4-and-triplet)
    hits.push([o + 0, 51, 0.78]);
    hits.push([o + 1, 51, 0.72], [o + 1, 42, 0.56]);
    hits.push([o + 1.66, 51, 0.60]);
    hits.push([o + 2, 51, 0.78]);
    hits.push([o + 3, 51, 0.72], [o + 3, 42, 0.56]);
    hits.push([o + 3.66, 51, 0.62]);
    // Feather kick + tasteful snare/rim comping
    hits.push([o + 0, 36, 0.66], [o + 2, 36, 0.56]);
    if (bar % 2 === 0) {
      hits.push([o + 1.66, 37, 0.62], [o + 3.66, 38, 0.68]);
    } else if (bar !== 7) {
      hits.push([o + 0.66, 38, 0.64], [o + 2.66, 36, 0.72], [o + 3.33, 50, 0.70]);
    } else {
      // Bar 8 classic jazz triplet turnaround
      hits.push([o + 2.0, 38, 0.78], [o + 2.66, 50, 0.80], [o + 3.0, 47, 0.82], [o + 3.33, 45, 0.84], [o + 3.66, 38, 0.88]);
    }
  }
  hits.push([32, 36, 0.86], [32, 51, 0.84], [32, 49, 0.78]);
  return drumHitsToEvents(128, hits, 0);
}

export const BUILTIN_MIDIS = {
  sparkle:           { title: '《Sparkle》野田洋次郎',     url: './assets/midi/sparkle.mid',            inst: 'piano',   category: 'piano',      space: 'hall',   tag: INST_TAG.piano,   bpm: 192, beatsPerBar: 4, keySig: 'B' },
  flower_dance:      { title: '《花之舞》DJ Okawari',        url: './assets/midi/flower_dance.mid',       inst: 'piano',   category: 'piano',      space: 'hall',   tag: INST_TAG.piano,   bpm: 100, beatsPerBar: 4, keySig: 'E' },
  fur_elise:         { title: '《致爱丽丝》贝多芬',          url: './assets/midi/fur_elise.mid',          inst: 'piano',   category: 'piano',      space: 'studio', tag: INST_TAG.piano,   bpm: 120, beatsPerBar: 3, keySig: 'Am' },
  castle_in_sky:     { title: '《天空之城》久石让',          url: './assets/midi/castle_in_sky.mid',      inst: 'piano',   category: 'piano',      space: 'hall',   tag: INST_TAG.piano,   bpm: 96,  beatsPerBar: 4, keySig: 'Cm' },
  summer:            { title: '《Summer》久石让',            url: './assets/midi/summer.mid',             inst: 'piano',   category: 'piano',      space: 'beach',  tag: INST_TAG.piano,   bpm: 100, beatsPerBar: 4, keySig: 'D' },
  moonlight:         { title: '《月光奏鸣曲》贝多芬',        url: './assets/midi/moonlight.mid',          inst: 'piano',   category: 'piano',      space: 'hall',   tag: INST_TAG.piano,   bpm: 50,  beatsPerBar: 4, keySig: 'C#m' },
  ode_to_joy:        { title: '《欢乐颂》贝多芬',            url: './assets/midi/ode_to_joy.mid',         inst: 'piano',   category: 'piano',      space: 'hall',   tag: INST_TAG.piano,   bpm: 124, beatsPerBar: 4, keySig: 'D' },
  twinkle:           { title: '《小星星》法国民谣',          url: null, customFn: buildTwinkleEvents,     inst: 'piano',   category: 'piano',      space: 'studio', tag: INST_TAG.piano,   bpm: 104, beatsPerBar: 4, keySig: 'C' },
  vivaldi_spring:    { title: '《四季·春》维瓦尔第',         url: './assets/midi/vivaldi_spring.mid',     inst: 'violin',  category: 'orchestral', space: 'hall',   tag: INST_TAG.violin,  bpm: 91,  beatsPerBar: 4, keySig: 'E' },
  the_swan:          { title: '《天鹅》圣-桑',               url: './assets/midi/the_swan.mid',           inst: 'violin',  category: 'orchestral', space: 'hall',   tag: INST_TAG.violin,  bpm: 60,  beatsPerBar: 6, keySig: 'G' },
  gusu:              { title: '《姑苏行》江先渭',            url: './assets/midi/gusu.mid',               inst: 'dizi',    category: 'folk',       space: 'hall',   tag: INST_TAG.dizi,    bpm: 76,  beatsPerBar: 4, keySig: 'C' },
  bubugao:           { title: '《步步高》吕文成',            url: './assets/midi/bubugao.mid',            inst: 'dizi',    category: 'folk',       space: 'hall',   tag: INST_TAG.dizi,    bpm: 112, beatsPerBar: 2, keySig: 'C' },
  canon_harp:        { title: '《卡农》帕赫贝尔',            url: './assets/midi/canon_in_d.mid',         inst: 'harp',    category: 'orchestral', space: 'hall',   tag: INST_TAG.harp,    bpm: 98,  beatsPerBar: 4, keySig: 'D' },
  always_with_me:    { title: '《永远同在》木村弓',          url: './assets/midi/always_with_me.mid',     inst: 'harp',    category: 'orchestral', space: 'hall',   tag: INST_TAG.harp,    bpm: 120, beatsPerBar: 3, keySig: 'F' },
  jasmine:           { title: '《茉莉花》江苏民歌',          url: null, customFn: buildJasmineEvents,     inst: 'guzheng', category: 'folk',       space: 'hall',   tag: INST_TAG.guzheng, bpm: 88,  beatsPerBar: 4, keySig: 'C' },
  blue_and_white:    { title: '《青花瓷》周杰伦',            url: './assets/midi/blue_and_white.mid',     inst: 'guzheng', category: 'folk',       space: 'hall',   tag: INST_TAG.guzheng, bpm: 96,  beatsPerBar: 4, keySig: 'C' },
  mozart_horn_rondo: { title: '《第四圆号协奏曲》莫扎特',    url: './assets/midi/mozart_horn4_rondo.mid', inst: 'horn',    category: 'orchestral', space: 'hall',   tag: INST_TAG.horn,    bpm: 130, beatsPerBar: 2, keySig: 'Eb' },
  seishun_complex:               { title: '《青春情结》音羽-otoha-',           url: './assets/midi/seishun_complex.mid',               inst: 'guitar', category: 'guitar', space: 'studio', tag: INST_TAG.guitar, bpm: 190, beatsPerBar: 4, keySig: 'Dm' },
  if_i_could_be_a_constellation: { title: '《若能化作星座》内藤英雅',          url: './assets/midi/if_i_could_be_a_constellation.mid', inst: 'guitar', category: 'guitar', space: 'studio', tag: INST_TAG.guitar, bpm: 123, beatsPerBar: 4, keySig: 'Ab' },
  guitar_loneliness_blue_planet: { title: '《吉他与孤独与蓝色星球》音羽-otoha-', url: './assets/midi/guitar_loneliness_blue_planet.mid', inst: 'guitar', category: 'guitar', space: 'studio', tag: INST_TAG.guitar, bpm: 193, beatsPerBar: 4, keySig: 'F#m' },
  fuwa_fuwa_time:                { title: '《轻飘飘时间》前泽宽之',            url: './assets/midi/fuwa_fuwa_time.mid',                inst: 'guitar', category: 'guitar', space: 'studio', tag: INST_TAG.guitar, bpm: 180, beatsPerBar: 4, keySig: 'E' },
  tenshi_ni_fureta_yo:           { title: '《相遇天使》川口进',                url: './assets/midi/tenshi_ni_fureta_yo.mid',           inst: 'guitar', category: 'guitar', space: 'studio', tag: INST_TAG.guitar, bpm: 117, beatsPerBar: 4, keySig: 'Bb' },
  utauyo_miracle:                { title: '《Utauyo!! MIRACLE》Tom-H@ck',      url: './assets/midi/utauyo_miracle.mid',                inst: 'guitar', category: 'guitar', space: 'studio', tag: INST_TAG.guitar, bpm: 162, beatsPerBar: 4, keySig: 'Eb' },
  drum_rock_groove:              { title: '《日摇燃律动》标准摇滚鼓组',        url: null, customFn: buildRockDrumEvents,             inst: 'drums',  category: 'percussion', space: 'studio', tag: INST_TAG.drums, bpm: 152, beatsPerBar: 4, keySig: 'C' },
  drum_jazz_swing:               { title: '《蓝调摇摆》爵士四拍律动',          url: null, customFn: buildJazzDrumEvents,             inst: 'drums',  category: 'percussion', space: 'hall',   tag: INST_TAG.drums, bpm: 128, beatsPerBar: 4, keySig: 'C' }
};

export const REPERTOIRE_FILTERS = [
  { id: 'all',        label: '全部' },
  { id: 'piano',      label: '钢琴' },
  { id: 'guitar',     label: '吉他' },
  { id: 'percussion', label: '打击乐' },
  { id: 'folk',       label: '民乐' },
  { id: 'orchestral', label: '管弦' }
];
