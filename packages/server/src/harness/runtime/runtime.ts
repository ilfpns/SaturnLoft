import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HarnessRuntimeState, OfficeTasks, RoleDef, Task, TaskAttention, TaskPatch } from '@oma/shared';
import type { Harness, HarnessContext } from '../types.ts';
import type { HerdrDispatcher } from './dispatcher.ts';
import { instructionRel, maxInstructionN, promptText, renderInstruction, resultRel, TASKS_DIR } from './instruction.ts';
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
  /** herdr가 없으면 undefined → Task는 대기열에 남는다 */
  dispatcher: HerdrDispatcher | undefined;
  /** 목표 → Task (noop 또는 OMA_HARNESS) */
  planner: Harness;
  ctx: HarnessContext;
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
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export const NO_RESULT_MS = 60_000;
export const FALLBACK_LINES = 80;

const ATTENTION_TEXT: Record<TaskAttention, string> = {
  'no-agent-for-role': '역할 담당 없음',
  'agent-busy': '담당이 다른 일을 하는 중',
  'agent-blocked': '담당이 승인/질문 대기 중',
  'dispatch-failed': '지시를 보내지 못함',
  'no-result-file': '결과 파일 없음',
  'herdr-missing': 'herdr를 찾을 수 없음',
};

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

/**
 * 오피스 하네스 런타임 (H2: 직렬).
 * - 대기열에서 deps가 끝난 첫 Task → `<접두사>-<역할>`이 idle이면 지시 파일을 쓰고 prompt → running
 * - `.oma/tasks/*-result.md` 마지막 줄 `<역할> done|failed` → done/failed
 * - 담당이 idle인데 결과 파일이 noResultMs 동안 없으면 pane 출력을 모아 failed(no result file)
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
  private timer: NodeJS.Timeout | undefined;
  /** running Task의 담당이 idle로 보인 시각 (메모리에만) */
  private idleSince: number | undefined;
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
    this.watcher = new TaskFileWatcher({
      root: opts.root,
      onResult: (r) => void this.onResult(r),
      ...(opts.stableMs !== undefined ? { stableMs: opts.stableMs } : {}),
      noWatch: opts.watch === false,
    });
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.state = await loadState(this.root);
    await mkdir(join(this.root, TASKS_DIR), { recursive: true });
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
    return s;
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
    for (const k of ['title', 'goal', 'scope', 'doneCriteria'] as const) {
      if (b[k] === undefined) continue;
      if (typeof b[k] !== 'string') return { error: `${k} must be a string`, status: 400 };
      const v = (b[k] as string).trim();
      if (k === 'title' && !v) return { error: 'title is required', status: 400 };
      if (v) next[k] = v;
      else delete next[k];
    }
    if (b.role !== undefined) {
      const roles = await this.opts.roles();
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
    if (b.status !== undefined) {
      if (b.status === 'queued') {
        next.status = 'queued';
        for (const k of ['attention', 'reason', 'fallbackOutput', 'endedAt'] as const) delete next[k];
      } else if (b.status === 'skipped') {
        next.status = 'skipped';
        delete next.attention;
        next.endedAt = this.now();
      } else return { error: "status must be 'queued' | 'skipped'", status: 400 };
    }
    // 역할이 바뀌면 예전 담당 알림은 의미가 없다
    if (next.role !== task.role) delete next.attention;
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

  private async step(): Promise<void> {
    const running = this.state.tasks.find((t) => t.status === 'running');
    if (running) return this.watch(running);
    this.idleSince = undefined;
    if (this.state.paused) return;
    await this.dispatchNext();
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

  private async dispatchNext(): Promise<void> {
    const ready = readyTasks(this.state.tasks);
    if (!ready.length) return;
    const d = this.opts.dispatcher;
    let changed = false;
    if (!d) {
      for (const t of ready) changed = this.flag(t, 'herdr-missing') || changed;
      if (changed) await this.persist();
      return;
    }
    const roles = await this.opts.roles();
    for (const task of ready) {
      const role = task.role ? roles.find((r) => r.name === task.role) : undefined;
      if (!role) {
        changed = this.flag(task, 'no-agent-for-role', task.role ? `역할 파일 없음: ${task.role}` : '역할이 정해지지 않음') || changed;
        continue;
      }
      const name = `${this.prefix}-${role.name}`;
      let pane;
      try {
        pane = await d.get(name);
      } catch (e) {
        changed = this.flag(task, 'dispatch-failed', `herdr agent get 실패: ${(e as Error).message.slice(0, 200)}`) || changed;
        continue;
      }
      if (!pane) {
        changed = this.flag(task, 'no-agent-for-role', `역할 담당 없음: herdr ${name}`) || changed;
        continue;
      }
      if (pane.status === 'blocked') {
        changed = this.flag(task, 'agent-blocked', `${name}: 승인/질문 대기 중`) || changed;
        continue;
      }
      if (pane.status !== 'idle' && pane.status !== 'done') {
        changed = this.flag(task, 'agent-busy', `${name}: ${pane.status}`) || changed;
        continue;
      }
      await this.dispatch(task, role, name, pane.agentId);
      return;
    }
    if (changed) await this.persist();
  }

  private async dispatch(task: Task, role: RoleDef, name: string, agentId: string): Promise<void> {
    const d = this.opts.dispatcher!;
    const tasksDir = join(this.root, TASKS_DIR);
    const n = Math.max(this.state.counters[name] ?? 0, await maxInstructionN(tasksDir, name)) + 1;
    this.state.counters[name] = n;
    const instructionPath = instructionRel(name, n);
    const resultPath = resultRel(name, n);
    await mkdir(tasksDir, { recursive: true });
    await writeFile(join(this.root, instructionPath), renderInstruction({ task, role, agentName: name, workdir: this.root, resultPath }), { flag: 'wx' });
    const sent = await d.prompt(name, promptText(instructionPath));
    if (!sent.ok) {
      this.flag(task, sent.blocked ? 'agent-blocked' : 'dispatch-failed', sent.blocked ? `${name}: 승인/질문 대기 중` : `herdr agent prompt 실패: ${sent.message.slice(0, 200)}`);
      await this.persist();
      return;
    }
    this.idleSince = undefined;
    this.update(
      task,
      { status: 'running', assignee: agentId, assigneeName: name, attempts: (task.attempts ?? 0) + 1, instructionPath, resultPath, startedAt: this.now() },
      ['attention', 'reason', 'summary', 'fallbackOutput', 'endedAt'],
    );
    this.opts.onAssign?.(agentId, { officeId: this.officeId, taskId: task.id, title: task.title });
    this.opts.log?.('harness dispatched', { office: this.officeId, task: task.id, agent: name, instruction: instructionPath });
    await this.persist();
  }

  /** running Task의 담당 점검: idle인데 결과 파일이 오래 없으면 fallback */
  private async watch(task: Task): Promise<void> {
    const d = this.opts.dispatcher;
    if (!d || !task.assigneeName || !d.owns(task.assigneeName)) return;
    let pane;
    try {
      pane = await d.get(task.assigneeName);
    } catch {
      return; // herdr가 잠깐 응답 없음 → 다음 tick
    }
    if (pane && (pane.status === 'working' || pane.status === 'blocked')) {
      this.idleSince = undefined;
      const changed =
        pane.status === 'blocked' ? this.flag(task, 'agent-blocked', `${task.assigneeName}: 승인/질문 대기 중`) : this.update(task, {}, task.attention === 'agent-blocked' ? ['attention', 'reason'] : []);
      if (changed) await this.persist();
      return;
    }
    const now = this.now();
    if (this.idleSince === undefined) {
      this.idleSince = now;
      return;
    }
    if (now - this.idleSince < this.noResultMs) return;
    if (task.resultPath && (await this.watcher.check(task.resultPath))) return;
    if (task.status !== 'running') return;
    let out = '';
    try {
      out = await d.read(task.assigneeName, FALLBACK_LINES);
    } catch (e) {
      out = `(herdr agent read 실패: ${(e as Error).message.slice(0, 200)})`;
    }
    const lines = out.split('\n');
    this.finish(task, 'failed', { attention: 'no-result-file', reason: 'no result file', fallbackOutput: lines.slice(-FALLBACK_LINES).join('\n') });
    await this.persist();
    void this.tick();
  }

  private finish(task: Task, outcome: 'done' | 'failed', extra: Partial<Task>): void {
    this.idleSince = undefined;
    this.update(task, { status: outcome, endedAt: this.now(), ...extra }, outcome === 'done' || !extra.attention ? ['attention', 'reason'] : []);
    if (task.assignee) this.opts.onAssign?.(task.assignee, null);
  }

  private async onResult(r: ResultFile): Promise<void> {
    const task = this.state.tasks.find((t) => t.status === 'running' && t.resultPath === r.path);
    if (!task) return;
    const extra: Partial<Task> = { summary: r.summary };
    if (task.role && r.role !== task.role) extra.reason = `결과 파일 마지막 줄의 역할(${r.role})이 Task 역할(${task.role})과 다름`;
    this.finish(task, r.outcome, extra);
    if (r.outcome === 'failed' && !extra.reason) this.update(task, { reason: `${r.role} failed` });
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
