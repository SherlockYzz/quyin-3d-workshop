# 穹音 3D 乐器工坊 · QuYin 3D Instrument Workshop

基于 **Three.js（本地离线托管）+ Web Audio API + Web MIDI API + PWA** 与 **Blender 5.2+ 程序化建模** 构建的浏览器端 3D 交互式音乐会舞台与音乐创作工坊。无需任何前端构建工具即可在桌面与移动端浏览器中直接运行，集成 **6 套高精度实物级 3D 乐器**、**115 个全音域实录声学采样**、**16 首精选曲库**、**全曲同步简谱 / 五线谱**、**分轨跟弹练习**、**一人乐队 Looper** 以及 **WAV / WebM / MIDI 三格式创作导出**。

- **在线体验（GitHub Pages）**：https://sherlockyzz.github.io/quyin-3d-workshop/
- **仓库地址**：https://github.com/SherlockYzz/quyin-3d-workshop

---

## 一、核心功能介绍

### 1. 六大实物级 3D 乐器与物理联动

全部 6 套 `.glb` 模型由 [`build_3d_instruments.py`](./build_3d_instruments.py) 通过纯 Python `bmesh` 几何构造与 NumPy PBR 贴图烘焙生成，采用 Draco 网格与 WebP 纹理压缩（6 套模型总计 **752.2 KB**），落地基准统一为 `ground_z = 0.0`，并在演奏时驱动真实机械部件联动：

| 乐器 | 模型文件与体积 | 实录音源与采样覆盖 | 3D 建模结构与实时物理联动 |
| :--- | :--- | :--- | :--- |
| **音乐会三角钢琴** | `assets/grand_piano.glb`<br>（201.8 KB） | Yamaha C5 Salamander<br>`A0–C8`（30 点） | 88 枚倒角 L 缺口独立铰链下压琴键、镜面曲面琴壳、云杉音板、交叉琴弦、金色铸铁弦架、羊毛琴槌与谱架；高音区（`MIDI >= 90`）还原真实无制音器自然延音；支持 **右延音 / 中保持 / 左柔音（Una Corda）三踏板 3D 直接点击与联动** |
| **标准小提琴** | `assets/violin.glb`<br>（100.0 KB） | MusyngKite Violin<br>`C3–C7`（17 点） | Stradivari 4/4 比例拱形云杉面板、虎纹枫木背侧板、F 孔、雕刻琴码与乌木指板；演奏时 G/D/A/E 四弦发光震颤，Pernambuco 琴弓按 **不同弦位俯仰倾角（String-Crossing Tilt）** 交替推拉运弓 |
| **六孔中国竹笛** | `assets/dizi.glb`<br>（105.8 KB） | MusicianExtended Dizi<br>`C3–C7`（17 点） | 6 节苦竹竹管、软木笛塞、两端牛角护套、朱红丝线缠线与红木流苏展示架；支持 **筒音作 5 六孔指法实时高亮** 与 **音频能量驱动微震反光的芦苇笛膜** |
| **交响踏板竖琴** | `assets/harp_lyre.glb`<br>（117.3 KB） | Orchestral Harp<br>`C2–C6`（17 点） | 28 根红（C）/ 蓝（F）/ 金分色琴弦（带沿弦胶囊碰撞盒）、16 槽鎏金立柱、新古典琴冠与 7 枚黄铜踏板；支持横向滑奏扫弦触发音乐厅琶音 |
| **红木古筝** | `assets/guzheng.glb`<br>（139.6 KB） | Koto / Zither<br>`C2–C6`（17 点） | 21 根两段式五声定弦（绿弦标示宫音）、沙漏形雁柱、烤焦泡桐弧面面板与红木雕刻首尾；支持 **C / D / G 五声定弦切换**、**一键五声刮奏**、**按音滑音（Pitch Bend）** 与 **高频摇指（Tremolo）** |
| **双排法国圆号** | `assets/french_horn.glb`<br>（87.7 KB） | French Horn<br>`C2–C6`（17 点） | 连续扫掠吹管与 1.4 圈黄铜主管、指数扩散喇叭口、缝线皮革护手、银色深杯号嘴与天鹅绒琴架；支持 **12 半音真实三转阀组合下压联动** |

### 2. 多模态演奏输入与表现力控制

- **全渠道统一演奏**：支持电脑键盘（3 个八度 + `Shift` 半音 + `[ / ]` 八度移位）、底部 2D 虚拟琴键（36 键 / 88 全键切换，桌面与移动端均支持按住拖动连续滑奏与纵向触点力度感应）、3D 舞台模型直接点击 / 滑奏，以及 Chrome / Edge 即插即用的 **Web MIDI 硬件键盘**（完整响应力度、`CC64` 延音、`CC66` 保持、`CC67` 柔音、`CC1` 调制轮揉弦与 `0xE0` 弯音轮）。
- **和弦与即兴辅助**：
  - **一键和弦伴奏垫（Golden-8）**：提供 `I / V / vi / iii / IV / ii / V7 / IVmaj7` 八个常用和弦垫，支持 **扫弦琶音** 与 **柱式和弦** 切换，并自动跟随全局移调与实时和弦识别显示。
  - **音阶高亮与安全锁定**：内置自然大调、自然小调、中国五声宫调式、东方都节调式与布鲁斯蓝调 5 种音阶引导，开启 **调内安全锁（Scale Lock）** 后可将任意误触音符自动吸附至调内安全音。
- **乐器专属技法与触感**：提供柔触 / 标准 / 强奏 3 档触键力度曲线、揉弦 / 气颤深度调节，以及古筝专属五声刮奏、按音滑音与摇指连弹控制条。

### 3. 音乐会级声学引擎与室内乐合奏

- **115 点实录采样与声学建模**：为 6 种乐器提供按需懒加载采样银行（含近邻采样音高插值与物理合成兜底）；针对弓弦 / 管乐（小提琴、竹笛、圆号）配置平滑持续音循环（Sustain Loop）、起音包络、自然揉弦与预烘焙竹笛吹口气声（Chiff）。
- **声场混响与声学调律**：
  - 内置 **音乐厅**、**木质琴房**、**海滨露天（带按需海浪底噪）** 三种脉冲响应（IR）声场，可独立调节主音量、混响湿度、音色明亮度与全局移调（`-5 ~ +7` 半音）。
  - 支持 **440Hz（现代音乐会）/ 432Hz（温润疗愈）/ 415Hz（巴洛克古乐）** 基准音高与 **十二平均律 / 五度相生律（Pythagorean）** 实时切换。
- **双音色叠音与室内乐团分轨**：
  - **交响双音色叠音（Ensemble Layer）**：自由叠加任意第二件乐器音色，并通过独立混音滑块调节叠音比例。
  - **室内乐团分轨伴奏**：播放多声部 MIDI 时，可将左手 / 伴奏声部独立路由至另一件乐器（如小提琴独奏 + 钢琴伴奏、竹笛独奏 + 古筝伴奏）。
- **高精度节拍器**：支持 `4/4`、`3/4`、`2/4`、`6/8` 拍号、40–220 BPM 调节与连续点击测速（Tap Tempo），独立通道直出监听而不串入录音轨。

### 4. 精选曲库、全曲同步乐谱与智能跟弹

- **16 首精选曲库 + 任意 `.mid` 导入**：覆盖钢琴、民乐、管弦三大分类，包含《Sparkle》（Animenz 原版）、《花之舞》、《致爱丽丝》3 首标准 `.mid` 与《梁祝》《姑苏行》《茉莉花》《卡农》《星际远征》《天空之城》《永远同在》《青花瓷》《Summer》《月光奏鸣曲》《渔舟唱晚》《欢乐颂》《小星星》等 13 首内置编曲；同时支持将任意本地 `.mid / .midi` 拖拽入窗口演奏，自动解析 BPM、拍号、调号与左右手声部，并提供智能延音踏板与旋律 / 伴奏声部平衡润色。
- **虚拟分页双模式同步乐谱**：
  - **简谱视图**：按小节分页渲染（每页 20 小节，轻松流畅支撑数千音符长曲），完整呈现小节号、休止符、八分 / 十六分减时线与附点，支持 **首调 / 固定调** 一键切换与自动纵向跟随。
  - **五线谱视图**：SVG 矢量渲染并支持 **左侧固定高/低音谱号与拍号（Sticky Clef）** 及横向平滑跟随。
- **分轨跟弹与 A-B 乐句循环**：支持 `0.50x – 1.50x` 变速播放、A-B 区间循环及 **跟弹等待模式（Wait Mode）**——支持 **右手跟弹（左手自动伴奏）**、**左手跟弹** 与 **双手全曲** 三种模式，实时统计连击与准确率，曲终自动生成成绩评级并支持一键将错音密集乐句设为 A-B 练习循环。

### 5. 一人乐队 Looper、三格式导出与 3D 舞台导览

- **一人乐队多轨 Looper**：支持 2 / 4 / 8 小节循环与预备拍倒计时，允许在录制过程中切换不同乐器叠录多声部，提供单轨静音、撤销与清空控制。
- **三种创作导出与一键分享**：
  - **无损立体声 WAV**：基于独立线程 `AudioWorklet`（批量 Transferable 回传）录制当前硬件采样率立体声主总线。
  - **60fps 3D 舞台音画视频（WebM）**：自动切换纯净电影舞台视角（隐藏冗余控制台并叠加优雅水印），同步封装 60fps WebGL 画面与主总线立体声。
  - **标准多轨 MIDI（`.mid`）与舞台配方链接**：可将 Looper 或即兴手弹内容编码为标准 `.mid` 文件下载，或通过 URL Hash（`#quyin=...`）一键分享当前乐器、主题、调律、叠音与声场配方。
- **多机位运镜、3D 博物馆导览与全端视觉自适应**：
  - 提供 **演奏视角 / 特写 / 结构 / 全景** 4 种预设机位、**匀速环绕** 与随乐句平滑切镜的 **电影感自动导演模式**。
  - 开启 **3D 结构导览模式** 后，在 3D 模型真实网格锚点上实时投影交互式热点标注，点击即可镜头聚焦、查看声学科普并自动试音。
  - 内置 **维也纳金厅 / 月光星海 / 江南青绿 / 落日海滨** 四大舞台灯光主题，HUD 玻璃质感与色调随舞台主题实时联动；移动端自动切换为抽屉式底栏布局与大触控琴键，支持 PWA 安装离线使用。

---

## 二、系统与代码架构

### 1. 架构设计原则

1. **零构建原生 ES Modules（No-Bundler）**：不依赖 Webpack / Vite / npm 运行时打包，通过标准 `<script type="importmap">` 与 `<link rel="modulepreload">` 直连本地托管的 `./vendor/three/`，将核心 JS 收敛为 **13 个高内聚模块** 与 **单文件 `@layer` CSS**，兼顾源码可读性与极低首屏请求瀑布。
2. **数据驱动的乐器插件化架构**：所有 6 件乐器的模型路径、相机机位、采样点位、声学包络 / EQ 配方、指法掩码与 3D 导览热点统一声明在 [`js/instruments/defs.js`](./js/instruments/defs.js) 并由 [`js/instruments/registry.js`](./js/instruments/registry.js) 分发，主引擎无硬编码乐器分支。
3. **音画解耦的高精度时钟与性能治理**：MIDI 演奏与 Looper 排程严格锚定 `audioCtx.currentTime` 前瞻时钟，彻底脱离 `requestAnimationFrame` 帧率波动；3D 渲染层结合按需阴影刷新、脏琴键集合更新、rAF 节流射线检测与自适应 DPR 降级保护移动端帧率。
4. **全本地离线与生命周期收口**：所有第三方依赖（Three.js `0.187.0` 与 Draco WASM 解码器）均离线收纳于 `vendor/three/`，配合 Service Worker 分层缓存；所有全局事件监听与异步资源统一绑定 `AbortController`，页面切换或关闭时彻底释放 WebGL / Audio / MIDI 资源。

### 2. 系统总体架构图

```mermaid
flowchart TB
  subgraph InputLayer["统一输入与交互层"]
    KBD["电脑键盘 / 2D 触控琴键 / 滑奏"]
    PADS["Golden-8 和弦垫 / 古筝技法条"]
    WMIDI["Web MIDI 硬件外设"]
    RAY["3D 模型 Hitbox 与三踏板点击"]
  end

  subgraph CoreLayer["主控协调与插件定义层"]
    APP["js/app.js (输入路由 · HUD 状态同步 · 持久化 · 生命周期 AbortController)"]
    REG["js/instruments/registry.js + defs.js (乐器插件注册表)"]
    CONST["js/constants.js (音阶 · 律制 · 定弦 · 舞台主题)"]
  end

  subgraph EngineLayer["核心引擎层"]
    CLOCK["js/midi/playback-clock.js (Web Audio 前瞻时钟 · 分轨伴奏 · 跟弹评分)"]
    SMF["js/midi/smf-parser.js + repertoire.js (SMF 解析 · 润色 · 16 首曲库)"]
    AUDIO["js/audio/audio-engine.js (115 采样 · VoicePool · 三踏板 · 混响 · 节拍器)"]
    REC["js/audio/recorders.js (WAV Worklet · WebM 录屏 · Looper · SMF 编码)"]
    STAGE["js/stage/stage-3d.js + instrument-rigs.js (Three.js 舞台 · 机械联动 · 导演镜 · 热点投影)"]
    UI["js/ui/score-renderer.js + waterfall.js (虚拟分页双谱 · 2D 瀑布流频谱)"]
  end

  subgraph OfflineLayer["离线托管与资产层"]
    VENDOR["vendor/three/ (Three.js 0.187.0 + Draco WASM)"]
    ASSETS["assets/ (6 套 Draco+WebP GLB · 115 采样 MP3 · 3 首标准 MID)"]
    PWA["manifest.webmanifest + sw.js (Cache-First 二进制 / Network-First 壳层)"]
  end

  InputLayer --> APP
  RAY --> STAGE
  STAGE --> APP
  REG --> APP
  REG --> AUDIO
  REG --> STAGE
  CONST --> APP
  CONST --> AUDIO
  CONST --> STAGE

  APP --> CLOCK
  APP --> AUDIO
  APP --> REC
  APP --> STAGE
  APP --> UI

  SMF --> CLOCK
  CLOCK --> AUDIO
  CLOCK --> UI
  CLOCK --> STAGE
  AUDIO --> REC
  STAGE --> REC

  VENDOR --> STAGE
  ASSETS --> STAGE
  ASSETS --> AUDIO
  ASSETS --> SMF
  PWA -.-> OfflineLayer
```

### 3. 核心模块职责说明

| 模块路径 | 核心类 / 导出 | 职责与关键实现机制 |
| :--- | :--- | :--- |
| [`js/app.js`](./js/app.js) | 应用入口协调层 | 聚合键盘、2D 琴键（含移动端触控释放捕获 + `elementFromPoint` 滑奏）、和弦垫、Web MIDI 与 3D 回调；管理抽屉 / 弹窗 / 曲库筛选、URL Hash 配方编解码、`localStorage` 偏好持久化与 `pageAbort` 生命周期清理。 |
| [`js/constants.js`](./js/constants.js) | `SCALES`, `GUZHENG_TUNINGS`, `STAGE_THEMES`, `midiToFreq`, `quantizeMidiToScale` | 集中定义键盘映射、5 种音阶、3 档古筝五声定弦、440/432/415Hz 与五度相生律音分偏移、力度曲线、和弦垫和弦与 4 套 3D 舞台光照主题。 |
| [`js/instruments/defs.js`](./js/instruments/defs.js)<br>[`js/instruments/registry.js`](./js/instruments/registry.js) | `BUILTIN_INSTRUMENT_DEFS`, `registerInstrument`, `getInstrument` | 插件式乐器注册表：集中管理乐器元数据、采样点表、声学参数、4 组相机机位、圆号三转阀与竹笛六孔指法掩码、以及绑定到 GLB 网格名的 3D 导览热点。 |
| [`js/audio/audio-engine.js`](./js/audio/audio-engine.js) | `ConcertAudioEngine` | 按需分阶段加载 115 个采样；支持精确 `when` 未来时间调度、`VoicePool` 复音上限与优雅抢占（移动 36 / 桌面 64）、钢琴高音无制音器余韵、三踏板音频响应、持续音循环、预烘焙竹笛气声 Buffer、IR 混响缓存、独立节拍器通道与媒体流分路输出。 |
| [`js/audio/recorders.js`](./js/audio/recorders.js) | `RECORDER_WORKLET_CODE`, `encodeStereoWav`, `StageVideoRecorder`, `encodeSmfMidi`, `MultiTrackLooper` | 提供零主线程卡顿的 1024 采样 Transferable WAV Worklet、基于 `canvas.captureStream(60)` + `MediaStreamAudioDestinationNode` 的 WebM 音画录屏器、标准 SMF Type 1 二进制编码器，以及多轨循环叠录器。 |
| [`js/midi/smf-parser.js`](./js/midi/smf-parser.js)<br>[`js/midi/repertoire.js`](./js/midi/repertoire.js) | `parseMidiFile`, `prepareMidiPerformance`, `detectChord`, `BUILTIN_MIDIS` | 完整解析 SMF Type 0/1 的多轨事件与元事件（`0x51` 速度、`0x58` 拍号、`0x59` 调号）；自动拆分左右手声部、执行智能延音与声部平衡润色、实时和弦名称识别，并维护 16 首精选曲库的单一数据源。 |
| [`js/midi/playback-clock.js`](./js/midi/playback-clock.js) | `MidiPlaybackClock` | 25ms 周期 + 75ms Lookahead 前瞻调度器（主时钟锚定 `audioCtx.currentTime`），支持变速、A-B 循环、室内乐团分轨伴奏路由、分轨跟弹等待判定、连击 / 准确率统计与难点小节自动定位。 |
| [`js/stage/stage-3d.js`](./js/stage/stage-3d.js)<br>[`js/stage/instrument-rigs.js`](./js/stage/instrument-rigs.js) | `ConcertStage3D`, `InstrumentRigController` | 管理 WebGL2 场景、PMREM 环境反射、地平线光晕、粒子池、动态 HUD 高度相机居中与电影感自动导演运镜；`InstrumentRigController` 零重模绑定 88 钢琴键（`dirtyPianoKeys` 脏更新）、三踏板 Hitbox、小提琴换弦倾角、竹笛笛膜震颤、真实指法与热点 3D→2D 投影；内置按需节流阴影刷新（活跃 ~15Hz / 静止 0Hz）、rAF 节流悬停射线检测与自适应 DPR 帧率保护。 |
| [`js/ui/score-renderer.js`](./js/ui/score-renderer.js)<br>[`js/ui/waterfall.js`](./js/ui/waterfall.js) | `ScoreRenderer`, `WaterfallVisualizer` | `ScoreRenderer` 按小节虚拟分页渲染全曲简谱（含小节号、休止符、减时线、附点与首调/固定调切换）及左侧固定谱号 SVG 五线谱，并驱动对应轴向的平滑跟随；`WaterfallVisualizer` 绘制主题联动的下落音符瀑布流、底部实时频谱与上行光带，静默时跳过绘制零开销。 |
| [`css/workshop.css`](./css/workshop.css) | 分层样式表（`@layer`） | 采用 `reset / tokens / layout / components / responsive / overlays` 六层 CSS 架构；依据 `:root[data-stage-theme]` 同步切换 HUD 玻璃色调；结合 `content-visibility: auto`、`prefers-reduced-motion` 与移动端抽屉底栏布局平衡高质感与流畅帧率。 |
| [`sw.js`](./sw.js) & [`manifest.webmanifest`](./manifest.webmanifest) | PWA 离线层 | 对 `vendor/` 与 `assets/` 下的 `.glb / .mp3 / .mid / .wasm` 二进制资产实施 **Cache-First** 缓存，对 `.html / .css / .js` 实施 **Network-First** 缓存，兼顾离线秒开与代码即时更新。 |

### 4. 插件化扩展新乐器指南

借助 `js/instruments/` 插件架构，接入新乐器（如二胡、琵琶、大提琴、萨克斯）无需改动音频引擎或主控的 `if/else` 分支，只需 3 步：

1. **生成模型与采样**：在 `build_3d_instruments.py` 中新增建模函数并通过 `export_compressed_glb()` 导出至 `assets/<id>.glb`，在 `assets/samples/<id>/` 放入对应采样 `.mp3`。
2. **注册乐器描述符**：在 `js/instruments/defs.js` 的 `BUILTIN_INSTRUMENT_DEFS` 中追加一个配置对象（或运行时调用 `registerInstrument(def)`），声明 `id`、`modelUrl`、`samples`、`acoustics`（起音/释音/EQ/颤音/循环点）、`cameras` 与 `hotspots`。
3. **挂接前端入口与校验**：在 `index.html` 的 `#instTabs` 新增切换按钮，并在 `scripts/verify_workshop.mjs` 中登记资产校验项即可完成接入。

### 5. 目录结构

```text
quyin-3d-workshop/
├── index.html                      # 语义化页面壳、HUD 控制台、导览浮层与本地 ImportMap
├── manifest.webmanifest            # PWA 应用清单
├── sw.js                           # 分层策略离线 Service Worker
├── vendor/three/                   # 本地托管 Three.js 0.187.0 核心、扩展加载器与 Draco WASM 解码器
├── css/
│   └── workshop.css                # 基于 @layer 的主题联动玻璃态与响应式样式表
├── js/
│   ├── app.js                      # 主控协调层、输入路由、配方分享与生命周期收口
│   ├── constants.js                # 音阶、律制、定弦、和弦垫与舞台主题常量
│   ├── instruments/
│   │   ├── defs.js                 # 6 大乐器数据描述符（机位 / 采样 / 声学配方 / 指法 / 热点）
│   │   └── registry.js             # 插件化乐器注册表 API
│   ├── audio/
│   │   ├── audio-engine.js         # 采样引擎、VoicePool、三踏板、混响、声学调律与节拍器
│   │   └── recorders.js            # WAV Worklet、60fps WebM 录屏器、多轨 Looper 与 SMF 编码器
│   ├── midi/
│   │   ├── smf-parser.js           # SMF Type 0/1 解析、演奏润色与实时和弦识别
│   │   ├── repertoire.js           # 16 首内置曲库单一数据源与分类配置
│   │   └── playback-clock.js       # Web Audio 前瞻播放时钟、分轨伴奏与跟弹评分
│   ├── stage/
│   │   ├── stage-3d.js             # Three.js 场景、灯光主题、导演机位、粒子池与性能治理
│   │   └── instrument-rigs.js      # 3D 部件物理联动与博物馆热点屏幕投影
│   └── ui/
│       ├── score-renderer.js       # 虚拟分页简谱与固定谱号 SVG 五线谱渲染器
│       └── waterfall.js            # 2D Canvas 音符瀑布流、实时频谱与上行光带
├── assets/
│   ├── *.glb                       # 6 件 Draco+WebP 3D 乐器精模（总计 752.2 KB）
│   ├── midi/                       # 标准内置 MIDI（sparkle.mid / flower_dance.mid / fur_elise.mid）
│   └── samples/                    # 115 个本地实录音频采样（piano 30 + 其余 5 乐器各 17）
├── scripts/
│   └── verify_workshop.mjs         # 9 项自动化完整性与架构守卫校验脚本
├── build_3d_instruments.py         # Blender 5.2+ 程序化建模与自动 Draco+WebP 导出脚本
├── download_samples.py             # 115 个实录音频采样拉取与转码脚本
├── serve_workshop.py               # 多线程静态开发服务器（支持 `--lan` 局域网联调与缓存头）
├── 启动穹音3D乐器工坊.bat           # Windows 一键启动本地服务脚本（默认端口 19001）
├── LICENSE                         # MIT License
└── README.md
```

---

## 三、快速开始与校验

> 浏览器安全策略限制 `file://` 协议直接加载 ES Modules 与二进制资源，请通过本地 HTTP 服务或 GitHub Pages 运行。

### 1. 本地运行（仅需 Python 3，零 npm 依赖）

```bash
git clone https://github.com/SherlockYzz/quyin-3d-workshop.git
cd quyin-3d-workshop
```

- **Windows 一键启动**：直接双击根目录的 **`启动穹音3D乐器工坊.bat`**，自动在 `19001` 端口启动本地服务并打开浏览器。
- **命令行 / 局域网手机联调**（macOS / Linux / Windows）：
  ```bash
  # 本机访问 http://127.0.0.1:19001/
  python serve_workshop.py 19001

  # 局域网手机真机测试（自动输出局域网访问地址）
  python serve_workshop.py 19001 --lan
  ```

### 2. 自动化完整性校验

项目内置零依赖 Node.js 校验脚本，可一键验证全部 JS 语法、零外部 CDN、本地 Three.js/Draco 完整性、PWA 清单、6 个 GLB 体积守卫、115 个实录采样、MIDI 文件头、乐谱滚动逻辑与 Blender 压缩防线：

```bash
node scripts/verify_workshop.mjs
```

### 3. GitHub Pages 静态部署

仓库已内置离线依赖与纯相对路径，无需构建流水线：在仓库 **Settings → Pages** 中将 **Source** 设为 `Deploy from a branch`，分支选择 `main`、目录选择 `/ (root)` 保存即可发布。

---

## 四、操作与快捷键速查

| 操作 / 快捷键 | 控制范围 | 说明 |
| :--- | :--- | :--- |
| **`1~7`** 或 **`A S D F G H J`** | 中音 `C4–B4` | 演奏中音区自然音阶 `Do–Si` |
| **`Q W E R T Y U`** 或 **`8`** | 高音 `C5–B5` | 演奏高音区自然音阶 |
| **`Z X C V B N M`** | 低音 `C3–B3` | 演奏低音区自然音阶 |
| **`Shift` + 白键** | 钢琴黑键半音 | 钢琴模式下触发对应升半音 |
| **`[` / `]`** | 八度移位 | 快速降低 / 升高键盘与 2D 琴键音域（`-2 ~ +2` 八度） |
| **`Space` 空格键** | 延音踏板 | 按住踩下钢琴延音踏板（`CC64`）；亦可在 3D 场景或底栏直接切换柔音 / 保持 / 延音三踏板 |
| **`K`** / **`←` `→`** / **`?` (`F1`)** | 舞台快捷操作 | 开关节拍器 / 切换相机机位 / 打开快捷键与乐器百科弹窗 |
| **鼠标 / 触控交互** | 3D 模型与 2D 琴键 | 单击或按住连续滑奏 3D 琴键、琴弦、笛孔、圆号转阀及 2D 虚拟琴键；空白处拖拽旋转舞台，滚轮 / 双指缩放 |
| **拖拽 `.mid` 文件** | 外部曲谱导入 | 将本地 `.mid / .midi` 拖入窗口即刻解析并加载至 3D 舞台与同步乐谱 |
| **外接 MIDI 键盘** | Web MIDI 硬件 | 支持多设备热插拔，完整响应力度、三踏板（`CC64/66/67`）、调制轮（`CC1`）与弯音轮 |

---

## 五、资产重建管线（Blender & 采样）

- **重建全部或指定 3D 乐器模型**（需 Blender 5.2+，内置自动 Draco + WebP 压缩导出与单模型体积告警）：
  ```bash
  blender --background --python build_3d_instruments.py
  # 仅重建指定乐器（如 violin 与 dizi）：
  blender --background --python build_3d_instruments.py -- --only violin dizi
  ```
- **校验 / 重新拉取 115 个实录音频采样**（需 Python 3 与 `ffmpeg`，竹笛采样自动转码为紧凑单声道 VBR）：
  ```bash
  python download_samples.py
  ```

---

## 六、开源致谢与许可

- **Three.js (`0.187.0`)**：WebGL2 PBR 渲染管线、`GLTFLoader`、`DRACOLoader` 与 `OrbitControls`。
- **Salamander Grand Piano v3**：Yamaha C5 音乐会三角钢琴全音域实录多采样。
- **MusyngKite SoundFonts & LenweSaralonde/MusicianExtended**：小提琴、交响竖琴、古筝（Koto）、法国圆号与中国竹笛开源实录音源。
- **许可协议**：本项目采用 [MIT License](./LICENSE) 开源。
