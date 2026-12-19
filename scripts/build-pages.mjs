// Produce the Pages site in a separate, fresh directory. Source and desktop
// installs continue to use native ES modules and individual asset files.
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {listInstruments, getInstCoreMidis} from '../js/instruments/registry.js';
import {BUILTIN_MIDIS} from '../js/midi/repertoire.js';

const {build} = createRequire(import.meta.url)('esbuild');
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
assert(process.argv[2], 'Provide an empty output directory');
const out = resolve(process.argv[2]);
mkdirSync(out);
const hash = data => createHash('sha256').update(data).digest('hex').slice(0,16);
const copy = execFileSync('git', ['ls-files','-z','--','assets','vendor','docs','workers','js','css',
  'manifest.webmanifest','LICENSE','README.md','download.html']).toString().split('\0').filter(Boolean);
for (const name of copy) {
  mkdirSync(dirname(resolve(out,name)),{recursive:true});
  copyFileSync(name,resolve(out,name));
}

// Keep every recording byte-for-byte identical and index the original boundaries.
const banks = {};
for (const {id} of listInstruments()) {
  const offsets = {}, parts = [];
  let size = 0;
  const roots = [...getInstCoreMidis(id)];
  if (id !== 'drums') roots.sort((a,b) => Math.abs(a-60) - Math.abs(b-60));
  for (const midi of roots) {
    const key = id+'/'+midi;
    const data = readFileSync('assets/samples/'+key+'.mp3');
    offsets[key] = [size,size+data.length];
    size += data.length;
    parts.push(data);
  }
  const bytes = Buffer.concat(parts);
  const path = './assets/samples/'+id+'/core-'+hash(bytes)+'.bin';
  writeFileSync(resolve(out,path),bytes);
  banks[id] = {url:path,offsets,size};
}
const midi = {};
for (const {url} of Object.values(BUILTIN_MIDIS)) {
  if (url) midi[url] = readFileSync(url).toString('base64');
}
assert.equal(Object.keys(midi).length,21);

// Keep two directory levels for worker URLs relative to import.meta.url.
const path = './js/ui/workshop.js';
await build({
  entryPoints:['js/app.js'], outfile:resolve(out,path), format:'esm', target:'es2022',
  bundle:true, minify:true, charset:'utf8', legalComments:'eof',
  define:{__QUYIN_MIDI__:JSON.stringify(midi),__QUYIN_BANKS__:JSON.stringify(banks)},
  plugins:[{name:'local-three',setup(ctx) {
    ctx.onResolve({filter:/^three(\/addons\/.*)?$/}, ({path}) => ({
      path:resolve('vendor/three',path==='three'?'build/three.module.min.js':path.slice(6))
    }));
  }}]
});
const code = readFileSync(resolve(out,path));
const entry = path+'?v='+hash(code);
const css = './css/workshop.css?v='+hash(readFileSync('css/workshop.css'));
const draco = ['./vendor/three/draco/gltf/draco_wasm_wrapper.js','./vendor/three/draco/gltf/draco_decoder.wasm'];
const html = readFileSync('index.html','utf8')
  .replace('./css/workshop.css',css)
  .replace('正在载入 音乐会三角钢琴 3D 模型...', '正在下载播放器与内置曲库…')
  .replace(/<script type="importmap">[\s\S]*?<\/head>/, `<link rel="modulepreload" href="${entry}" fetchpriority="high">
${draco.map(href=>'<link rel="preload" as="fetch" crossorigin href="'+href+'">').join('\n')}
<script>
  // A stalled transfer must not leave an apparently broken control panel.
  window.addEventListener('error', event => {
    if (event.target?.matches?.('script[type="module"]')) {
      const message = document.getElementById('stageLoaderText');
      if (message) message.textContent = '播放器未能下载，请检查网络并刷新页面。';
    }
  }, true);
</script>
</head>`)
  .replace('src="./js/app.js"','src="'+entry+'"');
assert.equal(html.split(entry).length,3);
writeFileSync(resolve(out,'index.html'),html);

// Do not make the service worker refetch the entire unbundled module graph.
const core=['./','./index.html',css,entry,'./manifest.webmanifest','./assets/icons/icon-192.png','./assets/icons/icon-512.png',...draco];
const extra=['./assets/stages/phrolova_opera.glb','./assets/grand_piano.glb',banks.piano.url];
const shell = 'const CORE_SHELL_PRECACHE = '+JSON.stringify(core)+';\nconst SHELL_PRECACHE = '+JSON.stringify([...core,...extra])+';';
const sw = readFileSync('sw.js','utf8').replace(/\/\/ BEGIN SHELL[\s\S]*?\/\/ END SHELL/,shell);
assert(sw.includes(entry) && !sw.includes("'./js/app.js'"));
writeFileSync(resolve(out,'sw.js'),sw);
console.log(entry,code.length,'bytes,',Object.keys(midi).length,'songs,',Object.keys(banks).length,'instruments');
