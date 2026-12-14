# 穹音 3D 乐器工坊 · QuYin 3D Instrument Workshop

基于 **Three.js（本地离线托管）+ Web Audio API + Web MIDI API + Basic Pitch 离线 AI 扒谱（TF.js WebGL / 本地 ONNXRuntime 双模）+ IndexedDB 本地永久曲库 + PWA** 与 **Blender 5.2+ 程序化 PBR 建模** 构建的浏览器端 3D 交互式音乐会舞台与音乐创作工坊（**V07.21**）。无需任何前端构建工具即可在桌面与移动端浏览器中直接运行，集成 **8 套带法线与 ORM 贴图的 3D 乐器**、**6 座 3D 演奏厅场景（首屏乐器优先渲染 + 10-bit Draco WASM 加速 + 场馆专属 PMREM 环境反射 + 一键 76 项离线缓存）**、**143 个全音域真乐器实录采样（含 Versilian Virtuosity 多麦位 24-bit 原声鼓组与 Gibson Les Paul 琴桥双线圈 + Marshall JCM800 / Boss BD-2 + 实测双麦 Celestion V30 箱体卷积）**、**MP3 / WAV / FLAC / M4A 音频拖入 AI 自动扒谱与 `.mid` 原生 IndexedDB「我的导入」永久曲库**、**25 首精选曲库**、**多乐器同台合奏**、**黑白全键直弹与顺手快捷键**、**文字简谱与和弦快写器**、**5 风格智能伴奏**、**3D 麦克风实时调音与原声跟弹**、**音乐会节目单连播**、**一人乐队量化 Looper** 以及 **WAV / 16:9 & 9:16 音画视频 / MIDI 导出**。

- **在线体验（GitHub Pages）**：https://sherlockyzz.github.io/quyin-3d-workshop/
- **仓库地址**：https://github.com/SherlockYzz/quyin-3d-workshop

<p align="center">
  <img src="./docs/screenshots/hero.jpg" alt="穹音 3D 乐器工坊主界面" width="100%" />
</p>

---

## 一、核心功能介绍

### 1. 八件 3D 乐器与实时物理联动

全部 8 套 `.glb` 模型由 [`build_3d_instruments.py`](./build_3d_instruments.py) 通过纯 Python `bmesh` 几何构造与 NumPy PBR（**程序化 Sobel 法线贴图 + glTF 2.0 ORM 环境光遮蔽/粗糙度/金属度贴图**）烘焙生成，全局启用 **背面剔除（0 个冗余 `doubleSided`、0 个无效 `texCoord: -1`）**、**静态按材质合批（Draw Call 减半）** 与 Draco + WebP 压缩（8 套模型总计 **1168.9 KB**），落地基准统一为 `ground_z = 0.0`。主界面顶栏按 **钢琴 → 竖琴 → 小提琴 → 竹笛 → 吉他 → 古筝 → 圆号 → 架子鼓** 顺序居中排布，演奏时会驱动对应的机械与指法动作：

| 乐器 | 模型文件与体积 | 实录音源与采样覆盖 | 3D 建模结构与实时物理联动 |
| :--- | :--- | :--- | :--- |
| **音乐会三角钢琴** | `assets/grand_piano.glb`<br>（202.7 KB） | Salamander Grand Piano v3<br>48kHz/24-bit 母带实录<br>`A0–C8`（30 点） | 物理正向排布（左低音 `A0` → 右高音 `C8`、8 倍细分+倒角 S 曲线漆面琴体、法线+ORM 乌木漆面与云杉音板）；88 枚倒角 L 缺口独立铰链琴键采用 **2 共享静态材质 + 16 槽发光材质池**；**单 Draw Call `THREE.InstancedMesh` 88 枚联动击弦羊毛琴槌**与琴弦共鸣微光；支持 **三踏板 3D 直接点击与联动** |
| **交响踏板竖琴** | `assets/harp_lyre.glb`<br>（118.6 KB） | FluidR3_GM Orchestral Harp<br>`C2–C6`（17 点） | 28 根红（C）/ 蓝（F）/ 金分色琴弦（共享 3 材质 + 沿弦胶囊碰撞盒）、16 槽鎏金法线立柱、新古典琴冠与 7 枚黄铜踏板；支持横向滑奏扫弦触发音乐厅琶音 |
| **标准小提琴** | `assets/violin.glb`<br>（122.3 KB） | MusyngKite Violin<br>`C3–C7`（17 点） | Stradivari 4/4 高精度 `42×13` 拱形云杉面板与虎纹枫木法线/ORM 琴体、F 孔、雕刻琴码与乌木指板；演奏时 G/D/A/E 四弦震颤、Pernambuco 琴弓按 **真实换弦俯仰倾角** 交替推拉，并实时呈现 **左手声学按弦光点** 与空弦琴枕微光 |
| **六孔中国竹笛** | `assets/dizi.glb`<br>（108.9 KB） | MusicianExtended Dizi<br>6 秒中国竹笛实录<br>`C3–C7`（17 点） | 自适应高密度竹节环苦竹竹管（竹纤维法线+ORM）、两端牛角护套、朱红丝线缠线与红木流苏展示架；支持 **C 调「筒音作 5」/「筒音作 2」双指法体系**、6 枚半透明玉金 **3D 实体按孔指垫** 与原地微震反光芦苇笛膜 |
| **黑金电吉他（Les Paul）** | `assets/guitar.glb`<br>（196.6 KB） | FlameStudios Gibson Les Paul **Bridge 琴桥拾音器** DI 实录<br>8× 过采样 Marshall JCM800 / Boss BD-2 + **实测双麦 4×12 Celestion V30** 箱体卷积<br>`E2–E6`（17 点） | 致敬经典黑金 Les Paul Custom 单切角雕面漆体（漆面/乌木指板/24K 鎏金硬件法线+ORM + 选择性清漆）、5 层复古包边、双金壳双线圈拾音器、Tune-o-matic 琴桥与 22 品珍珠贝块品记；实时端采用 **100% 线性零互调失真（Zero-IMD）`cabBus` 总线**、**Twin-Guitar 立体声舞台声像（主音右偏 `+0.16` / 节奏左偏 `-0.26`）** 与 6 弦按品发光点 |
| **红木古筝** | `assets/guzheng.glb`<br>（122.2 KB） | MusicianExtended Guzheng<br>纯正中国古筝实录<br>`C2–C6`（17 点） | 物理正向排布、`22×14` 烤焦泡桐弧面法线/ORM 面板与红木雕刻首尾、21 枚 S 曲雁柱与共享分色琴弦；支持 **C / D / G 五声定弦切换**、**一键五声刮奏**、**按音滑音**、**高频摇指** 与快速滑奏同弦阻尼 |
| **双排法国圆号** | `assets/french_horn.glb`<br>（101.7 KB） | FluidR3_GM French Horn<br>`C2–C6`（17 点） | 连续扫掠吹管与 1.4 圈拉丝黄铜法线/ORM 主管、指数扩散喇叭口、缝线荔枝纹皮革法线护手与天鹅绒琴架；支持 **F 调实音 12 半音真实三转阀组合下压联动** |
| **黑金音乐会原声架子鼓** | `assets/drum_kit.glb`<br>（195.8 KB） | **Versilian Studios Virtuosity Drums**<br>波士顿现场 24-bit FLAC 多麦位实录（近麦 + 立体声顶麦 + 厅堂麦，11 声部） | 黑漆鎏金箍 5 鼓 4 镲标准音乐会鼓组（已修复封闭底面共鸣鼓皮 + 磨砂涂白鼓面法线 + **同心车削锤纹 B20 青铜镲片径向法线+ORM**）；全套 11 声部配合 `percussionKit` 物理联动与踩镲物理制音 Choke |

<table>
  <tr>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_piano.jpg" alt="音乐会三角钢琴" width="100%" /><br/><sub>音乐会三角钢琴</sub></td>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_harp.jpg" alt="交响踏板竖琴" width="100%" /><br/><sub>交响踏板竖琴</sub></td>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_violin.jpg" alt="标准小提琴" width="100%" /><br/><sub>标准小提琴</sub></td>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_dizi.jpg" alt="六孔中国竹笛" width="100%" /><br/><sub>六孔中国竹笛</sub></td>
  </tr>
  <tr>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_guitar.jpg" alt="黑金电吉他" width="100%" /><br/><sub>黑金电吉他（Les Paul）</sub></td>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_guzheng.jpg" alt="红木古筝" width="100%" /><br/><sub>红木古筝</sub></td>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_horn.jpg" alt="双排法国圆号" width="100%" /><br/><sub>双排法国圆号</sub></td>
    <td width="25%" align="center"><img src="./docs/screenshots/inst_drums.jpg" alt="黑金原声架子鼓" width="100%" /><br/><sub>黑金原声架子鼓</sub></td>
  </tr>
</table>

### 2. 简洁界面交互与多种演奏方式

- **稳定居中的顶栏与快捷控制**：桌面端顶栏将 8 乐器导航条 `.inst-nav` 居中固定（演奏中不晃动偏移），右侧集成 **顶栏主音量/混响/明亮度/移调一键浮层（`#volumePopover`）**、同步乐谱开关、创作工具菜单与控制台抽屉开关；演奏控制卡片支持 **上一曲 / 下一曲 / 播放模式循环（单曲 / 顺序连播 / 单曲循环）**，右侧曲库列表配备最小可视高度保护，切换分类、乐器或播放曲目时始终稳定可见。
- **多方式演奏同步、黑白全键直弹与无滚动琴键**：支持电脑键盘默认 **黑白全键直弹（`Q~P` / `Z~M` 白键 + `2 3 5 6 7 9 0` / `S D G H J` 黑键无需 `Shift` 直弹）** 并支持底栏一键切换 **简谱 21 键** 布局（架子鼓模式下自动映射为 10 键鼓件敲击）；底部 2D 虚拟琴键支持 **36 键 100% 满宽无留白** / **桌面端 `>= 900px` 88 全键一屏全显零横向滚动条**（同步标注黑白键键位，支持按住拖动连续滑奏与纵向触点力度感应）、3D 舞台模型直接点击 / 滑奏，以及 Chrome / Edge 即插即用的 **Web MIDI 硬件键盘**（完整响应力度、`CC64` 延音、`CC66` 保持、`CC67` 柔音、`CC1` 调制轮揉弦与 `0xE0` 弯音轮）。无论是否开启全局移调，3D 按键视觉与实际发声音高始终严格一一对应。
- **和弦、音阶与乐器专属技法**：
  - **一键和弦伴奏垫（Golden-8）**：提供 `I / V / vi / iii / IV / ii / V7 / IVmaj7` 八个常用和弦垫，支持 **扫弦琶音** 与 **柱式和弦** 切换，并可实时驱动智能伴奏引擎和声进行。
  - **音阶高亮与调内安全锁（Scale Lock）**：内置自然大调、自然小调、中国五声宫调式、东方都节调式与布鲁斯蓝调 5 种音阶引导，开启后自动将调外音量化吸附至调内安全音。
  - **乐器专属技法与触感**：提供柔触 / 标准 / 强奏 3 档触键力度曲线、揉弦 / 气颤深度调节，吉他一键六弦扫弦与滑音，竹笛双指法快捷切换，古筝五声刮奏、按音滑音与摇指连弹控制条。

### 3. 真实采样音频引擎与多乐器同台合奏

- **143 点真乐器实录采样、核心采样快速加载与防破音处理**：全部 8 件乐器精选 **5–6 枚核心采样锚点** 配合 `<link rel="modulepreload">` 实现快速首屏就绪与后台低优先级补全其余音高；首次点击琴键自动将最近采样排入解码队列第 1 位（`prioritizeNoteDecode`）；全部乐器经逐声道去直流 + 26Hz 次声波高通滤波、无阶跃 `setTargetAtTime` 平滑起落包络与无冲击扩散混响处理；主音量默认 **120%**、上限 **180%**，经动态限幅器 + 2× 过采样软削波天花板（`-0.13 dBFS`）保障高音量下不易破音。
- **电吉他与原声鼓组专项声学管线**：
  - **电吉他（Les Paul）**：离线端将 FlameStudios Gibson Les Paul 琴桥拾音器实录经 8× 过采样 Marshall JCM800 / Boss BD-2 电子管饱和与实测双麦 4×12 Celestion V30 音箱脉冲卷积母带处理；实时端走 **100% 线性零互调失真（Zero-IMD）立体声 `cabBus`**，配合 Twin-Guitar 主奏/节奏独立声道与声像（`+0.16` / `-0.26`）、交替拨弦微动态与延迟自然揉弦，和弦与双吉他织体清澈凌厉。
  - **原声架子鼓（Virtuosity Drums）**：11 声部统一采自波士顿实录枫木鼓组（近麦 + 立体声顶麦 + 厅堂麦相位融合），具备真实立体声鼓位声像、微音分 Round-Robin 防机械感与闭踩镲物理制音（Hi-Hat Choke）。
  - **管弦与民乐物理声学**：竹笛与圆号内置多轨主旋律轨锁定 + 单轨声部连续性追踪 + 整曲一致舒适音域归位；小提琴采用双音复音上限；古筝采用同弦轻阻尼防快速刮奏浑浊。
- **声场混响与声学调律**：内置 **音乐厅（1.75s 温暖早期反射）**、**木质琴房**、**海滨露天（按需海浪底噪）** 三种脉冲响应声场，支持 **440Hz / 432Hz / 415Hz** 基准音高与 **十二平均律 / 五度相生律（Pythagorean）** 实时切换。
- **多乐器同台交响合奏与多轨混音台**：
  - **顶栏多选合奏模式**：支持任意多选 2–8 件 3D 乐器同台弧形编排演奏（含原声架子鼓自动编配律动），提供 **交响分部 / 全员齐奏** 双模式、一键编组预设、3D 舞台方位立体声声像映射与逐声部独立音量平衡；音频引擎采用 **全局实时声部上限管控（桌面 42 / 移动 26）+ 无咔嗒优先级抢占 + 乐器共享音色/混响总线 + 全节点自动断开回收**，确保 8 件乐器高密度长时间合奏与切回独奏均保持零杂音、零节点泄漏。
  - **多轨 MIDI 混音台（Track Mixer）与双音色叠音**：支持任意内置或外部 `.mid` 逐轨静音（`M`）/ 独奏（`S`）/ 自由指定 8 件乐器音色，以及交响双音色叠音与独立通道高精度节拍器（Tap Tempo）。

<p align="center">
  <img src="./docs/screenshots/ensemble.jpg" alt="多乐器同台合奏" width="90%" /><br/>
  <sub>多乐器同台弧形编排合奏效果</sub>
</p>

### 4. 精选曲库、同步乐谱与创作练习工具

- **MP3 / WAV / FLAC / M4A 音频 AI 自动扒谱与 `.mid` 原生 IndexedDB「我的导入」永久曲库（V07.21）**：
  - **双模识别引擎**：支持直接点击「导入音频/MIDI」或整页拖拽 `.mp3 / .wav / .flac / .ogg / .m4a / .aac / .webm`：
    - **纯浏览器离线模式（零依赖，GitHub Pages 直接可用）**：按需懒加载本地托管的 **Spotify Basic Pitch（Apache-2.0）+ TensorFlow.js WebGL GPU（全量仅 ~1.99 MB，不占首屏）**，内置**静音门控动态均衡 + 局部密度自适应解码器（稀疏弱音段自动补全不漏音，密集和弦/琶音段自动抑制尾音重触发与泛音幽灵）**，浏览器端完成全音域复音识别、Krumhansl-Schmuckler 调式估算、BPM 拍速估算与鼓点通道提取，支持随时取消。
    - **本地工作站增强模式（`serve_workshop.py` 自动探测）**：自动连接本机 Python C++ **ONNXRuntime Basic Pitch + 频率选择性保瞬态 HPSS 谐波/打击乐分离 + 密度自适应解码器**（自动拆分主旋律轨 + GM Ch.10 原声架子鼓轨，检出鼓轨自动开启 `[主奏乐器 + 架子鼓]` 实时双人合奏）；可选运行 `python scripts/install_gpu_transcriber.py` 扩展 CUDA GPU 钢琴踏板精细模型与 Demucs 分轨。
  - **「我的导入」IndexedDB 永久曲库（`quyin_3d_workshop_v1` / `user_midis`）**：
    - 每次按钮选择或拖拽导入 `.mid / .midi` 自动静默保存原始 `ArrayBuffer` 与完整元数据（`id / title / fileName / savedAt / bpm / beatsPerBar / keySig / durationMs / inst / sizeBytes`），同名同字节文件自动覆盖去重；隐私模式或存储配额受限时自动降级为当次内存播放不阻断演奏。
    - 页面刷新或重开后自动恢复至右侧抽屉「我的导入 (N)」分类并在「全部」视图以低调「本地」徽标展示，同时同步接入乐谱选曲下拉框 `#scorePieceSelect` 及上一首 / 下一首 / 连播队列；支持一键按保存乐器开演、行内重命名、二次轻确认删除及 AI 扒谱单曲 `.mid` 导出。
- **25 首精选曲库（21 份核验 `.mid` + 4 首内置精选）+ 任意 `.mid` 拖拽导入**：覆盖钢琴、吉他、打击乐、民乐、管弦五大分类与全部 8 件乐器，含 6 首双轨精编动漫摇滚电吉他名曲——**《孤独摇滚！》**《青春情结》《若能化作星座》《吉他与孤独与蓝色星球》与 **《轻音少女！》**《轻飘飘时间》《相遇天使》《Utauyo!! MIRACLE》——以及古典、影视、国风与原声架子鼓律动示范曲。
- **虚拟分页双模式同步乐谱、分轨跟弹与听音训练**：简谱支持按小节虚拟分页与首调/固定调切换，五线谱支持 SVG 左侧固定谱号与横向平滑跟随；支持 `0.50x–1.50x` 变速、A-B 区间循环、分声部等待跟弹与错音难点一键循环；交互式听音训练支持单音、音程与和弦听辨并支持键盘、琴键、MIDI 或麦克风作答。
- **文字简谱快写、智能伴奏、3D 麦克风调音与音乐会节目单**：
  - **文字简谱与和弦快写器（`#jianpuDialog`）**：支持 `1–7`、`0` 休止、高低八度（`'` / `,`）、升降号、八分/十六分时值、延音线及低音区多声部和弦（如 `[1, 5, 1 3 5 1']`），可一键 3D 舞台演奏、写入 Looper 或导出标准 `.mid`。
  - **5 风格智能伴奏引擎（Auto-Arranger）**：内置流行抒情、动漫摇滚、爵士摇摆、国风雅乐、华尔兹 5 种风格，实时响应和弦垫/键盘和声并支持加花（Fill-In）与和弦锁定。
  - **3D 麦克风实时调音与原声跟弹（YIN Pitch Tuner）**：纯前端低延迟音高检测与 ±50 音分指针表，可将真琴或人声识别音高实时桥接至跟弹等待模式与听音训练。
  - **音乐会节目单连播**：内置东方诗韵、古典浪漫、轻音燃曲 Live 三套精选节目单，支持自定义增曲与幕间标题转场自动连演。
- **一人乐队量化 Looper、三格式成片导出与 6 座 3D 演奏厅**：
  - 支持 2 / 4 / 8 小节跨边界前瞻叠录与 `1/8`、`1/16` 拍节奏量化，以及 **AudioWorklet 无损立体声 WAV**、**16:9 横屏 & 9:16 竖屏音画视频导出（`#exportStudioDialog`，含金边片头水印、对称频谱条与实时和弦字幕）**、**标准多轨 `.mid`** 与 URL Hash 舞台配方分享。
  - 内置 **6 座 Blender 程序化构建的 3D 演奏厅**（10-bit Draco 法线 + 全场馆法线/ORM 贴图 + WebP 总计 **744.3 KB**，首屏仅载入当前场馆 + **场馆专属 PMREM 环境反射 + 移动端/桌面端显存 LRU 自动回收 + 空闲自动 30fps 省电**）：**绯红殿**（暗纹歌剧大理石、黑曜石砌块与绯红天鹅绒法线/ORM 贴图）、**胧月樱**、**镜星海**、**青绿亭**、**落樱阁**、**书韵殿**；支持 4 组预设机位、匀速环绕、智能导演切镜、带一键退出状态栏的 3D 结构导览热点与全端自适应 PWA 离线体验。

<table>
  <tr>
    <td width="33%" align="center"><img src="./docs/screenshots/venue_phrolova_opera.jpg" alt="绯红殿" width="100%" /><br/><sub>绯红殿</sub></td>
    <td width="33%" align="center"><img src="./docs/screenshots/venue_moonlit_sakura.jpg" alt="胧月樱" width="100%" /><br/><sub>胧月樱</sub></td>
    <td width="33%" align="center"><img src="./docs/screenshots/venue_mirror_lake.jpg" alt="镜星海" width="100%" /><br/><sub>镜星海</sub></td>
  </tr>
  <tr>
    <td width="33%" align="center"><img src="./docs/screenshots/venue_qinglv_pavilion.jpg" alt="青绿亭" width="100%" /><br/><sub>青绿亭</sub></td>
    <td width="33%" align="center"><img src="./docs/screenshots/venue_spring_sakura.jpg" alt="落樱阁" width="100%" /><br/><sub>落樱阁</sub></td>
    <td width="33%" align="center"><img src="./docs/screenshots/venue_baroque_library.jpg" alt="书韵殿" width="100%" /><br/><sub>书韵殿</sub></td>
  </tr>
</table>

  - **移动端与网页端快速加载优化**：不降画质与精度，通过 `<link rel="preload">` 并行预拉取核心钢琴、默认场馆与 Draco WASM 解码器（强制纯 WASM 解码，不拉取 512 KB `draco_decoder.js` 回退文件，移动端 Worker 限流为 1），采用 **首屏乐器优先启动**、按需选择性投射阴影（跳过琴键/琴弦/调音钉，削减 ~60% 阴影通道顶点消耗）、悬停/触摸预拉取，并在 **「工具 ▾ → 离线预存全部模型（手机秒开）」** 中支持一键批量预存全部 8 套乐器 GLB、6 座演奏厅 GLB、41 个核心采样与 21 首内置 `.mid` 至本地缓存（共 **76 项资源**）。

---

## 二、系统与代码架构

### 1. 架构设计原则

1. **零构建原生 ES Modules（No-Bundler）**：不依赖 Webpack / Vite / npm 运行时打包，通过标准 `<script type="importmap">` 与 `<link rel="modulepreload">` 直连本地托管的 `./vendor/three/`，将核心源码严格控制在 **22 个高内聚 ES 模块（`<= 22` 红线）** 与 **单文件 `@layer` CSS（`css/workshop.css`）**。
2. **数据驱动 + 策略化可扩展架构**：
   - 全部 8 件乐器的模型路径、相机机位、5–6 锚点核心采样表、声学包络 / EQ / `cabBus` / `twinGuitar` 配方、指法表、导览热点与 `rigConfig` 统一声明在 [`js/instruments/defs.js`](./js/instruments/defs.js)，经由 [`js/instruments/registry.js`](./js/instruments/registry.js) 驱动音频、3D 舞台及全部前端乐器控件。
   - [`js/stage/instrument-rigs.js`](./js/stage/instrument-rigs.js) 采用可注册策略引擎 `RIG_STRATEGIES` + `registerRigStrategy(type, handler)`，内置 `keyboard88`、`pluckedStrings`、`frettedStrings`、`fluteHoles`、`brassValves`、`bowedStrings`、`percussionKit` 七类通用机械联动策略。
3. **创作套件与原生 Top-Layer 交互**：
   - 采用原生 `<div popover="auto">` 锚点浮层（场馆 / 机位 / 顶栏音量 / 创作工具）与 `<dialog closedby="any">` 模态框（音频 AI 扒谱 / 简谱快写 / 成片导出 / 快捷键百科），配合右侧三页签抽屉（**曲库 / 创作 / 音效**，`inert` 无障碍隔离）实现全端零截断、零横向溢出体验。
4. **无损分级离线缓存与生命周期收口**：所有第三方依赖（Three.js `0.187.0`、Draco WASM 与 Spotify Basic Pitch 离线模型权重）全部离线收纳于 `vendor/`，配合 `sw.js`（`quyin-workshop-v07.21`）实施分层缓存：`SHELL_PRECACHE` 仅预缓存核心壳层、全部 22 个 JS 模块、Draco WASM 解码器、默认场馆（`phrolova_opera.glb`）、默认钢琴（`grand_piano.glb`）及钢琴 6 枚核心采样；其余场馆、乐器模型、143 点实录采样、21 首内置 `.mid` 与 Basic Pitch AI 权重按需走 Runtime Cache-First，同时支持通过 `CACHE_ALL_ASSETS` 一键离线预存全套 **76 项**核心资源包。

### 2. 系统总体架构图

```mermaid
flowchart TB
  subgraph InputLayer["统一输入与交互层"]
    KBD["电脑键盘 / 2D 满宽与88键滑奏 / 10键鼓垫"]
    PADS["Golden-8 和弦垫 / 技法条 / 听音作答"]
    WMIDI["Web MIDI 硬件外设 / 3D 麦克风拾音"]
    RAY["3D 模型 Hitbox 与三踏板点击"]
  end

  subgraph CoreLayer["主控协调与插件注册层"]
    APP["js/app.js (输入路由 · 0px漂移顶栏 · 实音同步 · 持久化 · AbortController)"]
    REG["js/instruments/registry.js + defs.js (8 乐器描述符 · 5-6锚点采样 · rigConfig)"]
    CONST["js/constants.js (音阶量化 · 律制 · 定弦 · 鼓组映射 · 6 座舞台主题)"]
  end

  subgraph EngineLayer["核心引擎与创作工坊层"]
    CLOCK["js/midi/playback-clock.js (Web Audio 前瞻时钟 · 多轨混音 · 交响编排 · 跟弹评分)"]
    SMF["js/midi/smf-parser.js + user-midi-store.js + audio-transcriber.js + repertoire.js + jianpu-parser.js (SMF解析 · IDB永久库 · AI扒谱 · 25首曲库 · 简谱)"]
    AUDIO["js/audio/audio-engine.js + arranger.js + pitch-tuner.js (143采样 · Zero-IMD吉他 · 5风格伴奏 · YIN调音)"]
    REC["js/audio/recorders.js (WAV Worklet · 16:9/9:16 音画合成 · 量化 Looper · SMF 编码)"]
    STAGE["js/stage/stage-3d.js + stage-venues.js + instrument-rigs.js (Three.js 舞台 · 场馆IBL · 显存LRU · 7类Rig策略)"]
    UI["js/ui/ (score-renderer · waterfall · track-mixer · ear-trainer · studio-modals)"]
  end

  subgraph OfflineLayer["离线托管与资产层"]
    VENDOR["vendor/ (Three.js 0.187.0 + Draco WASM + Basic Pitch 离线 AI 模型)"]
    ASSETS["assets/ (8 套法线/ORM 乐器 GLB · 6 座演奏厅 GLB · 143 实录 MP3 · 21 首标准 MID)"]
    PWA["manifest.webmanifest + sw.js (quyin-workshop-v07.21 分层精简预缓存 + 76 项全量离线预存)"]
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
| [`js/app.js`](./js/app.js) | 应用入口协调层 | 聚合键盘、2D 琴键（含移动端触控滑奏与 10 键鼓垫）、和弦垫、Web MIDI 与 3D 射线回调；维护居中 8 乐器顶栏、顶栏音量浮层、曲目上下首与播放模式、多选合奏控制、跨输入 Scale Lock 与 `v6` 偏好持久化。 |
| [`js/constants.js`](./js/constants.js) | `SCALES`<br>`DRUM_PADS`<br>`GUZHENG_TUNINGS`<br>`GUITAR_STRING_MIDIS`<br>`STAGE_THEMES`<br>`quantizeMidiToScale` | 集中定义键盘与鼓组键位映射、5 种音阶量化、5–6 锚点核心采样表、古筝五声定弦、吉他六弦标准定弦、440/432/415Hz 与五度相生律音分偏移、力度曲线及 6 座舞台主题。 |
| [`js/instruments/defs.js`](./js/instruments/defs.js)<br>[`js/instruments/registry.js`](./js/instruments/registry.js) | `BUILTIN_INSTRUMENT_DEFS`<br>`DIZI_FINGERING_MODES`<br>`HORN_VALVE_MASKS`<br>`listInstruments`<br>`registerInstrument` | 8 件乐器的统一配置文件（钢琴→竖琴→小提琴→竹笛→吉他→古筝→圆号→架子鼓）：声明元数据、采样点表、声学与 `cabBus`/`twinGuitar` 配方、4 组相机机位、`rigConfig` 策略参数、竹笛双指法、圆号三转阀掩码与 3D 导览热点。 |
| [`js/audio/audio-engine.js`](./js/audio/audio-engine.js) | `ConcertAudioEngine` | 5–6 锚点快速预拉取与首键优先解码；26Hz 去直流高通 + 动态限幅 + 2× 过采样软削波主总线；100% 线性零互调失真吉他 `cabBus`、Twin-Guitar 立体声舞台声像、交替拨弦微动态、安全延迟揉弦与 `scheduleStopOnce` 生命周期保护；Virtuosity 11 声部鼓组与踩镲制音；多乐器同台合奏响度自适应、三踏板、IR 混响与独立节拍器。 |
| [`js/audio/arranger.js`](./js/audio/arranger.js)<br>[`js/audio/pitch-tuner.js`](./js/audio/pitch-tuner.js) | `AutoArrangerEngine`<br>`ARRANGER_STYLES`<br>`MicPitchTuner` | 5 风格智能伴奏引擎（支持实时和声追踪、加花 Fill-In 与和弦锁定）及纯前端 YIN 自相关麦克风实时调音与原声跟弹/听音桥接。 |
| [`js/audio/recorders.js`](./js/audio/recorders.js) | `RECORDER_WORKLET_CODE`<br>`encodeStereoWav`<br>`StageVideoRecorder`<br>`encodeSmfMidi`<br>`MultiTrackLooper` | 提供不阻塞主线程的 Transferable WAV Worklet、16:9 / 9:16 60fps 音画合成录屏器、SMF Type 1 二进制编码器，以及支持跨循环边界无缝前瞻与 `1/8`、`1/16` 节奏量化的多轨 Looper。 |
| [`js/midi/smf-parser.js`](./js/midi/smf-parser.js)<br>[`js/midi/user-midi-store.js`](./js/midi/user-midi-store.js)<br>[`js/midi/audio-transcriber.js`](./js/midi/audio-transcriber.js)<br>[`js/midi/repertoire.js`](./js/midi/repertoire.js)<br>[`js/midi/jianpu-parser.js`](./js/midi/jianpu-parser.js) | `parseMidiFile`<br>`saveUserMidi`<br>`renameUserMidi`<br>`deleteUserMidi`<br>`transcribeAudioFile`<br>`BUILTIN_MIDIS`<br>`parseJianpuText` | 完整解析 SMF Type 0/1 音轨（含变速表 `tempoMap`、跨轨去重与 GM 鼓轨识别）、原生 IndexedDB（`quyin_3d_workshop_v1` / `user_midis`）本地 `.mid` 二进制持久化与隐私降级、双模 MP3/WAV AI 扒谱引擎（纯浏览器 Basic Pitch TF.js WebGL + 本地 ONNXRuntime/HPSS API）、25 首精选曲库及文字简谱解析器。 |
| [`js/midi/playback-clock.js`](./js/midi/playback-clock.js) | `MidiPlaybackClock` | 25ms 周期 + 75ms Lookahead 前瞻调度器（锚定 `audioCtx.currentTime`），内置交响分部 / 全员齐奏编排、Twin-Guitar 角色分配、鼓组自动律动编配、单音乐器主旋律规划、多轨混音路由、变速、A-B 循环与分轨跟弹等待评分。 |
| [`js/stage/stage-3d.js`](./js/stage/stage-3d.js)<br>[`js/stage/stage-venues.js`](./js/stage/stage-venues.js)<br>[`js/stage/instrument-rigs.js`](./js/stage/instrument-rigs.js) | `ConcertStage3D`<br>`StageVenueController`<br>`InstrumentRigController`<br>`RIG_STRATEGIES` | 管理 WebGL2 场景、6 座场馆专属 PMREM 环境反射、选择性阴影投射、2–8 件多乐器同台弧形编排与乐器/场馆双显存 LRU、镜面星海湖水着色器与单 Draw Call 粒子；7 类策略化 Rig 引擎（含 88 键共享发光材质池与低 GC 渲染循环）同步驱动全部在场 3D 乐器机械联动。 |
| [`js/ui/score-renderer.js`](./js/ui/score-renderer.js)<br>[`js/ui/waterfall.js`](./js/ui/waterfall.js)<br>[`js/ui/track-mixer.js`](./js/ui/track-mixer.js)<br>[`js/ui/ear-trainer.js`](./js/ui/ear-trainer.js)<br>[`js/ui/studio-modals.js`](./js/ui/studio-modals.js) | `ScoreRenderer`<br>`WaterfallVisualizer`<br>`TrackMixerUI`<br>`EarTrainerUI`<br>`createStudioController` | 虚拟分页简谱（随键盘布局动态切换标签）与 112px 完整加线固定谱号 SVG 五线谱、静止帧缓存瀑布流、多轨混音台、三模式听音训练，以及简谱快写、音画导出弹窗、音乐会节目单连播与伴奏/调音 UI 控制器。 |
| [`css/workshop.css`](./css/workshop.css) | 分层样式表（`@layer`） | 采用 `reset / tokens / layout / components / overlays / responsive` 六层架构；合成器 `transform` 动效、完整 Firefox 滑块样式、原生 `:modal` 滚动锁定与选择性 `prefers-reduced-motion` 支持，保障全端零截断、零层叠穿透与零横向溢出。 |
| [`sw.js`](./sw.js) & [`manifest.webmanifest`](./manifest.webmanifest) | PWA 分层离线层（`quyin-workshop-v07.21`） | 安装阶段仅预缓存核心壳层、全部 22 个 JS 模块、Draco WASM、默认场馆、默认钢琴及 6 枚钢琴核心采样；支持 `CACHE_ALL_ASSETS` 一键预存 76 项离线资源（8 乐器 GLB + 6 场馆 GLB + 41 核心采样 + 21 内置 MIDI）；Basic Pitch AI 权重按需懒缓存，文本壳层采用 `event.waitUntil` 保护的 Stale-While-Revalidate。 |

### 4. 插件化扩展新乐器指南

借助 `js/instruments/` 动态注册表与 `RIG_STRATEGIES` 策略化 Rig 引擎，接入新乐器（如二胡、大提琴、琵琶、萨克斯）无需改动主控 HTML 或核心引擎逻辑，仅需 2 步：

1. **生成模型与采样**：在 `build_3d_instruments.py` 中新增建模函数并导出至 `assets/<id>.glb`，在 `assets/samples/<id>/` 放入对应实录 `.mp3`。
2. **注册乐器描述符**：在 `js/instruments/defs.js` 的 `BUILTIN_INSTRUMENT_DEFS` 中追加配置（或运行时调用 `registerInstrument(def)`），声明 `id`、`modelUrl`、`samples`（含 5–6 枚 `core` 锚点）、`acoustics`、`cameras`、`hotspots` 以及 `rigConfig`（复用现有 7 类策略或调用 `registerRigStrategy` 注册新策略）——前端切换标签、叠音、伴奏与混音台选项将自动生成。

### 5. 目录结构

```text
quyin-3d-workshop/
├── index.html                      # 语义化页面壳、modulepreload、Native Popover/Dialog 与本地 ImportMap
├── manifest.webmanifest            # PWA 应用清单
├── sw.js                           # 分层策略离线 Service Worker (quyin-workshop-v07.21，76 项一键预存)
├── vendor/
│   ├── three/                      # 本地托管 Three.js 0.187.0 核心、扩展加载器与 Draco WASM 解码器
│   └── basic-pitch/                # 本地托管 Spotify Basic Pitch (Apache-2.0) TF.js + ONNX 离线权重
├── css/
│   └── workshop.css                # 单文件 @layer 主题联动玻璃态与全端响应式样式表
├── js/                             # 22 个原生 ES 模块（严格 <= 22）
│   ├── app.js                      # 主控协调层、输入路由、0px漂移顶栏、AI 扒谱与「我的导入」库、生命周期收口
│   ├── constants.js                # 音阶量化、律制、5-6 锚点采样表、鼓组映射与 6 座舞台主题常量
│   ├── instruments/
│   │   ├── defs.js                 # 8 大乐器数据描述符（机位 / 采样 / 声学 / rigConfig / 指法 / 热点）
│   │   └── registry.js             # 插件化乐器注册表 API
│   ├── audio/
│   │   ├── audio-engine.js         # 143 采样引擎、Zero-IMD 吉他总线、Virtuosity 鼓组、三踏板、混响与节拍器
│   │   ├── arranger.js             # 5 风格智能伴奏引擎（含加花 Fill 与和弦锁定）
│   │   ├── pitch-tuner.js          # 纯前端 YIN 麦克风实时调音与原声跟弹/听音桥接
│   │   └── recorders.js            # WAV Worklet、16:9/9:16 音画合成录屏、量化 Looper 与 SMF 编码器
│   ├── midi/
│   │   ├── audio-transcriber.js    # 双模 MP3/WAV AI 扒谱引擎（浏览器 Basic Pitch + 本地 API）与音频转谱存储
│   │   ├── user-midi-store.js      # 原生 IndexedDB (quyin_3d_workshop_v1 / user_midis) .mid 永久曲库与隐私降级
│   │   ├── smf-parser.js           # SMF Type 0/1 多轨解析、GM 鼓轨识别、去重与踏板润色、和弦识别
│   │   ├── repertoire.js           # 25 首精选曲库单一数据源与分类配置
│   │   ├── jianpu-parser.js        # 文字简谱与低音区多声部和弦快写解析器
│   │   └── playback-clock.js       # Web Audio 前瞻播放时钟、交响合奏编排、混音路由与跟弹评分
│   ├── stage/
│   │   ├── stage-3d.js             # Three.js 场景、场馆 PMREM IBL、选择性阴影、2-8 乐器合奏与显存 LRU
│   │   ├── stage-venues.js         # 6 座诗意 3D 演奏厅引擎、镜面星海湖水着色器与显存 LRU（<=2）
│   │   └── instrument-rigs.js      # 7 类可插拔 RIG_STRATEGIES 引擎（含 88 键共享材质池与零 GC 动画）
│   └── ui/
│       ├── score-renderer.js       # 虚拟分页简谱与 112px 固定谱号 SVG 五线谱渲染器
│       ├── waterfall.js            # 2D Canvas 音符瀑布流、静止帧缓存、实时频谱与上行光带
│       ├── track-mixer.js          # 多轨 MIDI 室内乐混音台 UI（M/S/音色路由）
│       ├── ear-trainer.js          # 交互式听音训练 UI（单音 / 音程 / 和弦）
│       └── studio-modals.js        # 简谱快写、16:9/9:16 成片导出、音乐会节目单与伴奏/调音 UI 控制器
├── assets/
│   ├── *.glb                       # 8 件法线+ORM+Draco+WebP 3D 乐器模型（总计 1168.9 KB）
│   ├── stages/*.glb                # 6 座法线+10-bit Draco 3D 演奏厅场景（总计 744.3 KB）
│   ├── icons/                      # PWA 标准光栅 PNG 应用图标（192px / 512px，支持 maskable）
│   ├── midi/                       # 21 首标准内置 SMF MIDI 乐谱
│   └── samples/                    # 143 个本地实录音频采样（piano 30 + drums 11 + 其余 6 乐器各 17）
├── docs/screenshots/               # README 乐器与演奏厅实机展示截图（16 张）
├── scripts/
│   ├── stages/                     # 5 座模块化高精场馆 Blender 构建脚本（胧月樱/镜星海/青绿亭/落樱阁/书韵殿）
│   ├── local_transcriber.py        # 本地 ONNXRuntime Basic Pitch + Librosa HPSS 旋律/鼓点双轨扒谱引擎
│   ├── install_gpu_transcriber.py  # 可选 CUDA GPU 精细钢琴/Demucs 乐队分轨一键安装向导
│   └── verify_workshop.mjs         # 30 项自动化完整性与架构守卫校验脚本
├── build_3d_instruments.py         # Blender 5.2+ 8 件乐器程序化建模（Normal+ORM+合批+去镜像）与导出脚本
├── build_3d_stages.py              # Blender 5.2+ 6 座诗意 3D 演奏厅场景生成与 10-bit Draco 导出脚本
├── download_samples.py             # 143 个实录采样拉取、Virtuosity 多麦鼓组融合与双麦 V30 Les Paul 母带脚本
├── serve_workshop.py               # 多线程开发服务器（支持 `--lan` 局域网联调与 `/api/transcribe` 本地扒谱接口）
├── 启动穹音3D乐器工坊.bat           # Windows 一键启动本地服务脚本（默认端口 19001）
├── 启动局域网预览.bat               # Windows 一键启动局域网联调脚本（0.0.0.0:19001，手机同 Wi-Fi 直连）
├── LICENSE                         # 源码可见·禁止商用与独立再发布许可（支持本地二创并提交 PR）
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

- **Windows 一键启动**：直接双击根目录的 **`启动穹音3D乐器工坊.bat`**，自动在 `19001` 端口启动本地服务并打开浏览器；如需同 Wi-Fi 手机/平板预览，可双击 **`启动局域网预览.bat`**。
- **命令行 / 局域网手机联调**（macOS / Linux / Windows）：
  ```bash
  # 本机访问 http://127.0.0.1:19001/
  python serve_workshop.py 19001

  # 局域网手机真机测试（自动输出局域网访问地址）
  python serve_workshop.py 19001 --lan
  ```

### 2. 自动化完整性校验

项目内置零依赖 Node.js 校验脚本，可一键验证 **30 项** 核心完整性检查（全部 JS 语法、`<= 22` 模块数量约束、单 CSS 与 `@layer` 响应优先级、零外部 CDN、本地 Three.js/Draco 与 Basic Pitch 离线 AI 权重完整性、PWA `sw.js` `quyin-workshop-v07.21` 分层预缓存与 76 项离线包、14 套 GLB 体积与 **法线/ORM/背面剔除/零 `texCoord: -1`/无残留 `assets/textures` 核验**、143 个实录采样、21 首标准 MIDI 全量解析回环与 25 首曲库标签规范、6 首动漫电吉他双轨 MIDI 洁净度、文字简谱休止符延音核验、双模音频 AI 扒谱接口与 IndexedDB `.mid` 永久库、88 键材质池与场馆 PMREM 反射、无硬编码代理与双 `.bat` 启动器、Blender 压缩与去镜像检查及交接文档 `.gitignore` 隔离）：

```bash
node scripts/verify_workshop.mjs
```

### 3. 在线官方体验

官方最新在线体验站点统一发布于：https://sherlockyzz.github.io/quyin-3d-workshop/ （源码可见，个人可在本地运行与二创；请勿利用 Fork 自行部署公开镜像或二次发布，详见下方许可协议）。

---

## 四、操作与快捷键速查

### 1. 演奏音符与踏板（默认「黑白全键」直弹）

| 操作 / 快捷键 | 控制范围 | 说明 |
| :--- | :--- | :--- |
| **`Q W E R T Y U I O P`** | 中/高音白键 `C4–E5` | 直接演奏中/高音自然音阶 |
| **`2 3` · `5 6 7` · `9 0`** | 中/高音黑键 `C#4–D#5` | 对应琴键上方位置直接演奏升半音黑键（无需按 `Shift`） |
| **`Z X C V B N M`** | 低音白键 `C3–B3` | 直接演奏低音自然音阶；架子鼓模式下映射为底鼓/军鼓/踩镲/通鼓/镲片 |
| **`S D` · `G H J`** | 低音黑键 `C#3–A#3` | 直接演奏低音区升半音黑键（无需按 `Shift`） |
| **底栏 `黑白全键 ↔ 简谱21键`** | 布局切换 | 可一键切回经典 `1~7` / `A~J` / `Q~U` / `Z~M` + `Shift` 升半音模式 |
| **`[` / `]`** | 八度移位 | 快速降低 / 升高键盘与 2D 琴键音域（`-2 ~ +2` 八度） |
| **`` ` ``（波浪键）** / **`\`（反斜杠）** | 延音踏板（`CC64`） | 按住 `` ` `` 临时踩下延音、松开释放；按 `\` 切换延音踏板锁定（ON / OFF） |

### 2. 播放、声场与舞台常用快捷键

| 操作 / 快捷键 | 控制范围 | 说明 |
| :--- | :--- | :--- |
| **`Space` 空格键** | 播放 / 暂停 | 播放或暂停当前曲目（未选曲时自动播放当前乐器默认示范曲） |
| **`,` / `.`** | 曲目切换 | 切换上一首 / 下一首曲目 |
| **`←` / `→`** | 进度 / 机位 | 已加载曲目时快退 / 快进 5 秒；未加载时切换机位（`Shift+←/→` 始终切机位） |
| **`↑` / `↓`** / **`;`** | 音量 / 静音 | 主音量增加 / 减少 `10%`（`0% ~ 180%`，全滑块联动）/ 主音频静音与恢复 |
| **`-` / `=` / `Alt+0`** | 全局移调 | 降半音 / 升半音 / 一键复位为 `0 (C调)` |
| **`Alt + 1~8`** | 切换乐器 | 按顶栏顺序直接切换 1~8 号乐器 |
| **`K` / `L` / `'`** | 常用面板 | 开关节拍器 / 控制台抽屉 / 一键和弦伴奏垫 |
| **`Alt + P` / `O` / `I`** | 乐谱与 3D 舞台 | 开关同步乐谱面板 / 3D 匀速环绕 / 3D 乐器结构导览 |
| **`Esc`** | 智能分层关闭 | 依次关闭弹窗 → 浮层 → 退出 3D 导览 → 隐藏乐谱 → 紧急止音与释放延音 |
| **`?` / `F1`** | 快捷键与百科 | 打开演奏指南、完整快捷键表与八大乐器档案弹窗 |
| **鼠标 / 触控 / 拖拽 `.mp3/.wav/.mid` / Web MIDI** | 多种演奏方式与文件导入 | 支持 3D 模型与 2D 琴键点击滑奏、拖入 `.mp3/.wav/.flac/.m4a` AI 自动扒谱成曲或拖入 `.mid` 即刻加载、Web MIDI 外设即插即用 |

---

## 五、资产重建管线（Blender & 采样）

- **重建全部或指定 3D 乐器模型**（需 Blender 5.2+，内置 `mirror_scene_y()` 去镜像校准与自动 Draco + WebP 压缩导出）：
  ```bash
  blender --background --python build_3d_instruments.py
  # 仅重建指定乐器（如 grand_piano 与 drum_kit）：
  blender --background --python build_3d_instruments.py -- --only piano drums
  ```
- **校验 / 重新拉取 143 个实录音频采样**（需 Python 3、`numpy`、`scipy` 与 `ffmpeg`，内置 Virtuosity 多麦位鼓组融合与 8× 过采样 Marshall JCM800 / Boss BD-2 + 双麦 Celestion V30 箱体卷积母带）：
  ```bash
  python download_samples.py
  ```

---

## 六、社区二创与 Pull Request 贡献指南（严选审核制）

非常欢迎各位音乐与 3D 图形爱好者 **体验本站、Fork / Clone 本仓库至本地学习与二次创作**（例如基于插件化注册表新增二胡、琵琶、大提琴、萨克斯等新乐器，或补充优质曲谱与交互优化），并通过 **Pull Request (PR)** 向本官方仓库提交你的作品，共同打磨更极致的 3D 音乐工坊！

> [!IMPORTANT]
> **PR 审核标准（必读）**：
> 为保证工坊整体的视听与建模水准，**所有 PR 均须经原作者审核通过后方可合并至主线**：
> 1. **3D 建模与材质精良**：新增乐器或场馆必须具备真实的物理比例、精细轮廓与 PBR 法线/ORM 贴图，启用背面剔除（0 冗余 `doubleSided`、0 无效 `texCoord: -1`）并满足 Draco + WebP 体积守卫。**造型敷衍、比例失调、贴图粗糙或明显低质量的建模提交将直接拒绝，不予合并**。
> 2. **声学与演奏体验过关**：配套音色须干净无爆音/底噪，音高准确，3D 物理联动（按键/弦振/按孔/阀门/鼓件）与发声严格同步。
> 3. **架构整洁与零报错**：遵循项目零构建原生 ES Modules 架构（保持 `js/` 模块数 `<= 22`、单 CSS、零外部 CDN），并在提交前完整通过 `node scripts/verify_workshop.mjs` 全部 **30 项**自动化校验。
> 4. **合并授权**：提交 PR 即视为同意原作者审核修改并将其纳入后续官方版本及官方打包发行版（获合并后将在致谢中保留贡献者署名）。

---

## 七、许可协议与开源致谢

### 1. 本项目许可协议（源码可见 · 非商业与贡献专有许可）

本项目由 **SherlockYzz（应用内署名：折木柯南）** 原创开发并保留全部版权与官方打包发行权，采用 [源码可见、非商业与社区贡献许可协议（LICENSE）](./LICENSE)：

- **✅ 允许**：访问游玩官方在线网站、查阅学习源码、下载至个人设备进行**个人非商业体验与本地二次创作**，以及通过 GitHub **Fork + Pull Request** 向本官方仓库提交贡献。
- **❌ 严禁**：
  - **严禁任何商业用途**（包括但不限于售卖、收费打包、嵌入商业产品/课程/App、广告或赞助变现）；
  - **严禁独立发布、再分发或另建公开站点**（除向本仓库提 PR 所需的 GitHub Fork 外，不得将原版或二创版本重新打包发布到其他平台，也不得自行搭建公开镜像网站对外提供服务）；
  - **严禁抹除或篡改原作者版权署名**。
- 如需商业合作或独立发行授权，请提前联系原作者获取书面许可。

### 2. 第三方开源组件与音源致谢

`vendor/` 与 `assets/samples/` 下的第三方开源依赖与实录音源各自遵循其原始开源协议：

- **Three.js (`0.187.0`)**：WebGL2 PBR 渲染管线、`GLTFLoader`、`DRACOLoader`、`InstancedMesh` 与 `OrbitControls`。
- **Salamander Grand Piano v3**：Yamaha C5 48kHz/24-bit 音乐会三角钢琴无损母带多采样。
- **FlameStudios (Gary Campion, GPLv3)**：`FS Gibson Les Paul Electric Guitar Bridge Pickup Direct In` 真琴录音室多采样（存放于 `assets/samples/guitar/`，作为独立第三方音频素材单独遵循 GPLv3；未来如需官方商业打包发行可替换为 CC0 / 自录采样）。
- **Versilian Studios — Virtuosity Drums (CC0)**：波士顿现场 24-bit FLAC 多麦位原声枫木架子鼓实录。
- **FluidR3_GM、MusyngKite SoundFonts & LenweSaralonde/MusicianExtended**：小提琴、交响竖琴、纯正中国古筝、法国圆号与中国竹笛开源实录音源。
- **Spotify Basic Pitch (Apache-2.0)** & **TensorFlow.js / ONNXRuntime**：离线端与本地端双模复音音频转 MIDI 神经网络模型。
