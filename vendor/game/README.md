# OpenVPI GAME

[GAME v1.0.3](https://github.com/openvpi/GAME/releases/tag/v1.0.3) 的小型歌声转 MIDI 模型，附上游 [MIT 许可证](./LICENSE)。本目录从 `GAME-1.0.3-small-onnx.zip` 提取配置和推理所需的四个 ONNX 文件。源压缩包 SHA-256 为 `00ba0c64115b6b874d9ea4afd3e6cf822abda2a04e52569233b0a044fd40e4e8`。

按[上游 ONNX 接口](https://github.com/openvpi/GAME/blob/v1.0.3/ONNX.md)读取 44.1 kHz 单声道人声。语言设为通用，分段迭代四次。每段约 12 秒，优先在较弱处切分，额外读取左右各一秒上下文。只保留当前段负责的音符，合并跨段延音。

浏览器使用 [singing.js](../../workers/singing.js) 和已有的 ONNX Runtime Web。本地服务用 [local_transcriber.py](../../scripts/local_transcriber.py) 调用 ONNX Runtime。模型加载失败或有效歌声覆盖过低时使用 Basic Pitch。
