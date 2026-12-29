// mt-worker.js — 本地MT引擎(opus-mt int8三件套,ja/en): Viterbi unigram分词 + 两段式贪心解码
// 主线程→worker: {type:'init', base, lang} | {type:'translate', text, id}
// worker→主线程: {type:'mt_ready'} | {type:'mt_result', id, text, ms} | {type:'mt_err', id, msg}
// 注意: ort 是 importScripts 注入的全局——绝不能 let 声明(会遮蔽→ort.env 即炸)
let ENC = null, D0 = null, DC = null, ENC_IN, ENC_OUT, D0_IN, D0_OUT, DC_IN, DC_OUT;
let spmVocab = null, vocab = null, id2tok = null, cfg = null;
let MODE = 'single';   // single(merged零缓存起手) | two(起手decoder+续步decoder)

async function init(base, lang) {
  importScripts(base + 'vendor/ort.min.js');
  ort.env.wasm.wasmPaths = base + 'vendor/';
  const d = base + 'models/model_mt_' + lang + '/';
  const man = await (await fetch(d + 'mt.json')).json();
  spmVocab = await (await fetch(d + 'spm_src.json')).json();
  vocab = await (await fetch(d + 'vocab.json')).json();
  id2tok = {}; for (const [t, i] of Object.entries(vocab)) id2tok[i] = t;
  cfg = await (await fetch(d + 'config.json')).json();
  const o = { intra_op_num_threads: 2, graphOptimizationLevel: 'all' };
  ENC = await ort.InferenceSession.create(d + man.enc, o);
  // ort-web: inputNames/outputNames 也是Promise(与run同款),init时预解析成数组
  if (man.first) { D0 = await ort.InferenceSession.create(d + man.first, o); DC = await ort.InferenceSession.create(d + man.cont, o); MODE = 'two'; }
  else { DC = await ort.InferenceSession.create(d + man.cont, o); MODE = 'single'; }
  ENC_IN = await ENC.inputNames; ENC_OUT = await ENC.outputNames;
  D0_IN = D0 ? await D0.inputNames : null; D0_OUT = D0 ? await D0.outputNames : null;
  DC_IN = await DC.inputNames; DC_OUT = await DC.outputNames;
  buildTrie();
  postMessage({ type: 'mt_ready', lang, mode: MODE });
}

// ── SentencePiece unigram Viterbi ──
let trie = null;
function buildTrie() {
  trie = new Map();
  for (let i = 0; i < spmVocab.vocab.length; i++) {
    const [p, s] = spmVocab.vocab[i];
    if (!trie.has(p)) trie.set(p, [i, s]);
  }
}
function encode(text) {
  const s = '▁' + String(text).normalize('NFKC').replace(/ /g, '▁');
  const n = [...s].length, chs = [...s];
  const best = new Float64Array(n + 1).fill(-1e18), back = new Int32Array(n + 1).fill(-1);
  best[0] = 0;
  for (let i = 0; i < n; i++) {
    if (best[i] === -1e18) continue;
    for (let l = 1; l <= Math.min(16, n - i); l++) {
      const piece = chs.slice(i, i + l).join('');
      const e = trie.get(piece);
      if (!e) { if (l === 1) { const sc = best[i] + (spmVocab.vocab[spmVocab.unk_id] || [0, -20])[1] - 10; if (sc > best[i + 1]) { best[i + 1] = sc; back[i + 1] = -2 - i; } } continue; }
      const sc = best[i] + e[1];
      if (sc > best[i + l]) { best[i + l] = sc; back[i + l] = i; }
    }
  }
  const pieces = [];
  let i = n;
  while (i > 0) {
    const b = back[i];
    if (b <= -2) { pieces.push(spmVocab.unk_id); i = -2 - b; }
    else { const hit = trie.get(chs.slice(b, i).join('')); pieces.push(hit ? hit[0] : spmVocab.unk_id); i = b; }
  }
  pieces.reverse();
  // spm piece id → 模型id(vocab.json按piece文本映射);未收录→unk模型id
  const unkM = vocab['<unk>'] !== undefined ? vocab['<unk>'] : 1;
  return pieces.map(p => { const ent = spmVocab.vocab[p]; const t = ent ? ent[0] : '<unk>'; return vocab[t] !== undefined ? vocab[t] : unkM; });
}
function decodeIds(ids) {
  let out = '';
  for (const i of ids) {
    if (i === cfg.eos_token_id || i === cfg.pad_token_id) continue;
    out += id2tok[i] || '';
  }
  return out.replace(/▁/g, ' ').trim();
}

async function translate(text) {
  const t0 = Date.now();
  const eos = cfg.eos_token_id, start = cfg.decoder_start_token_id !== undefined ? cfg.decoder_start_token_id : cfg.pad_token_id;
  const src = encode(text).slice(0, 510).concat([eos]);
  const srcT = new ort.Tensor('int64', BigInt64Array.from(src.map(BigInt)), [1, src.length]);
  const maskT = new ort.Tensor('int64', BigInt64Array.from({ length: src.length }, () => 1n), [1, src.length]);
  const hs = (await ENC.run({ [ENC_IN[0]]: srcT, [ENC_IN[1]]: maskT }))[ENC_OUT[0]];
  const cur = [start]; let past = null, cross = null;
  for (let step = 0; step < 64; step++) {
    const tokT = new ort.Tensor('int64', BigInt64Array.from([BigInt(cur[cur.length - 1])]), [1, 1]);
    let feed, names;
    if (step === 0 && MODE === 'two') {
      feed = { input_ids: tokT, encoder_hidden_states: hs, encoder_attention_mask: maskT };
      names = D0_OUT; var sess = D0;
    } else if (step === 0) {
      feed = { input_ids: tokT, encoder_hidden_states: hs, encoder_attention_mask: maskT };
      for (const n of DC_IN) if (n.startsWith('past_key_values.'))
        feed[n] = new ort.Tensor('float32', new Float32Array(0), [1, 8, 0, 64]);
      sess = DC; names = DC_OUT;
    } else {
      feed = { input_ids: tokT, encoder_attention_mask: maskT };
      if (DC_IN.includes('encoder_hidden_states')) feed.encoder_hidden_states = hs;
      if (DC_IN.includes('use_cache_branch'))
        feed.use_cache_branch = new ort.Tensor('bool', [true], [1]);
      for (const [k, v] of Object.entries(past)) feed[k] = v;
      if (cross) for (const [k, v] of Object.entries(cross)) feed[k] = v;
      sess = DC; names = DC_OUT;
    }
    const outs = await sess.run(feed);
    const od = outs;   // ort run()返回按名键对象
    past = {}; for (const n of Object.keys(od)) if (n.startsWith('present.')) past['past_key_values.' + n.slice(8)] = od[n];
    // The merged decoder returns empty cross-attention placeholders after step 0.
    if (!cross) cross = Object.fromEntries(Object.entries(past).filter(([k]) => k.includes('.encoder.')));
    const lg = Array.from(od.logits.data);
    const off = (od.logits.dims[0] * od.logits.dims[1] - 1) * od.logits.dims[2];
    const row = lg.slice(off, off + od.logits.dims[2]);
    const seen = new Set(cur);
    let bestT = -1, bestV = -1e30;
    for (let t = 0; t < row.length; t++) {
      let v = row[t];
      if (seen.has(t)) v -= 2.5;
      if (t === cur[cur.length - 1] && cur.length >= 3) v -= 3.0;
      if (v > bestV) { bestV = v; bestT = t; }
    }
    if (bestT === eos) break;
    cur.push(bestT);
  }
  let out = decodeIds(cur.slice(1));
  // ① 句末截断: Marian贪心常在中文句号后继续吐日文——首个句末标点即收刀
  const mEnd = out.match(/^[^。!?!?]*[。!?!?]/);
  if (mEnd && mEnd[0].length >= 4) out = mEnd[0];
  // ② 假名渗漏守门: 译文假名占比>15%且>2个 → 坏译返回空(hub跳过该句,原声字幕照常)
  const kana = (out.match(/[぀-ヿ]/g) || []).length;
  if (kana > 2 && kana / Math.max(1, [...out].length) > 0.15) out = '';
  return { text: out, ms: Date.now() - t0 };
}

onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') { try { await init(m.base, m.lang); } catch (err) { postMessage({ type: 'mt_err', id: 0, msg: String(err) }); } }
  else if (m.type === 'translate') {
    try { const r = await translate(m.text); postMessage({ type: 'mt_result', id: m.id, text: r.text, ms: r.ms }); }
    catch (err) { postMessage({ type: 'mt_err', id: m.id, msg: String(err), stack: (err && err.stack ? String(err.stack) : '').slice(0, 400) }); }
  }
};
