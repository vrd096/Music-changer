import { isBlockedUrl } from '../shared/helpers';
import { parseHttpsMediaUrl } from '../shared/media-url';

const INIT_FLAG = '___tp_isInitialized_dispatcher';
const extensionOrigin = chrome.runtime.getURL('');

let isReady = false;
const messageQueue: any[] = [];
let isProcessing = false;

window.addEventListener('tp-dispatcher-message', ((event: CustomEvent) => {
  const detail = event.detail;
  if (!detail?.scope || !detail?.event) return;

  const level = detail.lvl || 'log';

  if (level === 'error') {
    console.error(`[${detail.scope}] ${detail.event}`, detail.data ?? '');
    try {
      chrome.runtime.sendMessage({
        type: 'logger-error',
        entry: {
          lvl: 'error',
          scope: detail.scope,
          event: detail.event,
          msg: typeof detail.data === 'string' ? detail.data : undefined,
          ctx: detail.data,
        },
        pageUrl: window.location.href,
      });
    } catch {}

    try {
      chrome.runtime.sendMessage({
        type: 'main-console-error',
        scope: detail.scope,
        event: detail.event,
        data: detail.data,
        pageUrl: window.location.href,
      });
    } catch {}
  }
}) as EventListener);

window.addEventListener('message', ((event: MessageEvent) => {
  if (event.data?.__tp_needs_tabcapture) {
    chrome.storage.local.set({ tabcaptureNeeded: true }).catch(() => {});
    return;
  }
  if (!event.data?.__tp_metrics) return;
  const detail = event.data.detail;
  console.log('[Dispatcher] tp-metrics-update received:', detail?.type, detail?.payload);
  if (!detail) return;
  chrome.runtime.sendMessage(detail, () => {
    if (chrome.runtime.lastError) {
      console.warn('[Dispatcher] sendMessage failed:', chrome.runtime.lastError.message);
    } else {
      console.log('[Dispatcher] sendMessage OK');
    }
  });
}) as EventListener);

window.addEventListener('tp-request-bpm-capture', ((_event: CustomEvent) => {
  console.log('[Dispatcher] tp-request-bpm-capture received');
  chrome.runtime.sendMessage({ type: 'REQUEST_BPM_CAPTURE' }, () => void chrome.runtime.lastError);
}) as EventListener);

document.addEventListener('tp-tabcapture-command', ((event: CustomEvent) => {
  const detail = event.detail;
  if (!detail || typeof detail !== 'object') return;
  console.log('[Dispatcher] tp-tabcapture-command:', JSON.stringify(detail));
  chrome.runtime.sendMessage({ type: 'TABCAPTURE_COMMAND', params: detail }, () => {
    void chrome.runtime.lastError;
  });
}) as EventListener);

interface ProxyFetchRequest {
  __tp_fetch_audio?: boolean;
  requestId?: string;
  url?: string;
}

interface ProxyFetchResult {
  ok?: boolean;
  base64?: string;
  error?: string;
}

window.addEventListener('message', ((event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as ProxyFetchRequest;
  if (!data?.__tp_fetch_audio || typeof data.requestId !== 'string' || !data.requestId) return;

  const url = parseHttpsMediaUrl(data.url);
  const matchesMedia =
    url &&
    Array.from(document.querySelectorAll<HTMLMediaElement>('audio, video')).some(
      (media) =>
        media.currentSrc === url.href &&
        (!media.paused || media.readyState >= HTMLMediaElement.HAVE_METADATA),
    );
  if (!matchesMedia || isBlockedUrl(window.location.href)) {
    window.postMessage({
      __tp_fetch_audio_result: true,
      requestId: data.requestId,
      ok: false,
      error: 'unsupported-media',
    }, window.location.origin);
    return;
  }

  chrome.runtime.sendMessage(
    { type: 'FETCH_AUDIO', requestId: data.requestId, url: data.url },
    (response: ProxyFetchResult | undefined) => {
      const lastError = chrome.runtime.lastError?.message;
      window.postMessage(
        {
          __tp_fetch_audio_result: true,
          requestId: data.requestId,
          ok: !lastError && !!response?.ok,
          base64: response?.base64,
          error: lastError || response?.error,
        },
        window.location.origin,
      );
    },
  );
}) as EventListener);

chrome.runtime.onMessage.addListener((msg: any) => {
  if (msg.type === 'TABCAPTURE_READY') {
    window.dispatchEvent(new CustomEvent('tp-tabcapture-ready'));
  }
});

window.addEventListener('tp-command', ((event: CustomEvent) => {
  const detail = event.detail;
  if (!detail || typeof detail.command !== 'string') return;

  if (detail.command === 'peak-analysis') return;

  messageQueue.push(detail);
  processQueue();
}) as EventListener);

function processQueue(): void {
  if (!isReady || isProcessing || messageQueue.length === 0) return;
  isProcessing = true;

  const msg = messageQueue.shift()!;
  if (msg && typeof msg === 'object' && !msg.extensionPath) {
    msg.extensionPath = extensionOrigin;
  }

  chrome.runtime.sendMessage(msg, () => {
    if (chrome.runtime.lastError) {
      const errMsg = chrome.runtime.lastError.message || '';
      if (errMsg.includes('context invalidated')) {
      }
    }
    isProcessing = false;
    processQueue();
  });
}

chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  try {
    console.log(
      '[DEBUG] dispatcher routing message to MAIN:',
      msg
        ? JSON.stringify({
            command: msg.command,
            hasSpeed: msg.speed !== undefined,
            hasSemitone: msg.semitone !== undefined,
          })
        : 'NULL',
    );
    document.dispatchEvent(
      new CustomEvent('tp-dispatch-controls-to-content', { detail: msg }),
    );
  } catch (err) {
    const errMsg = String((err as Error)?.message || err || '');
    if (errMsg.includes('Extension context invalidated')) {
    }
  }
  sendResponse(true);
});

if (!(window as any)[INIT_FLAG]) {
  (window as any)[INIT_FLAG] = true;

  document.documentElement.dataset.tpExtensionOrigin = extensionOrigin;

  if (!isBlockedUrl(window.location.href)) {
    chrome.runtime.sendMessage({
      command: 'dispatcher-ready',
      tabId: undefined as any,
      sender: 'content-dispatcher',
    });

    isReady = true;
    processQueue();

    chrome.storage.local.get(['processingEnabled'], (data) => {
      if (typeof data.processingEnabled !== 'boolean') return;
      dispatchPower(data.processingEnabled);
    });

    chrome.storage.onChanged.addListener((changes) => {
      const next = changes.processingEnabled?.newValue;
      if (typeof next !== 'boolean') return;
      dispatchPower(next);
    });
  }
}

function dispatchPower(power: boolean): void {
  document.dispatchEvent(
    new CustomEvent('tp-dispatch-controls-to-content', {
      detail: { sender: 'controls', power },
    }),
  );
}
