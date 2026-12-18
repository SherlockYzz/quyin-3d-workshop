import assert from 'node:assert/strict';
import { ConcertAudioEngine } from '../js/audio/audio-engine.js';
import { listInstruments } from '../js/instruments/registry.js';
import { SAMPLE_CALIBRATION } from '../js/constants.js';
import { MidiPlaybackClock } from '../js/midi/playback-clock.js';
import { touchVelocity } from '../js/ui/keyboard-dock.js';

// A PCM fixture with two distinct channels exercises decode-time processing
// without a sound device, network, browser, or additional npm packages.
function createBuffer(count, length, sampleRate) {
  const channels = Array.from({ length: count }, () => new Float32Array(length));
  return {
    length, sampleRate, numberOfChannels: count, duration: length/sampleRate,
    getChannelData: i => channels[i]
  };
}

function verifyCalibration() {
  for (const { id, samples } of listInstruments()) {
    if (id === 'drums') continue;
    const banks = id === 'piano' ? [id, 'piano/pp', 'piano/ff']
      : id === 'guitar' ? [id, 'guitar/pp'] : [id];
    for (const bank of banks) {
      const c = SAMPLE_CALIBRATION[bank];
      assert.deepEqual(c.cents.map((_, i) => c.first + 3*i), samples.all, bank);
      assert(c.cents.every(n => Number.isFinite(n) && Math.abs(n) < 110), bank);
      assert.equal(c.trimDb.length, c.cents.length);
      assert(c.trimDb.every(n => n >= -2.5 && n <= 1.8), bank);
      if (['violin', 'dizi', 'horn'].includes(id)) {
        assert.equal(c.slurMs.length, c.cents.length);
        assert(c.slurMs.every(n => n >= 60 && n <= 300), bank);
      }
      if (id !== 'piano') continue;
      assert.equal(c.skipMs.length, c.cents.length);
      assert(c.skipMs.every(n => n >= 0 && n <= 16), bank);
    }
  }
}

function verifyArticulation() {
  const e = new ConcertAudioEngine();
  const key = { getBoundingClientRect: () => ({ top: 10, height: 100 }) };
  const vel = y => touchVelocity({ clientY: y }, key);
  assert(vel(18) < .38 && vel(60) > .48 && vel(60) < .76 && vel(105) > .76);
  assert(touchVelocity({ clientY: 15 }, key, true) < touchVelocity({ clientY: 90 }, key, true));
  assert(touchVelocity({ pointerType: 'pen', pressure: .2 }, key) < .38);
  for (const { id, acoustics: ac } of listInstruments()) {
    if (!ac.slur) continue;
    const prev = { inst: id, midi: 60, vel: .6, trackKey: 'a', isLayer: false,
      startTime: .1, releaseTime: .3, released: true };
    e.activeVoices = [prev];
    const connected = (note, when, vel = .6, track = 'a') =>
      e._connectedVoice(id, note, when, vel, false, track, ac);
    assert.equal(connected(62, .31), prev, id);
    assert.equal(connected(62, .37), null, 'detached');
    assert.equal(connected(60, .31), null, 'repeated');
    assert.equal(connected(72, .31), null, 'leap');
    assert.equal(connected(62, .31, .95), null, 'accent');
    assert.equal(connected(62, .31, .6, 'b'), null, 'different performer');
    prev.released = false;
    assert.equal(connected(62, .31), id === 'violin' ? null : prev);
    assert.equal(e._computeVoicePan(id, 48, ac), e._computeVoicePan(id, 84, ac));
  }
  const pad = { inst: 'drums', midi: 38, isLayer: false, trackKey: null, startTime: 0, strike: 1 };
  e.activeVoices = [pad];
  assert.equal(e._strikeIndex('drums', 38, .1, false, null), 2);
  assert.equal(e._strikeIndex('drums', 42, .1, false, null), 0);
  assert.equal(e._strikeIndex('drums', 38, 1, false, null), 0);
  e.currentInst = 'violin';
  const levels = [];
  e.heldNotes.set('violin:60', { voices: [{ setExpression: v => levels.push(v) }] });
  e.heldNotes.set('violin:ta:60', { voices: [{ setExpression: () => assert.fail('changed backing track') }] });
  e.setNoteExpression(60, .32);
  e.heldNotes.get('violin:60').keyReleased = true;
  e.setNoteExpression(60, .88);
  assert.deepEqual(levels, [.32]);
}

function verifyPedals() {
  const e = new ConcertAudioEngine();
  e.audioCtx = { state: 'running', currentTime: 0 };
  e._requestPianoSample = () => {};
  e.pianoMechBank.set('key_mid', 'key').set('key_high', 'high');
  e.pianoExtraBanks.rel.set(60, 'strings');
  const hits = [];
  e._playOneShotBuffer = (buf, gain, rate, pan, t) => hits.push([buf, t]);
  e.createVoiceForInst = (inst, midi, vel) => ({
    inst, midi, vel, startTime: 0, isNaturalRing: midi >= 90, stop() {}
  });
  e.setSustain(true);
  const entry = e._startVoices(60, .76);
  assert.equal(entry.voices[0].vel, .76);
  e.releaseNote(60, { when: .1 });
  assert.deepEqual(hits, [['key', .1]]);
  e.setSustain(false, .4);
  assert.deepEqual(hits.pop(), ['strings', .4]);
  assert.equal(e.heldNotes.size, 0);
  e._startVoices(60, .38);
  e.setSostenuto(true);
  e.releaseNote(60, { when: .5 });
  e.audioCtx.currentTime = .7;
  e.setSostenuto(false);
  assert.deepEqual(hits.slice(-2), [['key', .5], ['strings', .7]]);
  e._startVoices(93, .82);
  e.releaseNote(93, { when: .9 });
  assert.deepEqual(hits.at(-1), ['high', .9]);
  assert.equal(hits.length, 4);
}

function verifyWarmup() {
  const e = new ConcertAudioEngine();
  e.audioCtx = { state: 'running' };
  e.isMobile = true;
  e.pianoDecoders = 1; // Occupy the sole mobile decoder to inspect pending jobs.
  const clock = new MidiPlaybackClock(e);
  clock.events = [0, 1, 2, 3].map(i => ({ type: 'on', trackIndex: i, note: 60, timeMs: i*100, vel: .95 }));
  clock.trackConfigs.set(0, { muted: true });
  clock.trackConfigs.set(1, { instrument: 'violin' });
  e.setTranspose(3);
  e.setUnaCorda(true);
  clock._warmPianoAhead(150);
  assert.equal(e.pianoQueue.size, 0);
  clock._warmPianoAhead(450);
  assert.deepEqual([...e.pianoQueue.keys()], ['piano/63']);
  e._requestPianoSample('mf', 63, true);
  assert.equal(e.pianoQueue.get('piano/63').urgent, true);
  e.warmPianoAttack(69, .2);
  e.warmPianoAttack(72, .2);
  assert.equal(e.pianoQueue.size, 2);
  const pcm = { length: 1024 * 1024, numberOfChannels: 2 };
  for (let i = 0; i < 5; i++) {
    e.pianoExtraBanks.ff.set(i, pcm);
    e._cachePianoSample('piano/ff/' + i, e.pianoExtraBanks.ff, i, pcm);
  }
  assert.equal(e.pianoCacheBytes, 32 * 1024 * 1024);
  assert(!e.pianoExtraBanks.ff.has(0));
}

export function verifyTimbre() {
  verifyArticulation();
  verifyCalibration();
  verifyPedals();
  verifyWarmup();
  const engine = new ConcertAudioEngine();
  engine.sampleBanks.drums.set(36, {});
  assert.equal(engine.getNearestSample('drums', 38), null);
  assert.equal(engine.getNearestSample('drums', 36).midi, 36);
  engine.sampleBanks.piano.set(63, {}).set(57, {});
  engine.pianoExtraBanks.pp.set(60, {});
  engine.pianoExtraBanks.ff.set(60, {});
  assert.equal(engine.getNearestSample('piano', 60, .65).midi, 57);
  assert.equal(engine.getNearestSample('piano', 60, .2).layer, 'pp');
  assert.equal(engine.getNearestSample('piano', 60, .9).layer, 'ff');
  assert.equal(engine.getNearestSample('piano', 64, .9).layer, 'mf');

  for (const sampleRate of [44100, 48000]) {
    engine.audioCtx = { createBuffer, sampleRate };
    for (const { id, acoustics } of listInstruments()) {
      const { velLowpass: tone, sustainLoop } = acoustics;
      assert(tone.settleMs > 0 && tone.minFreq < tone.maxFreq && Number.isFinite(tone.attackOctaves), id);
      if (!['horn', 'dizi', 'violin'].includes(id)) continue;
      const pcm = createBuffer(2, 2*sampleRate, sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = pcm.getChannelData(ch);
        for (let i = 0; i < data.length; i++) data[i] = .3*Math.sin(i*.057 + ch*.5);
      }
      const loop = engine.getSeamlessLoopBuffer(pcm, sustainLoop);
      assert(loop && loop.loopStart > 0 && loop.loopStart < loop.loopEnd, id);
      assert.equal(loop.loopEnd, loop.buffer.duration);
      assert.equal(engine.getSeamlessLoopBuffer(loop.buffer, sustainLoop), loop);
      for (let ch = 0; ch < 2; ch++) {
        const result = loop.buffer.getChannelData(ch);
        assert(result.every(Number.isFinite));
        const beforeStart = Math.round(loop.loopStart*sampleRate) - 1;
        assert(Math.abs(result.at(-1) - result[beforeStart]) < 1e-6, id + ' loop seam');
      }
    }
  }
}
