import { runtimeLog } from '../shared/runtime-logger';
import { isBlockedUrl, isVivExt, isYaBrowser, hasSidePanel } from '../shared/helpers';
import type { ServiceWorkerMessage, ContentMessage, MetricsReport } from '../shared/types';
import { EMPTY_METRICS, isMetricsState, reportToMetricsState } from '../shared/metrics';
import { hasHostPermissions, registerContentScripts } from './content-scripts';
import { updateBadge, highlightToolbarIcon } from './badge';

let uiMode: 'popup' | 'sidepanel' = 'popup';
let sidePanelEnabled = false;
let sidePanelOnceTabId: number | null = null;
const sidePanelTabs = new Set<number>();
const connectedTabs = new Set<number>();
const connectThrottle = new Map<number, number>();
let offscreenReady = false;

async function detectUiMode(): Promise<void> {
  try {
    sidePanelEnabled = !(await isVivExt()) && !isYaBrowser() && hasSidePanel();
    if (!sidePanelEnabled) {
      uiMode = 'popup';
      await chrome.action.setPopup({ popup: 'popup/index.html' });
      return;
    }

    const syncData = await chrome.storage.sync.get('uiMode');
    uiMode = syncData.uiMode === 'popup' ? 'popup' : 'sidepanel';

    const localData = await chrome.storage.local.get('sidepanelOnceTabId');
    sidePanelOnceTabId =
      typeof localData.sidepanelOnceTabId === 'number' ? localData.sidepanelOnceTabId : null;

    if (uiMode === 'sidepanel') {
      await chrome.action.setPopup({ popup: '' });
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (activeTab?.id) {
        await ensureSidePanelForTab(activeTab.id);
      }
    } else {
      await chrome.action.setPopup({ popup: 'popup/index.html' });
    }
  } catch (err) {
    runtimeLog.error('[SW] Error initializing cache from storage', err);
    uiMode = 'popup';
    await chrome.action.setPopup({ popup: 'popup/index.html' });
  }
}

const initPromise = detectUiMode().then(() =>
  chrome.storage.local
    .remove(['isDetecting', 'detectedBpm', 'detectedKey', 'isDrmSite'])
    .catch(() => {}),
);

/**
 * Сбрасываем состояние только для отслеживаемой вкладки:
 * навигация в другой вкладке (включая сам попап) не должна стирать анализ.
 */
async function resetMetricsState(tabId: number): Promise<void> {
  try {
    const data = await chrome.storage.local.get('metricsState');
    const current = data.metricsState;
    if (isMetricsState(current) && current.tabId !== null && current.tabId !== tabId) return;
    await chrome.storage.local.set({ metricsState: { ...EMPTY_METRICS, tabId } });
  } catch {
    // ignore
  }
}

async function ensureSidePanelForTab(tabId: number, setEnabled = false): Promise<void> {
  try {
    if (!sidePanelEnabled) return;

    if (!sidePanelTabs.has(tabId)) {
      if (setEnabled) {
        await chrome.sidePanel.setOptions({ tabId, path: 'sidepanel/index.html', enabled: true });
      } else {
        await chrome.sidePanel.setOptions({ tabId, path: 'sidepanel/index.html' });
      }
      sidePanelTabs.add(tabId);
    } else if (setEnabled) {
      await chrome.sidePanel.setOptions({ tabId, enabled: true });
    }

    await chrome.action.setPopup({ tabId, popup: '' });
  } catch (err) {
    runtimeLog.warn('sw', 'ensure-sidepanel-failed', 'ensureSidePanelForTab failed', {
      tabId,
      setEnabled,
      error: err,
    });
  }
}

function isSidePanelMode(): boolean {
  return sidePanelEnabled && uiMode === 'sidepanel';
}

async function updateUiForTab(tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (!tab?.id) return;
  try {
    if (isSidePanelMode()) {
      await ensureSidePanelForTab(tab.id, true);
      await chrome.action.setPopup({ tabId: tab.id, popup: '' });
    } else {
      if (sidePanelEnabled) {
        await chrome.sidePanel.setOptions({ tabId: tab.id, enabled: false });
        sidePanelTabs.delete(tab.id);
      }
      await chrome.action.setPopup({ tabId: tab.id, popup: 'popup/index.html' });
    }
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes('No tab with id') || err.message.includes('Invalid tab ID'))
    ) {
      return;
    }
    runtimeLog.error('[SW] Error updating UI for tab', { tabId: tab.id, error: err });
  }
}

async function ensureOffscreenDocument(): Promise<void> {
  if (offscreenReady) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
      justification: 'BPM/Key analysis via tabCapture',
    });
    offscreenReady = true;
  } catch (e) {
    if ((e as Error).message?.includes('Only a single offscreen document may be created')) {
      offscreenReady = true;
      return;
    }
    console.error('[SW] Offscreen failed:', e);
  }
}

let bpmKeyCaptureActive = false;
let bpmKeyCaptureTabId: number | null = null;

const CAPTURE_STATE_KEY = 'tpCaptureState';

async function persistCaptureState(active: boolean, tabId: number | null): Promise<void> {
  try {
    await chrome.storage.session.set({ [CAPTURE_STATE_KEY]: { active, tabId } });
  } catch {
    // ignore
  }
}

async function isCaptureActive(): Promise<boolean> {
  if (bpmKeyCaptureActive) return true;
  try {
    const data = await chrome.storage.session.get(CAPTURE_STATE_KEY);
    const raw = data[CAPTURE_STATE_KEY] as { active?: unknown } | undefined;
    return raw?.active === true;
  } catch {
    return false;
  }
}

const FETCH_AUDIO_TIMEOUT_MS = 15000;
const FETCH_AUDIO_MAX_BYTES = 32 * 1024 * 1024;

interface FetchAudioMessage {
  url?: string;
  requestId?: string;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Скачивание аудио из контекста расширения: CORS не применяется,
 * поэтому не нужны правила под каждый CDN.
 */
async function handleFetchAudio(
  msg: FetchAudioMessage,
): Promise<{ ok: boolean; base64?: string; error?: string }> {
  const url = typeof msg.url === 'string' ? msg.url : '';
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return { ok: false, error: 'unsupported-url' };
  }

  const granted = await chrome.permissions.contains({ origins: ['*://*/*'] }).catch(() => false);
  if (!granted) {
    return { ok: false, error: 'no-host-permission' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_AUDIO_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal, credentials: 'omit' });
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}` };
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > FETCH_AUDIO_MAX_BYTES) {
      return { ok: false, error: 'too-large' };
    }
    if (
      contentType &&
      !contentType.startsWith('audio/') &&
      !contentType.startsWith('video/') &&
      !contentType.includes('octet-stream')
    ) {
      return { ok: false, error: `not-media: ${contentType}` };
    }

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > FETCH_AUDIO_MAX_BYTES) {
      return { ok: false, error: 'too-large' };
    }
    console.log('[SW] FETCH_AUDIO ok:', url.substring(0, 120), buffer.byteLength);
    return { ok: true, base64: arrayBufferToBase64(buffer) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'fetch-failed' };
  } finally {
    clearTimeout(timer);
  }
}

async function initiateBpmKeyCapture(tabId: number): Promise<void> {
  if (bpmKeyCaptureActive && bpmKeyCaptureTabId === tabId) return;
  if (bpmKeyCaptureActive) {
    await stopBpmKeyCapture();
  }
  try {
    await ensureOffscreenDocument();
    const streamId = await new Promise<string>((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (sid) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (!sid) reject(new Error('No streamId'));
        else resolve(sid);
      });
    });
    chrome.runtime.sendMessage({ type: 'STREAM_ID', payload: { streamId } }).catch(() => {});
    bpmKeyCaptureActive = true;
    bpmKeyCaptureTabId = tabId;
    await persistCaptureState(true, tabId);
    chrome.runtime.sendMessage({ type: 'TABCAPTURE_READY' }).catch(() => {});
  } catch (e) {
    console.error('[SW] BPM capture failed:', e);
    bpmKeyCaptureActive = false;
  }
}

async function stopBpmKeyCapture(): Promise<void> {
  if (!bpmKeyCaptureActive) return;
  chrome.runtime.sendMessage({ type: 'KILL_AUDIO' }).catch(() => {});
  try {
    await chrome.offscreen.closeDocument();
  } catch {}
  offscreenReady = false;
  bpmKeyCaptureActive = false;
  bpmKeyCaptureTabId = null;
  await persistCaptureState(false, null);
}

async function sendRuntimeMessage(msg: ServiceWorkerMessage, context: string): Promise<boolean> {
  try {
    await chrome.runtime.sendMessage(msg);
    return true;
  } catch (err) {
    const msgStr = String((err as Error)?.message || err || '');
    if (
      msgStr.includes('Receiving end does not exist') ||
      msgStr.includes('The message port closed before a response was received')
    ) {
      return false;
    }
    runtimeLog.error('[SW] Error sending runtime message', { context, error: err });
    return false;
  }
}

function isThrottled(key: string, minInterval = 1200): boolean {
  const now = Date.now();
  const last = connectThrottle.get(key as any) ?? 0;
  if (now - last < minInterval) return true;
  connectThrottle.set(key as any, now);
  return false;
}

async function sendWithRetry(
  msg: ServiceWorkerMessage,
  context: string,
  delay = 900,
): Promise<void> {
  const sent = await sendRuntimeMessage(msg, context);
  if (!sent) {
    setTimeout(() => {
      sendRuntimeMessage(msg, `${context}-retry`);
    }, delay);
  }
}

function processMessage(
  msg: ServiceWorkerMessage | ContentMessage,
  tabId: number,
  senderUrl?: string,
): void {
  try {
    const contentMsg = msg as ContentMessage;

    if (contentMsg.type === 'main-console-error') {
      runtimeLog.error('[SW][MAIN-ERROR]', {
        scope: contentMsg.scope,
        event: contentMsg.event,
        data: contentMsg.data,
        pageUrl: contentMsg.pageUrl,
        tabId,
        senderUrl,
      });
      return;
    }

    if (contentMsg.type === 'logger-error') {
      const entry = contentMsg.entry;
      runtimeLog.error(entry?.scope || 'content', entry?.event || 'logger-error', entry?.msg, {
        ctx: entry?.ctx,
        pageUrl: contentMsg.pageUrl,
        tabId,
        senderUrl,
      });
      return;
    }

    if (contentMsg.type === 'highlight-toolbar-icon') {
      const targetTabId = Number(contentMsg.tabId);
      if (Number.isFinite(targetTabId) && targetTabId > 0) highlightToolbarIcon(targetTabId);
      return;
    }

    if (contentMsg.type === 'enable-tab-connect') {
      const targetTabId = Number(contentMsg.tabId ?? tabId);
      if (!Number.isFinite(targetTabId) || targetTabId <= 0) return;
      connectedTabs.add(targetTabId);
      if (isSidePanelMode()) ensureSidePanelForTab(targetTabId, true);

      const url = typeof contentMsg.url === 'string' ? contentMsg.url : senderUrl;
      sendWithRetry(
        {
          sender: 'service-worker',
          command: 'connect',
          tabId: targetTabId,
          isNavigation: true,
          altUrl: url,
          altTitle: typeof contentMsg.title === 'string' ? contentMsg.title : undefined,
        },
        'enable-tab-connect',
        900,
      );
      return;
    }

    const anyMsg = msg as any;
    if (anyMsg.command === 'dispatcher-ready' && tabId) {
      if (!isThrottled(String(tabId))) {
        updateBadge(tabId, 0, 'off');
      }
      return;
    }

    if (anyMsg.command === 'reset' || anyMsg.command === 'exit-tabCapture') {
      updateBadge(tabId, 0, undefined);
      return;
    }

    if (anyMsg.command === 'set' || anyMsg.command === 'set-from-content') {
      const semitone = anyMsg.semitone ?? anyMsg.media?.semitone;
      const loopMode = anyMsg.loopMode;
      if (semitone !== undefined || loopMode !== undefined) {
        updateBadge(tabId, semitone, loopMode);
      }
      if (semitone !== undefined) {
        chrome.storage.local
          .set({ popupSemitone: semitone, popupSemitoneTabId: tabId })
          .catch(() => {});
      }
      return;
    }
  } catch (err) {
    runtimeLog.error('[SW] Error processing message', err);
  }
}

chrome.runtime.onStartup.addListener(async () => {
  await detectUiMode();
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install' || reason === 'update') {
    try {
      await registerContentScripts();
      await detectUiMode();
    } catch (err) {
      runtimeLog.error('[SW] registerScripts failed onInstalled', err);
    }
  }
});

chrome.permissions.onAdded.addListener(async (perms) => {
  await registerContentScripts().catch((err) => {
    runtimeLog.error('[SW] registerContentScripts on permissions.onAdded failed', err);
  });

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id) {
    runtimeLog.warn(
      'sw',
      'permissions-added-no-active-tab',
      'No active tab found to reload after permissions change',
      { addedPermissions: perms },
    );
    return;
  }

  if ((perms.permissions ?? []).includes('tabCapture')) {
    try {
      const newTab = await chrome.tabs.duplicate(activeTab.id);
      if (newTab?.id) {
        await chrome.tabs.remove(activeTab.id);
        runtimeLog.log(
          'sw',
          'tabcapture-permission-tab-duplicated',
          'Duplicated active tab and closed previous tab after tabCapture permission grant',
          { fromTabId: activeTab.id, toTabId: newTab.id },
        );
        return;
      }
      runtimeLog.warn(
        'sw',
        'tab-duplicate-missing-id',
        'Tab duplicate did not return a valid tab id after tabCapture grant',
        { activeTabId: activeTab.id },
      );
    } catch (err) {
      runtimeLog.warn(
        'sw',
        'tab-duplicate-fallback-reload',
        'Failed to duplicate/replace active tab after tabCapture grant, falling back to reload',
        { activeTabId: activeTab.id, error: err },
      );
    }
  }

  chrome.tabs.reload(activeTab.id);
});

chrome.permissions.onRemoved.addListener(() => {
  registerContentScripts().catch((err) => {
    runtimeLog.error('[SW] registerContentScripts on permissions.onRemoved failed', err);
  });
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'sync' && changes.uiMode) {
    if (changes.uiMode.newValue === undefined) return;
    uiMode = changes.uiMode.newValue === 'sidepanel' ? 'sidepanel' : 'popup';

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) await updateUiForTab(tab);
  }

  if (area === 'local' && changes.sidepanelOnceTabId !== undefined) {
    const value = changes.sidepanelOnceTabId?.newValue;
    sidePanelOnceTabId = typeof value === 'number' ? value : null;
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) {
    runtimeLog.error('[SW] Could not retrieve active tab information on action click');
    return;
  }

  const msg: ServiceWorkerMessage = {
    sender: 'service-worker',
    command: 'connect',
    tabId: tab.id,
    altUrl: tab.url,
    altTitle: tab.title,
  };

  connectedTabs.add(tab.id);

  if (isSidePanelMode()) {
    // Callback form preserves user gesture (await would break it)
    const tId = tab.id!;
    chrome.sidePanel.setOptions({ tabId: tId, path: 'sidepanel/index.html', enabled: true }, () => {
      chrome.sidePanel.open({ tabId: tId });
    });
    return;
  } else {
    await chrome.action.setPopup({ tabId: tab.id, popup: 'popup/index.html' });
    chrome.action.openPopup().catch((err) => {
      runtimeLog.error('[SW] Error opening popup', err);
    });
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    await initPromise;
    const tab = await chrome.tabs.get(activeInfo.tabId);
    await updateUiForTab(tab);

    if (isSidePanelMode() && tab?.id) {
      connectedTabs.add(tab.id);
      const url = tab.url;
      if (url) {
        sendWithRetry(
          {
            sender: 'service-worker',
            command: 'connect',
            tabId: tab.id,
            isNavigation: true,
            altUrl: url,
            altTitle: tab.title,
          },
          'tab-activated',
          900,
        );
      }
    }
  } catch (err) {
    runtimeLog.error('[SW] Error in onActivated listener', { tabId: activeInfo.tabId, error: err });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  sidePanelTabs.delete(tabId);
  connectedTabs.delete(tabId);
  connectThrottle.delete(tabId as any);

  if (sidePanelOnceTabId === tabId) {
    sidePanelOnceTabId = null;
    chrome.storage.local.remove('sidepanelOnceTabId');
  }
});

const tabUrls = new Map<number, string>();

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0) return;
  resetMetricsState(details.tabId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading') {
    tabUrls.delete(tabId);
  }
  if (changeInfo.url) tabUrls.set(tabId, changeInfo.url);

  await initPromise;

  if (!connectedTabs.has(tabId)) {
    if (!isSidePanelMode()) return;
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id !== tabId) return;
    connectedTabs.add(tabId);
  }

  const isComplete = changeInfo.status === 'complete';
  const hasUrl = typeof changeInfo.url === 'string' && changeInfo.url.length > 0;
  if (!isComplete && !hasUrl) return;

  const url = changeInfo.url || tab.url || tabUrls.get(tabId);
  await updateUiForTab(tab);

  const msg: ServiceWorkerMessage = {
    sender: 'service-worker',
    command: 'connect',
    tabId,
    isNavigation: true,
  };

  if (url) {
    msg.altUrl = url;
    msg.altTitle = tab.title;
    await sendRuntimeMessage(msg, 'tab-updated');
  } else if (isComplete) {
    msg.connectionStatusMessage = 'No permission context';
    msg.hasConnectionStatusError = true;
    msg.noPermissionContext = true;
    await sendRuntimeMessage(msg, 'tab-updated-no-url');
  }
});

chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
  try {
    console.log('[SW] onMessage received:', msg.type, 'from:', sender.tab?.id);
    if (msg.type === 'METRICS_UPDATE') {
      const report = (msg.payload || msg) as MetricsReport;
      const sourceTabId =
        sender.tab?.id ?? (bpmKeyCaptureActive ? (bpmKeyCaptureTabId ?? null) : null);
      const metricsState = reportToMetricsState(report, sourceTabId);
      console.log(
        '[SW] METRICS_UPDATE → tab=' +
          metricsState.tabId +
          ' bpm=' +
          metricsState.bpm +
          ' key=' +
          metricsState.key +
          ' bpmStatus=' +
          metricsState.bpmStatus +
          ' keyStatus=' +
          metricsState.keyStatus +
          ' reason=' +
          metricsState.reason +
          ' active=' +
          bpmKeyCaptureActive,
      );
      chrome.storage.local.set({ metricsState }).catch(() => {});
      sendWithRetry({ ...msg, _sourceTabId: sourceTabId ?? undefined }, 'metrics-forward');
      if (
        metricsState.bpm !== null &&
        metricsState.bpmStatus === 'done' &&
        bpmKeyCaptureActive &&
        report.speedAvailable !== false
      ) {
        console.log('[SW] Stopping BPM capture — BPM detected');
        stopBpmKeyCapture().catch(() => {});
      }
      sendResponse(true);
      return;
    }
    if (msg.type === 'FETCH_AUDIO') {
      handleFetchAudio(msg as FetchAudioMessage).then(sendResponse, (err) =>
        sendResponse({ ok: false, error: err instanceof Error ? err.message : 'fetch-failed' }),
      );
      return true;
    }
    if (msg.type === 'tabcapture-needed') {
      chrome.storage.local.set({ tabcaptureNeeded: true }).catch(() => {});
      sendResponse(true);
      return;
    }
    if (msg.type === 'REQUEST_BPM_CAPTURE') {
      const targetTabId = msg.tabId ?? sender.tab?.id;
      if (targetTabId) {
        initiateBpmKeyCapture(targetTabId).catch(() => {});
      }
      sendResponse(true);
      return;
    }
    if (msg.type === 'TABCAPTURE_COMMAND') {
      (async () => {
        const active = await isCaptureActive();
        console.log('[SW] TABCAPTURE_COMMAND', JSON.stringify(msg.params), '| active=' + active);
        if (active && msg.params && typeof msg.params === 'object') {
          chrome.runtime.sendMessage({ type: 'DSP_COMMAND', payload: msg.params }).catch(() => {});
        }
      })();
      sendResponse(true);
      return;
    }
    if (msg.type === 'GET_TAB_ID') {
      sendResponse({ tabId: sender.tab?.id ?? null });
      return true;
    }
    if (msg.type === 'request-tabcapture') {
      const targetTabId = msg.tabId ?? sender.tab?.id;
      if (targetTabId) {
        (async () => {
          try {
            const hasPerm = await chrome.permissions.contains({
              permissions: ['tabCapture'],
            });
            if (!hasPerm) {
              const granted = await chrome.permissions.request({
                permissions: ['tabCapture'],
              });
              if (!granted) {
                sendResponse({
                  status: 'error',
                  message: 'tabCapture permission denied by user',
                });
                return;
              }
            }

            const streamId = await new Promise<string>((resolve, reject) => {
              chrome.tabCapture.getMediaStreamId(
                { targetTabId } as chrome.tabCapture.GetMediaStreamOptions,
                (capturedStreamId: string) => {
                  if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                  }
                  resolve(capturedStreamId);
                },
              );
            });

            const helperUrl = `tabcapture/tabcapture.html?tabId=${targetTabId}&streamId=${streamId}`;
            await chrome.tabs.create({ url: helperUrl, active: false });
            runtimeLog.log('sw', 'tabcapture-started', 'TabCapture helper opened', {
              targetTabId,
              streamId: streamId.substring(0, 8) + '...',
            });
            sendResponse({ status: 'success' });
          } catch (err) {
            runtimeLog.error('sw', 'tabcapture-failed', 'TabCapture failed', {
              error: String(err),
              targetTabId,
            });
            sendResponse({ status: 'error', message: String(err) });
          }
        })();
        return true;
      }
    }

    const tabId = msg.tabId ?? sender.tab?.id;

    if (tabId) {
      processMessage(msg, tabId, sender.tab?.url);
      sendResponse(true);
      return;
    }

    (async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab?.id) {
          const connectMsg: ServiceWorkerMessage = {
            sender: 'service-worker',
            command: 'connect',
            tabId: activeTab.id,
            altUrl: activeTab.url,
            altTitle: activeTab.title,
          };
          await chrome.runtime.sendMessage(connectMsg).catch(() => {});
        } else {
          const noTabMsg: ServiceWorkerMessage = {
            sender: 'service-worker',
            command: 'connect',
            noPermissionContext: true,
            connectionStatusMessage: 'No active tab found',
            hasConnectionStatusError: true,
          };
          await chrome.runtime.sendMessage(noTabMsg).catch(() => {});
        }
      } catch (err) {
        console.error('[SW] Error sending connect to popup:', err);
      }
    })();

    sendResponse(true);
  } catch {}
});

chrome.runtime.onMessageExternal.addListener((msg: any, _sender, sendResponse) => {
  if (msg.type === 'ping') {
    sendResponse({ status: 'success', message: 'pong' });
    return true;
  }

  if (msg.type === 'store-share-payload') {
    (async () => {
      const { createSharePayload } = await import('../shared/helpers');
      const payload = createSharePayload(msg.share);
      if (payload) {
        await chrome.storage.local.set({ pendingShare: payload });
        sendResponse({ status: 'success' });
      } else {
        sendResponse({ status: 'error', message: 'Invalid share payload.' });
      }
    })();
    return true;
  }
});
