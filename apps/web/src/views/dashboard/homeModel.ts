import { ADAPTER_DETAIL, costToday, dayKey, DAILY_KEEP_DAYS, weekDayKeys, type AgentState, type DailyUsage, type Gate, type HarnessRuntimeState, type RepoState, type Task } from '@oma/shared';
import { toneOf, type Tone } from '../../components/ui.tsx';
import { officeOf, type OfficeSummary } from '../../offices.ts';
import { detailText } from '../../i18n/index.ts';
import { gateRoute } from '../gateRoute.ts';
import { goalScope, planetProgress, tokensToday } from '../../universe/model.ts';
import { goalPanel } from '../taskGoal.ts';
import { blockGoal } from '../blockModel.ts';
import { taskWorkerName } from '../../taskWorker.ts';
import { sourceName } from '../../easy.ts';

/**
 * Dashboard v3 (brief-27 §3-7, pure): one question per card —
 * now (who is doing what) · waiting for you · cost today · done today · tokens · projects.
 */

/** "by this evening" estimate horizon (local hour) */
export const EVENING_HOUR = 20;

const DAY = 86_400_000;
const startOfDay = (now: number) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export interface NowRow {
  id: string;
  name: string;
  project: string;
  task?: string;
  tone: Tone;
  /** 0..1 or undefined (no measurable work) */
  progress?: number;
  lead: boolean;
}

export interface DoneItem {
  ts: number;
  title: string;
  who?: string;
  kind: 'task' | 'commit';
}

/** startOfDay for the "Done today" requests (local midnight) */
export const localDay0 = (now: number): number => startOfDay(now);
/** this week's Monday at local midnight (the week runs Mon..Sun on every locale) */
export const localWeek0 = (now: number): number => {
  const day0 = startOfDay(now);
  return startOfDay(day0 - ((new Date(day0).getDay() + 6) % 7) * DAY + DAY / 2);
};
/** adapter status notices ("herdr: waiting for approval or an answer") say that something waits, not what was asked */
const NOTICES = new Set<string>(Object.values(ADAPTER_DETAIL));

/** a permission ask ("Allow Bash: …?") → accept; anything else → reply */
export const ACCEPT_RE = /^\s*(allow|approve|permission)\b/i;
export type DidKind = 'accept' | 'reply' | 'merge' | 'reject';

export interface HomeModel {
  now: { working: number; total: number; waiting: number; rows: NowRow[] };
  waiting: {
    questions: { agent: AgentState; text: string; since: number }[];
    approvals: { officeId: string; name: string; n: number }[];
    /** pending gates with their details, when the gate list has loaded (else only `approvals` counts) */
    gates: { officeId: string; name: string; gate: Gate }[];
    /** Today Did (brief-30 §16): what you answered / accepted / approved / rejected today, newest first */
    did: { ts: number; kind: DidKind; text: string }[];
  };
  /**
   * brief-30 §17: per-agent rows (top 4 + rest) and yesterday / this week / this month footers. All from the agents'
   * usage.daily (server, kept DAILY_KEEP_DAYS days); a period older than that window = undefined ("—"), never estimated
   */
  cost: { apiKeys: number; today?: number; limit?: number; ratio?: number; estimate?: number; agents: { name: string; usd: number }[]; rest: number; yesterday?: number; week?: number; month?: number };
  /**
   * Done today (brief-27 §3-7a): harness projects = tasks done today; projects without a harness = commits today
   * (agents' commits in the list; counts from git). yesterday is missing when it can't be known — no comparison then
   */
  done: {
    kind: 'tasks' | 'commits' | 'mixed';
    today: number;
    yesterday?: number;
    recent: DoneItem[];
    /** this week Mon..Sun of finished tasks (task graph; n missing = still to come) — only when every counted item is a task */
    days?: { key: string; ts: number; n?: number; today: boolean }[];
    week?: number;
    avg?: number;
  };
  /** brief-30 §17: input/output split, per tool, yesterday / this week, cache share (usage.daily) */
  tokens: { today: number; hours: number[]; peak?: number; hour: number; input: number; output: number; tools: { name: string; n: number }[]; yesterday?: number; week?: number; cache?: number; month?: number };
  projects: { id: string; name: string; goal?: string; total: number; progress?: number; /** dev2-55: the user stopped its goal */ stopped?: true }[];
}

const dayTokens = (d: DailyUsage | undefined) => (d ? d.input + d.output + d.cacheRead + d.cacheWrite5m + d.cacheWrite1h : 0);

/** day keys of this month so far — undefined when the month started before the kept usage window (can't be known) */
function monthKeys(now: number): string[] | undefined {
  const d = new Date(now);
  if (d.getDate() > DAILY_KEEP_DAYS) return undefined;
  return Array.from({ length: d.getDate() }, (_, i) => dayKey(new Date(d.getFullYear(), d.getMonth(), i + 1, 12).getTime()));
}

/** row order: working → waiting → stuck → splitting work (lead) → resting */
function rank(r: NowRow): number {
  if (r.lead && (r.tone === 'work' || r.tone === 'think')) return 3;
  return r.tone === 'work' || r.tone === 'think' ? 0 : r.tone === 'wait' ? 1 : r.tone === 'err' ? 2 : 4;
}

export function homeModel(input: {
  agents: Record<string, AgentState>;
  tasks: readonly Task[];
  runtimes: Record<string, HarnessRuntimeState>;
  offices: readonly OfficeSummary[];
  now: number;
  /** office id → repo state (recent commits: sha, subject, time) */
  repos?: Record<string, RepoState>;
  /** office id → the harness gates (GET /api/offices/:id/gates) */
  gates?: Record<string, readonly Gate[]>;
  /** office id → commits today / yesterday / this week so far from git (projects without a harness) */
  commitCounts?: Record<string, { today?: number; yesterday?: number; week?: number }>;
}): HomeModel {
  const { now } = input;
  const day0 = startOfDay(now);
  const live = Object.values(input.agents).filter((a) => a.status !== 'offline');
  const leads = new Set(input.offices.map((o) => o.mainId).filter(Boolean));

  // dev-90 (qa-40 M1): a row's ring counts only its project's current goal, like the planet rings
  const scopes = new Map<string, ReadonlySet<string> | undefined>();
  const scopeOf = (office: string) => {
    if (!scopes.has(office)) scopes.set(office, goalScope(input.tasks.filter((x) => x.office === office)));
    return scopes.get(office);
  };
  const rows: NowRow[] = live.map((a) => {
    const mine = input.tasks.filter((x) => x.assignee === a.id);
    const progress = planetProgress(mine, scopeOf(officeOf(a).id));
    const task = detailText(a.detail);
    return { id: a.id, name: a.name, project: officeOf(a).name, tone: toneOf(a.status), lead: leads.has(a.id), ...(task ? { task } : {}), ...(progress !== undefined ? { progress } : {}) };
  });
  rows.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));

  const questions = live
    .filter((a) => a.status === 'waiting-user')
    .map((a) => ({ agent: a, text: detailText(a.detail) ?? '', since: a.statusSince ?? a.lastTs }))
    .sort((a, b) => a.since - b.since);
  const approvals = input.offices.map((o) => ({ officeId: o.id, name: o.name, n: input.runtimes[o.id]?.gatesPending ?? 0 })).filter((x) => x.n > 0);
  // Today Did: asked you earlier today (a waiting event in the log) and is no longer waiting → accept / reply;
  // gates decided today → merge approval / reject. Real events only; dev-85: a bare "waiting" notice (no question text) is
  // not something you did, so it isn't listed
  const did: HomeModel['waiting']['did'] = [];
  for (const a of live) {
    if (a.status === 'waiting-user') continue;
    const asks = a.log.filter((e) => e.kind === 'waiting-user' && e.ts >= day0 && !!e.detail?.trim() && !NOTICES.has(e.detail));
    const last = asks[asks.length - 1];
    if (!last) continue;
    const text = detailText(last.detail) ?? '';
    did.push({ ts: last.ts, kind: ACCEPT_RE.test(text) ? 'accept' : 'reply', text: text ? `${a.name}: ${text.replace(ACCEPT_RE, '').replace(/^[\s:]+/, '')}` : a.name });
  }
  const officeName = new Map(input.offices.map((o) => [o.id, o.name]));
  const gates: HomeModel['waiting']['gates'] = [];
  for (const [officeId, list] of Object.entries(input.gates ?? {})) {
    for (const g of list) {
      if (g.status === 'pending') gates.push({ officeId, name: officeName.get(officeId) ?? officeId, gate: g });
      else if (g.decidedAt !== undefined && g.decidedAt >= day0) did.push({ ts: g.decidedAt, kind: g.status === 'approved' ? 'merge' : 'reject', text: gateRoute(g) ?? g.summary });
    }
  }
  gates.sort((a, b) => a.gate.createdAt - b.gate.createdAt);
  did.sort((a, b) => b.ts - a.ts);

  // brief-30 §34-1: money is counted for API-key agents only (subscription CLIs don't pay per token)
  const apiAgents = Object.values(input.agents).filter((a) => a.source === 'api');
  const priced = live.filter((a) => a.source === 'api' && a.usage?.costUsd !== undefined);
  const today = priced.length ? priced.reduce((n, a) => n + (costToday(a.usage, now) ?? 0), 0) : undefined;
  const limits = Object.values(input.runtimes)
    .map((r) => r.budget?.limitUsd)
    .filter((x): x is number => typeof x === 'number' && x > 0);
  const limit = limits.length ? limits.reduce((a, b) => a + b, 0) : undefined;
  const hours = (now - day0) / 3_600_000;
  const priceDays = (keys: readonly string[] | undefined) => (keys && priced.length ? priced.reduce((n, a) => n + keys.reduce((m, k) => m + (a.usage?.daily?.[k]?.costUsd ?? 0), 0), 0) : undefined);
  const byAgent = priced.map((a) => ({ name: a.name, usd: costToday(a.usage, now) ?? 0 })).filter((x) => x.usd > 0).sort((a, b) => b.usd - a.usd);
  const cost: HomeModel['cost'] = { apiKeys: apiAgents.length, agents: byAgent.slice(0, 4), rest: Math.max(0, byAgent.length - 4) };
  const yKey = dayKey(day0 - DAY / 2);
  const yc = priceDays([yKey]);
  const wc = priceDays(weekDayKeys(now));
  const mc = priceDays(monthKeys(now));
  if (yc !== undefined) cost.yesterday = yc;
  if (wc !== undefined) cost.week = wc;
  if (mc !== undefined) cost.month = mc;
  if (today !== undefined) {
    cost.today = today;
    if (hours >= 1 && hours < EVENING_HOUR) cost.estimate = (today / hours) * EVENING_HOUR;
  }
  if (limit !== undefined) {
    cost.limit = limit;
    cost.ratio = (today ?? 0) / limit;
  }

  // harness projects: tasks done today vs yesterday (the task graph is kept in .oma/)
  const harness = new Set(Object.keys(input.runtimes));
  const finished = input.tasks.filter((x) => x.status === 'done' && x.endedAt !== undefined);
  const doneToday = finished.filter((x) => x.endedAt! >= day0);
  const doneYesterday = finished.filter((x) => x.endedAt! >= day0 - DAY && x.endedAt! < day0).length;
  const items: DoneItem[] = doneToday.map((x) => ({ ts: x.endedAt!, title: x.title, kind: 'task', ...(x.assignee && input.agents[x.assignee] ? { who: taskWorkerName(x, input.agents)! } : {}) }));
  // projects without a harness: the commits agents made today (per-session commits matched with the repo's recent commits)
  let commitToday = 0;
  let commitYesterday: number | undefined = 0;
  let commitWeek: number | undefined = 0;
  let commitProjects = 0;
  for (const o of input.offices) {
    if (harness.has(o.id)) continue;
    const repo = input.repos?.[o.id];
    if (!repo) continue;
    const bySha = new Map(repo.commits.map((c) => [c.sha, c]));
    const seen = new Set<string>();
    let mine = 0;
    for (const a of Object.values(input.agents)) {
      if (officeOf(a).id !== o.id) continue;
      for (const sha of a.work?.commits ?? []) {
        const c = bySha.get(sha);
        if (!c || seen.has(sha) || c.ts < day0) continue;
        seen.add(sha);
        mine++;
        items.push({ ts: c.ts, title: c.subject.split('\n')[0]!, who: a.name, kind: 'commit' });
      }
    }
    const counts = input.commitCounts?.[o.id];
    if (!mine && !counts?.today) continue;
    commitProjects++;
    // count from git when it answered (same rule both days), else the commits we can list; never a guessed yesterday
    commitToday += counts?.today ?? mine;
    commitYesterday = commitYesterday !== undefined && counts?.yesterday !== undefined && counts.today !== undefined ? commitYesterday + counts.yesterday : undefined;
    commitWeek = commitWeek !== undefined && counts?.week !== undefined && counts.today !== undefined ? commitWeek + counts.week : undefined;
  }
  items.sort((x, y) => y.ts - x.ts);
  // 7-day bars: tasks only (git gives counts, not per-day lists) — hidden when commits are counted.
  // dev-85: this week / daily average include today and count commits too, from git's week count (never guessed)
  const doneExtra: Pick<HomeModel['done'], 'days' | 'week' | 'avg'> = {};
  const weekKeys = new Set(weekDayKeys(now));
  const tasksInWeek = finished.filter((x) => weekKeys.has(dayKey(x.endedAt!))).length;
  if (commitProjects > 0 && commitWeek !== undefined) Object.assign(doneExtra, { week: tasksInWeek + commitWeek, avg: (tasksInWeek + commitWeek) / weekKeys.size });
  if (commitProjects === 0) {
    // this week, always Mon..Sun (week starts on Monday regardless of locale); days still to come have no count
    const monday = localWeek0(now);
    const days = Array.from({ length: 7 }, (_, i) => {
      const from = startOfDay(monday + i * DAY + DAY / 2);
      const to = startOfDay(from + DAY + DAY / 2);
      return { key: dayKey(from), ts: from, ...(from > day0 ? {} : { n: finished.filter((x) => x.endedAt! >= from && x.endedAt! < to).length }), today: from === day0 };
    });
    Object.assign(doneExtra, { days, week: tasksInWeek, avg: tasksInWeek / weekKeys.size });
  }
  const doneKind: HomeModel['done']['kind'] = commitProjects === 0 ? 'tasks' : harness.size === 0 ? 'commits' : 'mixed';
  const doneYesterdayAll = commitProjects === 0 ? doneYesterday : commitYesterday === undefined ? undefined : doneYesterday + commitYesterday;

  // the server keeps daily token totals only: the hourly bars show activity (log events) per hour today
  const perHour = Array.from({ length: 24 }, () => 0);
  for (const a of Object.values(input.agents)) for (const e of a.log) if (e.ts >= day0 && e.ts < day0 + DAY) perHour[new Date(e.ts).getHours()]!++;
  const max = Math.max(...perHour);

  const projects = input.offices.map((o) => {
    const mine = input.tasks.filter((x) => x.office === o.id);
    const goal = blockGoal(mine);
    const panel = goalPanel(mine, { gates: input.gates?.[o.id], gatesPending: input.runtimes[o.id]?.gatesPending });
    return { id: o.id, name: o.name, total: o.total, ...(goal ? { goal: goal.title } : {}), ...(panel ? { progress: panel.progress } : {}), ...(panel?.stopped ? { stopped: true as const } : {}) };
  });

  return {
    now: { working: rows.filter((r) => r.tone === 'work' || r.tone === 'think').length, total: live.length, waiting: questions.length, rows },
    waiting: { questions, approvals, gates, did: did.slice(0, 4) },
    cost,
    done: { kind: doneKind, today: doneToday.length + commitToday, ...(doneYesterdayAll !== undefined ? { yesterday: doneYesterdayAll } : {}), recent: items.slice(0, 50), ...doneExtra },
    tokens: tokenCard(live, now, day0, perHour, max),
    projects,
  };
}

function tokenCard(live: readonly AgentState[], now: number, day0: number, hours: number[], max: number): HomeModel['tokens'] {
  const tk = dayKey(now);
  const known = live.filter((a) => a.usage?.daily);
  const sumDays = (keys: readonly string[] | undefined) => (keys && known.length ? known.reduce((n, a) => n + keys.reduce((m, k) => m + dayTokens(a.usage!.daily![k]), 0), 0) : undefined);
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  const tools = new Map<string, number>();
  for (const a of live) {
    const d = a.usage?.daily?.[tk];
    if (!d) continue;
    input += d.input + d.cacheRead + d.cacheWrite5m + d.cacheWrite1h;
    output += d.output;
    cacheRead += d.cacheRead;
    const name = sourceName(a.source);
    tools.set(name, (tools.get(name) ?? 0) + dayTokens(d));
  }
  const out: HomeModel['tokens'] = {
    today: live.reduce((n, a) => n + tokensToday(a, now), 0),
    hours,
    ...(max > 0 ? { peak: hours.indexOf(max) } : {}),
    hour: new Date(now).getHours(),
    input,
    output,
    tools: [...tools].map(([name, n]) => ({ name, n })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n),
  };
  const y = sumDays([dayKey(day0 - DAY / 2)]);
  const w = sumDays(weekDayKeys(now));
  if (y !== undefined) out.yesterday = y;
  if (w !== undefined) out.week = w;
  // cache share of today's input — only when a tool reported cache reads; else the month total (when the window has it)
  if (cacheRead > 0 && input > 0) out.cache = cacheRead / input;
  else {
    const m = sumDays(monthKeys(now));
    if (m !== undefined) out.month = m;
  }
  return out;
}

/** filled cells of a bar */
export const cellsOf = (ratio: number | undefined, n: number): number => Math.max(0, Math.min(n, Math.round((ratio ?? 0) * n)));
