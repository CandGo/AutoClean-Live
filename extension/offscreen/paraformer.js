// paraformer.js — Paraformer-large离线识别(WASM,字幕高精度档)
// 规格(sherpa-onnx v2.0.1源码对拍+python探针实证 2026-10-31):
//   前端与SenseVoice完全同款: fbank 80维 hamming窗/snip边切/样本×32768 → LFR(窗7移6,中心对齐±3帧,首尾帧重复)
//   无CMVN(该导出包am.mvn未内嵌,sherpa同样跳过 — 已实测逐字一致)
//   → speech[1,T,560] + speech_lengths[int32] → logits[1,L,8404] + us_cif_peak
//   → 每位独立argmax(非CTC,无去重去blank), 遇</s>(id=2)停 → @@子词合并(sherpa同款)
//   → 时间戳: cif_peak为按token重置的累计爬坡, 越过1-1e-4的帧号×0.02s(alphas 3×上采样=50fps), 去尾1个
// 实测: bench 10句全对(0% CER); 时间戳与sherpa差≤1帧(多线程浮点归约抖动,sherpa自身换线程数同抖)
// 复用fbank.js的cosTab/sinTab + mel-bank-sv.js的MEL_SV(同规格DFT表/mel矩阵)

const PF_EPS = 1.1920928955078125e-07;
const PF_FL = 400, PF_HOP = 160, PF_NK = 257;
const PF_LFR_WIN = 7, PF_LFR_SHIFT = 6;

// hamming窗(与SenseVoice同款)
const pfHamming = new Float32Array(PF_FL);
for (let i = 0; i < PF_FL; i++) pfHamming[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (PF_FL - 1));

class Paraformer {
  constructor(ort) {
    this.ort = ort;
    this.session = null;
    this.tokens = [];
    this.eosId = -1;
    this.lastRTF = null;
  }

  async load(modelUrl, tokensUrl) {
    const [buf, tokensText] = await Promise.all([
      fetch(modelUrl).then(r => r.arrayBuffer()),
      fetch(tokensUrl).then(r => r.text())
    ]);
    this.session = await this.ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
    for (const line of tokensText.split('\n')) {
      const p = line.trim().split(/\s+/);
      if (p.length === 2) {
        const id = parseInt(p[1]);
        this.tokens[id] = p[0];
        if (p[0] === '</s>') this.eosId = id;
      }
    }
    console.log(`[para] 就绪: ${this.tokens.length} tokens, eos=${this.eosId}`);
  }

  /** pcm: 16kHz mono Float32Array(±1量程) → {text, timestamps[]|null} */
  async transcribe(pcm) {
    if (!this.session) return null;
    const t0 = performance.now();
    // ── 1. fbank(snip_edges=true, ×32768, hamming) — SenseVoice同款 ──
    const T = Math.floor((pcm.length - PF_FL) / PF_HOP) + 1;
    if (T < 8) return null;
    const feats = new Float32Array(T * 80);
    const fr = new Float32Array(PF_FL);
    const pw = new Float64Array(PF_NK);
    for (let t = 0; t < T; t++) {
      const st = t * PF_HOP;
      let mean = 0;
      for (let i = 0; i < PF_FL; i++) { fr[i] = pcm[st + i] * 32768; mean += fr[i]; }
      mean /= PF_FL;
      for (let i = 0; i < PF_FL; i++) fr[i] -= mean;
      for (let i = PF_FL - 1; i > 0; i--) fr[i] -= 0.97 * fr[i - 1];
      fr[0] -= 0.97 * fr[0];
      for (let i = 0; i < PF_FL; i++) fr[i] *= pfHamming[i];
      for (let k = 0; k < PF_NK; k++) {
        let re = 0, im = 0;
        const ck = k * PF_FL;
        for (let n2 = 0; n2 < PF_FL; n2++) {
          re += fr[n2] * cosTab[ck + n2];
          im += fr[n2] * sinTab[ck + n2];
        }
        pw[k] = re * re + im * im;
      }
      for (let m = 0; m < 80; m++) {
        let s = 0;
        const off = m * PF_NK;
        for (let k = 0; k < PF_NK; k++) s += pw[k] * MEL_SV[off + k];
        feats[t * 80 + m] = Math.log(Math.max(s, PF_EPS));
      }
    }

    // ── 2. LFR(窗7移6, 中心对齐, 首尾帧重复) — SenseVoice同款; 无CMVN ──
    const outN = 1 + Math.floor((T - 1) / PF_LFR_SHIFT);
    const leftCtx = (PF_LFR_WIN - 1) >> 1;
    const x = new Float32Array(outN * 560);
    for (let i = 0; i < outN; i++) {
      const center = i * PF_LFR_SHIFT;
      for (let j = 0; j < PF_LFR_WIN; j++) {
        let idx = center - leftCtx + j;
        if (idx < 0) idx = 0;
        if (idx > T - 1) idx = T - 1;
        for (let d = 0; d < 80; d++)
          x[i * 560 + j * 80 + d] = feats[idx * 80 + d];
      }
    }

    // ── 3. 推理 ──
    const out = await this.session.run({
      speech: new this.ort.Tensor('float32', x, [1, outN, 560]),
      speech_lengths: new this.ort.Tensor('int32', new Int32Array([outN]), [1])
    });
    const lo = out.logits;
    const L = lo.dims[1], V = lo.dims[2];

    // ── 4. 逐位argmax(非CTC无去重), 遇</s>停 ──
    const ids = [];
    for (let t = 0; t < L; t++) {
      let bi = 0, bv = -Infinity;
      const base = t * V;
      for (let v = 0; v < V; v++) {
        const val = lo.data[base + v];
        if (val > bv) { bv = val; bi = v; }
      }
      if (bi === this.eosId) break;
      ids.push(bi);
    }

    // ── 5. 文本(@@子词合并+ASCII空格, sherpa Convert同款) ──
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

    // ── 6. 时间戳: cif爬坡fire帧×0.02s, 去尾1个(sherpa同款; 数量不齐不附) ──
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
