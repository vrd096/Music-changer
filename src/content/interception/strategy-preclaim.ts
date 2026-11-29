import { getOrCreateEarlyContext } from './context-provider';
import type { InterceptionStrategy, InterceptionResult } from './types';

const PRECLAIM_TIMEOUT_MS = 5000;

const attemptedElements = new WeakSet<HTMLMediaElement>();
const playedElements = new WeakSet<HTMLMediaElement>();
const claimedSources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

let isPlayTrapInstalled = false;

function fail(reason: string, nextLevel: number): InterceptionResult {
  return { success: false, strategy: 2, reason, nextLevel };
}

function isCrossOriginMedia(el: HTMLMediaElement): boolean {
  const src = el.currentSrc || el.src || '';
  if (!src) return false;
  try {
    return new URL(src, location.href).origin !== location.origin;
  } catch {
    return false;
  }
}

function claimElement(el: HTMLMediaElement): InterceptionResult {
  try {
    // Кросс-доменное медиа без CORS в Web Audio даёт тишину — захват бессмысленен.
    if (isCrossOriginMedia(el)) {
      return fail('Cross-origin media without CORS — capture would be silent', 3);
    }

    const ctx = getOrCreateEarlyContext();

    // Захват мьютит элемент, поэтому без рабочего контекста этого делать нельзя.
    if (ctx.state !== 'running') {
      return fail('AudioContext suspended — needs user gesture', 3);
    }

    const sourceNode = ctx.createMediaElementSource(el);
    claimedSources.set(el, sourceNode);
    return { success: true, strategy: 2, sourceNode };
  } catch {
    return fail('Site claimed element before us', 3);
  }
}

/**
 * Запоминает факт play() на уровне прототипа: детектор узнаёт об элементе
 * в тот же тик, когда сайт начал воспроизведение, и вешать патч на экземпляр
 * к этому моменту уже поздно.
 */
export function installPlayTrap(): void {
  if (isPlayTrapInstalled || typeof HTMLMediaElement === 'undefined') return;
  const originalPlay = HTMLMediaElement.prototype.play;

  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement): Promise<void> {
    playedElements.add(this);
    try {
      window.dispatchEvent(new CustomEvent('tp-media-play', { detail: this }));
    } catch {
      // ignore
    }
    return originalPlay.call(this);
  };

  isPlayTrapInstalled = true;
}

export function hasPlayed(el: HTMLMediaElement): boolean {
  return playedElements.has(el);
}

export function createPreClaimStrategy(): InterceptionStrategy {
  return {
    level: 2,
    name: 'Pre-Claim',

    detect(el: HTMLMediaElement): Promise<InterceptionResult> {
      const alreadyClaimed = claimedSources.get(el);
      if (alreadyClaimed) {
        return Promise.resolve({ success: true, strategy: 2, sourceNode: alreadyClaimed });
      }

      if (attemptedElements.has(el)) {
        return Promise.resolve(fail('Already attempted pre-claim on this element', 3));
      }
      attemptedElements.add(el);

      // Сайт уже воспроизводит элемент — play() больше не будет, захватываем сейчас.
      if (playedElements.has(el) || !el.paused) {
        return Promise.resolve(claimElement(el));
      }

      return new Promise<InterceptionResult>((resolve) => {
        const originalPlay = el.play.bind(el);

        const timeout = setTimeout(() => {
          el.play = originalPlay;
          resolve(fail('Pre-claim timed out waiting for play()', 3));
        }, PRECLAIM_TIMEOUT_MS);

        el.play = function (this: HTMLMediaElement): Promise<void> {
          clearTimeout(timeout);
          el.play = originalPlay;
          const result = claimElement(el);
          resolve(result.success ? result : fail('Site claimed element before us', 3));
          return originalPlay();
        };
      });
    },
  };
}
