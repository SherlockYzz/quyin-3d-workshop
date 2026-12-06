# 穹音 3D 乐器工坊 · QuYin 3D Instrument Workshop

基于 **Three.js + Web Audio API + Web MIDI API** 与 **Blender 5.2+ LTS 程序化建模** 打造的浏览器端 3D 交互式音乐会舞台工坊。集成 **6 套高精度实物级 3D 乐器**、**103 个全音域实录声学采样**、**标准 `.mid` 乐谱解析与智能换踏板引擎**、**实时音符瀑布流** 与 **48kHz Stereo WAV 录制导出**。

---

## 核心特性

### 1. 六大高精度 Blender 5.2+ 3D 乐器（零版权外部网格依赖）
全部 6 套 `.glb` 模型由 [`build_3d_instruments.py`](./build_3d_instruments.py) 通过纯 Python `bmesh` + NumPy 烘焙 PBR 贴图生成，且每件模型均以真实接触底座落地（`ground_z = 0.0`），通过严格无穿插/无共面闪烁/无浮空网格质检（`errors = []`）：

| 乐器 | 模型文件 | 实录采样范围（点位） | 3D 精细结构与物理联动 |
| :--- | :--- | :--- | :--- |
| **音乐会三角钢琴** | `assets/grand_piano.glb` | Yamaha C5 Salamander<br>`A0–C8` 全 88 键（30 点） | 88 枚倒角 L 缺口独立下压琴键、中空曲面镜面琴壳、云杉音板、铜/钢交叉琴弦、金色铸铁弦架、弦轴钉、72 枚羊毛琴槌、谱架双页琴谱、撑杆琴盖、脚轮与三踏板（延音踏板按轴心真实铰链踩下） |
| **标准小提琴** | `assets/violin.glb` | MusyngKite Violin<br>`C3–C7`（17 点） | Stradivari 4/4 比例拱形云杉面板/虎纹枫木背侧板、F 孔、雕刻枫木琴码、螺旋琴头与 4 枚琴轴、乌木指板/拉弦板/腮托；点击或演奏时 4 根 G/D/A/E 弦发光震颤，Pernambuco 琴弓随运弓交替推拉 |
| **标准中国竹笛** | `assets/dizi.glb` | MusicianExtended Dizi<br>`C3–C7`（17 点） | 6 节苦竹竹节与中空竹管、软木笛塞、两端牛角护套、朱红丝线缠线、吹孔、半透明芦苇笛膜、6 枚错落开孔音孔、红木铜箍展示架与中国结流苏；演奏时实时高亮 6 孔指法并支持直接点击笛孔 |
| **交响踏板竖琴** | `assets/harp_lyre.glb` | Orchestral Harp<br>`C3–C6`（13 点） | 28 根红(C)/蓝(F)/金分色琴弦（配沿弦胶囊碰撞盒）、16 槽鎏金凹纹立柱、新古典琴冠、7 枚黄铜踏板与 4 只涡卷底座脚 |
| **红木古筝** | `assets/guzheng.glb` | Koto / Zither<br>`C3–C6`（13 点） | 21 根两段式琴弦（3/8/13/18 为绿弦 `C3–C6`）、21 枚沙漏形雁柱与骨质岳山、烤焦梧桐弧面面板、红木雕刻首尾、流苏与琴架 |
| **双排法国圆号** | `assets/french_horn.glb` | French Horn<br>`C3–C6`（13 点） | 连续扫掠吹管与 1.4 圈主管、指数扩散喇叭口与卷边、缝线皮革护手、银色号嘴、3 枚可动转阀刮片、U 形调音拉管、焊锡支柱与天鹅绒琴架 |

### 2. 极致性能、移动端适配与音乐厅演奏系统
- **87.8% 体积极限压缩 + 严格按需懒加载（手机端秒开）**：
  - 全套 6 件高精度 `.glb` 模型经 **Draco 几何压缩 + WebP 纹理压缩**，总大小从 `6.04 MB` 降至 **`753 KB`**（首屏钢琴仅 **`202 KB`**），同时 100% 保留全部 151 个独立可动网格节点。
  - 首屏仅加载当前乐器 3D 模型（零 103 MP3 启动并发风暴），音频采样按需分批加载（钢琴优先加载 `C3–C6` 核心音域即时可用，后台静默补全 88 全键），移动端自适应降耗 GPU 阴影与 DPR，确保手机 4G/5G 与 GitHub Pages 流畅秒开。
- **桌面 / 手机双端原生级体验与通透无遮挡 HUD**：
  - 全面适配 `viewport-fit=cover` 与 `env(safe-area-inset-*)` 安全区，顶部栏采用定宽防抖单行布局（高频和弦变化零闪烁），底部交互琴键采用低矮半透明毛玻璃浮坞并配合 3D 舞台自适应抬升机位（收起/展开琴键自动平滑居中），确保钢琴踏板与竖琴底座 100% 完整无遮挡呈现。
- **实时乐谱对照面板（默认简谱 / 一键切五线谱）& 16 首精选曲库**：
  - 内置 **16 首全乐器精选曲目**（包含《Sparkle》《花之舞》《致爱丽丝》《小星星》《欢乐颂》《天空之城》《永远同在》《青花瓷》《Summer》《月光奏鸣曲》《渔舟唱晚》《梁祝》《姑苏行》《茉莉花》《卡农》《星际远征》），同样兼容任意拖拽导入的 `.mid` 文件。
  - **简谱模式（默认）** 显示带高低音点、升降号、延长线、小节线、随移调同步变调（`1=C`）及键位提示的清晰数字简谱；一键切换 **五线谱模式** 渲染可横向滚动的高清高音谱号 SVG 五线谱（含加线、符干与拍号），演奏时实时高亮跟随并支持点击任意音符跳转/试听。
- **一键和弦伴奏垫 & 交响双音色叠音（Ensemble）**：
  - 内置黄金 8 和弦伴奏垫（`C / G / Am / Em / F / Dm / G7 / Fmaj7`，随全局移调自动变调），支持 **琶音扫弦 / 柱式和弦** 切换，新手也能单手伴奏即兴演奏。
  - 支持给主乐器叠加一层柔和的交响垫音（弦乐小提琴、交响竖琴、江南竹笛、音乐会钢琴），瞬间奏出双乐器合奏质感。
- **早期反射立体声混响**：`buildIR()` 构造包含 12 路左右声道错位离散早期反射与 `165–200 Hz` 高通滤波尾巴的空间脉冲响应（提供 **音乐厅 / 木质琴房 / 海滨露天** 三种声场），配合 `-2.5 dB` 峰值安全限幅器，彻底消除连奏糊音与抽吸失真。
- **乐器专属声学塑形**：
  - 钢琴接入高音架式动态亮度均衡（随演奏力度 `vel` 动态变化音槌明暗）与音域立体声场分布。
  - 小提琴配置 `46ms` 弓弦咬合起音包络与 `5.4Hz` 延时渐入揉弦；竹笛配置 `3100Hz` 笛膜共鸣峰、柔顺吹口气声瞬态（chiff）与自然气颤。
- **内置 SMF Type 0/1 `.mid` 解析与智能踏板**：
  - 纯前端解析多音轨、Tempo 变速、Velocity 力度与 `CC64` 延音踏板事件，支持拖拽 `.mid` 到窗口任意位置直接演奏。
  - 自带 **和弦智能换踩踏板（Auto Re-Pedal）** 与 **平力度谱主旋律凸显**：面对不含踏板指令或固定力度的开源 `.mid`，会在和声根音切换前 `18ms` 自动抬起换气并于 `2ms` 前重新踩下。
  - **音符瀑布流 + 频谱可视化 + 练习系统**：基于 `requestAnimationFrame` 前瞻调度，支持进度条拖拽、`0.50x–1.50x` 变速、**A-B 乐句循环**、**跟弹等待模式（Wait Mode）与连击统计**、**实时和弦识别**、**实时音频频谱柱**、以及手动演奏时的**上行光带**。
  - **精准音乐会节拍器**：基于 Web Audio 前瞻时钟调度，支持 `40–220 BPM`、Tap Tempo 点按测速、2/4・3/4・4/4・6/8 拍号与视觉脉冲灯。
  - **舞台打光、交互与录音**：通过 `PMREMGenerator` 生成舞台柔光箱环境反射、`PCFSoftShadowMap` 实时投影，内置 **4 套舞台灯光主题（金厅 / 月光 / 青绿 / 落日）**、**4 档多乐器相机机位 + 电影感环绕运镜**、2D/3D 鼠标与触控滑奏、Web MIDI 外接键盘输入、原生无障碍百科指南弹窗与 **AudioWorklet 48kHz 16-bit Stereo WAV 录制导出**。

---

## 目录结构

```text
quyin-3d-workshop/
├── index.html                  # 主页面（语义化 HUD + 原生百科弹窗 + ImportMap）
├── css/
│   └── workshop.css            # 分层现代样式（@layer + container query + reduced-motion）
├── js/
│   ├── constants.js            # 音域定弦、相机预设、4 套舞台灯光主题与乐器档案
│   ├── audio-engine.js         # 103 点实录采样、混响、AudioWorklet 录音与高精度节拍器
│   ├── midi-engine.js          # SMF Type 0/1 解析、智能踏板、16 首内置曲库与和弦识别
│   ├── score-renderer.js       # 实时乐谱渲染引擎（默认简谱 + 高清 SVG 五线谱切换与高亮跟随）
│   ├── stage-3d.js             # Three.js 舞台、自适应无遮挡机位、独立材质绑定与粒子对象池
│   └── app.js                  # 主控逻辑（乐谱联动、瀑布流/频谱、A-B 循环、跟弹练习、偏好记忆）
├── serve_workshop.py           # 多线程本地静态服务（正确配置 .glb/.mid/.mp3 MIME 与防缓存头）
├── 启动穹音3D乐器工坊.bat       # Windows 双击一键启动脚本（端口 19001）
├── download_samples.py         # 103 个多采样点并发拉取与 OGG→MP3 转码脚本
├── assets/
│   ├── grand_piano.glb         # 88 键音乐会三角钢琴
│   ├── violin.glb              # 4/4 标准小提琴与琴弓
│   ├── dizi.glb                # 标准六孔竹笛与琴架
│   ├── harp_lyre.glb           # 28 弦交响踏板竖琴
│   ├── guzheng.glb             # 21 弦红木古筝
│   ├── french_horn.glb         # 双排法国圆号
│   ├── textures/               # 9 张程序化烘焙 PBR PNG 纹理
│   ├── midi/                   # 内置标准 MIDI（sparkle.mid / flower_dance.mid / fur_elise.mid）
│   └── samples/                # 103 个本地实录采样（piano / violin / dizi / harp / guzheng / horn）
├── LICENSE                     # MIT License
└── README.md
```

---

## 快速开始

> 本项目需通过 HTTP 协议运行（浏览器安全策略禁止在 `file://` 下加载 ES Module 与本地 `.glb`/`.mid` 资源）。

### 方式一：本地一键运行（无需安装 Node.js）

1. 克隆仓库到本地：
   ```bash
   git clone https://github.com/SherlockYzz/quyin-3d-workshop.git
   cd quyin-3d-workshop
   ```
2. **Windows 用户**：直接双击仓库根目录的 **`启动穹音3D乐器工坊.bat`**，脚本会自动在 `19001` 端口拉起本地服务并用默认浏览器打开。
3. **macOS / Linux / 命令行用户**（仅需 Python 3）：
   ```bash
   python serve_workshop.py 19001
   ```
   随后浏览器访问 `http://127.0.0.1:19001/` 即可开始演奏。

### 方式二：GitHub Pages 在线托管

`index.html` 已使用 CDN ESM ImportMap 与纯相对路径 `./assets/...`，无需任何构建步骤：
1. 进入 GitHub 仓库的 **Settings → Pages**。
2. **Source** 选择 **Deploy from a branch**，分支选 `main`、目录选 `/ (root)` 并保存。
3. 数十秒后即可通过 `https://sherlockyzz.github.io/quyin-3d-workshop/` 直接访问全部 3D 模型、实录音色与示范曲。

---

## 操作与快捷键指南

| 操作方式 | 控制范围 | 说明 |
| :--- | :--- | :--- |
| **键盘演奏** | 中音 `Do–Si` | 按 **`1~7`** 或 **`A S D F G H J`** |
| **键盘演奏** | 高音 / 低音 | 高音按 **`Q W E R T Y U`** 或 **`8`**；低音按 **`Z X C V B N M`** |
| **黑键半音** | 钢琴模式 | 按住 **`Shift` + 对应白键** |
| **延音踏板** | 钢琴踏板 | 按住 **`Space` 空格键** 或点击底部状态栏踏板按钮 |
| **工具快捷键** | 节拍器 / 机位 / 指南 | 按 **`K`** 开关节拍器、**`← / →`** 切换相机机位、**`?` / `F1`** 打开快捷键与乐器百科弹窗 |
| **3D / 2D 互动** | 所有乐器模型与琴键 | 左键直接点击或按住拖动 **滑奏（Glissando）** 3D 琴键 / 琴弦 / 笛孔 / 琴阀及底部 2D 琴键；空白处拖拽旋转视角，滚轮缩放 |
| **导入自定义谱** | `.mid` / `.midi` | 点击右侧 **「导入或拖拽 .MID 演奏」** 或直接将 `.mid` 文件拖入网页窗口 |
| **外接设备与录音** | Web MIDI / WAV | 支持 Chrome/Edge 即插即用 USB MIDI 键盘；顶部栏 **「● 录制」→「■ 停止」→「⬇ 导出 WAV」** 导出 48kHz 无损立体声文件 |

---

## 开发者进阶：重建 3D 模型或更新音源采样

- **使用 Blender 5.2+ 重新导出全部或指定 3D 模型**：
  ```bash
  blender --background --python build_3d_instruments.py
  # 或仅导出指定乐器（如 violin 与 dizi）：
  blender --background --python build_3d_instruments.py -- --only violin dizi
  ```
- **重新校验 / 拉取实录音频采样**（需 Python 3 与 `ffmpeg`，支持自动探测 `127.0.0.1:7890` 本地代理或直连）：
  ```bash
  python download_samples.py
  ```

---

## 开源致谢

- **Three.js (`0.187.0`)**：WebGL2 渲染、PBR 材质管线与 `GLTFLoader` / `OrbitControls`。
- **Salamander Grand Piano v3**：Yamaha C5 音乐会三角钢琴实录多采样。
- **MusyngKite SoundFonts & LenweSaralonde/MusicianExtended**：小提琴、交响竖琴、古筝（Koto）、法国圆号及中国竹笛（Dizi）开源实录音源。
- **内置示范曲**：`Sparkle (Animenz arr.)`、`Flower Dance (DJ Okawari)`、`Für Elise (Beethoven)` 标准开源 MIDI 曲谱及《梁祝》《姑苏行》《茉莉花》教学演示编曲。
