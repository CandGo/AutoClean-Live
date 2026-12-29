// seaco.js — Seaco-paraformer热词版离线识别(WASM,插件第三引擎「热词增强」)
// 规格(_seaco_onnx_test.py python全链对拍实证 2026-11-01, ONNX链CER 1.1% ≡ pytorch 1.1%):
//   前端: fbank(hamming/snip/×32768,同Paraformer) → LFR(7/6) → CMVN(560维,(x+mean)*var,am.mvn内嵌seaco-cmvn.js)
//   热词: 文本空格分词→逐字查vocab(OOV=8403)→末尾<s>锚行→pad成[N,10] int32
//         → eb图(model_eb:hotword[N,10]→hw_embed[10,N,512])→取每词最后有效时步→bias[N,512]缓存(换表才算一次)
//   主干: speech[1,T,560]+speech_lengths+bias_embed[1,N,512] → logits+token_num+us_cif_peak
//   解码: argmax[:token_num-1](predictor_bias=1!比paraformer多截1) → @@合并(同) → cif时间戳(同0.02s爬坡)
//   热词魔法(ASF打分/top-51/双通道注意力/NOBIAS门控)全部烧在图内——JS端零解码逻辑
// 注意: 热词单词≤10字(图钉死);vocab与paraformer完全同源(8404条逐条diff=0),复用para-tokens.txt

const SC_EPS = 1.1920928955078125e-07;
const SC_FL = 400, SC_HOP = 160, SC_NK = 257;
const SC_LFR_WIN = 7, SC_LFR_SHIFT = 6;
const SC_UNK = 8403, SC_MAX_WORD = 10;

const scHamming = new Float32Array(SC_FL);
for (let i = 0; i < SC_FL; i++) scHamming[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (SC_FL - 1));

class Seaco {
  constructor(ort) {
    this.ort = ort;
    this.bb = null;      // 主干(model.onnx)
    this.eb = null;      // 热词嵌入(model_eb.onnx)
    this.tokens = [];    // id→sym
    this.tok2id = {};    // sym→id
    this.eosId = -1;
    this.bias = null;    // Float32Array[N,512] 热词偏置(缓存,换表重算)
    this.biasN = 0;
    this.lastRTF = null;
    this.hotwords = '';
  }

  async load(modelUrl, ebUrl, tokensUrl) {
    const [bbBuf, ebBuf, tokensText] = await Promise.all([
      fetch(modelUrl).then(r => r.arrayBuffer()),
      fetch(ebUrl).then(r => r.arrayBuffer()),
      fetch(tokensUrl).then(r => r.text())
    ]);
    this.bb = await this.ort.InferenceSession.create(bbBuf, { executionProviders: ['wasm'] });
    this.eb = await this.ort.InferenceSession.create(ebBuf, { executionProviders: ['wasm'] });
    for (const line of tokensText.split('\n')) {
      const p = line.trim().split(/\s+/);
      if (p.length === 2) {
        const id = parseInt(p[1]);
        this.tokens[id] = p[0];
        this.tok2id[p[0]] = id;
        if (p[0] === '</s>') this.eosId = id;
      }
    }
    console.log(`[seaco] 就绪: ${this.tokens.length} tokens`);
  }

  /** 热词表(空格/换行分隔) → eb前向 → bias缓存。表变更时调用一次。 */
  async setHotwords(text) {
    if (text === this.hotwords) return;
    this.hotwords = text;
    const words = text.split(/[\s,，;；]+/).filter(Boolean).map(w => [...w].slice(0, SC_MAX_WORD));
    if (!words.length) { this.bias = null; this.biasN = 0; return; }
    const rows = words.map(w => w.map(ch => (this.tok2id[ch] !== undefined ? this.tok2id[ch] : SC_UNK)));
    rows.push([1]);   // <s>锚行(FunASR proc_hotword同款,必须有)
    const N = rows.length;
    const ids = new Int32Array(N * SC_MAX_WORD);
    rows.forEach((r, i) => { for (let j = 0; j < r.length; j++) ids[i * SC_MAX_WORD + j] = r[j]; });
    const out = await this.eb.run({ hotword: new this.ort.Tensor('int32', ids, [N, SC_MAX_WORD]) });
    const hw = out[Object.keys(out)[0]].data;   // Float32Array[10*N*512](LSTM序列维在前)
    // 每词取最后有效时步 hw[last[n]*N*512 + n*512 + d]
    const bias = new Float32Array(N * 512);
    for (let n = 0; n < N; n++) {
      const t = rows[n].length - 1;
      const src = t * N * 512 + n * 512;
      for (let d = 0; d < 512; d++) bias[n * 512 + d] = hw[src + d];
    }
    this.bias = bias;
    this.biasN = N;
    console.log(`[seaco] 热词偏置重算: ${words.length}词`);
  }

  /** pcm: 16kHz mono Float32Array(±1量程) → {text, timestamps[]|null} */
  async transcribe(pcm) {
    if (!this.bb) return null;
    const t0 = performance.now();
    // ── 1. fbank(snip_edges=true, ×32768, hamming) — Paraformer同款 ──
    const T = Math.floor((pcm.length - SC_FL) / SC_HOP) + 1;
    if (T < 8) return null;
    const feats = new Float32Array(T * 80);
    const fr = new Float32Array(SC_FL);
    const pw = new Float64Array(SC_NK);
    for (let t = 0; t < T; t++) {
      const st = t * SC_HOP;
      let mean = 0;
      for (let i = 0; i < SC_FL; i++) { fr[i] = pcm[st + i] * 32768; mean += fr[i]; }
      mean /= SC_FL;
      for (let i = 0; i < SC_FL; i++) fr[i] -= mean;
      for (let i = SC_FL - 1; i > 0; i--) fr[i] -= 0.97 * fr[i - 1];
      fr[0] -= 0.97 * fr[0];
      for (let i = 0; i < SC_FL; i++) fr[i] *= scHamming[i];
      for (let k = 0; k < SC_NK; k++) {
        let re = 0, im = 0;
        const ck = k * SC_FL;
        for (let n2 = 0; n2 < SC_FL; n2++) {
          re += fr[n2] * cosTab[ck + n2];
          im += fr[n2] * sinTab[ck + n2];
        }
        pw[k] = re * re + im * im;
      }
      for (let m = 0; m < 80; m++) {
        let s = 0;
        const off = m * SC_NK;
        for (let k = 0; k < SC_NK; k++) s += pw[k] * MEL_SV[off + k];
        feats[t * 80 + m] = Math.log(Math.max(s, SC_EPS));
      }
    }

    // ── 2. LFR(7/6) + CMVN(560维) — seaco特有(paraformer无CMVN) ──
    const outN = 1 + Math.floor((T - 1) / SC_LFR_SHIFT);
    const leftCtx = (SC_LFR_WIN - 1) >> 1;
    const x = new Float32Array(outN * 560);
    for (let i = 0; i < outN; i++) {
      const center = i * SC_LFR_SHIFT;
      for (let j = 0; j < SC_LFR_WIN; j++) {
        let idx = center - leftCtx + j;
        if (idx < 0) idx = 0;
        if (idx > T - 1) idx = T - 1;
        for (let d = 0; d < 80; d++)
          x[i * 560 + j * 80 + d] = feats[idx * 80 + d];
      }
    }
    for (let i = 0; i < x.length; i++) x[i] = (x[i] + SC_NEG_MEAN[i % 560]) * SC_INV_STD[i % 560];

    // ── 3. 推理(bias缺省=空表退化为无偏置,仍可跑) ──
    const N = this.biasN || 1;
    const biasFlat = this.bias || new Float32Array(512);
    const out = await this.bb.run({
      speech: new this.ort.Tensor('float32', x, [1, outN, 560]),
      speech_lengths: new this.ort.Tensor('int32', new Int32Array([outN]), [1]),
      bias_embed: new this.ort.Tensor('float32', biasFlat, [1, N, 512])
    });
    const lo = out.logits;
    const L = lo.dims[1], V = lo.dims[2];
    const tnum = (out.token_num ? out.token_num.data[0] : L) - 1;   // predictor_bias=1

    // ── 4. 逐位argmax + @@合并(Paraformer同款) ──
    const ids = [];
    for (let t = 0; t < Math.min(L, tnum); t++) {
      let bi = 0, bv = -Infinity;
      const base = t * V;
      for (let v = 0; v < V; v++) {
        const val = lo.data[base + v];
        if (val > bv) { bv = val; bi = v; }
      }
      if (bi === this.eosId) break;
      ids.push(bi);
    }
    let text = '';
    let mergeable = false;
    for (let i = 0; i < ids.length; i++) {
      let sym = this.tokens[ids[i]] || '';
      const endsAt = sym.length > 2 && sym.slice(-2) === '@@';
      const ascii = sym.charCodeAt(0) < 0x80;
      if (!endsAt) {
        if (ascii) {
          if (mergeable) { mergeable = false; text += sym; }
          else text += ' ' + sym;
        } else {
          mergeable = false;
          if (i > 0 && (this.tokens[ids[i - 1]] || '').charCodeAt(0) < 0x80) text += ' ';
          text += sym;
        }
      } else {
        sym = sym.slice(0, -2);
        if (mergeable) text += sym;
        else { text += ' ' + sym; mergeable = true; }
      }
    }
    text = text.replace(/\s+/g, ' ').trim();

    // ── 5. 时间戳: cif爬坡fire帧×0.02s,去尾1个(paraformer同款) ──
    let tss = null;
    if (out.us_cif_peak) {
      const pk = out.us_cif_peak.data;
      const fires = [];
      for (let k = 0; k < pk.length; k++) if (pk[k] > 1 - 1e-4) fires.push(k);
      fires.pop();
      if (fires.length === ids.length) tss = fires.map(k => k * 0.02);
    }

    const secs = pcm.length / 16000;
    this.lastRTF = (performance.now() - t0) / 1000 / secs;
    return { text, timestamps: tss };
  }
}
