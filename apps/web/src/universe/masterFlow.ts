import type { Msg } from '@oma/shared';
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

export interface ProposalCard {
  proposalId: string;
  goal: string;
  criteria: string[];
  roles: string[];
  deferredRoles?: string[];
  state: 'open' | 'accepted' | 'dismissed';
  goalId?: string;
  taskIds?: string[];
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
  tool: string;
  command: string;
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

export const acceptProposal = async (officeId: string, pid: string, body: { goal?: string; criteria?: string[] } = {}) =>
  readJson<ProgressEvent>(await guardedFetch(url(officeId, `/proposals/${encodeURIComponent(pid)}/accept`), { method: 'POST', body }));
export const dismissProposal = async (officeId: string, pid: string) => readJson<ProgressEvent>(await guardedFetch(url(officeId, `/proposals/${encodeURIComponent(pid)}/dismiss`), { method: 'POST', body: {} }));
export const fetchMergeCard = async (officeId: string, gateId: string) => readJson<MergeCard>(await fetch(url(officeId, `/merge-card/${encodeURIComponent(gateId)}`)));
export const askRework = async (officeId: string, taskId: string, text: string) => readJson<unknown>(await guardedFetch(url(officeId, '/rework'), { method: 'POST', body: { taskId, text } }));
export const answerPermission = async (officeId: string, agent: string, action: 'allow' | 'deny', fingerprint: string) =>
  readJson<unknown>(await guardedFetch(url(officeId, `/permissions/${encodeURIComponent(agent)}`), { method: 'POST', body: { action, fingerprint } }));
export const fetchPermissions = async (officeId: string) => (await readJson<{ waits: PermissionWait[] }>(await fetch(url(officeId, '/permissions')))).waits ?? [];

/** merge a new / updated line into the list (same id = same line, order by firstAt) */
export function upsertEvent(list: readonly ProgressEvent[], e: ProgressEvent): ProgressEvent[] {
  const out = list.filter((x) => x.id !== e.id);
  out.push(e);
  return out.sort((a, b) => a.firstAt - b.firstAt);
}

/** the ws message from the NS1a server (not in this tree's ServerMessage union until the merge) */
export function isProgressMessage(msg: unknown): msg is { type: 'progress'; officeId: string; event: ProgressEvent } {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as { type?: unknown; officeId?: unknown; event?: { id?: unknown; kind?: unknown; firstAt?: unknown } };
  return m.type === 'progress' && typeof m.officeId === 'string' && typeof m.event?.id === 'string' && typeof m.event.kind === 'string' && typeof m.event.firstAt === 'number';
}
