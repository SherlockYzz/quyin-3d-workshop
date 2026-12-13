# 穹音 3D 乐器工坊 · QuYin 3D Instrument Workshop

基于 **Three.js（本地离线托管）+ Web Audio API + Web MIDI API + PWA** 与 **Blender 5.2+ 程序化建模** 构建的浏览器端 3D 交互式音乐会舞台与音乐创作工坊（**v4.0**）。无需任何前端构建工具即可在桌面与移动端浏览器中直接运行，集成 **8 套高精度实物级 3D 乐器（含黑金原声架子鼓）**、**6 座诗意 3D 建筑级演奏厅（首屏按需懒加载 + 显存 LRU 管控）**、**143 个全音域母带级真乐器实录采样（含 Versilian Virtuosity 多麦位 24-bit 原声鼓组与 Gibson Les Paul 琴桥实录）**、**25 首正版精选曲库**、**多乐器同台交响合奏**、**文字简谱快写器**、**5 风格智能伴奏引擎**、**3D 麦克风实时调音与原声跟弹**、**音乐会节目单连播**、**一人乐队量化 Looper** 以及 **WAV / 16:9 & 9:16 音画成片 / MIDI 创作导出**。

- **在线体验（GitHub Pages）**：https://sherlockyzz.github.io/quyin-3d-workshop/
- **仓库地址**：https://github.com/SherlockYzz/quyin-3d-workshop

---

## 一、核心功能介绍

### 1. 八大实物级 3D 乐器与物理真实联动

全部 8 套 `.glb` 模型由 [`build_3d_instruments.py`](./build_3d_instruments.py) 通过纯 Python `bmesh` 几何构造与 NumPy PBR 贴图烘焙生成，采用 Draco 网格与 WebP 纹理压缩（8 套模型总计 **1130.7 KB**），落地基准统一为 `ground_z = 0.0`，主界面按 **钢琴 → 竖琴 → 吉他 → 古筝 → 小提琴 → 竹笛 → 圆号 → 架子鼓** 排序，并在演奏时驱动物理级真实机械与指法联动：

| 乐器 | 模型文件与体积 | 实录音源与采样覆盖 | 3D 建模结构与实时物理联动 |
| :--- | :--- | :--- | :--- |
| **音乐会三角钢琴** | `assets/grand_piano.glb`<br>（256.9 KB） | Salamander Grand Piano v3<br>48kHz/24-bit 母带实录<br>`A0–C8`（30 点） | 物理正向排布（左低音 `A0` → 右高音 `C8`、黑键 `2/3` 分组、左直脊低音弦、右曲腹开盖）；88 枚倒角 L 缺口独立铰链下压琴键；**单 Draw Call `THREE.InstancedMesh` 88 枚联动击弦羊毛琴槌**与琴弦共鸣微光；两段式毛毡制音器与高音无制音余韵（`MIDI >= 90`）；支持 **左柔音（Una Corda）/ 中保持 / 右延音三踏板 3D 直接点击与联动** |
| **交响踏板竖琴** | `assets/harp_lyre.glb`<br>（117.3 KB） | FluidR3_GM Orchestral Harp<br>`C2–C6`（17 点） | 28 根红（C）/ 蓝（F）/ 金分色琴弦（带沿弦胶囊碰撞盒）、16 槽鎏金立柱、新古典琴冠与 7 枚黄铜踏板；支持横向滑奏扫弦触发音乐厅琶音 |
| **黑金电吉他（Les Paul）** | `assets/guitar.glb`<br>（170.4 KB） | FlameStudios Gibson Les Paul **Bridge 琴桥拾音器** DI 真琴实录<br>单音 Marshall JCM800 4×12 V30 母带<br>`E2–E6`（17 点） | 致敬经典黑金 Les Paul Custom 单切角漆面琴体、金边包边、护板、双金壳双线圈拾音器、4 枚鎏金旋钮、Tune-o-matic 琴桥、22 品乌木指板与珍珠贝块品记、分叉菱形琴头与 A 型舞台落地架；v4.0 升级为 **Gibson Les Paul 琴桥双线圈实录** + 低音区紧致修低与 **4 倍过采样 Marshall JCM800 过载 + 4×12 Celestion V30 箱体离线母带**，实时端 **100% 线性零互调失真（Zero-IMD）`cabBus` 总线** + 2.5ms 拨片瞬态起音与力度音色滤波，彻底解决闷浊与互调糊团，支持 **6 弦实时按品发光点 + 一键六弦交替扫弦与同弦微阻尼** |
| **红木古筝** | `assets/guzheng.glb`<br>（178.2 KB） | MusicianExtended Guzheng<br>纯正中国古筝实录<br>`C2–C6`（17 点） | 物理正向排布（高音一弦近身、低音二十一弦远身、S 曲雁柱右偏、绿弦标示宫音）、烤焦泡桐弧面面板与红木雕刻首尾；支持 **C / D / G 五声定弦切换**、**一键五声刮奏**、**按音滑音（Pitch Bend）**、**高频摇指（Tremolo）** 与快速滑奏同弦阻尼防浑浊 |
| **标准小提琴** | `assets/violin.glb`<br>（100.0 KB） | MusyngKite Violin<br>`C3–C7`（17 点） | Stradivari 4/4 比例拱形云杉面板、虎纹枫木背侧板、F 孔、雕刻琴码与乌木指板；演奏时 G/D/A/E 四弦震颤、Pernambuco 琴弓按 **真实换弦俯仰倾角** 交替推拉，并依据物理有效弦长公式实时呈现 **左手声学按弦光点（Intonation Stop Marker）** 与空弦琴枕微光 |
| **六孔中国竹笛** | `assets/dizi.glb`<br>（105.8 KB） | MusicianExtended Dizi<br>6 秒中国竹笛实录<br>`C3–C7`（17 点） | 6 节苦竹竹管、软木笛塞、两端牛角护套、朱红丝线缠线与红木流苏展示架；支持 **C 调「筒音作 5」/「筒音作 2」双指法体系**、6 枚半透明玉金 **3D 实体按孔指垫（`DiziFingerCap_0..5`）持续封孔高亮**、顶部实时指法图胶囊（如 `筒音作5 ●●●○○○` 及高八度超吹 `↑`）与音频能量驱动的原地微震反光芦苇笛膜 |
| **双排法国圆号** | `assets/french_horn.glb`<br>（87.7 KB） | FluidR3_GM French Horn<br>`C2–C6`（17 点） | 连续扫掠吹管与 1.4 圈黄铜主管、指数扩散喇叭口、缝线皮革护手、银色深杯号嘴与天鹅绒琴架；支持 **F 调实音 12 半音真实三转阀组合下压联动（空管自然泛音 C/F/A 三阀全抬，声学火花自喇叭口与号嘴迸发）** |
| **黑金音乐会原声架子鼓** | `assets/drum_kit.glb`<br>（114.5 KB） | **Versilian Studios Virtuosity Drums**<br>波士顿现场 24-bit FLAC 多麦位实录（近麦 + 立体声顶麦 + 厅堂麦，11 声部） | 黑漆鎏金箍 5 鼓 4 镲标准音乐会鼓组（22" 底鼓 + 脚踏锤头、军鼓、高/中/落地三嗵鼓、踩镲、双强音镲、叮叮镲与双胡桃木鼓槌）；全套 11 声部统一来自同一座波士顿实录原声枫木鼓组（相位对齐融合底鼓/军鼓近麦、立体声顶麦与自然厅堂反射），配合 `percussionKit` 物理联动（底鼓锤摆击、鼓面弹性回弹发光、镲片双轴阻尼晃动、闭踩镲对开踩镲物理制音 Choke、左右鼓槌交替挥击），解锁 GM 第 10 通道真鼓轨并支持合奏自动编配律动与 10 键实体打击垫 |

### 2. 多模态演奏输入与表现力控制

- **全渠道实音统一联动与无滚动琴键**：支持电脑键盘（3 个八度 + `Shift` 黑键半音 + `[ / ]` 八度移位）、底部 2D 虚拟琴键（**36 键 100% 满宽无留白** / **桌面端 `>= 900px` 88 全键一屏全显零横向滚动条**，桌面与移动端均支持按住拖动连续滑奏与纵向触点力度感应）、3D 舞台模型直接点击 / 滑奏，以及 Chrome / Edge 即插即用的 **Web MIDI 硬件键盘**（完整响应力度、`CC64` 延音、`CC66` 保持、`CC67` 柔音、`CC1` 调制轮揉弦与 `0xE0` 弯音轮）。主界面底栏常驻 **0%–180% 主音量快捷条（默认 120%，含一键静音）**，与右侧抽屉双向实时同步。无论是否开启全局移调，3D 按键视觉与实际发声音高始终严格一一对应。
- **和弦与即兴辅助**：
  - **一键和弦伴奏垫（Golden-8）**：提供 `I / V / vi / iii / IV / ii / V7 / IVmaj7` 八个常用和弦垫，支持 **扫弦琶音** 与 **柱式和弦** 切换，并自动跟随全局移调与实时和弦识别显示。
  - **音阶高亮与调内安全锁（Scale Lock）**：内置自然大调、自然小调、中国五声宫调式、东方都节调式与布鲁斯蓝调 5 种音阶引导，开启后自动将调外音量化吸附至调内安全音，并精准追踪跨渠道释放映射。
- **乐器专属技法与触感**：提供柔触 / 标准 / 强奏 3 档触键力度曲线、揉弦 / 气颤深度调节，吉他专属一键六弦扫弦与滑音，竹笛双指法快速切换按钮，以及古筝专属五声刮奏、按音滑音与摇指连弹控制条。

### 3. 音乐会级声学引擎与室内乐合奏

- **132 点纯正实录采样、FlameStudios 真琴 Gibson Les Paul 母带与零爆音声学总线**：页面加载后仅静默预拉取当前乐器核心采样字节（`prefetchCoreBytes`），首次点击琴键时自动将当前音符采样排入解码队列第 1 位（`prioritizeNoteDecode`）；全部乐器经逐声道去直流 + 26Hz 次声波高通滤波、无阶跃 `setTargetAtTime` 平滑起落包络与无冲击早期反射扩散混响处理，彻底消除起/尾音杂音；主音量默认 **120%**、上限 **180%**，配合前置增益 + 动态限幅器 + 软削波实现充沛无失真响度。电吉他采用 **FlameStudios Gibson Les Paul 真琴实录 + 单音 Marshall JCM800 电子管过载与 4×12 Celestion V30 箱体离线母带**，实时端搭载 **100% 线性零互调失真（Zero-IMD）立体声 `cabBus`**（紧致房间混响、禁用钢琴 CC64 延音糊音、`E2–D6` 音域折返与 4 复音 6 弦清晰制音），多音和弦与主奏/节奏叠奏彻底告别共享失真浑浊；竹笛与圆号内置 **多轨主旋律轨锁定 + 单轨声部连续性追踪（抑制气口伴奏插嘴与高低音骤跳）+ 整曲一致舒适音域归位（竹笛 `G4–G6` / 圆号 `C3–G5`）**，小提琴采用双音复音上限保留自然双弦演奏，古筝采用同弦轻阻尼防快速刮奏浑浊。
- **声场混响与声学调律**：
  - 内置 **音乐厅（1.75s 温暖早期反射）**、**木质琴房**、**海滨露天（带按需海浪底噪）** 三种脉冲响应（IR）声场，可独立调节主音量、混响湿度、音色明亮度与全局移调（`-5 ~ +7` 半音）。
  - 支持 **440Hz（现代音乐会）/ 432Hz（温润疗愈）/ 415Hz（巴洛克古乐）** 基准音高与 **十二平均律 / 五度相生律（Pythagorean）** 实时切换。
- **多乐器同台交响合奏（Multi-Instrument Symphonic Ensemble）**：
  - **顶栏多选合奏模式**：点击顶部乐器栏右侧「合奏」开关（或按住 `Ctrl`/`Shift` 点击乐器标签），即可任意多选 2–7 件 3D 乐器同台演奏。舞台自动按交响弧形编排无重叠站位（支持 2–7 件动态阵型与平滑过渡运镜），依据 3D 舞台左右方位实时映射立体声声像，并在演奏任意内置曲库、外导 `.mid` 或实时手弹/和弦垫时驱动全部在场 3D 乐器同步物理联动发声。
  - **交响分部 / 全员齐奏 & 声部独立调音**：提供 **「交响分部」**（智能编配主旋律、和声琶音、低音基底与铜管中低音补位）与 **「全员齐奏」** 双模式切换，内置 **交响室乐 / 国风丝竹 / 摇滚交响 / 七器齐鸣** 一键编组预设，以及右侧抽屉逐声部独立音量平衡调节（0%–140%）与动态多声部响度自适应防削波；支持曲目播放中途实时增减合奏乐器不断音。
- **多轨 MIDI 室内乐混音台 & 双音色叠音**：
  - **多轨 MIDI 混音台（Track Mixer）**：加载任意内置或外部 `.mid` 后（自动过滤 GM 第 10 通道鼓轨），可在播放卡片展开独立音轨列表（显示轨名与音符数），逐轨控制 **静音（`M`）/ 独奏（`S`）** 并为单轨自由指定 7 件乐器中的任意音色，实时预加载音色并即时释放被静音音轨残音。
  - **交响双音色叠音（Ensemble Layer）与分轨伴奏**：自由叠加任意第二件乐器音色并调节混合比例，或将 MIDI 伴奏声部路由至独立室内乐器。
- **高精度节拍器**：支持 `4/4`、`3/4`、`2/4`、`6/8` 拍号、40–220 BPM 调节与连续点击测速（Tap Tempo），独立通道直出监听而不串入录音轨。

### 4. 精选曲库、全曲同步乐谱、跟弹与听音训练

- **23 首正版精选曲库（21 份核验 `.mid` + 2 首传统民谣）+ 任意 `.mid` 导入**：覆盖钢琴、吉他、民乐、管弦四大分类与全部乐器，除既有古典、影视与国风名曲外，内置 6 首全双轨精编电吉他（纯单音歌唱 `Lead Guitar` + 稀疏协和强力和弦/贝斯根音 `Rhythm Guitar`、严格 `E2–E6` 吉他音域、`<= 3` 清晰复音与原速校准）动漫摇滚名曲——**《孤独摇滚！》**《青春情结》《若能化作星座》《吉他与孤独与蓝色星球》与 **《轻音少女！》**《轻飘飘时间》《相遇天使》《Utauyo!! MIRACLE》；支持拖拽任意本地 `.mid / .midi` 演奏，内置 GM 第 10 通道鼓轨自动过滤、多轨重复音/克隆轨去重、音乐会音后连奏智能换踏板与旋律动态凸显。
- **虚拟分页双模式同步乐谱**：
  - **简谱视图**：按小节分页渲染（每页 20 小节，流畅支撑数千音符长曲），完整呈现小节号、休止符、减时线与附点，支持 **首调 / 固定调** 一键切换与自动纵向跟随。
  - **五线谱视图**：SVG 矢量渲染并支持 **左侧固定高/低音谱号与拍号（Sticky Clef）** 及横向平滑跟随。
- **分轨跟弹与 A-B 乐句循环**：支持 `0.50x – 1.50x` 变速、A-B 区间循环及 **跟弹等待模式（Wait Mode）**——支持右手跟弹（左手伴奏）、左手跟弹与双手完整跟弹，曲终自动结算成绩并支持一键将错音密集乐句设为 A-B 练习循环。
- **交互式听音训练（Ear Trainer）**：复用当前 3D 乐器 132 点实录音源，内置 **单音听辨（自然大调 / 五声音阶）**、**音程听辨（小三度至纯八度）** 与 **和弦色彩（大三 / 小三 / 属七 / 大七）** 三大训练模式，支持点击「出题」「重听」后直接在 3D/2D 乐器、电脑键盘、MIDI 外设或选项按钮上作答，即时反馈对错、连击与正确率。

### 5. 一人乐队 Looper、三格式导出与 3D 舞台导览

- **一人乐队多轨 Looper**：支持 2 / 4 / 8 小节跨边界无缝前瞻循环与预备拍倒计时，允许在录制过程中切换不同乐器叠录多声部，提供单轨静音（即时释放残音与幽灵键）、撤销与清空控制。
- **三种创作导出与一键分享**：
  - **无损立体声 WAV**：基于独立线程 `AudioWorklet`（批量 Transferable 回传）录制当前硬件采样率立体声主总线。
  - **60fps 3D 舞台音画视频（WebM）**：自动切换纯净电影舞台视角（隐藏冗余控制台并叠加优雅水印），同步封装 60fps WebGL 画面与主总线立体声。
  - **标准多轨 MIDI（`.mid`）与舞台配方链接**：可将 Looper 或即兴手弹内容编码为标准 `.mid` 文件下载，或通过 URL Hash（`#quyin=...`）一键分享当前乐器、主题、调律、叠音与声场配方。
- **多机位运镜、3D 博物馆导览与全端自适应**：
  - 提供 **演奏视角 / 特写 / 结构 / 全景** 4 种预设机位、**匀速环绕** 与随乐句平滑切镜的 **电影感自动导演模式**。
  - 开启 **3D 结构导览模式** 后，在 3D 模型真实网格锚点上实时投影交互式热点标注，点击即可聚焦、查看声学科普并试音。
  - 内置 **6 座 Blender 程序化构建的诗意 3D 建筑级演奏厅场景**（Draco + WebP 压缩总计 **648.3 KB**，含 512px RGBA WebP 透明镂空五瓣真樱花枝叶卡面与球面外向法线，首屏仅加载当前 1 座场馆、切换按需拉取 + **显存 LRU 最多驻留 2 座自动回收释放**，配合程序化银河/满月/春日穹顶、镜面星海湖水着色器、体积光束与单 Draw Call `InstancedMesh` 樱花雨/萤火/金尘粒子）：**绯红殿**、**胧月樱**、**镜星海**、**青绿亭**、**落樱阁**、**书韵殿**；移动端自动切换为磨砂底栏抽屉与满宽触控滑奏琴键，支持 PWA 分层离线缓存与版本静默更新。

---

## 二、系统与代码架构

### 1. 架构设计原则

1. **零构建原生 ES Modules（No-Bundler）**：不依赖 Webpack / Vite / npm 运行时打包，通过标准 `<script type="importmap">` 与 `<link rel="modulepreload">` 直连本地托管的 `./vendor/three/`，将核心 JS 严格控制在 **20 个高内聚模块（`<= 20` 红线）** 与 **单文件 `@layer` CSS（`css/workshop.css`）**。
2. **数据驱动 + 策略化可扩展架构**：
   - 全部 8 件乐器的模型路径、相机机位、采样点表、声学包络 / EQ 配方、指法表、导览热点与 `rigConfig` 统一声明在 [`js/instruments/defs.js`](./js/instruments/defs.js)，经由 [`js/instruments/registry.js`](./js/instruments/registry.js) 驱动音频、3D 舞台及全部前端乐器控件。
   - [`js/stage/instrument-rigs.js`](./js/stage/instrument-rigs.js) 采用可注册策略引擎 `RIG_STRATEGIES` + `registerRigStrategy(type, handler)`，内置 `keyboard88`、`pluckedStrings`、`frettedStrings`、`fluteHoles`、`brassValves`、`bowedStrings`、`percussionKit` 七类通用机械联动策略。
3. **创作套件与静奢极简交互**：
   - 新增 [`js/midi/jianpu-parser.js`](./js/midi/jianpu-parser.js)（文字简谱与和弦快写解析）、[`js/audio/arranger.js`](./js/audio/arranger.js)（5 风格自动伴奏引擎）、[`js/audio/pitch-tuner.js`](./js/audio/pitch-tuner.js)（纯前端 YIN 麦克风实时调音与原声跟弹桥接）与 [`js/ui/studio-modals.js`](./js/ui/studio-modals.js)（16:9 / 9:16 音画合成导出工作室 + 音乐会节目单连播）。
   - 前端界面重构为极简典雅的静奢音乐厅风格：顶栏仅保留品牌、8 乐器金线导航与 4 枚精简操作键；场馆/机位收纳为锚点定位 Top-Layer Popover；右侧抽屉分为 **曲库 / 工坊 / 声场** 三页签；瀑布流静默自动收起，移动端全端零截断。
4. **分层离线缓存与生命周期收口**：所有第三方依赖（Three.js `0.187.0` 与 Draco WASM 解码器）均离线收纳于 `vendor/three/`，配合 `sw.js`（`quyin-workshop-v4.0.0`）实施分层缓存：`SHELL_PRECACHE` 仅预缓存核心壳层、全部 20 个 JS 模块、默认场馆（`phrolova_opera.glb`）与默认钢琴（`grand_piano.glb`），其余场馆、乐器模型、143 点 v4.0 母带实录采样与标准 `.mid` 均按需拉取并走 Runtime Cache-First。

### 2. 系统总体架构图

```mermaid
flowchart TB
  subgraph InputLayer["统一输入与交互层"]
    KBD["电脑键盘 / 2D 触控琴键 / 滑奏"]
    PADS["Golden-8 和弦垫 / 技法条 / 听音作答"]
    WMIDI["Web MIDI 硬件外设"]
    RAY["3D 模型 Hitbox 与三踏板点击"]
  end

  subgraph CoreLayer["主控协调与插件注册层"]
    APP["js/app.js (输入路由 · 动态 UI 渲染 · 实音同步 · 持久化 · AbortController)"]
    REG["js/instruments/registry.js + defs.js (乐器插件描述符 · rigConfig · 指法表)"]
    CONST["js/constants.js (音阶量化 · 律制 · 定弦 · 舞台主题)"]
  end

  subgraph EngineLayer["核心引擎与交互模块层"]
    CLOCK["js/midi/playback-clock.js (Web Audio 前瞻时钟 · 多轨混音路由 · 跟弹评分)"]
    SMF["js/midi/smf-parser.js + repertoire.js (SMF 多轨解析 · 鼓轨过滤去重 · 23 首曲库)"]
    AUDIO["js/audio/audio-engine.js (132 采样 · 纯净原声 · 单音气柱 · 弹拨阻尼 · 声场)"]
    REC["js/audio/recorders.js (WAV Worklet · WebM 录屏 · 跨边界 Looper · SMF 编码)"]
    STAGE["js/stage/stage-3d.js + stage-venues.js + instrument-rigs.js (Three.js 舞台 · 6 座场馆 LRU · RIG_STRATEGIES)"]
    UI["js/ui/ (score-renderer · waterfall · track-mixer · ear-trainer)"]
  end

  subgraph OfflineLayer["离线托管与资产层"]
    VENDOR["vendor/three/ (Three.js 0.187.0 + Draco WASM)"]
    ASSETS["assets/ (7 套乐器 GLB · 6 座演奏厅 GLB · 132 实录 MP3 · 21 首标准 MID)"]
    PWA["manifest.webmanifest + sw.js (v3.2.2 首屏精简壳层预缓存 + 按需 Runtime Cache-First)"]
  end

  InputLayer --> APP
  RAY --> STAGE
  STAGE --> APP
  REG --> APP
  REG --> AUDIO
  REG --> STAGE
  REG --> UI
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
| [`js/app.js`](./js/app.js) | 应用入口协调层 | 聚合键盘、2D 琴键（含移动端触控释放捕获 + 滑奏）、和弦垫、Web MIDI 与 3D 射线回调；动态渲染注册表多选合奏工具栏与声部混音卡片；维护跨渠道 Scale Lock 量化释放映射与移调实音同步；协调混音台、听音训练、`v6` 偏好迁移与 SW 静默更新。 |
| [`js/constants.js`](./js/constants.js) | `SCALES`, `GUZHENG_TUNINGS`, `GUITAR_STRING_MIDIS`, `DIZI_HOLE_MIDIS_BY_MODE`, `STAGE_THEMES`, `quantizeMidiToScale` | 集中定义键盘映射、5 种音阶、移调感知的音阶量化算法、古筝五声定弦、吉他六弦标准定弦、竹笛双指法孔位音高、440/432/415Hz 与五度相生律音分偏移、力度曲线及 6 座诗意舞台主题。 |
| [`js/instruments/defs.js`](./js/instruments/defs.js)<br>[`js/instruments/registry.js`](./js/instruments/registry.js) | `BUILTIN_INSTRUMENT_DEFS`, `DIZI_FINGERING_MODES`, `getDiziFingeringInfo`, `HORN_VALVE_MASKS`, `listInstruments`, `registerInstrument` | 乐器单一真相源（按钢琴→竖琴→吉他→古筝→小提琴→竹笛→圆号排序）：声明元数据、采样点表、RMS 校准声学配方、4 组相机机位、`rigConfig` 策略参数、C 调筒音作 5/2 竹笛双指法、F 调圆号三转阀掩码与 3D 导览热点。 |
| [`js/audio/audio-engine.js`](./js/audio/audio-engine.js) | `ConcertAudioEngine` | 内存预拉取当前乐器核心采样与首键优先解码；纯净原声零合成噪点与平滑起落包络；默认 120%（上限 180%）主音量总线；多乐器同台合奏自适应响度补偿、3D 舞台方位立体声声像、分声部音量平衡与按音色延音分流；相位对齐无缝长音循环；竹笛/圆号单音气柱断尾、古筝/吉他微阻尼、小提琴双音上限；按音轨独立音色路由、三踏板、IR 混响与独立节拍器。 |
| [`js/audio/recorders.js`](./js/audio/recorders.js) | `RECORDER_WORKLET_CODE`, `encodeStereoWav`, `StageVideoRecorder`, `encodeSmfMidi`, `MultiTrackLooper` | 提供零主线程卡顿的 Transferable WAV Worklet、60fps WebM 音画录屏器、SMF Type 1 二进制编码器，以及支持跨循环边界无缝前瞻与静音即时清音的多轨 Looper。 |
| [`js/midi/smf-parser.js`](./js/midi/smf-parser.js)<br>[`js/midi/repertoire.js`](./js/midi/repertoire.js) | `parseMidiFile`, `prepareMidiPerformance`, `gmProgramToInstrument`, `detectChord`, `BUILTIN_MIDIS` | 完整解析 SMF Type 0/1 音轨元数据（自动过滤 GM 第 10 通道打击乐鼓轨、提取轨名/音域/GM 音色推荐）、速度/拍号/调号；执行多轨同音与克隆轨去重、音乐会音后连奏换踏板、声部平衡润色与实时和弦识别，维护 23 首精选曲库（21 首标准 `.mid` + 2 首传统民谣）。 |
| [`js/midi/playback-clock.js`](./js/midi/playback-clock.js) | `MidiPlaybackClock` | 25ms 周期 + 75ms Lookahead 前瞻调度器（锚定 `audioCtx.currentTime`），内置交响分部 / 全员齐奏多乐器编排调度器、单音乐器主旋律规划器（多轨主旋律轨锁定 + 单轨声部连续性追踪 + 整曲一致舒适音域归位）、多轨混音控制、变速、A-B 循环与分轨跟弹等待评分。 |
| [`js/stage/stage-3d.js`](./js/stage/stage-3d.js)<br>[`js/stage/stage-venues.js`](./js/stage/stage-venues.js)<br>[`js/stage/instrument-rigs.js`](./js/stage/instrument-rigs.js) | `ConcertStage3D`, `StageVenueController`, `InstrumentRigController`, `RIG_STRATEGIES` | 管理 WebGL2 场景、2–7 件多乐器同台交响弧形编排与动态机位/阴影自适应、6 座诗意 3D 演奏厅（绯红殿/胧月樱/镜星海/青绿亭/落樱阁/书韵殿）与按需懒加载 + 显存 LRU（最多留 2 座）、镜面星海湖水着色器/大气穹顶/体积光束/单 Draw Call 粒子；策略化 Rig 引擎同步驱动全部在场 3D 乐器机械与指法联动。 |
| [`js/ui/score-renderer.js`](./js/ui/score-renderer.js)<br>[`js/ui/waterfall.js`](./js/ui/waterfall.js) | `ScoreRenderer`, `WaterfallVisualizer` | `ScoreRenderer` 按小节虚拟分页渲染全曲简谱及固定谱号 SVG 五线谱；`WaterfallVisualizer` 绘制音符瀑布流、实时频谱与上行光带，精准对齐满宽 36 键与桌面端一屏全显 88 键。 |
| [`js/ui/track-mixer.js`](./js/ui/track-mixer.js)<br>[`js/ui/ear-trainer.js`](./js/ui/ear-trainer.js) | `TrackMixerUI`, `EarTrainerUI` | `TrackMixerUI` 动态渲染多轨混音面板（M/S/注册表音色选择/重置）；`EarTrainerUI` 提供单音、音程、和弦三模式出题、重听、全渠道作答判定与连击/正确率统计。 |
| [`css/workshop.css`](./css/workshop.css) | 分层样式表（`@layer`） | 采用 `reset / tokens / layout / components / responsive / overlays` 六层架构；随 `:root[data-stage-theme]` 联动 6 套场馆玻璃色调，含主界面常驻音量条、36 键满宽与桌面 88 键零滚动自适应琴键布局。 |
| [`sw.js`](./sw.js) & [`manifest.webmanifest`](./manifest.webmanifest) | PWA 分层离线层（`quyin-workshop-v3.2.2`） | 安装阶段仅预缓存核心壳层、全部 JS 模块、默认场馆（`phrolova_opera.glb`）与默认钢琴（`grand_piano.glb`）；其余 5 座场馆、乐器模型、实录采样与标准 `.mid` 采用 Runtime **Cache-First** 按需缓存，文本壳层采用 **Network-First** 并支持静默更新激活。 |

### 4. 插件化扩展新乐器指南

借助 `js/instruments/` 动态注册表与 `RIG_STRATEGIES` 策略化 Rig 引擎，接入新乐器（如二胡、大提琴、琵琶、萨克斯）无需改动主控 HTML 或核心引擎逻辑，仅需 2 步：

1. **生成模型与采样**：在 `build_3d_instruments.py` 中新增建模函数并导出至 `assets/<id>.glb`，在 `assets/samples/<id>/` 放入对应实录 `.mp3`。
2. **注册乐器描述符**：在 `js/instruments/defs.js` 的 `BUILTIN_INSTRUMENT_DEFS` 中追加配置（或运行时调用 `registerInstrument(def)`），声明 `id`、`modelUrl`、`samples`、`acoustics`、`cameras`、`hotspots` 以及 `rigConfig`（复用 `bowedStrings` / `pluckedStrings` / `fluteHoles` / `brassValves` / `keyboard88`，或调用 `registerRigStrategy` 注册新策略）——前端切换标签、叠音、伴奏与混音台选项将自动生成。

### 5. 目录结构

```text
quyin-3d-workshop/
├── index.html                      # 语义化页面壳、HUD 控制台、导览浮层与本地 ImportMap
├── manifest.webmanifest            # PWA 应用清单
├── sw.js                           # 分层策略离线 Service Worker (quyin-workshop-v3.2.2)
├── vendor/three/                   # 本地托管 Three.js 0.187.0 核心、扩展加载器与 Draco WASM 解码器
├── css/
│   └── workshop.css                # 单文件 @layer 主题联动玻璃态与响应式样式表
├── js/                             # 16 个原生 ES 模块（严格 <= 16）
│   ├── app.js                      # 主控协调层、输入路由、动态注册表 UI、配方分享与生命周期收口
│   ├── constants.js                # 音阶量化、律制、定弦、竹笛孔位、和弦垫与 6 座舞台主题常量
│   ├── instruments/
│   │   ├── defs.js                 # 7 大乐器数据描述符（机位 / 采样 / 声学 / rigConfig / 指法 / 热点）
│   │   └── registry.js             # 插件化乐器注册表 API
│   ├── audio/
│   │   ├── audio-engine.js         # 132 采样引擎、首键优先解码、无缝循环、三踏板、混响与节拍器
│   │   └── recorders.js            # WAV Worklet、60fps WebM 录屏器、跨边界多轨 Looper 与 SMF 编码器
│   ├── midi/
│   │   ├── smf-parser.js           # SMF Type 0/1 多轨解析、GM 鼓轨过滤、去重与音后踏板润色、和弦识别
│   │   ├── repertoire.js           # 23 首正版内置曲库单一数据源与分类配置
│   │   └── playback-clock.js       # Web Audio 前瞻播放时钟、竹笛/圆号单音主旋律引擎、混音路由与跟弹评分
│   ├── stage/
│   │   ├── stage-3d.js             # Three.js 场景、单 Draw Call 粒子、视口射线拾取、导演机位与性能治理
│   │   ├── stage-venues.js         # 6 座诗意 3D 演奏厅引擎、镜面星海湖水着色器与显存 LRU（<=2）
│   │   └── instrument-rigs.js      # 可插拔 RIG_STRATEGIES 引擎（88 琴槌 / 吉他按品 / 竹笛指垫 / 提琴光点等）
│   └── ui/
│       ├── score-renderer.js       # 虚拟分页简谱与固定谱号 SVG 五线谱渲染器
│       ├── waterfall.js            # 2D Canvas 音符瀑布流、实时频谱与上行光带
│       ├── track-mixer.js          # 多轨 MIDI 室内乐混音台 UI（M/S/音色路由）
│       └── ear-trainer.js          # 交互式听音训练 UI（单音 / 音程 / 和弦）
├── assets/
│   ├── *.glb                       # 7 件 Draco+WebP 3D 乐器精模（总计 1016.2 KB）
│   ├── stages/*.glb                # 6 座 Draco+WebP 3D 建筑级演奏厅场景（总计 648.3 KB）
│   ├── midi/                       # 21 首标准内置 SMF MIDI 乐谱
│   └── samples/                    # 132 个本地实录音频采样（piano 30 + 其余 6 乐器各 17）
├── scripts/
│   └── verify_workshop.mjs         # 25 项自动化完整性与架构守卫校验脚本
├── build_3d_instruments.py         # Blender 5.2+ 7 件乐器程序化建模（含去镜像）与自动 Draco+WebP 导出脚本
├── build_3d_stages.py              # Blender 5.2+ 6 座诗意 3D 演奏厅场景生成与 Draco 导出脚本
├── download_samples.py             # 132 个实录音频采样拉取、峰值母带处理与转码脚本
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

### 2. 自动化完整性与架构守卫校验

项目内置零依赖 Node.js 校验脚本，可一键验证 25 项核心红线（全部 JS 语法、模块化红线、单 CSS、零外部 CDN、本地 Three.js/Draco 完整性、PWA `sw.js` v3.2.2 分层精简预缓存、7 个乐器 GLB 与 6 座演奏厅 GLB 体积守卫及旧场馆清理、132 个实录采样、21 首标准 MIDI 与曲库标签规范、6 首动漫电吉他双轨 MIDI 洁净度与音域/原速/`<= 3` 复音守卫、FlameStudios Gibson Les Paul 真琴采样与 100% 线性零互调失真 `cabBus` 守卫、乐器排序、纯净原声零气声噪点与竹笛/圆号单音守卫、舞台无遗留 `Math.PI` 镜像、竹笛/圆号指法掩码真值、乐谱虚拟分页、Blender 压缩/去镜像/场馆脚本防线与交接文档 `.gitignore` 隔离）：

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
| **拖拽 `.mid` 文件** | 外部曲谱导入 | 将本地 `.mid / .midi` 拖入窗口即刻解析并加载至 3D 舞台、同步乐谱与多轨混音台 |
| **外接 MIDI 键盘** | Web MIDI 硬件 | 支持多设备热插拔，完整响应力度、三踏板（`CC64/66/67`）、调制轮（`CC1`）与弯音轮 |

---

## 五、资产重建管线（Blender & 采样）

- **重建全部或指定 3D 乐器模型**（需 Blender 5.2+，内置 `mirror_scene_y()` 去镜像校准与自动 Draco + WebP 压缩导出）：
  ```bash
  blender --background --python build_3d_instruments.py
  # 仅重建指定乐器（如 grand_piano 与 guzheng）：
  blender --background --python build_3d_instruments.py -- --only piano guzheng
  ```
- **校验 / 重新拉取 132 个实录音频采样**（需 Python 3 与 `ffmpeg`，内置退避重试与峰值母带响度校准）：
  ```bash
  python download_samples.py
  ```

---

## 六、开源致谢与许可

- **Three.js (`0.187.0`)**：WebGL2 PBR 渲染管线、`GLTFLoader`、`DRACOLoader`、`InstancedMesh` 与 `OrbitControls`。
- **Salamander Grand Piano v3**：Yamaha C5 48kHz/24-bit 音乐会三角钢琴无损母带多采样。
- **FlameStudios (Gary Campion, GPLv3)**：`FS Gibson Les Paul Electric Guitar Neck Pickup Direct In` 真琴录音室多采样。
- **FluidR3_GM、MusyngKite SoundFonts & LenweSaralonde/MusicianExtended**：小提琴、交响竖琴、纯正中国古筝、法国圆号与中国竹笛开源实录音源。
- **许可协议**：本项目采用 [MIT License](./LICENSE) 开源。
