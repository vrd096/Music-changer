import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import { logError } from '../media-detection';

export interface WorkletLoader {
  load(ctx: AudioContext): Promise<AudioWorkletNode | null>;
}

/**
 * Кэш привязан к конкретному AudioContext: узел одного контекста нельзя
 * подключить к другому. Сайт может отдать свой контекст (Claimed Source),
 * поэтому одной кэш-ячейки недостаточно.
 */
export function createWorkletLoader(): WorkletLoader {
  const cache = new WeakMap<AudioContext, Promise<AudioWorkletNode | null>>();

  return {
    load(ctx: AudioContext): Promise<AudioWorkletNode | null> {
      const existing = cache.get(ctx);
      if (existing) return existing;

      const promise = initWorklet(ctx);
      cache.set(ctx, promise);
      return promise;
    },
  };

  async function initWorklet(ctx: AudioContext): Promise<AudioWorkletNode | null> {
    const extOrigin: string =
      (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : '') ||
      document.documentElement.dataset.tpExtensionOrigin ||
      '';

    if (!extOrigin) {
      console.warn('[WorkletLoader] Extension origin not available');
      cache.delete(ctx);
      return null;
    }

    const rgu = (path: string) => extOrigin + path;

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    try {
      await SoundTouchNode.register(ctx, rgu('soundtouch-processor.js'));
      console.log('[WorkletLoader] soundtouch-processor.js registered');

      const workletNode = new SoundTouchNode({ context: ctx });
      console.log('[WorkletLoader] SoundTouchJS processor ready');
      return workletNode;
    } catch (err) {
      logError('WorkletLoader', 'SoundTouchJS setup failed', err);
      cache.delete(ctx);
      return null;
    }
  }
}
