import type { ServerMessage } from '@oma/shared';
import { useStore } from './store.ts';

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
  const { apply, setConnected } = useStore.getState();

  const open = () => {
    ws = new WebSocket(url);
    ws.onopen = () => {
      attempt = 0;
      setConnected(true);
    };
    ws.onmessage = (m) => {
      try {
        apply(JSON.parse(String(m.data)) as ServerMessage);
      } catch {
        // 깨진 메시지는 무시
      }
    };
    ws.onclose = () => {
      setConnected(false);
      if (stopped) return;
      timer = setTimeout(open, backoffDelay(attempt++));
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
