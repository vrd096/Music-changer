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

const REASON_TEXT: Record<MetricsUnavailableReason, string> = {
  'no-media': 'bpmReasonNoMedia',
  'cross-origin-no-cors': 'bpmReasonProtected',
  'needs-gesture': 'bpmReasonPressPlay',
  'analysis-timeout': 'bpmReasonNoResult',
  'tabcapture-needed': 'bpmReasonTabCapture',
  'no-signal': 'bpmReasonNoSignal',
  unknown: 'bpmReasonUnavailable',
};

function reasonText(reason: MetricsUnavailableReason | null | undefined): string {
  return translate(REASON_TEXT[reason ?? 'unknown']);
}

interface MetricCellProps {
  tourTarget: 'bpm' | 'key';
  label: string;
  value: string | number | null;
  status: AnalysisStatus;
  caption: string;
  reason: MetricsUnavailableReason | null | undefined;
}

const MetricCell: React.FC<MetricCellProps> = ({ tourTarget, label, value, status, caption, reason }) => {
  const showSpinner = status === 'analyzing' && value === null;
  const showValue = value !== null && status !== 'unavailable';

  return (
    <div
      data-onboarding={tourTarget}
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
            {translate('bpmAnalyzing')}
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
    <MetricCell
      tourTarget="bpm"
      label="BPM"
      value={bpm}
      status={bpmStatus}
      caption={translate('uiDetected')}
      reason={reason}
    />
    <MetricCell
      tourTarget="key"
      label={translate('uiKey')}
      value={keyCamelot}
      status={keyStatus}
      caption="Camelot"
      reason={reason}
    />
  </div>
);
