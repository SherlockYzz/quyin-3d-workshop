<div align="center">

# 穹音 3D 乐器工坊 · QuYin 3D Instrument Workshop

**打开浏览器就能直接弹奏的 3D 乐器舞台与音乐小工坊**

8 件真实实录音色的 3D 乐器 · 6 座风格各异的 3D 演奏厅 · 多乐器同台合奏 · 拖入 MP3 自动扒谱

<p>
  <a href="https://sherlockyzz.github.io/quyin-3d-workshop/"><strong>🎵 立即在线试玩（GitHub Pages）</strong></a>
  &nbsp;·&nbsp;
  <a href="#六座-3d-演奏厅">🏛️ 场景一览</a>
  &nbsp;·&nbsp;
  <a href="#八件-3d-乐器">🎹 乐器展示</a>
  &nbsp;·&nbsp;
  <a href="#本地运行">🚀 本地运行</a>
  &nbsp;·&nbsp;
  <a href="#许可协议与开源致谢">📜 许可说明</a>
</p>

<p>
  <code>版本 V07.21</code> &nbsp;
  <code>纯前端零构建</code> &nbsp;
  <code>Three.js + Web Audio + Basic Pitch</code> &nbsp;
  <code>桌面 &amp; 手机端均可用</code>
</p>

<br/>

<img src="./docs/screenshots/hero.jpg" alt="穹音 3D 乐器工坊主界面" width="100%" />

</div>

---

## 这个项目是做什么的？

**穹音 3D 乐器工坊** 是一个纯浏览器端的 3D 互动音乐舞台。不需要安装庞大的宿主软件，也不用折腾前端打包环境，点开网页就能在 3D 演奏厅里弹奏 8 种不同乐器——而且你按下的每一个音，台上的 3D 琴键、琴弦、竹笛指孔、圆号活塞或架子鼓都会跟着真实动作。

除了随手弹着玩，它还把平时练琴和扒谱常用的小工具收在了一起：

- **拖一首歌进来就能弹**：支持直接拖入 `.mp3 / .wav / .flac / .m4a` 音频文件，离线 AI 会自动把旋律（甚至鼓点）转成乐谱并直接在舞台上弹出来；导入的 `.mid` 乐谱也会自动存进浏览器本地曲库，下次打开还在。
- **内置 25 首精选曲目**：古典、影视、国风，以及《孤独摇滚！》《轻音少女！》双轨电吉他曲目都有，配同步简谱 / 五线谱和下落瀑布流，可以调速、A-B 循环或者开启「弹对音才往下走」的跟弹练习模式。
- **所有资源本地离线托管**：Three.js、Draco 模型解码器、143 个实录音色采样和 Basic Pitch AI 权重全都在仓库里，没有外部 CDN 依赖；手机端也支持一键把模型和常用采样存进离线缓存，第二次打开会快很多。

---

## 六座 3D 演奏厅

每个场景都是用 Blender 程序化搭建并带法线/金属粗糙度贴图的 3D 建筑，不是单纯换个背景颜色。切换场馆时，舞台灯光、空气氛围以及乐器漆面和金属上的环境反光都会一起变化。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/venue_phrolova_opera.jpg" alt="绯红殿" width="100%" /><br/>
      <strong>绯红殿</strong><br/>
      <sub>暗纹大理石、绯红丝绒帷幕与金色管风琴歌剧院</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/venue_moonlit_sakura.jpg" alt="胧月樱" width="100%" /><br/>
      <strong>胧月樱</strong><br/>
      <sub>夜樱垂枝、石灯笼与微光瀑布环绕的静谧夜台</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/venue_mirror_lake.jpg" alt="镜星海" width="100%" /><br/>
      <strong>镜星海</strong><br/>
      <sub>满天星河倒映湖面，莲花灯漂浮在圆台四周</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/venue_qinglv_pavilion.jpg" alt="青绿亭" width="100%" /><br/>
      <strong>青绿亭</strong><br/>
      <sub>青绿山水远景、月洞窗花与翠竹环绕的中式亭台</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/venue_spring_sakura.jpg" alt="落樱阁" width="100%" /><br/>
      <strong>落樱阁</strong><br/>
      <sub>暖阳满樱与纸灯笼木回廊，适合温暖轻快的曲子</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/venue_baroque_library.jpg" alt="书韵殿" width="100%" /><br/>
      <strong>书韵殿</strong><br/>
      <sub>双层胡桃木巴洛克书厅、旋转楼梯与黄铜浑天仪</sub>
    </td>
  </tr>
</table>

---

## 八件 3D 乐器

8 套模型全由 Blender 脚本生成并经过背面剔除和 Draco 压缩（合计仅 1.16 MB），配 143 个开源真乐器实录采样。顶栏按 **钢琴 → 竖琴 → 小提琴 → 竹笛 → 吉他 → 古筝 → 圆号 → 架子鼓** 排列，可以直接点击 3D 模型演奏，也可以用电脑键盘、屏幕琴键或外接 MIDI 键盘演奏。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_piano.jpg" alt="音乐会三角钢琴" width="100%" /><br/>
      <strong>音乐会三角钢琴</strong><br/>
      <sub>Salamander 母带 30 点采样 · 88 键琴键、内部琴槌与三踏板全联动</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_harp.jpg" alt="交响踏板竖琴" width="100%" /><br/>
      <strong>交响踏板竖琴</strong><br/>
      <sub>FluidR3 交响竖琴 17 点采样 · 28 根分色琴弦支持直接扫弦滑奏</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_violin.jpg" alt="标准小提琴" width="100%" /><br/>
      <strong>标准小提琴</strong><br/>
      <sub>MusyngKite 17 点实录 · 四弦震颤、真实换弦倾角运弓与按弦光点</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_dizi.jpg" alt="六孔中国竹笛" width="100%" /><br/>
      <strong>六孔中国竹笛</strong><br/>
      <sub>中国竹笛 6 秒长音实录 · 支持「筒音作 5 / 作 2」双指法与笛膜微震</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_guitar.jpg" alt="黑金电吉他 Les Paul" width="100%" /><br/>
      <strong>黑金电吉他（Les Paul）</strong><br/>
      <sub>Gibson 琴桥拾音器实录 + 双麦 V30 箱体卷积 · 支持双吉他声像与六弦扫弦</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_guzheng.jpg" alt="红木古筝" width="100%" /><br/>
      <strong>红木古筝</strong><br/>
      <sub>中国古筝 17 点实录 · 支持 C / D / G 五声定弦、一键刮奏、滑音与摇指</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_horn.jpg" alt="双排法国圆号" width="100%" /><br/>
      <strong>双排法国圆号</strong><br/>
      <sub>FluidR3 法国圆号 17 点实录 · F 调 12 半音真实三转阀下压联动</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/inst_drums.jpg" alt="黑金原声架子鼓" width="100%" /><br/>
      <strong>黑金原声架子鼓</strong><br/>
      <sub>Virtuosity 多麦位 24-bit 原声鼓组（11 声部）· 车削青铜镲片与踩镲制音</sub>
    </td>
  </tr>
</table>

---

## 更多实用功能

<div align="center">
  <img src="./docs/screenshots/ensemble.jpg" alt="多乐器同台合奏" width="92%" /><br/>
  <sub>点亮顶栏「合奏」后，可以任选 2–8 件乐器同台弧形编排，支持交响分部或全员齐奏</sub>
</div>

<br/>

- **MP3 / WAV 音频 AI 自动扒谱**：拖入常见音频文件即可自动转谱演奏。在 GitHub Pages 上直接走纯浏览器离线 Basic Pitch（WebGL），本地通过 `serve_workshop.py` 启动时会自动切到更快的 C++ ONNXRuntime + HPSS 旋律/鼓点分离引擎；如果识别出鼓轨，还会自动开启「主乐器 + 架子鼓」双人合奏。
- **「我的导入」永久本地曲库**：导入的 `.mid / .midi` 和 AI 扒谱作品都会自动保存到浏览器 IndexedDB（同名同大小自动覆盖去重，隐私模式下自动降级为临时播放）。支持重命名、删除、切回导入时的乐器一键开演，以及将 AI 扒谱结果导出为标准 `.mid`。
- **顺手的弹奏方式**：电脑键盘默认「黑白全键」直弹（不用按 `Shift` 就能直接按黑键），也能一键切回经典的 21 键简谱布局；屏幕底部支持 36 键与桌面端 88 全键无滚动条同屏显示，也支持即插即用的 Web MIDI 硬件键盘。
- **练琴与创作小套件**：
  - **同步乐谱 & 瀑布流**：简谱（首调 / 固定调）与五线谱自由切换，带 0.5x–1.5x 变速、A-B 循环与等待跟弹评分。
  - **文字简谱快写器**：直接打字写简谱和低音和弦（比如 `[1, 5, 1 3 5 1']`），立刻让舞台弹出来或导出成 `.mid`。
  - **智能伴奏 & 和弦垫**：8 个常用和弦垫搭配 5 种伴奏风格（流行、动漫摇滚、爵士、国风、华尔兹）。
  - **麦克风实时调音 & 听音训练**：对着麦克风唱或弹真琴即可实时看音准偏差，也能直接用来做跟弹和听音练习。
  - **多轨 Looper & 音画导出**：支持量化叠录、导出无损 WAV、标准多轨 `.mid`，以及带频谱和字幕的 16:9 / 9:16 舞台成片视频。

---

## 本地运行

由于浏览器安全限制，不能直接用 `file://` 双击打开 `index.html`，请通过本地 HTTP 服务运行（只需要装了 Python 3，不需要 Node.js 或 npm）：

```bash
git clone https://github.com/SherlockYzz/quyin-3d-workshop.git
cd quyin-3d-workshop
```

- **Windows 一键启动**：直接双击根目录的 [`启动穹音3D乐器工坊.bat`](./启动穹音3D乐器工坊.bat)（本机 `19001` 端口）或 [`启动局域网预览.bat`](./启动局域网预览.bat)（同一 Wi-Fi 下手机扫码/输 IP 预览）。
- **命令行启动（macOS / Linux / Windows 通用）**：
  ```bash
  # 本机访问 http://127.0.0.1:19001/
  python serve_workshop.py 19001

  # 开启局域网访问（手机真机同网段体验）
  python serve_workshop.py 19001 --lan
  ```
- **可选 GPU 增强扒谱**：如果本机有 NVIDIA 显卡，可以运行 `python scripts/install_gpu_transcriber.py` 安装 ByteDance 钢琴踏板模型和 Demucs 分轨扩展。

---

## 常用快捷键

| 快捷键 | 作用 |
| :--- | :--- |
| `Q W E R T Y U I O P` / `Z X C V B N M` | 中高音 / 低音白键直弹（架子鼓模式下为鼓件） |
| `2 3` `5 6 7` `9 0` / `S D` `G H J` | 对应位置的黑键直弹（无需按 `Shift`） |
| `[` / `]` | 降低 / 升高键盘八度 |
| `` ` ``（按住）/ `\`（锁定） | 延音踏板 |
| `Space` | 播放 / 暂停当前曲目 |
| `,` / `.` | 上一首 / 下一首 |
| `←` / `→` | 快退 / 快进 5 秒（未载入曲目或按住 `Shift` 时切换机位） |
| `↑` / `↓` / `;` | 主音量增减 10%（最高 180%）/ 静音 |
| `-` / `=` / `Alt + 0` | 降半音 / 升半音 / 移调归零 |
| `Alt + 1 ~ 8` | 按顶栏顺序快速切换 8 件乐器 |
| `K` / `L` / `'` | 开关节拍器 / 右侧控制台 / 和弦伴奏垫 |
| `Alt + P` / `O` / `I` | 开关乐谱 / 3D 环绕视角 / 乐器部位导览 |
| `Esc` / `?` | 逐层关闭弹窗或紧急止音 / 打开快捷键与乐器说明 |

---

## 项目结构与开发参考

<details>
<summary>点击展开：目录结构、模块说明、校验脚本与资产重建命令</summary>

### 1. 代码模块概览

项目采用原生 ES Modules（零构建，共 22 个 JS 模块 + 1 个 CSS 文件）：

| 目录 / 文件 | 说明 |
| :--- | :--- |
| [`index.html`](./index.html) & [`css/workshop.css`](./css/workshop.css) | 页面骨架、原生 Popover / Dialog 浮层弹窗，以及统一的分层样式表 |
| [`js/app.js`](./js/app.js) & [`js/constants.js`](./js/constants.js) | 主控入口、键盘/触控/MIDI 输入路由、偏好记忆，以及音阶、律制、定弦与舞台主题定义 |
| [`js/instruments/`](./js/instruments) | `defs.js` 与 `registry.js`：8 件乐器的统一配置文件与插件式注册表（新增乐器只需补模型、采样和注册配置） |
| [`js/audio/`](./js/audio) | `audio-engine.js`（143 采样音频引擎、吉他箱体总线、鼓组与混响）、`arranger.js`（智能伴奏）、`pitch-tuner.js`（麦克风调音）、`recorders.js`（WAV / 视频 / MIDI 导出与 Looper） |
| [`js/midi/`](./js/midi) | `smf-parser.js`（MIDI 解析）、`playback-clock.js`（前瞻播放调度与合奏编排）、`repertoire.js`（25 首内置曲库）、`jianpu-parser.js`（文字简谱解析）、`audio-transcriber.js`（双模 AI 扒谱）、`user-midi-store.js`（IndexedDB 本地曲库） |
| [`js/stage/`](./js/stage) | `stage-3d.js`（Three.js 舞台、场馆环境反射与显存回收）、`stage-venues.js`（6 座场馆控制器）、`instrument-rigs.js`（7 类 3D 机械联动策略与 88 键材质池） |
| [`js/ui/`](./js/ui) | `score-renderer.js`（简谱/五线谱）、`waterfall.js`（音符瀑布流）、`track-mixer.js`（多轨混音台）、`ear-trainer.js`（听音训练）、`studio-modals.js`（工坊弹窗与节目单） |
| [`sw.js`](./sw.js) & [`manifest.webmanifest`](./manifest.webmanifest) | PWA 离线缓存（`quyin-workshop-v07.21`），首屏只预存核心文件与钢琴基础采样，支持一键预存 76 项全套资源 |

### 2. 目录树

```text
quyin-3d-workshop/
├── index.html                      # 主页面
├── manifest.webmanifest            # PWA 清单
├── sw.js                           # 离线缓存 Service Worker (quyin-workshop-v07.21)
├── css/workshop.css                # 统一样式表
├── js/                             # 22 个原生 ES 模块
├── vendor/                         # 本地托管 Three.js 0.187.0、Draco WASM 与 Basic Pitch 权重
├── assets/
│   ├── *.glb                       # 8 件乐器 3D 模型（总计 1.16 MB）
│   ├── stages/*.glb                # 6 座演奏厅 3D 模型（总计 744 KB）
│   ├── midi/                       # 21 首内置标准 MIDI 文件
│   ├── samples/                    # 143 个实录音色采样
│   └── icons/                      # PWA 图标（192 / 512）
├── docs/screenshots/               # README 展示截图
├── scripts/
│   ├── stages/                     # 5 座演奏厅 Blender 构建脚本
│   ├── local_transcriber.py        # 本地 ONNXRuntime + HPSS 扒谱引擎
│   ├── install_gpu_transcriber.py  # 可选 CUDA GPU 扒谱扩展安装脚本
│   └── verify_workshop.mjs         # 30 项自动化完整性校验脚本
├── build_3d_instruments.py         # Blender 8 件乐器重建脚本
├── build_3d_stages.py              # Blender 6 座演奏厅重建脚本
├── download_samples.py             # 143 个采样拉取与母带处理脚本
├── serve_workshop.py               # 本地开发服务器与 /api/transcribe 接口
├── 启动穹音3D乐器工坊.bat           # Windows 一键启动
└── 启动局域网预览.bat               # Windows 局域网手机联调启动
```

### 3. 自动化校验与资产重建

```bash
# 运行全部 30 项完整性校验（JS 语法、零 CDN、14 套 GLB、143 采样、21 首 MIDI 解析等）
node scripts/verify_workshop.mjs

# 重建 3D 乐器模型（需 Blender 5.2+，支持 --only 指定单个乐器）
blender --background --python build_3d_instruments.py
blender --background --python build_3d_instruments.py -- --only piano drums

# 重新拉取并处理全部 143 个实录采样（需 Python 3 + numpy + scipy + ffmpeg）
python download_samples.py
```

</details>

---

## 社区二创与 PR 贡献

欢迎喜欢音乐和 3D 图形的朋友把仓库 Fork / Clone 到本地学习或做二次创作——比如利用 `js/instruments/` 注册表增加二胡、琵琶、大提琴、萨克斯等新乐器，或者补充好听的曲谱和交互改进，再通过 **Pull Request** 提交回本仓库。

> [!IMPORTANT]
> **PR 审核说明**：为了保持工坊整体的视听水准，所有 PR 都需要经过原作者审核后才会合并。新增乐器或场景请确保比例准确、贴图和材质细节到位、发声干净同步，并在提交前完整通过 `node scripts/verify_workshop.mjs` 全部 30 项校验；粗制滥造的模型或影响体验的改动将不予合并。提交 PR 即表示同意原作者在审核修改后将其合入后续官方版本（合并后会保留贡献者署名）。

---

## 许可协议与开源致谢

### 1. 本项目许可协议

本项目由 **SherlockYzz（应用内署名：折木柯南）** 原创开发并保留全部版权与官方打包发行权，采用 [源码可见、非商业与社区贡献许可协议（LICENSE）](./LICENSE)：

- **允许**：在线体验官方站点、查阅源码、下载到个人设备进行**个人非商业学习与本地二创**，以及通过 GitHub **Fork + Pull Request** 向本官方仓库贡献内容。
- **禁止**：未经原作者书面授权，严禁任何商业用途（售卖、收费打包、嵌入商业产品/课程/App 或广告赞助变现）；严禁将原版或二创版本重新打包分发到其他平台或另建公开在线镜像站点；严禁删除或篡改作者版权署名。
- 如需商业合作或独立发行授权，请提前联系原作者。

### 2. 第三方开源组件与音源致谢

`vendor/` 与 `assets/samples/` 下的第三方开源依赖与实录音源各自遵循其原始开源协议：

- **Three.js (`0.187.0`)**：WebGL2 PBR 渲染管线与模型加载器。
- **Salamander Grand Piano v3**：Yamaha C5 48kHz/24-bit 音乐会三角钢琴实录采样。
- **FlameStudios (Gary Campion, GPLv3)**：`FS Gibson Les Paul` 电吉他琴桥拾音器实录采样（存放于 `assets/samples/guitar/`，作为独立第三方音频素材单独遵循 GPLv3；未来如需官方商业打包发行可替换为 CC0 / 自录采样）。
- **Versilian Studios — Virtuosity Drums (CC0)**：24-bit 多麦位原声枫木架子鼓实录。
- **FluidR3_GM、MusyngKite SoundFonts & LenweSaralonde/MusicianExtended**：小提琴、交响竖琴、古筝、法国圆号与中国竹笛开源实录音源。
- **Spotify Basic Pitch (Apache-2.0)** & **TensorFlow.js / ONNXRuntime**：浏览器端与本地端双模音频转 MIDI 模型与推理引擎。
