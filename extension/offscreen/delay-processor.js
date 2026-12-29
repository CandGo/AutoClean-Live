// delay-processor.js — 延迟环+哔声(通用版回放路径: tab被静音,我们放的就是消音版)
// mute窗口以引擎16k域样本号下发 → 本域换算 rate/16000
const SR16 = 16000;
const DELAY_SEC = 1.2;
const CAP_SEC = 4;

class DelayProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.rate = sampleRate;
    this.cap = Math.floor(this.rate * CAP_SEC);
    const opt = (options && options.processorOptions) || {};
    this.delay = Math.floor(this.rate * (opt.delaySec || DELAY_SEC));
    this.bufL = new Float32Array(this.cap);
    this.bufR = new Float32Array(this.cap);
    this.write = 0;
    this.read = 0;
    this.mutes = [];
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'mute') {
        const k = this.rate / SR16;
        this.mutes.push({ s: e.data.start * k, e: e.data.end * k });
      }
    };
  }
  process(inputs, outputs) {
    const inp = inputs[0];
    const out = outputs[0];
    if (!inp || !inp[0]) return true;
    const inL = inp[0], inR = inp[1] || inp[0];
    const oL = out[0], oR = out[1] || out[0];
    for (let i = 0; i < inL.length; i++) {
      this.bufL[this.write % this.cap] = inL[i];
      this.bufR[this.write % this.cap] = inR[i];
      // Read after each write so delays need not be multiples of a render quantum.
      this.write++;
      if (this.write - this.read > this.delay) {
        let l = this.bufL[this.read % this.cap];
        let r = this.bufR[this.read % this.cap];
        // 消音窗: 双声道同窗哔声替换
        for (let m = 0; m < this.mutes.length; m++) {
          if (this.read >= this.mutes[m].s && this.read < this.mutes[m].e) {
            const b = 0.4 * Math.sin(2 * Math.PI * 1000 * (this.read / this.rate));
            l = b; r = b;
            break;
          }
        }
        oL[i] = l; oR[i] = r;
        this.read++;
      } else {
        oL[i] = 0; oR[i] = 0;
      }
    }
    this.mutes = this.mutes.filter(m => m.e > this.read);
    return true;
  }
}
registerProcessor('ac3-delay', DelayProcessor);
