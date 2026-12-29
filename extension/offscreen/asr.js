// asr.js — 流式zipformer转导解码器(WASM推理,运行在hub标签页)
// fbank帧 → encoder(39帧窗口/32步进) → decoder(y=[1,2]上下文)+joiner贪心 → 文本+帧号
//
// 2026-10-30 与sherpa-onnx位级对拍定案(见py_window_test/py_frame_align):
//   - encoder窗口T=39, 每步只消化32新帧(chunk_shift=7帧重叠)
//   - encoder_out T_out=8 (32/4, 4倍子采样)
//   - decoder输入y=[N,2] int64(stateless预测器, context=2), 初始[0,0]
//   - 贪心: 每帧1次joiner; token∈{0=blank, 2=unk}跳过; 吐字后更新hist
//   - 本推理循环与sherpa输出逐字一致(44token/同文本/同时间戳)

const WINDOW = 39;   // encoder输入窗口(静态形状)
const STRIDE = 32;   // 每步消化新帧数(decode_chunk_len)
const SUBSAMPLE = 4; // 32/8: 输出帧→输入帧
const BLANK_ID = 0, UNK_ID = 2;

const SC = [2, 4, 3, 2, 4];        // 每栈层数(cached dim0)
const LC = [64, 32, 16, 8, 32];    // 每栈左上下文帧数(cached dim1)
const ENC_DIM = 384, KEY_DIM = 192, VAL_DIM = 96, CONV_KSIZE = 30;

class StreamingASR {
  constructor(ort) {
    this.ort = ort;
    this.encSession = null;
    this.decSession = null;
    this.joinSession = null;
    this.tokens = [];
    this.frameQueue = [];     // 待处理fbank帧(绝对帧序列)
    this.frameBase = 0;       // frameQueue[0]的绝对帧号
    this.processedFrames = 0; // 已消化帧数
    this.encCache = null;
    this.hist = [BLANK_ID, BLANK_ID];   // 解码历史尾2 token
    this.lastRTF = null;
    this._runs = 0;
  }

  async load(modelUrls) {
    const [encBuf, decBuf, joinBuf, tokensText] = await Promise.all([
      fetch(modelUrls.encoder).then(r => r.arrayBuffer()),
      fetch(modelUrls.decoder).then(r => r.arrayBuffer()),
      fetch(modelUrls.joiner).then(r => r.arrayBuffer()),
      fetch(modelUrls.tokens).then(r => r.text())
    ]);
    console.log(`[asr] 模型加载: enc=${(encBuf.byteLength / 1e6).toFixed(0)}MB dec=${(decBuf.byteLength / 1e6).toFixed(1)}MB join=${(joinBuf.byteLength / 1e6).toFixed(1)}MB`);

    const opts = { executionProviders: ['wasm'] };
    this.encSession = await this.ort.InferenceSession.create(encBuf, opts);
    this.decSession = await this.ort.InferenceSession.create(decBuf, opts);
    this.joinSession = await this.ort.InferenceSession.create(joinBuf, opts);

    this._names = {
      encX: this.encSession.inputNames.find(n => !n.startsWith('cached')) || this.encSession.inputNames[0],
      decY: this.decSession.inputNames[0],
      decOut: this.decSession.outputNames.find(n => /decoder/i.test(n)) || this.decSession.outputNames[0],
      joinEnc: this.joinSession.inputNames.find(n => /encoder/i.test(n)) || this.joinSession.inputNames[0],
      joinDec: this.joinSession.inputNames.find(n => /decoder/i.test(n)) || this.joinSession.inputNames[1],
      joinOut: this.joinSession.outputNames.find(n => /logit/i.test(n)) || this.joinSession.outputNames[0],
      encOut: this.encSession.outputNames.find(n => /^encoder_out$/.test(n)) ||
              this.encSession.outputNames.find(n => !n.startsWith('new_cached')) || 'encoder_out'
    };
    console.log('[asr] IO名:', JSON.stringify(this._names));

    for (const line of tokensText.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length === 2) this.tokens[parseInt(parts[1])] = parts[0];
    }
    console.log(`[asr] 就绪: ${this.tokens.length} tokens`);
    this._initCache();
  }

  _initCache() {
    this.encCache = {};
    for (let i = 0; i < 5; i++) {
      const s = SC[i], l = LC[i];
      this.encCache[`cached_len_${i}`]  = new this.ort.Tensor("int64",  new BigInt64Array(s).fill(0n), [s, 1]);
      this.encCache[`cached_avg_${i}`]  = new this.ort.Tensor("float32", new Float32Array(s * ENC_DIM), [s, 1, ENC_DIM]);
      this.encCache[`cached_key_${i}`]  = new this.ort.Tensor("float32", new Float32Array(s * l * KEY_DIM), [s, l, 1, KEY_DIM]);
      this.encCache[`cached_val_${i}`]  = new this.ort.Tensor("float32", new Float32Array(s * l * VAL_DIM), [s, l, 1, VAL_DIM]);
      this.encCache[`cached_val2_${i}`] = new this.ort.Tensor("float32", new Float32Array(s * l * VAL_DIM), [s, l, 1, VAL_DIM]);
      this.encCache[`cached_conv1_${i}`]= new this.ort.Tensor("float32", new Float32Array(s * ENC_DIM * CONV_KSIZE), [s, 1, ENC_DIM, CONV_KSIZE]);
      this.encCache[`cached_conv2_${i}`]= new this.ort.Tensor("float32", new Float32Array(s * ENC_DIM * CONV_KSIZE), [s, 1, ENC_DIM, CONV_KSIZE]);
    }
  }

  /** 接受新的fbank帧; 异步推理, 结果经onResults回调([{token,text,frame}]增量)
   *  可重入安全: 若已有泵在跑只入队; 泵会把队列drain到不足一个窗口 */
  async feed(fbankFrames, onResults) {
    this.frameQueue.push(...fbankFrames);
    if (this._running) return;   // 泵在跑, 帧已入队
    this._running = true;
    try {
      while (this.frameQueue.length >= WINDOW) {
        const windowStart = this.frameBase;
        const t0 = performance.now();
        const r = await this._runEncoderWindow(this.frameQueue.slice(0, WINDOW), windowStart, onResults);
        const dt = performance.now() - t0;
        this.lastRTF = dt / (STRIDE * 10);
        if ((++this._runs % 10) === 1) console.log(`[asr] RTF=${this.lastRTF.toFixed(2)} (${dt.toFixed(0)}ms/${STRIDE * 10}ms音频)`);
        // 窗口滑动: 消化32帧, 7帧留给下一窗
        this.frameQueue.splice(0, STRIDE);
        this.frameBase += STRIDE;
        this.processedFrames = this.frameBase;
      }
    } finally { this._running = false; }
  }

  async _runEncoderWindow(winFrames, windowStart, onResults) {
    const flat = new Float32Array(WINDOW * 80);
    for (let i = 0; i < WINDOW; i++) flat.set(winFrames[i], i * 80);
    const feeds = { [this._names.encX]: new this.ort.Tensor("float32", flat, [1, WINDOW, 80]), ...this.encCache };

    let encOut;
    try {
      encOut = await this.encSession.run(feeds);   // ort-web返回Promise(Python同步,这是移植大坑)
    } catch (e) {
      console.error('[asr] encoder失败:', e.message?.slice(0, 120));
      return;
    }
    for (const key of Object.keys(encOut)) {
      const oldKey = key.replace('new_cached_', 'cached_');
      if (oldKey !== key && this.encCache[oldKey]) this.encCache[oldKey] = encOut[key];
    }

    const encOutput = encOut[this._names.encOut];
    if (!encOutput || !encOutput.dims || encOutput.dims.length < 2) return;
    const T_out = encOutput.dims[encOutput.dims.length - 2];
    const D_out = encOutput.dims[encOutput.dims.length - 1];

    for (let t = 0; t < T_out; t++) {
      const encFrame = encOutput.data.subarray(t * D_out, (t + 1) * D_out);
      const absoluteFrame = windowStart + t * SUBSAMPLE;   // 输出帧→输入帧(近似,±40ms)
      const dy = await this._runDecoder();                  // decoder(y=hist尾2)
      if (!dy) break;
      const token = await this._runJoiner(encFrame, dy);
      if (token !== BLANK_ID && token !== UNK_ID && token < this.tokens.length) {
        this.hist.push(token);
        if (this.hist.length > 8) this.hist.splice(0, this.hist.length - 2);
        const text = (this.tokens[token] || '').replace(/▁/g, ' ');
        if (text) onResults([{ token, text, frame: absoluteFrame }]);
      }
    }
  }

  async _runDecoder() {
    try {
      const y = new BigInt64Array([BigInt(this.hist[this.hist.length - 2]), BigInt(this.hist[this.hist.length - 1])]);
      const out = await this.decSession.run({ [this._names.decY]: new this.ort.Tensor("int64", y, [1, 2]) });
      return out[this._names.decOut];
    } catch (e) {
      console.error('[asr] decoder失败:', e.message?.slice(0, 100));
      return null;
    }
  }

  async _runJoiner(encFrame, decFrame) {
    const enc = new Float32Array(encFrame);
    const decRaw = decFrame.data || decFrame;
    const dec = decRaw instanceof Float32Array ? decRaw.subarray(0, 512) : new Float32Array(decRaw.subarray(0, 512));
    const feeds = {
      [this._names.joinEnc]: new this.ort.Tensor("float32", enc, [1, enc.length]),
      [this._names.joinDec]: new this.ort.Tensor("float32", dec, [1, dec.length])
    };
    try {
      const out = await this.joinSession.run(feeds);
      const logits = out[this._names.joinOut];
      if (!logits || !logits.data) return BLANK_ID;
      let maxIdx = 0, maxVal = -Infinity;
      for (let i = 0; i < logits.data.length; i++) {
        if (logits.data[i] > maxVal) { maxVal = logits.data[i]; maxIdx = i; }
      }
      return maxIdx;
    } catch (e) {
      console.error('[asr] joiner失败:', e.message?.slice(0, 100));
      return BLANK_ID;
    }
  }

  reset() {
    this.frameQueue = [];
    this.frameBase = 0;
    this.processedFrames = 0;
    this.hist = [BLANK_ID, BLANK_ID];
    this._initCache();
  }
}
