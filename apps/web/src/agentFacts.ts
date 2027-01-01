import type { AgentEvent, AgentState, Task } from '@oma/shared';
import { contextRatio } from './control.ts';
import { tokensToday } from './universe/model.ts';
import { costToday } from '@oma/shared';
import { detailText } from './i18n/index.ts';
import { statusOf, type SummaryStatus } from './views/resultSummaryModel.ts';

/**
 * The agent panel's compact facts (dev3-47): only rows that have data — no empty placeholders.
 * Paths are shown home-relative (`~/…`); the full value stays in the tooltip.
 */

/** `/Users/<name>/…` · `/home/<name>/…` · `C:\Users\<name>\…` → `~/…` (anywhere in a line) */
export function shortenHome(text: string): string {
  return text.replace(/(?:\/Users|\/home)\/[^/\s'"]+(?=\/|\b)/g, '~').replace(/[A-Za-z]:\\Users\\[^\\\s'"]+/g, '~');
}

/** a folder for a compact row: `~/…` under home, else the last two parts (`…/parent/name`); the full path goes in the tooltip */
export function shortPath(path: string): string {
  const home = shortenHome(path);
  if (home.startsWith('~')) return home;
  const parts = home.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : home;
}

/** a long activity line (e.g. a Bash command) → short form for the row, full form for the tooltip */
export function shortLine(text: string, max = 90): { short: string; full: string } {
  const full = text.replace(/\s+/g, ' ').trim();
  const home = shortenHome(full);
  return { short: home.length > max ? `${home.slice(0, max - 1)}…` : home, full };
}

/** tool calls (kind tool / writing) in the last hour */
export function toolCallsLastHour(log: readonly AgentEvent[], now: number): number {
  return log.filter((e) => (e.kind === 'tool' || e.kind === 'writing') && now - e.ts <= 3_600_000).length;
}

export type FactKey = 'task' | 'result' | 'reason' | 'model' | 'context' | 'tokens' | 'cost' | 'uptime' | 'folder' | 'branch' | 'files' | 'tools' | 'mode';

export interface Fact {
  key: FactKey;
  /** shown value (already shortened) */
  value: string;
  /** full value for the tooltip */
  title?: string;
  /** the Task it links to (task / result rows) */
  taskId?: string;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** the herdr pane name of an agent (meta.herdr.name), when it runs in one */
const paneName = (a: AgentState): string | undefined => {
  const h = a.meta?.herdr;
  return typeof h === 'object' && h !== null ? str((h as { name?: unknown }).name) : undefined;
};
/** dev-85: a harness task names its pane (assigneeName); the agent showing that pane may have another id (e.g. its Claude session) */
const isMine = (a: AgentState, t: Task): boolean => t.assignee === a.id || (!!t.assigneeName && (t.assigneeName === paneName(a) || t.assigneeName === a.name));

/** the Task the agent works on now (running first, then its newest queued one) */
export function currentTask(a: AgentState, tasks: readonly Task[]): Task | undefined {
  const mine = tasks.filter((t) => isMine(a, t));
  return mine.find((t) => t.status === 'running') ?? mine.filter((t) => t.status === 'queued' || t.status === 'pending').sort((x, y) => (y.createdAt ?? 0) - (x.createdAt ?? 0))[0];
}

/**
 * first useful line of the newest finished Task's result summary ("status: …" value, else the first text line).
 * `status`: the plain word for it (dev2-60: a known result word like "implemented", else the task's own done / failed);
 * the worker's free text is only the row's tooltip, and the task panel's result summary
 */
export function lastResultLine(a: AgentState, tasks: readonly Task[]): { text: string; taskId: string; status: SummaryStatus } | undefined {
  const done = tasks.filter((t) => isMine(a, t) && t.summary && (t.status === 'done' || t.status === 'failed')).sort((x, y) => (y.endedAt ?? 0) - (x.endedAt ?? 0))[0];
  if (!done?.summary) return undefined;
  const lines = done.summary.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const status = lines.find((l) => /^[-*]?\s*\**status\**\s*:/i.test(l));
  const text = (status ? status.replace(/^[-*]?\s*\**status\**\s*:\s*/i, '') : lines[0]) ?? '';
  return text ? { text: text.slice(0, 140), taskId: done.id, status: statusOf(text).status ?? (done.status === 'done' ? 'done' : 'failed') } : undefined;
}

export interface FactLabels {
  status: (s: Task['status']) => string;
  phase: (p: string) => string;
  tokens: (n: number) => string;
  usd: (n: number) => string;
  duration: (ms: number) => string;
  files: (paths: string[]) => string;
  tools: (n: number) => string;
  /** the last result in plain words (dev2-60) */
  result: (s: SummaryStatus) => string;
}

/**
 * Rows for the agent panel's overview. `api`: show today's cost (the budget counts API-key spend only — dev3-39).
 * Every row is optional: a missing value hides its row.
 */
export function agentFacts(a: AgentState, ctx: { tasks: readonly Task[]; now: number; api: boolean }, L: FactLabels): Fact[] {
  const out: Fact[] = [];
  const add = (f: Fact | undefined | false) => f && f.value && out.push(f);
  const task = currentTask(a, ctx.tasks);
  if (task) add({ key: 'task', value: `${task.title} · ${task.status === 'running' && task.phase ? L.phase(task.phase) : L.status(task.status)}`, title: task.title, taskId: task.id });
  const res = lastResultLine(a, ctx.tasks);
  if (res) add({ key: 'result', value: L.result(res.status), title: res.text, taskId: res.taskId });
  if (a.status === 'waiting-user' || a.status === 'error') {
    const d = detailText(str(a.detail));
    if (d) add({ key: 'reason', ...shortLineFact(d) });
  }
  const u = a.usage;
  if (u?.model) add({ key: 'model', value: u.model });
  const r = contextRatio(u);
  if (r !== undefined) add({ key: 'context', value: `${Math.round(r * 100)}%` });
  const tok = tokensToday(a, ctx.now);
  if (tok > 0) add({ key: 'tokens', value: L.tokens(tok) });
  if (ctx.api && u) {
    const c = costToday(u, ctx.now);
    if (c !== undefined && c > 0) add({ key: 'cost', value: L.usd(c) });
  }
  if (u?.firstTs !== undefined) add({ key: 'uptime', value: L.duration(Math.max(0, ctx.now - u.firstTs)) });
  const mode = str(a.meta?.permissionMode);
  if (mode) add({ key: 'mode', value: mode });
  const h = a.meta?.herdr;
  // dev-85: while a task runs in its worktree, that is where the work happens (the pane itself sits in the main repo)
  const inWorktree = task?.status === 'running' && task.worktree ? task : undefined;
  const folder = inWorktree?.worktree ?? str(a.meta?.cwd) ?? (typeof h === 'object' && h !== null ? str((h as { cwd?: unknown }).cwd) : undefined);
  if (folder) add({ key: 'folder', value: shortPath(folder), title: folder });
  const branch = inWorktree ? inWorktree.branch : (task?.branch ?? str(a.meta?.gitBranch));
  if (branch) add({ key: 'branch', value: branch });
  const files = (a.work?.touchedFiles ?? []).slice(0, 5).map((f) => f.path);
  if (files.length) add({ key: 'files', value: L.files(files), title: files.join('\n') });
  const tools = toolCallsLastHour(a.log, ctx.now);
  if (tools > 0) add({ key: 'tools', value: L.tools(tools) });
  return out;
}

function shortLineFact(text: string): { value: string; title?: string } {
  const s = shortLine(text, 140);
  return s.short === s.full ? { value: s.short } : { value: s.short, title: s.full };
}
