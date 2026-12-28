import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { useStore } from './store.ts';
import { connectWs } from './ws.ts';
import { useLang } from './i18n/index.ts';
import './assets/fonts/silkscreen.css';
import './assets/fonts/jetbrains-mono.css';
import './styles.css';

// React 바깥에서 한 번만 연결 (StrictMode의 이중 effect와 무관하게)
connectWs();

if (import.meta.env.DEV) {
  // 디버그·스크린샷 스크립트용
  (window as unknown as { __oma: unknown }).__oma = { store: useStore };
}

/** 언어를 바꾸면 화면 전체를 다시 만든다 (캔버스 이름표·모듈 상수까지 새 언어로). 화면 상태는 스토어에 있어 그대로 */
function Root() {
  const lang = useLang();
  return <App key={lang} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
