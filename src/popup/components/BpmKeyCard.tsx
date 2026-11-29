import React from 'react';
import type { AnalysisStatus, MetricsUnavailableReason } from '../../shared/types';
import { translate } from '../../shared/i18n';

interface BpmKeyCardProps {
  bpm: number | null;
  keyCamelot: string | null;
  bpmStatus: AnalysisStatus;
  keyStatus: AnalysisStatus;
  reason?: MetricsUnavailableReason | null;
}

/** Ключ есть только в en/ru, поэтому для остальных локалей подставляем английский текст */
function t(key: string, fallback: string): string {
  const message = translate(key);
  return message === key ? fallback : message;
}

const REASON_TEXT: Record<MetricsUnavailableReason, [string, string]> = {
  'no-media': ['bpmReasonNoMedia', 'No audio'],
  'cross-origin-no-cors': ['bpmReasonProtected', 'Protected'],
  'needs-gesture': ['bpmReasonPressPlay', 'Press play'],
  'analysis-timeout': ['bpmReasonNoResult', 'No result'],
  'tabcapture-needed': ['bpmReasonTabCapture', 'Tab capture'],
  'no-signal': ['bpmReasonNoSignal', 'No signal'],
  unknown: ['bpmReasonUnavailable', 'Unavailable'],
};

function reasonText(reason: MetricsUnavailableReason | null | undefined): string {
  const [key, fallback] = REASON_TEXT[reason ?? 'unknown'];
  return t(key, fallback);
}

interface MetricCellProps {
  label: string;
  value: string | number | null;
  status: AnalysisStatus;
  caption: string;
  reason: MetricsUnavailableReason | null | undefined;
}

const MetricCell: React.FC<MetricCellProps> = ({ label, value, status, caption, reason }) => {
  const showSpinner = status === 'analyzing' && value === null;
  const showValue = value !== null && status !== 'unavailable';

  return (
    <div
      className="flex-1 rounded-lg p-2 text-center"
      style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
      <div
        className="text-[8px] uppercase tracking-wider mb-1"
        style={{ color: 'var(--text-muted)' }}>
        {label}
      </div>
      {showSpinner ? (
        <>
          <div
            className="w-[18px] h-[18px] mx-auto rounded-full border-[2px] animate-spin"
            style={{
              borderColor: 'var(--border)',
              borderTopColor: 'var(--accent-secondary)',
            }}
          />
          <div className="text-[6px] mt-1" style={{ color: 'var(--text-muted)' }}>
            {t('bpmAnalyzing', 'analyzing')}
          </div>
        </>
      ) : (
        <div className="animate-fade-scale">
          <div
            className="text-xl font-bold tracking-tight"
            style={{ color: 'var(--text-primary)' }}>
            {showValue ? value : '--'}
          </div>
          <div className="text-[7px]" style={{ color: 'var(--accent-secondary)' }}>
            {showValue ? caption : reasonText(reason)}
          </div>
        </div>
      )}
    </div>
  );
};

export const BpmKeyCard: React.FC<BpmKeyCardProps> = ({
  bpm,
  keyCamelot,
  bpmStatus,
  keyStatus,
  reason,
}) => (
  <div className="flex gap-2">
    <MetricCell label="BPM" value={bpm} status={bpmStatus} caption="Detected" reason={reason} />
    <MetricCell
      label="KEY"
      value={keyCamelot}
      status={keyStatus}
      caption="Camelot"
      reason={reason}
    />
  </div>
);
