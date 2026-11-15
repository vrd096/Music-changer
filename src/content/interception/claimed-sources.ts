// ============================================================
// Реестр источников, которые сайт успел подключить к своему AudioContext.
// Ставится на document_start, чтобы поймать вызов раньше каскада.
// ============================================================

export interface ClaimedSource {
  context: AudioContext;
  node: MediaElementAudioSourceNode;
}

const claimed = new WeakMap<HTMLMediaElement, ClaimedSource>();
let isInstalled = false;

/**
 * Патчит createMediaElementSource и запоминает пары элемент → узел сайта.
 * Наши собственные контексты помечены __tp_owned и в реестр не попадают.
 */
export function installClaimedSourceRegistry(): void {
  if (isInstalled || typeof AudioContext === 'undefined') return;
  isInstalled = true;

  const original = AudioContext.prototype.createMediaElementSource;

  AudioContext.prototype.createMediaElementSource = function (
    this: AudioContext,
    element: HTMLMediaElement,
  ): MediaElementAudioSourceNode {
    const node = original.call(this, element);
    if (!(this as unknown as { __tp_owned?: boolean }).__tp_owned) {
      claimed.set(element, { context: this, node });
      console.log('[ClaimedSource] site connected element to its AudioContext');
    }
    return node;
  };
}

export function getClaimedSource(el: HTMLMediaElement): ClaimedSource | null {
  return claimed.get(el) ?? null;
}
