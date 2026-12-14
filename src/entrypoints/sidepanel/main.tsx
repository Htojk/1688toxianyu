import React from 'react';
import { createRoot } from 'react-dom/client';
import '@/sidepanel/styles.css';
import { App } from '@/sidepanel/App';

const container = document.getElementById('root');
if (!container) throw new Error('sidepanel root not found');

createRoot(container).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
