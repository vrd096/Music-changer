import { getOrCreateEarlyContext } from './context-provider';
import { parseHttpsMediaUrl } from '../../shared/media-url';
import type { InterceptionStrategy, InterceptionResult } from './types';

const BUFFER_FETCH_TIMEOUT_MS = 15000;
const PROXY_FETCH_TIMEOUT_MS = 15000;

interface AudioFetcher {
  name: string;
  fetch(url: string): Promise<ArrayBuffer>;
}

export interface BufferStrategyOptions {
  /** Скачивать через расширение первым: страничный fetch упрётся в CORS */
  useProxy?: boolean;
}

interface ProxyFetchResponse {
  __tp_fetch_audio_result?: boolean;
  requestId?: string;
  ok?: boolean;
  base64?: string;
  error?: string;
}

function unmuteOriginalElement(el: HTMLMediaElement): void {
  try {
    el.volume = 1;
    el.muted = false;
  } catch {
    // ignore
  }
}

function muteOriginalElement(el: HTMLMediaElement): void {
  try {
    el.volume = 0;
    el.muted = true;
  } catch {
    // ignore
  }
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * MAIN world не может обойти CORS, поэтому просим ISOLATED-диспетчер,
 * а тот — service worker, у которого есть host-права.
 */
function fetchViaExtension(url: string): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const requestId = `tp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as ProxyFetchResponse;
      if (!data?.__tp_fetch_audio_result || data.requestId !== requestId) return;
      clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
      if (!data.ok || typeof data.base64 !== 'string') {
        reject(new Error(data.error || 'Extension fetch failed'));
        return;
      }
      try {
        resolve(base64ToArrayBuffer(data.base64));
      } catch (error) {
        reject(error instanceof Error ? error : new Error('base64 decode failed'));
      }
    };

    const timeout = setTimeout(() => {
      window.removeEventListener('message', onMessage);
      reject(new Error('Extension fetch timeout'));
    }, PROXY_FETCH_TIMEOUT_MS);

    window.addEventListener('message', onMessage);
    window.postMessage({ __tp_fetch_audio: true, requestId, url }, window.location.origin);
  });
}

function createPageFetcher(signal: AbortSignal): AudioFetcher {
  return {
    name: 'page-fetch',
    async fetch(url: string): Promise<ArrayBuffer> {
      const response = await fetch(url, { signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.arrayBuffer();
    },
  };
}

const extensionFetcher: AudioFetcher = {
  name: 'extension-fetch',
  fetch: (url: string) => fetchViaExtension(url),
};

/** Диспетчер ISOLATED-world помечает документ, когда мост доступен */
function isExtensionBridgeAvailable(): boolean {
  return !!document.documentElement?.dataset?.tpExtensionOrigin;
}

async function fetchAndDecode(
  url: string,
  ctx: AudioContext,
  fetchers: AudioFetcher[],
): Promise<{ buffer: AudioBuffer; transport: string }> {
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  let lastError: unknown = null;
  for (const fetcher of fetchers) {
    try {
      const arrayBuffer = await fetcher.fetch(url);
      const buffer = await ctx.decodeAudioData(arrayBuffer);
      return { buffer, transport: fetcher.name };
    } catch (error) {
      lastError = error;
      console.warn(
        '[BufferFetch]',
        fetcher.name,
        'failed:',
        error instanceof Error ? error.message : error,
      );
    }
  }
  throw lastError instanceof Error ? lastError : new Error('all transports failed');
}

export function createBufferStrategy(options: BufferStrategyOptions = {}): InterceptionStrategy {
  return {
    level: 4,
    name: 'Buffer Fetch',

    detect(el: HTMLMediaElement): Promise<InterceptionResult> {
      const src = el.src || el.currentSrc || '';

      if (!src || src.startsWith('blob:')) {
        return Promise.resolve({
          success: false,
          strategy: 4,
          reason: 'No fetchable audio URL (blob or empty)',
          nextLevel: 5,
        });
      }

      if (!parseHttpsMediaUrl(src)) {
        return Promise.resolve({
          success: false,
          strategy: 4,
          reason: 'Unsupported URL protocol for buffer fetch',
          nextLevel: 5,
        });
      }

      const ctx = getOrCreateEarlyContext();

      const abortController = new AbortController();
      const timeout = setTimeout(() => abortController.abort(), BUFFER_FETCH_TIMEOUT_MS);

      const pageFetcher = createPageFetcher(abortController.signal);
      const bridgeAvailable = isExtensionBridgeAvailable();
      if (options.useProxy && !bridgeAvailable) {
        console.warn('[BufferFetch] proxy requested but bridge is unavailable');
      }
      const fetchers: AudioFetcher[] = !bridgeAvailable
        ? [pageFetcher]
        : options.useProxy
          ? [extensionFetcher, pageFetcher]
          : [pageFetcher, extensionFetcher];

      return fetchAndDecode(src, ctx, fetchers)
        .then(({ buffer, transport }) => {
          clearTimeout(timeout);
          console.log('[BufferFetch] decoded via', transport, '| frames:', buffer.length);

          if (ctx.state !== 'running') {
            console.warn(
              '[BufferFetch] AudioContext suspended (autoplay policy) — element left untouched, waiting for user gesture',
            );
            return {
              success: false,
              strategy: 4,
              reason: 'AudioContext suspended — needs user gesture',
              nextLevel: 5,
            } satisfies InterceptionResult;
          }

          muteOriginalElement(el);
          const bufferSource = ctx.createBufferSource();
          bufferSource.buffer = buffer;
          return {
            success: true,
            strategy: 4,
            sourceNode: bufferSource,
          } satisfies InterceptionResult;
        })
        .catch((err) => {
          clearTimeout(timeout);
          unmuteOriginalElement(el);
          console.warn('[BufferFetch] Failed:', err?.message || err);
          return {
            success: false,
            strategy: 4,
            reason: `Buffer fetch/decode failed: ${err?.message || 'unknown'}`,
            nextLevel: 5,
          } satisfies InterceptionResult;
        });
    },
  };
}
