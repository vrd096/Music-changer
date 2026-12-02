import { isBlockedUrl } from '../shared/helpers';
import type { MetricsUnavailableReason } from '../shared/types';
import { INIT_FLAG, isBeatport } from './media-detection';
import { createAudioEngine, type AudioEngineAPI } from './audio-engine';
import { createMediaDetector } from './interception/detector';
import { createDirectStrategy } from './interception/strategy-direct';
import {
  createPreClaimStrategy,
  hasPlayed,
  installPlayTrap,
} from './interception/strategy-preclaim';
import { createAudioContextHookStrategy } from './interception/strategy-hook';
import { createBufferStrategy } from './interception/strategy-buffer';
import { createClaimedSourceStrategy } from './interception/strategy-claimed';
import { createFallbackStrategy } from './interception/strategy-fallback';
import { installClaimedSourceRegistry } from './interception/claimed-sources';
import { installDrmGuard, isProtectedMedia } from './interception/drm-guard';
import { createPipeline, type ProcessingPipeline } from './processing/pipeline';
import type { InterceptionStrategy } from './interception/types';
import { getOrCreateEarlyContext } from './interception/context-provider';
import { needsProxyFetch, probeMedia } from './interception/probe';

const useLegacyEngine = isBeatport;

let pipeline: ProcessingPipeline | null = null;
let audioEngine: AudioEngineAPI | null = null;
let pipelineActive = false;
let degradedActive = false;
let currentStrategyLevel = 0;
let activeMediaElement: HTMLMediaElement | null = null;
let lastConnectedSrc = '';
const handledElements = new WeakSet<HTMLMediaElement>();

let drmModeActive = false;

let cascadeLock: Promise<void> | null = null;

function isDirectHttpAudio(el: HTMLMediaElement): boolean {
  if (el instanceof HTMLVideoElement) return false;
  const src = el.src || el.currentSrc || '';
  if (src.startsWith('blob:')) return false;
  return src.startsWith('http://') || src.startsWith('https://');
}

function getStrategiesForElement(el: HTMLMediaElement): InterceptionStrategy[] {
  if (isDirectHttpAudio(el)) {
    const caps = probeMedia(el);
    console.log(
      '[Content] %c<audio> + direct HTTP URL detected — Buffer Fetch → Hook → PreClaim → Fallback',
      'color: orange',
      '\nsrc:',
      (el.src || el.currentSrc || '').substring(0, 120),
      '\ncaps:',
      JSON.stringify(caps),
    );
    return [
      createBufferStrategy({ useProxy: needsProxyFetch(caps) }),
      createAudioContextHookStrategy(2500),
      createPreClaimStrategy(),
      createClaimedSourceStrategy(),
      createFallbackStrategy(),
    ];
  }

  console.log(
    '[Content] %c<video> or blob MSE detected — using Direct strategy',
    'color: green',
    '\ntag:',
    el.tagName,
    '\nsrc:',
    (el.src || el.currentSrc || '').substring(0, 120),
  );
  return [
    createDirectStrategy(),
    createClaimedSourceStrategy(),
    createPreClaimStrategy(),
    createAudioContextHookStrategy(),
    createBufferStrategy(),
    createFallbackStrategy(),
  ];
}

const mediaTrackCleanup = new WeakMap<HTMLMediaElement, () => void>();

function toUnavailableReason(failureReason?: string): MetricsUnavailableReason {
  const reason = (failureReason || '').toLowerCase();
  if (reason.includes('cross-origin') || reason.includes('cors')) return 'cross-origin-no-cors';
  if (reason.includes('gesture')) return 'needs-gesture';
  if (reason.includes('tabcapture')) return 'tabcapture-needed';
  return 'unknown';
}

function readTrackSignature(): string {
  const metadata = navigator.mediaSession?.metadata;
  if (!metadata) return '';
  return `${metadata.title}|${metadata.artist}`;
}

function resetTonalityToZero(): void {
  if (useLegacyEngine && audioEngine) {
    if (audioEngine.getState().semitone === 0) return;
    console.log('[Content] Resetting tonality to 0 for the new track');
    audioEngine.setSemitone(0);
    return;
  }
  if (!pipeline || pipeline.getState().semitone === 0) return;
  console.log('[Content] Resetting tonality to 0 for the new track');
  pipeline.resetSemitone();
}

function attachTrackChangeReset(el: HTMLMediaElement): void {
  if (mediaTrackCleanup.has(el)) return;
  let knownSrc = el.currentSrc || el.src || '';
  let knownTrack = readTrackSignature();
  let lastTime = el.currentTime;
  let lastDuration = el.duration;
  const resetForNewTrack = () => {
    knownTrack = readTrackSignature();
    resetTonalityToZero();
    pipeline?.resetAnalysis();
  };
  const onSourceChanged = () => {
    const nextSrc = el.currentSrc || el.src || '';
    if (!nextSrc || nextSrc === 'about:blank' || nextSrc === knownSrc) return;
    knownSrc = nextSrc;
    console.log('[Content] Track changed — re-analyzing BPM/Key:', nextSrc.substring(0, 120));
    resetForNewTrack();
  };
  const onTrackEnded = () => {
    console.log('[Content] Track ended — re-analyzing BPM/Key for the next one');
    resetForNewTrack();
  };
  const trackPoll = setInterval(() => {
    const time = el.currentTime;
    const duration = el.duration;
    const signature = readTrackSignature();
    let isNewTrack = false;
    if (signature && signature !== knownTrack) {
      if (knownTrack) isNewTrack = true;
      knownTrack = signature;
    }
    const durationChanged =
      Number.isFinite(duration) &&
      Number.isFinite(lastDuration) &&
      Math.abs(duration - lastDuration) > 1;
    if (!isNewTrack && lastTime > 10 && time < 2 && durationChanged) isNewTrack = true;
    lastTime = time;
    lastDuration = duration;
    if (!isNewTrack) return;
    console.log('[Content] New track detected — re-analyzing BPM/Key');
    resetForNewTrack();
  }, 2000);
  el.addEventListener('loadstart', onSourceChanged);
  el.addEventListener('emptied', onSourceChanged);
  el.addEventListener('loadedmetadata', onSourceChanged);
  el.addEventListener('ended', onTrackEnded);
  mediaTrackCleanup.set(el, () => {
    clearInterval(trackPoll);
    el.removeEventListener('loadstart', onSourceChanged);
    el.removeEventListener('emptied', onSourceChanged);
    el.removeEventListener('loadedmetadata', onSourceChanged);
    el.removeEventListener('ended', onTrackEnded);
  });
}

function sendDrmMetrics(): void {
  try {
    window.postMessage(
      {
        __tp_metrics: true,
        detail: {
          type: 'METRICS_UPDATE',
          payload: {
            bpm: null,
            key: null,
            bpmStatus: 'unavailable',
            keyStatus: 'unavailable',
            reason: 'tabcapture-needed',
            speedAvailable: false,
          },
        },
      },
      '*',
    );
  } catch {
    // ignore
  }
}

function enterDrmMode(): void {
  if (drmModeActive) return;
  drmModeActive = true;
  console.log('[Content] DRM/EME detected — media untouched, BPM/KEY/EQ via tabCapture');
  sendDrmMetrics();
  try {
    window.dispatchEvent(new CustomEvent('tp-request-bpm-capture', { detail: { reason: 'drm' } }));
  } catch {
    // ignore
  }
}

function handleDrmCommand(params: Record<string, unknown>): void {
  const payload: Record<string, unknown> = {};
  if (typeof params.semitone === 'number') payload.semitone = params.semitone;
  if (typeof params.eqEnabled === 'boolean') payload.eqEnabled = params.eqEnabled;
  if (typeof params.power === 'boolean') payload.processingEnabled = params.power;

  const band = params.eqBand;
  if (band && typeof band === 'object') {
    const { index, gain } = band as { index?: unknown; gain?: unknown };
    if (typeof index === 'number' && typeof gain === 'number') payload.eqBand = { index, gain };
  }

  if (Object.keys(payload).length > 0) {
    console.log('[Content] DRM mode — forwarding to tabCapture engine:', JSON.stringify(payload));
    try {
      document.dispatchEvent(new CustomEvent('tp-tabcapture-command', { detail: payload }));
    } catch {
      // ignore
    }
  }

  if (params.action === 'play' || params.action === 'pause') {
    const media = activeMediaElement || document.querySelector('audio, video');
    if (media) {
      if (params.action === 'play') (media as HTMLMediaElement).play().catch(() => {});
      else (media as HTMLMediaElement).pause();
    }
  }

  if (typeof params.semitone === 'number') {
    chrome?.storage?.local?.set({ popupSemitone: params.semitone });
  }
}

function applyFallback(el: HTMLMediaElement, failureReason?: string): void {
  console.log('[Content] All strategies failed — applying Fallback (Level 5)');
  activeMediaElement = el;
  attachTrackChangeReset(el);
  try {
    el.preservesPitch = false;
  } catch {
    // ignore
  }

  let sourceNode: MediaElementAudioSourceNode | null = null;
  try {
    const ctx = getOrCreateEarlyContext();
    sourceNode = ctx.createMediaElementSource(el);
    console.log('[DEBUG] applyFallback: createMediaElementSource succeeded');
  } catch (e) {
    console.warn('[DEBUG] applyFallback: createMediaElementSource failed:', (e as Error).message);
  }

  pipeline?.connect(sourceNode, el);
  pipeline?.setStrategyLevel(5);
  if (!sourceNode) {
    pipeline?.setAnalysisUnavailable(toUnavailableReason(failureReason));
  }
  pipelineActive = true;
  degradedActive = !sourceNode;
  currentStrategyLevel = 5;
  lastConnectedSrc = el.src || el.currentSrc || '';
  handledElements.add(el);

  const src = el.src || el.currentSrc || '';
  if (src.startsWith('http://') || src.startsWith('https://')) {
    notifyPopupTabCaptureNeeded(el);
  }
}

function notifyPopupTabCaptureNeeded(el: HTMLMediaElement): void {
  try {
    console.log(
      '[Content] Notifying popup: TabCapture needed for',
      (el.src || el.currentSrc || '').substring(0, 120),
    );
    chrome.runtime.sendMessage({
      type: 'tabcapture-needed',
      url: (el.src || el.currentSrc || '').substring(0, 200),
    });
  } catch {
    // ignore
  }
}

async function isProtectedMediaAsync(el: HTMLMediaElement): Promise<boolean> {
  if (isProtectedMedia(el)) return true;
  const src = el.src || el.currentSrc || '';
  if (!src.startsWith('blob:')) return false;

  const deadline = Date.now() + 500;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (isProtectedMedia(el)) {
      console.log('[Content] blob stream became protected (MediaKeys detected)');
      return true;
    }
  }
  return false;
}

async function tryCascadeStrategies(
  el: HTMLMediaElement,
  strategies: InterceptionStrategy[],
): Promise<void> {
  if (await isProtectedMediaAsync(el)) {
    activeMediaElement = el;
    handledElements.add(el);
    enterDrmMode();
    return;
  }

  if (cascadeLock) {
    console.log('[Content] Cascade running, waiting...');
    await cascadeLock;
    if (pipelineActive && el === activeMediaElement) {
      console.log('[Content] Cascade completed for same element, skipping duplicate');
      return;
    }
  }

  if (handledElements.has(el) && pipelineActive && el !== activeMediaElement) {
    console.log('[Content] Element already handled, skipping cascade');
    return;
  }

  if (pipelineActive && el === activeMediaElement) {
    const currentSrc = el.src || el.currentSrc || '';
    if (currentSrc && currentSrc !== lastConnectedSrc) {
      console.log('[Content] Same element but src changed — stopping & muting');
      lastConnectedSrc = currentSrc;
      pipelineActive = false;
      pipeline?.stopCurrentAudio();
      try {
        (el as HTMLAudioElement).muted = true;
      } catch {}
    } else {
      console.log('[Content] Pipeline already active on same element, skipping cascade');
      return;
    }
  }

  if (pipelineActive && el !== activeMediaElement) {
    console.log('[Content] New media element detected, reconnecting pipeline');
    if (activeMediaElement) {
      try {
        activeMediaElement.muted = true;
      } catch {}
    }
    pipeline?.stopCurrentAudio();
    pipelineActive = false;
    activeMediaElement = null;
  }

  console.log('[Content] Starting cascade with', strategies.length, 'strategies');
  let resolveLock: () => void;
  let lastFailureReason: string | undefined;
  cascadeLock = new Promise<void>((r) => {
    resolveLock = r;
  });

  for (const strategy of strategies) {
    if (pipelineActive) {
      resolveLock!();
      cascadeLock = null;
      return;
    }

    console.log('[Content] Trying', strategy.name, '(Level', strategy.level, ')');

    try {
      const result = await strategy.detect(el);

      console.log(
        '[Content]',
        strategy.name,
        '→',
        result.success ? '%cSUCCESS' : '%cFAILED',
        result.success ? 'color: green' : 'color: red',
        result.reason ? '| reason: ' + result.reason : '',
        result.nextLevel !== undefined ? '| nextLevel: ' + result.nextLevel : '',
      );

      if (result.success) {
        console.log(
          '[Content] %c✓ Pipeline connected via',
          strategy.name,
          '(Level',
          strategy.level,
          ')',
          'color: green; font-weight: bold',
        );
        pipeline?.connect(result.sourceNode ?? null, el);
        pipeline?.setStrategyLevel(strategy.level);
        if (result.degraded) {
          pipeline?.setAnalysisUnavailable(toUnavailableReason(result.reason));
        }
        pipelineActive = true;
        degradedActive = result.degraded === true;
        currentStrategyLevel = strategy.level;
        activeMediaElement = el;
        attachTrackChangeReset(el);
        lastConnectedSrc = el.src || el.currentSrc || '';
        handledElements.add(el);
        resolveLock!();
        cascadeLock = null;
        setTimeout(() => {
          console.log('[Content] Cascade success — resetting tonality to 0');
          resetTonalityToZero();
        }, 100);
        return;
      }
      lastFailureReason = result.reason;
    } catch (err) {
      console.warn('[Content]', strategy.name, 'threw:', err);
      lastFailureReason = (err as Error)?.message;
      continue;
    }
  }

  if (!pipelineActive) {
    applyFallback(el, lastFailureReason);
  }
  resolveLock!();
  cascadeLock = null;
}

document.addEventListener('transpose-dispatch-controls-to-content', ((event: CustomEvent) => {
  const msg = event.detail;
  console.log(
    '[DEBUG] content.ts received dispatch:',
    msg
      ? JSON.stringify({
          command: msg.command,
          hasSpeed: msg.speed !== undefined,
          hasSemitone: msg.semitone !== undefined,
        })
      : 'NULL',
  );
  if (!msg || typeof msg !== 'object') return;
  const { command, ...params } = msg;

  if (drmModeActive) {
    handleDrmCommand(params as Record<string, unknown>);
    return;
  }

  if (useLegacyEngine && audioEngine) {
    if (typeof params.power === 'boolean') audioEngine.setProcessingEnabled(params.power);
    if (params.speed !== undefined) audioEngine.setSpeed(params.speed);
    if (params.semitone !== undefined) audioEngine.setSemitone(params.semitone);
    if (params.pitch !== undefined) audioEngine.setPitch(params.pitch);
    if (params.formant !== undefined) audioEngine.setFormant(params.formant);
    if (params.loopMode !== undefined) audioEngine.setLoopMode(params.loopMode);
    if (params.varispeed !== undefined) audioEngine.setVarispeed(params.varispeed);
    if (params.eqEnabled !== undefined) audioEngine.setEqEnabled(params.eqEnabled);
    if (params.eqBand !== undefined) {
      const { index, gain } = params.eqBand as { index: number; gain: number };
      audioEngine.setEqBand(index, gain);
    }
    chrome?.storage?.local?.set({
      popupSpeed: audioEngine.getState().speed ?? 1,
      popupSemitone: audioEngine.getState().semitone ?? 0,
      popupMasterTempo: false,
    });
    return;
  }

  if (!pipeline) pipeline = createPipeline();

  console.log(
    '[Content] Received command from popup:',
    JSON.stringify({ command, ...params }),
    '| strategyLevel:',
    currentStrategyLevel,
  );

  if (typeof params.power === 'boolean') pipeline.setProcessingEnabled(params.power);
  if (params.speed !== undefined) {
    pipeline.setSpeed(params.speed);
    const media = activeMediaElement || document.querySelector('audio, video');
    if (media && pipeline.isProcessingEnabled()) {
      try {
        media.playbackRate = Math.max(0.25, Math.min(16, params.speed));
      } catch {
        // ignore
      }
    }
  }
  if (params.semitone !== undefined) {
    console.log('[Content] Applying semitone:', params.semitone);
    pipeline.setSemitone(params.semitone);
  }
  if (params.pitch !== undefined) pipeline.setPitch(params.pitch);
  if (params.formant !== undefined) pipeline.setFormant(params.formant);
  if (params.loopMode !== undefined) pipeline.setLoopMode(params.loopMode);
  if (params.varispeed !== undefined) pipeline.setVarispeed(params.varispeed);
  if (params.eqEnabled !== undefined) pipeline.setEqEnabled(params.eqEnabled);
  if (params.masterTempo !== undefined) pipeline.setMasterTempo(params.masterTempo);
  if (params.eqBand !== undefined) {
    const { index, gain } = params.eqBand as { index: number; gain: number };
    pipeline.setEqBand(index, gain);
  }
  if (command === 'transport') {
    document.querySelectorAll('video, audio').forEach((el) => {
      if (params.action === 'play') (el as HTMLMediaElement).play().catch(() => {});
      else if (params.action === 'pause') (el as HTMLMediaElement).pause();
    });
  }

  if (
    params.speed !== undefined ||
    params.semitone !== undefined ||
    params.masterTempo !== undefined
  ) {
    chrome?.storage?.local?.set({
      popupSpeed: pipeline?.getState().speed ?? 1,
      popupSemitone: pipeline?.getState().semitone ?? 0,
      popupMasterTempo: pipeline?.getState().masterTempo ?? false,
    });
  }
}) as EventListener);

if (!(window as any)[INIT_FLAG]) {
  (window as any)[INIT_FLAG] = true;

  if (!isBlockedUrl(window.location.href)) {
    if (useLegacyEngine) {
      console.log('[Content] Beatport detected — using legacy AudioEngine');
      audioEngine = createAudioEngine();
      (window as any).___tp_audioEngine = audioEngine;
    } else {
      console.log('[Content] Universal pipeline mode — detecting media elements');
      console.log('[DEBUG] Page URL:', window.location.href);
      installDrmGuard();
      installPlayTrap();
      installClaimedSourceRegistry();
      getOrCreateEarlyContext();
      pipeline = createPipeline();
      window.addEventListener('tp-media-play', ((event: CustomEvent) => {
        const el = event.detail as HTMLMediaElement;
        if (!el) return;
        if (!degradedActive && (pipelineActive || handledElements.has(el))) return;
        console.log('[Content] Media started playing — cascading for this element');
        tryCascadeStrategies(el, getStrategiesForElement(el));
      }) as EventListener);

      const detector = createMediaDetector();
      detector.onElement((el) => {
        console.log(
          '[DEBUG] detector.onElement fired:',
          'tag=' + el.tagName,
          'src=' + ((el.src || el.currentSrc || '').substring(0, 120) || '(empty)'),
          'readyState=' + el.readyState,
          'paused=' + el.paused,
          'duration=' + el.duration,
        );
        if (el.paused && !hasPlayed(el)) {
          console.log('[Content] Skipping paused preload element — waiting for playback');
          return;
        }

        const strategies = getStrategiesForElement(el);
        tryCascadeStrategies(el, strategies);
      });
      detector.start();
    }

    try {
      chrome.runtime
        .sendMessage({
          type: 'enable-tab-connect',
          url: window.location.href,
          title: document.title,
        })
        .catch(() => {});
    } catch {
      // ignore
    }
  }
}
