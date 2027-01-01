import type { AgentCreatedData, Msg, NewRoleCard, ProposalCard } from '@oma/shared';

export type { AgentCreatedData, NewRoleCard, ProposalCard };
import { ApiError, guardedFetch } from '../api.ts';
import { msgText } from '../i18n/index.ts';

/**
 * NS1a Master flow — client side (plan-16 D108/D117/D118, dev2-38 "API notes for dev-3").
 * The server half lives in wt/ns1 (`packages/shared/src/master.ts`, routes `/api/offices/:id/master/*`); until it merges
 * these shapes mirror that file — after the merge, import them from `@oma/shared` instead (same names).
 * Before the merge the feed answers 404 → the panel simply shows no progress lines / cards.
 */

export type ProgressKind =
  | 'chat.proposal'
  | 'chat.proposal.invalid'
  | 'role.proposed'
  | 'role.accepted'
  | 'role.rejected'
  | 'agent.created'
  | 'pane.started'
  | 'pane.waitingPermission'
  | 'goal.created'
  | 'plan.ready'
  | 'task.dispatched'
  | 'task.working'
  | 'test.passed'
  | 'test.failed'
  | 'review.passed'
  | 'review.failed'
  | 'protected.waiting'
  | 'replan.done'
  | 'goal.escalated'
  | 'task.failed'
  | 'task.done'
  | 'held'
  | 'merge.waiting'
  | 'merge.done'
  | 'goal.done'
  | 'goal.stopped'
  | 'team.approval'
  | 'question.asked'
  | 'question.answered';

export interface ProgressLink {
  kind: 'task' | 'goal' | 'gate' | 'agent' | 'plan';
  id: string;
}

export interface ProgressEvent {
  /** stable line id — the same id updates the same line in place */
  id: string;
  kind: ProgressKind;
  at: number;
  /** order */
  firstAt: number;
  goalId?: string;
  taskId?: string;
  agent?: string;
  role?: string;
  link?: ProgressLink;
  data?: Record<string, unknown>;
}

export interface MergeCard {
  gateId: string;
  status: 'pending' | 'approved' | 'rejected';
  by: string[];
  reviewedBy: string[];
  files: { total: number; added: number; changed: number; deleted: number; list: { path: string; status: 'A' | 'M' | 'D' }[] };
  tests: { taskId: string; ok: boolean; command: string }[];
  reviews: { taskId: string; blocking: number | null }[];
  revertible: boolean;
  from: string;
  to: string;
  commits: { short: string; subject: string }[];
  taskIds: string[];
  /** what the card shows, as one value — [Add it] sends it back (qa-30 A1) */
  rev: string;
}

export interface MergeDoneData {
  gateId: string;
  files: { path: string; status: 'A' | 'M' | 'D' }[];
  summaries: { taskId: string; title: string; text: string }[];
}

export interface PermissionWait {
  agent: string;
  role?: string;
  taskId?: string;
  /** permission (default) · choice = a numbered question (dev2-48) */
  kind?: 'permission' | 'choice';
  question?: string;
  /** the visible options (hidden "always" / "auto mode" ones never reach the web) */
  options?: { n: number; label: string; text?: true }[];
  /** warning lines under the command ("Brace expansion") */
  notes?: string[];
  header?: string;
  /** choice: a typed answer can be sent */
  freeText?: boolean;
  /** false = a task the Master chat doesn't follow → not in the chat (dev2-49) */
  inChat?: boolean;
  tool: string;
  command: string;
  /** "what it wants to do" — Claude's one line under the command (agent text, untrusted; dev2-42) */
  description?: string;
  writes: boolean;
  oneTimeAllowed: boolean;
  refusal?: Msg;
  fingerprint: string;
  /** on the progress line: waiting | answered … */
  state?: string;
}

const url = (officeId: string, path: string) => `/api/offices/${encodeURIComponent(officeId)}/master${path}`;

async function readJson<T>(res: Response): Promise<T> {
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; errorMsg?: Msg };
  if (!res.ok) throw new ApiError(json.errorMsg ? msgText(json.errorMsg, json.error) : (json.error ?? `HTTP ${res.status}`), res.status, json.errorMsg?.code);
  return json;
}

/** feed (lines + cards); a server without NS1a (404) → no lines */
export async function fetchFeed(officeId: string): Promise<ProgressEvent[]> {
  const res = await fetch(url(officeId, '/feed'));
  if (res.status === 404) return [];
  return (await readJson<{ events: ProgressEvent[] }>(res)).events ?? [];
}

/** body.newRoles: [] = "give it to the current team" (the goal without the card's new roles) */
export const acceptProposal = async (officeId: string, pid: string, body: { goal?: string; criteria?: string[]; newRoles?: [] } = {}) =>
  readJson<ProgressEvent>(await guardedFetch(url(officeId, `/proposals/${encodeURIComponent(pid)}/accept`), { method: 'POST', body }));
export const dismissProposal = async (officeId: string, pid: string) => readJson<ProgressEvent>(await guardedFetch(url(officeId, `/proposals/${encodeURIComponent(pid)}/dismiss`), { method: 'POST', body: {} }));
export const fetchMergeCard = async (officeId: string, gateId: string) => readJson<MergeCard>(await fetch(url(officeId, `/merge-card/${encodeURIComponent(gateId)}`)));
/**
 * the chat card's [Add it], bound to what the card showed (qa-30 A1): if another task joined since, the server refuses with
 * master.mergeChanged (soft: 200 { refused } so the browser console stays clean) and nothing is merged
 */
export async function approveMergeCard(officeId: string, gateId: string, rev: string): Promise<unknown> {
  const r = await readJson<{ refused?: { error?: string; errorMsg?: Msg } }>(await guardedFetch(url(officeId, `/merge-card/${encodeURIComponent(gateId)}/approve?soft=1`), { method: 'POST', body: { rev } }));
  if (r && typeof r === 'object' && r.refused) throw new ApiError(r.refused.errorMsg ? msgText(r.refused.errorMsg, r.refused.error) : (r.refused.error ?? 'refused'), 409, r.refused.errorMsg?.code);
  return r;
}
export const askRework = async (officeId: string, taskId: string, text: string) => readJson<unknown>(await guardedFetch(url(officeId, '/rework'), { method: 'POST', body: { taskId, text } }));
/** allow = "1" (only when option 1 is exactly "Yes") · deny = esc · choose = that option's number (+ the typed text for "Type something") */
export const answerPermission = async (officeId: string, agent: string, action: 'allow' | 'deny' | 'choose', fingerprint: string, pick?: { option: number; text?: string }) =>
  readJson<unknown>(await guardedFetch(url(officeId, `/permissions/${encodeURIComponent(agent)}`), { method: 'POST', body: { action, fingerprint, ...(pick ? { option: pick.option, ...(pick.text !== undefined ? { text: pick.text } : {}) } : {}) } }));
/** a failure card button that calls the API (dev2-42: `{method, url, body}`); only this project's own endpoints */
export async function runFailureAction(officeId: string, a: { method?: 'POST' | 'PATCH'; url?: string; body?: Record<string, unknown> }): Promise<unknown> {
  if (!a.method || !a.url || !failureActionUrlOk(officeId, a.method, a.url)) throw new Error('bad action');
  return readJson<unknown>(await guardedFetch(a.url, { method: a.method, body: a.body ?? {} }));
}

/**
 * sec-35 S35-2: only the shapes failureInfo builds — PATCH …/tasks/<id>, POST …/tasks/<id>/restart-branch — with no dot segments
 * (`..`, `%2e%2e`, any case), query or hash. fetch resolves dot segments before sending, so normalize first, then prefix-check
 */
export function failureActionUrlOk(officeId: string, method: string, url: string): boolean {
  const off = `/api/offices/${encodeURIComponent(officeId)}/tasks/`;
  if (!url.startsWith(off) || /[?#\\]/.test(url)) return false;
  let path: string;
  try {
    path = new URL(url, 'http://x').pathname;
  } catch {
    return false;
  }
  if (path !== url) return false; // fetch would have rewritten it (.., %2e%2e)
  const rest = url.slice(off.length).split('/');
  if (rest.some((seg) => !seg || /^(?:\.|%2e)+$/i.test(seg))) return false;
  return (method === 'PATCH' && rest.length === 1) || (method === 'POST' && rest.length === 2 && rest[1] === 'restart-branch');
}
export const fetchPermissions = async (officeId: string) => (await readJson<{ waits: PermissionWait[] }>(await fetch(url(officeId, '/permissions')))).waits ?? [];

/**
 * Agents added from a proposal that haven't finished their first task yet (brief-34 §3-9: green "new" border).
 * The server flips `agent.created` data.new to false when that agent's first task is done (task.done firstForAgent).
 */
export function newAgents(events: readonly ProgressEvent[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const e of events ?? []) if (e.kind === 'agent.created' && e.data?.new === true && typeof e.agent === 'string') out.add(e.agent);
  return out;
}

/**
 * where a line sits in the chat: lines stay where they first appeared (firstAt), except the permission line. The server
 * keeps one id per agent (`perm:<agent>`), so a second prompt from the same agent would come back at the first one's old
 * place, above newer messages (qa-29 B3). Its `at` changes only when the prompt or its answer changes, so it sorts by `at`:
 * a new prompt lands at the bottom, an answered one stays where it was answered.
 */
export const orderAt = (e: ProgressEvent): number => (e.kind === 'pane.waitingPermission' ? e.at : e.firstAt);
export const byOrder = (a: ProgressEvent, b: ProgressEvent): number => orderAt(a) - orderAt(b);

/** merge a new / updated line into the list (same id = same line, in chat order) */
export function upsertEvent(list: readonly ProgressEvent[], e: ProgressEvent): ProgressEvent[] {
  const out = list.filter((x) => x.id !== e.id);
  out.push(e);
  return out.sort(byOrder);
}

/** the ws message from the NS1a server (not in this tree's ServerMessage union until the merge) */
export function isProgressMessage(msg: unknown): msg is { type: 'progress'; officeId: string; event: ProgressEvent } {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as { type?: unknown; officeId?: unknown; event?: { id?: unknown; kind?: unknown; firstAt?: unknown } };
  return m.type === 'progress' && typeof m.officeId === 'string' && typeof m.event?.id === 'string' && typeof m.event.kind === 'string' && typeof m.event.firstAt === 'number';
}
