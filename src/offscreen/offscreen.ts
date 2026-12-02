import { AudioEngine } from './audio-engine';

let engine: AudioEngine | null = null;

interface EqBandPayload {
  gain?: number;
}

interface OffscreenPayload {
  streamId?: string;
  semitone?: number;
  eqEnabled?: boolean;
  processingEnabled?: boolean;
  eqBand?: { index?: number; gain?: number };
}

interface OffscreenMessage {
  type?: string;
  payload?: OffscreenPayload;
}

function applyPayload(payload: OffscreenPayload): void {
  if (!engine) return;

  if (typeof payload.semitone === 'number') engine.setSemitone(payload.semitone);
  if (typeof payload.eqEnabled === 'boolean') engine.setEqEnabled(payload.eqEnabled);
  if (typeof payload.processingEnabled === 'boolean')
    engine.setProcessingEnabled(payload.processingEnabled);

  const band = payload.eqBand;
  if (band && typeof band.index === 'number' && typeof band.gain === 'number') {
    engine.setEqBand(band.index, band.gain);
  }
}

async function applySavedSettings(): Promise<void> {
  if (!engine) return;
  try {
    const data = await chrome.storage.local.get([
      'popupSemitone',
      'eqSettings',
      'processingEnabled',
    ]);
    applyPayload({
      semitone: typeof data.popupSemitone === 'number' ? data.popupSemitone : 0,
    });

    const eq = data.eqSettings as { enabled?: boolean; bands?: EqBandPayload[] } | undefined;
    if (eq && typeof eq === 'object') {
      if (Array.isArray(eq.bands)) {
        eq.bands.forEach((band, index) => {
          if (typeof band?.gain === 'number') engine?.setEqBand(index, band.gain);
        });
      }
      if (typeof eq.enabled === 'boolean') engine.setEqEnabled(eq.enabled);
    }

    if (typeof data.processingEnabled === 'boolean') {
      applyPayload({ processingEnabled: data.processingEnabled });
    }
  } catch (error) {
    console.warn('[Offscreen] applySavedSettings failed:', error);
  }
}

async function handleMessage(message: OffscreenMessage): Promise<void> {
  switch (message.type) {
    case 'STREAM_ID': {
      const { streamId } = message.payload ?? {};

      if (engine) {
        await engine.destroy();
        engine = null;
      }
      if (!streamId) return;
      engine = new AudioEngine();
      await engine.init(streamId);
      await applySavedSettings();
      break;
    }

    case 'DSP_COMMAND': {
      applyPayload(message.payload ?? {});
      break;
    }

    case 'KILL_AUDIO': {
      if (engine) {
        await engine.destroy();
        engine = null;
      }
      break;
    }

    case 'GET_STATE': {
      const state = engine?.getState() ?? { isCapturing: false, bpm: null, key: null };
      chrome.runtime
        .sendMessage({
          type: 'STATE_UPDATE',
          payload: {
            isCapturing: state.isCapturing,
            metrics: { bpm: state.bpm, key: state.key },
          },
        })
        .catch(() => {});
      break;
    }
  }
}

chrome.runtime.onMessage.addListener((message: OffscreenMessage, _sender, sendResponse) => {
  handleMessage(message).catch(console.error);
  sendResponse({ received: true });
  return true;
});

window.addEventListener('beforeunload', () => {
  if (engine) {
    engine.destroy().catch(console.error);
    engine = null;
  }
});

console.log('[Offscreen] Document loaded and ready');
