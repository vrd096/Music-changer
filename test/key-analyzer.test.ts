import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyAnalyzer, type KeyResult } from '../src/content/processing/key-analyzer';

function tones(rate: number, seconds: number, notes: number[]) {
  const samples = new Float32Array(rate * seconds);
  for (const note of notes) {
    const step = (2 * Math.PI * 440 * 2 ** ((note - 69) / 12)) / rate;
    for (let i = 0; i < samples.length; i++) samples[i] += 0.2 * Math.sin(step * i);
  }
  return samples;
}

function listen(rate: number) {
  const analyzer = new KeyAnalyzer(rate);
  const values: KeyResult[] = [];
  analyzer.setCallback((value) => values.push(value));
  analyzer.start();
  return { analyzer, values };
}

function preview() {
  const sampleRate = 44100;
  const duration = 16;
  const samples = tones(sampleRate, duration, [57, 60, 64]);
  samples.fill(0, 0, 8 * sampleRate);
  return audioBuffer(samples, sampleRate);
}

function audioBuffer(samples: Float32Array, sampleRate: number) {
  return {
    duration: samples.length / sampleRate,
    sampleRate,
    length: samples.length,
    copyFromChannel(target: Float32Array, channel: number, start = 0) {
      expect(channel).toBe(0);
      target.set(samples.subarray(start, start + target.length));
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('KeyAnalyzer', () => {
  it.each([44100, 48000])('recognizes all major and minor triads at %i Hz', (rate) => {
    const { analyzer, values } = listen(rate);
    const notes = 'C C# D D# E F F# G G# A A# B'.split(' ');
    const major = '8B 3B 10B 5B 12B 7B 2B 9B 4B 11B 6B 1B'.split(' ');
    const minor = '5A 12A 7A 2A 9A 4A 11A 6A 1A 8A 3A 10A'.split(' ');
    for (const [i, note] of notes.entries()) {
      for (const mode of [major, minor]) {
        analyzer.reset();
        values.length = 0;
        const root = 48 + i;
        const samples = tones(rate, 3, [root, root + (mode === major ? 4 : 3), root + 7]);
        for (let j = 0; j < samples.length; j += 512) {
          analyzer.addChunk(samples.subarray(j, j + 512));
        }
        expect(values).toHaveLength(1);
        expect(values[0].key).toBe(`${note}${mode === minor ? 'm' : ''} (${mode[i]})`);
        expect(values[0].confidence).toBeGreaterThan(0);
        expect(values[0].confidence).toBeLessThanOrEqual(1);
      }
    }
    analyzer.destroy();
  });

  it.each([
    { notes: [28, 31, 35], expected: 'Em (9A)' },
    { notes: [29, 33, 36], expected: 'F (7B)' },
  ])('rechecks an ambiguous preview with a loud high note over $expected', ({ notes, expected }) => {
    vi.useFakeTimers();
    const sampleRate = 44100;
    const duration = 12;
    const { analyzer, values } = listen(sampleRate);
    const bass = tones(sampleRate, duration, notes);
    const upper = tones(sampleRate, duration, [85]);
    const samples = bass.map((sample, i) => sample * 0.5 + upper[i] * 0.8);
    analyzer.analyzePreview(audioBuffer(samples, sampleRate));
    vi.runAllTimers();
    expect(values.map(({ key }) => key)).toEqual([expected]);
    analyzer.destroy();
  });

  it('ignores silence and isolated tones', () => {
    const { analyzer, values } = listen(44100);
    analyzer.addChunk(new Float32Array(44100 * 10));
    analyzer.addChunk(tones(44100, 10, [45]));
    expect(values).toEqual([]);
  });

  it('corrects an intro estimate and tolerates a detuned chord', () => {
    const { analyzer, values } = listen(48000);
    analyzer.addChunk(tones(48000, 3, [48, 52, 55]));
    analyzer.addChunk(tones(48000, 20, [54.35, 57.35, 61.35]));
    expect(values.map(({ key }) => key)).toEqual(['C (8B)', 'F#m (11A)']);
  });

  it('uses the entire preview even when its intro is silent', () => {
    vi.useFakeTimers();
    const { analyzer, values } = listen(48000);
    analyzer.analyzePreview(preview());
    vi.runAllTimers();
    analyzer.addChunk(tones(48000, 4, [48, 52, 55]));
    expect(values.map(({ key }) => key)).toEqual(['Am (8A)']);
  });

  it.each(['reset', 'stop', 'destroy'] as const)('cancels a pending preview on %s', (method) => {
    vi.useFakeTimers();
    const { analyzer, values } = listen(44100);
    analyzer.analyzePreview(preview());
    vi.advanceTimersToNextTimer();
    analyzer[method]();
    vi.runAllTimers();
    expect(values).toEqual([]);
  });
});
