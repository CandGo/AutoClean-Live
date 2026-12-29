// sv-worker.js — 字幕定稿引擎独立Worker: silero-vad切句 + SenseVoice/Paraformer转写(可切换)
// 独立ort运行时/线程池/WASM堆 → 与主线程流式引擎(zero死锁) + 主线程零阻塞
//
// ── 协议 ──
//   主线程→worker: {type:'init', base, engine:'sensevoice'|'paraformer'} | {type:'audio', pcm} | {type:'reset'} | {type:'delay', value}
//   worker→主线程: {type:'ready'} | {type:'sentence', text, rtf} | {type:'log', text}
// 注意: 普通Worker里没有chrome.runtime API — 所有URL由init消息带入
let BASE = null;

const VAD_THRESH = 0.5, VAD_SILENCE_END = 4800;   // 0.3s静音断句(逗号级,本地版快档手感;整句级0.55太钝)
const UTT_MAX = 40000, UTT_MIN = 6400;            // 滔滔不绝2.5s强吐(长句前半句更快见字)

let vad = null, sv = null, svReady = false;
let curDelay = 1.2;
let uttBuf = [], uttSamples = 0, inSpeech = false, silSamples = 0, preRoll = [];
let absPos = 0;   // 流内绝对样本位置(worker无ring_pos——缓冲制,自己计数)
let absBase = 0;  // 基址:崩溃重建后由init带入hub当前fedSamples,样本域对齐(否则兜底消音全场误判'漏')
let svQueue = [], svBusy = false;
let curHotwords = '';   // seaco热词表(hub注入,行业词包;其他引擎忽略)
let punctuator = null;  // ct-punc本地标点(Seaco/Paraformer无标点→显示版加标点;SenseVoice自带不走)

const post = (m) => self.postMessage(m);

async function init(base, engine) {
  try {
    importScripts(
      base + 'vendor/ort.min.js',
      base + 'offscreen/mel-bank-sv.js',
      base + 'offscreen/sv-cmvn.js',
      base + 'offscreen/fbank.js',      // 只为cosTab/sinTab(同规格DFT表;FbankExtractor不用)
      base + 'offscreen/sensevoice.js',
      base + 'offscreen/vad.js'
    );
    ort.env.wasm.wasmPaths = base + 'vendor/';
    ort.env.wasm.numThreads = self.crossOriginIsolated ? 3 : 1;   // worker内3线程(与主线程流式分核)
    vad = new SileroVAD(ort);
    await vad.load(base + 'models/silero_vad.onnx');
    // 同一时间只载一个引擎(全载=900MB堆,没必要;切换由hub重启本worker)
    if (engine === 'seaco') {
      importScripts(base + 'offscreen/seaco-cmvn.js', base + 'offscreen/seaco.js');
      sv = new Seaco(ort);
      await sv.load(base + 'models/seaco.int8.onnx', base + 'models/seaco-eb.int8.onnx', base + 'models/para-tokens.txt');
      await sv.setHotwords(curHotwords);   // init消息带入的热词表(行业词包)
    } else if (engine === 'paraformer') {
      importScripts(base + 'offscreen/paraformer.js');   // 条件加载:默认SenseVoice路径与该文件零耦合
      sv = new Paraformer(ort);
      await sv.load(base + 'models/paraformer.int8.onnx', base + 'models/para-tokens.txt');
    } else {
      sv = new SenseVoice(ort);
      await sv.load(base + 'models/sensevoice.int8.onnx', base + 'models/sv-tokens.txt');
    }
    // 本地标点(72MB): Seaco/Paraformer无标点→ct-punc补(无LLM兜底链);SenseVoice自带跳过
    if (engine === 'seaco' || engine === 'paraformer') {
      importScripts(base + 'offscreen/punct.js');
      punctuator = new CtPunct(ort);
      try { await punctuator.load(base + 'models/punct.int8.onnx', base + 'models/punct-tokens.json'); }
      catch { punctuator = null; post({type: 'log', text: '未安装可选标点模型，使用无标点字幕'}); }
    }
    svReady = true;
    post({ type: 'ready' });
    console.log('[sv-worker] 引擎就绪:', engine);
  } catch (e) {
    post({ type: 'log', text: 'SV引擎失败: ' + String(e && e.message || e).slice(0, 400) });
  }
}

async function onAudio(pcm) {
  absPos += pcm.length;
  self.__n = (self.__n || 0) + 1;
  if (self.__n % 200 === 1) post({ type: 'log', text: `DBG onAudio#${self.__n} inSpeech=${inSpeech} sil=${silSamples} utt=${uttSamples} vad=${!!vad}` });
  if (!vad) return;
  await vad.feed(pcm, (prob, block) => {
    if (prob > VAD_THRESH) {
      self.__sp = (self.__sp || 0) + 1;
      if (!inSpeech) {
        inSpeech = true; silSamples = 0;
        uttBuf = preRoll.map(b => new Float32Array(b));
        uttSamples = uttBuf.reduce((a, b) => a + b.length, 0);
      }
      silSamples = 0;
    } else if (inSpeech) {
      silSamples += block.length;
      if (silSamples >= VAD_SILENCE_END) { finishUtterance(); return; }
    }
    if (inSpeech) {
      uttBuf.push(new Float32Array(block));
      uttSamples += block.length;
      if (uttSamples >= UTT_MAX) finishUtterance();
    } else {
      preRoll.push(new Float32Array(block));
      let n = 0; for (const b of preRoll) n += b.length;
      while (n > 4000) { n -= preRoll[0].length; preRoll.shift(); }
    }
  });
  svDrain();
}

function finishUtterance() {
  post({ type: 'log', text: `DBG finish n=${uttSamples} curDelay=${curDelay}` });
  inSpeech = false; silSamples = 0;
  const n = uttSamples;
  const pcm = new Float32Array(n);
  let o = 0;
  for (const b of uttBuf) { pcm.set(b, o); o += b.length; }
  uttBuf = []; uttSamples = 0;
  if (n < UTT_MIN || curDelay < 2.0) return;
  svQueue.push({ pcm, endAbs: absBase + absPos });   // 绝对结尾位置(uttBuf含尾静音,即句尾+静音末)
  if (svQueue.length > 2) svQueue.shift();
}

async function svDrain() {
  if (svBusy || !svReady) return;
  svBusy = true;
  try {
    while (svQueue.length) {
      const job = svQueue[0];
      let r = null;
      try { r = await sv.transcribe(job.pcm); }
      catch (e) { post({ type: 'log', text: 'DBG transcribe异常: ' + String(e.message || e).slice(0, 100) }); }
      svQueue.shift();
      if (r && r.text) {
        // 双份: raw=原始识别(消音对齐/热词/润色输入,字符数=words数), ptext=显示版(raw加标点,无LLM也有成品感)
        let ptext = r.text;
        if (punctuator) { try { ptext = await punctuator.addPunctuation(r.text); } catch (_) {} }
        post({ type: 'sentence', text: ptext, raw: r.text, rtf: sv.lastRTF, words: r.timestamps, endAbs: job.endAbs, len: job.pcm.length });
      }
    }
  } catch (e) {
    post({ type: 'log', text: '转写失败: ' + String(e.message || e).slice(0, 60) });
  } finally { svBusy = false; }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') { if (typeof m.absBase === 'number') absBase = m.absBase; if (typeof m.hotwords === 'string') curHotwords = m.hotwords; init(m.base, m.engine); }
  else if (m.type === 'hotwords') {
    curHotwords = m.text || '';
    if (sv && sv.setHotwords) sv.setHotwords(curHotwords).catch(e => post({ type: 'log', text: '热词重算失败: ' + String(e.message || e).slice(0, 80) }));
  }
  else if (m.type === 'audio') { onAudio(new Float32Array(m.pcm)).catch(err => post({ type: 'log', text: 'DBG onAudio异常: ' + String(err && err.message || err).slice(0, 120) })); }
  else if (m.type === 'reset') {
    uttBuf = []; uttSamples = 0; inSpeech = false; silSamples = 0; preRoll = []; svQueue = []; absPos = 0; absBase = 0;
    // absBase必须随reset归零: hub start()随即将fedSamples清0,两域同起点重对齐
    // (不清则换引擎/重开会话后endAbs恒偏移会话前样本数→SV兜底消音错位+字幕恒延, 审查#high)
    if (vad) vad.reset();
  }
  else if (m.type === 'delay') curDelay = m.value;
};
