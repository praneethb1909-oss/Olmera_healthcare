import './instrument';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { attemptChunkReload } from './utils/chunkRecovery.ts';
import '../brand/tokens.css';
import './index.css';

// Recover automatically when an open tab tries to load a stale JS chunk after a deployment.
window.addEventListener('vite:preloadError', (event) => {
  if (attemptChunkReload()) {
    event.preventDefault();
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
