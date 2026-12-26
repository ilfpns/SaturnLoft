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
const SOURCE_ORDER: readonly AgentSource[] = ['claude-code', 'codex', 'api', 'ollama', 'webhook', 'mcp'];
export function presentSources(agents: readonly AgentState[]): AgentSource[] {
  const have = new Set(agents.map((a) => a.source));
  return SOURCE_ORDER.filter((s) => have.has(s));
}

/** 큰 수를 짧게 (12,345 → 12.3k, 1,234,567 → 1.23M, 2,255,510,000 → 2.26B) */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 2 : 1)}k`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 100_000_000 ? 2 : 1)}M`;
  return `${(n / 1_000_000_000).toFixed(2)}B`;
}
