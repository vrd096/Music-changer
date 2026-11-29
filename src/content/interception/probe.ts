// ============================================================
// Capability-пробы медиа-элемента.
// Решение о стратегии принимается по возможностям, а не по домену.
// ============================================================

export interface MediaCapabilities {
  kind: 'http' | 'blob' | 'mse' | 'unknown';
  sameOrigin: boolean;
  corsEnabled: boolean;
  alreadyCaptured: boolean;
  hasAudioContext: boolean;
  duration: number;
}

const CAPTURED_FLAG = '___tp_captured';

type CapturedMediaElement = HTMLMediaElement & { [CAPTURED_FLAG]?: boolean };

/** Помечает элемент как уже подключённый к нашему AudioContext */
export function markCaptured(el: HTMLMediaElement): void {
  try {
    (el as CapturedMediaElement)[CAPTURED_FLAG] = true;
  } catch {
    // ignore
  }
}

export function probeMedia(el: HTMLMediaElement, src?: string): MediaCapabilities {
  const source = src ?? el.src ?? el.currentSrc ?? '';
  let kind: MediaCapabilities['kind'] = 'unknown';
  let sameOrigin = false;

  if (source.startsWith('blob:')) {
    kind = 'blob';
  } else if (source.startsWith('http://') || source.startsWith('https://')) {
    kind = 'http';
    try {
      sameOrigin = new URL(source).origin === window.location.origin;
    } catch {
      sameOrigin = false;
    }
  }

  const corsEnabled = el.crossOrigin === 'anonymous' || el.crossOrigin === 'use-credentials';
  const alreadyCaptured = (el as CapturedMediaElement)[CAPTURED_FLAG] === true;
  const duration = Number.isFinite(el.duration) ? el.duration : 0;
  const hasAudioContext = typeof AudioContext !== 'undefined';

  return { kind, sameOrigin, corsEnabled, alreadyCaptured, hasAudioContext, duration };
}

/**
 * Страничный fetch гарантированно упрётся в CORS:
 * поток лежит на другом origin и не помечен crossOrigin=anonymous.
 */
export function needsProxyFetch(caps: MediaCapabilities): boolean {
  return caps.kind === 'http' && !caps.sameOrigin && !caps.corsEnabled;
}
