# 图片识谱模型

数字简谱使用工坊的轻量神经网络。以 16 × 24 个采样值与宽高比为输入，经过 48 个 ReLU 隐藏单元，输出 10 个数字类别和一个干扰字符类别。`digits.bin` 按层存放小端 float32 权重和偏置。可通过 [train_score_digits.py](../../scripts/train_score_digits.py) 使用本机字体重新训练。需要 Python、NumPy、Pillow、OpenCV 和 scikit-learn。训练样本来自本机字体的栅格化与几何扰动，未打包字体文件。

五线谱使用 Alexander Alber 的 [satb-line-omr](https://github.com/alexanderalber/satb-line-omr/tree/c60823117a5c92b0c29f921dbca023e94026d279) 中的 `model-public-domain/omr-line.fp32.onnx`、对应的 `vocab.json` 和 `js/omr-preprocess.js`、`js/omr-decode.js`，见 [MIT 许可证](./LICENSE)。工坊先定位谱行，再用模型识别音符与节奏，最后将每组第一谱表的结果转为可编辑简谱。模型 SHA-256 为 `fc4c1e3af94076c1bab621cca0e88f0b8357ac88a36d2831025864e518a54850`。

推理在 [Web Worker](../../workers/score.js) 中执行，五线谱使用与人声分离功能共用的 [ONNX Runtime Web](../vocals/README.md)。只加载推理运行库，不加载人声分离模型。
