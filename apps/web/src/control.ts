import { costThisWeek, costToday, type AgentState, type AgentUsage } from '@oma/shared';
import { sortForDashboard, WORKING_KINDS } from './views/dashboardModel.ts';
import { detailText, t } from './i18n/index.ts';

const parentOf = (a: AgentState): string | undefined => (typeof a.meta?.parent === 'string' && a.meta.parent ? a.meta.parent : undefined);
const herdrName = (a: AgentState): string | undefined => {
  const h = a.meta?.herdr;
  const n = typeof h === 'object' && h !== null ? (h as { name?: unknown }).name : undefined;
  return typeof n === 'string' ? n : undefined;
};

/**
 * 메인 에이전트: (1) 사용자가 지정한 에이전트(있으면), (2) herdr 이름이 master로 끝나는 에이전트,
 * (3) 서브에이전트가 가장 많은 최상위 에이전트(1명 이상), 없으면 undefined.
 * 2·3은 offline이 아닌 에이전트 중에서 고른다.
 */
export function pickMainAgent(agents: Record<string, AgentState>, pinned: string | null | undefined): string | undefined {
  if (pinned && agents[pinned]) return pinned;
  const live = Object.values(agents).filter((a) => a.status !== 'offline');
  const masters = live.filter((a) => /master$/i.test(herdrName(a) ?? ''));
  if (masters.length) return masters.sort((a, b) => b.lastTs - a.lastTs)[0]!.id;
  const subs = new Map<string, number>();
  for (const a of Object.values(agents)) {
    const p = parentOf(a);
    if (p) subs.set(p, (subs.get(p) ?? 0) + 1);
  }
  let best: AgentState | undefined;
  let bestN = 0;
  for (const a of live) {
    if (parentOf(a)) continue;
    const n = subs.get(a.id) ?? 0;
    if (n > bestN || (n === bestN && n > 0 && best && a.lastTs > best.lastTs)) {
      best = a;
      bestN = n;
    }
  }
  return bestN > 0 ? best!.id : undefined;
}

export interface TeamRow {
  agent: AgentState;
  depth: 0 | 1;
}

/**
 * 관제 패널 팀 표: offline 제외, 메인이 맨 위, 나머지 최상위는 대시보드 정렬(사람 필요 → 일하는 중 → …),
 * 서브에이전트는 부모 바로 아래 들여쓰기(부모가 표에 없으면 최상위로).
 */
export function teamRows(agents: Record<string, AgentState>, mainId: string | undefined): TeamRow[] {
  const live = Object.values(agents).filter((a) => a.status !== 'offline');
  const ids = new Set(live.map((a) => a.id));
  const children = new Map<string, AgentState[]>();
  const tops: AgentState[] = [];
  for (const a of live) {
    const p = parentOf(a);
    if (p && ids.has(p)) {
      const list = children.get(p);
      if (list) list.push(a);
      else children.set(p, [a]);
    } else tops.push(a);
  }
  const sorted = sortForDashboard(tops);
  const main = sorted.findIndex((a) => a.id === mainId);
  if (main > 0) sorted.unshift(...sorted.splice(main, 1));
  const rows: TeamRow[] = [];
  for (const a of sorted) {
    rows.push({ agent: a, depth: 0 });
    for (const c of sortForDashboard(children.get(a.id) ?? [])) rows.push({ agent: c, depth: 1 });
  }
  return rows;
}

/** 컨텍스트 사용률 0~1 (모르면 undefined) */
export function contextRatio(u: AgentUsage | undefined): number | undefined {
  if (!u || u.contextTokens === undefined || !u.contextWindow) return undefined;
  return u.contextTokens / u.contextWindow;
}

export type GaugeLevel = 'ok' | 'warn' | 'danger';

/** 80% 이상 노랑, 90% 이상 빨강 */
export function gaugeLevel(ratio: number): GaugeLevel {
  if (ratio >= 0.9) return 'danger';
  if (ratio >= 0.8) return 'warn';
  return 'ok';
}

export interface Alert {
  agentId: string;
  name: string;
  kind: 'context' | 'waiting' | 'error';
  text: string;
}

/** 주의 목록: 사용자 대기 → 오류 → 컨텍스트 80% 이상 */
export function alertsFor(agents: readonly AgentState[]): Alert[] {
  const out: Alert[] = [];
  for (const a of agents) if (a.status === 'waiting-user') out.push({ agentId: a.id, name: a.name, kind: 'waiting', text: detailText(a.detail) ?? t('alert.waitingUser') });
  for (const a of agents) if (a.status === 'error') out.push({ agentId: a.id, name: a.name, kind: 'error', text: detailText(a.detail) ?? t('status.errorShort') });
  for (const a of agents) {
    const r = contextRatio(a.usage);
    if (r !== undefined && r >= 0.8 && a.status !== 'offline') out.push({ agentId: a.id, name: a.name, kind: 'context', text: t('alert.context', { pct: Math.round(r * 100) }) });
  }
  return out;
}

/**
 * Money rule (brief-30 §34-1, qa-19 B8), one rule everywhere: dollars come only from API-key agents (they pay per token).
 * Subscription CLIs / webhooks / local models report tokens — tokens, not dollars, even when a price table could guess.
 */
export const paysPerToken = (a: Pick<AgentState, 'source'>): boolean => a.source === 'api';
/**
 * the project has an API-key agent — the only spend the harness daily budget counts (dev3-39). Without one, every
 * dollar budget UI (assign dialog cost line, budget meter, goal cost, phone budget) is hidden
 */
export function officeHasApi(agents: Record<string, AgentState>, officeId: string | null | undefined): boolean {
  if (!officeId) return false;
  for (const a of Object.values(agents)) if (a.office?.id === officeId && paysPerToken(a)) return true;
  return false;
}
/** an agent's dollar usage — undefined for agents that don't pay per token */
export const moneyUsage = (a: Pick<AgentState, 'source' | 'usage'>): AgentUsage | undefined => (paysPerToken(a) ? a.usage : undefined);

export interface TeamTotals {
  agents: number;
  working: number;
  waiting: number;
  tokensIn: number;
  tokensOut: number;
  /** API-key agents in the list (the only ones with dollars) */
  apiAgents: number;
  /** 단가를 아는 API 키 에이전트들의 합 (세션 누적) */
  costUsd: number;
  /** 그중 오늘(로컬) 쓴 것 */
  costToday: number;
  /** 그중 이번 주(월요일 시작) 쓴 것 */
  costWeek: number;
  /** 비용을 모르는(단가표에 없는 모델) API 키 에이전트 수 */
  unpriced: number;
}

/** now = 오늘·이번 주를 가르는 기준 (날이 바뀌면 다시 부르면 된다) */
export function teamTotals(agents: readonly AgentState[], now: number = Date.now()): TeamTotals {
  const t: TeamTotals = { agents: 0, working: 0, waiting: 0, tokensIn: 0, tokensOut: 0, apiAgents: 0, costUsd: 0, costToday: 0, costWeek: 0, unpriced: 0 };
  for (const a of agents) {
    t.tokensIn += a.tokens.in;
    t.tokensOut += a.tokens.out;
    if (paysPerToken(a)) {
      t.apiAgents++;
      if (a.usage?.costUsd !== undefined) {
        t.costUsd += a.usage.costUsd;
        t.costToday += costToday(a.usage, now) ?? 0;
        t.costWeek += costThisWeek(a.usage, now) ?? 0;
      } else if (a.tokens.in + a.tokens.out > 0) t.unpriced++;
    }
    if (a.status === 'offline') continue;
    t.agents++;
    if (WORKING_KINDS.has(a.status)) t.working++;
    if (a.status === 'waiting-user') t.waiting++;
  }
  return t;
}

/** 비용 서식 하나로: $12.34 · $1,234.50 · 1센트 미만은 <$0.01 */
export function formatUsd(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '—';
  if (n > 0 && n < 0.005) return '<$0.01';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** 1h 23m / 12m / 45s */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}
