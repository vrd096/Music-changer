// ============================================================
// Side Panel Entry Point - React Application
// ============================================================

import React from 'react';
import { initializeUiLanguage } from '../shared/i18n';
import { createRoot } from 'react-dom/client';
import { SidePanelApp } from './App';
import './styles.css';

const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  void initializeUiLanguage().then(() => {
    root.render(
      <React.StrictMode>
        <SidePanelApp />
      </React.StrictMode>,
    );
  });
}
