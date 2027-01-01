import { LOUNGE_OFFICE, type AgentOffice, type AgentState, type HarnessRuntimeState, type Task } from '@oma/shared';
import { visibleInOffice } from './office/layout.ts';
import { pickMainAgent } from './control.ts';
import { WORKING_KINDS } from './views/dashboardModel.ts';
import { t } from './i18n/index.ts';

export interface OfficeSummary extends AgentOffice {
  /** 오피스에 그려지는 에이전트 (오래된 offline 제외) */
  agentIds: string[];
  total: number;
  working: number;
  waiting: number;
  errors: number;
  /** finished agents (qa-27 U14: done, not "sleeping") */
  done?: number;
  mainId?: string;
}

/**
 * 프로젝트 보조 줄 (brief-30 §7 correction): "<가장 급한 상태> · N agents".
 * 급한 순서 waiting > failing > working > sleeping. 칩 단어와 같은 말 (dev-85: 한국어 화면은 한국어). 앞에 기호는 없다 (타일이 이미 보여 준다)
 */
export function projectStatusLine(o: Pick<OfficeSummary, 'total' | 'working' | 'waiting' | 'errors' | 'done'>): string {
  // qa-27 U14: a project whose agents all finished is "done", not "sleeping"
  const word = o.waiting > 0 ? t('st.waiting') : o.errors > 0 ? t('status.errorShort') : o.working > 0 ? t('st.tool') : o.total > 0 && (o.done ?? 0) >= o.total ? t('st.done') : t('st.idle');
  return t('proj.line', { word, n: o.total });
}

/** the Master selection when the project has no lead agent — the center planet is still selectable (dev3-46) */
export const MASTER_SEL_PREFIX = 'master:';
export const masterSel = (officeId: string): string => `${MASTER_SEL_PREFIX}${officeId}`;
export const isMasterSel = (id: string | null | undefined): boolean => !!id && id.startsWith(MASTER_SEL_PREFIX);
/** what "Master" selects in a project: its lead (main) agent, else the synthetic Master */
export const masterSelection = (mainId: string | undefined, officeId: string): string => mainId ?? masterSel(officeId);

export function officeOf(a: AgentState): AgentOffice {
  const o = a.office ?? LOUNGE_OFFICE;
  // 공용 라운지 이름은 지금 언어로 (서버는 한국어 이름을 보낸다)
  return o.id === LOUNGE_OFFICE.id ? { ...o, name: t('office.lounge') } : o;
}

/** 한 오피스의 에이전트들 (offline 포함 — 그리기 쪽에서 오래된 offline을 거른다) */
export function agentsInOffice(agents: Record<string, AgentState>, officeId: string): Record<string, AgentState> {
  const out: Record<string, AgentState> = {};
  for (const a of Object.values(agents)) if (officeOf(a).id === officeId) out[a.id] = a;
  return out;
}

/**
 * 오피스 목록: 보이는 에이전트가 하나라도 있는 오피스 + 서버가 남겨 두는 프로젝트 (팀이나 목표 기록이 있는 곳 — dev2-56, qa-38 A1:
 * 에이전트가 30분 넘게 조용해도 목록에서 빠지지 않는다. 사용자가 뺄 때까지).
 * 정렬: 대기/오류가 있는 오피스 → 일하는 수 → 인원 → 이름.
 */
export function buildOffices(agents: Record<string, AgentState>, now: number, pinned: string | null = null, kept: readonly AgentOffice[] = []): OfficeSummary[] {
  const map = new Map<string, OfficeSummary>();
  for (const a of Object.values(agents)) {
    if (!visibleInOffice(a, now)) continue;
    const o = officeOf(a);
    let s = map.get(o.id);
    if (!s) {
      s = { ...o, agentIds: [], total: 0, working: 0, waiting: 0, errors: 0, done: 0 };
      map.set(o.id, s);
    }
    s.agentIds.push(a.id);
    s.total++;
    if (WORKING_KINDS.has(a.status)) s.working++;
    if (a.status === 'waiting-user') s.waiting++;
    if (a.status === 'error') s.errors++;
    if (a.status === 'done') s.done = (s.done ?? 0) + 1;
  }
  for (const o of kept) if (!map.has(o.id)) map.set(o.id, { ...o, agentIds: [], total: 0, working: 0, waiting: 0, errors: 0, done: 0 });
  const list = [...map.values()];
  for (const s of list) {
    const main = pickMainAgent(agentsInOffice(agents, s.id), pinned);
    if (main) s.mainId = main;
  }
  const attention = (s: OfficeSummary) => (s.waiting + s.errors > 0 ? 1 : 0);
  return list.sort(
    (a, b) => attention(b) - attention(a) || b.working - a.working || b.total - a.total || a.name.localeCompare(b.name),
  );
}

/** 오피스마다의 메인 에이전트 id들 (아이콘의 토성 고리용). 같은 agents·pinned면 다시 계산하지 않는다 */
let mainCache: { agents: Record<string, AgentState>; pinned: string | null; ids: Set<string> } | undefined;
export function mainAgentIds(agents: Record<string, AgentState>, pinned: string | null): Set<string> {
  if (mainCache && mainCache.agents === agents && mainCache.pinned === pinned) return mainCache.ids;
  const byOffice = new Map<string, Record<string, AgentState>>();
  for (const a of Object.values(agents)) {
    const id = officeOf(a).id;
    let m = byOffice.get(id);
    if (!m) byOffice.set(id, (m = {}));
    m[a.id] = a;
  }
  const ids = new Set<string>();
  for (const m of byOffice.values()) {
    const main = pickMainAgent(m, pinned && m[pinned] ? pinned : null);
    if (main) ids.add(main);
  }
  mainCache = { agents, pinned, ids };
  return ids;
}

/** 시작 오피스: 마지막으로 본 오피스(아직 있으면), 없으면 일하는 에이전트가 가장 많은 오피스 */
export function pickStartOffice(offices: readonly OfficeSummary[], last: string | null): string | undefined {
  if (last && offices.some((o) => o.id === last)) return last;
  let best: OfficeSummary | undefined;
  for (const o of offices) if (!best || o.working > best.working || (o.working === best.working && o.total > best.total)) best = o;
  return best?.id;
}

/**
 * 해시·북마크의 오피스가 없을 때 갈 곳: 일하는 에이전트가 가장 많은 오피스, 하나도 없으면 로비.
 * 지금 오피스가 목록에 있으면 undefined (그대로 둔다).
 */
export function staleOfficeFallback(offices: readonly OfficeSummary[], current: string | null): { officeId: string } | { view: 'lobby' } | undefined {
  if (!current || offices.some((o) => o.id === current)) return undefined;
  const start = pickStartOffice(offices, null);
  return start ? { officeId: start } : { view: 'lobby' };
}

/** 이전/다음 오피스 (순환). 현재가 목록에 없으면 첫 번째 */
export function neighborOffice(offices: readonly OfficeSummary[], current: string | null, dir: 1 | -1): string | undefined {
  if (offices.length === 0) return undefined;
  const i = offices.findIndex((o) => o.id === current);
  if (i < 0) return offices[0]!.id;
  return offices[(i + dir + offices.length) % offices.length]!.id;
}

/** 지금 보고 있지 않은 오피스 중 대기/오류가 있는 것 (상단 알림 배지) */
/** 상단 바 "확인 필요" 알약: 모든 오피스의 대기 + 막힘 합, 툴팁용 오피스 목록 ("acme · 2, docs · 1") */
export function attentionSummary(offices: readonly OfficeSummary[]): { total: number; names: string } {
  const hit = offices.filter((o) => o.waiting + o.errors > 0);
  return { total: hit.reduce((n, o) => n + o.waiting + o.errors, 0), names: hit.map((o) => `${o.name} · ${o.waiting + o.errors}`).join(', ') };
}

/**
 * The one "waiting for you" definition (qa-24 N5, qa-28 M2):
 * - agents waiting for a reply (status waiting-user — never failing ones), from any tool;
 * - per project with a harness, the server inbox count (`/api/inbox/count` + ws `inbox`, plan-16 S2): merge approvals, failed
 *   and needs-a-human tasks (grouped by cause), escalated goals, permission questions, previews, contracts, team settings.
 *   A harness pane stopped at a permission prompt is an inbox item (the server names it in `asking`), so it isn't counted
 *   again as a waiting agent;
 * - a project whose inbox count isn't known yet falls back to the client tally: pending approvals + needs-a-human tasks.
 * `officeId` limits it to one project (phone sheet at project level); none = all projects.
 */
export function waitingFor(
  agents: Record<string, AgentState>,
  runtimes: Record<string, Pick<HarnessRuntimeState, 'gatesPending'>>,
  officeId?: string | null,
  tasks: readonly Task[] = [],
  inbox: Readonly<Record<string, InboxCountLike>> = {},
): { questions: AgentState[]; approvals: { officeId: string; n: number }[]; humans: Task[]; inbox: { officeId: string; n: number }[]; n: number } {
  const here = (id: string | undefined) => !officeId || id === officeId;
  const known = (id: string | undefined) => !!id && id in inbox;
  const questions = Object.values(agents)
    .filter((a) => a.status === 'waiting-user' && here(officeOf(a).id) && !inbox[officeOf(a).id]?.asking?.includes(a.name))
    .sort((a, b) => (a.statusSince ?? a.lastTs) - (b.statusSince ?? b.lastTs));
  const approvals = Object.entries(runtimes)
    .map(([id, r]) => ({ officeId: id, n: Math.max(0, r.gatesPending ?? 0) }))
    .filter((r) => r.n > 0 && here(r.officeId) && !known(r.officeId));
  const humans = needsHuman(tasks).filter((x) => here(x.office) && !known(x.office));
  const fromInbox = Object.entries(inbox)
    .map(([id, c]) => ({ officeId: id, n: Math.max(0, c.n) }))
    .filter((r) => r.n > 0 && here(r.officeId));
  const sum = (l: { n: number }[]) => l.reduce((n, r) => n + r.n, 0);
  return { questions, approvals, humans, inbox: fromInbox, n: questions.length + sum(approvals) + humans.length + sum(fromInbox) };
}

/** a project's server inbox count (store `inbox`): n items, and the herdr agents whose permission question is one of them */
export interface InboxCountLike {
  n: number;
  asking?: readonly string[];
}

/** harness tasks stopped for a person (qa-27 B1): failed with "needs a human", oldest first */
export function needsHuman(tasks: readonly Task[]): Task[] {
  return tasks.filter((x) => !!x.office && x.status === 'failed' && x.attention === 'needs-human').sort((a, b) => (a.endedAt ?? a.createdAt ?? 0) - (b.endedAt ?? b.createdAt ?? 0));
}

/**
 * Universe waiting count (qa-19 B2): `waitingFor` across all projects. One number for the rail count, the Waiting
 * popover, the dashboard "Waiting for you" card and the phone list.
 */
export function waitingTotal(
  agents: Record<string, AgentState>,
  runtimes: Record<string, Pick<HarnessRuntimeState, 'gatesPending'>>,
  tasks: readonly Task[] = [],
  inbox: Readonly<Record<string, InboxCountLike>> = {},
): number {
  return waitingFor(agents, runtimes, undefined, tasks, inbox).n;
}

export function otherOfficeAlerts(offices: readonly OfficeSummary[], current: string | null): OfficeSummary[] {
  return offices.filter((o) => o.id !== current && o.waiting + o.errors > 0);
}

// ─── URL 해시 ────────────────────────────────────────────

export type Route = { view: 'lobby' } | { view: 'office'; officeId?: string } | { view: 'dashboard' | 'graph' | 'connections' | 'home' | 'phone' | 'help' };

/** #/office/<id>, #/lobby, #/dashboard, #/graph, #/connections. 모르는 값이면 undefined */
export function parseHash(hash: string): Route | undefined {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [head, arg] = parts;
  if (!head) return undefined;
  if (head === 'office') return arg ? { view: 'office', officeId: arg } : { view: 'office' };
  if (head === 'lobby' || head === 'dashboard' || head === 'graph' || head === 'connections' || head === 'home' || head === 'phone' || head === 'help') return { view: head };
  return undefined;
}

export function formatHash(view: string, officeId: string | null): string {
  if (view === 'office') return officeId ? `#/office/${encodeURIComponent(officeId)}` : '#/office';
  return `#/${view}`;
}

/**
 * 환영 카드(EmptyState)를 띄울지: 첫 스냅샷을 받았고 서버와 연결돼 있으며 보이는 오피스가 하나도 없을 때만.
 * 끊긴 동안에는 마지막 데이터를 그대로 두고 카드를 띄우지 않는다
 */
export function stationEmpty(s: { loaded: boolean; connected: boolean; agents: Record<string, AgentState> }, now: number): boolean {
  if (!s.loaded || !s.connected) return false;
  return !Object.values(s.agents).some((a) => visibleInOffice(a, now));
}
