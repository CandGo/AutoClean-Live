// vad.js — silero-vad v4(16kHz分支, 644KB): 512样本块 → 语音概率, LSTM状态h/c
// 注意: ort-web run()返回Promise(asr.js坑#4), 全异步
class SileroVAD {
  constructor(ort) {
    this.ort = ort;
    this.session = null;
    this.h = new Float32Array(128);   // [2,1,64]
    this.c = new Float32Array(128);
    this.buf = new Float32Array(0);
  }

  async load(url) {
    const buf = await fetch(url).then(r => r.arrayBuffer());
    this.session = await this.ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
    console.log('[vad] silero就绪');
  }

  /** 喂任意长度16k块(±1); 逐512块推理, 每块回调onProb(prob, block), 返回最后概率 */
  async feed(chunk, onProb) {
    const nb = new Float32Array(this.buf.length + chunk.length);
    nb.set(this.buf); nb.set(chunk, this.buf.length);
    this.buf = nb;
    let last = null;
    while (this.buf.length >= 512) {
      const x = new Float32Array(this.buf.subarray(0, 512));
      this.buf = this.buf.slice(512);
      const out = await this.session.run({
        x: new this.ort.Tensor('float32', x, [1, 512]),
        h: new this.ort.Tensor('float32', this.h, [2, 1, 64]),
        c: new this.ort.Tensor('float32', this.c, [2, 1, 64])
      });
      let hn = null, cn = null, pn = null;
      for (const k of Object.keys(out)) {
        if (/new_h/.test(k)) hn = out[k];
        else if (/new_c/.test(k)) cn = out[k];
        else pn = out[k];
      }
      this.h = new Float32Array(hn.data);
      this.c = new Float32Array(cn.data);
      last = pn.data[0];
      if (onProb) onProb(last, x);
    }
    return last;
  }

  reset() {
    this.h = new Float32Array(128);
    this.c = new Float32Array(128);
    this.buf = new Float32Array(0);
  }
}
