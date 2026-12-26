import { access, readFile } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import type { AgentOffice, HarnessConfig, HarnessRuntimeState, OfficeTasks, RoleDef, Task, TaskFiles } from '@oma/shared';
import type { Harness, HarnessContext } from '../types.ts';
import { configPath } from '../oma/config.ts';
import { isOmaError, type OmaError } from '../oma/service.ts';
import { HerdrDispatcher, type HerdrExec } from './dispatcher.ts';
import { HarnessRuntime, type HarnessAssignment, type HarnessRuntimeOptions } from './runtime.ts';
import { TASKS_DIR } from './instruction.ts';

/** OmaService.runtimeInfo */
export type RuntimeInfoSource = (officeId: string) => Promise<{ root: string; config: HarnessConfig; roles: () => Promise<RoleDef[]> } | OmaError>;

export interface HarnessRuntimesOptions {
  info: RuntimeInfoSource;
  /** 지금 있는 오피스들 (주기 점검: config.json이 있으면 런타임을 띄운다) */
  offices: () => AgentOffice[];
  planner: Harness;
  ctx: HarnessContext;
  /** herdr CLI. 없으면 런타임은 대기열만 관리한다 */
  herdr?: HerdrExec | undefined;
  onTask?: (officeId: string, task: Task) => void;
  onState?: (state: HarnessRuntimeState) => void;
  onAssign?: (agentId: string, a: HarnessAssignment | null) => void;
  /** 오피스 점검 주기 (0 = 없음) */
  scanMs?: number;
  /** 런타임 옵션 덮어쓰기 (테스트) */
  runtime?: Partial<Pick<HarnessRuntimeOptions, 'now' | 'noResultMs' | 'tickMs' | 'stableMs' | 'watch'>>;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

/**
 * 오피스마다 HarnessRuntime 하나 (`.oma/config.json`이 있는 오피스만, 처음 필요할 때 띄운다).
 * 서버 재시작 뒤에도 주기 점검으로 다시 띄워서 `.oma/tasks/state.json`부터 이어 간다.
 */
export class HarnessRuntimes {
  private readonly map = new Map<string, Promise<HarnessRuntime | OmaError>>();
  /** 시작을 마친 런타임 (WS 스냅샷용, 동기) */
  private ready: HarnessRuntime[] = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: HarnessRuntimesOptions) {}

  start(): void {
    const ms = this.opts.scanMs ?? 5000;
    if (ms <= 0 || this.timer) return;
    void this.scan();
    this.timer = setInterval(() => void this.scan(), ms);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const all = await Promise.all(this.map.values());
    this.map.clear();
    this.ready = [];
    await Promise.all(all.map((r) => (isOmaError(r) ? undefined : r.stop())));
  }

  /** config.json이 있는 오피스의 런타임을 띄운다 */
  async scan(): Promise<void> {
    for (const o of this.opts.offices()) {
      if (!o.path || this.map.has(o.id)) continue;
      if (await exists(configPath(o.path))) await this.get(o.id);
    }
  }

  /** 띄워 둔 런타임 (없으면 만든다). 초기화 전 오피스면 409 */
  get(officeId: string): Promise<HarnessRuntime | OmaError> {
    const have = this.map.get(officeId);
    if (have) return have;
    const p = this.create(officeId);
    this.map.set(officeId, p);
    // 실패(초기화 전 등)는 기억하지 않는다 → 초기화 후 다시 시도
    void p.then((r) => {
      if (isOmaError(r) && this.map.get(officeId) === p) this.map.delete(officeId);
    });
    return p;
  }

  private async create(officeId: string): Promise<HarnessRuntime | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const prefix = info.config.prefix;
    const rt = new HarnessRuntime({
      officeId,
      root: info.root,
      prefix,
      roles: info.roles,
      dispatcher: this.opts.herdr ? new HerdrDispatcher({ prefix, exec: this.opts.herdr }) : undefined,
      planner: this.opts.planner,
      ctx: this.opts.ctx,
      onTask: (t) => this.opts.onTask?.(officeId, t),
      onState: (s) => this.opts.onState?.(s),
      ...(this.opts.onAssign ? { onAssign: this.opts.onAssign } : {}),
      ...(this.opts.log ? { log: this.opts.log } : {}),
      ...this.opts.runtime,
    });
    await rt.start();
    this.ready.push(rt);
    this.opts.onState?.(rt.runtimeState());
    for (const t of rt.tasks()) this.opts.onTask?.(officeId, t);
    void rt.tick();
    return rt;
  }

  /** WS 스냅샷용 (동기: 이미 띄운 것만) */
  snapshot(): { tasks: Task[]; runtimes: HarnessRuntimeState[] } {
    return { tasks: this.ready.flatMap((r) => r.tasks()), runtimes: this.ready.map((r) => r.runtimeState()) };
  }

  async tasks(officeId: string): Promise<OfficeTasks | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.snapshot();
  }

  async plan(officeId: string, goal: string): Promise<{ planner: string; tasks: Task[] } | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    try {
      return { planner: this.opts.planner.id, tasks: await r.plan(goal) };
    } catch (err) {
      this.opts.log?.('harness.plan failed', { err: String(err), harness: this.opts.planner.id });
      return { error: `하네스(${this.opts.planner.id})가 계획에 실패했습니다`, status: 500 };
    }
  }

  async patch(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.patch(taskId, body);
  }

  async setPaused(officeId: string, paused: boolean): Promise<HarnessRuntimeState | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    return paused ? r.pause() : r.resume();
  }

  /** 지시·결과 파일 (`.oma/tasks/` 안의 것만) */
  async files(officeId: string, taskId: string): Promise<TaskFiles | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const task = r.tasks().find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    const out: TaskFiles = {};
    const read = async (rel: string | undefined) => {
      if (!rel || isAbsolute(rel)) return undefined;
      const n = normalize(rel).split(sep).join('/');
      if (!n.startsWith(`${TASKS_DIR}/`) || n.includes('..')) return undefined;
      try {
        return { path: n, text: await readFile(join(r.root, n), 'utf8') };
      } catch {
        return undefined;
      }
    };
    const [instruction, result] = await Promise.all([read(task.instructionPath), read(task.resultPath)]);
    if (instruction) out.instruction = instruction;
    if (result) out.result = result;
    return out;
  }
}
