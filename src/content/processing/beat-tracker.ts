const HOP = 256;
const FRAME = 1024;
const BPM_MIN = 90;
const BPM_MAX = 180;
const TIGHTNESS = 100;
const MAX_ONSET_SECONDS = 120;
const TEMPO_CANDIDATES = 5;
const GRID_BEATS = 8;

export interface GridEstimate {
  bpm: number;
  strength: number;
  margin: number;
}

function interpolate(values: Float32Array, position: number): number {
  const i = Math.round(position);
  const d = position - i;
  const left = values[i - 1];
  const right = values[i + 1];
  return values[i] + 0.5 * d * (right - left + d * (right + left - 2 * values[i]));
}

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
  private readonly lagProducts: Float64Array;
  private correlatedFrames = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.rate = sampleRate / HOP;
    this.maxFrames = Math.round(this.rate * MAX_ONSET_SECONDS);
    this.lagProducts = new Float64Array(Math.ceil((60 * this.rate * GRID_BEATS) / BPM_MIN) + 2);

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
    this.correlatedFrames = 0;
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
      this.correlatedFrames = 0;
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

  private rectifiedOnset(minSeconds: number): Float32Array | null {
    const len = this.onset.length;
    if (len < this.rate * minSeconds) return null;
    const mw = Math.max(1, Math.round(this.rate));
    const out = new Float32Array(len);
    let acc = 0;
    for (let i = 0; i < len; i++) {
      const v = this.onset[i];
      acc += v;
      if (i >= mw) acc -= this.onset[i - mw];
      out[i] = Math.max(0, v - acc / Math.min(mw, i + 1));
    }
    return out;
  }

  private autocorrelation(onset: Float32Array): Float32Array | null {
    const len = onset.length;
    const products = this.lagProducts;
    if (this.correlatedFrames === 0) products.fill(0);
    for (let i = this.correlatedFrames; i < len; i++) {
      const value = onset[i];
      if (value === 0) continue;
      const limit = Math.min(i + 1, products.length);
      for (let lag = 0; lag < limit; lag++) products[lag] += value * onset[i - lag];
    }
    this.correlatedFrames = len;

    let sum = 0;
    for (let i = 0; i < len; i++) sum += onset[i];
    const mean = sum / len;
    const energy = products[0] - mean * sum;
    if (energy <= 1e-9) return null;

    const ac = new Float32Array(products.length);
    let pairSum = 2 * sum;
    for (let lag = 1; lag < ac.length && lag < len; lag++) {
      pairSum -= onset[lag - 1] + onset[len - lag];
      const covariance = products[lag] - mean * pairSum + (len - lag) * mean * mean;
      ac[lag] = covariance / energy;
    }
    return ac;
  }

  estimateGrid(): GridEstimate | null {
    const onset = this.rectifiedOnset(4);
    if (!onset) return null;
    const frames = 60 * this.rate * GRID_BEATS;
    const minLag = Math.floor(frames / BPM_MAX);
    const maxLag = Math.ceil(frames / BPM_MIN);
    const ac = this.autocorrelation(onset);
    if (!ac) return null;
    const scores = new Float32Array(maxLag + 2);
    let best = minLag;
    for (let lag = minLag; lag <= maxLag; lag++) {
      const period = lag / GRID_BEATS;
      scores[lag] =
        0.25 * interpolate(ac, period / 2) +
        0.75 * interpolate(ac, period) +
        interpolate(ac, 2 * period) +
        1.25 * interpolate(ac, 4 * period) +
        1.5 * ac[lag];
      if (scores[lag] > scores[best]) best = lag;
    }

    let runnerUp = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (Math.abs(lag - best) > best * 0.03) runnerUp = Math.max(runnerUp, scores[lag]);
    }
    const strength = scores[best];
    const margin = strength - runnerUp;
    if (strength < 0.3 || margin < 0.03) return null;
    const barSupport = interpolate(ac, best / 2) + ac[best];
    if (this.analyzedSeconds < 8 && barSupport < 0.15) return null;

    const fasterLag = Math.round((2 * best) / 3);
    if (fasterLag >= minLag && this.analyzedSeconds < 20) {
      const subdivision = interpolate(ac, best / (3 * GRID_BEATS));
      const fasterScore = Math.max(scores[fasterLag - 1], scores[fasterLag], scores[fasterLag + 1]);
      if (fasterScore >= strength * 0.65 || (strength < 0.6 && subdivision >= 0.12)) {
        return null;
      }
    }

    const left = scores[best - 1];
    const right = scores[best + 1];
    const curvature = 2 * strength - left - right;
    const offset = curvature > 0 ? (right - left) / (2 * curvature) : 0;
    const bpm = Math.max(BPM_MIN, Math.min(BPM_MAX, frames / (best + offset)));
    const period = (best + offset) / GRID_BEATS;
    if (
      Math.round(bpm / 2) === BPM_MIN &&
      interpolate(ac, period) < 0.1 &&
      interpolate(ac, 2 * period) > 0.5
    ) {
      return { bpm: BPM_MIN, strength, margin };
    }
    return { bpm: Math.round(bpm * 10) / 10, strength, margin };
  }

  private tempoPeaks(ac: Float32Array): Array<{ bpm: number; ac: number }> {
    const minLag = Math.floor((60 * this.rate) / BPM_MAX);
    const maxLag = Math.ceil((60 * this.rate) / BPM_MIN);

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
    const penalties = new Float64Array(hi + 1);
    for (let lag = lo; lag <= hi; lag++) {
      const deviation = Math.log(lag / tau);
      penalties[lag] = TIGHTNESS * deviation * deviation;
    }
    for (let i = 1; i < n; i++) {
      let best = -Infinity;
      let bestJ = -1;
      for (let j = i - lo; j >= i - hi && j >= 0; j--) {
        const v = score[j] - penalties[i - j];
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
    const onset = this.rectifiedOnset(8);
    if (!onset) return null;
    const ac = this.autocorrelation(onset);
    if (!ac) return null;
    const peaks = this.tempoPeaks(ac);
    if (peaks.length === 0) return null;
    let max = 0;
    for (const value of onset) max = Math.max(max, value);
    for (let i = 0; i < onset.length; i++) onset[i] /= max;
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
