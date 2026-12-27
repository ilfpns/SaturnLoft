import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { useStore } from './store.ts';
import { connectWs } from './ws.ts';
import './assets/fonts/silkscreen.css';
import './styles.css';

// React 바깥에서 한 번만 연결 (StrictMode의 이중 effect와 무관하게)
connectWs();

if (import.meta.env.DEV) {
  // 디버그·스크린샷 스크립트용
  (window as unknown as { __oma: unknown }).__oma = { store: useStore };
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
