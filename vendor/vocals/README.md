# 人声分离依赖

- [Kim Vocal 2](https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx) 由 Kimberley Jensen 发布。[作者对模型使用的说明](https://github.com/KimberleyJensen/kmdx-net_music-source-separation/issues/3)。权重 SHA-256 为 `ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b`。
- [ONNX Runtime Web 1.22.0](https://github.com/microsoft/onnxruntime/tree/v1.22.0) 使用 npm 包内的 WebGPU 入口和配套 JSEP 模块及 WASM 二进制文件。见 [MIT 许可证](./LICENSE-ort.txt) 和 [第三方声明](./ThirdPartyNotices.txt)。
- `pffft.mjs` 从 [web-audio-separation 0.3.1](https://github.com/incidentist/web-audio-separation) 的 `dist/index.js` 提取了 PFFFT WASM 和 STFT 两段，并单独导出 `PffftSTFT`。见 [MIT 许可证](./LICENSE-web-audio-separation.txt) 和 [PFFFT 许可证](./LICENSE-pffft.txt)。

[浏览器工作线程](../../workers/vocals.js) 与 [本地推理](../../scripts/local_transcriber.py) 使用相同的 44.1 kHz 双声道输入、7680 点周期 Hann 窗、1024 点帧移和 3072 个频率格。每个推理块含 256 帧，舍弃两端边界后交叉淡化。播放使用 44.1 kHz 人声，音符识别使用低通后降至 22.05 kHz 的副本。
