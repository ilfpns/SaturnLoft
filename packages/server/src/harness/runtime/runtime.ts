import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HarnessBudget, HarnessConfig, HarnessRuntimeState, OfficeTasks, RoleDef, RoleKind, Task, TaskAttention, TaskPatch } from '@oma/shared';
import type { HerdrPane } from '../../adapters/herdr.ts';
import type { Harness, HarnessContext } from '../types.ts';
import { assign, canRunAlongside, candidates, clearDecision, contextRatio, isRoleAgent, type Candidate } from './assign.ts';
import { budgetState, officeCostToday } from './budget.ts';
import type { HerdrDispatcher } from './dispatcher.ts';
import { instructionRel, maxInstructionN, promptText, renderInstruction, resultRel, TASKS_DIR } from './instruction.ts';
import { detectLimitText, RateLimits } from './rateLimit.ts';
import { decideRetry, failureNote } from './retry.ts';
import { lastEventTs, stallState } from './stall.ts';
import { emptyState, loadState, saveState, type RuntimeState } from './store.ts';
import { TaskFileWatcher, type ResultFile } from './watcher.ts';

export type RuntimeError = { error: string; status: number };

/** 하네스가 Task를 맡긴 에이전트 (오피스 캐릭터 "지금 하는 일") */
export interface HarnessAssignment {
  officeId: string;
  taskId: string;
  title: string;
}

export interface HarnessRuntimeOptions {
  officeId: string;
  /** 저장소 최상위 */
  root: string;
  prefix: string;
  /** 지금의 역할 정의 (dispatch마다 다시 읽는다) */
  roles: () => Promise<RoleDef[]>;
  /** 지금의 `.oma/config.json` (예산·멈춤 기준, tick마다 다시 읽는다). 없으면 예산 없음·기본 멈춤 기준 */
  config?: () => Promise<HarnessConfig | null>;
  /** herdr가 없으면 undefined → Task는 대기열에 남는다 */
  dispatcher: HerdrDispatcher | undefined;
  /** 목표 → Task (noop 또는 OMA_HARNESS) */
  planner: Harness;
  ctx: HarnessContext;
  /** 종류별 레이트리밋 쿨다운 (오피스끼리 함께 쓴다) */
  limits?: RateLimits;
  onTask?: (task: Task) => void;
  onState?: (state: HarnessRuntimeState) => void;
  /** agentId에 하네스 Task를 붙이거나(null이면) 뗀다 */
  onAssign?: (agentId: string, a: HarnessAssignment | null) => void;
  now?: () => number;
  /** 담당이 idle이 된 뒤 결과 파일을 기다리는 시간 */
  noResultMs?: number;
  /** 대기열·담당 점검 주기 (0이면 타이머 없음 — 테스트에서 tick()을 직접 부른다) */
  tickMs?: number;
  /** 결과 파일 디바운스 */
  stableMs?: number;
  /** false면 chokidar 없이 (테스트) */
  watch?: boolean;
  /** /clear 뒤 idle을 기다리는 시간 */
  clearWaitMs?: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export const NO_RESULT_MS = 60_000;
export const FALLBACK_LINES = 80;
/** approval-waiting에 붙이는 화면 끝부분 */
export const SCREEN_TAIL_LINES = 20;

const ATTENTION_TEXT: Record<TaskAttention, string> = {
  'no-agent-for-role': '역할 담당 없음',
  'agent-busy': '담당이 다른 일을 하는 중',
  'agent-blocked': '담당이 승인/질문 대기 중',
  'dispatch-failed': '지시를 보내지 못함',
  'no-result-file': '결과 파일 없음',
  'herdr-missing': 'herdr를 찾을 수 없음',
  stalled: '담당이 오래 조용함',
  'approval-waiting': '승인 대기',
  'needs-human': '주의 필요: 사람이 결정',
  'budget-stop': '예산 초과로 배정 중지',
  'rate-limited': '레이트리밋 쿨다운',
};

/** 대기 중인 Task의 배정 알림 (배정이 되거나 상황이 바뀌면 지운다) */
const WAIT_ATTENTIONS: ReadonlySet<TaskAttention | undefined> = new Set(['no-agent-for-role', 'agent-busy', 'agent-blocked', 'dispatch-failed', 'herdr-missing', 'budget-stop', 'rate-limited']);

const usd = (n: number) => `$${n.toFixed(2)}`;

/** 병렬 규칙으로 기다리는 Task의 사유 (worktree 전) */
export const SERIAL_REASON = '다른 Task 실행 중 — 쓰기 Task와 같은 역할 Task는 하나씩 (worktree 병렬은 H4)';

/** deps가 모두 끝났나 (skipped도 끝난 것으로 본다) */
export function depsSatisfied(task: Task, byId: ReadonlyMap<string, Task>): boolean {
  return task.deps.every((d) => {
    const t = byId.get(d);
    return !t || t.status === 'done' || t.status === 'skipped';
  });
}

/** 대기열에서 지금 실행할 수 있는 Task들 (원래 순서) */
export function readyTasks(tasks: readonly Task[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.filter((t) => t.status === 'queued' && depsSatisfied(t, byId));
}

/** 기본 역할: orchestrator가 아닌 첫 write 역할, 없으면 첫 역할 */
export function defaultRole(roles: readonly RoleDef[]): string | undefined {
  return (roles.find((r) => !r.orchestrator && r.permissions.write) ?? roles[0])?.name;
}

/** deps 순환 (id에서 출발해 id로 돌아오는가) */
function hasCycle(id: string, deps: readonly string[], byId: ReadonlyMap<string, Task>): boolean {
  const seen = new Set<string>();
  const stack = [...deps];
  while (stack.length) {
    const d = stack.pop()!;
    if (d === id) return true;
    if (seen.has(d)) continue;
    seen.add(d);
    stack.push(...(byId.get(d)?.deps ?? []));
  }
  return false;
}

/** 실행 중 Task 하나의 담당 관찰 (메모리에만) */
interface Watch {
  /** idle로 처음 본 시각 (결과 파일 대기) */
  idleSince?: number;
  /** blocked로 처음 본 시각 */
  blockedSince?: number;
  /** working으로 바뀐 시각 */
  workingSince?: number;
}

/**
 * 오피스 하네스 런타임 (H3).
 * - 대기열에서 deps가 끝난 Task → 배정 규칙(D13, assign.ts)으로 담당을 골라 지시 파일을 쓰고 prompt → running.
 *   담당마다 하나. 이미 실행 중인 Task가 있으면 역할이 모두 다르고 write가 없을 때만 함께 돈다 (worktree는 H4).
 * - `.oma/tasks/*-result.md` 마지막 줄 `<역할> done|failed` → done, 또는 failed → 재시도 (같은 담당 1회 → 다른 담당 → 사람, D16).
 * - 담당이 idle인데 결과 파일이 noResultMs 동안 없으면 pane 출력을 모아 실패로 본다 (재시도 대상).
 * - 멈춤 감지: working인데 오래 이벤트 없음 → stalled, 오래 blocked → approval-waiting (+ 화면 끝부분).
 * - 오피스 일일 예산 100%↑ 또는 종류 레이트리밋이면 새 배정을 멈춘다 (실행 중인 것은 끝까지).
 * - 완료 후 컨텍스트 정책(D14): clearAt 이상이고 같은 기능 후속이 아니면 `/clear` (claude).
 * - 상태는 `.oma/tasks/state.json`에 저장 (서버 재시작 후 이어서)
 */
export class HarnessRuntime {
  readonly officeId: string;
  readonly root: string;
  private readonly prefix: string;
  private state: RuntimeState = emptyState();
  private readonly watcher: TaskFileWatcher;
  private readonly now: () => number;
  private readonly noResultMs: number;
  private readonly limits: RateLimits;
  private timer: NodeJS.Timeout | undefined;
  private readonly watches = new Map<string, Watch>();
  /** 완료 후 정리(/clear)를 기다리는 담당 */
  private readonly pendingClear = new Set<string>();
  /** 끝내는 중인 Task (결과 파일과 결과 없음 처리가 겹치지 않게) */
  private readonly finishing = new Set<string>();
  private config: HarnessConfig | null = null;
  private budget: HarnessBudget = { todayUsd: 0, limitUsd: null, state: 'none' };
  private stateKey = '';
  private ticking: Promise<void> | undefined;
  private again = false;
  private saving: Promise<void> = Promise.resolve();
  private started = false;

  constructor(private readonly opts: HarnessRuntimeOptions) {
    this.officeId = opts.officeId;
    this.root = opts.root;
    this.prefix = opts.prefix;
    this.now = opts.now ?? Date.now;
    this.noResultMs = opts.noResultMs ?? NO_RESULT_MS;
    this.limits = opts.limits ?? new RateLimits(this.now);
    this.watcher = new TaskFileWatcher({
      root: opts.root,
      onResult: (r) => this.onResult(r),
      ...(opts.stableMs !== undefined ? { stableMs: opts.stableMs } : {}),
      noWatch: opts.watch === false,
    });
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.state = await loadState(this.root);
    await mkdir(join(this.root, TASKS_DIR), { recursive: true });
    await this.refresh();
    this.watcher.start();
    // 꺼져 있는 동안 결과가 왔을 수 있다
    for (const t of this.state.tasks) if (t.status === 'running' && t.resultPath) await this.watcher.check(t.resultPath);
    const tickMs = this.opts.tickMs ?? 3000;
    if (tickMs > 0) {
      this.timer = setInterval(() => void this.tick(), tickMs);
      this.timer.unref();
    }
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.watcher.stop();
    await this.ticking;
    await this.saving;
  }

  runtimeState(): HarnessRuntimeState {
    const s: HarnessRuntimeState = { officeId: this.officeId, state: this.state.paused ? 'paused' : 'running', prefix: this.prefix, planner: this.opts.planner.id };
    if (!this.opts.dispatcher) s.herdrMissing = true;
    s.budget = { ...this.budget };
    s.limits = this.limits.active();
    return s;
  }

  budgetState(): HarnessBudget {
    return { ...this.budget };
  }

  tasks(): Task[] {
    return this.state.tasks.map((t) => ({ ...t }));
  }

  snapshot(): OfficeTasks {
    return { runtime: this.runtimeState(), tasks: this.tasks() };
  }

  /** 테스트·라우트용: 결과 파일을 지금 확인 */
  checkResult(rel: string): Promise<boolean> {
    return this.watcher.check(rel);
  }

  // ─── 조작 ───────────────────────────────────────────

  /** 목표 → Harness.plan() → 대기열 */
  async plan(goal: string): Promise<Task[]> {
    const planned = await this.opts.planner.plan(goal, this.opts.ctx);
    const roles = await this.opts.roles();
    const names = new Set(roles.map((r) => r.name));
    const fallback = defaultRole(roles);
    const ids = new Set(this.state.tasks.map((t) => t.id));
    const rename = new Map<string, string>();
    for (const t of planned) {
      let id = t.id;
      for (let n = 2; ids.has(id); n++) id = `${t.id}-${n}`;
      ids.add(id);
      rename.set(t.id, id);
    }
    const now = this.now();
    const added: Task[] = planned.map((t) => {
      const role = t.role && names.has(t.role) ? t.role : fallback;
      const task: Task = {
        ...t,
        id: rename.get(t.id)!,
        deps: t.deps.map((d) => rename.get(d) ?? d),
        office: this.officeId,
        status: 'queued',
        attempts: 0,
        createdAt: now,
      };
      if (role) task.role = role;
      else delete task.role;
      if (!task.goal && planned.length === 1) task.goal = goal;
      return task;
    });
    this.state.tasks.push(...added);
    for (const t of added) this.opts.onTask?.({ ...t });
    await this.persist();
    void this.tick();
    return added;
  }

  async patch(id: string, body: unknown): Promise<Task | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) return { error: 'unknown task', status: 404 };
    if (task.status === 'running') return { error: '실행 중인 Task는 편집할 수 없습니다', status: 409 };
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: 'body must be an object', status: 400 };
    const b = body as Record<keyof TaskPatch, unknown>;
    const next: Task = { ...task };
    for (const k of ['title', 'goal', 'scope', 'doneCriteria', 'feature'] as const) {
      if (b[k] === undefined) continue;
      if (typeof b[k] !== 'string') return { error: `${k} must be a string`, status: 400 };
      const v = (b[k] as string).trim();
      if (k === 'title' && !v) return { error: 'title is required', status: 400 };
      if (v) next[k] = v;
      else delete next[k];
    }
    const roles = await this.opts.roles();
    if (b.role !== undefined) {
      if (typeof b.role !== 'string' || !roles.some((r) => r.name === b.role)) return { error: `unknown role '${String(b.role)}'`, status: 400 };
      next.role = b.role;
    }
    if (b.deps !== undefined) {
      if (!Array.isArray(b.deps) || !b.deps.every((d) => typeof d === 'string')) return { error: 'deps must be string[]', status: 400 };
      const byId = new Map(this.state.tasks.map((t) => [t.id, t]));
      const deps = [...new Set(b.deps as string[])];
      const bad = deps.find((d) => d === id || !byId.has(d));
      if (bad) return { error: `bad dep '${bad}'`, status: 400 };
      if (hasCycle(id, deps, byId)) return { error: 'deps would create a cycle', status: 400 };
      next.deps = deps;
    }
    const roleNames = roles.map((r) => r.name);
    if (b.assigneeName !== undefined) {
      if (b.assigneeName === null || b.assigneeName === '') delete next.pin;
      else if (typeof b.assigneeName !== 'string' || !next.role || !isRoleAgent(b.assigneeName, this.prefix, next.role, roleNames))
        return { error: `담당은 ${this.prefix}-${next.role ?? '<역할>'} 또는 ${this.prefix}-${next.role ?? '<역할>'}-<n>이어야 합니다`, status: 400 };
      else next.pin = b.assigneeName;
    } else if (next.pin && next.role !== task.role && (!next.role || !isRoleAgent(next.pin, this.prefix, next.role, roleNames))) {
      delete next.pin; // 역할이 바뀌어 고정이 맞지 않음
    }
    if (b.otherAgent !== undefined && typeof b.otherAgent !== 'boolean') return { error: 'otherAgent must be a boolean', status: 400 };
    if (b.status !== undefined) {
      if (b.status === 'queued') {
        next.status = 'queued';
        for (const k of ['attention', 'reason', 'fallbackOutput', 'endedAt', 'screenTail', 'failedOn', 'avoid'] as const) delete next[k];
        if (b.otherAgent === true) {
          const avoid = [...new Set([...(task.failedOn ?? []), ...(task.avoid ?? []), ...(task.assigneeName ? [task.assigneeName] : [])])];
          if (avoid.length) next.avoid = avoid;
        }
      } else if (b.status === 'skipped') {
        next.status = 'skipped';
        delete next.attention;
        next.endedAt = this.now();
      } else return { error: "status must be 'queued' | 'skipped'", status: 400 };
    }
    // 역할·담당이 바뀌면 예전 담당 알림은 의미가 없다
    if ((next.role !== task.role || next.pin !== task.pin) && WAIT_ATTENTIONS.has(next.attention)) delete next.attention;
    Object.assign(task, next);
    for (const k of Object.keys(task) as (keyof Task)[]) if (!(k in next)) delete task[k];
    this.opts.onTask?.({ ...task });
    await this.persist();
    void this.tick();
    return { ...task };
  }

  async pause(): Promise<HarnessRuntimeState> {
    this.state.paused = true;
    await this.persist();
    this.opts.onState?.(this.runtimeState());
    return this.runtimeState();
  }

  async resume(): Promise<HarnessRuntimeState> {
    this.state.paused = false;
    await this.persist();
    this.opts.onState?.(this.runtimeState());
    void this.tick();
    return this.runtimeState();
  }

  // ─── 실행 ───────────────────────────────────────────

  /** 대기열·담당 점검 (동시에 하나만. 도는 중에 다시 부르면 끝난 뒤 한 번 더) */
  tick(): Promise<void> {
    if (!this.started) return Promise.resolve();
    if (this.ticking) {
      this.again = true;
      return this.ticking;
    }
    this.ticking = (async () => {
      do {
        this.again = false;
        await this.step().catch((err: unknown) => this.opts.log?.('harness tick failed', { err: String(err), office: this.officeId }));
      } while (this.again && this.started);
    })().finally(() => (this.ticking = undefined));
    return this.ticking;
  }

  /** 설정 다시 읽기 + 예산 계산. 런타임 상태(예산·리밋)가 바뀌면 알린다 */
  private async refresh(): Promise<void> {
    if (this.opts.config) {
      try {
        this.config = await this.opts.config();
      } catch {
        // 읽지 못하면 지난 값 유지
      }
    }
    const today = officeCostToday(this.opts.ctx.agents(), this.officeId, this.now());
    this.budget = budgetState(today, this.config?.dailyBudgetUsd ?? null);
    const s = this.runtimeState();
    const key = JSON.stringify([s.budget?.state, s.budget?.todayUsd.toFixed(2), s.budget?.limitUsd, s.limits?.map((l) => [l.kind, l.until])]);
    if (key !== this.stateKey) {
      const first = this.stateKey === '';
      this.stateKey = key;
      if (!first) this.opts.onState?.(s);
    }
  }

  private async step(): Promise<void> {
    await this.refresh();
    const d = this.opts.dispatcher;
    let panes: HerdrPane[] | undefined;
    if (d) {
      try {
        panes = await d.list();
      } catch (e) {
        this.opts.log?.('harness herdr list failed', { err: String(e), office: this.officeId });
      }
    }
    const running = this.state.tasks.filter((t) => t.status === 'running');
    for (const t of running) await this.watch(t, panes);
    for (const id of this.watches.keys()) if (!running.some((t) => t.id === id)) this.watches.delete(id);
    if (panes) await this.clearPending(panes);
    if (this.state.paused) return;
    await this.dispatchReady(panes);
  }

  private update(task: Task, patch: Partial<Task>, remove: (keyof Task)[] = []): boolean {
    let changed = false;
    for (const [k, v] of Object.entries(patch) as [keyof Task, unknown][]) {
      if (task[k] !== v) {
        (task as unknown as Record<string, unknown>)[k] = v;
        changed = true;
      }
    }
    for (const k of remove) {
      if (k in task) {
        delete task[k];
        changed = true;
      }
    }
    if (changed) this.opts.onTask?.({ ...task });
    return changed;
  }

  private flag(task: Task, attention: TaskAttention, reason?: string): boolean {
    return this.update(task, { attention, reason: reason ?? ATTENTION_TEXT[attention] });
  }

  /** 대기 알림 지우기 (needs-human 등 사람 알림은 그대로) */
  private unflag(task: Task, only?: TaskAttention): boolean {
    if (!task.attention || !WAIT_ATTENTIONS.has(task.attention) || (only && task.attention !== only)) return false;
    return this.update(task, {}, ['attention', 'reason']);
  }

  private async dispatchReady(panes: HerdrPane[] | undefined): Promise<void> {
    const ready = readyTasks(this.state.tasks);
    if (!ready.length) return;
    const d = this.opts.dispatcher;
    let changed = false;
    if (!d) {
      for (const t of ready) changed = this.flag(t, 'herdr-missing') || changed;
      if (changed) await this.persist();
      return;
    }
    if (this.budget.state === 'stop') {
      const why = `오늘 ${usd(this.budget.todayUsd)} / 예산 ${usd(this.budget.limitUsd ?? 0)} — 새 배정 중지 (내일 또는 예산을 올리면 재개)`;
      for (const t of ready) changed = this.flag(t, 'budget-stop', why) || changed;
      if (changed) await this.persist();
      return;
    }
    if (!panes) {
      for (const t of ready) changed = this.flag(t, 'dispatch-failed', 'herdr agent list 실패') || changed;
      if (changed) await this.persist();
      return;
    }
    const roles = await this.opts.roles();
    const roleNames = roles.map((r) => r.name);
    const roleOf = (name: string | undefined) => roles.find((r) => r.name === name);
    const running = this.state.tasks.filter((t) => t.status === 'running');
    const busy = new Set(running.flatMap((t) => (t.assigneeName ? [t.assigneeName] : [])));
    const runningRoles = running.map((t) => roleOf(t.role));
    const limitedKinds = new Set(this.limits.active().map((l) => l.kind as string));
    const agents = this.opts.ctx.agents();
    for (const task of ready) {
      const role = roleOf(task.role);
      if (!role) {
        changed = this.flag(task, 'no-agent-for-role', task.role ? `역할 파일 없음: ${task.role}` : '역할이 정해지지 않음') || changed;
        continue;
      }
      if (!canRunAlongside(role, runningRoles)) {
        // 다른 Task가 끝나길 기다린다 (예산·리밋 알림은 지금 상황이 아니면 지운다)
        changed = this.unflag(task, 'budget-stop') || this.unflag(task, 'rate-limited') || changed;
        if (!task.attention && !task.reason) changed = this.update(task, { reason: SERIAL_REASON }) || changed;
        continue;
      }
      const r = assign({ task, role, candidates: candidates(panes, agents, this.prefix, role, roleNames), busy, limitedKinds });
      if (!r.ok) {
        if (r.attention === 'needs-human') {
          this.update(task, { status: 'failed', attention: 'needs-human', reason: r.reason, endedAt: this.now() });
          changed = true;
        } else changed = this.flag(task, r.attention, r.reason) || changed;
        continue;
      }
      if (await this.dispatch(task, role, r.agent, r.clearFirst)) {
        busy.add(r.agent.name);
        runningRoles.push(role);
      }
    }
    if (changed) await this.persist();
  }

  /** claude에게 `/clear`를 보내고 idle을 잠깐 기다린다. codex는 아직 없음 (D29) */
  private async clear(agent: Candidate): Promise<void> {
    const d = this.opts.dispatcher!;
    this.pendingClear.delete(agent.name);
    if (agent.kind !== 'claude') {
      this.opts.log?.('harness context clear not supported yet', { office: this.officeId, agent: agent.name, kind: agent.kind });
      return;
    }
    const sent = await d.prompt(agent.name, '/clear');
    this.opts.log?.('harness context clear', { office: this.officeId, agent: agent.name, ok: sent.ok, context: agent.context });
    if (sent.ok) await d.wait(agent.name, ['idle', 'done'], this.opts.clearWaitMs ?? 15_000).catch(() => undefined);
  }

  /** 완료 후 정리를 기다리던 담당이 쉬고 있으면 지금 정리 */
  private async clearPending(panes: HerdrPane[]): Promise<void> {
    if (!this.pendingClear.size) return;
    const busy = new Set(this.state.tasks.filter((t) => t.status === 'running').map((t) => t.assigneeName));
    for (const name of [...this.pendingClear]) {
      const p = panes.find((x) => x.name === name);
      if (!p) {
        this.pendingClear.delete(name);
        continue;
      }
      if (busy.has(name) || (p.status !== 'idle' && p.status !== 'done')) continue;
      await this.clear({ name, agentId: p.agentId, status: p.status, kind: p.agent });
    }
  }

  private async dispatch(task: Task, role: RoleDef, agent: Candidate, clearFirst: boolean): Promise<boolean> {
    const d = this.opts.dispatcher!;
    const name = agent.name;
    if (clearFirst || this.pendingClear.has(name)) await this.clear(agent);
    const tasksDir = join(this.root, TASKS_DIR);
    const n = Math.max(this.state.counters[name] ?? 0, await maxInstructionN(tasksDir, name)) + 1;
    this.state.counters[name] = n;
    const instructionPath = instructionRel(name, n);
    const resultPath = resultRel(name, n);
    await mkdir(tasksDir, { recursive: true });
    await writeFile(
      join(this.root, instructionPath),
      renderInstruction({ task, role, agentName: name, workdir: this.root, resultPath, previousFailure: task.lastFailure }),
      { flag: 'wx' },
    );
    const sent = await d.prompt(name, promptText(instructionPath));
    if (!sent.ok) {
      this.flag(task, sent.blocked ? 'agent-blocked' : 'dispatch-failed', sent.blocked ? `${name}: 승인/질문 대기 중` : `herdr agent prompt 실패: ${sent.message.slice(0, 200)}`);
      await this.persist();
      return false;
    }
    this.watches.set(task.id, { workingSince: this.now() });
    this.update(
      task,
      { status: 'running', assignee: agent.agentId, assigneeName: name, attempts: (task.attempts ?? 0) + 1, instructionPath, resultPath, startedAt: this.now() },
      ['attention', 'reason', 'summary', 'fallbackOutput', 'endedAt', 'lastFailure', 'screenTail'],
    );
    this.opts.onAssign?.(agent.agentId, { officeId: this.officeId, taskId: task.id, title: task.title });
    this.opts.log?.('harness dispatched', { office: this.officeId, task: task.id, agent: name, instruction: instructionPath, attempts: task.attempts });
    await this.persist();
    return true;
  }

  private kindOf(pane: HerdrPane | undefined, task: Task, roles?: RoleDef[]): RoleKind | undefined {
    if (pane?.agent === 'claude' || pane?.agent === 'codex') return pane.agent;
    return roles?.find((r) => r.name === task.role)?.kind;
  }

  /** 화면 끝부분에서 레이트리밋 문구를 찾는다 */
  private noteLimit(text: string, kind: RoleKind | undefined, who: string): void {
    if (!kind) return;
    const s = detectLimitText(text.split('\n').slice(-SCREEN_TAIL_LINES).join('\n'), this.now());
    if (s && this.limits.mark(kind, { until: s.until, reason: `${who}: ${s.reason}` })) {
      this.opts.log?.('harness rate limit detected', { office: this.officeId, kind, agent: who, until: s.until, reason: s.reason });
    }
  }

  /** running Task 담당 점검: 멈춤·승인 대기·결과 없음 */
  private async watch(task: Task, panes: HerdrPane[] | undefined): Promise<void> {
    const d = this.opts.dispatcher;
    const name = task.assigneeName;
    if (!d || !name || !d.owns(name) || !panes || this.finishing.has(task.id)) return; // herdr가 잠깐 응답 없음 → 다음 tick
    const w = this.watches.get(task.id) ?? {};
    this.watches.set(task.id, w);
    const pane = panes.find((p) => p.name === name);
    const now = this.now();
    const cfg = this.config?.stall;
    let changed = false;

    if (pane && pane.status === 'working') {
      delete w.idleSince;
      delete w.blockedSince;
      w.workingSince ??= now;
      const agent = this.opts.ctx.agents().find((a) => a.id === pane.agentId);
      const last = Math.max(task.startedAt ?? 0, w.workingSince, lastEventTs(agent) ?? 0);
      if (stallState({ status: 'working', lastActivity: last, blockedSince: undefined, now, cfg }) === 'stalled') {
        const min = Math.floor((now - last) / 60_000);
        changed = this.flag(task, 'stalled', `${name}: ${min}분 동안 이벤트 없음 (working)`);
      } else if (task.attention === 'stalled' || task.attention === 'agent-blocked' || task.attention === 'approval-waiting') {
        changed = this.update(task, {}, ['attention', 'reason', 'screenTail']);
      }
      if (changed) await this.persist();
      return;
    }
    delete w.workingSince;

    if (pane && pane.status === 'blocked') {
      delete w.idleSince;
      if (w.blockedSince === undefined) {
        w.blockedSince = now;
        // 막힌 이유가 한도일 수 있다 (한 번만 읽는다)
        const tail = await d.read(name, SCREEN_TAIL_LINES).catch(() => '');
        this.noteLimit(tail, this.kindOf(pane, task), name);
      }
      if (stallState({ status: 'blocked', lastActivity: 0, blockedSince: w.blockedSince, now, cfg }) === 'approval-waiting') {
        if (task.attention !== 'approval-waiting') {
          const tail = await d.read(name, SCREEN_TAIL_LINES).catch((e: Error) => `(herdr agent read 실패: ${e.message.slice(0, 200)})`);
          const min = Math.floor((now - w.blockedSince) / 60_000);
          changed = this.update(task, { attention: 'approval-waiting', reason: `${name}: ${min}분째 승인/질문 대기`, screenTail: tail.split('\n').slice(-SCREEN_TAIL_LINES).join('\n') });
        }
      } else if (task.attention !== 'agent-blocked') changed = this.flag(task, 'agent-blocked', `${name}: 승인/질문 대기 중`);
      if (changed) await this.persist();
      return;
    }
    delete w.blockedSince;
    if (task.attention === 'agent-blocked' || task.attention === 'approval-waiting' || task.attention === 'stalled') {
      if (this.update(task, {}, ['attention', 'reason', 'screenTail'])) await this.persist();
    }

    // idle·done·사라짐: 결과 파일을 기다린다
    if (w.idleSince === undefined) {
      w.idleSince = now;
      return;
    }
    if (now - w.idleSince < this.noResultMs) return;
    if (task.resultPath && (await this.watcher.check(task.resultPath))) return;
    if (task.status !== 'running' || this.finishing.has(task.id)) return;
    this.finishing.add(task.id);
    let out = '';
    try {
      out = pane ? await d.read(name, FALLBACK_LINES) : '(herdr 에이전트가 사라짐)';
    } catch (e) {
      out = `(herdr agent read 실패: ${(e as Error).message.slice(0, 200)})`;
    }
    this.noteLimit(out, this.kindOf(pane, task), name);
    const lines = out.split('\n');
    try {
      await this.finish(task, 'failed', { attention: 'no-result-file', reason: 'no result file', fallbackOutput: lines.slice(-FALLBACK_LINES).join('\n') }, panes);
    } finally {
      this.finishing.delete(task.id);
    }
    await this.persist();
    void this.tick();
  }

  /**
   * done → 컨텍스트 정책. failed → 재시도 체인 (D16): 같은 담당 1회 → 같은 역할 다른 담당 → needs-human.
   * panes: 다른 담당이 있는지 (없으면 herdr에 다시 묻는다)
   */
  private async finish(task: Task, outcome: 'done' | 'failed', extra: Partial<Task>, panes?: HerdrPane[]): Promise<void> {
    this.watches.delete(task.id);
    const name = task.assigneeName;
    if (task.assignee) this.opts.onAssign?.(task.assignee, null);
    const roles = await this.opts.roles();
    const role = roles.find((r) => r.name === task.role);
    if (!panes && this.opts.dispatcher) panes = await this.opts.dispatcher.list().catch(() => undefined);

    if (outcome === 'done') {
      const remove: (keyof Task)[] = ['attention', 'failedOn', 'avoid', 'lastFailure', 'screenTail'];
      if (!extra.reason) remove.push('reason');
      this.update(task, { status: 'done', endedAt: this.now(), ...extra }, remove);
      if (role && name) this.contextPolicy(task, role, name, panes);
      return;
    }

    const reason = extra.reason ?? 'failed';
    const failedOn = [...(task.failedOn ?? []), ...(name ? [name] : [])];
    const roleAgents = role && panes ? panes.flatMap((p) => (p.name && isRoleAgent(p.name, this.prefix, role.name, roles.map((r) => r.name)) ? [p.name] : [])) : [];
    const decision = name ? decideRetry(failedOn, roleAgents, task.pin) : { action: 'needs-human' as const };
    const output = extra.summary ?? extra.fallbackOutput;
    if (decision.action === 'needs-human') {
      this.update(task, { ...extra, status: 'failed', endedAt: this.now(), failedOn, attention: 'needs-human', reason: `${reason} — 재시도 ${failedOn.length}번 실패, 사람이 결정` }, ['avoid', 'screenTail']);
      this.opts.log?.('harness needs human', { office: this.officeId, task: task.id, failedOn });
      return;
    }
    const patch: Partial<Task> = { ...extra, status: 'queued', failedOn, lastFailure: failureNote(name!, reason, output), reason: `재시도 대기 (${decision.action === 'retry-same' ? '같은 담당' : '다른 담당'}): ${reason}` };
    delete patch.attention;
    if (decision.action === 'retry-other') patch.avoid = decision.avoid;
    this.update(task, patch, ['attention', 'endedAt', 'screenTail', ...(decision.action === 'retry-same' ? (['avoid'] as const) : [])]);
    this.opts.log?.('harness retry', { office: this.officeId, task: task.id, action: decision.action, failedOn });
  }

  /** D14: 완료 후 컨텍스트가 clearAt 이상이면 정리 예약 (같은 기능 후속 Task가 이 담당에게 오면 유지) */
  private contextPolicy(task: Task, role: RoleDef, name: string, panes: HerdrPane[] | undefined): void {
    const pane = panes?.find((p) => p.name === name);
    const agent = this.opts.ctx.agents().find((a) => a.id === (pane?.agentId ?? task.assignee));
    const next = readyTasks(this.state.tasks).find((t) => t.role === role.name && (!t.pin || t.pin === name)) ?? this.state.tasks.find((t) => t.status === 'queued' && t.role === role.name);
    const decision = clearDecision({ role, kind: pane?.agent ?? role.kind, context: contextRatio(agent), done: task, next });
    if (decision === 'clear') this.pendingClear.add(name);
    else if (decision === 'unsupported') this.opts.log?.('harness context clear not supported yet', { office: this.officeId, agent: name, kind: pane?.agent ?? role.kind });
  }

  private async onResult(r: ResultFile): Promise<void> {
    const task = this.state.tasks.find((t) => t.status === 'running' && t.resultPath === r.path);
    if (!task || this.finishing.has(task.id)) return;
    this.finishing.add(task.id);
    const extra: Partial<Task> = { summary: r.summary };
    if (task.role && r.role !== task.role) extra.reason = `결과 파일 마지막 줄의 역할(${r.role})이 Task 역할(${task.role})과 다름`;
    else if (r.outcome === 'failed') extra.reason = `${r.role} failed`;
    try {
      await this.finish(task, r.outcome, extra);
    } finally {
      this.finishing.delete(task.id);
    }
    this.opts.log?.('harness result', { office: this.officeId, task: task.id, outcome: r.outcome });
    await this.persist();
    void this.tick();
  }

  private persist(): Promise<void> {
    const snap: RuntimeState = { ...this.state, counters: { ...this.state.counters }, tasks: this.tasks() };
    this.saving = this.saving.then(() => saveState(this.root, snap)).catch((err: unknown) => this.opts.log?.('harness state save failed', { err: String(err) }));
    return this.saving;
  }
}
