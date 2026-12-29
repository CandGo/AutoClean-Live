// fbank.js — 80维fbank特征(与kaldi-native-fbank/sherpa位级一致版)
//
// 验证链: 本实现 ≡ knf-python(官方) ≡ sherpa-onnx流 (mean diff 0.000000)
// 关键规格(2026-10-30对拍定案):
//   - mel矩阵: slaney尺度+slaney归一化(mel-bank.js, 80x257) — 经典kaldi公式是错的!
//   - 帧: 25ms窗/10ms步进, snip_edges=false → 帧t起始于样本 t*160-120(中心对齐)
//   - 每帧: 去均值 → kaldi式预加重0.97(帧内, y[0]=(1-c)x[0]) → povey窗^0.85 → 功率谱(不除N) → mel → log(下限FLT_EPSILON)
const SR = 16000;
const FRAME_LEN = 400, HOP = 160, NFFT = 512;
const EPS = 1.1920928955078125e-07;   // float32 FLT_EPSILON(log≈-15.94)
const FRAME_OFFSET = (HOP - FRAME_LEN) / 2;   // = -120: snip_edges=false, 帧t起始=t*160-120(中心对齐)

// povey窗(预计算)
const povey = new Float64Array(FRAME_LEN);
for (let i = 0; i < FRAME_LEN; i++) povey[i] = Math.pow(0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FRAME_LEN - 1)), 0.85);

// DFT表(实数输入, 只需0..256频点; O(N²)但每帧仅~0.2ms)
const NK = NFFT / 2 + 1;
const cosTab = new Float64Array(NK * FRAME_LEN);
const sinTab = new Float64Array(NK * FRAME_LEN);
for (let k = 0; k < NK; k++) {
  for (let n = 0; n < FRAME_LEN; n++) {
    const a = -2 * Math.PI * k * n / NFFT;
    cosTab[k * FRAME_LEN + n] = Math.cos(a);
    sinTab[k * FRAME_LEN + n] = Math.sin(a);
  }
}

// 功率谱: |DFT|², 不做归一化(knf同款)
function powerSpectrum(fr, out) {
  for (let k = 0; k < NK; k++) {
    let re = 0, im = 0;
    const ck = k * FRAME_LEN;
    for (let n = 0; n < FRAME_LEN; n++) {
      re += fr[n] * cosTab[ck + n];
      im += fr[n] * sinTab[ck + n];
    }
    out[k] = re * re + im * im;
  }
}

const powBuf = new Float64Array(NK);
const frameBuf = new Float32Array(FRAME_LEN);

class FbankExtractor {
  constructor() {
    this.buf = new Float32Array(0);
    this.base = 0;    // buf[0]对应的绝对样本号
    this.t = 0;       // 下一帧序号(绝对)
  }

  /** 接受16kHz mono float32块, 返回新产出的fbank帧数组(每项Float32Array(80)) */
  feed(chunk) {
    const nb = new Float32Array(this.buf.length + chunk.length);
    nb.set(this.buf); nb.set(chunk, this.buf.length);
    this.buf = nb;
    const frames = [];
    // 帧t: 绝对起始 = t*160-120; 需要起始+400 ≤ 缓冲末尾; 负索引钳到样本0(流起始, kaldi clamp)
    for (;;) {
      const st = this.t * HOP + FRAME_OFFSET;
      const end = st + FRAME_LEN;
      const avail = this.base + this.buf.length;
      if (end > avail) break;
      // 取帧(负索引→样本0)
      for (let i = 0; i < FRAME_LEN; i++) {
        const ai = st + i;
        frameBuf[i] = ai < 0 ? this.buf[0] : this.buf[ai - this.base];
      }
      // 去均值
      let mean = 0;
      for (let i = 0; i < FRAME_LEN; i++) mean += frameBuf[i];
      mean /= FRAME_LEN;
      for (let i = 0; i < FRAME_LEN; i++) frameBuf[i] -= mean;
      // kaldi预加重(帧内, 从尾往头避免覆盖)
      for (let i = FRAME_LEN - 1; i > 0; i--) frameBuf[i] -= 0.97 * frameBuf[i - 1];
      frameBuf[0] -= 0.97 * frameBuf[0];
      // 窗
      for (let i = 0; i < FRAME_LEN; i++) frameBuf[i] *= povey[i];
      // 谱→mel→log
      powerSpectrum(frameBuf, powBuf);
      const fb = new Float32Array(80);
      for (let m = 0; m < 80; m++) {
        let s = 0;
        const off = m * NK;
        for (let k = 0; k < NK; k++) s += powBuf[k] * MEL[off + k];
        fb[m] = Math.log(Math.max(s, EPS));
      }
      frames.push(fb);
      this.t++;
    }
    // 回收: 下一帧起始之前的样本不再需要
    const nextSt = this.t * HOP + FRAME_OFFSET;
    const keep = Math.max(0, nextSt - this.base);
    if (keep > 0) {
      this.buf = this.buf.slice(keep);
      this.base += keep;
    }
    return frames;
  }

  reset() {
    this.buf = new Float32Array(0);
    this.base = 0;
    this.t = 0;
  }
}
