// capture-wasm.js — 零输出采集器(ViiTor技巧: numberOfOutputs:0 = sink节点,
// Chrome保证输入持续流入,不依赖destination,autoplay政策免疫)
// 运行在16kHz context里(Chrome自动重采样),主线程拿到的直接是16k PCM,免重采样
class WasmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = [];              // 攒 Float32(必须拷贝,worklet缓冲会复用)
    this.target = Math.floor(sampleRate * 0.06);   // 60ms块(极速档延迟优化;120→60省~30ms)
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    this.chunk.push(new Float32Array(ch));
    let n = 0;
    for (const c of this.chunk) n += c.length;
    if (n >= this.target) {
      const flat = new Float32Array(n);
      let o = 0;
      for (const c of this.chunk) { flat.set(c, o); o += c.length; }
      this.chunk = [];
      this.port.postMessage({ type: 'audio', data: flat, rate: sampleRate }, [flat.buffer]);
    }
    return true;   // 零输出节点: 返回true保持存活
  }
}
registerProcessor('wasm-capture', WasmCaptureProcessor);
