import type { ServerMessage } from '@oma/shared';
import { useStore } from './store.ts';
import { getToken, phaseForClose, REMOTE, REMOTE_WS_OFF, revoked, useRemoteSession } from './remote/mode.ts';
import { usePhoneStatus } from './remote/status.ts';
import { loadInboxCounts } from './inbox.ts';
import { resetSessionToken } from './api.ts';

const MAX_DELAY = 10_000;

/** n번째(0부터) 재연결 대기: 1s → 2s → 4s → 8s → 10s … */
export function backoffDelay(attempt: number): number {
  return Math.min(MAX_DELAY, 1000 * 2 ** Math.max(0, attempt));
}

function defaultUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

let retryNow: (() => void) | undefined;
/** app-7: while the desktop app says its server is restarting / stopped, retry only slowly (each failed try is a
 * console error); it says "up" when it is back and we reconnect at once */
let paused = false;

export function setRetryPaused(p: boolean): void {
  paused = p;
}

/** delay before the next try after a close */
export function retryDelay(attempt: number, isPaused: boolean): number {
  return isPaused ? MAX_DELAY : backoffDelay(attempt);
}

/** 끊김 배너 "다시 연결": 백오프를 기다리지 않고 바로 다시 붙는다 (연결 중이면 아무것도 안 함) */
export function reconnectNow(): void {
  retryNow?.();
}

/** /ws에 연결하고 끊기면 백오프로 다시 붙는다. 반환 함수로 멈춘다. */
export function connectWs(url: string = defaultUrl()): () => void {
  let ws: WebSocket | undefined;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  /** the connection was lost at least once since the last open (reconnectNow resets attempt, not this) */
  let dropped = false;
  const { apply, setConnected } = useStore.getState();

  const open = () => {
    ws = new WebSocket(url);
    ws.onopen = () => {
      // app-7 (qa-38 A10 / qa-41 N3): a server that came back has a new CSRF session token; drop the old one now
      // instead of letting the next POST fail with a 403 first
      if (dropped) resetSessionToken();
      dropped = false;
      attempt = 0;
      // phone (remote listener): the token goes in the first message, never in the URL (b40-api)
      if (REMOTE) ws?.send(JSON.stringify({ type: 'auth', token: getToken() ?? '' }));
      // phone: "connected" only once the laptop accepted the token and sent data (below)
      else setConnected(true);
    };
    ws.onmessage = (m) => {
      if (REMOTE) {
        if (!useStore.getState().connected) setConnected(true);
        useRemoteSession.getState().markSynced();
      }
      try {
        const msg = JSON.parse(String(m.data)) as ServerMessage;
        if (msg.type === 'remote') usePhoneStatus.getState().set(msg.status);
        else {
          apply(msg);
          // qa-28 M2: the inbox counts aren't in the snapshot — read them on every (re)connect, ws `inbox` keeps them current
          if (msg.type === 'snapshot') void loadInboxCounts();
        }
      } catch {
        // 깨진 메시지는 무시
      }
    };
    ws.onclose = (e) => {
      dropped = true;
      setConnected(false);
      if (stopped) return;
      if (REMOTE) {
        const phase = phaseForClose(e.code);
        // revoked / denied / expired: stop retrying, the phone shows "pair again"
        if (phase === 'revoked') return revoked();
        if (phase === 'pending') useRemoteSession.getState().setPhase('pending');
        // phone access off on the laptop: keep the token, say so, keep retrying (sec-16 S16-4)
        if (e.code === REMOTE_WS_OFF) useRemoteSession.getState().setOff(true);
      }
      timer = setTimeout(open, retryDelay(attempt++, paused));
    };
    ws.onerror = () => ws?.close();
  };
  open();
  retryNow = () => {
    if (stopped || (ws && ws.readyState !== WebSocket.CLOSED)) return;
    clearTimeout(timer);
    attempt = 0;
    open();
  };

  return () => {
    stopped = true;
    retryNow = undefined;
    clearTimeout(timer);
    ws?.close();
  };
}
