// punct.js — ct-transformer本地标点(WASM, 无LLM兜底链)
// 规格(sherpa-onnx v2.0.1源码逐行对拍: offline-punctuation-ct-transformer-impl.h + text-utils.cc):
//   tokenize: 逐UTF-8字符,连续ascii字母/数字/撇号合并成词(SplitUtf8+MergeCharactersIntoWords),全部lowercase查vocab(272727,OOV=<unk>id0)
//   推理: 分段20token → inputs int32[1,T] + text_lengths int32[1] → logits float[1,T,6] 逐位argmax
//   6类(metadata punctuations): <unk>|_|，|。|？|、 → id0-5; 1"_"=无标点
//   段处理: 从倒数第2往前找最后句号/问号(dot回溯,只保留到句号处);段≥200无句号时末逗号升句号;末段无句号强制句号收尾
//   组装: 每token后接其标点(除"_");相邻ascii token间补空格;尾标点收敛: 逗号/顿号→句号,缺→补句号
// 实测: int8(72MB)与fp32逐字一致, 7ms/句

class CtPunct {
  constructor(ort) {
    this.ort = ort;
    this.session = null;
    this.vocab = null;
    this.UNK = 0;
  }

  async load(modelUrl, tokensUrl) {
    const [buf, tokensArr] = await Promise.all([
      fetch(modelUrl).then(r => r.arrayBuffer()),
      fetch(tokensUrl).then(r => r.json())   // json数组: index即token id
    ]);
    this.session = await this.ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
    this.vocab = new Map();
    for (let i = 0; i < tokensArr.length; i++) this.vocab.set(tokensArr[i], i);
    this.UNK = this.vocab.get('<unk>') ?? 0;
    console.log(`[punct] 就绪: vocab ${tokensArr.length}`);
  }

  /** text: 无标点文本 → 加标点文本 */
  async addPunctuation(text) {
    if (!this.session || !text) return text;
    // ── 1. tokenize: 逐字+ascii词合并,lowercase ──
    const tokens = [];
    let buf = '';
    const flush = () => { if (buf) { tokens.push(buf); buf = ''; } };
    for (const ch of text) {
      if (/[a-zA-Z0-9'’]/.test(ch)) buf += ch.toLowerCase();
      else { flush(); tokens.push(ch.toLowerCase()); }
    }
    flush();
    if (!tokens.length) return text;
    const ids = tokens.map(t => this.vocab.has(t) ? this.vocab.get(t) : this.UNK);

    // ── 2. 分段推理(sherpa同款: SEG=20, MAXLEN=200, dot回溯) ──
    const SEG = 20, MAXLEN = 200;
    const numSeg = Math.ceil(ids.length / SEG);
    let last = -1;
    const puncts = [];
    for (let i = 0; i < numSeg; i++) {
      let st = i * SEG, en = Math.min(st + SEG, ids.length);
      if (last !== -1) st = last;
      const len = en - st;
      if (len <= 0) break;
      const out = await this.session.run({
        inputs: new this.ort.Tensor('int32', new Int32Array(ids.slice(st, en)), [1, len]),
        text_lengths: new this.ort.Tensor('int32', new Int32Array([len]), [1])
      });
      const lo = out.logits;
      const V = lo.dims[2];
      const seg = [];
      for (let k = 0; k < len; k++) {
        let bi = 0, bv = -Infinity;
        const base = k * V;
        for (let v = 0; v < V; v++) { const val = lo.data[base + v]; if (val > bv) { bv = val; bi = v; } }
        seg.push(bi);
      }
      let dotIdx = -1, commaIdx = -1;
      for (let m = seg.length - 2; m >= 1; m--) {
        if (seg[m] === 3 || seg[m] === 4) { dotIdx = m; break; }
        if (commaIdx === -1 && seg[m] === 2) commaIdx = m;
      }
      if (dotIdx === -1 && len >= MAXLEN && commaIdx !== -1) { dotIdx = commaIdx; seg[dotIdx] = 3; }
      if (dotIdx === -1) {
        if (last === -1) last = st;
        if (i === numSeg - 1) dotIdx = seg.length - 1;
      } else {
        last = st + dotIdx + 1;
      }
      if (dotIdx !== -1) for (let k = 0; k <= dotIdx; k++) puncts.push(seg[k]);
    }
    if (!puncts.length) return text + '。';

    // ── 3. 组装: 标点接token后(除"_");ascii词间补空格;尾标点收敛 ──
    const P = ['<unk>', '_', '，', '。', '？', '、'];
    const parts = [];
    const n = Math.min(puncts.length, tokens.length);
    for (let i = 0; i < n; i++) {
      const w = tokens[i];
      if (i > 0 && parts.length && parts[parts.length - 1].charCodeAt(0) < 0x80 && w.charCodeAt(0) < 0x80) parts.push(' ');
      parts.push(w);
      if (puncts[i] !== 1 && puncts[i] !== 0) parts.push(P[puncts[i]]);   // 1"_"=无标点;0 unk不加(sherpa会插字面<unk>,此处防御跳过)
    }
    let tail = parts[parts.length - 1];
    if (tail === '，' || tail === '、') parts[parts.length - 1] = '。';
    else if (tail !== '。' && tail !== '？') parts.push('。');
    return parts.join('');
  }
}
