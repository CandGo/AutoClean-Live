# 第三方组件 · Third-party notices

[MIT](LICENSE) covers this project's original source, not third-party assets. 本项目的 MIT 许可不替代第三方组件各自的许可。

| Component | Origin and license | Use |
| --- | --- | --- |
| Streaming Zipformer bilingual zh/en, 2023-02-20 | [Model card and files](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/tree/98590b7ed6443e77b714204da2757d75e1a642f4), [Apache-2.0](licenses/Apache-2.0.txt) per model card | Three quantized ONNX graphs and tokenizer text. Downloaded separately, filenames shortened locally. |
| ONNX Runtime Web 1.20.1 | [Microsoft ONNX Runtime](https://github.com/microsoft/onnxruntime/tree/v1.20.1), [MIT](licenses/ONNX-Runtime-MIT.txt), [third-party notices](https://github.com/microsoft/onnxruntime/blob/v1.20.1/ThirdPartyNotices.txt) | JavaScript, module loader and WASM binary downloaded separately. |
| kaldi-native-fbank | [Project](https://github.com/csukuangfj/kaldi-native-fbank), [Apache-2.0](licenses/Apache-2.0.txt) | Numerical filter weights generated with this tool are represented as sparse rows in `extension/engine/mel-bank.js`. No native library is bundled. |

`assets.json` pins download URLs, lengths and SHA-256 digests. The Git repository does not include model weights, tokenizer text or runtime binaries. If redistributing a prepared extension, review the providers’ licenses and include the applicable notices.

下载地址、长度和 SHA-256 校验值见 `assets.json`。Git 仓库不包含模型权重、分词文本和推理运行库。若要二次分发装配好的插件，请核对上述组件的许可并附带适用声明。
