import { access } from 'node:fs/promises';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { detailPathOf, type AcceptanceList, type AgentOffice, type Gate, type HarnessConfig, type HarnessGoal, type HarnessLock, type HarnessRuntimeState, type IntegrationPreview, type OfficeTasks, type RoleDef, type SummaryLang, type Task, type TaskFiles } from '@oma/shared';
import type { Harness, HarnessContext } from '../types.ts';
import { configPath, isOmaError, omaError, type OmaError } from '@oma/harness-core';
import {
  acquireLock,
  heartbeatLock,
  HarnessRuntime,
  isMine,
  HerdrDispatcher,
  HerdrRunner,
  OMA_STATE_MAX,
  RateLimits,
  readLock,
  readRegularText,
  releaseLock,
  TASKS_DIR,
  type AutoStartPort,
  type ConflictHolds,
  type GitPort,
  type HarnessAssignment,
  type HarnessRuntimeOptions,
  type HerdrExec,
  type LockEnv,
} from '@oma/harness-runtime';
import { isRecord } from '../../adapters/summary.ts';
import { redactDeep, redactSecrets } from '../../redact.ts';
import { msg } from '@oma/shared';

/** OmaService.runtimeInfo */
export type RuntimeInfoSource = (
  officeId: string,
) => Promise<
  | { root: string; config: HarnessConfig; roles: () => Promise<RoleDef[]>; roleErrors?: () => Promise<string[]>; readConfig?: () => Promise<HarnessConfig | null> }
  | OmaError
>;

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
  onGates?: (officeId: string, gates: Gate[]) => void;
  /** git 쓰기 화이트리스트 (worktree·통합 머지·게이트). 없으면 worktree 없이 직렬 */
  git?: GitPort;
  /** 오피스 점검 주기 (0 = 없음) */
  scanMs?: number;
  /** 런타임 옵션 덮어쓰기 (테스트) */
  runtime?: Partial<Pick<HarnessRuntimeOptions, 'now' | 'noResultMs' | 'tickMs' | 'stableMs' | 'watch' | 'clearWaitMs' | 'runTest'>>;
  /** `.oma/lock` (테스트용 pid·호스트) */
  lockEnv?: LockEnv;
  /** 종류별 레이트리밋 (테스트에서 주입). 없으면 만든다 */
  limits?: RateLimits;
  /** 충돌 점검이 정한 배정 보류 (오피스마다) */
  holds?: (officeId: string) => ConflictHolds;
  /** 빠진 역할 자동 시작 (AutoStarter.port, D49) */
  autoStart?: (officeId: string, prefix: string) => AutoStartPort;
  /** 오피스마다 더할 런타임 옵션 (sec-25: 사용자 설정·역할 지문·role-guard·비밀 가리기) */
  extras?: (officeId: string, root: string, prefix: string) => Partial<HarnessRuntimeOptions>;
  /** 사용자 앱 화면 언어 (지시 파일의 요약 언어, dev-70) */
  summaryLang?: () => Promise<SummaryLang>;
  /** `.oma/`가 커밋됐나 (M8: 도는 동안 커밋하면 곧 멈춘다). 없으면 시작할 때만 확인 */
  committed?: (root: string) => Promise<boolean>;
  /** 런타임을 띄웠다 (오피스 첫 활성화 → 충돌 점검) */
  onStarted?: (officeId: string) => void;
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
  /** 다른 서버가 `.oma/lock`을 잡고 있어 띄우지 않은 오피스 (WS·대시보드에 locked로 알린다. 주기 점검이 다시 시도) */
  private readonly locked = new Map<string, HarnessRuntimeState>();
  /** 죽은 pid의 `.oma/lock`을 회수해서 띄운 오피스 → 회수한 잠금 (충돌 점검이 자동 처리 기록으로 남긴다) */
  private readonly reclaimedLocks = new Map<string, { at: number }>();
  private timer: NodeJS.Timeout | undefined;
  private scans = 0;
  readonly limits: RateLimits;
  private readonly offs: (() => void)[] = [];

  constructor(private readonly opts: HarnessRuntimesOptions) {
    this.limits = opts.limits ?? new RateLimits(opts.runtime?.now);
    // 트랜스크립트 어댑터가 붙인 meta.rateLimit → 종류 쿨다운 (계정 한도라 모든 오피스에 적용)
    this.offs.push(
      opts.ctx.bus.on('event', (e) => {
        const kind = e.source === 'claude-code' ? 'claude' : e.source === 'codex' ? 'codex' : undefined;
        const rl = e.meta?.rateLimit;
        if (!kind || !isRecord(rl) || typeof rl.until !== 'number' || typeof rl.reason !== 'string') return;
        if (this.limits.mark(kind, { until: rl.until, reason: rl.reason })) opts.log?.('harness rate limit detected', { kind, until: rl.until, reason: rl.reason, agent: e.agentId });
      }),
      this.limits.onChange(() => {
        for (const r of this.ready) {
          this.opts.onState?.(r.runtimeState());
          void r.tick();
        }
      }),
    );
  }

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
    for (const off of this.offs.splice(0)) off();
    const all = await Promise.all(this.map.values());
    this.map.clear();
    this.ready = [];
    await Promise.all(all.map((r) => (isOmaError(r) ? undefined : r.stop().then(() => releaseLock(r.root, this.opts.lockEnv).catch(() => false)))));
  }

  /** config.json이 있는 오피스의 런타임을 띄운다. 띄운 런타임은 잠금 주기 신호를 갱신한다 (M3) */
  async scan(): Promise<void> {
    await this.heartbeat();
    if (this.scans++ % 3 === 0) await this.checkCommitted();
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
    // 오피스 하네스는 한 서버만 (D21): 다른 SaturnLoft 서버가 살아서 잡고 있으면 띄우지 않는다 (worktree·머지가 겹치지 않게)
    const lock = await acquireLock(info.root, this.opts.lockEnv).catch((e: Error) => ({ ok: false as const, error: e.message }));
    if (!lock.ok) {
      const why = 'heldBy' in lock ? msg('lock.heldBy', { pid: lock.heldBy.pid, host: lock.heldBy.host }) : msg('lock.failed', { error: lock.error });
      if ('heldBy' in lock) this.markLocked(officeId, info.config.prefix, lock.heldBy);
      return omaError(409, why);
    }
    if (this.locked.delete(officeId)) this.opts.log?.('harness lock acquired', { office: officeId });
    if (lock.reclaimed) this.reclaimedLocks.set(officeId, { at: this.opts.runtime?.now?.() ?? Date.now() });
    const prefix = info.config.prefix;
    const rt = new HarnessRuntime({
      officeId,
      root: info.root,
      prefix,
      roles: info.roles,
      ...(info.roleErrors ? { roleErrors: info.roleErrors } : {}),
      ...(info.readConfig ? { config: info.readConfig } : {}),
      limits: this.limits,
      // herdr 러너 = pane 디스패처 + 빠진 역할 자동 시작·핸드셰이크 (D49). headless·mcp는 아직 없음 (R2·H9)
      dispatcher: undefined,
      runners: this.opts.herdr
        ? { herdr: new HerdrRunner({ dispatcher: new HerdrDispatcher({ prefix, exec: this.opts.herdr }), ...(this.opts.autoStart ? { autoStart: this.opts.autoStart(officeId, prefix) } : {}) }) }
        : {},
      planner: this.opts.planner,
      ctx: this.opts.ctx,
      onTask: (t) => this.opts.onTask?.(officeId, redactDeep(t)),
      onState: (s) => this.opts.onState?.(s),
      ...(this.opts.onAssign ? { onAssign: this.opts.onAssign } : {}),
      ...(this.opts.git ? { git: this.opts.git } : {}),
      onGates: (g) => this.opts.onGates?.(officeId, g),
      ...(this.opts.holds ? { holds: () => this.opts.holds!(officeId) } : {}),
      ...(this.opts.summaryLang ? { summaryLang: this.opts.summaryLang } : {}),
      ...(this.opts.log ? { log: this.opts.log } : {}),
      ...this.opts.extras?.(officeId, info.root, prefix),
      ...this.opts.runtime,
    });
    await rt.start();
    this.ready.push(rt);
    this.opts.onState?.(rt.runtimeState());
    for (const t of rt.tasks()) this.opts.onTask?.(officeId, redactDeep(t));
    void rt.tick();
    this.opts.onStarted?.(officeId);
    return rt;
  }

  /**
   * 띄운 런타임마다 `.oma/lock` heartbeatAt 갱신. 잠금이 더는 내 것이 아니면(다른 서버가 멈춘 잠금으로 보고 회수) 이 런타임을 내린다 —
   * 두 서버가 같은 저장소를 동시에 돌리지 않게
   */
  async heartbeat(): Promise<void> {
    for (const r of [...this.ready]) {
      const beat = await heartbeatLock(r.root, this.opts.lockEnv).catch(() => 'ok' as const);
      if (beat === 'ok') continue;
      this.opts.log?.('harness lock lost to another server — stopping this runtime', { office: r.officeId });
      this.ready = this.ready.filter((x) => x !== r);
      this.map.delete(r.officeId);
      await r.stop().catch(() => undefined);
      const held = await readLock(r.root, this.opts.lockEnv).catch(() => null);
      if (held) this.markLocked(r.officeId, r.runtimeState().prefix, held);
    }
  }

  /**
   * 도는 런타임의 `.oma/`가 커밋됐다 (M8): 저장소가 보낸 지시를 자동으로 보내지 않게 바로 내린다 (잠금도 놓는다).
   * 다음 점검은 runtimeInfo의 oma.committed(409)로 다시 띄우지 않는다
   */
  async checkCommitted(): Promise<void> {
    if (!this.opts.committed) return;
    for (const r of [...this.ready]) {
      if (!(await this.opts.committed(r.root).catch(() => false))) continue;
      this.opts.log?.('harness .oma is committed — stopping this runtime', { office: r.officeId });
      this.ready = this.ready.filter((x) => x !== r);
      this.map.delete(r.officeId);
      await r.stop().catch(() => undefined);
      await releaseLock(r.root, this.opts.lockEnv).catch(() => false);
      this.opts.onState?.({ officeId: r.officeId, state: 'stopped', prefix: r.runtimeState().prefix, planner: this.opts.planner.id });
    }
  }

  /**
   * 다른 SaturnLoft 서버가 이 오피스의 잠금을 (살아서) 잡고 있으면 그 잠금 (M4: 잡지 않은 쪽은 pane을 띄우거나 `.oma/`를 바꾸지 않는다).
   * 잠금이 없거나·내 것이거나·멈췄으면 undefined
   */
  async heldElsewhere(officeId: string): Promise<HarnessLock | undefined> {
    let root = this.opts.offices().find((o) => o.id === officeId)?.path;
    if (!root) {
      const info = await this.opts.info(officeId).catch(() => undefined);
      root = info && !isOmaError(info) ? info.root : undefined;
    }
    if (!root) return undefined;
    const lock = await readLock(root, this.opts.lockEnv).catch(() => null);
    if (!lock || lock.stale || (await isMine(lock, this.opts.lockEnv))) return undefined;
    const { stale: _s, ...held } = lock;
    return held;
  }

  /** 띄워 둔 런타임 (동기, 없으면 undefined) */
  running(officeId: string): HarnessRuntime | undefined {
    return this.ready.find((r) => r.officeId === officeId);
  }

  /** 시작할 때 죽은 pid의 잠금을 회수했나 */
  reclaimedLock(officeId: string): { at: number } | undefined {
    return this.reclaimedLocks.get(officeId);
  }

  /** 런타임을 내렸다가 다시 띄운다 (접두사 변경 등 config를 새로 읽어야 할 때). 잠금은 그대로 유지 */
  async restart(officeId: string): Promise<HarnessRuntime | OmaError> {
    const have = this.map.get(officeId);
    if (have) {
      this.map.delete(officeId);
      const r = await have;
      if (!isOmaError(r)) {
        this.ready = this.ready.filter((x) => x !== r);
        await r.stop();
      }
    }
    return this.get(officeId);
  }

  /** 잠금을 못 잡은 오피스: 상태 locked로 알린다 (잡은 서버가 바뀌었을 때만 다시) */
  private markLocked(officeId: string, prefix: string, heldBy: HarnessLock): void {
    const prev = this.locked.get(officeId)?.lockedBy;
    if (prev && prev.pid === heldBy.pid && prev.host === heldBy.host) return;
    const s: HarnessRuntimeState = { officeId, state: 'locked', prefix, planner: this.opts.planner.id, lockedBy: heldBy };
    this.locked.set(officeId, s);
    this.opts.log?.('harness office locked by another server', { office: officeId, pid: heldBy.pid, host: heldBy.host });
    this.opts.onState?.({ ...s });
  }

  /** 이미 띄운 런타임의 상태 (예산·리밋, 동기). 잠겨 있으면 locked 상태 */
  peek(officeId: string): HarnessRuntimeState | undefined {
    return this.ready.find((r) => r.officeId === officeId)?.runtimeState() ?? this.locked.get(officeId);
  }

  /** WS 스냅샷용 (동기: 이미 띄운 것 + 잠겨서 못 띄운 것) */
  snapshot(): { tasks: Task[]; runtimes: HarnessRuntimeState[] } {
    return { tasks: this.ready.flatMap((r) => r.tasks()).map((t) => redactDeep(t)), runtimes: [...this.ready.map((r) => r.runtimeState()), ...[...this.locked.values()].map((s) => ({ ...s }))] };
  }

  async tasks(officeId: string): Promise<OfficeTasks | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : redactDeep(r.snapshot());
  }

  async plan(officeId: string, goal: string): Promise<{ planner: string; tasks: Task[] } | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    try {
      return { planner: this.opts.planner.id, tasks: redactDeep(await r.plan(goal)) };
    } catch (err) {
      this.opts.log?.('harness.plan failed', { err: String(err), harness: this.opts.planner.id });
      return omaError(500, msg('harness.planFailed'));
    }
  }

  async patch(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.patch(taskId, body);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async approveGoal(officeId: string, goalId: string): Promise<HarnessGoal | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    return r.approveGoal(goalId);
  }

  async setCriterion(officeId: string, goalId: string, criterionId: string, passes: unknown): Promise<AcceptanceList | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    return r.setCriterion(goalId, criterionId, passes);
  }

  async contractDecision(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.contractDecision(taskId, body);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async protectedDecision(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.protectedDecision(taskId, body);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async restartBranch(officeId: string, taskId: string): Promise<Task | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const t = await r.restartBranch(taskId);
    return isOmaError(t) ? t : redactDeep(t);
  }

  async protectedDiff(officeId: string, taskId: string): Promise<{ files: string[]; diff: string } | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    const d = await r.protectedDiff(taskId);
    return isOmaError(d) ? d : redactDeep(d);
  }

  async setPaused(officeId: string, paused: boolean): Promise<HarnessRuntimeState | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    return paused ? r.pause() : r.resume();
  }

  async gates(officeId: string): Promise<Gate[] | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.gates();
  }

  /** create: push·pr 게이트 만들기 / approve / reject */
  async gateAction(officeId: string, action: 'create' | 'approve' | 'reject', gateId: string | undefined, body: unknown): Promise<Gate | OmaError> {
    const r = await this.get(officeId);
    if (isOmaError(r)) return r;
    if (action === 'create') return r.createGate((body as { kind?: unknown } | undefined)?.kind);
    if (!gateId) return { error: 'unknown gate', status: 404 };
    return action === 'approve' ? r.approveGate(gateId, body) : r.rejectGate(gateId, body);
  }

  async integration(officeId: string): Promise<IntegrationPreview | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.integrationPreview();
  }

  async discardIntegration(officeId: string, body: unknown): Promise<IntegrationPreview | OmaError> {
    const r = await this.get(officeId);
    return isOmaError(r) ? r : r.discardIntegration(body);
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
        return { path: n, text: redactSecrets(await readRegularText(join(r.root, n), OMA_STATE_MAX)) };
      } catch {
        return undefined;
      }
    };
    const [instruction, result, detail] = await Promise.all([read(task.instructionPath), read(task.resultPath), read(task.resultPath && detailPathOf(task.resultPath))]);
    if (instruction) out.instruction = instruction;
    if (result) out.result = result;
    if (detail) out.detail = detail;
    return out;
  }
}
