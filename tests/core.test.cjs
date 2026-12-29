const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '../extension', file), 'utf8');
const Matcher = vm.runInNewContext(read('engine/matcher.js') + '\nMatcher');
const make = (words, allowed = '') => new Matcher({words, allowed, delay: '1.2'});
const token = (text, frame) => ({text, frame});

test('matches across callbacks, masks once and aligns to playback', () => {
  const m = make('测试词\n测试词');
  assert.equal(m.push([token('测试', 10)], 10).length, 0);
  const [hit] = m.push([token('词', 20)], 20);
  assert.equal(hit.start, 0);
  assert.equal(hit.end, 4800);
  assert.equal(m.push([], 30).length, 0);
  assert.equal(m.caption(9, true), '');
  assert.equal(m.caption(20, true), '···');
  assert.equal(m.caption(20, false), '测试词');
  assert.equal(m.caption(210, true), '');
});
test('an exception can finish in a later batch, pending matches expire', () => {
  const m = make('测试', '测试通过');
  assert.equal(m.push([token('测试', 10)], 10).length, 0);
  assert.equal(m.push([token('通过', 30)], 30).length, 0);
  assert.equal(m.push([token('测试', 60)], 60).length, 0);
  assert.equal(m.push([], 96).length, 1);
  assert.equal(m.caption(96, true), '测试通过··');
});
test('case insensitive, repeated terms, Unicode offsets, blank dictionary', () => {
  const m = make('Test\n  \ntest');
  assert.equal(m.push([token('🌿', 4), token('TEST', 20), token('test', 40)], 40).length, 2);
  assert.equal(m.caption(40, true), '🌿········');
  assert.equal(make('').push([token('test', 4)], 4).length, 0);
});
test('filter bank is finite and stable across chunk boundaries', () => {
  const F = vm.runInNewContext(read('engine/mel-bank.js') + '\n' + read('engine/fbank.js') + '\nFbankExtractor');
  const signal = Float32Array.from({length: 16000}, (_, i) => Math.sin(2 * Math.PI * i / 32));
  const all = new F().feed(signal), f = new F();
  const parts = [...f.feed(signal.slice(0, 991)), ...f.feed(signal.slice(991))];
  assert.equal(all.length, 99);
  assert.ok(all.every(frame => frame.length === 80 && frame.every(Number.isFinite)));
  assert.deepEqual(parts, [...all]);
});
for (const rate of [44100, 48000]) for (const delay of [0.8, 1.2, 3]) {
  test(`stereo delay and bounded beep: ${rate} Hz, ${delay}s`, () => {
    let Processor;
    vm.runInNewContext(read('engine/delay-processor.js'), {
      AudioWorkletProcessor: class {port = {};}, sampleRate: rate,
      registerProcessor(name, ctor) { assert.equal(name, 'live-delay'); Processor = ctor; }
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
test('restricted manifest and no web endpoints in runtime code', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'scripting', 'storage', 'tabCapture']);
  for (const name of ['key', 'host_permissions', 'web_accessible_resources', 'externally_connectable']) assert.ok(!(name in manifest));
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'self'/);
  for (const file of ['popup.js', 'overlay.js', ...fs.readdirSync(path.join(__dirname, '../extension/engine')).map(f => 'engine/' + f)]) {
    assert.doesNotMatch(read(file), /https?:\/\/|\bWebSocket\b|\bMediaRecorder\b|\blocalStorage\b/);
    if (file.endsWith('.js')) new vm.Script(read(file));
  }
});
