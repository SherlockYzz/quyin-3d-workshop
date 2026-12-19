<a id="top"></a>

<div align="center">

# 穹音 3D 乐器工坊 · QuYin 3D Instrument Workshop

**3D 交互式音乐会舞台 · 离线 AI 扒谱 · 音乐创作工坊**

### [下载 Windows 版 · MSI](https://github.com/SherlockYzz/quyin-3d-workshop/releases/download/v10.0/QuYin-3D-Workshop-v10.0-Windows-x64.msi)　｜　[下载 Mac 版 · DMG](https://github.com/SherlockYzz/quyin-3d-workshop/releases/download/v10.0/QuYin-3D-Workshop-v10.0-macOS-Universal.dmg)

[按系统查看安装步骤](https://sherlockyzz.github.io/quyin-3d-workshop/download.html)　·　[直接在线演奏](https://sherlockyzz.github.io/quyin-3d-workshop/)　·　[更新说明与 SHA-256 校验值](https://github.com/SherlockYzz/quyin-3d-workshop/releases/tag/v10.0)

Windows 10 / 11 x64 · macOS 13+（Apple 芯片及 Intel）<br/>
安装后在默认浏览器中运行，支持离线演奏，无需 Python。

<p>
  <img src="https://img.shields.io/badge/Version-V10.0-c89b3c?style=flat-square" alt="Version V10.0" />
  <img src="https://img.shields.io/badge/Three.js-0.187.0%20Offline-1c1e26?style=flat-square" alt="Three.js 0.187.0 Offline" />
  <img src="https://img.shields.io/badge/Architecture-Zero--Build%20ESM-2b4c7e?style=flat-square" alt="Zero-Build ES Modules" />
  <img src="https://img.shields.io/badge/AI%20Transcription-Basic%20Pitch%20Offline-4a6b5d?style=flat-square" alt="Basic Pitch Offline AI" />
  <img src="https://img.shields.io/badge/PWA-299%20Assets%20Offline-6b4c7a?style=flat-square" alt="PWA Offline" />
  <img src="https://img.shields.io/badge/Checks-37%2F37%20Passing-2e7d32?style=flat-square" alt="37/37 Checks Passing" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Source--Available-8c3b3b?style=flat-square" alt="Source-Available License" /></a>
</p>

<p>
  <a href="#一核心功能介绍">核心功能</a>
  &nbsp;·&nbsp;
  <a href="#1-八件-3d-乐器与实时物理联动">3D 乐器画廊</a>
  &nbsp;·&nbsp;
  <a href="#5-六座-3d-诗意演奏厅与极速加载优化">3D 演奏厅</a>
  &nbsp;·&nbsp;
  <a href="#二系统与代码架构">系统架构</a>
  &nbsp;·&nbsp;
  <a href="#三快速开始与校验">快速开始</a>
  &nbsp;·&nbsp;
  <a href="#四操作与快捷键速查">快捷键</a>
  &nbsp;·&nbsp;
  <a href="#七许可协议与开源致谢">许可与致谢</a>
</p>

<p>
  基于 <strong>Three.js（本地离线托管）+ Web Audio API + Web MIDI API + Basic Pitch 离线 AI 扒谱 + IndexedDB + PWA</strong> 与 <strong>Blender 5.2+ 程序化 PBR 建模</strong> 构建。<br/>
  无需任何前端构建工具，桌面与移动端浏览器直开即享 <strong>3D 演奏、多乐器同台合奏、音频 AI 扒谱、同步乐谱跟弹与音画成片导出</strong>。
</p>

</div>

<div align="center">

<img src="./docs/screenshots/v7.5/hero.jpg" alt="穹音 3D 乐器工坊主界面，绯红殿中的敞开式立式钢琴" width="100%" />

<br/><br/>

| 3D 乐器 | 3D 演奏厅 | 真乐器实录采样 | 精选曲库 | AI 自动扒谱 | 离线与架构 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **8 套 PBR 模型**<br/><sub>法线 + ORM · 1202.6 KB</sub> | **6 座诗意场馆**<br/><sub>专属 PMREM · 794.2 KB</sub> | **143 个音域锚点**<br/><sub>含力度层等共 264 份音频</sub> | **25 首精选曲目**<br/><sub>含 6 首动漫摇滚双轨</sub> | **双模离线转谱**<br/><sub>TF.js WebGL / ONNX</sub> | **零构建 · PWA**<br/><sub>32 模块 · 299 项离线包</sub> |

</div>

---

## V10.0 工作台

从顶栏打开 **工作台**。第一次使用可以先载入一首 MIDI，切到「创作」检查其中 12 秒，再点「试听谱面」试听。

| 入口 | 能做什么 |
| --- | --- |
| 导入音频 | 设置起止秒数，最长选段 360 秒。分析期间可回到舞台，点击进度按钮返回或取消。后台分析需要保持页面打开，本地模型在处理检查点响应取消。 |
| 创作 | 选择音轨，拖动音符修改起点和音高，拖动末端改变时长。可精确输入力度、增删、撤销和重做。短弱音和大跳用橙色提醒，供人工复核。 |
| 原曲对照 | 导入时勾选「保存原文件」，或在校谱时「关联原曲」。试听中可在原曲和谱面间切换。选择起止时间后点击「重新识别本段本轨」，核对后「另存新版本」。 |
| 演奏 | 选择轻量、自适应或电影景深，开启音乐灯光，给智能导演指定镜头顺序。可调半踏板、连弓、吉他强拨与闷音、推弦、花舌、制音、按滑音、圆号亮度及鼓组轮替。 |
| 成片导出 | 设置横竖屏、标题和副标题。时间字幕每行填写秒数和文字，例如「12.5 副歌」。自动规格在轻量画质下为 720p，其他画质为 1080p。录屏依赖实时渲染，帧率偏低时可打开浏览器硬件加速并选轻量。 |
| 学习 | 分手等待跟弹或跟拍测评。跟拍时，音高正确且起音偏差在 ±100 毫秒内算合拍。可查看错音、练习日期和最近 240 次记录。 |
| 曲库 | 搜索、收藏、按文件夹筛选、勾选后打包或备份全部。从 .quyin 文件追加恢复。曲库不再按 40 条自动淘汰，但仍受浏览器空间和站点数据清理影响。 |

**保存与隐私**　原文件默认不保留。勾选保存后，选段识谱也会保存整份原文件。曲库备份可能包含原始音频和分离出的原唱，请保存在可信的位置。练习历史和演奏偏好仅在本浏览器保存。清理站点数据前请先备份曲库。

![卷帘校谱，选轨、修改音符、原曲对照与另存版本](./docs/screenshots/v10/editor.jpg)

[桌面演奏设置](./docs/screenshots/v10/desk.jpg) · [手机宽度下的工作台](./docs/screenshots/v10/mobileDesk.jpg)

## 一、核心功能介绍

### 1. 八件 3D 乐器与实时物理联动

全部 8 套 `.glb` 模型由 [`build_3d_instruments.py`](./build_3d_instruments.py) 通过纯 Python `bmesh` 几何构造与 NumPy PBR（**程序化 Sobel 法线贴图 + glTF 2.0 ORM 环境光遮蔽/粗糙度/金属度贴图**）烘焙生成。全局启用 **背面剔除（0 冗余 `doubleSided`、0 无效 `texCoord: -1`）**、**静态按材质合批（Draw Call 减半）** 与 Draco + WebP 压缩（8 套总计 **1202.6 KB**），落地基准统一为 `ground_z = 0.0`。

主界面顶栏按 **钢琴 → 竖琴 → 小提琴 → 竹笛 → 吉他 → 古筝 → 圆号 → 架子鼓** 顺序居中排布，演奏时实时驱动真实机械与指法动作：

<table>
  <tr>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_piano.jpg" alt="敞开式立式钢琴" width="100%" /><br/>
      <strong>敞开式立式钢琴</strong><br/><sub>Salamander 3 力度层 · 88 组联动器与琴槌</sub>
    </td>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_harp.jpg" alt="交响踏板竖琴" width="100%" /><br/>
      <strong>交响踏板竖琴</strong><br/><sub>28 弦分色扫弦 · 鎏金立柱</sub>
    </td>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_violin.jpg" alt="标准小提琴" width="100%" /><br/>
      <strong>标准小提琴</strong><br/><sub>Stradivari 拱面 · 换弦运弓与按弦光点</sub>
    </td>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_dizi.jpg" alt="六孔中国竹笛" width="100%" /><br/>
      <strong>六孔中国竹笛</strong><br/><sub>C 调双指法 · 玉金指垫与笛膜微震</sub>
    </td>
  </tr>
  <tr>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_guitar.jpg" alt="黑金电吉他" width="100%" /><br/>
      <strong>黑金电吉他（Les Paul）</strong><br/><sub>双麦 V30 箱体卷积 · Zero-IMD</sub>
    </td>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_guzheng.jpg" alt="红木古筝" width="100%" /><br/>
      <strong>红木古筝</strong><br/><sub>五声定弦 · 刮奏 / 滑音 / 摇指</sub>
    </td>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_horn.jpg" alt="双排法国圆号" width="100%" /><br/>
      <strong>双排法国圆号</strong><br/><sub>F 调 12 半音真实三转阀下压</sub>
    </td>
    <td width="25%" align="center">
      <img src="./docs/screenshots/v7.5/inst_drums.jpg" alt="黑金原声架子鼓" width="100%" /><br/>
      <strong>黑金原声架子鼓</strong><br/><sub>Virtuosity 多麦 11 声部 · 踩镲制音</sub>
    </td>
  </tr>
</table>

| 乐器 | 模型文件与体积 | 实录音源与采样覆盖 | 3D 建模结构与实时物理联动 |
| :--- | :--- | :--- | :--- |
| **敞开式立式钢琴** | `assets/grand_piano.glb`<br/><sub>215.4 KB</sub> | Salamander Grand Piano V3<br/>48kHz/24-bit 母带实录<br/>`A0–C8` **3 力度层**（`pp/mf/ff` + 释音共鸣与机械微音） | 仿照 `qiao/openpiano` 敞开式立式钢琴结构（左低音 `A0` → 右高音 `C8`、白蜡木芯与象牙贴面 88 键、9 段斜鼻圆肩黑键、四分格铸铁金架、斜跨铜缠低音弦、云杉音板与哑光乌木琴身黄铜嵌线）；88 枚白蜡木芯倒角 L 缺口琴键采用 **2 共享静态材质 + 16 槽发光材质池**；**双 `THREE.InstancedMesh` 单 Draw Call 驱动 88 枚羊毛琴槌与 88 组联动器（Wippen/顶杆/托木）** 实时击弦回弹；支持 **三踏板 3D 直接点击与联动** |
| **交响踏板竖琴** | `assets/harp_lyre.glb`<br/><sub>150.5 KB</sub> | FluidR3_GM Orchestral Harp<br/>`C2–C6`（17 点） | 28 根红（C）/ 蓝（F）/ 金分色琴弦（共享 3 材质 + 沿弦胶囊碰撞盒）、16 槽鎏金法线立柱、新古典琴冠与 7 枚黄铜踏板；支持横向滑奏扫弦触发音乐厅琶音 |
| **标准小提琴** | `assets/violin.glb`<br/><sub>106.2 KB</sub> | MusyngKite Violin<br/>`C3–C7`（17 点） | Stradivari 4/4 高精度 `42×13` 拱形云杉面板与虎纹枫木法线/ORM 琴体、F 孔、雕刻琴码与乌木指板；演奏时 G/D/A/E 四弦震颤、Pernambuco 琴弓按 **真实换弦俯仰倾角** 交替推拉，并实时呈现 **左手声学按弦光点** 与空弦琴枕微光 |
| **六孔中国竹笛** | `assets/dizi.glb`<br/><sub>120.0 KB</sub> | MusicianExtended Dizi<br/>竹笛实录与长音循环<br/>`C3–C7`（17 点） | 自适应高密度竹节环苦竹竹管（竹纤维法线 + ORM）、两端牛角护套、朱红丝线缠线与红木流苏展示架；支持 **C 调「筒音作 5」/「筒音作 2」双指法体系**、6 枚半透明玉金 **3D 实体按孔指垫** 与原地微震反光芦苇笛膜 |
| **黑金电吉他（Les Paul）** | `assets/guitar.glb`<br/><sub>188.0 KB</sub> | FlameStudios Gibson Les Paul **琴桥双线圈拾音器** DI 实录<br/>48kHz 8× 过采样双级过载 + **实测双麦 4×12 Celestion V30**<br/>`E2–E6`（17 点 × `mf` / `pp` 两层） | 致敬经典黑金 Les Paul Custom 单切角雕面漆体（漆面/乌木指板/24K 鎏金硬件法线 + ORM + 选择性清漆）、5 层复古包边、双金壳双线圈拾音器、Tune-o-matic 琴桥与 22 品珍珠贝块品记；内置动漫曲默认主音居中独奏，在「音轨混音」取消主音轨独奏，即可加入节奏吉他。 |
| **红木古筝** | `assets/guzheng.glb`<br/><sub>132.3 KB</sub> | MusicianExtended Guzheng<br/>纯正中国古筝实录<br/>`C2–C6`（17 点） | 物理正向排布、`22×14` 烤焦泡桐弧面法线/ORM 面板与红木雕刻首尾、21 枚 S 曲雁柱与共享分色琴弦；支持 **C / D / G 五声定弦切换**、**一键五声刮奏**、**按音滑音**、**高频摇指** 与快速滑奏同弦阻尼 |
| **双排法国圆号** | `assets/french_horn.glb`<br/><sub>104.0 KB</sub> | FluidR3_GM French Horn<br/>`C2–C6`（17 点） | 连续扫掠吹管与 1.4 圈拉丝黄铜法线/ORM 主管、指数扩散喇叭口、缝线荔枝纹皮革法线护手与天鹅绒琴架；支持 **F 调实音 12 半音真实三转阀组合下压联动** |
| **黑金音乐会原声架子鼓** | `assets/drum_kit.glb`<br/><sub>186.2 KB</sub> | **Versilian Studios Virtuosity Drums**<br/>波士顿现场 24-bit FLAC 多麦位实录（近麦 + 立体声顶麦 + 厅堂麦，11 声部） | 黑漆鎏金箍 5 鼓 4 镲标准音乐会鼓组（封闭底面共鸣鼓皮 + 磨砂涂白鼓面法线 + **同心车削锤纹 B20 青铜镲片径向法线 + ORM**）；全套 11 声部配合 `percussionKit` 物理联动与踩镲物理制音 Choke |

---

### 2. 简洁界面交互与多种演奏方式

- **零漂移顶栏与快捷浮层**：桌面端 8 乐器导航条 `.inst-nav` 居中固定，右侧集成 **主音量 / 混响 / 明亮度 / 移调一键浮层（`#volumePopover`）**、同步乐谱开关、创作工具菜单与控制台抽屉；播放控制支持 **上一曲 / 下一曲 / 播放模式循环（单曲 / 顺序连播 / 单曲循环）**，右侧曲库配备最小可视高度保护。
- **黑白全键直弹与零滚动 88 全键**：
  - **电脑键盘**：默认 **黑白全键直弹**（`Q~P` / `Z~M` 白键 + `2 3 5 6 7 9 0` / `S D G H J` 黑键无需 `Shift` 直弹），底栏支持一键切回 **简谱 21 键**；架子鼓模式下自动映射为 10 键鼓件敲击。
  - **2D 虚拟琴键与 3D 直触**：支持 **36 键 100% 满宽** / **桌面端 `>= 900px` 88 全键一屏全显零横向滚动条**（按住拖动滑奏 + 纵向触点力度感应），同时支持 3D 模型直接点击/滑奏。
  - **Web MIDI 硬件外设**：Chrome / Edge 即插即用，完整响应力度、`CC64` 延音、`CC66` 保持、`CC67` 柔音、`CC1` 调制轮揉弦与 `0xE0` 弯音轮；全局移调下 3D 按键与实音始终严格一一对应。
- **和弦、音阶与乐器专属技法**：
  - **Golden-8 和弦伴奏垫**：内置 `I / V / vi / iii / IV / ii / V7 / IVmaj7` 八个和弦垫，支持 **扫弦琶音 / 柱式和弦** 切换并联动智能伴奏和声进行。
  - **音阶高亮与调内安全锁（Scale Lock）**：支持自然大调、自然小调、中国五声宫调式、东方都节调式与布鲁斯蓝调 5 种音阶引导，开启后自动将调外音吸附至调内安全音。
  - **专属技法与触感**：3 档触键力度曲线（柔触 / 标准 / 强奏）、揉弦/气颤调节、吉他六弦扫弦与滑音、竹笛双指法切换、古筝五声刮奏 / 按音滑音 / 摇指连弹。

---

### 3. 真实采样音频引擎与多乐器同台合奏

- **143 点真乐器采样与防破音母带总线**：全部 8 件乐器精选 **5–6 枚核心采样锚点** 配合 `<link rel="modulepreload">` 实现首屏极速就绪与后台静默补全，首键点击自动插队优先解码（`prioritizeNoteDecode`）；全链路具备逐声道去直流 + 26Hz 次声波高通滤波、无阶跃 `setTargetAtTime` 平滑包络与无冲击扩散混响；主音量默认 **120%**、上限 **180%**，经动态限幅器 + 2× 过采样软削波天花板（`-0.13 dBFS`）保障大动态不破音。
- **专项物理声学管线**：
  - **屏幕触键（V07.31）**。点击黑白键、简谱键或鼓垫的上方轻奏，下方强奏。使用压感笔时由笔压控制。小提琴、竹笛和圆号可以按住同一键上下滑动，连续改变音量、亮度和揉弦或气颤深度。实时变化会进入音频录音，当前 MIDI 音符记录只保存起始力度。
  - **连奏与断奏**。小提琴、竹笛和圆号的 51 份采样分别测量了平稳发声的起点。同轨相邻音紧接时可从这个位置进入，保留独立音、重音、较大跳进和同音重复的原始起音。小提琴按住未松开的双音仍可同时发声。钢琴断奏会更快制音。
  - **重复拨弦与击鼓**。竖琴、古筝、电吉他重复拨弦时改变触弦瞬态，在两个采样音高之间可交替使用已缓存的相邻录音。鼓组分别控制底鼓、军鼓、通鼓、踩镲和其他镲片的起音与余响。每个鼓件有常规、轻击和轮替三份录音，扩展层加载完毕后参与演奏。
  - **电吉他（Les Paul）**：逐音修整拨弦起音，保留琴弦自然衰减。`mf` 主音过载和 `pp` 暖色清音分别经过双级过载与实测双麦 4×12 Celestion V30 箱体卷积。实时端使用线性立体声 `cabBus`，快句弱拍模拟击弦、勾弦，长音渐入揉弦。
  - **力度与长音**。拨弦时保留起音的明亮感，吹奏和拉弦时让高频逐渐展开。小提琴、竹笛和圆号在解码时匹配循环段的电平和相位。鼓组只匹配目标鼓件，缺失采样加载期间使用短暂的打击声。
  - **钢琴触键与踏板（V07.30）**。参考 [OpenPiano 的逐键校准和制音时序](https://github.com/qiao/openpiano/blob/main/packages/audio/src/sequence.ts)，对工坊自己的 30 个采样音高、3 个力度层分别测量音高、起音和电平。平均律模式以 A4 为中心保留轻微的钢琴伸展调律。柔音踏板改变击弦层，松键时触发机械声，制音器落下时触发衰减后的释音共鸣。
  - **音色与资源占用**。小提琴、竹笛、圆号按长音段校准，保留录音里的运弓和气息变化。古筝、竖琴和电吉他按拨弦后的音高校准。校准表在本地离线生成，演奏时直接查表。钢琴首载仍为 6 个采样，普通播放最多提前 450 毫秒按需加载。扩展采样缓存上限为桌面 64 MiB、移动端 32 MiB，分别最多同时解码 2 份和 1 份。
  - **原声架子鼓（Virtuosity Drums）**：11 声部波士顿实录枫木鼓组（近麦 + 立体声顶麦 + 厅堂麦相位融合），优化镲片通透平衡与鼓组动态余量，具备真实鼓位声像、微音分 Round-Robin 与闭踩镲物理制音（Hi-Hat Choke）。
  - **管弦与民乐**：竹笛与圆号内置多轨主旋律轨锁定 + 单轨声部连续性追踪 + 舒适音域归位；小提琴延迟自然揉弦与双音复音上限；古筝同弦轻阻尼防快速刮奏浑浊。
- **声场混响与声学调律**：内置 **音乐厅（1.52s 清透早期反射）**、**木质琴房（0.72s）**、**海滨露天（按需海浪底噪）** 三种脉冲响应声场，支持 **440Hz / 432Hz / 415Hz** 基准音高与 **十二平均律 / 五度相生律（Pythagorean）** 实时切换。
- **多乐器同台合奏与多轨混音台**：
  - **顶栏多选合奏**：支持任意多选 2–8 件 3D 乐器同台弧形编排（含原声架子鼓自动编配律动），提供 **交响分部 / 全员齐奏** 双模式、一键编组预设、3D 舞台方位声像映射与逐声部音量平衡；内置 **全局声部上限管控（桌面 42 / 移动 26）+ 无咔嗒优先级抢占 + 共享总线 + 自动节点回收**，长时间高密度合奏零杂音、零泄漏。
  - **多轨 MIDI 混音台（Track Mixer）与双音色叠音**：支持任意 `.mid` 逐轨静音（`M`）/ 独奏（`S`）/ 自由指定 8 件乐器音色，以及交响双音色叠音与独立通道节拍器（Tap Tempo）。

<p align="center">
  <img src="./docs/screenshots/v7.5/ensemble.jpg" alt="胧月樱舞台上的立式钢琴、竖琴、圆号和小提琴合奏" width="92%" /><br/>
  <sub>多乐器同台弧形编排合奏效果</sub>
</p>

---

### 4. 精选曲库、AI 自动扒谱与创作工坊

#### 上传谱子与图片识谱（V07.34）

在「曲库」点「上传谱子」，或将一张 PNG、JPEG、WebP 乐谱图片拖进工坊。单张图片上限为 12 MB。选择演奏乐器、调号和速度后上传。默认自动判断谱面类型，识别清楚时开始 3D 演奏。关闭自动演奏可先对照原图修改简谱，再演奏、写入循环器或导出 MIDI。图片识别和音频扒谱相互独立。

- 数字简谱适合每行至少三个数字的清晰横排印刷谱。支持休止、上下八度点、减时线、附点和延音线。请裁掉歌名与歌词，并自行设定调号和速度。
- 五线谱请保留谱号，优先上传单旋律谱表。转写为固定调简谱，默认 1=C。上下相连的多行谱表只读取每组最上方的一行。复杂和弦、手写谱、反复记号及倾斜照片可能产生错误。遇到识别提示请对照原图校对。编辑区支持用 `1:1.5` 表示持续 1.5 拍的 do。
- 图片仅在浏览器中处理，不上传原图。数字模型约 76 KB，五线谱模型约 13 MB，另与人声分离共用约 22 MB 的运行库，均按需加载。见[模型来源与许可](./vendor/score/README.md)。

#### 智能识谱与「我的导入」（V10.0）

点击「导入音频 / MIDI」或拖入音频文件。带歌声的歌曲建议先试默认的「纯音乐演奏」。如果只想听歌手唱的那条线，选择「识别目标 → 仅歌唱旋律」。直接导入 MIDI 仍按原谱播放。

| 模式 | 适合的场景 | 结果 |
| :--- | :--- | :--- |
| 纯音乐演奏 | 用一种乐器演奏歌曲 | 默认单声部主旋律，跟随歌声和器乐段。也可选仅歌唱旋律、仅原曲伴奏。钢琴可选双手编配，右手弹旋律，左手按低音与节拍生成伴奏。 |
| 原唱＋乐器伴奏 | 保留原唱，替换伴奏 | 先分离人声和伴奏，再将伴奏转为乐谱。同步播放 44.1 kHz 单声道人声和所选乐器，原唱音量默认为 55%。可在播放栏调节原唱音量和同步偏移，正值使人声延后。人声和乐谱一起保存在本机浏览器。 |
| 完整乐谱识别 | 钢琴独奏、指弹和合奏 | 保留多声部与和弦，均衡模式会过滤强音旁的短弱泛音。选「精细识别」可保留更多细节。 |
| 多声部分轨 | 想分别试听和导出各声部 | 根据分离结果生成主旋律、伴奏、低音和可选鼓组。普通分轨把 MIDI 48 以下的音分到低音轨，钢琴编配会结合节拍调整。打开「音轨混音」可独奏或静音。 |

浏览器和本地服务均用 [Basic Pitch](https://github.com/spotify/basic-pitch) 识别器乐。歌曲模式先用 [Kim Vocal 2](./vendor/vocals/README.md) 分离歌声，快速模式跳过分离。需要演奏歌唱旋律且有明显人声时，再用 [OpenVPI GAME](./vendor/game/README.md) 识别歌声中的音高和节奏。歌声模型不可用或覆盖不足时回退到 Basic Pitch。

单声部主旋律会在歌声间隙查找被低音掩盖的中音区旋律，结合波形判断连续同音是否需要重新弹奏。「原唱＋乐器伴奏」和「仅原曲伴奏」分开抑制两轨串音，原唱轨在长时间无人演唱时逐渐减弱。

要听识谱后的伴奏，请选「纯音乐演奏 → 识别目标 → 仅原曲伴奏」。它与「原唱＋乐器伴奏」共用伴奏谱，保留识别到的起音、休止和原始音区。两种模式默认尝试提取鼓轨，可以取消勾选。检测不到持续的军鼓起音时跳过鼓轨，只有底鼓的音乐可能漏检。钢琴双手编配仍会单独生成节奏型。

当伴奏音符足够时，V10 按音区及相距不超过 48 毫秒的起音分出低音、和弦与分解伴奏，鼓组单列。声部名称表示音符在编配中的作用，无法据此判断原录音用的是哪件乐器。短片段可保留合并的伴奏轨。识别到的细微音高变化可供工坊内部分弦乐和管乐回放，导出的 MIDI 主要用于音符和音轨交换。

均衡和精细模式额外分频复核低音与和弦。浏览器在本机完成计算，本地服务安装 SciPy 后支持分频和低频峰值检测，鼓轨提取需要 librosa。保守滤噪跳过分频复核。乐器替换会改变音色，密集失真吉他、合成低音和混响仍可能造成错音。

「完整乐谱识别」的本地双轨引擎会抽样检查歌声。检测到明显歌声时会额外分析整首人声，按原音高、原时间与伴奏合并，耗时较长。纯器乐可选本地极速引擎跳过歌声检查。浏览器全谱模式直接分析混音。运行 `python scripts/benchmark_melody.py --full` 可用两轨原谱检查全谱识别的多弹和漏弹。

浏览器首次使用按需加载约 89 MB 的分离模型和运行库、约 51 MB 的歌声模型。人声分离优先用 WebGPU，不支持时改用 WASM。纯器乐或资源有限时，可在「单声部主旋律 → 高级设置 → 识别引擎」选择「快速主旋律」跳过人声模型。离线演奏包不包含这些 AI 文件，离线识谱前需在有网络时先使用对应的识别功能。

重混响、多人和声、失真和音域重叠可能造成伴奏残留、漏音或主奏选择错误。分离结果包含和声，无法指定某一位歌手。

主旋律追踪会在旋律中断或突然跳八度时，用波形周期、音高和起音强度交叉检查低音主奏。运行 `python scripts/benchmark_melody.py` 可将内置双轨曲谱的前 12 秒混音后重新识别。加上 `--octave-down` 可单独降低主奏八度。音符 F1 按音高一致、起音偏差不超过 80 毫秒一对一匹配。测试只衡量这些合成混音。

| 本地回归，6 首各 12 秒 | 命中 / 参考 | 输出音符 | 音符 F1 |
| --- | ---: | ---: | ---: |
| 原调主旋律 | 296 / 298 | 307 | 97.9% |
| 主奏低八度 | 270 / 298 | 289 | 92.0% |
| 完整双轨 | 547 / 571 | 574 | 95.5% |

这些结果取自本地引擎。真实歌曲请用原曲对照复核走音、连音和节奏，浏览器引擎的结果也可能不同。

识谱不会自动修改已存曲目。要更新整曲，请重新导入原文件。局部可在工作台关联原曲、重识别并另存。音频上限为 35 MB，浏览器分析前 6 分钟，本地分析前 7 分钟。MIDI 导出只包含识别到的音符和音轨，不携带原唱录音。

| 识别模式 | 运行环境与依赖 | 核心声学与识别能力 |
| :--- | :--- | :--- |
| **纯浏览器离线模式** | 零依赖（GitHub Pages 直接可用）<br/>按需懒加载本地 **Spotify Basic Pitch（Apache-2.0）+ TF.js WebGL GPU**（音符识别约 2 MB，人声分离另计） | 内置 **静音门控动态均衡 + 局部密度自适应解码器**（稀疏弱音自动补全、密集和弦抑制尾音重触发与泛音幽灵），完成全音域复音识别、Krumhansl-Schmuckler 调式估算、BPM 估算与鼓点通道提取，支持随时取消 |
| **本地工作站增强模式** | 运行 `serve_workshop.py` 时前端自动探测<br/>本机 Python C++ **ONNXRuntime Basic Pitch + Librosa 保瞬态 HPSS** | 极速模式直接识别原声；双轨分奏交叉比对原声与分离后的旋律，并检查泛音、和弦弱音及底鼓干扰。 |

钢琴双手编配会根据检测到的节拍、低音和旋律生成伴奏，适合节奏稳定的流行歌曲。节拍不稳定、低音或人声线索不足时保留实测声部。要保留原有钢琴和弦请选「完整乐谱识别」。选「多声部分轨」可保留实测伴奏与低音，钢琴默认关闭鼓轨，其他乐器默认开启。需要快速主旋律时先把识别目标切到「单声部主旋律」。

- **「我的导入」IndexedDB 本地曲库（`quyin_3d_workshop_v1` / `user_midis`）**：导入 `.mid / .midi` 自动静默保存原始 `ArrayBuffer` 与元数据（同名且内容逐字节相同时去重，同名同大小但内容不同的文件分别保留，隐私/配额受限自动降级内存播放）；刷新或重开后自动恢复至「我的导入 (N)」分类、全库「本地」徽标、乐谱选曲下拉框 `#scorePieceSelect` 及上下首连播队列，支持一键按保存乐器开演、行内重命名、二次轻确认删除与扒谱 `.mid` 导出。

#### 精选曲库、同步乐谱与创作套件

- **25 首精选曲库（21 份核验 `.mid` + 4 首内置）**：覆盖钢琴、吉他、打击乐、民乐、管弦五大分类与全部 8 件乐器，含 **6 首双轨精编动漫摇滚电吉他名曲**——**《孤独摇滚！》**《青春情结》《若能化作星座》《吉他与孤独与蓝色星球》与 **《轻音少女！》**《轻飘飘时间》《相遇天使》《Utauyo!! MIRACLE》——以及古典、影视、国风与原声鼓组律动示范曲。
- **双模式同步乐谱、跟弹与听音训练**：简谱支持按小节虚拟分页与首调/固定调切换，五线谱支持 SVG 左侧固定谱号与横向平滑跟随；支持 `0.50x–1.50x` 变速、A-B 循环、分声部等待跟弹与错音难点一键循环；交互式听音训练覆盖单音、音程与和弦，支持键盘、琴键、MIDI 或麦克风作答。

| 创作与演出工具 | 核心特性 |
| :--- | :--- |
| **文字简谱与和弦快写器** (`#jianpuDialog`) | 支持 `1–7`、`0` 休止、高低八度（`'` / `,`）、升降号、八分/十六分时值、延音线及低音区多声部和弦（如 `[1, 5, 1 3 5 1']`），一键 3D 演奏、写入 Looper 或导出标准 `.mid` |
| **5 风格智能伴奏引擎** (`Auto-Arranger`) | 内置流行抒情、动漫摇滚、爵士摇摆、国风雅乐、华尔兹 5 种风格，实时响应和弦垫/键盘和声，支持加花（Fill-In）与和弦锁定 |
| **3D 麦克风实时调音** (`YIN Pitch Tuner`) | 纯前端低延迟音高检测与 ±50 音分指针表，可将真琴或人声识别音高实时桥接至跟弹等待模式与听音训练 |
| **音乐会节目单连播** | 内置东方诗韵、古典浪漫、轻音燃曲 Live 三套精选节目单，支持自定义增曲与幕间标题转场自动连演 |
| **量化 Looper 与三格式成片导出** | 支持 2 / 4 / 8 小节跨边界前瞻叠录与 `1/8`、`1/16` 拍量化；支持 **AudioWorklet 无损立体声 WAV**、**16:9 横屏 & 9:16 竖屏音画视频（`#exportStudioDialog`，含金边片头水印、对称频谱条、时间字幕与实时和弦字幕）**、**标准多轨 `.mid`** 与 URL Hash 舞台配方分享 |

---

### 5. 六座 360° 演奏厅

在舞台空白处拖动可自由转动视角，按 **Alt+O** 可开启自动环绕。歌剧厅另一侧有两层观众包厢，书韵殿沿弧形书架延伸出阅读廊。两座樱花庭院用错落的花树接上回廊，青绿亭可以看到竹林和远塔，镜星海的山脊、水雾与莲灯沿湖岸环绕。

下图每行是同一场馆的 **正面、转过 135°、背面** 实机画面。自上而下依次为绯红殿、胧月樱、镜星海、青绿亭、落樱阁、书韵殿。

[![六座场馆的三种环绕视角](./docs/screenshots/v07.29/orbit.jpg)](./docs/screenshots/v07.29/orbit.jpg)

六个场馆的 GLB 合计 **794.2 KB、108,682 个三角面、58 个图元**，保留 8 位法线、448 像素樱花图集和 Draco 压缩。新增布景沿用原有材质批次。远景与俯拍时，场馆以水面为基准随相机距离扩大，避免镜头被近侧建筑遮住。乐器和中央舞台保持原尺寸。

首屏优先解码乐器，只加载当前场馆。桌面端在场馆卡片上停留可提前解码，移动端最多保留两座已解码场馆。山景按山脊分层烘焙，哑光建筑共享着色器，乐器和抛光金属保留 PMREM 环境反射。

<table>
  <tr>
    <td width="33%" align="center">
      <img src="./docs/screenshots/v7.5/venue_phrolova_opera.jpg" alt="绯红殿" width="100%" /><br/>
      <strong>绯红殿</strong><br/><sub>鎏金管风琴 · 玫瑰彩窗 · 绯红帷幕</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/v7.5/venue_moonlit_sakura.jpg" alt="胧月樱" width="100%" /><br/>
      <strong>胧月樱</strong><br/><sub>月下垂樱 · 石灯与飞瀑 · 靛蓝山影</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/v7.5/venue_mirror_lake.jpg" alt="镜星海" width="100%" /><br/>
      <strong>镜星海</strong><br/><sub>层叠雪峰 · 水上莲灯 · 星穹倒影</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" align="center">
      <img src="./docs/screenshots/v7.5/venue_qinglv_pavilion.jpg" alt="青绿亭" width="100%" /><br/>
      <strong>青绿亭</strong><br/><sub>竹影宫灯 · 飞檐塔 · 金线青绿山水</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/v7.5/venue_spring_sakura.jpg" alt="落樱阁" width="100%" /><br/>
      <strong>落樱阁</strong><br/><sub>双樱花拱 · 彩绘纸灯 · 暮春暖霞</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/v7.5/venue_baroque_library.jpg" alt="书韵殿" width="100%" /><br/>
      <strong>书韵殿</strong><br/><sub>彩绘高窗 · 烫金书脊 · 烛光旋梯</sub>
    </td>
  </tr>
</table>

> [!TIP]
> **加载与离线演奏**：根据上次选择或分享链接并行预加载乐器与场馆，优先解码乐器。本地预览服务器支持 gzip 和 ETag。静置 2.4 秒后舞台降至约 30 fps，10 秒后降至约 12 fps，演奏、运镜和录屏时恢复正常刷新。打开 **「工具 ▾ → 下载离线演奏包」** 可缓存全部 8 件乐器、6 座演奏厅、264 份实录音频和 21 首内置 MIDI（**299 项，约 12 MB**）。等待显示“已就绪”后即可离线演奏。

---

## 二、系统与代码架构

### 1. 架构设计原则

1. **零构建原生 ES Modules（No-Bundler）**：不依赖 Webpack / Vite / npm 运行时打包，通过标准 `<script type="importmap">` 与 `<link rel="modulepreload">` 直连本地托管的 `./vendor/three/`，核心源码控制在 **32 个高内聚 ES 模块（`<= 32` 预算）** 与 **单文件 `@layer` CSS（`css/workshop.css`）**。
2. **数据驱动 + 策略化可扩展架构**：
   - 全部 8 件乐器的模型路径、相机机位、5–6 锚点核心采样表、声学包络 / EQ / `cabBus` / `twinGuitar` 配方、指法表、导览热点与 `rigConfig` 统一声明在 [`js/instruments/defs.js`](./js/instruments/defs.js)，经由 [`js/instruments/registry.js`](./js/instruments/registry.js) 驱动音频、3D 舞台及前端控件。
   - [`js/stage/instrument-rigs.js`](./js/stage/instrument-rigs.js) 采用可注册策略引擎 `RIG_STRATEGIES` + `registerRigStrategy(type, handler)`，内置 `keyboard88`、`pluckedStrings`、`frettedStrings`、`fluteHoles`、`brassValves`、`bowedStrings`、`percussionKit` 七类通用机械联动策略。
3. **原生 Top-Layer 现代交互**：采用原生 `<div popover="auto">` 锚点浮层（场馆 / 机位 / 顶栏音量 / 创作工具）与 `<dialog closedby="any">` 模态框（音频 AI 扒谱 / 简谱快写 / 成片导出 / 快捷键百科），配合右侧三页签抽屉（**曲库 / 创作 / 音效**，`inert` 无障碍隔离）实现全端零截断、零横向溢出体验。
4. **分级离线缓存**：[`sw.js`](./sw.js) 安装时预存页面、32 个 JS 模块、Three.js、Draco WASM、默认场馆、默认钢琴及 6 枚钢琴核心采样。其余资产按需缓存，`CACHE_ALL_ASSETS` 可一次补齐 **299 项**演奏资源。Basic Pitch 转谱权重在使用转谱功能时单独加载。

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
    UI["js/ui/ (repertoire-panel · keyboard-dock · import-controller · capture-share · input-bindings · offline-pwa · score-renderer · waterfall · track-mixer · ear-trainer · studio-modals)"]
  end

  subgraph OfflineLayer["离线托管与资产层"]
    VENDOR["vendor/ (Three.js 0.187.0 + Draco WASM + Basic Pitch 离线 AI 模型)"]
    ASSETS["assets/ (8 套法线/ORM 乐器 GLB · 6 座演奏厅 GLB · 264 实录 MP3 · 21 首标准 MID)"]
    PWA["manifest.webmanifest + sw.js (分层预缓存 + 299 项离线演奏包)"]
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

### 3. 核心模块职责与目录结构

<details>
<summary><strong>点击展开：32 个核心模块与样式 / PWA 职责明细表</strong></summary>

<br/>

| 模块路径 | 核心类 / 导出 | 职责与关键实现机制 |
| :--- | :--- | :--- |
| [`js/app.js`](./js/app.js) | 应用入口协调层 | 聚合键盘、2D 琴键（含移动端触控滑奏与 10 键鼓垫）、和弦垫、Web MIDI 与 3D 射线回调；维护居中 8 乐器顶栏、顶栏音量浮层、曲目上下首与播放模式、多选合奏控制、跨输入 Scale Lock 与 `v6` 偏好持久化。 |
| [`js/constants.js`](./js/constants.js) | `SCALES` · `DRUM_PADS`<br/>`GUZHENG_TUNINGS`<br/>`GUITAR_STRING_MIDIS`<br/>`STAGE_THEMES`<br/>`quantizeMidiToScale` | 集中定义键盘与鼓组键位映射、5 种音阶量化、5–6 锚点核心采样表、古筝五声定弦、吉他六弦标准定弦、440/432/415Hz 与五度相生律音分偏移、力度曲线及 6 座舞台主题。 |
| [`js/instruments/defs.js`](./js/instruments/defs.js)<br/>[`js/instruments/registry.js`](./js/instruments/registry.js) | `BUILTIN_INSTRUMENT_DEFS`<br/>`DIZI_FINGERING_MODES`<br/>`HORN_VALVE_MASKS`<br/>`listInstruments`<br/>`registerInstrument` | 8 件乐器的统一配置文件（钢琴→竖琴→小提琴→竹笛→吉他→古筝→圆号→架子鼓）：声明元数据、采样点表、声学与 `cabBus`/`twinGuitar` 配方、4 组相机机位、`rigConfig` 策略参数、竹笛双指法、圆号三转阀掩码与 3D 导览热点。 |
| [`js/audio/audio-engine.js`](./js/audio/audio-engine.js) | `ConcertAudioEngine` | 5–6 锚点快速预拉取与首键优先解码；26Hz 去直流高通 + 动态限幅 + 2× 过采样软削波主总线；100% 线性零互调失真吉他 `cabBus`、Twin-Guitar 立体声舞台声像、交替拨弦微动态、安全延迟揉弦与 `scheduleStopOnce` 生命周期保护；Virtuosity 11 声部鼓组与踩镲制音；多乐器同台合奏响度自适应、三踏板、IR 混响与独立节拍器。 |
| [`js/audio/arranger.js`](./js/audio/arranger.js)<br/>[`js/audio/pitch-tuner.js`](./js/audio/pitch-tuner.js) | `AutoArrangerEngine`<br/>`ARRANGER_STYLES`<br/>`MicPitchTuner` | 5 风格智能伴奏引擎（支持实时和声追踪、加花 Fill-In 与和弦锁定）及纯前端 YIN 自相关麦克风实时调音与原声跟弹/听音桥接。 |
| [`js/audio/recorders.js`](./js/audio/recorders.js) | `RECORDER_WORKLET_CODE`<br/>`encodeStereoWav`<br/>`StageVideoRecorder`<br/>`encodeSmfMidi`<br/>`MultiTrackLooper` | 提供不阻塞主线程的 Transferable WAV Worklet、16:9 / 9:16 60fps 音画合成录屏器、SMF Type 1 二进制编码器，以及支持跨循环边界无缝前瞻与 `1/8`、`1/16` 节奏量化的多轨 Looper。 |
| [`js/midi/smf-parser.js`](./js/midi/smf-parser.js)<br/>[`js/midi/user-midi-store.js`](./js/midi/user-midi-store.js)<br/>[`js/midi/audio-transcriber.js`](./js/midi/audio-transcriber.js)<br/>[`js/midi/repertoire.js`](./js/midi/repertoire.js)<br/>[`js/midi/jianpu-parser.js`](./js/midi/jianpu-parser.js) | `parseMidiFile`<br/>`saveUserMidi`<br/>`renameUserMidi`<br/>`deleteUserMidi`<br/>`transcribeAudioFile`<br/>`BUILTIN_MIDIS`<br/>`parseJianpuText` | 完整解析 SMF Type 0/1 音轨（含变速表 `tempoMap`、跨轨去重与 GM 鼓轨识别）、原生 IndexedDB（`quyin_3d_workshop_v1` / `user_midis`）本地 `.mid` 二进制持久化与隐私降级、双模 MP3/WAV AI 扒谱引擎（纯浏览器 Basic Pitch TF.js WebGL + 本地 ONNXRuntime/HPSS API）、25 首精选曲库及文字简谱解析器。 |
| [`js/midi/playback-clock.js`](./js/midi/playback-clock.js) | `MidiPlaybackClock` | 25ms 周期 + 75ms Lookahead 前瞻调度器（锚定 `audioCtx.currentTime`），内置交响分部 / 全员齐奏编排、Twin-Guitar 角色分配、鼓组自动律动编配、单音乐器主旋律规划、多轨混音路由、变速、A-B 循环与分轨跟弹等待评分。 |
| [`js/stage/stage-3d.js`](./js/stage/stage-3d.js)<br/>[`js/stage/stage-venues.js`](./js/stage/stage-venues.js)<br/>[`js/stage/instrument-rigs.js`](./js/stage/instrument-rigs.js) | `ConcertStage3D`<br/>`StageVenueController`<br/>`InstrumentRigController`<br/>`RIG_STRATEGIES` | 管理 WebGL2 场景、6 座场馆专属 PMREM 环境反射、选择性阴影投射、2–8 件多乐器同台弧形编排与乐器/场馆双显存 LRU、镜面星海湖水着色器与单 Draw Call 粒子；7 类策略化 Rig 引擎（含 88 键共享发光材质池与低 GC 渲染循环）同步驱动全部在场 3D 乐器机械联动。 |
| [`js/ui/repertoire-panel.js`](./js/ui/repertoire-panel.js)<br/>[`js/ui/keyboard-dock.js`](./js/ui/keyboard-dock.js)<br/>[`js/ui/import-controller.js`](./js/ui/import-controller.js)<br/>[`js/ui/capture-share.js`](./js/ui/capture-share.js)<br/>[`js/ui/input-bindings.js`](./js/ui/input-bindings.js)<br/>[`js/ui/offline-pwa.js`](./js/ui/offline-pwa.js)<br/>[`js/ui/score-renderer.js`](./js/ui/score-renderer.js)<br/>[`js/ui/waterfall.js`](./js/ui/waterfall.js)<br/>[`js/ui/track-mixer.js`](./js/ui/track-mixer.js)<br/>[`js/ui/ear-trainer.js`](./js/ui/ear-trainer.js)<br/>[`js/ui/studio-modals.js`](./js/ui/studio-modals.js) | `createRepertoirePanel`<br/>`createKeyboardDock`<br/>`createImportController`<br/>`createCaptureShareController`<br/>`createInputBindings`<br/>`createOfflinePwaController`<br/>`ScoreRenderer`<br/>`WaterfallVisualizer`<br/>`TrackMixerUI`<br/>`EarTrainerUI`<br/>`createStudioController` | 右侧曲库列表/本地曲库管理与播控进度、2D 琴键/鼓垫/和弦垫（`DocumentFragment` 批量渲染）、音频与 MIDI 导入路由、舞台录屏/WAV/Looper/URL 分享、全局快捷键与 Web MIDI 硬件接入、PWA 离线预存与 SW 生命周期、虚拟分页简谱与五线谱、静止帧缓存瀑布流、多轨混音台、听音训练与工坊弹窗控制器。 |
| [`css/workshop.css`](./css/workshop.css) | 分层样式表（`@layer`） | 采用 `reset / tokens / layout / components / overlays / responsive` 六层架构；合成器 `transform` 动效、完整 Firefox 滑块样式、原生 `:modal` 滚动锁定与选择性 `prefers-reduced-motion` 支持，保障全端零截断、零层叠穿透与零横向溢出。 |
| [工作台](./js/ui/workbench.js) 与 [谱面操作](./js/midi/score-edit.js) | 卷帘校谱 | 原曲对照、分轨试听、历史操作、选段重识别与另存。 |
| [演奏与练习](./js/ui/concert.js) 与 [曲库](./js/ui/collection.js) | 设置和本机数据 | 运镜、乐器技法、跟拍统计、分组及备份。 |
| [`sw.js`](./sw.js) & [`manifest.webmanifest`](./manifest.webmanifest) | PWA 分层离线缓存 | 安装时预存核心资源；一键下载 299 项离线演奏资源，断点续存缺少的文件。Basic Pitch AI 权重按需缓存，文本壳层采用 `event.waitUntil` 保护的 Stale-While-Revalidate。 |

</details>

<details>
<summary><strong>点击展开：项目完整目录结构</strong></summary>

```text
quyin-3d-workshop/
├── index.html                      # 语义化页面壳、modulepreload、Native Popover/Dialog 与本地 ImportMap
├── manifest.webmanifest            # PWA 应用清单
├── sw.js                           # 分层策略离线 Service Worker（299 项一键预存）
├── vendor/
│   ├── three/                      # 本地托管 Three.js 0.187.0 核心、扩展加载器与 Draco WASM 解码器
│   ├── score/                     # 简谱和五线谱图像识别模型
│   ├── vocals/                    # Kim Vocal 2、ONNX Runtime Web 和 PFFFT
│   └── basic-pitch/                # 本地托管 Spotify Basic Pitch (Apache-2.0) TF.js + ONNX 离线权重
├── css/
│   └── workshop.css                # 单文件 @layer 主题联动玻璃态与全端响应式样式表
├── js/                             # 32 个原生 ES 模块（<= 32 预算）
│   ├── app.js                      # 主控协调层、输入路由、0px 漂移顶栏、AI 扒谱与「我的导入」库、生命周期收口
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
│   │   ├── score-edit.js           # 选段、音符编排、复核和声部匹配
│   │   ├── smf-parser.js           # SMF Type 0/1 多轨解析、GM 鼓轨识别、去重与踏板润色、和弦识别
│   │   ├── repertoire.js           # 25 首精选曲库单一数据源与分类配置
│   │   ├── jianpu-parser.js        # 文字简谱与低音区多声部和弦快写解析器
│   │   └── playback-clock.js       # Web Audio 前瞻播放时钟、交响合奏编排、混音路由与跟弹评分
│   ├── stage/
│   │   ├── stage-3d.js             # Three.js 场景、场馆 PMREM IBL、选择性阴影、2-8 乐器合奏与显存 LRU
│   │   ├── stage-venues.js         # 6 座诗意 3D 演奏厅引擎、镜面星海湖水着色器与显存 LRU（<=2）
│   │   └── instrument-rigs.js      # 7 类可插拔 RIG_STRATEGIES 引擎（含 88 键共享材质池与零 GC 动画）
│   └── ui/
│       ├── workbench.js            # 工作台与卷帘校谱
│       ├── concert.js              # 演奏设置、镜头顺序、练习统计
│       ├── collection.js           # 曲库管理、二进制备份与追加恢复
│       ├── repertoire-panel.js     # 右侧曲库列表、分类筛选、本地导入管理（重命名/删除）与播控进度
│       ├── keyboard-dock.js        # 2D 琴键（36/88键）、简谱键、10键鼓垫与 Golden-8 和弦垫
│       ├── import-controller.js    # .mid / MP3 / WAV 导入路由与 AI 扒谱弹窗控制
│       ├── capture-share.js        # 舞台录屏、无损 WAV 录音、Looper 面板、MIDI 导出与配方分享
│       ├── input-bindings.js       # 全局快捷键、黑白全键/简谱键盘映射与 Web MIDI 硬件外设接入
│       ├── offline-pwa.js          # 离线演奏包、Service Worker 更新与 <dialog> 兼容层
│       ├── score-renderer.js       # 虚拟分页简谱与 112px 固定谱号 SVG 五线谱渲染器
│       ├── waterfall.js            # 2D Canvas 音符瀑布流、静止帧缓存、实时频谱与上行光带
│       ├── track-mixer.js          # 多轨 MIDI 室内乐混音台 UI（M/S/音色路由）
│       ├── ear-trainer.js          # 交互式听音训练 UI（单音 / 音程 / 和弦）
│       └── studio-modals.js        # 简谱快写、16:9/9:16 成片导出、音乐会节目单与伴奏/调音 UI 控制器
├── assets/
│   ├── *.glb                       # 8 件法线 + ORM + Draco + WebP 3D 乐器模型（总计 1202.6 KB）
│   ├── stages/*.glb                # 6 座 Draco + WebP 演奏厅场景（总计 794.2 KB）
│   ├── icons/                      # PWA 标准光栅 PNG 应用图标（192px / 512px，支持 maskable）
│   ├── midi/                       # 21 首标准内置 SMF MIDI 乐谱
│   └── samples/                    # 264 份音频（143 个锚点 + 钢琴 82 份扩展采样 + 吉他 17 份轻拨 + 鼓组 22 份轻击与轮替录音）
├── docs/screenshots/               # README 实机截图（16 张）与场馆环绕视角总览（1 张）
├── scripts/
│   ├── stages/                     # 5 座模块化高精场馆 Blender 构建脚本（胧月樱/镜星海/青绿亭/落樱阁/书韵殿）
│   ├── local_transcriber.py        # 本地 ONNXRuntime Basic Pitch + Librosa HPSS 旋律/鼓点双轨扒谱引擎
│   ├── install_gpu_transcriber.py  # 可选 CUDA GPU 精细钢琴/Demucs 乐队分轨一键安装向导
│   ├── verify_orbit.mjs            # 用本地 Draco 和 Three.js 对六馆做 2,160 次环向射线检查
│   ├── verify_transcription.mjs    # 主旋律、休止、分轨与 MIDI 回读校验
│   ├── verify_timbre.mjs           # 力度层、鼓件隔离、音色参数、双声道循环接缝
│   ├── verify_v10.mjs              # 工作台与转谱回归，由主校验脚本调用
│   └── verify_workshop.mjs         # 37 项自动化完整性与架构守卫校验脚本
├── build_3d_instruments.py         # Blender 5.2+ 8 件乐器程序化建模（Normal+ORM+合批+去镜像）与导出脚本
├── build_3d_stages.py              # Blender 5.2+ 六馆生成与 Draco 导出入口，共用 scenography.py 和 stage_export.py
├── download_samples.py             # 143 个实录采样拉取、Virtuosity 多麦鼓组融合与双麦 V30 Les Paul 母带脚本
├── serve_workshop.py               # 多线程开发服务器（支持 `--lan` 局域网联调与 `/api/transcribe` 本地扒谱接口）
├── 启动穹音3D乐器工坊.bat           # Windows 一键启动本地服务脚本（默认端口 19001）
├── 启动局域网预览.bat               # Windows 一键启动局域网联调脚本（0.0.0.0:19001，手机同 Wi-Fi 直连）
├── LICENSE                         # 源码可见·禁止商用与独立再发布许可（支持本地二创并提交 PR）
└── README.md
```

</details>

### 4. 插件化扩展新乐器指南

借助 `js/instruments/` 动态注册表与 `RIG_STRATEGIES` 策略化 Rig 引擎，接入新乐器（如二胡、大提琴、琵琶、萨克斯）无需改动主控 HTML 或核心引擎逻辑，仅需 2 步：

1. **生成模型与采样**：在 [`build_3d_instruments.py`](./build_3d_instruments.py) 中新增建模函数并导出至 `assets/<id>.glb`，在 `assets/samples/<id>/` 放入对应实录 `.mp3`。
2. **注册乐器描述符**：在 [`js/instruments/defs.js`](./js/instruments/defs.js) 的 `BUILTIN_INSTRUMENT_DEFS` 中追加配置（或运行时调用 `registerInstrument(def)`），声明 `id`、`modelUrl`、`samples`（含 5–6 枚 `core` 锚点）、`acoustics`、`cameras`、`hotspots` 以及 `rigConfig`（复用现有 7 类策略或调用 `registerRigStrategy` 注册新策略）——前端切换标签、叠音、伴奏与混音台选项将自动生成。

---

## 三、快速开始与校验

### 1. 安装与启动

| 系统 | 下载安装包 | 安装步骤 |
| --- | --- | --- |
| Windows 10 / 11 x64 | **[Windows 中文安装向导](https://github.com/SherlockYzz/quyin-3d-workshop/releases/download/v10.0/QuYin-3D-Workshop-v10.0-Windows-x64.msi)** | 双击 MSI，阅读协议并安装。从桌面或开始菜单打开穹音。 |
| macOS 13 及以上 | **[Mac 通用版](https://github.com/SherlockYzz/quyin-3d-workshop/releases/download/v10.0/QuYin-3D-Workshop-v10.0-macOS-Universal.dmg)** | 打开 DMG，将穹音拖进 Applications，再从「应用程序」打开。Apple 芯片与 Intel 共用一个包。 |
| 手机、平板或其他系统 | **[在线演奏](https://sherlockyzz.github.io/quyin-3d-workshop/)** | 浏览器直接打开，无需安装。 |

**首次使用**　Windows 安装包未签名，Mac 版未经 Apple 公证，系统可能提示或拦截。遇到拦截可直接使用[网页版](https://sherlockyzz.github.io/quyin-3d-workshop/)，无需更改安全设置。请使用支持 WebGL 2 的浏览器。

两个安装包均包含乐器、场馆、采样、曲库与浏览器端识谱模型。启动器会在默认浏览器中打开 [本机工坊](http://127.0.0.1:19010/)，关闭全部工坊页面约 5 分钟后自动退出。可选的 Python AI 后端仅在源码版中提供。

**旧版迁移**　网页版、旧版端口 19001 和新安装版端口 19010 各自保存曲库。请先在旧版「工作台 → 曲库」导出 `.quyin` 备份，再在新版恢复。更换浏览器或设备也可使用相同步骤。

#### 从源码运行（仅开发者需要 Python 3.10 或更高版本）

浏览器会限制 `file://` 直接加载 ES 模块，请使用项目自带的 HTTP 服务。

```bash
git clone https://github.com/SherlockYzz/quyin-3d-workshop.git
cd quyin-3d-workshop
```

- **Windows 一键启动**：双击根目录的 **`启动穹音3D乐器工坊.bat`**，自动在 `19001` 端口启动本地服务并打开浏览器；同 Wi-Fi 手机/平板预览可双击 **`启动局域网预览.bat`**。
- **命令行 / 局域网手机联调**（macOS / Linux / Windows）：
  ```bash
  # 本机访问 http://127.0.0.1:19001/
  python serve_workshop.py 19001

  # 局域网手机真机测试（自动输出局域网访问地址）
  python serve_workshop.py 19001 --lan
  ```

### 2. 自动化完整性校验

内置零依赖 Node.js 校验脚本 [`scripts/verify_workshop.mjs`](./scripts/verify_workshop.mjs)，一键验证 **37 项**核心完整性检查（JS 语法与 `<= 32` 模块守卫、单 CSS 与 `@layer` 优先级、零外部 CDN、本地 Three.js/Draco 与 Basic Pitch 离线权重、PWA 缓存版本与 299 项离线包、六馆 360° 射线、音色与双声道循环、14 套 GLB 体积与 PBR 法线/ORM/背面剔除/零 `texCoord: -1`、264 份实录音频、21 首 MIDI 回环与 25 首曲库规范、6 首动漫电吉他洁净度、双模 AI 扒谱与 IndexedDB 本地库、88 键材质池与场馆 PMREM 反射、Blender 脚本与 `.gitignore` 隔离）：

```bash
node scripts/verify_workshop.mjs
```

浏览器交互回归可单独运行。启动本地服务后，在已安装 Chrome、Node.js 能加载 `playwright-core` 的环境中运行 `node scripts/verify_browser_v10.mjs 19001`。脚本在临时浏览器环境里测试卷帘编辑、曲库跨环境恢复、原文件保存选项、离线重载和手机宽度布局。日常运行工坊无需安装 Playwright。

安装 NumPy、SciPy、SoundFile 和 ONNX Runtime 后，运行 `python scripts/verify_song_model.py` 可检查 18 组混合单音在立体声与单声道下的主音识别。测试使用工坊已有的乐器采样，只验证干扰过滤，不能用来估算真人演唱的准确率。

更换实录采样后，可用安装了 NumPy 和 SoundFile 的 Python 环境运行 `python scripts/calibrate_samples.py --write`，再检查 `js/constants.js` 中的校准表。省略 `--write` 可复核现有表。浏览器运行和常规 Node.js 校验均不依赖这两个 Python 包。

### 3. 在线官方体验

官方最新在线体验站点统一发布于：[https://sherlockyzz.github.io/quyin-3d-workshop/](https://sherlockyzz.github.io/quyin-3d-workshop/)（源码可见，个人可在本地运行与二创；请勿利用 Fork 自行部署公开镜像或二次发布，详见下方许可协议）。

---

## 四、操作与快捷键速查

### 1. 演奏音符与踏板（默认「黑白全键」直弹）

| 操作 / 快捷键 | 控制范围 | 说明 |
| :--- | :--- | :--- |
| <kbd>Q</kbd> <kbd>W</kbd> <kbd>E</kbd> <kbd>R</kbd> <kbd>T</kbd> <kbd>Y</kbd> <kbd>U</kbd> <kbd>I</kbd> <kbd>O</kbd> <kbd>P</kbd> | 中/高音白键 `C4–E5` | 直接演奏中/高音自然音阶 |
| <kbd>2</kbd> <kbd>3</kbd> · <kbd>5</kbd> <kbd>6</kbd> <kbd>7</kbd> · <kbd>9</kbd> <kbd>0</kbd> | 中/高音黑键 `C#4–D#5` | 对应琴键上方位置直接演奏升半音黑键（无需按 `Shift`） |
| <kbd>Z</kbd> <kbd>X</kbd> <kbd>C</kbd> <kbd>V</kbd> <kbd>B</kbd> <kbd>N</kbd> <kbd>M</kbd> | 低音白键 `C3–B3` | 直接演奏低音自然音阶；架子鼓模式下映射为底鼓/军鼓/踩镲/通鼓/镲片 |
| <kbd>S</kbd> <kbd>D</kbd> · <kbd>G</kbd> <kbd>H</kbd> <kbd>J</kbd> | 低音黑键 `C#3–A#3` | 直接演奏低音区升半音黑键（无需按 `Shift`） |
| **底栏 `黑白全键 ↔ 简谱21键`** | 布局切换 | 一键切回经典 `1~7` / `A~J` / `Q~U` / `Z~M` + `Shift` 升半音模式 |
| <kbd>[</kbd> / <kbd>]</kbd> | 八度移位 | 快速降低 / 升高键盘与 2D 琴键音域（`-2 ~ +2` 八度） |
| <kbd>`</kbd> / <kbd>\</kbd> | 延音踏板（`CC64`） | 按住 <kbd>`</kbd> 临时踩下延音、松开释放；按 <kbd>\</kbd> 切换延音踏板锁定（ON / OFF） |

### 2. 播放、声场与舞台常用快捷键

| 操作 / 快捷键 | 控制范围 | 说明 |
| :--- | :--- | :--- |
| <kbd>Space</kbd> | 播放 / 暂停 | 播放或暂停当前曲目（未选曲时自动播放当前乐器默认示范曲） |
| <kbd>,</kbd> / <kbd>.</kbd> | 曲目切换 | 切换上一首 / 下一首曲目 |
| <kbd>←</kbd> / <kbd>→</kbd> | 进度 / 机位 | 已加载曲目时快退 / 快进 5 秒；未加载时切换机位（<kbd>Shift</kbd> + <kbd>←</kbd>/<kbd>→</kbd> 始终切机位） |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>;</kbd> | 音量 / 静音 | 主音量增加 / 减少 `10%`（`0% ~ 180%`，全滑块联动）/ 主音频静音与恢复 |
| <kbd>-</kbd> / <kbd>=</kbd> / <kbd>Alt</kbd>+<kbd>0</kbd> | 全局移调 | 降半音 / 升半音 / 一键复位为 `0 (C调)` |
| <kbd>Alt</kbd> + <kbd>1</kbd>~<kbd>8</kbd> | 切换乐器 | 按顶栏顺序直接切换 1~8 号乐器 |
| <kbd>K</kbd> / <kbd>L</kbd> / <kbd>'</kbd> | 常用面板 | 开关节拍器 / 控制台抽屉 / 一键和弦伴奏垫 |
| <kbd>Alt</kbd>+<kbd>P</kbd> / <kbd>O</kbd> / <kbd>I</kbd> | 乐谱与 3D 舞台 | 开关同步乐谱面板 / 3D 匀速环绕 / 3D 乐器结构导览 |
| <kbd>Esc</kbd> | 智能分层关闭 | 依次关闭弹窗 → 浮层 → 退出 3D 导览 → 隐藏乐谱 → 紧急止音与释放延音 |
| <kbd>?</kbd> / <kbd>F1</kbd> | 快捷键与百科 | 打开演奏指南、完整快捷键表与八大乐器档案弹窗 |
| **鼠标 / 触控 / 拖拽文件 / Web MIDI** | 多端交互与导入 | 支持 3D 模型与 2D 琴键点击滑奏、拖入 `.mp3/.wav/.flac/.m4a` AI 自动扒谱或拖入 `.mid` 即刻加载、Web MIDI 外设即插即用 |

---

## 五、资产重建管线（Blender & 采样）

- **重建全部或指定 3D 乐器模型**（需 Blender 5.2+，内置 `mirror_scene_y()` 去镜像校准与自动 Draco + WebP 压缩导出）：
  ```bash
  blender --background --python build_3d_instruments.py

  # 仅重建指定乐器（如 grand_piano 与 drum_kit）：
  blender --background --python build_3d_instruments.py -- --only piano drums
  ```
- **校验 / 重新拉取 143 个实录音域锚点**（需 Python 3、`numpy`、`scipy` 与 `ffmpeg`，内置 Virtuosity 多麦位鼓组融合与 8× 过采样双级过载 + 双麦 Celestion V30 箱体卷积母带）：
  ```bash
  python download_samples.py
  ```

---

## 六、社区二创与 Pull Request 贡献指南（严选审核制）

非常欢迎音乐与 3D 图形爱好者 **体验本站、Fork / Clone 本仓库至本地学习与二次创作**（例如基于插件化注册表新增二胡、琵琶、大提琴、萨克斯等新乐器，或补充优质曲谱与交互优化），并通过 **Pull Request (PR)** 向本官方仓库提交你的作品，共同打磨更极致的 3D 音乐工坊。

> [!IMPORTANT]
> **PR 审核标准（必读）**：
> 为保证工坊整体的视听与建模水准，**所有 PR 均须经原作者审核通过后方可合并至主线**：
> 1. **3D 建模与材质精良**：新增乐器或场馆必须具备真实的物理比例、精细轮廓与 PBR 法线/ORM 贴图，启用背面剔除（0 冗余 `doubleSided`、0 无效 `texCoord: -1`）并满足 Draco + WebP 体积守卫。**造型敷衍、比例失调、贴图粗糙或明显低质量的建模提交将直接拒绝，不予合并**。
> 2. **声学与演奏体验过关**：配套音色须干净无爆音/底噪，音高准确，3D 物理联动（按键/弦振/按孔/阀门/鼓件）与发声严格同步。
> 3. **架构整洁与零报错**：遵循项目零构建原生 ES Modules 架构（保持 `js/` 模块数 `<= 32`、单 CSS、零外部 CDN），并在提交前完整通过 `node scripts/verify_workshop.mjs` 全部 **37 项**自动化校验。
> 4. **合并授权**：提交 PR 即视为同意原作者审核修改并将其纳入后续官方版本及官方打包发行版（获合并后将在致谢中保留贡献者署名）。

---

## 七、许可协议与开源致谢

### 1. 本项目许可协议（源码可见 · 非商业与贡献专有许可）

本项目由 **SherlockYzz（应用内署名：折木柯南）** 原创开发并保留全部版权与官方打包发行权，采用 [源码可见、非商业与社区贡献许可协议（LICENSE）](./LICENSE)：

- **允许**：访问游玩官方在线网站、查阅学习源码、下载至个人设备进行 **个人非商业体验与本地二次创作**，以及通过 GitHub **Fork + Pull Request** 向本官方仓库提交贡献。
- **严禁**：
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

---

<div align="center">
  <sub>Crafted by <strong>SherlockYzz（折木柯南）</strong> · <a href="https://sherlockyzz.github.io/quyin-3d-workshop/">进入 3D 音乐会舞台</a> · <a href="#top">返回顶部 ↑</a></sub>
</div>
