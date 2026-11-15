let earlyContext: AudioContext | null = null;
let gestureUnlockInstalled = false;

const GESTURE_EVENTS: Array<keyof WindowEventMap> = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'touchstart',
  'keydown',
  'click',
];

/**
 * Chrome блокирует AudioContext, созданный до жеста пользователя.
 * resume() вне обработчика жеста отклоняется, поэтому разблокировку
 * вешаем на первые же события ввода.
 */
function installGestureUnlock(): void {
  if (gestureUnlockInstalled || typeof window === 'undefined') return;
  gestureUnlockInstalled = true;

  const unlock = (): void => {
    if (!earlyContext) return;
    if (earlyContext.state === 'suspended') {
      earlyContext
        .resume()
        .then(() => console.log('[AudioContext] resumed on user gesture:', earlyContext?.state))
        .catch((err) => console.warn('[AudioContext] resume on gesture failed:', err));
    }
    if (earlyContext.state === 'running') {
      GESTURE_EVENTS.forEach((type) => window.removeEventListener(type, unlock, true));
    }
  };

  GESTURE_EVENTS.forEach((type) =>
    window.addEventListener(type, unlock, { capture: true, passive: true }),
  );
}

export function getOrCreateEarlyContext(): AudioContext {
  if (!earlyContext) {
    try {
      earlyContext = new AudioContext();
    } catch {
      earlyContext = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    (window as any).___tp_earlyContext = earlyContext;
    installGestureUnlock();
  }
  return earlyContext;
}

export function getEarlyContext(): AudioContext | null {
  return earlyContext;
}

export function hasEarlyContext(): boolean {
  return earlyContext !== null;
}

export function resetEarlyContext(): void {
  earlyContext = null;
  delete (window as any).___tp_earlyContext;
}
