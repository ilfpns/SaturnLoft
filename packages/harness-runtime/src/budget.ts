import { dayKey, type AgentState, type HarnessBudget } from '@oma/shared';

/**
 * 오피스 에이전트들의 오늘(로컬 날짜) 비용 합 — API 키 에이전트만 (user decision, dev3-39). Subscription CLIs
 * (Claude Code, Codex, …) and webhook / token-only agents don't pay per token: their tokens never count toward the
 * dollar budget, so they never trigger budget-stop.
 */
export function officeCostToday(agents: readonly AgentState[], officeId: string, now: number): number {
  const key = dayKey(now);
  let sum = 0;
  for (const a of agents) if (a.office?.id === officeId && a.source === 'api') sum += a.usage?.daily?.[key]?.costUsd ?? 0;
  return sum;
}

export const BUDGET_WARN = 0.8;

/** 예산 상태: 상한 없음 → none, 80%↑ warning, 100%↑ stop */
export function budgetState(todayUsd: number, limitUsd: number | null): HarnessBudget {
  const b: HarnessBudget = { todayUsd, limitUsd, state: 'none' };
  if (limitUsd === null) return b;
  b.state = todayUsd >= limitUsd ? 'stop' : todayUsd >= limitUsd * BUDGET_WARN ? 'warning' : 'ok';
  return b;
}
