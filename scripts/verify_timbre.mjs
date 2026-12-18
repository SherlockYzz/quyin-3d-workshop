import assert from 'node:assert/strict';
import { ConcertAudioEngine } from '../js/audio/audio-engine.js';
import { listInstruments } from '../js/instruments/registry.js';

// A PCM fixture with two distinct channels exercises decode-time processing
// without a sound device, network, browser, or additional npm packages.
function createBuffer(count, length, sampleRate) {
  const channels = Array.from({ length: count }, () => new Float32Array(length));
  return {
    length, sampleRate, numberOfChannels: count, duration: length/sampleRate,
    getChannelData: i => channels[i]
  };
}

export function verifyTimbre() {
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
