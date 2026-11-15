// ============================================================
// Правила перехода состояния BPM/KEY.
// Один источник истины для service worker и обоих UI.
// ============================================================

import type {
  AnalysisStatus,
  MetricsReport,
  MetricsState,
  MetricsUnavailableReason,
} from './types';

/** Дольше этого статус analyzing считается зависшим */
export const METRICS_ANALYSIS_TIMEOUT_MS = 20000;

export const EMPTY_METRICS: MetricsState = {
  tabId: null,
  bpm: null,
  key: null,
  bpmStatus: 'idle',
  keyStatus: 'idle',
  reason: null,
  strategyLevel: 0,
  duration: 0,
  updatedAt: 0,
};

/** Ролики короче этого порога не анализируем — там нет смысла в BPM/KEY */
export const MIN_ANALYZED_DURATION_S = 30;

export function isMetricsState(value: unknown): value is MetricsState {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<MetricsState>;
  return (
    typeof candidate.bpmStatus === 'string' &&
    typeof candidate.keyStatus === 'string' &&
    typeof candidate.updatedAt === 'number'
  );
}

/**
 * Собирает MetricsState из отчёта content-скрипта.
 * Отчёты без явных статусов (legacy engine, offscreen) выводятся из isCapturing.
 */
export function reportToMetricsState(
  report: MetricsReport,
  tabId: number | null,
  now: number = Date.now(),
): MetricsState {
  const bpm = typeof report.bpm === 'number' && report.bpm > 0 ? report.bpm : null;
  const key = typeof report.key === 'string' && report.key.length > 0 ? report.key : null;
  const legacyStatus: AnalysisStatus = report.isCapturing ? 'analyzing' : 'idle';

  return {
    tabId,
    bpm,
    key,
    bpmStatus: report.bpmStatus ?? (bpm !== null ? 'done' : legacyStatus),
    keyStatus: report.keyStatus ?? (key !== null ? 'done' : legacyStatus),
    reason: report.reason ?? null,
    strategyLevel: report.strategyLevel ?? 0,
    duration: typeof report.duration === 'number' && report.duration > 0 ? report.duration : 0,
    updatedAt: now,
  };
}

/** Короткие ролики не показывают BPM/KEY */
export function isTooShortForAnalysis(metrics: MetricsState): boolean {
  return metrics.duration > 0 && metrics.duration < MIN_ANALYZED_DURATION_S;
}

/** analyzing без обновлений дольше таймаута показывается как unavailable */
export function resolveAnalysisStatus(
  status: AnalysisStatus,
  updatedAt: number,
  now: number = Date.now(),
): AnalysisStatus {
  if (status === 'analyzing' && now - updatedAt > METRICS_ANALYSIS_TIMEOUT_MS) {
    return 'unavailable';
  }
  return status;
}

/** Причина недоступности: явная из отчёта либо выведенная из таймаута */
export function resolveUnavailableReason(
  metrics: MetricsState,
  now: number = Date.now(),
): MetricsUnavailableReason | null {
  if (metrics.reason) return metrics.reason;
  const stale =
    resolveAnalysisStatus(metrics.bpmStatus, metrics.updatedAt, now) === 'unavailable' ||
    resolveAnalysisStatus(metrics.keyStatus, metrics.updatedAt, now) === 'unavailable';
  return stale ? 'analysis-timeout' : null;
}
