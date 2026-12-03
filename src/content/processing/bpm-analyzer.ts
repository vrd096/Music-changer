import { RealTimeBpmAnalyzer } from 'realtime-bpm-analyzer';
import type { BpmCandidates } from 'realtime-bpm-analyzer';
import { BeatTracker } from './beat-tracker';

const LOWPASS_FREQUENCY_HZ = 200;
const LOWPASS_Q_DB = 1;

export interface BpmResult {
  bpm: number;
  confidence: number;
}

export type BpmCallback = (result: BpmResult) => void;

export class BpmAnalyzer {
  private analyzer: RealTimeBpmAnalyzer;
  private sampleRate: number;

  private buffer: Float32Array;
  private readonly BUFFER_SIZE = 4096;
  private bufferOffset = 0;

  private analysisChain: Promise<void> = Promise.resolve();

  private callback: BpmCallback | null = null;

  private readonly WINDOW_SIZE = 50;
  private readonly MIN_VALUES_FOR_SHOW = 35;
  private readonly MIN_ANALYZED_SECONDS = 45;
  private readonly MAX_STDDEV: number;
  private readonly TRACKER_CHECKPOINTS = [20, 25, 30, 38, 46, 55, 65, 80, 100];

  private analyzedSamples = 0;

  private readonly lpB0: number;
  private readonly lpB1: number;
  private readonly lpB2: number;
  private readonly lpA1: number;
  private readonly lpA2: number;
  private lpX1 = 0;
  private lpX2 = 0;
  private lpY1 = 0;
  private lpY2 = 0;

  private valueWindow: number[] = [];
  private displayedBpm: number | null = null;

  private readonly tracker: BeatTracker;
  private trackerCheckpointIndex = 0;
  private lastTrackerAlign = 0;
  private lastLibraryPick: number | null = null;

  private addChunkCount = 0;
  private analyzeChunkCount = 0;

  constructor(sampleRate: number, maxStddev?: number) {
    this.sampleRate = sampleRate;
    this.MAX_STDDEV = maxStddev ?? 1.5;
    this.buffer = new Float32Array(this.BUFFER_SIZE);

    const w0 = (2 * Math.PI * LOWPASS_FREQUENCY_HZ) / sampleRate;
    const cosW0 = Math.cos(w0);
    const resonance = Math.pow(10, LOWPASS_Q_DB / 20);
    const alpha = Math.sin(w0) / (2 * resonance);
    const a0 = 1 + alpha;
    this.lpB0 = (1 - cosW0) / 2 / a0;
    this.lpB1 = (1 - cosW0) / a0;
    this.lpB2 = this.lpB0;
    this.lpA1 = (-2 * cosW0) / a0;
    this.lpA2 = (1 - alpha) / a0;

    console.log(
      '[BpmAnalyzer] constructor: sampleRate=' +
        sampleRate +
        ', BUFFER_SIZE=' +
        this.BUFFER_SIZE +
        ', lowpass=' +
        LOWPASS_FREQUENCY_HZ +
        'Hz',
    );

    this.tracker = new BeatTracker(sampleRate);
    this.analyzer = new RealTimeBpmAnalyzer({
      continuousAnalysis: true,
      stabilizationTime: 60000,
      muteTimeInIndexes: 5000,
      debug: false,
    });
    console.log('[BpmAnalyzer] RealTimeBpmAnalyzer created');
  }

  setCallback(cb: BpmCallback): void {
    this.callback = cb;
  }

  addChunk(samples: Float32Array): void {
    this.addChunkCount++;
    if (this.addChunkCount <= 3 || this.addChunkCount % 50 === 0) {
      console.log(
        '[BpmAnalyzer] addChunk #' + this.addChunkCount,
        'len=' + samples.length + ' bufOffset=' + this.bufferOffset,
      );
    }
    this.tracker.push(samples);
    const filtered = this.applyLowpass(samples);
    let offset = 0;
    while (offset < filtered.length) {
      const remaining = this.BUFFER_SIZE - this.bufferOffset;
      const toCopy = Math.min(remaining, filtered.length - offset);
      this.buffer.set(filtered.subarray(offset, offset + toCopy), this.bufferOffset);
      this.bufferOffset += toCopy;
      offset += toCopy;

      if (this.bufferOffset >= this.BUFFER_SIZE) {
        const data = new Float32Array(this.buffer);
        this.bufferOffset = 0;
        this.analysisChain = this.analysisChain.then(() => this.analyzeChunk(data));
      }
    }
  }

  start(): void {
    // nothing to do
  }

  stop(): void {
    // nothing to do
  }

  reset(): void {
    this.analyzer.reset();
    this.tracker.reset();
    this.trackerCheckpointIndex = 0;
    this.lastTrackerAlign = 0;
    this.lastLibraryPick = null;
    this.buffer.fill(0);
    this.bufferOffset = 0;
    this.displayedBpm = null;
    this.valueWindow = [];
    this.analysisChain = Promise.resolve();
    this.analyzedSamples = 0;
    this.resetLowpassState();
  }

  resetSoft(): void {
    this.analyzer.reset();
    this.tracker.reset();
    this.trackerCheckpointIndex = 0;
    this.lastTrackerAlign = 0;
    this.lastLibraryPick = null;
    this.buffer.fill(0);
    this.bufferOffset = 0;
    this.valueWindow = [];
    this.analysisChain = Promise.resolve();
    this.analyzedSamples = 0;
    this.resetLowpassState();
  }

  private resetLowpassState(): void {
    this.lpX1 = 0;
    this.lpX2 = 0;
    this.lpY1 = 0;
    this.lpY2 = 0;
  }

  private applyLowpass(samples: Float32Array): Float32Array {
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const y =
        this.lpB0 * x +
        this.lpB1 * this.lpX1 +
        this.lpB2 * this.lpX2 -
        this.lpA1 * this.lpY1 -
        this.lpA2 * this.lpY2;
      this.lpX2 = this.lpX1;
      this.lpX1 = x;
      this.lpY2 = this.lpY1;
      this.lpY1 = y;
      out[i] = y;
    }
    return out;
  }

  isLocked(): boolean {
    return this.displayedBpm !== null;
  }

  destroy(): void {
    this.callback = null;
    this.reset();
  }

  private async analyzeChunk(data: Float32Array): Promise<void> {
    this.analyzeChunkCount++;
    this.analyzedSamples += data.length;
    this.emitTrackedBpm();
    if (this.analyzeChunkCount <= 3 || this.analyzeChunkCount % 20 === 0) {
      console.log(
        '[BpmAnalyzer] analyzeChunk #' + this.analyzeChunkCount + ' sampleRate=' + this.sampleRate,
      );
    }
    try {
      await this.analyzer.analyzeChunk({
        audioSampleRate: this.sampleRate,
        channelData: data,
        bufferSize: this.BUFFER_SIZE,
        postMessage: (msg) => {
          if (msg.type === 'bpm' || msg.type === 'bpmStable') {
            const c = msg.data?.bpm;
            if (c && c.length > 0) {
              const top3 = c
                .slice(0, 5)
                .map((v: any) => `${v.tempo}(${v.count})`)
                .join(', ');
              console.log('[BpmAnalyzer] candidates: ' + top3);
            }
            this.handleResult(msg.data);
          }
        },
      });
    } catch (err) {
      console.warn('[BpmAnalyzer] analyzeChunk error:', err);
    }
  }

  private pickBestBpm(candidates: BpmCandidates): number | null {
    if (!candidates.bpm || candidates.bpm.length === 0) return null;

    const valid = candidates.bpm.filter(
      (c) => c.tempo >= 60 && c.tempo <= 200 && (c.count ?? 0) >= 1,
    );

    if (valid.length === 0) return null;

    const top = valid[0];
    const topCount = top.count ?? 0;

    const scored: Array<{ tempo: number; count: number; score: number }> = [];

    for (let i = 0; i < valid.length; i++) {
      const cand = valid[i];
      const candCount = cand.count ?? 0;
      if (candCount < topCount * 0.2) break;

      let score = candCount;

      if (cand.tempo >= 120 && cand.tempo <= 150) score *= 1.4;
      else if (cand.tempo >= 110 && cand.tempo <= 160) score *= 1.2;
      else if (cand.tempo >= 100 && cand.tempo <= 170) score *= 1.1;

      for (let j = 0; j < valid.length; j++) {
        if (i === j) continue;
        const other = valid[j];
        const otherCount = other.count ?? 0;
        const ratio = cand.tempo / other.tempo;

        if (ratio > 1.85 && ratio < 2.15) {
          if (cand.tempo > other.tempo) {
            score *= 1.6;
          } else {
            score *= 0.4;
          }
        }

        if (ratio > 1.4 && ratio < 1.6) {
          score *= 1.2;
        }

        if (ratio > 0.48 && ratio < 0.53) {
          if (cand.tempo > other.tempo) {
            score *= 1.6;
          } else {
            score *= 0.4;
          }
        }
      }

      scored.push({ tempo: cand.tempo, count: candCount, score });
    }

    if (scored.length === 0) return top.tempo;

    scored.sort((a, b) => b.score - a.score);
    return scored[0].tempo;
  }

  private emitTrackedBpm(): void {
    const seconds = this.tracker.analyzedSeconds;
    while (
      this.trackerCheckpointIndex < this.TRACKER_CHECKPOINTS.length &&
      seconds >= this.TRACKER_CHECKPOINTS[this.trackerCheckpointIndex]
    ) {
      this.trackerCheckpointIndex++;
      const estimate = this.tracker.estimate();
      if (!estimate) continue;
      const fused = this.fuseWithLibrary(estimate.bpm);
      const changed = this.displayedBpm === null || Math.abs(fused - this.displayedBpm) >= 2;
      const improved = estimate.align > this.lastTrackerAlign * 1.08;
      const lateRefine = seconds >= 30;
      if (!changed || (this.displayedBpm !== null && !improved && !lateRefine)) {
        if (estimate.align > this.lastTrackerAlign) this.lastTrackerAlign = estimate.align;
        continue;
      }
      this.lastTrackerAlign = estimate.align;
      this.displayedBpm = fused;
      console.log(
        '[BpmAnalyzer] BPM ' +
          fused +
          ' (tracker=' +
          estimate.bpm +
          ') align=' +
          estimate.align.toFixed(3) +
          ' at ' +
          seconds.toFixed(1) +
          's',
      );
      this.callback?.({ bpm: fused, confidence: 1 });
    }
  }

  private fuseWithLibrary(trackerBpm: number): number {
    const libraryBpm = this.lastLibraryPick;
    if (libraryBpm === null) return trackerBpm;
    if (Math.abs(libraryBpm - trackerBpm) <= 2) return trackerBpm;
    const ratio = libraryBpm / trackerBpm;
    if (ratio >= 1.15 && ratio <= 1.45) return libraryBpm;
    return trackerBpm;
  }

  private handleResult(candidates: BpmCandidates): void {
    console.log(
      '[BpmAnalyzer] handleResult called, displayedBpm=' +
        this.displayedBpm +
        ' windowLen=' +
        this.valueWindow.length +
        ' candidates=' +
        (candidates.bpm ? candidates.bpm.length : 0),
    );

    const rawBpm = this.pickBestBpm(candidates);
    if (rawBpm !== null) this.lastLibraryPick = rawBpm;
    console.log('[BpmAnalyzer] pickBestBpm returned:', rawBpm);
    if (this.displayedBpm !== null) return;
    if (rawBpm === null) return;

    this.valueWindow.push(rawBpm);
    if (this.valueWindow.length > this.WINDOW_SIZE) {
      this.valueWindow.shift();
    }

    const analyzedSeconds = this.analyzedSamples / this.sampleRate;

    console.log(
      '[BpmAnalyzer] window=' +
        this.valueWindow.length +
        '/' +
        this.MIN_VALUES_FOR_SHOW +
        ' raw=' +
        rawBpm +
        ' analyzed=' +
        analyzedSeconds.toFixed(1) +
        's',
    );

    if (this.valueWindow.length < this.MIN_VALUES_FOR_SHOW) return;
    if (analyzedSeconds < this.MIN_ANALYZED_SECONDS) return;

    const sorted = [...this.valueWindow].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const mean = sorted.reduce((s, v) => s + v, 0) / sorted.length;
    const variance = sorted.reduce((s, v) => s + (v - mean) ** 2, 0) / sorted.length;
    const stddev = Math.sqrt(variance);

    console.log(
      '[BpmAnalyzer] median=' +
        median +
        ' stddev=' +
        stddev.toFixed(2) +
        ' threshold=' +
        this.MAX_STDDEV,
    );

    if (stddev >= this.MAX_STDDEV) return;

    this.displayedBpm = Math.round(median * 10) / 10;

    console.log('[BpmAnalyzer] LOCKED at ' + this.displayedBpm + ' BPM, calling callback');

    this.callback?.({
      bpm: this.displayedBpm,
      confidence: 1,
    });
  }
}
