const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '../extension', file), 'utf8');
function engine() {
  const messages = [], windows = [];
  const context = vm.createContext({chrome:{runtime:{onMessage:{addListener(){}}},
    storage:{local:{onChanged:{addListener(){}}}}, tabs:{onRemoved:{addListener(){}}}},
    migratePopup:async()=>{}, messages, windows});
  vm.runInContext(read('offscreen/hub.js') + `
    sendPanel = msg => messages.push(msg);
    delayNode = {port:{postMessage:msg=>windows.push(msg)}};
    function push(text, frame) {
      const token = {text, frame, masked:false};
      toks.push(token); censorToks.push(token); checkBanned(); return surfaceText();
    }
  `, context);
  return {run:source => vm.runInContext(source,context), windows, messages};
}
test('word spans two callbacks, masks once and schedules the original audio window', () => {
  const {run, windows} = engine();
  assert.equal(run("bannedWords=['测试词']; push('测试',10)"), '测试');
  assert.equal(run("push('词',20)"), '···');
  run('checkBanned()');
  assert.equal(windows.length, 1);
  assert.equal(windows[0].start, 0);
  assert.equal(windows[0].end, 4800);
  assert.equal(run('maskDisplayOn=false; surfaceText()'), '测试词');
});
test('case insensitive matches, exceptions, repeated words, Unicode offsets', () => {
  const {run,windows} = engine();
  run("bannedWords=['Test'];allowPhrases=['Testing'];push('🌿',2);push('testing',4)");
  assert.equal(windows.length, 0);
  assert.equal(run("push('TEST',10);push('test',30)"), '🌿testing········');
  assert.equal(windows.length, 2);
});
for (const mode of ['transOn=true', 'censorOn=false','fedSamples=100000']) {
  test(`no replacement for ${mode}`, () => {
    const {run, windows} = engine();
    run(`bannedWords=['word']; ${mode}; push('word', 10)`);
    assert.equal(windows.length, 0);
  });
}
test('old popup entries, categories, disabled words and exceptions survive migration', async () => {
  const state = {words:'one', allowed:'example two', beep:false, mask:false, delay:'2.0',
    keywordItems:[{word:'one',group:'demo',enabled:true},{word:'two',group:'demo',enabled:false}]};
  const chrome = {storage:{local:{get:async()=>state,set:async x=>Object.assign(state,x),
    remove:async keys=>keys.forEach(k=>delete state[k])}}};
  const migrate = vm.runInNewContext(read('offscreen/migrate.js') + '\nmigratePopup',{chrome});
  await migrate(); await migrate();
  assert.equal(state.custom_words.length, 2);
  assert.equal(state.custom_words[1].cat, 'demo');
  assert.equal(state.disabled_words.join(','), 'two,测试词,example');
  assert.equal(state.allow_words[0], 'example two');
  assert.equal(state.ac_mute, '0');
  assert.equal(state.ac_mask, '0');
  assert.equal(state.ac_delay, '2.0');
});
test('filter bank is finite and stable across chunk boundaries', () => {
  const F = vm.runInNewContext(read('offscreen/mel-bank.js') + '\n' + read('offscreen/fbank.js') + '\nFbankExtractor', {atob});
  const signal = Float32Array.from({length: 16000}, (_, i) => Math.sin(2 * Math.PI * i / 32));
  const all = new F().feed(signal), f = new F();
  const parts = [...f.feed(signal.slice(0, 991)), ...f.feed(signal.slice(991))];
  assert.equal(all.length, 99);
  assert.ok(all.every(frame => frame.length === 80 && frame.every(Number.isFinite)));
  assert.deepEqual(parts, [...all]);
});
for (const rate of [44100, 48000]) for (const delay of [0.6, 0.8, 1, 1.2, 1.5, 2, 3]) {
  test(`stereo delay and bounded beep: ${rate} Hz, ${delay}s`, () => {
    let Processor;
    vm.runInNewContext(read('offscreen/delay-processor.js'), {
      AudioWorkletProcessor: class {port = {};}, sampleRate: rate,
      registerProcessor(name, ctor) { assert.equal(name, 'ac3-delay'); Processor = ctor; }
    });
    const node = new Processor({processorOptions: {delaySec: delay}});
    node.port.onmessage({data: {type: 'mute', start: 1600, end: 3200}});
    const left = new Float32Array(128).fill(0.25), right = new Float32Array(128).fill(-0.25);
    const out = [new Float32Array(128), new Float32Array(128)];
    const frames = Math.floor(rate * delay);
    for (let base = 0; base < rate * 5; base += 128) {
      node.process([[left, right]], [out]);
      for (let i = 0; i < 128; i++) {
        const t = base + i - frames;
        if (t >= rate / 10 && t < rate / 5) {
          assert.equal(out[0][i], out[1][i]);
          assert.ok(Math.abs(out[0][i] - 0.4 * Math.sin(2 * Math.PI * 1000 * t / rate)) < 1e-5);
        } else {
          assert.equal(out[0][i], t < 0 ? 0 : 0.25);
          assert.equal(out[1][i], t < 0 ? 0 : -0.25);
        }
      }
    }
    assert.equal(node.mutes.length, 0);
  });
}
test('extension is local by default, cloud key stays out of website code', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.version, '4.3.5');
  assert.ok(!manifest.action.default_popup);
  assert.deepEqual(manifest.permissions.sort(), ['activeTab','downloads','scripting','storage','tabCapture']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://api.deepseek.com/*']);
  for (const key of ['key','host_permissions','externally_connectable','web_accessible_resources']) assert.ok(!(key in manifest));
  assert.doesNotMatch(read('content/panel.js'), /ds_key|localStorage|storage\.session/);
  assert.match(read('settings.js'), /storage\.session\.set/);
  assert.match(read('offscreen/hub.js'), /let polishOn = false/);
  for (const file of ['content/panel.js','settings.js',manifest.background.service_worker,
    ...fs.readdirSync(path.join(__dirname,'../extension/offscreen')).map(f=>'offscreen/'+f)]) {
    const source=read(file);
    assert.doesNotMatch(source, /localhost|127\.0\.0\.1|\bWebSocket\b|\blocalStorage\b|http:\/\/|https:\/\/(?!api\.deepseek\.com\/)/);
    if (file.endsWith('.js')) new vm.Script(source);
  }
});
