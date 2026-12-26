import { useEffect, useState } from 'react';

/** ms마다 갱신되는 현재 시각 (상대시간 표시용) */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
