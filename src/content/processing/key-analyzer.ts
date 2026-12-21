const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR_PROFILE = [6.47, -0.83, -0.75, -4.22, 4.73, 0.47, -2.6, 2.3, -2.36, -1.27, -2.25, 0.3];
const MINOR_PROFILE = [6.28, -0.49, 0.08, 2.12, -1.48, -1.91, -1.22, 3.2, 0.18, -3.98, -0.35, -2.44];
const MINOR_BIAS = 1.85;

const CAMELOT_MAJOR: Record<string, string> = {
  C: '8B',
  G: '9B',
  D: '10B',
  A: '11B',
  E: '12B',
  B: '1B',
  'F#': '2B',
  'C#': '3B',
  'G#': '4B',
  'D#': '5B',
  'A#': '6B',
  F: '7B',
};

const CAMELOT_MINOR: Record<string, string> = {
  C: '5A',
  G: '6A',
  D: '7A',
  A: '8A',
  E: '9A',
  B: '10A',
  'F#': '11A',
  'C#': '12A',
  'G#': '1A',
  'D#': '2A',
  'A#': '3A',
  F: '4A',
};

export interface KeyResult {
  key: string;
  confidence: number;
}

class FFT {
  private n: number;
  private cosTables: Float64Array[];
  private sinTables: Float64Array[];

  constructor(n: number) {
    if ((n & (n - 1)) !== 0) throw new Error(`FFT size must be power of 2, got ${n}`);
    this.n = n;

    this.cosTables = [];
    this.sinTables = [];
    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const cosTbl = new Float64Array(halfLen);
      const sinTbl = new Float64Array(halfLen);
      for (let j = 0; j < halfLen; j++) {
        const angle = (Math.PI * j) / halfLen;
        cosTbl[j] = Math.cos(angle);
        sinTbl[j] = -Math.sin(angle);
      }
      this.cosTables.push(cosTbl);
      this.sinTables.push(sinTbl);
    }
  }

  transform(re: Float32Array, im: Float32Array): void {
    const n = this.n;

    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; (j & bit) !== 0; bit >>= 1) {
        j ^= bit;
      }
      j ^= bit;
      if (i < j) {
        let tmp = re[i];
        re[i] = re[j];
        re[j] = tmp;
        tmp = im[i];
        im[i] = im[j];
        im[j] = tmp;
      }
    }

    for (let stage = 0, len = 2; len <= n; stage++, len <<= 1) {
      const halfLen = len >> 1;
      const cosTbl = this.cosTables[stage];
      const sinTbl = this.sinTables[stage];

      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < halfLen; j++) {
          const wr = cosTbl[j];
          const wi = sinTbl[j];
          const k = i + j;

          const tRe = wr * re[k + halfLen] - wi * im[k + halfLen];
          const tIm = wr * im[k + halfLen] + wi * re[k + halfLen];

          re[k + halfLen] = re[k] - tRe;
          im[k + halfLen] = im[k] - tIm;

          re[k] += tRe;
          im[k] += tIm;
        }
      }
    }
  }

  magnitudeSpectrum(re: Float32Array, im: Float32Array, mag: Float32Array): void {
    const halfN = this.n >> 1;
    for (let i = 0; i < halfN; i++) {
      mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    }
  }
}

const LOW_BAND_LIMIT_HZ = 800;
const RECHECK_THRESHOLD = 0.7;
const MIN_DETAIL_CONFIDENCE = 0.25;
const MAX_DETAIL_CONFIDENCE_DROP = 0.2;
const DETAIL_MAJOR = [6.6, -0.9, -0.87, -4.3, 4.83, 0.65, -2.45, 2.37, -2.42, -1.21, -2.35, 0.05];
const DETAIL_MINOR = [6.58, -0.63, -0.34, 1.71, -1.76, -1.58, -1.24, 3.23, -0.02, -3.79, -0.12, -2.07];

class Chromagram {
  private readonly fft: FFT;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly mag: Float32Array;
  private readonly window: Float32Array;
  private readonly notes: Float32Array;
  private readonly weights: Float32Array;
  private readonly stride: number;
  private readonly binHz: number;
  private readonly full = new Float64Array(12);
  private readonly low = new Float64Array(12);
  readonly frameSize: number;

  constructor(
    sampleRate: number,
    private readonly detailed = false,
  ) {
    const size = detailed ? 8192 : 4096;
    this.fft = new FFT(size * 2);
    this.re = new Float32Array(size * 2);
    this.im = new Float32Array(size * 2);
    this.mag = new Float32Array(size);
    this.window = new Float32Array(size);
    this.notes = new Float32Array(size);
    this.weights = new Float32Array(size);
    this.stride = Math.max(1, Math.round(sampleRate / 11025));
    this.frameSize = size * this.stride;
    this.binHz = sampleRate / this.stride / (2 * size);
    for (let i = 0; i < size; i++) {
      this.window[i] = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1))) / this.stride;
    }
  }

  accumulate(samples: Float32Array): boolean {
    const size = this.window.length;
    for (let i = 0, pos = 0; i < size; i++) {
      let sum = 0;
      for (let j = 0; j < this.stride; j++) sum += samples[pos++];
      this.re[i] = sum * this.window[i];
    }
    this.re.fill(0, size);
    this.im.fill(0);
    this.fft.transform(this.re, this.im);
    this.fft.magnitudeSpectrum(this.re, this.im, this.mag);

    const start = Math.ceil((this.detailed ? 30 : 37) / this.binHz);
    const end = Math.min(size - 1, Math.floor((this.detailed ? 2650 : 2500) / this.binHz));
    let lowMax = 0;
    let max = 0;
    let power = 0;
    for (let i = start; i < end; i++) {
      if (i * this.binHz < LOW_BAND_LIMIT_HZ) lowMax = Math.max(lowMax, this.mag[i]);
      max = Math.max(max, this.mag[i]);
      power += this.mag[i] * this.mag[i];
    }
    if (max < (this.detailed ? 0.2 : 0.1) || max * max < power * (this.detailed ? 0.008 : 0.012)) {
      return false;
    }

    const threshold = max * (this.detailed ? 0.02 : 0.025);
    let count = 0;
    let x = 0;
    let y = 0;
    let total = 0;
    for (let i = start; i < end; i++) {
      const peak = this.mag[i];
      if (peak < threshold || peak <= this.mag[i - 1] || peak < this.mag[i + 1]) continue;
      const left = Math.log(Math.max(1e-8, this.mag[i - 1] / peak));
      const right = Math.log(Math.max(1e-8, this.mag[i + 1] / peak));
      const bin = i + (0.5 * (left - right)) / (left + right);
      const note = 69 + 12 * Math.log2((bin * this.binHz) / 440);
      if (this.detailed) {
        if (bin * this.binHz < LOW_BAND_LIMIT_HZ && lowMax > 0 && peak >= lowMax * 0.025) {
          this.low[Math.round(note) % 12] += Math.pow(peak / lowMax, 0.75);
        }
        if (peak < max * 0.08) continue;
      }
      const weight = Math.pow(peak / max, 0.75);
      this.notes[count] = note;
      this.weights[count++] = weight;
      total += weight;
      if (!this.detailed && note >= 43) {
        x += weight * Math.cos(2 * Math.PI * note);
        y += weight * Math.sin(2 * Math.PI * note);
      }
    }

    const tuning = Math.hypot(x, y) > total * 0.15 ? Math.atan2(y, x) / (2 * Math.PI) : 0;
    for (let i = 0; i < count; i++) {
      const note = this.notes[i] - tuning;
      const pitch = Math.round(note);
      const focus = this.detailed ? 1 : Math.cos((note - pitch) * Math.PI);
      this.full[pitch % 12] += (this.weights[i] * focus * focus) / total;
    }
    return count > 0;
  }

  estimate(): KeyResult | null {
    const peak = Math.max(...this.full);
    if (this.full.filter((value) => value > peak * 0.025).length < 3) return null;
    const full = normalize(this.full);
    if (!this.detailed) return detectKey(full, MAJOR_PROFILE, MINOR_PROFILE, MINOR_BIAS);

    const low = normalize(this.low);
    const combined = low.map((value, i) => value + 0.75 * full[i]);
    return detectKey(combined, DETAIL_MAJOR, DETAIL_MINOR, 2.05);
  }

  reset(): void {
    this.full.fill(0);
    this.low.fill(0);
  }
}

function normalize(chroma: Float64Array): Float64Array {
  const values = chroma.map(Math.sqrt);
  const mean = values.reduce((sum, value) => sum + value, 0) / 12;
  const centered = values.map((value) => value - mean);
  const norm = Math.hypot(...centered);
  return norm <= mean * 0.15 ? new Float64Array(12) : centered.map((value) => value / norm);
}

function detectKey(
  centered: Float64Array,
  majorProfile: readonly number[],
  minorProfile: readonly number[],
  minorBias: number,
): KeyResult | null {
  const norm = Math.hypot(...centered);
  if (!norm) return null;

  let best = -Infinity;
  let key = '';
  let total = 0;
  for (const [root, note] of NOTES.entries()) {
    for (const profile of [majorProfile, minorProfile]) {
      const minor = profile === minorProfile;
      let score = minor ? minorBias : 0;
      for (let i = 0; i < 12; i++) {
        score += (centered[(root + i) % 12] * profile[i]) / norm;
      }
      total += Math.exp(score);
      if (score > best) {
        best = score;
        key = minor ? `${note}m (${CAMELOT_MINOR[note]})` : `${note} (${CAMELOT_MAJOR[note]})`;
      }
    }
  }
  return { key, confidence: Math.exp(best) / total };
}

function needsRecheck(result: KeyResult | null): boolean {
  return !result || result.confidence < RECHECK_THRESHOLD;
}

function refine(first: KeyResult | null, detail: KeyResult | null): KeyResult | null {
  if (!first) return detail;
  if (!detail || detail.confidence < Math.max(MIN_DETAIL_CONFIDENCE, first.confidence - MAX_DETAIL_CONFIDENCE_DROP)) {
    return first;
  }
  return detail;
}

export type KeyCallback = (result: KeyResult) => void;

export class KeyAnalyzer {
  private readonly detector: Chromagram;
  private readonly frame: Float32Array;
  private offset = 0;
  private frames = 0;
  private nextCheck = 6;
  private running = false;
  private callback: KeyCallback | null = null;
  private previousKey: string | null = null;
  private displayedKey: string | null = null;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;
  private finished = false;

  constructor(private readonly sampleRate: number) {
    this.detector = new Chromagram(sampleRate);
    this.frame = new Float32Array(this.detector.frameSize);
  }

  setCallback(cb: KeyCallback): void {
    this.callback = cb;
  }

  addChunk(samples: Float32Array): void {
    let pos = 0;
    while (pos < samples.length && !this.finished) {
      const count = Math.min(samples.length - pos, this.frame.length - this.offset);
      this.frame.set(samples.subarray(pos, pos + count), this.offset);
      this.offset += count;
      pos += count;
      if (this.offset < this.frame.length) return;
      const active = this.detector.accumulate(this.frame);
      this.offset = this.frame.length / 2;
      this.frame.copyWithin(0, this.offset);
      if (active) this.frames++;
      if (this.running && this.frames >= this.nextCheck) this.analyzeNow();
    }
  }

  analyzePreview(
    buffer: Pick<AudioBuffer, 'sampleRate' | 'duration' | 'length' | 'copyFromChannel'>,
  ): void {
    if (this.previewTimer !== null || this.finished || buffer.duration < 8) return;
    const pass = (detailed: boolean, first: KeyResult | null): void => {
      const detector = new Chromagram(buffer.sampleRate, detailed);
      const frame = new Float32Array(detector.frameSize);
      const count = Math.min(detailed ? 160 : 320, Math.floor(buffer.length / frame.length));
      let index = 0;
      let active = 0;
      const step = () => {
        const end = Math.min(index + (detailed ? 4 : 8), count);
        while (index < end) {
          const start = Math.floor(((index + 0.5) * buffer.length) / count - frame.length / 2);
          buffer.copyFromChannel(frame, 0, start);
          if (detector.accumulate(frame)) active++;
          index++;
        }
        if (index < count) {
          this.previewTimer = setTimeout(step, 0);
          return;
        }
        this.previewTimer = null;
        const estimate = active >= 8 ? detector.estimate() : null;
        if (!detailed && active >= 8 && needsRecheck(estimate)) {
          pass(true, estimate);
          return;
        }
        const result = detailed ? refine(first, estimate) : estimate;
        if (!result) return;
        this.finished = true;
        this.publish(result);
      };
      this.previewTimer = setTimeout(step, 0);
    };
    pass(false, null);
  }

  start(): void {
    this.running = true;
  }

  stop(): void {
    this.running = false;
    this.cancelPreview();
  }

  private cancelPreview(): void {
    if (this.previewTimer !== null) clearTimeout(this.previewTimer);
    this.previewTimer = null;
  }

  reset(): void {
    this.cancelPreview();
    this.offset = 0;
    this.frames = 0;
    this.nextCheck = 6;
    this.detector.reset();
    this.previousKey = null;
    this.displayedKey = null;
    this.finished = false;
  }

  analyzeNow(): void {
    if (this.finished || this.frames < this.nextCheck) return;
    const seconds = ((this.frames + 1) * this.frame.length) / (2 * this.sampleRate);
    this.nextCheck = this.frames + (seconds < 6 ? 4 : seconds < 20 ? 10 : 24);
    const result = this.detector.estimate();
    const stable = result && this.previousKey === result.key;
    this.previousKey = result?.key ?? null;
    if (!result || this.previewTimer !== null) return;

    if (!this.displayedKey) {
      if (seconds < 8 && (!stable || result.confidence < (seconds < 4 ? 0.52 : 0.42))) return;
    } else if (seconds < 120 && (!stable || result.confidence < 0.45)) {
      return;
    }
    if (seconds >= 120) this.finished = true;
    this.publish(result);
  }

  private publish(result: KeyResult): void {
    if (result.key === this.displayedKey) return;
    this.displayedKey = result.key;
    this.callback?.(result);
  }

  destroy(): void {
    this.stop();
    this.finished = true;
    this.callback = null;
  }
}
