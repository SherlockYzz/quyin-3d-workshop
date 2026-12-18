// Dedicated worker so even single-threaded WASM never blocks playback or cancel.
import * as ort from '../vendor/vocals/ort.webgpu.bundle.min.mjs';
import { PffftSTFT } from '../vendor/vocals/pffft.mjs';

const assets = new URL('../vendor/vocals/', import.meta.url);
ort.env.wasm.wasmPaths = assets.href;
ort.env.wasm.numThreads = 1;
const length = 255 * 1024, guard = 8192, fade = 24576;
const stride = length - 2 * guard - fade;

async function separate(left, right) {
  const fft = new PffftSTFT(7680, 1024, 3072);
  await fft.init();
  const response = await fetch(new URL('Kim_Vocal_2.onnx', assets));
  if (!response.ok) throw new Error('无法加载人声模型，请联网重试。');
  const weights = new Uint8Array(await response.arrayBuffer());
  const load = executionProviders => ort.InferenceSession.create(weights, { executionProviders });
  let session;
  let gpu = !!navigator.gpu;
  if (gpu) {
    try { session = await load(['webgpu', 'wasm']); }
    catch { gpu = false; }
  }
  if (!session) {
    self.postMessage({ fraction: 0, cpu: true });
    session = await load(['wasm']);
  }
  const voice = new Float32Array(left.length);
  const stereo = new Float32Array(2 * length);
  let peak = 1e-5;
  for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  const gain = .95 / peak;
  for (let start = 0; start < left.length; start += stride) {
    const count = Math.min(left.length - start, length - 2 * guard);
    const last = start + count === left.length;
    stereo.fill(0);
    for (let i = Math.max(0, start-guard); i < Math.min(left.length, start+length-guard); i++) {
      const j = i - start + guard;
      stereo[j] = left[i] * gain;
      stereo[length+j] = right[i] * gain;
    }
    const input = new ort.Tensor('float32', fft.forward(stereo, 1, length), [1,4,3072,256]);
    let outputs;
    try {
      outputs = await session.run({ input });
    } catch (error) {
      if (!gpu) throw error;
      await session.release();
      gpu = false;
      self.postMessage({ fraction: start/left.length, cpu: true });
      session = await load(['wasm']);
      outputs = await session.run({ input });
    }
    const samples = fft.inverse(outputs.output.data, 1);
    input.dispose();
    outputs.output.dispose();
    for (let i = 0; i < count; i++) {
      const weight = start && i < fade ? i/fade : !last && count-i <= fade ? (count-i)/fade : 1;
      voice[start+i] += (samples[guard+i]+samples[length+guard+i]) * (.5 * 1.009 / gain) * weight;
    }
    self.postMessage({ fraction: (start+count)/left.length, cpu: !gpu });
    if (last) break;
  }
  await session.release();
  return voice;
}

self.onmessage = async ({ data }) => {
  try {
    const voice = await separate(data.left, data.right || data.left);
    self.postMessage({ voice }, [voice.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error.message || error) });
  }
};
