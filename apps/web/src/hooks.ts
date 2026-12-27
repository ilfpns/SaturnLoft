import { useEffect, useState } from 'react';
import type { ServerInfo } from '@oma/shared';
import { fetchServerInfo } from './api.ts';
import { useStore } from './store.ts';
import { stationEmpty } from './offices.ts';

/** ms마다 갱신되는 현재 시각 (상대시간 표시용) */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** 서버 설정 (/api/info). 받기 전·실패하면 null — 화면은 기본값으로 */
export function useServerInfo(): ServerInfo | null {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  useEffect(() => {
    let alive = true;
    fetchServerInfo().then(
      (i) => alive && setInfo(i),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return info;
}

/** 끊김 배너를 띄우기 전 기다리는 시간 — 페이지를 막 연 순간(아직 WS 연결 전)에 깜빡이지 않게 */
const DISCONNECT_GRACE_MS = 1500;

/** 서버와 끊겼는지 (한 번 연결된 뒤 끊김은 바로, 처음 연결은 잠깐 기다렸다가) */
export function useDisconnected(): boolean {
  const connected = useStore((s) => s.connected);
  const loaded = useStore((s) => s.loaded);
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    if (connected) return;
    const t = setTimeout(() => setGraceOver(true), DISCONNECT_GRACE_MS);
    return () => clearTimeout(t);
  }, [connected]);
  return !connected && (loaded || graceOver);
}

/** 환영 카드를 띄울지 (offices.ts stationEmpty, 오래된 offline이 빠지도록 5초마다 다시 본다) */
export function useStationEmpty(): boolean {
  const now = useNow(5000);
  return useStore((s) => stationEmpty(s, now));
}
