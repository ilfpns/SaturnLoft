import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { awaitingMainMerge, type FailCause, type FailureInfo, type Gate, type HarnessGoal, type Msg, type ProgressEvent, type ProgressKind, type ProgressLink, type Task, type TaskAttention } from '@oma/shared';
import { readRegularText } from './safeRead.ts';

/**
 * Master 대화의 진행 줄 (plan-16 §5.7 D118, coord reply #3): 서버가 본 목표·Task·게이트 상태 → 안정 id 이벤트.
 * 대화에서 만든 목표(와 거기 딸린 Task·합치기)만 줄을 만든다. 같은 id는 제자리에서 바뀐다 (종류·데이터가 같으면 새 이벤트 없음).
 * 순수 상태 기계 — 파일·herdr는 부르지 않는다 (저장은 ProgressStore)
 */

/** 진행 줄 기록 (오피스마다 하나) */
export const PROGRESS_FILE = '.oma/chat/progress.jsonl';
export const PROGRESS_KEEP = 500;
export const PROGRESS_KEEP_MS = 90 * 24 * 60 * 60_000;

/** 막힘 줄(held)로 보일 알림 — 그 목표만 멈춰 있다. 승인·질문 대기(agent-blocked·approval-waiting)는 권한 질문 줄이 따로 (perm:<agent>) */
const HELD: ReadonlySet<TaskAttention> = new Set(['role-changed', 'conflict-hold', 'budget-stop', 'rate-limited', 'specialist-needed', 'runner-unavailable', 'no-agent-for-role', 'herdr-missing', 'stalled']);
const ENV: ReadonlySet<TaskAttention> = new Set(['herdr-missing', 'no-agent-for-role', 'runner-unavailable', 'dispatch-failed']);

/** 실패 원인 6종 (D113) */
export function failCause(t: Task): FailCause {
  const code = t.reasonMsg?.code;
  // dev2-57 (qa-39 B1): the test command couldn't run here (npm not found…) — setup, not the worker
  if (code === 'task.testCantRun' || code === 'task.testCantRunCmd') return 'environment';
  if (code === 'task.testFailed' || code === 'task.testTimeout') return 'test';
  if (t.attention === 'merge-conflict') return 'conflict';
  if (t.attention === 'budget-stop' || t.attention === 'rate-limited') return 'budget';
  if (t.attention && ENV.has(t.attention)) return 'environment';
  // a work folder with changes the harness may not keep for you (qa-29 B2) — setup, not the worker; a plain retry hits it again
  if (code === 'wt.dirty' || code === 'wt.holderDirty') return 'environment';
  if (t.attention === 'approval-waiting' || code === 'task.protectedChange' || code === 'task.ownsViolation') return 'permission';
  return 'agent';
}

type Line = { kind: ProgressKind; data?: Record<string, unknown> | undefined; goalId?: string | undefined; taskId?: string | undefined; agent?: string | undefined; role?: string | undefined; link?: ProgressLink | undefined };

export class ProgressTracker {
  private readonly last = new Map<string, ProgressEvent>();
  /** 대화에서 만든 목표 */
  private readonly goals = new Set<string>();
  /** 목표 없이 대화에서 만든 Task (리더 계획이 없을 때) */
  private readonly tasks = new Set<string>();
  /** 첫 Task를 끝낸 담당 (새 에이전트 초록 테두리, addendum) */
  private readonly finishedAgents = new Set<string>();
  /** 목표의 지난 계획 판 */
  private readonly revs = new Map<string, number>();

  /** 실패 카드 데이터 (D113) — 있으면 task.failed 줄에 붙인다 */
  failureOf?: (t: Task) => FailureInfo | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  /** 저장된 줄로 되살리기 (목표·Task 추적, 마지막 상태) */
  load(events: readonly ProgressEvent[]): void {
    for (const e of events) {
      this.last.set(e.id, e);
      if (e.kind === 'goal.created' || e.id.startsWith('goal:')) if (e.goalId) this.goals.add(e.goalId);
      if (e.id.startsWith('task:') && e.taskId && !e.goalId) this.tasks.add(e.taskId);
      if (e.kind === 'task.done' && e.agent) this.finishedAgents.add(e.agent);
      if (e.kind === 'plan.ready' || e.kind === 'replan.done') if (e.goalId && typeof e.data?.rev === 'number') this.revs.set(e.goalId, e.data.rev);
    }
  }

  events(): ProgressEvent[] {
    return [...this.last.values()].sort((a, b) => a.firstAt - b.firstAt || a.at - b.at);
  }

  get(id: string): ProgressEvent | undefined {
    return this.last.get(id);
  }

  /** 줄 하나 쓰기 — 바뀌었으면 새 이벤트 */
  put(id: string, line: Line): ProgressEvent | undefined {
    const prev = this.last.get(id);
    const now = this.now();
    const next: ProgressEvent = { id, kind: line.kind, at: now, firstAt: prev?.firstAt ?? now };
    for (const k of ['goalId', 'taskId', 'agent', 'role', 'link', 'data'] as const) {
      const v = line[k] ?? prev?.[k];
      if (v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
    }
    // dev-88 A3: the same question line on another task (the agent asks again on its next task) is a new line — its
    // task changed, so "open the task" must go to the one asking now, not the finished one
    if (prev && prev.kind === next.kind && JSON.stringify(prev.data ?? null) === JSON.stringify(next.data ?? null) && prev.agent === next.agent && prev.taskId === next.taskId && prev.goalId === next.goalId) return undefined;
    this.last.set(id, next);
    return next;
  }

  /** 대화에서 목표를 만들었다 (리더 계획이 없으면 goalId 없이 Task들) */
  goalCreated(goalId: string | undefined, taskIds: readonly string[], data: Record<string, unknown>): ProgressEvent[] {
    if (goalId) {
      this.goals.add(goalId);
      const e = this.put(`goal:${goalId}`, { kind: 'goal.created', goalId, link: { kind: 'goal', id: goalId }, data });
      return e ? [e] : [];
    }
    for (const id of taskIds) this.tasks.add(id);
    const id = taskIds[0] ?? 'none';
    const e = this.put(`goal:${id}`, { kind: 'goal.created', link: { kind: 'task', id }, data: { ...data, taskIds: [...taskIds] } });
    return e ? [e] : [];
  }

  isTracked(t: Pick<Task, 'id' | 'planGoalId'>): boolean {
    return (!!t.planGoalId && this.goals.has(t.planGoalId)) || this.tasks.has(t.id);
  }

  /** Task 하나가 바뀜 → 그 Task 줄 */
  onTask(t: Task): ProgressEvent[] {
    // 새 에이전트 표시(초록 테두리)는 그 에이전트의 첫 Task가 끝날 때까지 — done이든 failed든 (addendum, brief-34 §3-9).
    // qa-32 B1: 목표가 어디서 왔든 (대화·API·Tasks 목표 칸) — 이 대화가 따라가지 않는 Task도 끝나면 지운다
    const off = this.agentNotNew(t);
    if (t.reviewOf || t.contractOf || !this.isTracked(t)) return off;
    // 계획 Task는 줄이 없다 — 실패만 예외 (qa-30 A2: 계획이 막히면 대화에도 보여야 한다, 실패 카드 데이터가 있으면 같이)
    if (t.kind && t.status !== 'failed') return off;
    const line = this.taskLine(t);
    if (!line) return off;
    const e = this.put(`task:${t.id}`, { ...line, taskId: t.id, goalId: t.planGoalId, agent: t.assigneeName, role: t.role, link: { kind: 'task', id: t.id } });
    return [...(e ? [e] : []), ...off];
  }

  /** the agent that ran this finished task is no longer "new" (only a task that ended after the agent was added — a reused name's old tasks don't count) */
  private agentNotNew(t: Task): ProgressEvent[] {
    if ((t.status !== 'done' && t.status !== 'failed') || !t.assigneeName) return [];
    const a = this.last.get(`agent:${t.assigneeName}`);
    if (a?.kind !== 'agent.created' || a.data?.new !== true) return [];
    if (t.endedAt !== undefined && t.endedAt < a.at) return [];
    const off = this.put(a.id, { kind: 'agent.created', data: { ...a.data, new: false } });
    return off ? [off] : [];
  }

  private taskLine(t: Task): Line | undefined {
    const title = t.title;
    const reason = (t.reasonMsg ?? t.reason) as Msg | string | undefined;
    if (t.status === 'done') {
      const agent = t.assigneeName;
      const first = !!agent && !this.finishedAgents.has(agent);
      // 같은 Task가 다시 done이 돼도 첫 번째 판정은 처음 것 그대로
      const prev = this.last.get(`task:${t.id}`);
      const firstForAgent = prev?.kind === 'task.done' ? prev.data?.firstForAgent === true : first;
      if (agent) this.finishedAgents.add(agent);
      return { kind: 'task.done', data: { title, firstForAgent, merged: !!t.mergedAs } };
    }
    if (t.status === 'failed') {
      // 실패 표준 (D113): 부르는 쪽(MasterFlow)이 역할·게이트로 카드 데이터를 만든다
      const failure = this.failureOf?.(t);
      // 계획 Task 제목은 "Plan: …" (영어 접두) → 목표 제목을 쓰고 plan 표시를 단다
      const plan = t.kind ? { title: t.goalBatch?.title ?? t.title, plan: t.kind } : { title };
      return { kind: 'task.failed', data: { ...plan, cause: failCause(t), tried: t.attempts ?? 0, ...(reason ? { reason } : {}), ...(failure ? { failure } : {}) } };
    }
    if (t.status === 'skipped') return undefined;
    if (t.attention === 'protected-review') return { kind: 'protected.waiting', data: { title, files: [...(t.gatedFiles ?? [])] } };
    if (t.attention && HELD.has(t.attention)) return { kind: 'held', data: { title, ...(reason ? { reason } : {}) } };
    if (t.status === 'running') {
      if (t.phase === 'review' || t.phase === 'merge') {
        if (t.review) return t.review.blocking === 0 ? { kind: 'review.passed', data: { title } } : { kind: 'review.failed', data: { title, blocking: t.review.blocking } };
        if (t.test?.ok) return { kind: 'test.passed', data: { title, command: t.test.command } };
        return { kind: 'task.working', data: { title, step: t.phase } };
      }
      return { kind: 'task.working', data: { title, step: t.phase ?? 'work' } };
    }
    // 대기열로 돌아옴: 테스트·리뷰 때문이면 그 줄, 아니면 아직 줄 없음
    if (t.test && !t.test.ok) return { kind: 'test.failed', data: { title, tried: t.attempts ?? 0, command: t.test.command } };
    if (t.review && t.review.blocking !== 0) return { kind: 'review.failed', data: { title, blocking: t.review.blocking } };
    if (t.status === 'queued' && (t.attempts ?? 0) > 0) return { kind: 'task.dispatched', data: { title, tried: t.attempts } };
    return undefined;
  }

  /** 목표 상태 → 계획 줄·목표 줄. gates가 있으면 main 합치기 승인 전의 끝은 "승인을 기다려요" (qa-29 N7) */
  onGoals(goals: readonly HarnessGoal[], tasks: readonly Task[], gates?: readonly Gate[]): ProgressEvent[] {
    const out: ProgressEvent[] = [];
    for (const g of goals) {
      if (!this.goals.has(g.goalId)) continue;
      const mine = tasks.filter((t) => t.planGoalId === g.goalId && !t.kind && !t.reviewOf && !t.contractOf);
      const prevRev = this.revs.get(g.goalId);
      if (g.rev >= 1 && prevRev !== g.rev && g.state !== 'planning') {
        this.revs.set(g.goalId, g.rev);
        const e = this.put(`plan:${g.goalId}`, {
          kind: prevRev === undefined ? 'plan.ready' : 'replan.done',
          goalId: g.goalId,
          link: { kind: 'plan', id: g.goalId },
          data: { rev: g.rev, tasks: mine.length, needsPreview: g.state === 'preview', ...(g.tier ? { tier: g.tier } : {}) },
        });
        if (e) out.push(e);
      }
      const goalLine: Line | undefined =
        g.state === 'done'
          ? {
              kind: 'goal.done',
              data: {
                criteriaPassed: g.acceptance?.criteria.filter((c) => c.passes).length ?? 0,
                criteria: g.acceptance?.criteria.length ?? 0,
                ...(g.reportPath ? { report: g.reportPath } : {}),
                ...(gates && awaitingMainMerge(mine, gates) ? { mergeWaiting: true } : {}),
              },
            }
          : g.state === 'escalated' && g.escalation
            ? { kind: 'goal.escalated', data: { code: g.escalation } }
            : g.state === 'stopped'
              ? // dev2-54: the user dropped the last task — a short note in the chat, no card
                { kind: 'goal.stopped', data: { done: mine.filter((t) => t.status === 'done').length, total: mine.length } }
              : undefined;
      if (goalLine) {
        const e = this.put(`goal:${g.goalId}`, { ...goalLine, goalId: g.goalId, link: { kind: 'goal', id: g.goalId } });
        if (e) out.push(e);
      }
    }
    return out;
  }

  /** every work task of the goals (or the tracked goal-less batch) these tasks belong to is done or skipped */
  private workFinished(ids: readonly string[], tasks: readonly Task[]): boolean {
    const work = (t: Task) => !t.kind && !t.reviewOf && !t.contractOf;
    const goals = new Set<string>();
    let loose = false;
    for (const id of ids) {
      const t = tasks.find((x) => x.id === id);
      if (t?.planGoalId) goals.add(t.planGoalId);
      else loose = true;
    }
    const open = (t: Task) => work(t) && t.status !== 'done' && t.status !== 'skipped';
    return !tasks.some((t) => open(t) && ((t.planGoalId && goals.has(t.planGoalId)) || (loose && !t.planGoalId && this.tasks.has(t.id))));
  }

  /** main 합치기 게이트 → 승인 줄·완료 줄 (대화 목표의 Task가 들어 있을 때만). merge.done 데이터는 부르는 쪽이 채운다 */
  onGates(gates: readonly Gate[], tasks: readonly Task[]): ProgressEvent[] {
    const out: ProgressEvent[] = [];
    for (const g of gates) {
      if (g.kind !== 'merge-main') continue;
      const mine = g.taskIds.filter((id) => {
        const t = tasks.find((x) => x.id === id);
        return t ? this.isTracked(t) : false;
      });
      if (!mine.length) continue;
      const kind: ProgressKind | undefined = g.status === 'pending' ? 'merge.waiting' : g.status === 'approved' ? 'merge.done' : undefined;
      if (!kind) continue;
      // qa-38 B4 (dev2-56): the chat asks to merge a goal only once all its work is finished — not after task 1 of 3
      if (kind === 'merge.waiting' && !this.workFinished(mine, tasks)) continue;
      const prev = this.last.get(`merge:${g.id}`);
      // qa-30 A1: a waiting line follows the gate — another task joining (or new commits) updates it, so the card refetches
      const commits = (g.detail?.commits ?? []).map((c) => c.short);
      if (prev?.kind === kind && (kind !== 'merge.waiting' || JSON.stringify([prev.data?.taskIds, prev.data?.commits]) === JSON.stringify([mine, commits]))) continue;
      const e = this.put(`merge:${g.id}`, { kind, link: { kind: 'gate', id: g.id }, data: { gateId: g.id, taskIds: mine, ...(kind === 'merge.waiting' ? { commits } : {}) } });
      if (e) out.push(e);
    }
    return out;
  }
}

/** `.oma/chat/progress.jsonl` — 한 줄에 이벤트 하나 (같은 id는 뒤가 이긴다), 600 */
export class ProgressStore {
  private chain: Promise<unknown> = Promise.resolve();
  private lines = 0;

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  private get path(): string {
    return join(this.root, PROGRESS_FILE);
  }

  /** 마지막 상태 (90일 안, 줄 id마다 하나) */
  async load(): Promise<ProgressEvent[]> {
    let text = '';
    try {
      text = await readRegularText(this.path, 8 * 1024 * 1024);
    } catch {
      return [];
    }
    const byId = new Map<string, ProgressEvent>();
    const rows = text.split('\n').filter(Boolean);
    this.lines = rows.length;
    for (const row of rows) {
      try {
        const e = JSON.parse(row) as ProgressEvent;
        if (e && typeof e.id === 'string' && typeof e.kind === 'string' && typeof e.at === 'number') byId.set(e.id, e);
      } catch {
        // 깨진 줄은 건너뛴다
      }
    }
    const cut = this.now() - PROGRESS_KEEP_MS;
    return [...byId.values()].filter((e) => e.at >= cut).sort((a, b) => a.firstAt - b.firstAt).slice(-PROGRESS_KEEP);
  }

  /** 이벤트 덧붙이기 (줄이 많아지면 마지막 상태만 남겨 다시 쓴다) */
  put(e: ProgressEvent, all: () => ProgressEvent[]): Promise<void> {
    const run = this.chain.then(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      // sec-30 S30-5: `.oma` and `.oma/chat` must be real folders and the file is never followed as a link —
      // a planted link would otherwise make the server append to (or replace) any file the user owns
      for (const dir of [join(this.root, '.oma'), dirname(this.path)]) {
        const st = await lstat(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${dir} is not a folder`);
      }
      if (this.lines >= PROGRESS_KEEP * 4) {
        const keep = all().slice(-PROGRESS_KEEP);
        const tmp = `${this.path}.${randomBytes(8).toString('hex')}.tmp`;
        try {
          await writeFile(tmp, keep.map((x) => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
          await rename(tmp, this.path);
        } catch (err) {
          await rm(tmp, { force: true }).catch(() => undefined);
          throw err;
        }
        this.lines = keep.length;
        return;
      }
      const fh = await open(this.path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
      try {
        if (!(await fh.stat()).isFile()) throw new Error(`${this.path} is not a regular file`);
        await fh.appendFile(`${JSON.stringify(e)}\n`);
      } finally {
        await fh.close();
      }
      this.lines++;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
}
