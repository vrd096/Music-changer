import React, { useId, useState } from 'react';
import { saveUiLanguage, translate, uiLanguages, type UiLanguage } from '../i18n';

export const LanguageSetting: React.FC<{ language: UiLanguage }> = ({ language }) => {
  const selectId = useId();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleChange = async (value: string) => {
    setSaving(true);
    setFailed(false);
    try {
      await saveUiLanguage(value);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border-t py-2" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={selectId} className="text-[12px]" style={{ color: 'var(--text-primary)' }}>
          {translate('uiLanguageLabel')}
        </label>
        <select
          id={selectId}
          className="min-w-0 max-w-[65%] rounded border px-2 py-1 text-[11px]"
          style={{
            background: 'var(--bg-card)',
            color: 'var(--text-primary)',
            borderColor: 'var(--border)',
          }}
          value={language}
          disabled={saving}
          onChange={(event) => void handleChange(event.target.value)}>
          <option value="auto">{translate('uiLanguageAuto')}</option>
          {uiLanguages.map(([code, name]) => (
            <option key={code} value={code} lang={code === 'no' ? 'nb' : code.replace('_', '-')}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {failed && (
        <p role="alert" className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          {translate('uiLanguageSaveError')}
        </p>
      )}
    </div>
  );
};
