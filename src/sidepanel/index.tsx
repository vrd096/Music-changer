// ============================================================
// Side Panel Entry Point - React Application
// ============================================================

import React from 'react';
import { translate } from '../shared/i18n';
import { createRoot } from 'react-dom/client';
import { SidePanelApp } from './App';
import './styles.css';

document.documentElement.lang = translate('uiLanguage');

const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(
    <React.StrictMode>
      <SidePanelApp />
    </React.StrictMode>,
  );
}
