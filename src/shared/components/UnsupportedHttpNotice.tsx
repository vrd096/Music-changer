import { translate } from '../i18n';

export function UnsupportedHttpNotice() {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center" role="status">
      <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
        {translate('uiHttpUnsupported')}
      </p>
      <p className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
        {translate('uiOpenHttps')}
      </p>
    </div>
  );
}
