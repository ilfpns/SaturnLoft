import { loadServerKind, SERVER_STATE_EVENT, serverStateOf, setServerState } from './desktopShell.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { useStore } from './store.ts';
import { connectWs, reconnectNow, setRetryPaused } from './ws.ts';
import { setLang, useLang } from './i18n/index.ts';
import { getToken, isPairPath, REMOTE, installRemoteFetch } from './remote/mode.ts';
import { PairPage } from './remote/PairPage.tsx';
import { registerShell } from './remote/pwa.ts';
import { installScrollFade } from './scrollFade.ts';
import './assets/fonts/silkscreen.css';
import './assets/fonts/jetbrains-mono.css';
import './tokens.css';
import './styles.css';
import './responsive.css';

// phone access pages + remote chrome (brief-22 part A) — after the shared styles so its scoped rules win ties
import './remote/remote.css';
const pairing = REMOTE && isPairPath(location.pathname);
if (REMOTE) {
  // phone: bearer token on every /api request; language follows the phone unless the user picked one (brief-21 §2)
  installRemoteFetch();
  let saved: string | null = null;
  try {
    saved = localStorage.getItem('oma.lang');
  } catch {
    // no storage
  }
  if (!saved) setLang(navigator.language.toLowerCase().startsWith('ko') ? 'ko' : 'en', false);
  registerShell();
}

// brief-30 §21: hidden scrollbars + a bottom fade while there's more below
if (typeof MutationObserver === 'function') installScrollFade();

// React 바깥에서 한 번만 연결 (StrictMode의 이중 effect와 무관하게). 짝 맺기 페이지는 아직 토큰이 없어 연결하지 않는다
if (!pairing && (!REMOTE || getToken())) connectWs();
// desktop app (app-5): is this page served by the app's own server? Read once while it is up
if (!pairing && !REMOTE) void loadServerKind();
// app-7: the desktop shell reports its server's state; reconnect the moment it is back, retry slowly while it isn't
if (!pairing && !REMOTE)
  window.addEventListener(SERVER_STATE_EVENT, (e) => {
    const s = serverStateOf((e as CustomEvent).detail);
    if (!s) return;
    setServerState(s);
    setRetryPaused(s !== 'up');
    if (s === 'up') reconnectNow();
  });

if (import.meta.env.DEV) {
  // 디버그·스크린샷 스크립트용
  (window as unknown as { __oma: unknown }).__oma = { store: useStore };
}

/** 언어를 바꾸면 화면 전체를 다시 만든다 (캔버스 이름표·모듈 상수까지 새 언어로). 화면 상태는 스토어에 있어 그대로 */
function Root() {
  const lang = useLang();
  if (pairing) return <PairPage key={lang} />;
  return <App key={lang} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
