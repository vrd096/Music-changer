import { getClaimedSource } from './claimed-sources';
import { markCaptured } from './probe';
import type { InterceptionStrategy, InterceptionResult } from './types';

/**
 * Сайт уже подключил элемент к своему AudioContext (SoundCloud, плееры с Web Audio).
 * Повторно создать MediaElementSource нельзя, поэтому забираем готовый узел:
 * отрываем его от графа сайта и отдаём нашему пайплайну — иначе звук был бы двойным.
 */
export function createClaimedSourceStrategy(): InterceptionStrategy {
  return {
    level: 2,
    name: 'Claimed Source',

    detect(el: HTMLMediaElement): Promise<InterceptionResult> {
      const claimed = getClaimedSource(el);

      if (!claimed) {
        return Promise.resolve({
          success: false,
          strategy: 2,
          reason: 'Element is not claimed by site yet',
          nextLevel: 3,
        });
      }

      try {
        claimed.node.disconnect();
      } catch {
        // узел мог быть уже отключён сайтом
      }

      markCaptured(el);
      console.log(
        '[Claimed Source] reusing site node | ctx.state=' +
          claimed.context.state +
          ' | sampleRate=' +
          claimed.context.sampleRate,
      );

      return Promise.resolve({
        success: true,
        strategy: 2,
        sourceNode: claimed.node,
      });
    },
  };
}
