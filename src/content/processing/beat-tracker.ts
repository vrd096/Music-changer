const HOP = 256;
const FRAME = 1024;
const BPM_MIN = 90;
const BPM_MAX = 180;
const TIGHTNESS = 100;
const MAX_ONSET_SECONDS = 120;
const TEMPO_CANDIDATES = 5;

export interface BeatEstimate {
  bpm: number;
  align: number;
}

export class BeatTracker {
  private readonly sampleRate: number;
  private readonly rate: number;
  private readonly maxFrames: number;

  private readonly frame = new Float32Array(FRAME);
  private frameFill = 0;

  private readonly window: Float32Array;
  private readonly cosT: Float32Array;
  private readonly sinT: Float32Array;
  private readonly rev: Uint32Array;
  private readonly real = new Float32Array(FRAME);
  private readonly imag = new Float32Array(FRAME);
  private readonly prevMag = new Float32Array(FRAME / 2);

  private onset: number[] = [];

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.rate = sampleRate / HOP;
    this.maxFrames = Math.round(this.rate * MAX_ONSET_SECONDS);

    this.window = new Float32Array(FRAME);
    for (let i = 0; i < FRAME; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
    }

    const half = FRAME / 2;
    this.cosT = new Float32Array(half);
    this.sinT = new Float32Array(half);
    for (let k = 0; k < half; k++) {
      this.cosT[k] = Math.cos((-2 * Math.PI * k) / FRAME);
      this.sinT[k] = Math.sin((-2 * Math.PI * k) / FRAME);
    }

    const bits = Math.round(Math.log2(FRAME));
    this.rev = new Uint32Array(FRAME);
    for (let i = 0; i < FRAME; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) {
        if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      }
      this.rev[i] = r;
    }
  }

  get analyzedSeconds(): number {
    return this.onset.length / this.rate;
  }

  reset(): void {
    this.frame.fill(0);
    this.frameFill = 0;
    this.prevMag.fill(0);
    this.onset = [];
  }

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.frame[this.frameFill++] = samples[i];
      if (this.frameFill === FRAME) {
        this.processFrame();
        this.frame.copyWithin(0, HOP);
        this.frameFill = FRAME - HOP;
      }
    }
  }

  private processFrame(): void {
    for (let i = 0; i < FRAME; i++) {
      this.real[i] = this.frame[i] * this.window[i];
      this.imag[i] = 0;
    }
    this.fft();
    let flux = 0;
    for (let k = 1; k < FRAME / 2; k++) {
      const mag = Math.sqrt(this.real[k] * this.real[k] + this.imag[k] * this.imag[k]);
      const d = mag - this.prevMag[k];
      if (d > 0) flux += d;
      this.prevMag[k] = mag;
    }
    this.onset.push(flux);
    if (this.onset.length > this.maxFrames) {
      this.onset.splice(0, this.onset.length - this.maxFrames);
    }
  }

  private fft(): void {
    const re = this.real;
    const im = this.imag;
    for (let i = 0; i < FRAME; i++) {
      const j = this.rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    for (let len = 2; len <= FRAME; len <<= 1) {
      const step = FRAME / len;
      const halfLen = len / 2;
      for (let i = 0; i < FRAME; i += len) {
        for (let k = 0; k < halfLen; k++) {
          const wr = this.cosT[k * step];
          const wi = this.sinT[k * step];
          const a = i + k;
          const b = a + halfLen;
          const vr = re[b] * wr - im[b] * wi;
          const vi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - vr;
          im[b] = im[a] - vi;
          re[a] += vr;
          im[a] += vi;
        }
      }
    }
  }

  private normalizedOnset(): Float32Array | null {
    const len = this.onset.length;
    if (len < this.rate * 8) return null;
    const mw = Math.max(1, Math.round(this.rate));
    const out = new Float32Array(len);
    let acc = 0;
    for (let i = 0; i < len; i++) {
      const v = this.onset[i];
      acc += v;
      if (i >= mw) acc -= this.onset[i - mw];
      out[i] = Math.max(0, v - acc / Math.min(mw, i + 1));
    }
    let mx = 0;
    for (let i = 0; i < len; i++) if (out[i] > mx) mx = out[i];
    if (mx <= 1e-9) return null;
    for (let i = 0; i < len; i++) out[i] /= mx;
    return out;
  }

  private tempoPeaks(onset: Float32Array): Array<{ bpm: number; ac: number }> {
    const len = onset.length;
    let mean = 0;
    for (let i = 0; i < len; i++) mean += onset[i];
    mean /= len;
    const x = new Float32Array(len);
    let energy = 0;
    for (let i = 0; i < len; i++) {
      x[i] = onset[i] - mean;
      energy += x[i] * x[i];
    }
    if (energy <= 1e-9) return [];

    const minLag = Math.floor((60 * this.rate) / BPM_MAX);
    const maxLag = Math.ceil((60 * this.rate) / BPM_MIN);
    const ac = new Float32Array(maxLag + 2);
    for (let lag = 1; lag <= maxLag + 1; lag++) {
      let c = 0;
      const top = len - lag;
      for (let i = 0; i < top; i++) c += x[i] * x[i + lag];
      ac[lag] = c / energy;
    }

    const peaks: Array<{ bpm: number; ac: number }> = [];
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (ac[lag] <= ac[lag - 1] || ac[lag] < ac[lag + 1]) continue;
      const s0 = ac[lag - 1];
      const s1 = ac[lag];
      const s2 = ac[lag + 1];
      const den = s0 - 2 * s1 + s2;
      const delta = Math.abs(den) > 1e-9 ? (0.5 * (s0 - s2)) / den : 0;
      const bpm = (60 * this.rate) / (lag + delta);
      if (bpm < BPM_MIN || bpm > BPM_MAX) continue;
      peaks.push({ bpm, ac: s1 });
    }
    peaks.sort((a, b) => b.ac - a.ac);

    const picked: Array<{ bpm: number; ac: number }> = [];
    for (const p of peaks) {
      if (picked.some((q) => Math.abs(q.bpm - p.bpm) / p.bpm < 0.03)) continue;
      picked.push(p);
      if (picked.length >= TEMPO_CANDIDATES) break;
    }
    return picked;
  }

  private trackBeats(onset: Float32Array, tempoBpm: number): { bpm: number; align: number } | null {
    const tau = (60 * this.rate) / tempoBpm;
    const n = onset.length;
    const score = new Float32Array(n);
    const back = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) score[i] = onset[i];
    const lo = Math.max(1, Math.floor(tau * 0.5));
    const hi = Math.max(2, Math.ceil(tau * 2));
    for (let i = 1; i < n; i++) {
      let best = -Infinity;
      let bestJ = -1;
      for (let j = i - lo; j >= i - hi && j >= 0; j--) {
        const ratio = (i - j) / tau;
        const pen = TIGHTNESS * Math.log(ratio) * Math.log(ratio);
        const v = score[j] - pen;
        if (v > best) {
          best = v;
          bestJ = j;
        }
      }
      if (bestJ >= 0) {
        score[i] = onset[i] + best;
        back[i] = bestJ;
      }
    }
    let end = -1;
    let bestScore = -Infinity;
    for (let i = Math.max(0, n - Math.ceil(tau)); i < n; i++) {
      if (score[i] > bestScore) {
        bestScore = score[i];
        end = i;
      }
    }
    if (end < 0) return null;

    const beats: number[] = [];
    let cur = end;
    while (cur >= 0) {
      beats.push(cur);
      cur = back[cur];
    }
    if (beats.length < 4) return null;
    beats.reverse();

    let sum = 0;
    for (const b of beats) sum += onset[b];
    const align = sum / beats.length;

    const count = beats.length;
    let sumX = 0;
    let sumY = 0;
    let sumXx = 0;
    let sumXy = 0;
    for (let i = 0; i < count; i++) {
      sumX += i;
      sumY += beats[i];
      sumXx += i * i;
      sumXy += i * beats[i];
    }
    const denom = count * sumXx - sumX * sumX;
    if (denom === 0) return null;
    const slope = (count * sumXy - sumX * sumY) / denom;
    if (slope <= 0) return null;
    return { bpm: (60 * this.rate) / slope, align };
  }

  estimate(): BeatEstimate | null {
    const onset = this.normalizedOnset();
    if (!onset) return null;
    const peaks = this.tempoPeaks(onset);
    if (peaks.length === 0) return null;
    let best: BeatEstimate | null = null;
    for (const p of peaks) {
      const tracked = this.trackBeats(onset, p.bpm);
      if (!tracked) continue;
      if (!best || tracked.align > best.align) {
        best = { bpm: Math.round(tracked.bpm * 10) / 10, align: tracked.align };
      }
    }
    return best;
  }
}
