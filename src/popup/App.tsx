// ============================================================
// Popup App — Music Pitch Changer
// ============================================================

import React, { useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } from 'react';
import { getUiLanguage, subscribeUiLanguage, translate } from '../shared/i18n';
import type {
  MediaState,
  ServiceWorkerMessage,
  EqBand,
  MetricsReport,
  MetricsState,
} from '../shared/types';
import { DEFAULT_EQ_BANDS } from '../shared/types';
import {
  EMPTY_METRICS,
  METRICS_ANALYSIS_TIMEOUT_MS,
  isMetricsState,
  isTooShortForAnalysis,
  reportToMetricsState,
  resolveAnalysisStatus,
  resolveUnavailableReason,
} from '../shared/metrics';
import { hasSidePanel } from '../shared/helpers';
import { useTheme } from '../shared/hooks/useTheme';
import { HistoryPage } from '../shared/components/HistoryPage';
import { LanguageSetting } from '../shared/components/LanguageSetting';
import { Onboarding } from '../shared/components/Onboarding';
import { UnsupportedHttpNotice } from '../shared/components/UnsupportedHttpNotice';
import { TonalityCard } from './components/TonalityCard';
import { SpeedCard } from './components/SpeedCard';
import { EqCard } from './components/EqCard';
import { BpmKeyCard } from './components/BpmKeyCard';

const Logo: React.FC = () => (
  <svg width="16" height="12" viewBox="0 0 18 14" className="flex-shrink-0">
    <rect x="0" y="6" width="1.5" height="2" rx="0.5" fill="var(--accent-secondary)" />
    <rect x="2.5" y="3" width="1.5" height="8" rx="0.5" fill="var(--accent-primary)" />
    <rect x="5" y="1" width="1.5" height="12" rx="0.5" fill="var(--accent-secondary)" />
    <rect x="7.5" y="0" width="1.5" height="14" rx="0.5" fill="var(--accent-primary)" />
    <rect x="10" y="2" width="1.5" height="10" rx="0.5" fill="var(--accent-secondary)" />
    <rect x="12.5" y="4" width="1.5" height="6" rx="0.5" fill="var(--accent-primary)" />
    <rect x="15" y="5" width="1.5" height="4" rx="0.5" fill="var(--accent-secondary)" />
  </svg>
);

type Page = 'main' | 'history' | 'settings';

export const PopupApp: React.FC = () => {
  const uiLanguage = useSyncExternalStore(subscribeUiLanguage, getUiLanguage);
  const { theme, toggleTheme, isDark } = useTheme();
  const [currentPage, setCurrentPage] = useState<Page>('main');
  const [replayTour, setReplayTour] = useState(0);
  const [connectionStatus, setConnectionStatus] = useState<
    'connecting' | 'connected' | 'disconnected' | 'no-permission' | 'unsupported-http'
  >('connecting');
  const [pendingHostUrl, setPendingHostUrl] = useState<string | null>(null);
  const [powerOn, setPowerOn] = useState(true);

  const [semitone, setSemitone] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [bpm, setBpm] = useState(128);
  const [mediaType, setMediaType] = useState<'audio' | 'video'>('audio');
  const [eqEnabled, setEqEnabled] = useState(false);
  const [eqBands, setEqBands] = useState<EqBand[]>(DEFAULT_EQ_BANDS.map((b) => ({ ...b })));
  const [masterTempo, setMasterTempo] = useState(false);

  const [metrics, setMetrics] = useState<MetricsState>(EMPTY_METRICS);
  const [, setMetricsTick] = useState(0);
  const [showMT, setShowMT] = useState(true);

  const effectiveBpm = useMemo(() => {
    if (metrics.bpm !== null) {
      return Math.round(metrics.bpm * speed);
    }
    return null;
  }, [metrics.bpm, speed]);

  const bpmStatus = resolveAnalysisStatus(metrics.bpmStatus, metrics.updatedAt);
  const keyStatus = resolveAnalysisStatus(metrics.keyStatus, metrics.updatedAt);
  const unavailableReason = resolveUnavailableReason(metrics);
  const hideShortMedia = metrics.speedAvailable !== false && isTooShortForAnalysis(metrics);

  useEffect(() => {
    if (metrics.bpmStatus !== 'analyzing' && metrics.keyStatus !== 'analyzing') return;
    const timer = setTimeout(
      () => setMetricsTick((value) => value + 1),
      METRICS_ANALYSIS_TIMEOUT_MS + 100,
    );
    return () => clearTimeout(timer);
  }, [metrics.bpmStatus, metrics.keyStatus, metrics.updatedAt]);

  const [uiMode, setUiMode] = useState<string>(hasSidePanel() ? 'sidepanel' : 'popup');
  const [visibleComponents, setVisibleComponents] = useState<Record<string, boolean>>({
    tonality: true,
    speed: true,
    eq: true,
    bpmkey: true,
  });

  const activeTabIdRef = useRef<number | null>(null);
  const eqStorageKeyRef = useRef<string | null>(null);
  const permissionJustGrantedRef = useRef(false);

  useEffect(() => {
    chrome.storage.sync.get(['uiMode', 'visibleComponents'], (data) => {
      if (data.uiMode) setUiMode(data.uiMode);
      if (data.visibleComponents)
        setVisibleComponents((prev) => ({ ...prev, ...data.visibleComponents }));
    });
    chrome.storage.local.get(['processingEnabled'], (data) => {
      if (typeof data.processingEnabled === 'boolean') setPowerOn(data.processingEnabled);
    });
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (tabId) {
        activeTabIdRef.current = tabId;
        chrome.storage.local.get(['metricsState'], (stateData) => {
          const saved = stateData.metricsState;
          if (isMetricsState(saved) && saved.tabId === tabId) {
            setMetrics(saved);
            if (saved.reason === 'tabcapture-needed') {
              chrome.runtime.sendMessage({ type: 'REQUEST_BPM_CAPTURE', tabId }).catch(() => {});
            }
          }
        });
        chrome.storage.local.get(['eqSettings'], (data) => {
          const saved = data['eqSettings'];
          if (saved && typeof saved === 'object') {
            if (saved.bands && Array.isArray(saved.bands) && saved.bands.length === 6) {
              setEqBands(saved.bands);
              if (saved.enabled) {
                saved.bands.forEach((band: any, i: number) => {
                  if (band.gain !== undefined && band.gain !== 0) {
                    sendCommand({ eqBand: { index: i, gain: band.gain } });
                  }
                });
              }
            }
            if (typeof saved.enabled === 'boolean') {
              setEqEnabled(saved.enabled);
              if (saved.enabled) {
                sendCommand({ eqEnabled: true });
              }
            }
            if (typeof saved.preset === 'string' && saved.preset) {
              setSavedPreset(saved.preset);
            }
          }
        });
      }
    });
    const handleStorageChange = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.processingEnabled !== undefined) {
        const next = changes.processingEnabled.newValue;
        if (typeof next === 'boolean') setPowerOn(next);
      }
      if (changes.metricsState !== undefined && isMetricsState(changes.metricsState.newValue)) {
        const next = changes.metricsState.newValue;
        const tabId = activeTabIdRef.current;
        if (tabId === null || next.tabId === null || next.tabId === tabId) setMetrics(next);
      }
      if (changes.popupSemitone !== undefined || changes.popupSemitoneTabId !== undefined) {
        chrome.storage.local.get(['popupSemitone', 'popupSemitoneTabId'], (data) => {
          if (
            data.popupSemitoneTabId === activeTabIdRef.current &&
            typeof data.popupSemitone === 'number'
          ) {
            console.log('[Popup] semitone from storage:', data.popupSemitone);
            setSemitone(data.popupSemitone);
          }
        });
      }
    };
    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange);
    };
  }, []);

  const getActiveTabId = useCallback(async (): Promise<number | null> => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.id ?? null;
    } catch {
      return null;
    }
  }, []);

  const sendCommand = useCallback(async (data: Record<string, unknown>, retryCount = 0) => {
    let tabId = activeTabIdRef.current;
    if (!tabId) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id ?? null;
      if (tabId) activeTabIdRef.current = tabId;
    }
    if (!tabId) return;
    const msg = { sender: 'controls', tabId, ...data };

    try {
      await chrome.tabs.sendMessage(tabId, msg);
      return;
    } catch {
      // main frame failed, try all frames
    }

    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      if (!frames) return;
      for (const frame of frames) {
        if (frame.frameId === 0) continue;
        try {
          await chrome.tabs.sendMessage(tabId, msg, { frameId: frame.frameId });
          return;
        } catch {
          // try next frame
        }
      }
    } catch {
      // webNavigation may not be available
    }

    if (permissionJustGrantedRef.current && retryCount < 3) {
      setTimeout(() => sendCommand(data, retryCount + 1), 1000);
      return;
    }
    if (retryCount < 3) {
      setTimeout(() => sendCommand(data, retryCount + 1), 800);
    }
  }, []);

  const requestHostPermission = useCallback(async (url: string) => {
    try {
      const urlObj = new URL(url);
      const pattern = `${urlObj.protocol}//${urlObj.hostname}/*`;

      let granted = await chrome.permissions.request({ origins: ['*://*/*'] }).catch(() => false);
      if (!granted) {
        granted = await chrome.permissions.request({ origins: [pattern] }).catch(() => false);
      }

      if (granted) {
        setPendingHostUrl(null);
        setConnectionStatus('connecting');
        permissionJustGrantedRef.current = true;
        setTimeout(() => {
          permissionJustGrantedRef.current = false;
        }, 5000);
      }
    } catch {}
  }, []);

  useEffect(() => {
    let permissionCheck = 0;
    const handleMessage = (msg: ServiceWorkerMessage | any) => {
      console.log(
        '[Popup] onMessage:',
        msg?.type,
        msg?.command,
        JSON.stringify(msg).substring(0, 200),
      );
      if (msg.type === 'METRICS_UPDATE') {
        if (
          msg._sourceTabId !== undefined &&
          activeTabIdRef.current !== null &&
          msg._sourceTabId !== activeTabIdRef.current
        ) {
          return;
        }
        const report = (msg.payload || msg) as MetricsReport;
        console.log('[Popup] METRICS_UPDATE:', JSON.stringify(report));
        setMetrics(reportToMetricsState(report, activeTabIdRef.current));
        return;
      }
      if (msg.sender === 'service-worker' && msg.command === 'connect') {
        const check = ++permissionCheck;
        if (typeof msg.altUrl === 'string' && msg.altUrl.startsWith('http:')) {
          setPendingHostUrl(null);
          setConnectionStatus('unsupported-http');
          return;
        }
        if (msg.noPermissionContext) {
          setPendingHostUrl(null);
          setConnectionStatus('no-permission');
        } else {
          const isNewTab = msg.tabId && activeTabIdRef.current !== msg.tabId;
          if (msg.tabId) activeTabIdRef.current = msg.tabId;
          if (isNewTab) {
            setPendingHostUrl(null);
            setConnectionStatus('connecting');
            console.log('[Popup] New tab — reset tonality to 0, tabId=', msg.tabId);
            setMetrics({ ...EMPTY_METRICS, tabId: msg.tabId ?? null });
            setSpeed(1);
            setBpm(128);
            setSemitone(0);
            chrome.storage.local
              .remove(['popupSpeed', 'popupSemitone', 'popupSemitoneTabId'])
              .catch(() => {});
          }
          if (msg.altUrl) {
            const url = msg.altUrl;
            setMediaType(
              url.includes('youtube.com') ||
                url.includes('youtu.be') ||
                url.includes('vkvideo.ru') ||
                url.includes('vk.com/video') ||
                url.includes('rutube.ru') ||
                url.includes('twitch.tv') ||
                url.includes('vimeo.com') ||
                url.includes('dailymotion.com')
                ? 'video'
                : 'audio',
            );
            setShowMT(
              !url.includes('spotify.com') &&
                !url.includes('beatport.com') &&
                !url.includes('youtube.com') &&
                !url.includes('youtu.be') &&
                !url.includes('vk.com') &&
                !url.includes('vkvideo.ru'),
            );
            void (async () => {
              const urlObj = new URL(url);
              const pattern = `${urlObj.protocol}//${urlObj.hostname}/*`;
              const hasPerms = await chrome.permissions.contains({ origins: [pattern] }).catch(() => false);
              if (check !== permissionCheck) return;
              setPendingHostUrl(hasPerms ? null : url);
              setConnectionStatus(hasPerms ? 'connected' : 'no-permission');
            })().catch(console.error);
          } else {
            setPendingHostUrl(null);
            setConnectionStatus('connected');
          }
          chrome.storage.local.get(
            [
              'popupSpeed',
              'popupSemitone',
              'popupSemitoneTabId',
              'popupMasterTempo',
              'metricsState',
            ],
            (data) => {
              const sameTab = data.popupSemitoneTabId === (msg.tabId ?? null);
              if (!isNewTab && data.popupSpeed !== undefined) {
                setSpeed(data.popupSpeed);
                setBpm(Math.round(data.popupSpeed * 128));
              }
              if (!isNewTab && sameTab && data.popupSemitone !== undefined) {
                console.log('[Popup] Restore semitone from storage:', data.popupSemitone);
                setSemitone(data.popupSemitone);
              }
              if (!isNewTab && data.popupMasterTempo !== undefined) {
                setMasterTempo(data.popupMasterTempo);
              }
              if (
                isMetricsState(data.metricsState) &&
                data.metricsState.tabId === (msg.tabId ?? null)
              ) {
                setMetrics(data.metricsState);
              }
            },
          );
        }
      }
    };
    chrome.runtime.onMessage.addListener(handleMessage);
    getActiveTabId().then((tabId) => {
      if (tabId) activeTabIdRef.current = tabId;
      chrome.runtime.sendMessage({ sender: 'popup', command: 'ping' }).catch(() => {});
    });
    const keepalive = setInterval(() => {
      chrome.runtime.sendMessage({ sender: 'popup', command: 'ping' }).catch(() => {});
    }, 20000);
    return () => {
      permissionCheck++;
      chrome.runtime.onMessage.removeListener(handleMessage);
      clearInterval(keepalive);
    };
  }, [getActiveTabId]);

  const saveState = useCallback((s: number, sm: number, mt: boolean) => {
    chrome.storage.local
      .set({
        popupSpeed: s,
        popupSemitone: sm,
        popupSemitoneTabId: activeTabIdRef.current,
        popupMasterTempo: mt,
      })
      .catch(() => {});
  }, []);

  const handleSemitoneChange = useCallback(
    (v: number) => {
      setSemitone(v);
      saveState(speed, v, masterTempo);
      sendCommand({ semitone: v });
    },
    [sendCommand, speed, masterTempo, saveState],
  );
  const handleBpmChange = useCallback(
    (v: number) => {
      setBpm(v);
      const newSpeed = v / 128;
      setSpeed(newSpeed);
      saveState(newSpeed, semitone, masterTempo);
      sendCommand({ speed: newSpeed });
    },
    [sendCommand, semitone, masterTempo, saveState],
  );
  const handleSpeedChange = useCallback(
    (v: number) => {
      setSpeed(v);
      saveState(v, semitone, masterTempo);
      sendCommand({ speed: v });
    },
    [sendCommand, semitone, masterTempo, saveState],
  );
  const handleEqToggle = useCallback(
    (c: boolean) => {
      setEqEnabled(c);
      const eqSettings = { enabled: c, bands: eqBands };
      chrome.storage.local.set({ eqSettings }).catch(() => {});
      sendCommand({ eqEnabled: c });
    },
    [sendCommand, eqBands],
  );
  const handleMasterTempoToggle = useCallback(() => {
    setMasterTempo((prev) => {
      const next = !prev;
      saveState(speed, semitone, next);
      sendCommand({ masterTempo: next });
      return next;
    });
  }, [sendCommand, speed, semitone, saveState]);

  const handleResetTonality = useCallback(() => {
    setSemitone(0);
    saveState(speed, 0, masterTempo);
    sendCommand({ semitone: 0 });
  }, [sendCommand, speed, masterTempo, saveState]);

  const handleResetSpeed = useCallback(() => {
    setSpeed(1);
    setBpm(128);
    saveState(1, semitone, masterTempo);
    sendCommand({ speed: 1 });
  }, [sendCommand, semitone, masterTempo, saveState]);

  const handleResetEq = useCallback(() => {
    const defaultBands = DEFAULT_EQ_BANDS.map((b) => ({ ...b }));
    setEqBands(defaultBands);
    setSavedPreset('flat');
    chrome.storage.local
      .set({ eqSettings: { enabled: false, bands: defaultBands, preset: 'flat' } })
      .catch(() => {});
    DEFAULT_EQ_BANDS.forEach((_, i) => {
      sendCommand({ eqBand: { index: i, gain: 0 } });
    });
  }, [sendCommand]);

  const [savedPreset, setSavedPreset] = useState<string>('flat');

  const handlePresetSelect = useCallback(
    (presetName: string, gains: number[]) => {
      const newBands = DEFAULT_EQ_BANDS.map((b, i) => ({ ...b, gain: gains[i] ?? 0 }));
      setEqBands(newBands);
      setSavedPreset(presetName);
      chrome.storage.local
        .set({ eqSettings: { enabled: true, bands: newBands, preset: presetName } })
        .catch(() => {});
      gains.forEach((g, i) => {
        sendCommand({ eqBand: { index: i, gain: g } });
      });
    },
    [sendCommand],
  );

  const handleEqBandChange = useCallback(
    (i: number, g: number) => {
      setEqBands((p) => {
        const u = [...p];
        u[i] = { ...u[i], gain: g };
        const eqSettings = { enabled: true, bands: u };
        chrome.storage.local.set({ eqSettings }).catch(() => {});
        return u;
      });
      sendCommand({ eqBand: { index: i, gain: g } });
    },
    [sendCommand],
  );
  const handleVisibleComponentToggle = useCallback((key: string) => {
    setVisibleComponents((prev) => {
      const updated = { ...prev, [key]: !prev[key] };
      chrome.storage.sync.set({ visibleComponents: updated });
      return updated;
    });
  }, []);
  const togglePower = useCallback(() => {
    const next = !powerOn;
    setPowerOn(next);
    chrome.storage.local.set({ processingEnabled: next }).catch(() => {});
    sendCommand({ power: next });
  }, [powerOn, sendCommand]);

  const renderHeader = () => (
    <header
      className="flex items-center justify-between px-3.5 py-2.5 border-b flex-shrink-0"
      style={{ background: 'var(--bg-card)', borderColor: 'var(--border)', height: '40px' }}>
      <div className="flex items-center gap-2">
        <Logo />
        <button
          onClick={() => setCurrentPage('main')}
          className="font-semibold tracking-[0.3px] uppercase border-0 bg-transparent cursor-pointer"
          style={{ fontSize: '11px', color: 'var(--text-primary)' }}>
          MUSIC PITCH CHANGER
        </button>
      </div>
      <div className="flex items-center gap-1">
        <button
          data-onboarding="power"
          onClick={togglePower}
          className="w-7 h-7 rounded-full border-0 bg-transparent cursor-pointer flex items-center justify-center font-semibold"
          style={{
            color: powerOn ? 'var(--accent-secondary)' : 'var(--text-muted)',
            fontSize: '11px',
          }}
          title={powerOn ? translate('uiDisableProcessing') : translate('uiEnableProcessing')}>
          {translate(powerOn ? 'uiOn' : 'uiOff')}
        </button>
        <button
          onClick={() => setCurrentPage((page) => (page === 'settings' ? 'main' : 'settings'))}
          className="w-7 h-7 rounded-full border-0 bg-transparent cursor-pointer flex items-center justify-center"
          style={{ color: 'var(--text-secondary)', fontSize: '15px' }}
          data-onboarding="settings"
          title={translate('uiSettings')}>
          ⚙
        </button>
        <span style={{ fontSize: '12px' }}>{isDark ? '🌙' : '☀️'}</span>
        <div
          data-onboarding="theme"
          onClick={toggleTheme}
          className="relative cursor-pointer rounded-full"
          style={{
            width: '22px',
            height: '12px',
            background: isDark ? 'var(--toggle-active-bg)' : 'var(--toggle-bg)',
          }}>
          <div
            className="absolute top-0.5 rounded-full transition-all"
            style={{
              width: '8px',
              height: '8px',
              background: 'var(--toggle-knob)',
              left: isDark ? '12px' : '2px',
            }}
          />
        </div>
      </div>
    </header>
  );

  const renderMain = () => (
    <div className="flex-1 px-3 py-2.5" style={{ overflowY: 'auto' }}>
      {connectionStatus === 'unsupported-http' && <UnsupportedHttpNotice />}
      {pendingHostUrl && (
        <div
          className="flex flex-col items-center justify-center gap-3 py-10 text-center"
          style={{ color: 'var(--text-secondary)' }}>
          <p style={{ fontSize: '14px' }}>{translate('uiSiteAccessRequired')}</p>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {translate('uiAllowHost', new URL(pendingHostUrl).hostname)}
          </p>
          <button
            onClick={() => requestHostPermission(pendingHostUrl)}
            className="px-4 py-2 rounded-lg border-0 cursor-pointer font-medium text-white text-[12px]"
            style={{ background: 'var(--accent-primary)' }}>
            {translate('uiAllowAccess')}
          </button>
        </div>
      )}
      {!pendingHostUrl && connectionStatus === 'connecting' && (
        <div className="flex flex-col items-center justify-center gap-3 py-10">
          <div
            className="w-8 h-8 rounded-full border-[3px] animate-spin"
            style={{ borderColor: 'var(--border)', borderTopColor: 'var(--accent-secondary)' }}
          />
          <div className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
            {translate('uiConnecting')}
          </div>
        </div>
      )}
      {!pendingHostUrl && connectionStatus === 'connected' && (
        <>
          {visibleComponents.tonality && (
            <TonalityCard
              semitone={semitone}
              onChange={handleSemitoneChange}
              onReset={handleResetTonality}
            />
          )}
          {visibleComponents.speed && metrics.speedAvailable !== false && (
            <SpeedCard
              mediaType={mediaType}
              bpm={bpm}
              speed={speed}
              masterTempo={masterTempo}
              showMT={showMT}
              detectedBpm={metrics.bpm}
              onBpmChange={handleBpmChange}
              onSpeedChange={handleSpeedChange}
              onMasterTempoToggle={handleMasterTempoToggle}
              onReset={handleResetSpeed}
            />
          )}
          {visibleComponents.eq && (
            <EqCard
              enabled={eqEnabled}
              bands={eqBands}
              savedPreset={savedPreset}
              onToggle={handleEqToggle}
              onBandChange={handleEqBandChange}
              onReset={handleResetEq}
              onPresetSelect={handlePresetSelect}
            />
          )}
          {visibleComponents.bpmkey && !hideShortMedia && (
            <BpmKeyCard
              bpm={effectiveBpm}
              keyCamelot={metrics.key}
              bpmStatus={bpmStatus}
              keyStatus={keyStatus}
              reason={unavailableReason}
            />
          )}
        </>
      )}
    </div>
  );

  const renderSettings = () => (
    <div className="flex-1 px-3 py-2.5" style={{ overflowY: 'auto' }}>
      <button
        onClick={() => setCurrentPage('main')}
        className="flex items-center gap-1 mb-3 border-0 bg-transparent cursor-pointer"
        style={{ color: 'var(--accent-secondary)', fontSize: '11px' }}>
        ← {translate('uiBack')}
      </button>
      <h3
        className="font-semibold tracking-wider mb-3"
        style={{ fontSize: '11px', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
        {translate('uiSettings')}
      </h3>
      <div className="flex justify-between items-center py-2">
        <span className="text-[12px]" style={{ color: 'var(--text-primary)' }}>
          {translate('uiTheme')}
        </span>
        <div className="flex items-center gap-2">
          <span style={{ fontSize: '12px' }}>{isDark ? '🌙' : '☀️'}</span>
          <div
            onClick={toggleTheme}
            className="relative cursor-pointer rounded-full"
            style={{
              width: '28px',
              height: '14px',
              background: isDark ? 'var(--toggle-active-bg)' : 'var(--toggle-bg)',
            }}>
            <div
              className="absolute top-0.5 rounded-full transition-all"
              style={{
                width: '10px',
                height: '10px',
                background: 'var(--toggle-knob)',
                left: isDark ? '16px' : '2px',
              }}
            />
          </div>
        </div>
      </div>
      <div
        className="flex justify-between items-center py-2 border-t"
        style={{ borderColor: 'var(--border)' }}>
        <span className="text-[12px]" style={{ color: 'var(--text-primary)' }}>
          {translate('uiInterfaceMode')}
        </span>
        <select
          className="rounded px-2 py-1 text-[11px] border"
          style={{
            background: 'var(--bg-card)',
            color: 'var(--text-primary)',
            borderColor: 'var(--border)',
          }}
          value={uiMode}
          onChange={(e) => {
            const mode = e.target.value;
            setUiMode(mode);
            chrome.storage.sync.set({ uiMode: mode });
            if (mode === 'sidepanel') window.close();
          }}>
          <option value="popup">{translate('uiPopup')}</option>
          <option value="sidepanel">{translate('uiSidePanel')}</option>
        </select>
      </div>
      <LanguageSetting language={uiLanguage} />
      <div className="border-t py-2" style={{ borderColor: 'var(--border)' }}>
        <span className="text-[12px]" style={{ color: 'var(--text-primary)' }}>
          {translate('uiComponents')}
        </span>
        {[
          { key: 'tonality', label: translate('uiPitch') },
          { key: 'speed', label: translate('uiSpeed') },
          { key: 'eq', label: translate('uiEqualizer') },
          { key: 'bpmkey', label: translate('uiBpmAndKey') },
        ].map(({ key, label }) => (
          <div key={key} className="flex justify-between items-center py-1.5">
            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              {label}
            </span>
            <div
              onClick={() => handleVisibleComponentToggle(key)}
              className="relative cursor-pointer rounded-full"
              style={{
                width: '28px',
                height: '14px',
                background: visibleComponents[key] ? 'var(--toggle-active-bg)' : 'var(--toggle-bg)',
              }}>
              <div
                className="absolute top-0.5 rounded-full transition-all"
                style={{
                  width: '10px',
                  height: '10px',
                  background: 'var(--toggle-knob)',
                  left: visibleComponents[key] ? '16px' : '2px',
                }}
              />
            </div>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="w-full cursor-pointer rounded-lg border px-3 py-2 text-start text-[12px] disabled:cursor-default disabled:opacity-50"
        disabled={connectionStatus === 'unsupported-http'}
        style={{
          background: 'var(--bg-card)',
          borderColor: 'var(--border)',
          color: 'var(--text-primary)',
        }}
        onClick={() => {
          setCurrentPage('main');
          setReplayTour((count) => count + 1);
        }}>
        {translate('onboardingShow')}
      </button>
    </div>
  );

  return (
    <div className="flex flex-col" style={{ height: '100%' }}>
      {renderHeader()}
      {currentPage === 'main' && renderMain()}
      {currentPage === 'history' && (
        <div className="flex-1 flex flex-col" style={{ overflowY: 'auto' }}>
          <button
            onClick={() => setCurrentPage('main')}
            className="flex items-center gap-1 mx-3 mt-2 mb-1 border-0 bg-transparent cursor-pointer flex-shrink-0"
            style={{ color: 'var(--accent-secondary)', fontSize: '11px' }}>
            ← {translate('uiBack')}
          </button>
          <div className="flex-1" style={{ overflowY: 'auto' }}>
            <HistoryPage isSidePanel={false} />
          </div>
        </div>
      )}
      {currentPage === 'settings' && renderSettings()}
      <Onboarding
        mainVisible={currentPage === 'main' && connectionStatus !== 'unsupported-http'}
        controlsReady={!pendingHostUrl && connectionStatus === 'connected'}
        replayRequest={replayTour}
      />
    </div>
  );
};
