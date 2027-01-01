import { costToday, HUMAN_ATTENTIONS, isOpenConflict, LOUNGE_OFFICE, type AgentOffice, type Conflict, type AgentState, type Gate, type GateKind, type HarnessRuntimeState, type Task, type TaskAttention } from '@oma/shared';
import { contextRatio, moneyUsage } from '../control.ts';
import { statusRank, WORKING_KINDS } from './dashboardModel.ts';
import { taskTimeline, type StepId } from './taskBoard.ts';
import { conflictText, detailText, msgText, t } from '../i18n/index.ts';

/** 공용 라운지 이름은 지금 언어로 */
const officeOf = (a: AgentState): AgentOffice => {
  const o = a.office ?? LOUNGE_OFFICE;
  return o.id === LOUNGE_OFFICE.id ? { ...o, name: t('office.lounge') } : o;
};

/**
 * 실제로 마지막에 뭔가 한 시각: 로그에서 약한(herdr 상태 신호)·메타 이벤트를 뺀 가장 최근 ts.
 * herdr가 "살아 있음"만 알리는 약한 idle이 lastTs를 지금으로 당겨서 "마지막 활동"이 모두 방금이 되는 걸 막는다.
 */
export function lastActivity(a: AgentState): number {
  let best = -Infinity;
  for (const e of a.log) if (e.mode !== 'weak' && e.mode !== 'meta' && e.ts > best) best = e.ts;
  return Number.isFinite(best) ? best : a.lastTs;
}

export interface AttentionItem {
  agent: AgentState;
  kind: 'waiting' | 'error' | 'context';
  text: string;
  /** 이 상태가 된 시각 (대기·오류) */
  since?: number;
  /** 컨텍스트 사용률 (context) */
  ratio?: number;
  office: AgentOffice;
}

export const CONTEXT_WARN = 0.8;

/** "주의 필요": 사용자 대기(오래된 것부터) → 오류 → 컨텍스트 80% 이상(높은 것부터). offline 제외. */
export function attentionItems(agents: readonly AgentState[]): AttentionItem[] {
  const live = agents.filter((a) => a.status !== 'offline');
  const since = (a: AgentState) => a.statusSince ?? a.lastTs;
  const waiting = live
    .filter((a) => a.status === 'waiting-user')
    .sort((a, b) => since(a) - since(b))
    .map((a): AttentionItem => ({ agent: a, kind: 'waiting', text: detailText(a.detail) ?? t('alert.waitingUser'), since: since(a), office: officeOf(a) }));
  const errors = live
    .filter((a) => a.status === 'error')
    .sort((a, b) => since(a) - since(b))
    .map((a): AttentionItem => ({ agent: a, kind: 'error', text: detailText(a.detail) ?? t('att.errorHappened'), since: since(a), office: officeOf(a) }));
  const context = live
    .map((a) => ({ a, r: contextRatio(a.usage) }))
    .filter((x): x is { a: AgentState; r: number } => x.r !== undefined && x.r >= CONTEXT_WARN)
    .sort((x, y) => y.r - x.r)
    .map(({ a, r }): AttentionItem => ({ agent: a, kind: 'context', text: t('att.contextText', { pct: Math.round(r * 100) }), ratio: r, office: officeOf(a) }));
  return [...waiting, ...errors, ...context];
}

/** 하네스 "주의 필요" (오피스 하네스 Task·예산) */
export interface HarnessAttentionItem {
  key: string;
  kind: Extract<TaskAttention, 'needs-human' | 'merge-conflict' | 'gate-failed' | 'approval-waiting' | 'stalled' | 'budget-stop' | 'rate-limited' | 'role-error'> | 'gate-pending' | 'locked' | 'conflict';
  officeId: string;
  officeName: string;
  title: string;
  text: string;
  taskId?: string;
  since?: number;
  /** 쿨다운이 끝나는 시각 (rate-limited: 카드가 남은 시간을 그린다) */
  until?: number;
  /** gate-failed: 실패한 단계 (검사·리뷰·합치기) */
  step?: StepId;
  /** gate-failed: stopped before merging — changed files outside its area (qa-28 N4) */
  outside?: true;
  /** gate-failed: the test command never ran (qa-40 m2) */
  cantRun?: true;
  /** gate-pending: 가장 오래 기다린 승인 게이트 종류 (질문 문구) */
  gate?: GateKind;
  /** gate-pending: 기다리는 게이트 수 */
  count?: number;
}

/** 카드 보조 줄용 짧은 이유: 첫 줄의 " — " 앞까지 (작업 경로·브랜치 같은 뒷부분은 뺀다) */
export function shortReason(text: string): string {
  const first = (text.split('\n')[0] ?? '').split(/\s+[—–]\s+/)[0]!.trim();
  return first.length > 90 ? `${first.slice(0, 89)}…` : first;
}

/** 확인 필요 카드 순서: 사람에게 묻는 것(대기·승인·결정) → 막힘·실패 → 경고 */
export function harnessRank(k: HarnessAttentionItem['kind']): number {
  if (k === 'gate-pending' || k === 'approval-waiting' || k === 'needs-human') return 0;
  if (k === 'stalled' || k === 'budget-stop' || k === 'rate-limited') return 2;
  return 1;
}

export function agentRank(k: AttentionItem['kind']): number {
  return k === 'waiting' ? 0 : k === 'error' ? 1 : 2;
}

const HARNESS_ORDER: readonly HarnessAttentionItem['kind'][] = [
  'needs-human',
  'merge-conflict',
  'gate-failed',
  'role-error',
  'conflict',
  'locked',
  'gate-pending',
  'approval-waiting',
  'stalled',
  'budget-stop',
  'rate-limited',
];

const LIMIT_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

/** 남은 시간 (1분 미만은 초) */
export function leftKo(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s < 60 ? t('time.sec', { n: s }) : t('time.min', { n: Math.ceil(s / 60) });
}

/**
 * 하네스 알림: 사람에게 넘어온 실패·병합 충돌·게이트 불통과, 승인 대기, 멈춤 경고는 Task마다,
 * 예산 중지·승인 대기 게이트·역할 설정 오류·다른 서버가 잠금·레이트리밋(대기 Task가 있을 때, 종류마다)은 오피스마다 하나.
 * 다른 하네스와의 해결 불가 충돌(conflicts)은 충돌마다.
 * officeIds가 있으면 그 오피스만 (대시보드 오피스 필터).
 */
export function harnessAttentionItems(
  tasks: readonly Task[],
  runtimes: Readonly<Record<string, HarnessRuntimeState>>,
  officeName: (id: string) => string,
  officeIds?: ReadonlySet<string>,
  conflicts: Readonly<Record<string, readonly Conflict[]>> = {},
  gates: Readonly<Record<string, readonly Gate[] | undefined>> = {},
): HarnessAttentionItem[] {
  const out: HarnessAttentionItem[] = [];
  const keep = (id: string) => !officeIds || officeIds.has(id);
  for (const [officeId, list] of Object.entries(conflicts)) {
    if (!keep(officeId)) continue;
    for (const c of list) {
      if (!isOpenConflict(c)) continue;
      const ct = conflictText(c);
      out.push({
        key: `${officeId}:conflict:${c.id}`,
        kind: 'conflict',
        officeId,
        officeName: officeName(officeId),
        title: `${c.code ? `${c.code} · ` : ''}${ct.what.replace(/`/g, '')}`,
        text: `${ct.with.replace(/`/g, '')} → ${(ct.fix[0] ?? '').replace(/`/g, '')}`,
        since: c.detectedAt,
      });
    }
  }
  for (const t of tasks) {
    if (!t.office || !keep(t.office) || !t.attention || t.attention === 'budget-stop' || !HUMAN_ATTENTIONS.includes(t.attention)) continue;
    const kind = t.attention as HarnessAttentionItem['kind'];
    const item: HarnessAttentionItem = { key: `${t.office}:${t.id}`, kind, officeId: t.office, officeName: officeName(t.office), title: t.title, text: msgText(t.reasonMsg, t.reason), taskId: t.id };
    const since = kind === 'needs-human' || kind === 'merge-conflict' || kind === 'gate-failed' ? t.endedAt : t.startedAt;
    if (since !== undefined) item.since = since;
    if (kind === 'gate-failed') {
      const step = taskTimeline(t).find((s) => s.state === 'failed');
      if (step && step.id !== 'work' && step.id !== 'assigned') item.step = step.id;
      if (step?.outside) item.outside = true;
      if (step?.cantRun) item.cantRun = true;
    }
    out.push(item);
  }
  for (const r of Object.values(runtimes)) {
    if (keep(r.officeId) && r.state === 'locked' && r.lockedBy)
      out.push({
        key: `${r.officeId}:locked`,
        kind: 'locked',
        officeId: r.officeId,
        officeName: officeName(r.officeId),
        title: t('hatt.lockedTitle'),
        text: t('hatt.lockedText', { pid: r.lockedBy.pid, host: r.lockedBy.host }),
      });
    if (keep(r.officeId) && r.roleErrors?.length)
      out.push({
        key: `${r.officeId}:roles`,
        kind: 'role-error',
        officeId: r.officeId,
        officeName: officeName(r.officeId),
        title: t('hatt.roleErrors', { n: r.roleErrors.length }),
        text: r.roleErrors.join(' · '),
      });
    if (keep(r.officeId) && r.limits?.length) {
      const waiting = tasks.filter((t) => t.office === r.officeId && t.status === 'queued').length;
      if (waiting)
        for (const l of r.limits)
          out.push({
            key: `${r.officeId}:limit:${l.kind}`,
            kind: 'rate-limited',
            officeId: r.officeId,
            officeName: officeName(r.officeId),
            title: t('hatt.limitTitle', { kind: LIMIT_NAME[l.kind] ?? l.kind }),
            text: t('hatt.limitText', { reason: msgText(l.reasonMsg, l.reason), n: waiting }),
            until: l.until,
          });
    }
    if (keep(r.officeId) && r.gatesPending) {
      // 가장 오래 기다린 게이트의 질문 ("main에 합칠까요?") — 게이트 목록을 아직 못 받았으면 개수만
      const oldest = (gates[r.officeId] ?? []).filter((g) => g.status === 'pending').sort((a, b) => a.createdAt - b.createdAt)[0];
      out.push({
        key: `${r.officeId}:gates`,
        kind: 'gate-pending',
        officeId: r.officeId,
        officeName: officeName(r.officeId),
        title: t('hatt.gatesTitle', { n: r.gatesPending }),
        text: t('hatt.gatesText'),
        count: r.gatesPending,
        ...(oldest ? { gate: oldest.kind, since: oldest.createdAt } : {}),
      });
    }
    if (!keep(r.officeId) || r.budget?.state !== 'stop') continue;
    const waiting = tasks.filter((t) => t.office === r.officeId && t.status === 'queued').length;
    out.push({
      key: `${r.officeId}:budget`,
      kind: 'budget-stop',
      officeId: r.officeId,
      officeName: officeName(r.officeId),
      title: t('hatt.budgetTitle'),
      text: t('hatt.budgetText', { today: r.budget.todayUsd.toFixed(2), limit: (r.budget.limitUsd ?? 0).toFixed(2), n: waiting }),
    });
  }
  return out.sort((a, b) => HARNESS_ORDER.indexOf(a.kind) - HARNESS_ORDER.indexOf(b.kind) || (a.since ?? 0) - (b.since ?? 0));
}

export type SortKey = 'status' | 'name' | 'context' | 'tokens' | 'cost' | 'activity';
export type SortDir = 'asc' | 'desc';

/** 열마다 "자연스러운" 첫 방향: 숫자·시간은 큰 것부터, 이름·상태는 작은 것부터 */
export const DEFAULT_DIR: Record<SortKey, SortDir> = { status: 'asc', name: 'asc', context: 'desc', tokens: 'desc', cost: 'desc', activity: 'desc' };

function sortValue(a: AgentState, key: SortKey): number | string {
  switch (key) {
    case 'status':
      return statusRank(a.status);
    case 'name':
      return a.name.toLowerCase();
    case 'context':
      return contextRatio(a.usage) ?? -1;
    case 'tokens':
      return a.tokens.in + a.tokens.out;
    case 'cost':
      return costToday(moneyUsage(a)) ?? -1;
    case 'activity':
      return lastActivity(a);
  }
}

/** 정렬 (안정): 같은 값이면 상태 순위 → 최근 활동 → 이름 */
export function sortAgents(list: readonly AgentState[], key: SortKey, dir: SortDir): AgentState[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    let c = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number);
    if (key === 'cost') {
      // only the dollars the table can show (API-key agents, qa-20 N5): today → total → name
      if (c === 0) c = (moneyUsage(a)?.costUsd ?? -1) - (moneyUsage(b)?.costUsd ?? -1);
      return c !== 0 ? c * sign : a.name.localeCompare(b.name);
    }
    if (c !== 0) return c * sign;
    return statusRank(a.status) - statusRank(b.status) || lastActivity(b) - lastActivity(a) || a.name.localeCompare(b.name);
  });
}

export interface OfficeGroup {
  office: AgentOffice;
  /** offline이 아닌 에이전트 (정렬됨) */
  active: AgentState[];
  /** 자리 비움 (기본 접힘) */
  away: AgentState[];
  working: number;
  waiting: number;
  errors: number;
}

/** 오피스별 그룹. 그룹 순서: 대기·오류가 있는 곳 → 일하는 수 → 인원 → 이름 */
export function groupByOffice(list: readonly AgentState[], key: SortKey, dir: SortDir): OfficeGroup[] {
  const map = new Map<string, OfficeGroup>();
  for (const a of list) {
    const o = officeOf(a);
    let g = map.get(o.id);
    if (!g) {
      g = { office: o, active: [], away: [], working: 0, waiting: 0, errors: 0 };
      map.set(o.id, g);
    }
    if (a.status === 'offline') g.away.push(a);
    else g.active.push(a);
    if (WORKING_KINDS.has(a.status)) g.working++;
    if (a.status === 'waiting-user') g.waiting++;
    if (a.status === 'error') g.errors++;
  }
  const groups = [...map.values()];
  for (const g of groups) {
    g.active = sortAgents(g.active, key, dir);
    g.away = sortAgents(g.away, 'activity', 'desc');
  }
  const attention = (g: OfficeGroup) => (g.waiting + g.errors > 0 ? 1 : 0);
  return groups.sort(
    (a, b) =>
      attention(b) - attention(a) ||
      b.working - a.working ||
      b.active.length - a.active.length ||
      a.office.name.localeCompare(b.office.name),
  );
}

/** 검색: 이름 · 하는 일 · 오피스 · 모델 · id (공백으로 나눈 단어 모두 포함) */
export function matchesQuery(a: AgentState, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [a.name, a.detail, officeOf(a).name, a.usage?.model, a.id, a.source].filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

// ─── 대시보드 목록 필터 (brief-10 §3-5) ─────────────────────

export type DashGroup = 'attention' | 'working' | 'resting';

/** 기다림·막힘 → 확인 필요, 생각·도구·작성 → 일하는 중, 나머지(쉬는 중·자리 비움) → 쉬는 중 */
export function dashGroup(a: AgentState): DashGroup {
  if (a.status === 'waiting-user' || a.status === 'error') return 'attention';
  if (WORKING_KINDS.has(a.status)) return 'working';
  return 'resting';
}

export function matchesDashFilter(a: AgentState, f: DashGroup | 'all'): boolean {
  return f === 'all' || dashGroup(a) === f;
}

/**
 * 필터 칩 개수. offline(자리 비움)은 세지 않는다 — 머리 줄 "에이전트 N명"과 같은 기준이고,
 * 자리 비움은 표에서 오피스마다 접힌 "자리 비움 n명"으로만 보인다 (qa-18 C6)
 */
export function dashFilterCounts(agents: readonly AgentState[]): Record<DashGroup | 'all', number> {
  const c = { all: 0, attention: 0, working: 0, resting: 0 };
  for (const a of agents) {
    if (a.status === 'offline') continue;
    c.all++;
    c[dashGroup(a)]++;
  }
  return c;
}
