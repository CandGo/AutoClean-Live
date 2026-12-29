// Each run owns one extension tab. Closing it destroys the model and both audio graphs.
let channel, stream, ctx, playback, closing = false;
const statusLine = document.getElementById('status');
function send(data) {
  try { channel.postMessage(data); } catch { stop(); }
}
function status(text) {
  statusLine.textContent = text;
  send({type: 'status', text});
}
function stop() {
  if (closing) return;
  closing = true;
  stream?.getTracks().forEach(t => t.stop());
  ctx?.close();
  playback?.close();
  window.close();
}
function fail() {
  if (closing) return;
  status('启动或推理失败，请检查资源和标签页权限 · Check setup.py --check and tab access');
  stop();
}
async function start({tabId, documentId}) {
  channel = chrome.tabs.connect(tabId, {documentId, name: 'live'});
  channel.onDisconnect.addListener(stop);
  channel.onMessage.addListener(m => {
    if (m.type === 'stop') stop();
    if (m.type === 'manage') chrome.runtime.openOptionsPage().catch(() => {});
  });
  const settings = await chrome.storage.local.get(['words', 'allowed', 'delay', 'beep', 'mask', 'video']);
  const delay = Number(settings.delay);
  if (![0.8, 1.2, 1.6, 2, 3].includes(delay)) throw new Error('delay');
  const matcher = new Matcher(settings);
  chrome.storage.local.onChanged.addListener(({words}) => {
    if (words && words.newValue !== words.oldValue) matcher.setWords(words.newValue ?? '');
  });
  status('正在加载本地模型 · Loading local model…');
  ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/');
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 4) : 1;
  const asr = new StreamingASR(ort), fbank = new FbankExtractor();
  const models = chrome.runtime.getURL('models/');
  await asr.load({encoder: models + 'encoder.int8.onnx', decoder: models + 'decoder.int8.onnx',
    joiner: models + 'joiner.int8.onnx', tokens: models + 'tokens.txt'});
  if (closing) return;
  ctx = new AudioContext({sampleRate: 16000});
  playback = new AudioContext();
  await Promise.all([ctx.audioWorklet.addModule('capture-wasm.js'), playback.audioWorklet.addModule('delay-processor.js')]);
  const capture = new AudioWorkletNode(ctx, 'wasm-capture', {
    numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit'
  });
  const output = new AudioWorkletNode(playback, 'live-delay', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {delaySec: delay}
  });
  const hub = await chrome.tabs.getCurrent();
  const streamId = await chrome.tabCapture.getMediaStreamId({targetTabId: tabId, consumerTabId: hub.id});
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {mandatory: {chromeMediaSource: 'tab', chromeMediaSourceId: streamId}}, video: false
  });
  stream.getAudioTracks()[0].onended = stop;
  let samples = 0, count = 0, late = 0, previous = '', lastStatus = -Infinity;
  function update(tokens) {
    const head = samples - delay * 16000;
    for (const hit of matcher.push(tokens, asr.processedFrames)) {
      count++;
      if (settings.beep && hit.start < head) late++;
      if (settings.beep && hit.end > head) output.port.postMessage(hit);
    }
    const text = matcher.caption(head / 160, settings.mask);
    if (text !== previous) { send({type: 'caption', text}); previous = text; }
    if (samples - lastStatus >= 16000) {
      status(`${delay}s · ${settings.beep ? '消音 Beep' : '字幕 Captions'} · 命中 Hits ${count} · 延迟 Late ${late}`);
      lastStatus = samples;
    }
  }
  capture.onprocessorerror = output.onprocessorerror = fail;
  capture.port.onmessage = ({data}) => {
    if (closing || data.type !== 'audio') return;
    samples += data.data.length;
    if (asr.frameQueue.length > 500) { status('设备处理过慢 · Recognition lag exceeded 5s'); stop(); return; }
    try {
      asr.feed(fbank.feed(data.data), update).catch(fail);
      update([]);
    } catch { fail(); }
  };
  ctx.createMediaStreamSource(stream).connect(capture);
  playback.createMediaStreamSource(stream).connect(output).connect(playback.destination);
  await Promise.race([Promise.all([ctx.resume(), playback.resume()]),
    new Promise((_, reject) => setTimeout(reject, 4000))]);
  send({type: 'running', video: settings.video, delay});
  update([]);
}
const current = chrome.tabs.getCurrent();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html') || message.type !== 'START') return;
  current.then(tab => {
    if (tab.id !== message.engineId || channel) return respond(false);
    start(message).catch(fail);
    respond(true);
  });
  return true;
});
