// hub.js — 纯插件版中枢: tabCapture音频 → WASM ASR → 词表匹配 → 哔声 + 字幕
// 一切都在浏览器内,零本地进程、零服务器
//
// 链路:
//   tabCapture(16kHz) → fbank特征 → WASM zipformer → 文本+帧号
//                                                → 词表匹配 → 哔声指令(16k域样本号)
//                                                → DeepSeek润色(可选,fetch直连)
//   同时: 音频延迟环(1.2s+哔声) → 回放(tabCapture静音了页面)
//
// 关键坑(与extension3一致):
// - hub是普通标签页不是worker: importScripts不可用,ort走vendor/本地script标签
//   (MV3扩展页CSP禁止CDN脚本,onnxruntime-web必须打进包里)
// - ort.env.wasm.numThreads>1需要跨域隔离(manifest的COOP/COEP键),否则自动降单线程

// ── 流式ASR / fbank(由hub.html按序载入的全局类) ──
// StreamingASR, FbankExtractor

let asr = null, fbank = null;
let svW = null, svReady = false;   // 定稿引擎+VAD在独立Worker(独立ort运行时,多会话同页会死锁——实测)
let svEngine = 'sensevoice';       // 字幕定稿引擎: 'sensevoice'(标点+ITN) | 'paraformer'(0%CER高精度,无标点靠润色补)
let svEngineTouched = false;       // SV_ENGINE消息到达即内存权威(防init()的storage快照失序覆盖,审查#low)
let running = false, targetTabId = null, session = 0, reportTimer;
let ctx = null, monCtx = null;
let capNode = null, delayNode = null, monitorGain = null;
let srcNode = null, srcNode2 = null, stream = null;
let chunkCount = 0;
let fedSamples = 0;   // 已喂入16k样本总数(推算播放头=fed-delay)
let flushTimer = null;
let curDelay = 1.2;   // 当前延迟档(≥2.0时字幕定稿交给SenseVoice Worker)

// ── 词表 ──
let bannedWords = [];

// ── 句子/token状态 ──
let toks = [];              // {text, frame, masked} 字幕窗口(断句时清空)
let censorToks = [];        // 消音窗口: 永不随断句清空(词骑边界不漏), 与toks共享token对象
let lastTokenFrame = -1;    // 最近一个token的帧号(10ms/帧)

// ── 哔声窗口补偿(16k域样本;流式lookahead+边界)
// 快档收窄垫量省延迟:0.6s档 前垫80ms/后垫60ms;≤1.0s 前垫100/后垫80;默认 150/100ms
function muteLead() { return curDelay <= 0.7 ? 1300 : (curDelay <= 1.0 ? 1600 : 2400); }
function muteTail() { return curDelay <= 0.7 ? 1000 : (curDelay <= 1.0 ? 1300 : 1600); }

let polishOn = false;
let maskDisplayOn = true;   // 字幕脱敏开关(消音不受影响)
let censorOn = true;        // 消音开关(关=纯字幕模式:不开哔窗;检测/打码/日志照常)
let allowPhrases = [];      // 白名单短语(命中违禁词但被更长短语覆盖→放行,如'第一次'护住'第一')
let polishCtx = [];    // 最近2句定稿(前文,LLM语境纠错用)
let polishHot = '';    // 热词表(models/hotwords.txt,可选,纠错倾向用)
let lastInitError = '';   // 真实初始化错误(toggle层不再用笼统文案覆盖)

// ── 对比采样: 16k流+字幕存档(≤10分钟,供回放喂竞品插件做同源质量对比) ──
let archOn = false, archPCM = [], archSubs = [], archStart = 0;
function downloadSample(blob, filename) {
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({url, filename}).catch(() => sendPanel({type:'STATUS', text:'采样下载失败', color:'#f66'}))
    .finally(() => setTimeout(() => URL.revokeObjectURL(url), 60000));
}
function archiveDump() {
  archOn = false;
  sendPanel({type:'ARCHIVE_DONE'});
  let n = 0; for (const b of archPCM) n += b.length;
  if (!n) { sendPanel({ type: 'STATUS', text: '⏺采样为空(未在运行中采集)', color: '#f66' }); archSubs = []; return; }
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const wtag = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  wtag(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); wtag(8, 'WAVE'); wtag(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wtag(36, 'data'); dv.setUint32(40, n * 2, true);
  let o = 44;
  for (const b of archPCM) for (let i = 0; i < b.length; i++) { dv.setInt16(o, Math.max(-32768, Math.min(32767, b[i] * 32768)), true); o += 2; }
  const ts = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  downloadSample(new Blob([buf], { type: 'audio/wav' }), `ac4_sample_${ts}.wav`);
  downloadSample(new Blob([JSON.stringify(archSubs, null, 1)], { type: 'application/json' }), `ac4_subs_${ts}.json`);
  sendPanel({ type: 'STATUS', text: `⏺采样完成: ${(n / 16000 / 60).toFixed(1)}分钟音频+${archSubs.length}句字幕已下载`, color: '#6c6' });
  archPCM = []; archSubs = [];
}

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = res;
    s.onerror = () => rej(new Error('脚本加载失败: ' + src));
    document.head.appendChild(s);
  });
}

// ── 初始化(一次性,模型加载后常驻内存) ──
async function init() {
  if (asr) return true;
  try {
    sendPanel({ type: 'STATUS', text: '加载WASM运行时…', color: '#fa5' });
    await loadScript(chrome.runtime.getURL('vendor/ort.min.js'));
    ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/');
    ort.env.wasm.numThreads = self.crossOriginIsolated ? 4 : 1;
    if (!self.crossOriginIsolated) console.warn('[hub] 未跨域隔离→WASM单线程(可跑但RTF翻倍)');

    sendPanel({ type: 'STATUS', text: '加载ASR模型(190MB,首次约2-5s)…', color: '#fa5' });
    const mb = chrome.runtime.getURL('models');
    asr = new StreamingASR(ort);
    await asr.load({
      encoder: mb + '/encoder.int8.onnx',
      decoder: mb + '/decoder.int8.onnx',
      joiner: mb + '/joiner.int8.onnx',
      tokens: mb + '/tokens.txt'
    });

    fbank = new FbankExtractor();
    await Promise.all([loadBannedWords(), loadWhitelist()]);
    fetch(chrome.runtime.getURL('lists/hotwords.txt')).then(r => r.ok ? r.text() : '').then(t => {
      polishHot = t.split('\n').map(w => w.trim()).filter(w => w && !w.startsWith('#')).slice(0, 150).join('/');
    }).catch(() => {});
    console.log('[hub] WASM ASR引擎就绪');
    const st = await chrome.storage.local.get(['sv_engine']);
    if (!svEngineTouched && ['paraformer', 'sensevoice', 'seaco'].includes(st.sv_engine)) svEngine = st.sv_engine;
    ensureSV();   // 后台加载定稿引擎(约240MB,不阻塞启动;字幕定稿用)
    return true;
  } catch (e) {
    console.error('[hub] 初始化失败:', e);
    lastInitError = String(e.message || e).slice(0, 120);
    sendPanel({ type: 'STATUS', text: 'WASM引擎初始化失败: ' + lastInitError, color: '#f66' });
    asr = null;
    return false;
  }
}

async function loadWhitelist() {
  const packed = await fetch(chrome.runtime.getURL('lists/whitelist.txt')).then(r => r.ok ? r.text() : '').catch(() => '');
  const mine = (await chrome.storage.local.get(['allow_words'])).allow_words || [];
  const set = new Set([...packed.split('\n'), ...mine].map(x => x.trim()).filter(x => x && !x.startsWith('#')));
  allowPhrases = [...set].sort((a, b) => b.length - a.length);
}

async function loadBannedWords() {
  // 生效词 = (内置words.txt ∪ 自定义) − 禁用名单(📝词面板逐词控制)
  const base = await fetch(chrome.runtime.getURL('lists/words.txt')).then(r => r.text()).catch(() => '');
  const st = await chrome.storage.local.get(['custom_words', 'disabled_words']);
  const disabled = new Set(st.disabled_words || []);
  const customList = (st.custom_words || []).map(x => (typeof x === 'string' ? x : x.w).trim());
  const set = new Set([
    ...base.split('\n').map(w => w.trim()),
    ...customList
  ]);
  bannedWords = [...set].filter(w => w.length >= 1 && !w.startsWith('#') && !disabled.has(w));
  console.log(`[hub] 词表生效: ${bannedWords.length}条(自定义${(st.custom_words || []).length},禁用${disabled.size})`);
}

// ── SenseVoice/Paraformer+VAD Worker(字幕定稿引擎;独立ort运行时避免与流式会话死锁) ──
function svEngineName() { return svEngine === 'paraformer' ? 'Paraformer-large' : (svEngine === 'seaco' ? 'Seaco热词版' : 'SenseVoice'); }
// seaco热词表: hotwords.txt(行业词包,纠错倾向词;与消音词表分离) — ensureSV首次时加载缓存
let hotwordsLoaded = false;
async function loadHotwords() {
  if (hotwordsLoaded) return;
  try {
    const t = await fetch(chrome.runtime.getURL('lists/hotwords.txt')).then(r => r.ok ? r.text() : '');
    let ws = t.split('\n').map(w => w.trim()).filter(w => w && !w.startsWith('#')).slice(0, 500);
    // 冷启动合并历史学习成果(漂移修正+现场词,跨场次记忆)
    const saved = await autoHotLoadSaved();
    const wrongSet = new Set(saved.fixes.map(f => f.wrong));
    ws = ws.filter(w => !wrongSet.has(w));
    ws = [...ws, ...saved.words.map(x => x.w), ...saved.fixes.map(f => f.right)].slice(0, 1200);
    polishHot = ws.join('/');
    hotwordsCache = ws.join(' ');
    hotwordsLoaded = true;
  } catch (_) {}
}
let hotwordsCache = '';
function ensureSV() {
  if (svW) return;
  loadHotwords().then(() => {
    if (svW) return;
    try {
      svW = new Worker(chrome.runtime.getURL('offscreen/sv-worker.js'));
    svW.onerror = (e) => {
      // worker崩溃曾无声灭掉整条字幕链(endAbs未定义那次就是它)——可见+自愈
      console.error('[hub] SV worker崩溃:', e.message || e);
      sendPanel({ type: 'STATUS', text: '字幕引擎崩溃,自动重启…', color: '#f66' });
      try { svW.terminate(); } catch (_) {}
      svW = null; svReady = false;
      setTimeout(() => { ensureSV(); if (svW) svW.postMessage({ type: 'delay', value: curDelay }); }, 2000);
    };
    svW.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') {
        svReady = true;
        svW.postMessage({ type: 'delay', value: curDelay });   // 无条件补发(审查#竞态:曾只在running时发,首启竞态致整场零字幕)
        sendPanel({ type: 'STATUS', text: `字幕引擎${svEngineName()}就绪(Worker,高精度定稿)`, color: '#6c6' });
      } else if (m.type === 'sentence' && running) {
        // 双域: raw=原始识别(消音对齐/words索引/润色输入), svText=显示版(worker端ct-punc已加标点)
        const sourceSession = session;
        const rawText = m.raw || m.text || '';
        let svText = m.text || '';
        // SV二次兜底: 更准的模型再检一遍违禁词(流式漏的补刀) — 对齐在raw域(words数=raw字符数)
        if (m.words && m.words.length === [...rawText].length && m.endAbs && m.len) {
          for (const word of bannedWords) {
            const idx = rawText.indexOf(word);
            if (idx < 0) continue;
            const a0 = m.endAbs - m.len + m.words[idx] * 16000 - muteLead();
            const a1 = m.endAbs - m.len + m.words[Math.min(idx + word.length - 1, m.words.length - 1)] * 16000 + muteTail();
            const playedNow2 = fedSamples - curDelay * 16000;
            const late2 = a1 <= playedNow2;
            if (!late2 && censorOn && !transOn && a1 > 0 && delayNode) delayNode.port.postMessage({ type: 'mute', start: Math.max(0, a0), end: a1 });
            sendPanel({ type: 'MUTE', word: word + '·SV兜底' + (late2 ? '·⚠漏' : '') });
            if (maskDisplayOn) svText = svText.split(word).join('·'.repeat([...word].length));   // 显示域打码(词内无标点,安全替换)
          }
        }
        // 3s档短句(≤2s)等润色再上屏: 短句是"先出原文→追改变字"闪变的主力,润色0.6-1s仍赶得上
        // 播放头(句首+3s延迟≈句尾+1~1.5s);润色失败/4s超时→兜底原文直投。长句/低延迟档维持先出+追改。
        const shortAwaitPolish = polishOn && !transOn && curDelay >= 3.0 && m.len <= 32000;
        if (shortAwaitPolish) {
          polishQueue(rawText, (out) => {   // 润色输入=raw(无标点原文,LLM加标点修错一体)
            const t = out ? maskForDisplay(out) : svText;
            if (!running) return;
            // 播放头对齐(与逐子句同款): 首字被延迟播放头读到的瞬间才上屏——
            // 修"等润色整句提前抢跑"(润色句尾+1.3s回来,但1.5s短句首字要句尾+1.5s才播)
            const absS0 = m.endAbs - m.len + (m.words && m.words.length ? m.words[0] * 16000 : 0);
            const due0 = Math.max(0, (absS0 - (fedSamples - curDelay * 16000)) / 16) + 60;   // +60ms:输出硬件管线延迟补偿
            setTimeout(() => { if (running && sourceSession === session) sendPanel({ type: 'subtitle_final', text: t, punct: t, by: svEngine, rtf: m.rtf }); }, due0);
          });
        } else
        // 按播放时刻逐子句投递: 每个子句在其首字被延迟播放头读到的瞬间送达
        // (锚=声音而不是锚=识别完成;短句不再抢跑,长句前半也不再等全句)
        if (m.words && m.words.length === [...rawText].length && m.endAbs && m.len) {
          const chars = [...svText];
          // 标点域→raw域索引映射(ct-punc加的标点/打码·在raw中无对应→-1,取子句首字的raw索引)
          const rawChars = [...rawText];
          const rawIdx = [];
          let ri = 0;
          for (const ch of chars) { if (ri < rawChars.length && ch === rawChars[ri]) { rawIdx.push(ri); ri++; } else rawIdx.push(-1); }
          const segs = [];
          let cur = '';
          chars.forEach((ch, i) => {
            cur += ch;
            if (/[。！？!?；;]/.test(ch)) { segs.push({ t: cur, i0: i + 1 - [...cur].length }); cur = ''; }
          });
          if (cur) segs.push({ t: cur, i0: chars.length - [...cur].length });
          const playedNow = fedSamples - curDelay * 16000;   // 稳态播放头(16k样本)
          for (const seg of segs) {
            let wi = seg.i0;
            while (wi < rawIdx.length && rawIdx[wi] < 0 && wi < seg.i0 + 3) wi++;   // 首字若恰是标点/打码位,向右找真字
            if (wi >= rawIdx.length || rawIdx[wi] < 0) continue;
            const absS = m.endAbs - m.len + m.words[rawIdx[wi]] * 16000;
            const due = Math.max(0, Math.min(3000, (absS - playedNow) / 16)) + 60;   // 样本→ms;+60ms输出管线延迟补偿(修字幕整体略抢跑)
            setTimeout(() => {
              if (running && sourceSession === session) sendPanel({ type: 'subtitle_final', text: seg.t, punct: seg.t, by: svEngine, rtf: m.rtf });
            }, due);
          }
        } else {
          sendPanel({ type: 'subtitle_final', text: svText, punct: svText, by: svEngine, rtf: m.rtf });
        }
        // 送LLM用raw原文(worker端已加标点的m.text仅作显示);显示安全由polishDrain端"回程重打码"兜底
        if (archOn) archSubs.push({ t: Date.now(), text: rawText });   // 对比采样留档(原文)
        polishCtx.push(rawText); polishCtx = polishCtx.slice(-5);   // 前文滚动5句(原文,LLM输入)
        autoHotBuf.push(rawText); if (autoHotBuf.length > 60) autoHotBuf.shift();   // 自适应热词素材窗(原文)
        maybeAutoHotwords();
        if (!shortAwaitPolish && polishOn && !transOn && rawText.replace(/[，。？！、\s]/g, '').length >= 6) polishQueue(rawText);   // 等润色分支已入队,勿重复;翻译模式跳过润色(中文纠错prompt会毁外语句)
        if (transOn) { const L = isForeign(rawText); if (L) rawText.split(/(?<=[。！？!?；;])/).map(x => x.trim()).filter(x => x.length >= 2).forEach(cl => transQueue(cl, L)); }   // 🌐翻译:按子句切分入队(与原文字幕同节奏)
      } else if (m.type === 'log') {
        if (!m.text.startsWith('DBG')) sendPanel({ type: 'STATUS', text: m.text, color: '#fa5' });
      }
    };
    svW.postMessage({ type: 'init', base: chrome.runtime.getURL(''), absBase: fedSamples, engine: svEngine, hotwords: svEngine === 'seaco' ? hotwordsCache : undefined });   // absBase:崩溃重建后样本域对齐(审查#7)
    sendPanel({ type: 'STATUS', text: `字幕引擎${svEngineName()}后台加载中(约240MB)…`, color: '#fa5' });
    } catch (e) {
      console.error('[hub] SV Worker启动失败:', e);
    }
  });
}

// ── 消息处理(面板的runtime广播直达hub;hub→面板走tabs.sendMessage) ──
const popupMigration = migratePopup();
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg.type === 'HUB_PING') { popupMigration.then(() => sendResponse({alive:true})); return true; }
  if (!sender.tab || sender.frameId !== 0) return;
  if (msg.type === 'PANEL_TOGGLE' && (running || starting) && sender.tab.id !== targetTabId) {
    sendResponse({error:'请先停止另一个标签页的消音'}); return;
  }
  if (msg.type !== 'PANEL_TOGGLE' && msg.type !== 'LLM_READY' && sender.tab.id !== targetTabId) return;
  if (msg.type === 'PANEL_TOGGLE') {
    if (sender.tab && sender.tab.id != null) targetTabId = sender.tab.id;   // 每次跟随面板所在页(换页面修复)
    transOn = !!msg.trans;
    cloudTranslation = transOn && !!msg.cloud;
    if (msg.polish !== undefined) polishOn = !!msg.polish;
    if (msg.mask !== undefined) maskDisplayOn = !!msg.mask;
    if (msg.mute !== undefined) censorOn = !!msg.mute;
    if (msg.delay) curDelay = msg.delay;
    if (transOn && curDelay < 2.0) { curDelay = 2.0; sendPanel({ type: 'STATUS', text: '🌐翻译模式:延迟已钳至2.0s(SV定稿+翻译预算)', color: '#fa5' }); sendPanel({ type: 'VIDEO_DELAY_SYNC', sec: curDelay }); }   // 开启会重发面板档位,翻译地板必须在此再钳;画面环必须同源跟随
    if (svW) svW.postMessage({ type: 'delay', value: curDelay });
    if (targetTabId != null) { toggle(curDelay).then(sendResponse); return true; }
    return;
  }
  if (msg.type === 'PANEL_LEAVE') { stopCapture(); return; }
  if (msg.type === 'PANEL_RESTART') {
    if (msg.delay) { curDelay = transOn ? Math.max(2, msg.delay) : msg.delay; if (svW) svW.postMessage({ type: 'delay', value: curDelay }); }
    if (running) restartCapture();
    return;
  }
  if (msg.type === 'PANEL_POLISH') { polishOn = !!msg.on; return; }
  if (msg.type === 'TRANSLATE_TOGGLE') {
    const oldDelay = curDelay;
    // 🌐翻译模式:外语直播→中文字幕。开启即强制≥2.0s档(SV定稿+翻译的延迟预算),并停草稿/消音
    transOn = !!msg.on;
    cloudTranslation = transOn && !!msg.cloud;
    if (!transOn) transQ = [];
    // 引擎钳制: 翻译必须SenseVoice(唯一多语种:zh/en/ja/ko);Seaco/Para是纯中文,外语会被硬听成中文
    if (transOn && svEngine !== 'sensevoice') {
      svEngine = 'sensevoice';
      chrome.storage.local.set({ sv_engine: 'sensevoice' });
      try { if (svW) svW.terminate(); } catch (_) {}
      svW = null; svReady = false;
      ensureSV();
      sendPanel({ type: 'STATUS', text: '🌐翻译:字幕引擎已切SenseVoice(多语种)', color: '#fa5' });
    }
    if (transOn && curDelay < 2.0) {
      curDelay = 2.0;
      if (svW) svW.postMessage({ type: 'delay', value: curDelay });
      sendPanel({ type: 'STATUS', text: '🌐翻译开:延迟已强制≥2.0s(SenseVoice定稿+翻译预算)', color: '#fa5' });
      sendPanel({ type: 'VIDEO_DELAY_SYNC', sec: curDelay });   // 画面环必须同源跟随,否则音画脱钩
    }
    if (running && oldDelay !== curDelay) restartCapture();
    if (transOn) {
      llmReady().then(m => {
        if (m === 'local') sendPanel({ type: 'STATUS', text: '🌐翻译:本地MT(日/英零上传),其他语言需🔑', color: '#6c6' });
      });
    }
    return;
  }
  if (msg.type === 'SV_ENGINE') {
    // 字幕引擎切换: 存偏好→杀旧worker→按新引擎重建(两个引擎不同时驻留,内存各约240MB)
    svEngineTouched = true;   // 内存先行:晚到的storage快照不得回写覆盖(lost update)
    const eng = ['paraformer', 'seaco'].includes(msg.engine) ? msg.engine : 'sensevoice';
    if (eng !== svEngine) {
      svEngine = eng;
      chrome.storage.local.set({ sv_engine: eng });
      try { if (svW) svW.terminate(); } catch (_) {}
      svW = null; svReady = false;
      ensureSV();
      sendPanel({ type: 'STATUS', text: `字幕引擎切换为${svEngineName()},加载中…`, color: '#fa5' });
    }
    return;
  }
  if (msg.type === 'MASK_TOGGLE') { maskDisplayOn = !!msg.on; return; }
  if (msg.type === 'MUTE_TOGGLE') { censorOn = !!msg.on; return; }
  if (msg.type === 'WORDS_UPDATE') { censorToks = []; loadBannedWords().then(() => sendPanel({ type: 'STATUS', text: '词表已更新: ' + bannedWords.length + '条', color: '#6c6' })); return; }
  if (msg.type === 'LLM_READY') { llmReady().then(m => sendResponse({ mode: m })); return true; }
  if (msg.type === 'ARCHIVE_TOGGLE') {
    if (!running) return;
    if (msg.on) { archOn = true; archPCM = []; archSubs = []; archStart = fedSamples; sendPanel({ type: 'STATUS', text: '⏺对比采样中(≤10分钟,再点结束下载wav+字幕)', color: '#fa5' }); }
    else if (archOn) archiveDump();
    return;
  }
});

chrome.storage.local.onChanged.addListener(changes => {
  if (changes.allow_words) loadWhitelist();
});
chrome.tabs.onRemoved.addListener(id => {
  if (targetTabId === id) stopCapture();
});
function sendPanel(msg) { if (targetTabId != null) chrome.tabs.sendMessage(targetTabId, msg).catch(() => {}); }

// toggle串行化(审查#4: 连点/RESTART期间并发两次start→双路tabCapture泄漏,页面永久静音)
let toggleChain = Promise.resolve(), starting = false;
function restartCapture() {
  const owner = targetTabId;
  toggleChain = toggleChain.then(async () => {
    if (!running || owner !== targetTabId) return;
    await stop();
    await doToggle(curDelay);
  }).catch(() => {});
}
function stopCapture() {
  const owner = targetTabId;
  toggleChain = toggleChain.then(async () => {
    if (running && owner === targetTabId) { await stop(); sendPanel({type:'RUN_STATE', on:false}); }
  }).catch(() => {});
}
function toggle(delaySec) {
  const p = toggleChain.then(() => doToggle(delaySec));
  toggleChain = p.catch(() => {});
  return p;
}

async function doToggle(delaySec) {
  try {
    if (running) { await stop(); sendPanel({ type: 'RUN_STATE', on: false }); return { on: false }; }
    starting = true;
    await start(delaySec);
    starting = false;
    sendPanel({ type: 'RUN_STATE', on: true });
    return { on: true };
  } catch (e) {
    starting = false;
    sendPanel({ type: 'STATUS', text: '启动失败: ' + String(e.message || e).slice(0, 80), color: '#f66' });
    await stop(); sendPanel({ type: 'RUN_STATE', on: false });
    return { on: false, error: String(e.message || e) };
  }
}

async function start(delaySec) {
  if (!(await init())) throw new Error('WASM引擎未就绪: ' + (lastInitError || '未知'));

  // tabCapture取流(目标页音频进hub,原页静音)
  const myTab = await chrome.tabs.getCurrent();
  const streamId = await new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId, consumerTabId: myTab.id },
      id => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(id));
  });
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false
  });

  stream.getAudioTracks()[0].onended = stopCapture;
  // 双context: 采集(16kHz,Chrome自动重采样,ASR免重采样) + 回放(系统采样率)
  ctx = new AudioContext({ sampleRate: 16000 });
  monCtx = new AudioContext();

  // 采集路: 零输出worklet(ViiTor技巧:0输出=sink节点,autoplay免疫) → 主线程fbank+WASM
  await ctx.audioWorklet.addModule(chrome.runtime.getURL('offscreen/capture-wasm.js'));
  srcNode = ctx.createMediaStreamSource(stream);
  capNode = new AudioWorkletNode(ctx, 'wasm-capture', {
    numberOfInputs: 1, numberOfOutputs: 0,
    channelCount: 1, channelCountMode: 'explicit'
  });
  capNode.port.onmessage = (e) => {
    if (e.data?.type === 'audio' && running) {
      chunkCount++;
      try { processAudioChunk(e.data.data); }
      catch (err) { console.error('[hub] 处理块失败:', err); }
    }
  };
  srcNode.connect(capNode);

  // VAD句子机复位
  if (svW) svW.postMessage({ type: 'reset' });

  // 回放路: 延迟+哔声(extension3同款worklet,mute窗口收16k域样本号自行换算)
  await monCtx.audioWorklet.addModule(chrome.runtime.getURL('offscreen/delay-processor.js'));
  srcNode2 = monCtx.createMediaStreamSource(stream);
  delayNode = new AudioWorkletNode(monCtx, 'ac3-delay', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    processorOptions: { delaySec: delaySec || 1.2 }
  });
  monitorGain = monCtx.createGain(); monitorGain.gain.value = 1;
  srcNode2.connect(delayNode); delayNode.connect(monitorGain); monitorGain.connect(monCtx.destination);

  await Promise.race([Promise.all([ctx.resume(), monCtx.resume()]),
    new Promise((_, reject) => setTimeout(() => reject(new Error('音频未启动')), 5000))]);
  running = true;
  asr.reset(); fbank.reset();
  fedSamples = 0;
  toks = []; censorToks = []; lastTokenFrame = -1;
  sendPanel({ type: 'STATUS', text: '纯插件引擎运行中(全WASM,零本地进程)', color: '#6c6' });
  reportLoop();
  clearInterval(flushTimer);
  flushTimer = setInterval(() => {   // 静默断句: 无新token但音频在走 → 满阈值就出句
    if (!running) return;
    if (toks.length && lastTokenFrame >= 0 && (asr.processedFrames - lastTokenFrame) > 45) flushSentence('vad');
  }, 500);
}

// ── 核心处理: 音频块 → fbank → WASM(异步) → 匹配 → 动作 ──
// ── 静音哨兵: 采集流持续无声(≈播放器内静音/音量0,标签页静音不影响采集)时提醒 ──
let silentSince = 0, silentWarned = false;
function silentWatch(pcm) {
  let e2 = 0;
  for (let i = 0; i < pcm.length; i += 8) e2 += pcm[i] * pcm[i];   // 抽样算能量(每8点)
  const rms = Math.sqrt(e2 / (pcm.length / 8));
  if (rms < 1e-4) {
    if (!silentSince) silentSince = fedSamples;
    else if (!silentWarned && fedSamples - silentSince > 10 * 16000) {
      silentWarned = true;
      sendPanel({ type: 'STATUS', text: '⚠已采集10秒无声——播放器可能被静音/音量为0(标签页静音不影响采集),取消播放器静音即可恢复', color: '#fa5' });
      console.log('[hub] ⚠静音流检测: rms=' + rms.toExponential(1));
    }
  } else { silentSince = 0; silentWarned = false; }
}

function processAudioChunk(float32_16k) {
  fedSamples += float32_16k.length;
  if (running) silentWatch(float32_16k);
  // 对比采样: 16k原始流存档(上限10分钟,供回放喂竞品插件做同源对比)
  if (archOn) { archPCM.push(float32_16k.slice()); if (fedSamples - archStart > 600 * 16000) archiveDump(); }
  // SV Worker路(字幕定稿): 拷贝发worker(原buffer主线程流式还要用)
  if (svW && running && curDelay >= 2.0) svW.postMessage({ type: 'audio', pcm: new Float32Array(float32_16k) });

  const newFrames = fbank.feed(float32_16k);
  if (newFrames.length === 0) return;

  // WASM推理异步(ort-web返回Promise), token经回调到达
  asr.feed(newFrames, (tokens) => {
    for (const { text, frame } of tokens) {
      const tk = { text, frame, masked: false };
      toks.push(tk);
      censorToks.push(tk);   // 共享对象: 消音打码后字幕草稿同步显示·
      lastTokenFrame = frame;
    }
    if (tokens.length) checkBanned();
    trimToks(toks);
    trimToks(censorToks);

    // 实时字幕草稿(打码·) + 逐字时间戳(本地版同款渐进揭示)
    const chars = [], times = [];
    for (const t of toks) {
      for (const c of [...t.text]) { chars.push(t.masked && maskDisplayOn ? '·' : c); times.push(t.frame * 0.01); }
    }
    if (chars.length) {
      const cut = Math.max(0, chars.length - 60);
      if (!transOn) sendPanel({ type: 'transcript', text: chars.slice(cut).join(''), words: times.slice(cut) });   // 翻译模式停草稿(中文流式引擎对外语=噪声)
    }

    // 断句: token间帧距>30(300ms没出字≈逗号级停顿) 或 超长 或 尾标点
    if (toks.length >= 2) {
      const a = toks[toks.length - 2].frame, b = toks[toks.length - 1].frame;
      if (b - a > 30) { flushSentence('timer'); return; }
    }
    if (surfaceText().length >= 16) flushSentence('timer');
    else if (/[。！？!?]/.test(surfaceText().slice(-1))) flushSentence('punct');
  }).catch(e => console.error('[hub] asr.feed失败:', e));
}

// token表面文本(masked→·)
function surfaceText(list) {
  let s = '';
  for (const t of (list || toks)) s += (t.masked && maskDisplayOn) ? '·'.repeat([...t.text].length) : t.text;
  return s;
}

// 匹配专用面: 永远体现打码(与脱敏显示开关无关!)——脱敏关掉时若用显示面,
// 已命中词会重新露出原词→滚动窗口里每个新token重复命中→一秒刷屏假警报
function censorSurface(list) {
  let s = '';
  for (const t of (list || censorToks)) s += t.masked ? '·'.repeat([...t.text].length) : t.text;
  return s;
}

// 遍历违禁词(子串匹配;命中→打码+按词首/词尾token帧号精确开窗)
function checkBanned() {
  let hit = false;
  // 每词循环所有出现位置(流式叠字"第一第一"一次处理完,日志合并×N;漏的单独计)
  // surface只建一次,打码后才重建(dirty)——1733词每批全量重建是纯浪费(审查#perf)
  let surLow = censorSurface(censorToks).toLowerCase();
  for (const word of bannedWords) {
    let n = 0, missed = 0, from = 0;
    for (;;) {
      const lowSur = surLow;
      const idx = lowSur.indexOf(word.toLowerCase(), from);
      if (idx < 0) break;
      // 白名单覆盖: 命中位置被更长短语包住(如'第一次'里的'第一')→放行该处,游标后移
      const covered = allowPhrases.some(a => a.toLowerCase().includes(word.toLowerCase()) && (() => {
        let f = 0;
        for (;;) {
          const ai = lowSur.indexOf(a.toLowerCase(), f);
          if (ai < 0) return false;
          if (ai <= idx && idx + word.length <= ai + a.length) return true;
          f = ai + 1;
        }
      })());
      if (covered) { from = idx + word.length; continue; }
      // 定位词首/词尾token的帧号(在censorToks上,与surface同源)
      let acc = 0, f0 = null, f1 = null;
      for (const tk of censorToks) {
        const L = tk.text.toLowerCase().length;
        if (f0 === null && acc + L > idx) f0 = tk.frame;
        if (acc + L >= idx + word.length) { f1 = tk.frame; break; }
        acc += L;
      }
      if (f0 === null || f1 === null) break;
      // 16k域样本号(帧×160),原始值直发worklet(其内部×rate/16000)
      const startS = Math.max(0, f0 * 160 - muteLead());
      const endS = f1 * 160 + muteTail();
      const playedNow = fedSamples - curDelay * 16000;   // 播放头(16k样本)
      if (endS <= playedNow) missed++;
      else if (censorOn && !transOn && delayNode) delayNode.port.postMessage({ type: 'mute', start: startS, end: endS });
      // 打码命中的token(防重复触发+下一轮indexOf自然跳过)
      acc = 0;
      for (const tk of censorToks) {
        const L = tk.text.toLowerCase().length;
        if (acc < idx + word.length && acc + L > idx) tk.masked = true;
        acc += L;
      }
      n++;
      from = 0;
      surLow = censorSurface(censorToks).toLowerCase();   // 打码改变了surface,重建后重扫
      if (n > 8) break;   // 保险
    }
    if (n > 0) {
      const label = word + (n > 1 ? '×' + n : '') + (missed ? ' ·⚠漏' + missed : '');
      sendPanel({ type: 'MUTE', word: label });
      hit = true;
    }
  }
  // 极速档(≤0.7s)专属: 前缀提前触发 — ≥3字词说到倒数第二字就先开哔
  // 全匹配通常比词说完晚0.25-0.45s,0.6s环等不到;代价=与前缀同形的正常词会误哔(如"国家级"哔到"国家")
  if (curDelay <= 0.7 && !hit) {
    const lower = surLow;   // 复用主循环的面(审查#1: 此处曾引用未定义的lower,0.6s档整链瘫痪)
    for (const word of bannedWords) {
      const chars = [...word];
      if (chars.length < 3) continue;
      const pfx = chars.slice(0, -1).join('');
      const idx = lower.indexOf(pfx.toLowerCase());
      if (idx < 0) continue;
      if (idx + pfx.length < lower.length) continue;   // 前缀须在句尾(词还在说)
      let acc = 0, f0 = null, f1 = null;
      for (const tk of censorToks) {
        const L = tk.text.toLowerCase().length;
        if (f0 === null && acc + L > idx) f0 = tk.frame;
        if (acc + L >= idx + pfx.length) { f1 = tk.frame; break; }
        acc += L;
      }
      if (f0 === null || f1 === null) continue;
      // 预铺到预估词尾(剩余每字~140ms)+尾垫
      const endS = f1 * 160 + (chars.length - pfx.length) * 2240 + 1300;
      const startS = Math.max(0, f0 * 160 - 1300);
      if (censorOn && !transOn && delayNode) delayNode.port.postMessage({ type: 'mute', start: startS, end: endS });
      sendPanel({ type: 'MUTE', word: pfx + '…' });
      // 前缀token也打码(否则每个新批次重扫同一前缀→重复哔/刷屏)
      acc = 0;
      for (const tk of censorToks) {
        const L = tk.text.toLowerCase().length;
        if (acc < idx + pfx.length && acc + L > idx) tk.masked = true;
        acc += L;
      }
      hit = true;
    }
  }
  return hit;
}

// toks窗口: 保留最近200字(命中帧号查找只需要局部)
function trimToks(list) {
  let n = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    n += [...list[i].text].length;
    if (n > 200) { list.splice(0, i + 1); return; }
  }
}

// 出句: 字幕定稿。延迟档≥2s时SenseVoice接管定稿,流式只出草稿(消音不受影响)
function flushSentence(by) {
  const sentence = surfaceText().trim();
  toks = [];
  if (sentence.length < 2) return;
  if (curDelay >= 2.0 && svReady) {
    // SenseVoice模式: 流式定稿完全静音(连润色也不能发——流式原句会把
    // subtitle_polish模糊匹配到SV定稿行上,造成字幕重复/串写)
    return;
  }
  if (archOn) archSubs.push({t:Date.now(), text:sentence});
  sendPanel({ type: 'subtitle_final', text: sentence, punct: sentence, by });
  if (transOn) { const L = isForeign(sentence); if (L) transQueue(sentence, L); }   // 低延迟档流式路径的翻译钩子(外语时文本来自SV兜底,流式对外语=噪声,通常走不到这)
  polishCtx.push(sentence); polishCtx = polishCtx.slice(-2);
  if (polishOn && !transOn && sentence.replace(/·/g, '').length >= 6) polishQueue(sentence);
}

// ── DeepSeek润色(限1并发,新句覆盖旧句) ──
let polishBusy = false, polishNext = null;   // polishNext={text, cb} — cb有值=等润色模式(短句直投润色版),否则追改模式
function polishQueue(text, cb) {
  if (polishNext && polishNext.cb) polishNext.cb(null);   // 带回调的job不能被覆盖丢弃:立即兜底(原文直投),再让位新句
  polishNext = { text, cb, session };
  if (!polishBusy) polishDrain();
}
async function polishDrain() {
  polishBusy = true;
  while (polishNext) {
    const job = polishNext; polishNext = null;
    const out = await polishText(job.text);
    if (job.session !== session || !running) continue;
    if (job.cb) job.cb(out);
    else if (out) sendPanel({ type: 'subtitle_polish', ref: maskForDisplay(job.text), text: maskForDisplay(out) });   // 追改:LLM见过原文,上屏的永远打码版
  }
  polishBusy = false;
}

// Cloud use is opt-in. No proxy or fallback to a local account.
async function cloudKey() {
  const {ds_key} = await chrome.storage.session.get('ds_key');
  if (!ds_key || !(await chrome.permissions.contains({origins:['https://api.deepseek.com/*']}))) return '';
  return ds_key;
}
async function llmChat(system, user, maxTokens, timeoutMs) {
  const key = await cloudKey();
  if (key) {
    const ac = new AbortController(); const to = setTimeout(() => ac.abort(), timeoutMs || 5000);
    const resp = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: ac.signal,
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_tokens: maxTokens, stream: false, temperature: 0.3, thinking: { type: 'disabled' } })
    });
    clearTimeout(to);
    if (resp.status === 401) {
      if (Date.now() - polishAuthErrT > 60000) { polishAuthErrT = Date.now(); sendPanel({ type: 'POLISH_AUTH_BAD' }); }
      return { err: 'auth' };
    }
    if (!resp.ok) return null;
    const d = await resp.json();
    return { text: d.choices?.[0]?.message?.content?.trim() || null };
  }
  return null;
}
async function llmReady() {
  const key = await cloudKey();
  if (key) return 'deepseek';
  return 'local';   // 无key也有本地MT(ja/en,另装模型)——按已装资源提供翻译,语种在句级路由
}

// ── 实时翻译(外语直播→中文,2026-11-11): SenseVoice自带ja/en/ko判别→句级LLM翻译→双语上屏 ──
// 纪律同润色:限1并发、新句覆盖旧句;翻译模式下流式草稿/消音全停(中文引擎对外语是噪声,防误哔)
let transOn = false, cloudTranslation = false;
let transBusy = false, transQ = [], transDrop = 0;   // 子句级队列(容量3,丢最老):短句MT快,译文几乎跟原文同时
function isForeign(t) {
  const n = [...t].length || 1;
  const kana = (t.match(/[぀-ヿ]/g) || []).length;
  const hangul = (t.match(/[가-힯]/g) || []).length;
  const cjk = (t.match(/[一-鿿]/g) || []).length;
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  if (kana / n > 0.15) return 'ja';
  if (hangul / n > 0.15) return 'ko';
  if (cjk / n < 0.2 && latin / n > 0.4) return 'en';
  return null;
}
function transQueue(text, lang) {
  if (transQ.length >= 30) { transQ.shift(); transDrop++; }   // 容量30=约2分钟积压才可能丢,实战永不触顶(译文不能丢,2026-11-11用户定)
  transQ.push({ text, lang, session });
  if (!transBusy) transDrain();
}
async function transDrain() {
  transBusy = true;
  while (transQ.length) {
    const job = transQ.shift();
    const out = await translateText(job.text, job.lang);
    if (out && running && transOn && job.session === session) sendPanel({ type: 'subtitle_trans', ref: maskForDisplay(job.text), text: out });
  }
  transBusy = false;
}
// ── 本地MT引擎(ja/en无key翻译,opus-mt int8) ──
let mtW = null, mtReady = false, mtLang = null, mtId = 0, mtWait = new Map();
function ensureMt(lang) {
  if (mtW && mtLang === lang) return;
  if (mtW) { try { mtW.terminate(); } catch (e) {} }
  mtW = new Worker(chrome.runtime.getURL('offscreen/mt-worker.js'));
  mtW.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'mt_ready') { mtReady = true; sendPanel({ type: 'STATUS', text: '🌐本地MT就绪(' + m.lang + ',' + m.mode + ')', color: '#6c6' }); }
    else if (m.type === 'mt_result') { const cb = mtWait.get(m.id); if (cb) { mtWait.delete(m.id); cb(m.text); } }
    else if (m.type === 'mt_err') { const cb = mtWait.get(m.id); if (cb) { mtWait.delete(m.id); cb(null); } if (m.id === 0) { mtReady = false; sendPanel({type:'STATUS',text:'本地翻译模型未安装或加载失败，请检查可选模型',color:'#fa5'}); } }
  };
  mtLang = lang; mtReady = false;
  mtW.postMessage({ type: 'init', base: chrome.runtime.getURL(''), lang });
}
function mtTranslate(text, lang) {
  return new Promise(res => {
    if (!mtReady || mtLang !== lang) return res(null);
    const id = ++mtId;
    mtWait.set(id, r => res(r));
    mtW.postMessage({ type: 'translate', text, id });
    setTimeout(() => { if (mtWait.has(id)) { mtWait.delete(id); res(null); } }, 20000);   // 20s:覆盖MT预热+长句,译文不能丢
  });
}

async function translateText(text, lang) {
  try {
    let out = null;
    const key = cloudTranslation ? await cloudKey() : '';
    // 路由: 有key→deepseek; 无key→本地MT(ja/en,零上传); 都不行→null(面板提示)
    if (!key && (lang === 'ja' || lang === 'en')) {
      ensureMt(lang);
      out = await mtTranslate(text, lang);
      if (!out) sendPanel({ type: 'STATUS', text: '🌐本地MT未就绪/失败——句将跳过', color: '#fa5' });
    }
    if (!out && key) {
      const names = { ja: '日语', ko: '韩语', en: '英语' };
      const r = await llmChat('你是直播实时字幕翻译。把输入的' + (names[lang] || '外语') + '口语句子翻译成简体中文。要求:游戏/直播圈术语用地道说法(例:配信→直播、コラボ→联动、倒した→击杀);语气词和客套可精简;严禁解释、注音、引号、逐字直译腔。只输出译文本身。', text, 300);
      out = r && r.text;
    }
    if (!out) return null;
    // 守门:译文必须中文占主体(防模型复读原文/输出解释)
    const zh = (out.match(/[一-鿿]/g) || []).length;
    if (zh < Math.max(2, [...out].length * 0.3)) return null;
    return out;
  } catch (e) { return null; }
}

// 显示端打码(润色回程/匹配ref用):脱敏开→违禁词替换··;关→原样
function maskForDisplay(t) {
  if (!maskDisplayOn) return t;
  for (const w of bannedWords) {
    if (!w || w.length < 2) continue;
    let pi = 0;
    for (;;) {
      const wi = t.indexOf(w, pi);
      if (wi < 0) break;
      t = t.slice(0, wi) + '·'.repeat([...w].length) + t.slice(wi + w.length);
      pi = wi + w.length;
    }
  }
  return t;
}

// ── 自适应热词: 字幕流滚动窗→LLM判行业+抽漂移词+现场术语→Seaco热更新(不重启worker,毫秒级bias重算) ──
// 学习成果持久化(chrome.storage auto_hot_*): 漂移修正跨场次稳定(同一主播下次还说同行话),冷启动即带记忆
let autoHotBuf = [];        // 识别文本窗(近60句)
let autoHotLast = 0;        // 上次更新时刻(节流)
let autoHotBase = null;     // hotwords.txt原始表快照(每次基于它重建,防叠加膨胀)

async function autoHotLoadSaved() {
  try {
    const st = await chrome.storage.local.get(['auto_hot_fixes', 'auto_hot_words']);
    return { fixes: st.auto_hot_fixes || [], words: st.auto_hot_words || [] };
  } catch (e) { return { fixes: [], words: [] }; }
}

function maybeAutoHotwords() {
  if (svEngine !== 'seaco') return;    // 非seaco引擎无热词通道
  if (autoHotBuf.length < 15 || Date.now() - autoHotLast < 180000) return;   // 素材≥15句 & ≥3分钟一次
  autoHotLast = Date.now();
  if (autoHotBase === null) autoHotBase = hotwordsCache || '';
  if (polishOn) {
    autoHotGen(autoHotBuf.slice(-40).join('\n')).catch(() => {});   // LLM版: 判行业+漂移修正+现场词
  } else {
    industryHotwords(autoHotBuf.slice(-40).join(''));               // 无API版: 纯词频统计判行业,切行业包
  }
}

// ── 无API行业判定(词频统计): 字幕窗×八行业包计数 → 明确领先者胜出 → 词表=基础+该行业包 ──
// 压测教训: 单行业200-380词在稀释效应安全区(top-51不被长尾挤占),全量表有害
let industryPacks = null, industryCur = '';
async function industryHotwords(text) {
  try {
    if (!industryPacks) industryPacks = await fetch(chrome.runtime.getURL('lists/industry-packs.json')).then(r => r.json());
    if (!Object.keys(industryPacks).length) return;
    let best = '', bestN = 0, secondN = 0;
    for (const [name, ws] of Object.entries(industryPacks)) {
      let n = 0;
      for (const w of ws) { if (text.includes(w)) n += (text.split(w).length - 1); }
      if (n > bestN) { secondN = bestN; bestN = n; best = name; }
      else if (n > secondN) secondN = n;
    }
    // 判定门槛: 命中≥5次且领先第二名2倍(明确才切,防抖)
    if (!best || bestN < 5 || bestN < secondN * 2) {
      sendPanel({ type: 'STATUS', text: `🎯行业判定中: ${best || '?'} ${bestN}次(证据不足,继续攒)`, color: '#89a' });
      return;
    }
    if (best === industryCur) return;   // 已在该行业,不重切
    industryCur = best;
    const seen = new Set(autoHotBase.split(/\s+/));
    const merged = [...autoHotBase.split(/\s+/)];
    for (const w of industryPacks[best]) if (!seen.has(w)) { seen.add(w); merged.push(w); }
    hotwordsCache = merged.join(' ');
    if (svW) svW.postMessage({ type: 'hotwords', text: hotwordsCache });   // Seaco热更新(毫秒级)
    sendPanel({ type: 'STATUS', text: `🎯行业判定: ${best}(词频${bestN}次) 热词+${industryPacks[best].length}词·无API`, color: '#6cf' });
    console.log(`[hub] 🎯行业判定(词频版): ${best} ${bestN}次 vs 次名${secondN}次,词表${merged.length}词`);
  } catch (e) { console.log('[hub] 行业判定失败:', e.message); }
}

async function autoHotGen(texts) {
  const key = await cloudKey();
  if (!key) return;
  // 附上下文:已有词表(防words重复占名额) + 已有修正(防反复修) + 现场已累积词
  const saved = await autoHotLoadSaved();
  const known = (autoHotBase || '').split(/[\s\n]+/).slice(0, 200).join(' ');
  const knownFix = saved.fixes.map(f => f.wrong + '→' + f.right).join('; ');
  const knownWords = saved.words.slice(0, 60).map(x => x.w).join(' ');
  const body = {
    model: 'deepseek-flash',
    messages: [
      { role: 'system', content: '你是直播ASR热词工程师。输入是直播间的语音识别文本流(可能含识别错字)。任务:\n' +
        '1. 判断直播领域(如:美妆护肤/服装/食品/3C数码/游戏/秀场/知识付费/带货通用)\n' +
        '2. 找"疑似识别漂移的领域词":上下文不合语境的词形,推断正确写法(例:成台率→成材率,江西人→教新人,驾照→假账)。\n' +
        '   优先收反复出现的漂移模式(证据足);孤例仅在语境强烈指向时收\n' +
        '3. 列出高频领域术语/产品名/专名(2-8字,完整词,主播口中真实会说)\n' +
        (known ? '已在词表(勿重复列入words): ' + known + '\n' : '') +
        (knownFix ? '已修正过(勿重复输出): ' + knownFix + '\n' : '') +
        (knownWords ? '已累积现场词(勿重复): ' + knownWords + '\n' : '') +
        '输出严格JSON: {"industry":"...","fixes":[{"wrong":"...","right":"..."}],"words":["..."]} words≤40。只输出JSON。' },
      { role: 'user', content: texts }],
    max_tokens: 1500, stream: false, temperature: 0.3, response_format: { type: 'json_object' },
    thinking: { type: 'disabled' }
  };
  const resp = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST', redirect: 'error', credentials: 'omit', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
  if (resp.status === 401) {   // 热词学习与润色共用key:同样熄灯指路
    if (Date.now() - polishAuthErrT > 60000) {
      polishAuthErrT = Date.now();
      sendPanel({ type: 'POLISH_AUTH_BAD' });
    }
    return;
  }
  if (!resp.ok) return;
  const d = await resp.json();
  let r;
  try { r = JSON.parse(d.choices[0].message.content); } catch (e) { return; }
  if (!r || !Array.isArray(r.words)) return;
  const newFixes = (r.fixes || []).filter(f => f && f.wrong && f.right);
  // ── 持久化累积: 修正≤100对/现场词≤200(近者优先),跨场次+冷启动生效(saved已在函数头加载) ──
  const fixMap = new Map();
  for (const f of saved.fixes) fixMap.set(f.wrong, f);   // 旧的打底
  for (const f of newFixes) fixMap.set(f.wrong, { ...f, ts: Date.now() });
  let allFixes = [...fixMap.values()];
  allFixes.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  allFixes = allFixes.slice(0, 100);
  const wordSeen = new Set();
  let allWords = [...r.words.map(w => ({ w, ts: Date.now() })), ...saved.words]   // 本轮新词排前(近者优先)
    .filter(x => x && x.w && !wordSeen.has(x.w) && wordSeen.add(x.w))
    .slice(0, 200);
  chrome.storage.local.set({ auto_hot_fixes: allFixes, auto_hot_words: allWords }).catch(() => {});
  // 新表 = 原始基础表(剔除全部漂移错形) + 持久现场词 + 全部修正词
  const wrongSet = new Set(allFixes.map(f => f.wrong));
  const seen = new Set();
  const out = [];
  for (const w of autoHotBase.split(/[\s\n]+/)) {
    if (w && !seen.has(w) && !wrongSet.has(w)) { seen.add(w); out.push(w); }
  }
  for (const w of [...allWords.map(x => x.w), ...allFixes.map(f => f.right)]) {
    if (w && 2 <= w.length && w.length <= 10 && !seen.has(w)) { seen.add(w); out.push(w); }
  }
  hotwordsCache = out.join(' ');
  if (svW) svW.postMessage({ type: 'hotwords', text: hotwordsCache });   // Seaco热更新(bias毫秒级重算,不重启)
  const fx = newFixes.map(f => `${f.wrong}→${f.right}`).slice(0, 4).join(' ');
  sendPanel({ type: 'STATUS', text: `🎯自适应热词: ${r.industry || '?'} 现场+${r.words.length}词${newFixes.length ? ' · 修正' + newFixes.length : ''}(累积${allFixes.length + allWords.length})`, color: '#6cf' });
}
let polishAuthErrT = 0;
async function polishText(text) {
  try {
    const key = await cloudKey();
    if (!key) return null;
    const ac = new AbortController();   // 4s超时(旧版无超时,网络卡死会堵死润色链)
    const to = setTimeout(() => ac.abort(), 4000);
    const resp = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: ac.signal,
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'deepseek-flash',
        messages: (() => {
          // 前文走role分隔的参考块(assistant预置)——实测5句前文拼进user字符串时模型会把前文当任务复读(CER 166%),role边界是稳的
          const m = [
            { role: 'system', content: '你是顶级直播字幕编辑,任务是把语音识别的粗糙转写修成可直接上屏的字幕。\n' +
              '规则:\n' +
              '1. 结合前文语境修正错字:同音/近音/口音错(为么→为什么)、明显不通顺处的缺字漏字和搭配错误,都要果断修——前文里的人名/话题/术语是推断依据,读不通就说明有错\n' +
              '2. 理顺标点断句,符合口语节奏\n' +
              '3. 铁律:严禁改写句意、严禁增删实词、严禁删语气词(字幕就是字幕,呃/啊/呢照录)、严禁翻译或解释,拿不准的字保持原样\n' +
              '4. 说话人的重复(口吃式"第一第一次"/强调式"九块九就是九块九")是口播实况不是错误,照录;只有解码器式的无意义碎字重复(如"说说说说说说")才算错\n' +
              '5. 输出必须只有修正后的字幕文本本身——禁止括号注释、禁止解释修改了什么、禁止给出建议、禁止引号\n' +
              (polishHot ? '常用词表(错字优先向这些词修正): ' + polishHot + '\n' : '') }
          ];
          if (polishCtx.length) {
            m.push({ role: 'user', content: '(以下是该直播间此前已修正好的字幕,仅作语境参考,不要复述)' });
            m.push({ role: 'assistant', content: polishCtx.join('\n') });
          }
          m.push({ role: 'user', content: '待修正:\n' + text });
          return m;
        })(),
        max_tokens: 220, stream: false,
        thinking: { type: 'disabled' }
      })
    });
    clearTimeout(to);
    if (resp.status === 401) {
      // Key错=面板熄灯+自动关润色(蓝=真在润色);60s节流防刷屏
      if (Date.now() - polishAuthErrT > 60000) {
        polishAuthErrT = Date.now();
        sendPanel({ type: 'POLISH_AUTH_BAD' });
      }
      return null;
    }
    const data = await resp.json();
    const out = data.choices?.[0]?.message?.content?.trim() || null;
    if (!out) return null;
    // 输出守门(不依赖LLM听话): 润色只修字不增删实词——cjk数偏差>25%=复读/注入/过度改写,弃用回退原文(短句模式兜底上屏,追改模式不替换)
    const cjkN = s => (s.match(/[一-鿿a-zA-Z0-9]/g) || []).length;
    if (Math.abs(cjkN(out) - cjkN(text)) > Math.max(4, cjkN(text) * 0.25)) {
      console.log(`[hub] 润色守门: 长度漂移${cjkN(text)}→${cjkN(out)},弃用`);
      return null;
    }
    if (/建议|注[:：]|应为|改为|修正[为:：]|解释[:：]/.test(out) && out.length > text.length + 2) {
      return null;
    }
    return out;
  } catch (e) { return null; }
}

async function stop() {
  running = false;
  session++;
  clearTimeout(reportTimer);
  polishNext = null;
  document.getElementById('st').textContent = 'AC4 引擎舱 · 已停止';
  polishCtx = []; transQ = [];
  if (svW) svW.postMessage({type:'reset'});
  clearInterval(flushTimer); flushTimer = null;
  if (archOn) archiveDump();   // 停机时采样自动落盘
  autoHotBuf = []; autoHotLast = 0;   // 自适应热词: 换场次重置(新直播间重新判行业,不串素材)
  try { if (capNode) capNode.disconnect(); } catch (e) {}
  try { if (delayNode) delayNode.disconnect(); } catch (e) {}
  try { if (srcNode) srcNode.disconnect(); } catch (e) {}
  try { if (srcNode2) srcNode2.disconnect(); } catch (e) {}
  try { if (monitorGain) monitorGain.disconnect(); } catch (e) {}
  if (ctx) { try { await ctx.close(); } catch (e) {} ctx = null; }
  if (monCtx) { try { await monCtx.close(); } catch (e) {} monCtx = null; }
  if (stream) { try { stream.getTracks().forEach(t => t.stop()); } catch (e) {} stream = null; }
  capNode = delayNode = srcNode = srcNode2 = monitorGain = stream = null;
  await new Promise(r => setTimeout(r, 300));   // 等Chrome释放active stream(直接重开会报错)
}

function reportLoop() {
  if (!running) return;
  const rtf = asr?.lastRTF ? asr.lastRTF.toFixed(2) : '…';
  const msg = `纯插件运行中 | ${chunkCount}块 | RTF=${rtf}`;
  sendPanel({ type: 'STATUS', text: msg, color: '#6c6' });
  const st = document.getElementById('st');
  if (st) st.textContent = `AC4 引擎舱 · 运行中\n${msg}\n消音词表 ${bannedWords.length} 条 | SV字幕 ${svReady ? '就绪' : '加载中'}`;
  reportTimer = setTimeout(reportLoop, 2000);
}
