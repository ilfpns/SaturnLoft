import { useEffect, useState } from 'react';
import type { AgentResources, AgentUsage, SystemStatus } from '@oma/shared';
import { contextRatio, formatUsd, gaugeLevel } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';
import { locale, t } from '../i18n/index.ts';
import { REMOTE } from '../remote/mode.ts';

export const costTip = (): string => t('cost.tip');

/** 컨텍스트 게이지: 80%↑ 노랑, 90%↑ 빨강 */
export function ContextGauge({ usage, compactView = false }: { usage: AgentUsage | undefined; compactView?: boolean }) {
  const r = contextRatio(usage);
  if (r === undefined) return <span className="muted">—</span>;
  const pct = Math.round(r * 100);
  const level = gaugeLevel(r);
  const title = t('usage.ctxTokens', { used: usage!.contextTokens!.toLocaleString(locale()), max: usage!.contextWindow!.toLocaleString(locale()) });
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
    <span className="cost" title={costTip()}>
      {formatUsd(usd)}
      {usd !== undefined && <sup className="muted">{t('cost.est')}</sup>}
    </span>
  );
}

export function Resources({ r }: { r: AgentResources | undefined }) {
  if (!r) return <span className="muted">—</span>;
  return (
    <span className="mono" title={r.pid ? t('usage.pidGroup', { pid: r.pid }) : undefined}>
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
    <span className="mono" title={t('usage.cacheWriteTip', { m5: usage.cacheWrite5m.toLocaleString(locale()), h1: usage.cacheWrite1h.toLocaleString(locale()) })}>
      {t('usage.breakdown', { input: compact(usage.input), read: compact(usage.cacheRead), write: compact(w), output: compact(usage.output) })}
    </span>
  );
}

/** /api/system을 ms마다 읽는다. Phone (remote mode): never — the remote listener doesn't serve it (404) */
export function useSystem(ms = 10_000): SystemStatus | undefined {
  const [sys, setSys] = useState<SystemStatus>();
  useEffect(() => {
    if (REMOTE) return;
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
