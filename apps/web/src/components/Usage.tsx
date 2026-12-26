import { useEffect, useState } from 'react';
import type { AgentResources, AgentUsage, SystemStatus } from '@oma/shared';
import { contextRatio, formatUsd, gaugeLevel } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';

export const COST_TIP = '추정 · 공개 단가 기준 (캐시 쓰기 5분 ×1.25, 1시간 ×2). 실제 청구액과 다를 수 있습니다.';

/** 컨텍스트 게이지: 80%↑ 노랑, 90%↑ 빨강 */
export function ContextGauge({ usage, compactView = false }: { usage: AgentUsage | undefined; compactView?: boolean }) {
  const r = contextRatio(usage);
  if (r === undefined) return <span className="muted">—</span>;
  const pct = Math.round(r * 100);
  const level = gaugeLevel(r);
  const title = `${usage!.contextTokens!.toLocaleString()} / ${usage!.contextWindow!.toLocaleString()} 토큰`;
  return (
    <span className={`gauge ${level} ${compactView ? 'small' : ''}`} title={title}>
      <span className="gauge-bar">
        <span className="gauge-fill" style={{ width: `${Math.min(100, pct)}%` }} />
      </span>
      <span className="gauge-text mono">
        {pct}%{!compactView && <span className="muted"> · {compact(usage!.contextTokens!)} / {compact(usage!.contextWindow!)}</span>}
      </span>
    </span>
  );
}

export function Cost({ usd }: { usd: number | undefined }) {
  return (
    <span className="cost" title={COST_TIP}>
      {formatUsd(usd)}
      {usd !== undefined && <sup className="muted">추정</sup>}
    </span>
  );
}

export function Resources({ r }: { r: AgentResources | undefined }) {
  if (!r) return <span className="muted">—</span>;
  return (
    <span className="mono" title={r.pid ? `pid ${r.pid} 프로세스 그룹 합계` : undefined}>
      CPU {r.cpu.toFixed(1)}% · {r.rssMb.toLocaleString()}MB
    </span>
  );
}

/** 입력 / 캐시 읽기 / 캐시 쓰기 / 출력 */
export function TokenBreakdown({ usage, fallback }: { usage: AgentUsage | undefined; fallback: { in: number; out: number } }) {
  if (!usage) {
    return (
      <span className="mono">
        in {fallback.in.toLocaleString()} · out {fallback.out.toLocaleString()}
      </span>
    );
  }
  const w = usage.cacheWrite5m + usage.cacheWrite1h;
  return (
    <span className="mono" title={`캐시 쓰기 5분 ${usage.cacheWrite5m.toLocaleString()} · 1시간 ${usage.cacheWrite1h.toLocaleString()}`}>
      입력 {compact(usage.input)} · 캐시읽기 {compact(usage.cacheRead)} · 캐시쓰기 {compact(w)} · 출력 {compact(usage.output)}
    </span>
  );
}

/** /api/system을 ms마다 읽는다 */
export function useSystem(ms = 10_000): SystemStatus | undefined {
  const [sys, setSys] = useState<SystemStatus>();
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/system');
        if (res.ok && alive) setSys((await res.json()) as SystemStatus);
      } catch {
        // 다음 주기에
      }
    };
    void load();
    const t = setInterval(() => void load(), ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ms]);
  return sys;
}
