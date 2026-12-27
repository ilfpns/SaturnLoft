import { useEffect, useState } from 'react';
import type { ServerInfo } from '@oma/shared';
import { fetchServerInfo } from './api.ts';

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
