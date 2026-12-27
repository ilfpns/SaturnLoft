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

/** 미디어 쿼리가 맞는지 (창 크기 변화 반영). matchMedia가 없으면(SSR·테스트) false */
export function useMedia(query: string): boolean {
  const get = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const sync = () => setOn(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);
  return on;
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

/** 끊김 배너를 띄우기 전 기다리는 시간 (brief-10 §3-17: ws 끊김 3초 이상일 때만 — 짧은 재연결·첫 연결 전에는 깜빡이지 않게) */
export const DISCONNECT_GRACE_MS = 3000;

/** 서버와 3초 넘게 끊겼는지 (처음 연결 전도 같은 기준) */
export function useDisconnected(): boolean {
  const connected = useStore((s) => s.connected);
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    if (connected) {
      setGraceOver(false);
      return;
    }
    const t = setTimeout(() => setGraceOver(true), DISCONNECT_GRACE_MS);
    return () => clearTimeout(t);
  }, [connected]);
  return !connected && graceOver;
}

/** 환영 카드를 띄울지 (offices.ts stationEmpty, 오래된 offline이 빠지도록 5초마다 다시 본다) */
export function useStationEmpty(): boolean {
  const now = useNow(5000);
  return useStore((s) => stationEmpty(s, now));
}
