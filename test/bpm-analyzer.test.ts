import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BpmAnalyzer } from '../src/content/processing/bpm-analyzer';

vi.mock('realtime-bpm-analyzer', () => ({
  RealTimeBpmAnalyzer: class {
    analyzeChunk(): Promise<void> {
      return Promise.resolve();
    }
    reset(): void {}
  },
}));

function rhythm(bpm: number, rate: number, seconds: number, pattern: readonly number[]) {
  const samples = new Float32Array(seconds * rate);
  const period = (60 * rate) / bpm;
  for (let bar = 0; bar < samples.length; bar += 4 * period) {
    for (const beat of pattern) {
      const start = Math.round(bar + beat * period);
      for (let i = 0; i < rate * 0.02 && start + i < samples.length; i++) {
        samples[start + i] = Math.sin((2 * Math.PI * 200 * i) / rate) * Math.exp((-200 * i) / rate);
      }
    }
  }
  return samples;
}

function preview(bpm: number) {
  const sampleRate = 44100;
  const duration = 36;
  const samples = rhythm(bpm, sampleRate, duration, [0, 1, 2, 3]);
  samples.fill(0, 0, 12 * sampleRate);
  return {
    duration,
    sampleRate,
    length: samples.length,
    copyFromChannel(target: Float32Array, channel: number, start = 0) {
      expect(channel).toBe(0);
      target.set(samples.subarray(start, start + target.length));
    },
  };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('BpmAnalyzer', () => {
  it.each([44100, 48000])('keeps the first breakbeat estimate near 160 BPM at %i Hz', (rate) => {
    const analyzer = new BpmAnalyzer(rate);
    const values: number[] = [];
    analyzer.setCallback(({ bpm }) => values.push(bpm));
    const samples = rhythm(160, rate, 10, [0, 1, 1.75, 2.5, 3, 3.5]);
    for (let i = 0; i < samples.length; i += 512) {
      analyzer.addChunk(samples.subarray(i, i + 512));
    }
    expect(values).toHaveLength(1);
    expect(Math.abs(values[0] - 160)).toBeLessThan(0.5);
    analyzer.destroy();
  });

  it('can show a genuine 107 BPM after reset', () => {
    const analyzer = new BpmAnalyzer(44100);
    const values: number[] = [];
    analyzer.setCallback(({ bpm }) => values.push(bpm));
    analyzer.addChunk(rhythm(174, 44100, 6, [0, 1, 2, 3]));
    analyzer.reset();
    analyzer.addChunk(new Float32Array(2 * 44100));
    expect(analyzer.isLocked()).toBe(false);
    analyzer.addChunk(rhythm(107, 44100, 7, [0, 1, 2, 3]));
    expect(values.map(Math.round)).toEqual([174, 107]);
    analyzer.destroy();
  });

  it('refines an early estimate when a stronger rhythm takes over', () => {
    const analyzer = new BpmAnalyzer(44100);
    const values: number[] = [];
    analyzer.setCallback(({ bpm }) => values.push(bpm));
    analyzer.addChunk(rhythm(120, 44100, 6, [0, 1, 2, 3]));
    analyzer.addChunk(rhythm(160, 44100, 20, [0, 1, 2, 3]));
    expect(values.map(Math.round)).toEqual([120, 160]);
    analyzer.destroy();
  });

  it('uses the decoded preview beyond the intro and cancels work on track change', () => {
    vi.useFakeTimers();
    const analyzer = new BpmAnalyzer(44100);
    const values: number[] = [];
    analyzer.setCallback(({ bpm }) => values.push(bpm));
    analyzer.analyzePreview(preview(120));
    vi.advanceTimersToNextTimer();
    analyzer.reset();
    analyzer.analyzePreview(preview(160));
    vi.runAllTimers();
    expect(values.map(Math.round)).toEqual([160]);
    analyzer.destroy();
  });
});
