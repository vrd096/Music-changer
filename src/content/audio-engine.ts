import { getAdapter, type PlatformAdapter } from './platform-adapters';
import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import { DEFAULT_EQ_BANDS, type EqBand } from '../shared/types';
import { parseHttpsMediaUrl } from '../shared/media-url';
import {
  isBeatport,
  logError,
  hasValidSource,
  waitForSource,
  pendingMediaElements,
  setMediaElementHandler,
} from './media-detection';
import { BpmAnalyzer } from './processing/bpm-analyzer';
import { KeyAnalyzer } from './processing/key-analyzer';
import type { BpmResult } from './processing/bpm-analyzer';
import type { KeyResult } from './processing/key-analyzer';

function isPageUrlAsSrc(el: HTMLMediaElement): boolean {
  if (!el.src) return false;
  try {
    const srcUrl = new URL(el.src);
    const pageUrl = new URL(window.location.href);
    return (
      srcUrl.href === pageUrl.href ||
      (srcUrl.origin === pageUrl.origin && srcUrl.pathname === pageUrl.pathname)
    );
  } catch {
    return false;
  }
}

function isVibesFastActive(): boolean {
  for (const audio of document.querySelectorAll<HTMLAudioElement>('audio')) {
    if (isPageUrlAsSrc(audio)) return true;
  }
  return false;
}

function getAudioEngine(): AudioEngineAPI | null {
  return (window as any).___tp_audioEngine || null;
}

function watchBeatportElement(el: HTMLMediaElement): void {
  let urlDetected = false,
    _preparingBeatport = false,
    _pendingPlay = false,
    _pollForUrl: (() => void) | null = null;
  const engine = getAudioEngine();
  try {
    el.crossOrigin = 'anonymous';
  } catch {}
  const originalPlay = el.play.bind(el);
  let _playRequested = false;
  let _userGestureCtx: AudioContext | null = null;
  el.play = function (): Promise<void> {
    const src = el.src || el.currentSrc || el.getAttribute('src') || '';
    if (src.includes('geo-samples.beatport.com')) return originalPlay();
    _playRequested = true;
    _pendingPlay = true;
    if (!_userGestureCtx) {
      try {
        _userGestureCtx = new AudioContext({ sampleRate: 44100 });
        (window as any).___tp_earlyContext = _userGestureCtx;
        console.log('[Content] Beatport: created AudioContext with user gesture');
      } catch {}
    }
    if (_userGestureCtx && _userGestureCtx.state === 'suspended') {
      _userGestureCtx.resume();
      console.log('[Content] Beatport: resumed AudioContext in play() handler');
    }
    console.log('[Content] Beatport: play() intercepted, src not ready yet, deferring play');
    return Promise.resolve();
  };
  const onTrackChange = () => {
    const src = el.src || el.currentSrc || el.getAttribute('src') || '';
    if (src.includes('geo-samples.beatport.com')) {
      console.log('[Content] Beatport: track change detected, src:', src);
      _preparingBeatport = false;
      try {
        el.volume = 0;
        el.muted = true;
      } catch {}
      if (engine) engine.resetBeatportState();
      if (_pendingPlay && engine) {
        _pendingPlay = false;
        _preparingBeatport = true;
        console.log('[Content] Beatport: pending play detected in trackChange');
        engine.prepareBeatportAudio(src);
      }
    }
  };
  const startUrlPolling = () => {
    if (_pollForUrl) return;
    let attempts = 0;
    const maxAttempts = 50;
    const check = () => {
      attempts++;
      const src = el.src || el.currentSrc || el.getAttribute('src') || '';
      if (src.includes('geo-samples.beatport.com')) {
        _pollForUrl = null;
        _pendingPlay = false;
        _preparingBeatport = true;
        if (engine) engine.prepareBeatportAudio(src);
        return;
      }
      if (attempts >= maxAttempts) {
        _pollForUrl = null;
        console.log('[Content] Beatport: URL polling timeout');
        return;
      }
      _pollForUrl = setTimeout(check, 200) as unknown as () => void;
    };
    _pollForUrl = setTimeout(check, 200) as unknown as () => void;
  };
  const stopUrlPolling = () => {
    if (_pollForUrl) {
      clearTimeout(_pollForUrl as unknown as number);
      _pollForUrl = null;
    }
  };
  const onPlay = () => {
    const src = el.src || el.currentSrc || el.getAttribute('src') || '';
    if (engine && !_preparingBeatport) {
      if (src.includes('geo-samples.beatport.com')) {
        _preparingBeatport = true;
        _pendingPlay = false;
        stopUrlPolling();
        if (!(window as any).___tp_earlyContext) {
          (window as any).___tp_earlyContext = new AudioContext({ sampleRate: 44100 });
          console.log('[Content] Beatport: created AudioContext in onPlay (user gesture)');
        }
        engine.prepareBeatportAudio(src);
      } else {
        _pendingPlay = true;
        console.log('[Content] Beatport: play but no real URL yet');
        startUrlPolling();
      }
    }
  };
  const onPause = () => {
    if (engine) {
      engine.pauseBeatportPlayback();
      _preparingBeatport = false;
      stopUrlPolling();
    }
  };
  const onSeeked = () => {
    if (engine && engine.isBeatportBufferPlaying()) {
      engine.seekBeatportPlayback(el.currentTime);
    }
  };
  el.addEventListener('play', onPlay);
  el.addEventListener('playing', onPlay);
  el.addEventListener('pause', onPause);
  el.addEventListener('seeked', onSeeked);
  el.addEventListener('loadstart', onTrackChange);
  const interval = setInterval(() => {
    const src = el.src || el.currentSrc || el.getAttribute('src') || '';
    if (src.includes('geo-samples.beatport.com') && !urlDetected) {
      urlDetected = true;
      clearInterval(interval);
      if (engine) engine.attachToMedia(el, true);
      if (_pendingPlay && !_preparingBeatport && engine) {
        _pendingPlay = false;
        _preparingBeatport = true;
        engine.prepareBeatportAudio(src);
      }
      if (_playRequested) {
        _playRequested = false;
        originalPlay().catch(() => {});
      }
    }
  }, 200);
  setTimeout(() => {
    clearInterval(interval);
    if (!urlDetected) console.log('[Content] Beatport watch: timeout');
  }, 30000);
}

interface AudioEngineState {
  speed: number;
  semitone: number;
  pitch: number;
  formant: number;
  loopMode: 'off' | 'loop' | 'loop-one';
  varispeed: boolean;
  eqEnabled: boolean;
}
const DEFAULT_STATE: AudioEngineState = {
  speed: 1,
  semitone: 0,
  pitch: 0,
  formant: 0,
  loopMode: 'off',
  varispeed: false,
  eqEnabled: false,
};

export interface AudioEngineAPI {
  setSpeed(speed: number): void;
  setSemitone(semitone: number): void;
  setPitch(pitch: number): void;
  setFormant(formant: number): void;
  setLoopMode(mode: 'off' | 'loop' | 'loop-one'): void;
  setVarispeed(varispeed: boolean): void;
  setEqEnabled(enabled: boolean): void;
  setEqBand(index: number, gain: number): void;
  setProcessingEnabled(enabled: boolean): void;
  attachToMedia(element: HTMLMediaElement, skipAudioWorklet?: boolean): void;
  prepareBeatportAudio(url: string): void;
  pauseBeatportPlayback(): void;
  seekBeatportPlayback(newTime: number): void;
  isBeatportBufferPlaying(): boolean;
  resetBeatportState(): void;
  getState(): AudioEngineState;
  destroy(): void;
}

export function createAudioEngine(): AudioEngineAPI {
  const state: AudioEngineState = { ...DEFAULT_STATE };
  let mediaElement: HTMLMediaElement | null = null;
  let audioContext: AudioContext | null = null;
  let sourceNode: MediaElementAudioSourceNode | null = null;
  let tpWorkletNode: AudioWorkletNode | null = null;
  let stWorkletNode: AudioWorkletNode | null = null;
  let gainNode: GainNode | null = null;
  let isTpReady = false,
    isStReady = false;
  let workletInitPromise: Promise<void> | null = null;
  let isDestroyed = false;
  let findMediaInterval: ReturnType<typeof setInterval> | null = null;
  let mutationObserver: MutationObserver | null = null;
  const currentAdapter: PlatformAdapter = getAdapter();
  let skipAudioWorklet = false;
  let processingEnabled = true;
  const eqFilters: BiquadFilterNode[] = [];
  const eqBands: EqBand[] = DEFAULT_EQ_BANDS.map((b) => ({ ...b }));
  let bufferSource: AudioBufferSourceNode | null = null;
  let _beatportAudioBuffer: AudioBuffer | null = null;
  let _beatportStartOffset = 0,
    _beatportStartTime = 0;
  let _lastKnownSrc = '';
  let _isBufferPlaying = false,
    _isBeatportSeeking = false;

  let bpmAnalyzer: BpmAnalyzer | null = null;
  let keyAnalyzer: KeyAnalyzer | null = null;
  let captureNode: AudioWorkletNode | null = null;
  let captureReady = false;

  let lastBpm: number | null = null;
  let lastKey: string | null = null;
  let bpmKeyCaptureRequested = false;

  function requestBpmKeyCapture(): void {
    if (bpmKeyCaptureRequested) return;
    bpmKeyCaptureRequested = true;
    window.dispatchEvent(new CustomEvent('tp-request-bpm-capture', { detail: {} }));
  }

  function sendMetricsUpdate(): void {
    const msg = {
      type: 'METRICS_UPDATE',
      payload: { bpm: lastBpm, key: lastKey, isCapturing: true },
    };
    window.postMessage({ __tp_metrics: true, detail: msg }, '*');
    try {
      chrome.runtime?.sendMessage(msg);
    } catch {
      /* ignore */
    }
  }

  function sendBpmResult(result: BpmResult): void {
    lastBpm = result.bpm;
    console.log('[AudioEngine] sendBpmResult, bpm=', lastBpm, 'key=', lastKey);
    sendMetricsUpdate();
  }

  function sendKeyResult(result: KeyResult): void {
    lastKey = result.key;
    console.log('[AudioEngine] sendKeyResult, bpm=', lastBpm, 'key=', lastKey);
    sendMetricsUpdate();
  }

  async function initBpmKeyAnalyzers(ctx: AudioContext): Promise<void> {
    if (captureReady) return;
    console.log('[AudioEngine] initBpmKeyAnalyzers: called');

    const extOrigin =
      (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : '') ||
      document.documentElement.dataset.tpExtensionOrigin ||
      '';
    if (!extOrigin) {
      console.warn('[AudioEngine] initBpmKeyAnalyzers: no extOrigin');
      return;
    }

    try {
      console.log('[AudioEngine] initBpmKeyAnalyzers: loading capture-processor.js...');
      await ctx.audioWorklet.addModule(extOrigin + 'capture-processor.js');
      console.log('[AudioEngine] initBpmKeyAnalyzers: capture-processor.js loaded OK');
    } catch (err) {
      console.warn('[AudioEngine] capture-processor.js load failed:', err);
      return;
    }

    captureNode = new AudioWorkletNode(ctx, 'capture-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
    });
    console.log('[AudioEngine] initBpmKeyAnalyzers: captureNode created');

    // Подключаем текущий bufferSource к captureNode (если уже играет)
    if (bufferSource && _isBufferPlaying) {
      try {
        bufferSource.connect(captureNode);
        console.log('[AudioEngine] initBpmKeyAnalyzers: existing bufferSource → captureNode');
      } catch (err) {
        console.warn('[AudioEngine] initBpmKeyAnalyzers: bufferSource → captureNode failed:', err);
      }
    }

    if (!bpmAnalyzer) {
      bpmAnalyzer = new BpmAnalyzer(ctx.sampleRate, 1.5);
      bpmAnalyzer.setCallback((result) => {
        console.log('[AudioEngine] BPM callback:', result);
        sendBpmResult(result);
      });
      console.log(
        '[AudioEngine] initBpmKeyAnalyzers: BpmAnalyzer created, sampleRate=' + ctx.sampleRate,
      );
    }
    if (!keyAnalyzer) {
      keyAnalyzer = new KeyAnalyzer(ctx.sampleRate);
      keyAnalyzer.setCallback((result) => {
        console.log('[AudioEngine] KEY callback:', result);
        sendKeyResult(result);
      });
      keyAnalyzer.start();
      console.log('[AudioEngine] initBpmKeyAnalyzers: KeyAnalyzer created and started');
    }

    let chunkCount = 0;
    captureNode.port.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'audio' && event.data.samples instanceof Float32Array) {
        chunkCount++;
        if (chunkCount <= 3 || chunkCount % 50 === 0) {
          console.log(
            '[AudioEngine] capture chunk #' + chunkCount + ' len=' + event.data.samples.length,
          );
        }
        bpmAnalyzer?.addChunk(event.data.samples);
        keyAnalyzer?.addChunk(event.data.samples);
      }
    };

    captureReady = true;
    console.log('[AudioEngine] initBpmKeyAnalyzers: DONE');
  }

  console.log(`[Content] Platform adapter: ${currentAdapter.platform}`);

  const isYouTubeSoundEffect = (mediaElement: HTMLMediaElement): boolean => {
    if (!(mediaElement instanceof HTMLAudioElement)) return false;
    const srcAttr = mediaElement.getAttribute('src') || '',
      srcProp = mediaElement.src || '';
    return srcAttr.includes('/s/search/audio/') || srcProp.includes('/s/search/audio/');
  };

  setMediaElementHandler((el: HTMLMediaElement) => {
    if (isBeatport) {
      try {
        el.volume = 0;
        el.muted = true;
      } catch {}
      hijackPlaybackRate(el, state.speed);
      watchBeatportElement(el);
      return;
    }
    if (mediaElement) return;
    if (isYouTubeSoundEffect(el)) return;
    if (hasValidSource(el)) {
      attachToMedia(el);
      return;
    }
    pendingMediaElements.push(el);
    waitForSource(el, (readyEl: HTMLMediaElement) => {
      const index = pendingMediaElements.indexOf(readyEl);
      if (index !== -1) pendingMediaElements.splice(index, 1);
      if (!mediaElement) {
        if (!isYouTubeSoundEffect(readyEl)) attachToMedia(readyEl);
      }
    });
  });

  if (!isBeatport) {
    initMediaDetection();
    setTimeout(() => {
      if (!mediaElement) findMediaElement();
    }, 500);
  }

  function hijackPlaybackRate(el: HTMLMediaElement, speed: number): void {
    const clampedSpeed = Math.max(0.25, Math.min(16, speed));
    if (!isBeatport) {
      el.playbackRate = clampedSpeed;
      return;
    }
    if ((el as any).__tp_playbackRateHijacked) {
      (el as any).__tp_playbackRateValue = clampedSpeed;
      try {
        el.playbackRate = clampedSpeed;
      } catch {}
      return;
    }
    const nativeDescriptor = (window as any).___tp_nativePlaybackRateDescriptor as
      | PropertyDescriptor
      | undefined;
    (el as any).__tp_playbackRateHijacked = true;
    (el as any).__tp_playbackRateValue = clampedSpeed;
    Object.defineProperty(el, 'playbackRate', {
      get(): number {
        return (this as any).__tp_playbackRateValue ?? 1;
      },
      set(value: number) {
        (this as any).__tp_playbackRateValue = value;
        if (nativeDescriptor?.set) nativeDescriptor.set.call(this, value);
      },
      configurable: true,
      enumerable: true,
    });
    try {
      el.playbackRate = clampedSpeed;
    } catch {}
  }

  function applyPlaybackRate(speed: number): void {
    if (!mediaElement) return;
    const targetSpeed = processingEnabled ? speed : 1;
    const clampedSpeed = Math.max(0.25, Math.min(16, targetSpeed));
    mediaElement.playbackRate = clampedSpeed;
    applyPitchState();
    if (mediaElement) hijackPlaybackRate(mediaElement, targetSpeed);
  }
  function applyLoopMode(mode: 'off' | 'loop' | 'loop-one'): void {
    if (mediaElement) mediaElement.loop = mode === 'loop' || mode === 'loop-one';
  }

  function _setAudioParam(node: AudioWorkletNode | null, name: string, value: number): void {
    if (!node) return;
    const param = node.parameters.get(name);
    if (param) param.value = value;
  }

  function applyPitchState(): void {
    const semitone = processingEnabled ? state.semitone || 0 : 0;
    const speed = processingEnabled ? state.speed || 1 : 1;

    if (tpWorkletNode) {
      const stNode = tpWorkletNode as SoundTouchNode;
      const prevPitch = stNode.pitchSemitones.value;
      const prevRate = stNode.playbackRate.value;
      stNode.pitchSemitones.value = semitone;
      stNode.playbackRate.value = speed;
      console.log(
        '[AudioEngine] applyPitchState:',
        'pitch',
        prevPitch,
        '→',
        semitone,
        '| rate',
        prevRate,
        '→',
        speed,
        '| userSemitone:',
        state.semitone,
        '| userSpeed:',
        state.speed,
      );
    } else if (semitone !== 0) {
      console.log('[AudioEngine] Varispeed pitch:', semitone, '(no worklet)');
    } else {
      console.log('[AudioEngine] applyPitchState: no worklet, semitone=0 — SKIPPED');
    }
  }

  function sendStateUpdate(): void {
    try {
      window.dispatchEvent(
        new CustomEvent('tp-command', {
          detail: {
            sender: 'content',
            command: 'set-from-content',
            speed: state.speed,
            semitone: state.semitone,
            pitch: state.pitch,
            formant: state.formant,
            loopMode: state.loopMode,
            varispeed: state.varispeed,
            eqEnabled: state.eqEnabled,
            eqBands,
          },
        }),
      );
    } catch {}
  }

  function findMediaElement(): void {
    for (let i = pendingMediaElements.length - 1; i >= 0; i--) {
      const pending = pendingMediaElements[i];
      if (hasValidSource(pending)) {
        pendingMediaElements.splice(i, 1);
        attachToMedia(pending);
        return;
      }
    }
    const el = currentAdapter.findMedia();
    if (el && el !== mediaElement) attachToMedia(el);
  }

  function initMediaDetection(): void {
    findMediaElement();
    mutationObserver = new MutationObserver(() => {
      if (!mediaElement) findMediaElement();
    });
    const so = () => {
      if (document.body)
        mutationObserver?.observe(document.body, { childList: true, subtree: true });
      else
        document.addEventListener(
          'DOMContentLoaded',
          () => {
            if (document.body && mutationObserver)
              mutationObserver.observe(document.body, { childList: true, subtree: true });
          },
          { once: true },
        );
    };
    so();
    findMediaInterval = setInterval(() => {
      if (!mediaElement) findMediaElement();
    }, 2000);
  }

  function _ensureEqChain(): void {
    if (!audioContext || !gainNode) return;
    if (eqFilters.length === 0) {
      for (const band of eqBands) {
        const filter = audioContext.createBiquadFilter();
        filter.type = band.type;
        filter.frequency.value = band.frequency;
        filter.gain.value = band.gain;
        filter.Q.value = band.Q;
        eqFilters.push(filter);
      }
      if (eqFilters.length === 0) return;
      for (let i = 0; i < eqFilters.length - 1; i++) eqFilters[i].connect(eqFilters[i + 1]);
      eqFilters[eqFilters.length - 1].connect(gainNode);
    }
    const worklet = tpWorkletNode || stWorkletNode;
    if (worklet) {
      try {
        worklet.disconnect();
      } catch {}
      worklet.connect(eqFilters[0]);
    } else if (!isBeatport && sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {}
      sourceNode.connect(eqFilters[0]);
    }
  }

  function _applyEqState(): void {
    for (let i = 0; i < eqFilters.length && i < eqBands.length; i++)
      eqFilters[i].gain.value = processingEnabled && state.eqEnabled ? eqBands[i].gain : 0;
  }

  async function initAudioWorklet(): Promise<void> {
    if (workletInitPromise) return workletInitPromise;
    workletInitPromise = _initAudioWorklet();
    return workletInitPromise;
  }

  function _rerouteBeatportIfNeeded(): void {
    if (!isBeatport || !_isBufferPlaying || !_beatportAudioBuffer) return;
    let ctx = (window as any).___tp_earlyContext as AudioContext | undefined;
    if (!ctx) {
      ctx = new AudioContext({ sampleRate: 44100 });
      (window as any).___tp_earlyContext = ctx;
    }
    const worklet = tpWorkletNode || stWorkletNode;
    if (!worklet) return;
    console.log('[AudioEngine] Rerouting Beatport BufferSource through worklet');

    // Stop current direct-to-destination playback
    if (bufferSource) {
      bufferSource.onended = null;
      try {
        bufferSource.stop();
        bufferSource.disconnect();
      } catch {}
      bufferSource = null;
    }

    // Create new BufferSource connected through worklet
    const newSrc = ctx.createBufferSource();
    newSrc.buffer = _beatportAudioBuffer;
    newSrc.playbackRate.value = _getBeatportPlaybackRate();
    newSrc.connect(worklet);
    if (captureNode) {
      try {
        newSrc.connect(captureNode);
      } catch {
        /* ignore */
      }
    }
    applyPitchState();
    const elapsed = ctx.currentTime - _beatportStartTime;
    const newOff = Math.max(0, _beatportStartOffset + elapsed);
    newSrc.start(0, newOff >= (_beatportAudioBuffer?.duration ?? 0) ? 0 : newOff);
    bufferSource = newSrc;
    _isBufferPlaying = true;
    _beatportStartTime = ctx.currentTime;
    _beatportStartOffset = newOff;
    newSrc.onended = () => {
      if (!_isBeatportSeeking) {
        _isBufferPlaying = false;
        bufferSource = null;
      }
    };
  }

  async function _initAudioWorklet(): Promise<void> {
    if (!mediaElement && !isBeatport) {
      workletInitPromise = null;
      return;
    }
    try {
      // Try chrome.runtime.getURL first, fallback to DOM attribute from dispatcher
      const extOrigin: string =
        (typeof chrome !== 'undefined' && chrome.runtime?.getURL
          ? chrome.runtime.getURL('')
          : '') ||
        document.documentElement.dataset.tpExtensionOrigin ||
        '';
      if (!extOrigin) {
        console.warn('[Content] Extension origin not available');
        workletInitPromise = null;
        return;
      }
      const rgu = (path: string) => extOrigin + path;
      if (!audioContext) {
        const ec = (window as any).___tp_earlyContext;
        audioContext = ec || new AudioContext();
        (window as any).___tp_earlyContext = audioContext;
        if (ec) console.log('[Content] Using early AudioContext');
        else console.log('[Content] Created new AudioContext');
      }
      if (audioContext?.state === 'suspended') await audioContext.resume();
      const ctx = audioContext;
      if (!ctx) {
        workletInitPromise = null;
        return;
      }
      if (!gainNode) {
        gainNode = ctx.createGain();
        gainNode.gain.value = 1;
        gainNode.connect(ctx.destination);
      }
      if (!sourceNode && !isBeatport) {
        try {
          sourceNode = ctx.createMediaElementSource(mediaElement!);
        } catch (e) {
          // Media element already connected to another AudioContext (e.g. SoundCloud)
          console.warn(
            '[AudioEngine] createMediaElementSource failed — falling back to playbackRate only:',
            (e as Error).message,
          );
          isTpReady = true;
          isStReady = true;
          workletInitPromise = null;
          return;
        }
      }
      // SoundTouchJS AudioWorklet (MPL-2.0 license)
      if (!isTpReady) {
        try {
          await SoundTouchNode.register(ctx, rgu('soundtouch-processor.js'));
          console.log('[AudioEngine] soundtouch-processor.js registered');

          tpWorkletNode = new SoundTouchNode({ context: ctx });

          // Connect audio graph
          if (sourceNode) {
            sourceNode.disconnect();
            sourceNode.connect(tpWorkletNode);
            tpWorkletNode.connect(gainNode!);
            console.log('[AudioEngine] SoundTouchJS: sourceNode → processor → gainNode');
          } else if (isBeatport) {
            tpWorkletNode.connect(gainNode!);
            console.log('[AudioEngine] SoundTouchJS: Beatport mode → gainNode');
          } else {
            tpWorkletNode.connect(gainNode!);
            console.log('[AudioEngine] SoundTouchJS: → gainNode');
          }

          isTpReady = true;
          isStReady = true;
          stWorkletNode = tpWorkletNode;
          console.log('[AudioEngine] SoundTouchJS processor ready');
          applyPitchState();
          _rerouteBeatportIfNeeded();
        } catch (err) {
          console.warn('[Content] SoundTouchJS setup failed, falling back to varispeed:', err);
          isTpReady = true;
          isStReady = true;
          workletInitPromise = null;
        }
      }
      _ensureEqChain();
      applyPitchState();
    } catch (err) {
      logError('Content', 'AudioWorklet init failed', err);
      workletInitPromise = null;
    }
  }

  function attachToMedia(element: HTMLMediaElement, skp = false): void {
    if (mediaElement === element) return;
    mediaElement = element;
    skipAudioWorklet = skp;
    // Prevent browser from auto-compensating pitch on playbackRate change
    // (conflicts with SoundTouchJS Master Tempo)
    try {
      element.preservesPitch = false;
    } catch {}
    if (!skp) {
      applyPlaybackRate(state.speed);
      applyLoopMode(state.loopMode);
    }
    const nw =
      state.semitone !== 0 || state.pitch !== 0 || state.formant !== 0 || state.speed !== 1;
    if (!skp && nw) initAudioWorklet();
    if (!skp)
      element.addEventListener('play', () => {
        if (nw) initAudioWorklet();
        applyPlaybackRate(state.speed);
      });
    sendStateUpdate();
  }

  function setSpeed(speed: number): void {
    state.speed = speed;
    applyPlaybackRate(speed);
    const rgu =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL.bind(chrome.runtime)
        : null;
    if (isBeatport) {
      initAudioWorklet();
    } else if (speed !== 1 && !skipAudioWorklet && rgu) {
      initAudioWorklet();
    }
    applyPitchState();
    sendStateUpdate();
    if (isBeatport && bufferSource && _isBufferPlaying) {
      _updateBeatportPlaybackRate();
    }
    if (isBeatport && mediaElement && processingEnabled) {
      [100, 300, 800, 2000].forEach((d) =>
        setTimeout(() => {
          if (mediaElement && state.speed === speed && processingEnabled) {
            hijackPlaybackRate(mediaElement, speed);
            mediaElement.playbackRate = Math.max(0.25, Math.min(16, speed));
          }
        }, d),
      );
    }
  }
  function _getBeatportPlaybackRate(): number {
    if (!processingEnabled) return 1;
    const hasWorklet = !!tpWorkletNode;
    if (hasWorklet) {
      const rate = Math.max(0.25, Math.min(16, state.speed || 1));
      console.log('[AudioEngine] _getBeatportPlaybackRate: worklet=YES →', rate);
      return rate;
    }
    const pitchRatio = Math.pow(2, (state.semitone || 0) / 12);
    const rate = Math.max(0.25, Math.min(16, (state.speed || 1) * pitchRatio));
    console.log(
      '[AudioEngine] _getBeatportPlaybackRate: worklet=NO →',
      rate,
      '(pitchRatio:',
      pitchRatio.toFixed(4),
      ')',
    );
    return rate;
  }

  function _updateBeatportPlaybackRate(): void {
    const rate = _getBeatportPlaybackRate();
    console.log(
      '[AudioEngine] _updateBeatportPlaybackRate: isBeatport=',
      isBeatport,
      'hasBuffer=',
      !!bufferSource,
      'isPlaying=',
      _isBufferPlaying,
      'rate=',
      rate,
      'semitone=',
      state.semitone,
      'speed=',
      state.speed,
    );
    if (isBeatport && bufferSource && _isBufferPlaying) {
      bufferSource.playbackRate.value = rate;
    }
  }

  function setSemitone(semitone: number): void {
    console.log(
      '[AudioEngine] setSemitone:',
      semitone,
      'isBeatport:',
      isBeatport,
      'hasWorklet:',
      !!(tpWorkletNode || stWorkletNode),
      'tpReady:',
      isTpReady,
      'stReady:',
      isStReady,
    );
    state.semitone = semitone;
    if (isBeatport) {
      initAudioWorklet();
      applyPitchState();
      _updateBeatportPlaybackRate();
    }
    sendStateUpdate();
  }
  function setPitch(pitch: number): void {
    state.pitch = pitch;
    if (pitch !== 0) initAudioWorklet();
    applyPitchState();
    sendStateUpdate();
  }
  function setFormant(formant: number): void {
    state.formant = formant;
    if (formant !== 0) initAudioWorklet();
    applyPitchState();
    sendStateUpdate();
  }
  function setLoopMode(mode: 'off' | 'loop' | 'loop-one'): void {
    state.loopMode = mode;
    applyLoopMode(mode);
    sendStateUpdate();
  }
  function setVarispeed(varispeed: boolean): void {
    state.varispeed = varispeed;
    applyPlaybackRate(state.speed);
    sendStateUpdate();
  }
  function setEqEnabled(enabled: boolean): void {
    state.eqEnabled = enabled;
    if (enabled) initAudioWorklet().then(() => _applyEqState());
    else _applyEqState();
    sendStateUpdate();
  }
  function setEqBand(index: number, gain: number): void {
    if (index >= 0 && index < eqBands.length) {
      eqBands[index].gain = gain;
      _applyEqState();
      sendStateUpdate();
    }
  }

  function setProcessingEnabled(enabled: boolean): void {
    if (processingEnabled === enabled) return;
    processingEnabled = enabled;
    console.log('[AudioEngine] processing', enabled ? 'ENABLED' : 'DISABLED');
    applyPlaybackRate(state.speed);
    applyPitchState();
    _applyEqState();
    _updateBeatportPlaybackRate();
    sendStateUpdate();
  }

  function _muteOriginalElement(): void {
    if (!mediaElement) return;
    try {
      mediaElement.volume = 0;
      mediaElement.muted = true;
    } catch {}
    try {
      Object.defineProperty(mediaElement, 'volume', {
        get: () => 0,
        set: () => {},
        configurable: true,
      });
    } catch {}
  }

  function stopBeatportPlayback(): void {
    if (bufferSource) {
      bufferSource.onended = null;
      try {
        bufferSource.stop();
        bufferSource.disconnect();
      } catch {}
      bufferSource = null;
      _isBufferPlaying = false;
    }
  }

  function startBeatportPlayback(): void {
    let ctx = (window as any).___tp_earlyContext as AudioContext | undefined;
    if (!ctx) {
      ctx = new AudioContext({ sampleRate: 44100 });
      (window as any).___tp_earlyContext = ctx;
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (!_beatportAudioBuffer) return;
    stopBeatportPlayback();
    audioContext = ctx;
    if (!gainNode) {
      gainNode = ctx.createGain();
      gainNode.gain.value = 1;
      gainNode.connect(ctx.destination);
    }
    _ensureEqChain();
    console.log(
      '[AudioEngine] startBeatportPlayback: creating BufferSource, speed:',
      state.speed,
      'semitone:',
      state.semitone,
    );
    const src = ctx.createBufferSource();
    src.buffer = _beatportAudioBuffer;
    src.playbackRate.value = _getBeatportPlaybackRate();

    const worklet = tpWorkletNode || stWorkletNode;
    if (worklet) {
      src.connect(worklet);
    } else if (eqFilters.length > 0) {
      src.connect(eqFilters[0]);
    } else {
      src.connect(gainNode || ctx.destination);
    }

    // Init BPM/Key analyzers via captureNode
    initBpmKeyAnalyzers(ctx).then(() => {
      if (bufferSource !== src) return;
      if (src.buffer && src.playbackRate.value === 1) {
        bpmAnalyzer?.analyzePreview(src.buffer);
        keyAnalyzer?.analyzePreview(src.buffer);
      }
      if (captureNode) {
        try {
          src.connect(captureNode);
          console.log('[AudioEngine] Beatport BufferSource → captureNode (BPM/Key)');
        } catch (err) {
          console.warn('[AudioEngine] bufferSource → captureNode failed:', err);
        }
      }
    });

    _beatportStartTime = ctx.currentTime;
    const off = Math.max(0, _beatportStartOffset);
    applyPitchState();
    _applyEqState();
    src.start(0, off >= _beatportAudioBuffer.duration ? 0 : off);
    bufferSource = src;
    _isBufferPlaying = true;
    src.onended = () => {
      if (!_isBeatportSeeking) {
        _isBufferPlaying = false;
        bufferSource = null;
      }
    };
  }

  let pendingBeatportUrl: string | null = null;

  window.addEventListener('tp-tabcapture-ready', () => {
    console.log(
      '[AudioEngine] tp-tabcapture-ready received, pendingBeatportUrl:',
      pendingBeatportUrl,
    );
    if (pendingBeatportUrl) {
      const url = pendingBeatportUrl;
      pendingBeatportUrl = null;
      doPrepareBeatportAudio(url);
    }
  });

  function prepareBeatportAudio(url: string): void {
    if (!parseHttpsMediaUrl(url)) return;
    console.log('[AudioEngine] prepareBeatportAudio:', url);
    pendingBeatportUrl = url;
    doPrepareBeatportAudio(url);
  }

  function doPrepareBeatportAudio(url: string): void {
    console.log('[AudioEngine] doPrepareBeatportAudio:', url, 'lastKnownSrc:', _lastKnownSrc);
    if (_lastKnownSrc === url && _beatportAudioBuffer) {
      // Ensure worklet is initialized before playback
      const nw =
        state.semitone !== 0 || state.pitch !== 0 || state.formant !== 0 || state.speed !== 1;
      if (nw) {
        initAudioWorklet().then(() => {
          console.log('[AudioEngine] Beatport: worklet ready, starting cached playback');
          startBeatportPlayback();
        });
      } else {
        startBeatportPlayback();
      }
      return;
    }
    if (_lastKnownSrc !== url) {
      _beatportStartOffset = 0;
      stopBeatportPlayback();
      _beatportAudioBuffer = null;
    }
    _lastKnownSrc = url;
    _muteOriginalElement();
    let ctx = (window as any).___tp_earlyContext as AudioContext | undefined;
    if (!ctx) {
      ctx = new AudioContext({ sampleRate: 44100 });
      (window as any).___tp_earlyContext = ctx;
      console.log('[AudioEngine] Created new AudioContext for Beatport');
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    // Start worklet init early (in parallel with fetch)
    const nw =
      state.semitone !== 0 || state.pitch !== 0 || state.formant !== 0 || state.speed !== 1;
    const workletPromise = nw ? initAudioWorklet() : Promise.resolve();

    fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then((arrayBuffer) => ctx.decodeAudioData(arrayBuffer))
      .then((audioBuffer) => {
        _beatportAudioBuffer = audioBuffer;
        return workletPromise;
      })
      .then(() => {
        console.log('[AudioEngine] Beatport: fetch + worklet done, starting playback');
        startBeatportPlayback();
      })
      .catch((err) => {
        console.warn('[Content] Beatport: fetch/decode failed:', err);
        _fetchBeatportAudioXHR(url);
      });
  }

  function _fetchBeatportAudioXHR(url: string): void {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'arraybuffer';
    xhr.onload = () => {
      if (xhr.status === 200 || xhr.status === 0) {
        let earlyContext = (window as any).___tp_earlyContext as AudioContext | undefined;
        if (!earlyContext) {
          earlyContext = new AudioContext({ sampleRate: 44100 });
          (window as any).___tp_earlyContext = earlyContext;
        }
        earlyContext
          .decodeAudioData(xhr.response)
          .then((audioBuffer) => {
            _beatportAudioBuffer = audioBuffer;
            startBeatportPlayback();
          })
          .catch(() => {});
      }
    };
    xhr.onerror = () => {};
    xhr.send();
  }

  function pauseBeatportPlayback(): void {
    if (bufferSource && _isBufferPlaying) {
      const ctx = (window as any).___tp_earlyContext as AudioContext | null;
      if (ctx) _beatportStartOffset += ctx.currentTime - _beatportStartTime;
      stopBeatportPlayback();
    }
  }

  function seekBeatportPlayback(newTime: number): void {
    if (!_beatportAudioBuffer) return;
    _beatportStartOffset = Math.max(0, Math.min(newTime, _beatportAudioBuffer.duration));
    if (_isBufferPlaying) {
      _isBeatportSeeking = true;
      startBeatportPlayback();
      _isBeatportSeeking = false;
    }
  }

  function isBeatportBufferPlaying(): boolean {
    return _isBufferPlaying;
  }

  function resetBeatportState(): void {
    stopBeatportPlayback();
    _beatportAudioBuffer = null;
    _lastKnownSrc = '';
    _beatportStartOffset = 0;
    _beatportStartTime = 0;
    _isBeatportSeeking = false;
    bpmKeyCaptureRequested = false;
    lastBpm = null;
    lastKey = null;
    bpmAnalyzer?.reset();
    keyAnalyzer?.reset();
    state.semitone = 0;
    applyPitchState();
    sendStateUpdate();
    sendMetricsUpdate();
  }

  function destroy(): void {
    isDestroyed = true;
    if (findMediaInterval) {
      clearInterval(findMediaInterval);
      findMediaInterval = null;
    }
    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    try {
      tpWorkletNode?.disconnect();
      stWorkletNode?.disconnect();
      sourceNode?.disconnect();
      gainNode?.disconnect();
    } catch {}
    try {
      const ec = (window as any).___tp_earlyContext;
      if (audioContext && audioContext !== ec) audioContext.close();
    } catch {}
    stopBeatportPlayback();
    mediaElement = null;
    audioContext = null;
    sourceNode = null;
    tpWorkletNode = null;
    stWorkletNode = null;
    gainNode = null;
    workletInitPromise = null;
    bufferSource = null;
    _beatportAudioBuffer = null;
    _beatportStartOffset = 0;
    _beatportStartTime = 0;
    _lastKnownSrc = '';
    _isBufferPlaying = false;
    setMediaElementHandler(null);
    bpmAnalyzer?.destroy();
    bpmAnalyzer = null;
    keyAnalyzer?.destroy();
    keyAnalyzer = null;
    captureNode?.disconnect();
    captureNode = null;
    captureReady = false;
  }

  return {
    setSpeed,
    setSemitone,
    setPitch,
    setFormant,
    setLoopMode,
    setVarispeed,
    setEqEnabled,
    setEqBand,
    setProcessingEnabled,
    attachToMedia,
    prepareBeatportAudio,
    pauseBeatportPlayback,
    seekBeatportPlayback,
    isBeatportBufferPlaying,
    resetBeatportState,
    getState: () => ({ ...state }),
    destroy,
  };
}
