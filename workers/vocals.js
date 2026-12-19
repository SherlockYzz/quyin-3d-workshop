// Dedicated worker so even single-threaded WASM never blocks playback or cancel.
import * as ort from '../vendor/vocals/ort.webgpu.bundle.min.mjs';
import { PffftSTFT } from '../vendor/vocals/pffft.mjs';

const assets = new URL('../vendor/vocals/', import.meta.url);
ort.env.wasm.wasmPaths = assets.href;
ort.env.wasm.numThreads = 1;
const length = 255 * 1024, guard = 8192, fade = 24576;
const stride = length - 2 * guard - fade;

// Use the two inverse FFT channels for independent mono stems. Keep the
// attenuation curves in sync with _separate_voice in local_transcriber.py.
function maskStems(mix, prediction) {
  const n = prediction.length / 4;
  for (let i = 0; i < n; i++) {
    const vr = .5045 * (prediction[i] + prediction[i+2*n]);
    const vi = .5045 * (prediction[i+n] + prediction[i+3*n]);
    const br = .5 * (mix[i] + mix[i+2*n]) - vr;
    const bi = .5 * (mix[i+n] + mix[i+3*n]) - vi;
    const v = vr*vr + vi*vi, b = br*br + bi*bi;
    const shared = Math.max(0,vr*br+vi*bi)/Math.sqrt(v*b + 1e-12);
    const vocal = 1 - .8*shared*.04*b/(v + .04*b + 1e-12);
    const backing = 1 - .8*shared*.04*v/(b + .04*v + 1e-12);
    prediction[i] = vr * vocal;
    prediction[i+n] = vi * vocal;
    prediction[i+2*n] = br * backing;
    prediction[i+3*n] = bi * backing;
  }
}

// Match _quiet_vocal_bleed. Smooth frame gains, then interpolate per
// sample so a breath or a quiet consonant does not switch the stem off.
function quietVocalBleed(voice, left, right) {
  const hop = 882;
  const ratio = new Float32Array(Math.ceil(voice.length/hop));
  for (let k=0; k<ratio.length; k++) {
    let vocal=0, mix=0;
    for (let i=k*hop; i<Math.min(voice.length,(k+1)*hop); i++) {
      vocal += voice[i]**2;
      mix += ((left[i]+right[i])*.5)**2;
    }
    ratio[k] = Math.sqrt(vocal/Math.max(mix,1e-10));
  }
  const gain = ratio.map((_,i)=>{
    const nearby = Math.max(...ratio.subarray(Math.max(0,i-5),i+6));
    return .08 + .92*Math.max(0,Math.min(1,(nearby-.015)/.075));
  });
  const smooth = gain.map((_,i)=>{
    let sum=0;
    for (let j=i-2; j<=i+2; j++) sum+=gain[Math.min(gain.length-1,Math.max(0,j))];
    return sum/5;
  });
  for (let i=0; i<voice.length; i++) {
    const f = Math.max(0,i/hop-.5), k = Math.floor(f);
    voice[i] *= smooth[k]+(f-k)*((smooth[k+1]??smooth[k])-smooth[k]);
  }
}

async function separate(left, right, cleanStems) {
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
  const backing = cleanStems ? new Float32Array(left.length) : null;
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
    if (cleanStems) maskStems(input.data, outputs.output.data);
    const samples = fft.inverse(outputs.output.data, 1);
    input.dispose();
    outputs.output.dispose();
    for (let i = 0; i < count; i++) {
      const weight = start && i < fade ? i/fade : !last && count-i <= fade ? (count-i)/fade : 1;
      if (cleanStems) {
        voice[start+i] += samples[guard+i] * weight / gain;
        backing[start+i] += samples[length+guard+i] * weight / gain;
      } else {
        voice[start+i] += (samples[guard+i]+samples[length+guard+i]) * (.5 * 1.009 / gain) * weight;
      }
    }
    self.postMessage({ fraction: (start+count)/left.length, cpu: !gpu });
    if (last) break;
  }
  await session.release();
  if (cleanStems) quietVocalBleed(voice, left, right);
  return {voice, backing};
}

self.onmessage = async ({ data }) => {
  try {
    const {voice, backing} = await separate(data.left, data.right || data.left, data.cleanStems);
    self.postMessage({ voice, backing }, backing ? [voice.buffer, backing.buffer] : [voice.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error.message || error) });
  }
};
