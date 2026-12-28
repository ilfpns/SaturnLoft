import type { AgentKind, AgentSource, AgentState } from '@oma/shared';

export const WORKING_KINDS: ReadonlySet<AgentKind> = new Set(['thinking', 'tool', 'writing']);

/** 대시보드 정렬 순위: 사람이 봐야 할 것부터 */
export function statusRank(kind: AgentKind): number {
  if (kind === 'waiting-user') return 0;
  if (kind === 'error') return 1;
  if (WORKING_KINDS.has(kind)) return 2;
  if (kind === 'offline') return 4;
  return 3; // idle, online, done
}

/** waiting-user → error → 일하는 중 → idle(online·done 포함) → offline. 같은 순위는 최근 활동 순, 그다음 이름. */
export function sortForDashboard(agents: readonly AgentState[]): AgentState[] {
  return [...agents].sort(
    (a, b) => statusRank(a.status) - statusRank(b.status) || b.lastTs - a.lastTs || a.name.localeCompare(b.name),
  );
}

export interface Kpis {
  connected: number;
  working: number;
  waiting: number;
  errors: number;
  tokensIn: number;
  tokensOut: number;
  /** 단가를 아는 에이전트들의 추정 비용 합 */
  costUsd: number;
}

export function kpis(agents: readonly AgentState[]): Kpis {
  const k: Kpis = { connected: 0, working: 0, waiting: 0, errors: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 };
  for (const a of agents) {
    if (a.status !== 'offline') k.connected++;
    if (WORKING_KINDS.has(a.status)) k.working++;
    if (a.status === 'waiting-user') k.waiting++;
    if (a.status === 'error') k.errors++;
    k.tokensIn += a.tokens.in;
    k.tokensOut += a.tokens.out;
    k.costUsd += a.usage?.costUsd ?? 0;
  }
  return k;
}

/** 지금 있는 에이전트들의 source 목록 (필터 칩용, 고정 순서) */
const SOURCE_ORDER: readonly AgentSource[] = ['claude-code', 'codex', 'gemini-cli', 'api', 'ollama', 'webhook', 'mcp'];
export function presentSources(agents: readonly AgentState[]): AgentSource[] {
  const have = new Set(agents.map((a) => a.source));
  return SOURCE_ORDER.filter((s) => have.has(s));
}

/** 큰 수를 짧게 (12,345 → 12.3k, 1,234,567 → 1.23M, 2,255,510,000 → 2.26B) */
export function compact(n: number): string {
  // 한 규칙: 유효숫자 3자리, 단위는 대문자 K/M/B (999 · 1.23K · 12.3K · 123K · 1.23M · 2.31B)
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  let a = Math.abs(n);
  if (a < 999.5) return sign + String(Math.round(a));
  const suffixes = ['K', 'M', 'B', 'T'];
  let i = -1;
  while (a >= 999.5 && i < suffixes.length - 1) {
    a /= 1000;
    i++;
  }
  const s = a < 9.995 ? a.toFixed(2) : a < 99.95 ? a.toFixed(1) : a.toFixed(0);
  return `${sign}${s}${suffixes[i]}`;
}

/** CPU %(코어 1개 = 100%) → 코어 수, 소수 1자리 ("461%"는 100%를 넘어 오해를 산다 → "4.6 cores") */
export function cpuCores(pct: number): string {
  return (Math.max(0, pct) / 100).toFixed(1);
}
