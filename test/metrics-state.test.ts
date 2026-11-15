import { describe, it, expect } from 'vitest';
import {
  EMPTY_METRICS,
  METRICS_ANALYSIS_TIMEOUT_MS,
  isMetricsState,
  reportToMetricsState,
  resolveAnalysisStatus,
  resolveUnavailableReason,
} from '../src/shared/metrics';

describe('reportToMetricsState', () => {
  it('уважает явные статусы из отчёта пайплайна', () => {
    const state = reportToMetricsState(
      { bpm: 128, key: null, bpmStatus: 'done', keyStatus: 'analyzing', strategyLevel: 4 },
      42,
      1000,
    );

    expect(state).toEqual({
      tabId: 42,
      bpm: 128,
      key: null,
      bpmStatus: 'done',
      keyStatus: 'analyzing',
      reason: null,
      strategyLevel: 4,
      updatedAt: 1000,
    });
  });

  it('выводит статусы legacy-отправителей из isCapturing', () => {
    const analyzing = reportToMetricsState({ bpm: null, key: null, isCapturing: true }, 1, 5);
    expect(analyzing.bpmStatus).toBe('analyzing');
    expect(analyzing.keyStatus).toBe('analyzing');

    const idle = reportToMetricsState({ bpm: null, key: null, isCapturing: false }, 1, 5);
    expect(idle.bpmStatus).toBe('idle');
    expect(idle.keyStatus).toBe('idle');
  });

  it('считает done для готовых значений без явного статуса', () => {
    const state = reportToMetricsState({ bpm: 140, key: '8A' }, 1, 5);
    expect(state.bpmStatus).toBe('done');
    expect(state.keyStatus).toBe('done');
  });

  it('отбрасывает нулевой BPM и пустую тональность', () => {
    const state = reportToMetricsState({ bpm: 0, key: '' }, 1, 5);
    expect(state.bpm).toBeNull();
    expect(state.key).toBeNull();
  });

  it('сохраняет причину недоступности', () => {
    const state = reportToMetricsState(
      {
        bpm: null,
        key: null,
        bpmStatus: 'unavailable',
        keyStatus: 'unavailable',
        reason: 'cross-origin-no-cors',
      },
      1,
      5,
    );
    expect(state.reason).toBe('cross-origin-no-cors');
  });
});

describe('resolveAnalysisStatus', () => {
  it('превращает зависший analyzing в unavailable по таймауту', () => {
    const updatedAt = 1000;
    expect(resolveAnalysisStatus('analyzing', updatedAt, updatedAt + 1000)).toBe('analyzing');
    expect(
      resolveAnalysisStatus('analyzing', updatedAt, updatedAt + METRICS_ANALYSIS_TIMEOUT_MS + 1),
    ).toBe('unavailable');
  });

  it('не трогает терминальные статусы', () => {
    const now = 1_000_000;
    expect(resolveAnalysisStatus('done', 0, now)).toBe('done');
    expect(resolveAnalysisStatus('idle', 0, now)).toBe('idle');
    expect(resolveAnalysisStatus('unavailable', 0, now)).toBe('unavailable');
  });
});

describe('resolveUnavailableReason', () => {
  it('возвращает явную причину', () => {
    expect(resolveUnavailableReason({ ...EMPTY_METRICS, reason: 'needs-gesture' })).toBe(
      'needs-gesture',
    );
  });

  it('сообщает analysis-timeout для зависшего analyzing', () => {
    const state = { ...EMPTY_METRICS, bpmStatus: 'analyzing' as const, updatedAt: 1000 };
    expect(resolveUnavailableReason(state, 1000 + METRICS_ANALYSIS_TIMEOUT_MS + 1)).toBe(
      'analysis-timeout',
    );
  });

  it('молчит, когда всё в порядке', () => {
    expect(resolveUnavailableReason({ ...EMPTY_METRICS })).toBeNull();
  });
});

describe('isMetricsState', () => {
  it('отличает валидное состояние от мусора', () => {
    expect(isMetricsState(EMPTY_METRICS)).toBe(true);
    expect(isMetricsState(null)).toBe(false);
    expect(isMetricsState({ bpm: 1 })).toBe(false);
    expect(isMetricsState('metrics')).toBe(false);
  });
});
