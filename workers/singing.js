// OpenVPI GAME 1.0.3 small. Run after the separator worker exits so the
// two sets of weights and their temporary buffers never share a WASM heap.
import * as ort from '../vendor/vocals/ort.webgpu.bundle.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/vocals/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
const rate = 44100, hop = 441, core = 1200, context = 100;
const scalar = value => new ort.Tensor('float32', Float32Array.of(value), []);
const vector = value => new ort.Tensor('float32', Float32Array.of(value), [1]);

async function transcribe(voice) {
  const load = name => ort.InferenceSession.create(
    new URL('../vendor/game/' + name + '.onnx', import.meta.url).href,
    { executionProviders: ['wasm'] });
  const encoder = await load('encoder'), segmenter = await load('segmenter');
  const lengths = await load('bd2dur'), estimator = await load('estimator');
  const language = new ort.Tensor('int64', BigInt64Array.of(0n), [1]);
  const radius = new ort.Tensor('int64', BigInt64Array.of(2n), []);
  const threshold = scalar(.2);
  const notes = [];
  const frames=Math.ceil(voice.length/hop);
  let peak=0, active=0;
  const power=new Float32Array(frames);
  for (let i=0; i<voice.length; i++) {
    peak=Math.max(peak,Math.abs(voice[i]));
    power[Math.floor(i/hop)]+=voice[i]**2;
  }
  for (const p of power) if (p>hop*(peak*.035)**2) active++;
  // Prefer a quiet 100 ms between phrases. The extra second either side
  // is context only, so overlapping windows cannot duplicate a syllable.
  for (let start=0, end; start<frames; start=end) {
    const left = Math.max(0,start-context);
    end = frames;
    if (frames-start>core+context) {
      let best=Infinity;
      for (let i=start+core;i>=start+core-200;i--) {
        let energy=0;
        for (let j=i-5;j<i+5;j++) energy+=power[j];
        if (energy<best) {best=energy; end=i;}
      }
    }
    const clip = voice.subarray(left*hop,(end+context)*hop);
    if (!clip.some(v=>Math.abs(v)>.0001)) continue;
    const waveform = new ort.Tensor('float32', clip, [1,clip.length]);
    const {x_seg,x_est,maskT} = await encoder.run({waveform,duration:vector(clip.length/rate)});
    const blank = new ort.Tensor('bool', new Uint8Array(maskT.size), maskT.dims);
    let boundaries = blank;
    for (let i=0; i<4; i++) {
      const prev = boundaries;
      ({boundaries} = await segmenter.run({ x_seg, language, known_boundaries:blank,
        prev_boundaries:prev, t:vector(i/4), maskT, threshold, radius }));
      if (prev!==blank) prev.dispose();
    }
    const {durations,maskN} = await lengths.run({boundaries,maskT});
    const {presence,scores} = await estimator.run({x_est,boundaries,maskT,maskN,threshold});
    let pos=left;
    for (let i=0; i<durations.size; i++) {
      const a=pos, b=pos+=Math.round(durations.data[i]*100);
      if (!presence.data[i] || b<=start || a>=end) continue;
      notes.push([Math.max(start,a), Math.min(end,b), scores.data[i], a<start, b>end]);
    }
    for (const tensor of [waveform,x_seg,x_est,maskT,blank,boundaries,durations,maskN,presence,scores]) tensor.dispose();
    self.postMessage({fraction:Math.min(1,end*hop/voice.length)});
  }
  const line=[];
  let covered=0;
  for (const [a,b,pitch,continued,tail] of notes) {
    const midi=Math.round(pitch), startMs=a*10, endMs=Math.min(b*10,Math.round(voice.length*1000/rate));
    if (!(midi>=32 && midi<=95) || (!continued && !tail && b-a<6)) continue;
    let sum=0;
    for (let j=a; j<b; j++) sum+=power[j];
    const rms=Math.sqrt(sum/((b-a)*hop))/peak;
    if (!(rms>.014)) continue;
    const prev=line.at(-1);
    if (prev && prev.midi===midi && prev.endMs===startMs &&
        (continued || b-a<9 || prev.endMs-prev.startMs<90)) {
      prev.endMs=endMs;
    } else {
      line.push({midi,startMs,endMs,vel:Math.min(.91,.43+.68*Math.sqrt(rms))});
    }
    covered+=b-a;
  }
  // If the singing model misses most of the active stem, try Basic Pitch.
  return covered>=active*.48 ? line.filter(n=>n.endMs-n.startMs>=55) : [];
}

self.onmessage = async ({data}) => {
  try {
    self.postMessage({notes:await transcribe(data)});
  } catch (e) {
    self.postMessage({error:String(e.message || e)});
  }
};
