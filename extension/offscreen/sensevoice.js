// sensevoice.js — SenseVoice-small离线识别(WASM,字幕定稿用)
// 规格(2026-10-30 numpy位级对拍): fbank 80维 hamming窗/8000Hz/snip边切/样本×32768
//   → LFR(窗7移6,中心对齐±3帧,首尾帧重复补齐) → CMVN((f+neg_mean)*inv_std, 560维)
//   → x[1,T,560] + language=3(zh) + text_norm=14(带ITN标点)
//   → logits[1,T+4,25055] → CTC贪心(去重去blank) → 跳过前4个特殊token → 文本
// 复用fbank.js的cosTab/sinTab(同规格DFT表)

const SV_EPS = 1.1920928955078125e-07;
const SV_FL = 400, SV_HOP = 160, SV_NFFT = 512, SV_NK = 257;
const SV_LFR_WIN = 7, SV_LFR_SHIFT = 6;
const SV_LANG_ZH = 3, SV_TEXTNorm_ITN = 14;

// hamming窗
const svHamming = new Float32Array(SV_FL);
for (let i = 0; i < SV_FL; i++) svHamming[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (SV_FL - 1));

class SenseVoice {
  constructor(ort) {
    this.ort = ort;
    this.session = null;
    this.tokens = [];
    this.lastRTF = null;
  }

  async load(modelUrl, tokensUrl) {
    const [buf, tokensText] = await Promise.all([
      fetch(modelUrl).then(r => r.arrayBuffer()),
      fetch(tokensUrl).then(r => r.text())
    ]);
    if (typeof sendPanel === 'function') sendPanel({ type: 'STATUS', text: 'SenseVoice会话创建(239MB)…', color: '#fa5' });
    this.session = await this.ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
    for (const line of tokensText.split('\n')) {
      const p = line.trim().split(/\s+/);
      if (p.length === 2) this.tokens[parseInt(p[1])] = p[0];
    }
    console.log(`[sv] 就绪: ${this.tokens.length} tokens`);
  }

  /** pcm: 16kHz mono Float32Array(±1量程) → {text, timestamps[]} */
  async transcribe(pcm) {
    if (!this.session) return null;
    const t0 = performance.now();
    // ── 1. fbank(snip_edges=true, ×32768, hamming) ──
    const T = Math.floor((pcm.length - SV_FL) / SV_HOP) + 1;
    if (T < 8) return null;
    const feats = new Float32Array(T * 80);
    const fr = new Float32Array(SV_FL);
    const pw = new Float64Array(SV_NK);
    for (let t = 0; t < T; t++) {
      const st = t * SV_HOP;
      let mean = 0;
      for (let i = 0; i < SV_FL; i++) { fr[i] = pcm[st + i] * 32768; mean += fr[i]; }
      mean /= SV_FL;
      for (let i = 0; i < SV_FL; i++) fr[i] -= mean;
      for (let i = SV_FL - 1; i > 0; i--) fr[i] -= 0.97 * fr[i - 1];
      fr[0] -= 0.97 * fr[0];
      for (let i = 0; i < SV_FL; i++) fr[i] *= svHamming[i];
      for (let k = 0; k < SV_NK; k++) {
        let re = 0, im = 0;
        const ck = k * SV_FL;
        for (let n2 = 0; n2 < SV_FL; n2++) {
          re += fr[n2] * cosTab[ck + n2];
          im += fr[n2] * sinTab[ck + n2];
        }
        pw[k] = re * re + im * im;
      }
      for (let m = 0; m < 80; m++) {
        let s = 0;
        const off = m * SV_NK;
        for (let k = 0; k < SV_NK; k++) s += pw[k] * MEL_SV[off + k];
        feats[t * 80 + m] = Math.log(Math.max(s, SV_EPS));
      }
    }

    // ── 2. LFR(窗7移6, 中心对齐, 首尾帧重复) ──
    const outN = 1 + Math.floor((T - 1) / SV_LFR_SHIFT);
    const leftCtx = (SV_LFR_WIN - 1) >> 1;
    const x = new Float32Array(outN * 560);
    for (let i = 0; i < outN; i++) {
      const center = i * SV_LFR_SHIFT;
      for (let j = 0; j < SV_LFR_WIN; j++) {
        let idx = center - leftCtx + j;
        if (idx < 0) idx = 0;
        if (idx > T - 1) idx = T - 1;
        for (let d = 0; d < 80; d++)
          x[i * 560 + j * 80 + d] = feats[idx * 80 + d];
      }
    }
    // ── 3. CMVN ──
    for (let i = 0; i < x.length; i++) x[i] = (x[i] + SV_NEG_MEAN[i % 560]) * SV_INV_STD[i % 560];

    // ── 4. 推理 ──
    const logits = await this.session.run({
      x: new this.ort.Tensor('float32', x, [1, outN, 560]),
      x_length: new this.ort.Tensor('int32', new Int32Array([outN]), [1]),
      language: new this.ort.Tensor('int32', new Int32Array([SV_LANG_ZH]), [1]),
      text_norm: new this.ort.Tensor('int32', new Int32Array([SV_TEXTNorm_ITN]), [1])
    });
    const lo = logits.logits || logits[Object.keys(logits)[0]];
    const T_out = lo.dims[1], V = lo.dims[2];

    // ── 5. CTC贪心: 去重去blank → 跳前4特殊token ──
    const ids = [], tss = [];
    let prev = -1;
    for (let t = 0; t < T_out; t++) {
      let bi = 0, bv = -Infinity;
      const base = t * V;
      for (let v = 0; v < V; v++) {   // 全量argmax含blank(0): blank必须能胜出,否则静音帧泄漏次优token
        const val = lo.data[base + v];
        if (val > bv) { bv = val; bi = v; }
      }
      if (bi !== prev && bi !== 0) { ids.push(bi); tss.push((t - 4) * 0.06); }
      prev = bi;
    }
    ids.splice(0, 4); tss.splice(0, 4);   // <|zh|><|EMO|><|EVENT|><|itn|>
    let text = '';
    for (const id of ids) text += (this.tokens[id] || '');
    text = text.replace(/▁/g, ' ').replace(/\s+/g, ' ').trim();

    const secs = pcm.length / 16000;
    this.lastRTF = (performance.now() - t0) / 1000 / secs;
    return { text, timestamps: tss };
  }
}
