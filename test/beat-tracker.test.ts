import { describe, it, expect } from 'vitest';
import { BeatTracker } from '../src/content/processing/beat-tracker';

const SAMPLE_RATE = 44100;

function clickTrain(bpm: number, seconds: number): Float32Array {
  const total = Math.floor(seconds * SAMPLE_RATE);
  const out = new Float32Array(total);
  const period = Math.floor((60 / bpm) * SAMPLE_RATE);
  const burst = Math.floor(0.03 * SAMPLE_RATE);
  for (let start = 0; start + burst < total; start += period) {
    for (let i = 0; i < burst; i++) {
      const decay = Math.exp(-i / (SAMPLE_RATE * 0.01));
      out[start + i] = Math.sin((2 * Math.PI * 120 * i) / SAMPLE_RATE) * decay;
    }
  }
  return out;
}

describe('BeatTracker', () => {
  it.each([90, 180])('distinguishes the grid at the %i BPM boundary', (bpm) => {
    const tracker = new BeatTracker(SAMPLE_RATE);
    tracker.push(clickTrain(bpm, 6));
    const grid = tracker.estimateGrid();
    expect(grid?.bpm).toBeCloseTo(bpm, 0);
  });

  it('detects 120 BPM', () => {
    const tracker = new BeatTracker(SAMPLE_RATE);
    tracker.push(clickTrain(120, 20));
    const estimate = tracker.estimate();
    expect(estimate).not.toBeNull();
    expect(Math.abs((estimate as { bpm: number }).bpm - 120)).toBeLessThanOrEqual(2);
  });

  it('detects 174 BPM', () => {
    const tracker = new BeatTracker(SAMPLE_RATE);
    tracker.push(clickTrain(174, 20));
    const estimate = tracker.estimate();
    expect(estimate).not.toBeNull();
    expect(Math.abs((estimate as { bpm: number }).bpm - 174)).toBeLessThanOrEqual(2);
  });

  it('detects 135 BPM without whole-frame rounding', () => {
    const tracker = new BeatTracker(SAMPLE_RATE);
    tracker.push(clickTrain(135, 30));
    const estimate = tracker.estimate();
    expect(estimate).not.toBeNull();
    expect(Math.abs((estimate as { bpm: number }).bpm - 135)).toBeLessThanOrEqual(0.6);
  });

  it('returns null before enough audio', () => {
    const tracker = new BeatTracker(SAMPLE_RATE);
    tracker.push(clickTrain(120, 3));
    expect(tracker.estimate()).toBeNull();
  });

  it('resets accumulated audio', () => {
    const tracker = new BeatTracker(SAMPLE_RATE);
    tracker.push(clickTrain(120, 12));
    tracker.reset();
    expect(tracker.analyzedSeconds).toBe(0);
    expect(tracker.estimate()).toBeNull();
  });
});
