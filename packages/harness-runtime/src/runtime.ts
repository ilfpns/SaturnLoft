import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { joinDot, koText, msg, textOf, type Msg, type MsgParam, type SrvCode } from '@oma/shared';
import type { Gate, GateDetail, GateKind, HarnessBudget, HarnessConfig, HarnessRuntimeState, IntegrationCarried, IntegrationPreview, OfficeTasks, RoleDef, RoleKind, SummaryLang, Task, TaskAttention, TaskPatch } from '@oma/shared';
import { assign, canRunAlongside, candidates, clearDecision, contextRatio, isRoleAgent, type Candidate, type Harness, type HarnessContext, type HerdrPane } from '@oma/harness-core';
import { budgetState, officeCostToday } from './budget.ts';
import type { HerdrDispatcher } from './dispatcher.ts';
import { instructionRel, maxInstructionN, renderInstruction, resultRel, TASKS_DIR } from './instruction.ts';
import { HerdrRunner, pickRunner, UnavailableRunner, type AutoStartPort, type RunnerChoice, type Runners } from './runner.ts';
import { detectLimitText, RateLimits } from './rateLimit.ts';
import { decideRetry, failureNote } from './retry.ts';
import { lastEventTs, stallState } from './stall.ts';
import { emptyState, loadState, saveState, type RuntimeState } from './store.ts';
import { midTurn, turnState, elapsedMsg } from './turn.ts';
import { TaskFileWatcher, type ResultFile } from './watcher.ts';
import { gitErrorText, INTEGRATION_BRANCH, Worktrees, type GitPort } from './worktree.ts';
import { isReviewRole, loadGates, parseBlocking, pruneGates, runTestCommand, saveGates, TEST_TIMEOUT_MIN, type TestRunner } from './gates.ts';
import { OMA_STATE_MAX, readRegularText } from './safeRead.ts';

export type RuntimeError = { error: string; errorMsg?: Msg; status: number };

/** 사람용 오류 (한국어 error + 메시지 코드) */
export const omaErr = (status: number, m: Msg): RuntimeError => ({ error: koText(m), errorMsg: m, status });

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
  /** 역할 설정 오류 (파일·오피스 단위 error만, tick마다 다시 읽는다). 하나라도 있으면 새 배정 중지 */
  roleErrors?: () => Promise<string[]>;
  /** 지금의 `.oma/config.json` (예산·멈춤 기준, tick마다 다시 읽는다). 없으면 예산 없음·기본 멈춤 기준 */
  config?: () => Promise<HarnessConfig | null>;
  /** 사용자 앱 화면 언어 (지시 파일을 쓸 때마다 읽는다 — 요약 값의 언어, dev-70). 없으면 en */
  summaryLang?: () => Promise<SummaryLang>;
  /** herdr가 없으면 undefined → Task는 대기열에 남는다. runners.herdr가 있으면 그것을 쓴다 */
  dispatcher: HerdrDispatcher | undefined;
  /** 러너 (D50). herdr가 없으면 dispatcher·autoStart로 HerdrRunner를 만든다. headless·mcp는 아직 "쓸 수 없음" 자리 */
  runners?: Runners;
  /** 목표 → Task (noop 또는 OMA_HARNESS) */
  planner: Harness;
  ctx: HarnessContext;
  /** 종류별 레이트리밋 쿨다운 (오피스끼리 함께 쓴다) */
  limits?: RateLimits;
  onTask?: (task: Task) => void;
  onState?: (state: HarnessRuntimeState) => void;
  /** agentId에 하네스 Task를 붙이거나(null이면) 뗀다 */
  onAssign?: (agentId: string, a: HarnessAssignment | null) => void;
  /** git (쓰기 화이트리스트). 있고 저장소에 커밋이 있으면 쓰기 Task는 담당별 worktree에서 병렬로 (H4) */
  git?: GitPort;
  /** 테스트 게이트 실행기 (기본: 셸로 testCommand) */
  runTest?: TestRunner;
  /** 게이트 목록이 바뀜 */
  onGates?: (gates: Gate[]) => void;
  /** 충돌 점검(ConflictScanner)이 정한 보류: 배정에서 뺄 담당, 쓰기 Task 보류 사유 */
  holds?: () => ConflictHolds;
  /** 빠진 역할 자동 시작 (D49, dispatcher로 HerdrRunner를 만들 때). 없으면 예전처럼 "역할 담당 없음"만 */
  autoStart?: AutoStartPort;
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

/** 충돌로 인한 배정 보류 (ConflictScanner → 런타임) */
export interface ConflictHolds {
  /** herdr 이름 → 사유 (외부 사용 중, 승인 모드 등) */
  agents: Readonly<Record<string, string | Msg>>;
  /** 있으면 쓰기 역할 Task를 보류 (메인 트리를 다른 하네스가 쓰는 중이고 worktree가 없음) */
  writeTasks?: string | Msg;
}

export const NO_RESULT_MS = 60_000;
export const FALLBACK_LINES = 80;
/** approval-waiting에 붙이는 화면 끝부분 */
export const SCREEN_TAIL_LINES = 20;

/** 사유가 없을 때 알림 기본 문구 (SRV_KO `attn.*`) */
const attentionMsg = (a: TaskAttention): Msg => msg(`attn.${a}` as SrvCode);

/** 대기 중인 Task의 배정 알림 (배정이 되거나 상황이 바뀌면 지운다) */
const WAIT_ATTENTIONS: ReadonlySet<TaskAttention | undefined> = new Set(['no-agent-for-role', 'agent-busy', 'agent-blocked', 'dispatch-failed', 'herdr-missing', 'budget-stop', 'rate-limited', 'role-error', 'conflict-hold', 'runner-unavailable']);

const usd = (n: number) => `$${n.toFixed(2)}`;

/** 병렬 규칙으로 기다리는 Task의 사유 (worktree를 못 쓰는 저장소) */
export const SERIAL_MSG = msg('task.serial');
export const SERIAL_REASON = koText(SERIAL_MSG);

/** deps가 모두 끝났나 (skipped도 끝난 것으로 본다. 리뷰 Task는 대상이 review 단계면 끝난 것으로) */
export function depsSatisfied(task: Task, byId: ReadonlyMap<string, Task>): boolean {
  return task.deps.every((d) => {
    const t = byId.get(d);
    return !t || t.status === 'done' || t.status === 'skipped' || (task.reviewOf === d && t.status === 'running' && t.phase === 'review');
  });
}

/** 담당이 아직 붙잡혀 있는 단계 (리뷰·머지 단계는 담당 없이 진행) */
const holdsAgent = (t: Task) => t.status === 'running' && (!t.phase || t.phase === 'work' || t.phase === 'test');

/** 게이트 요약 한 줄 */
export function gateSummary(d: GateDetail): string {
  return textOf(gateSummaryMsg(d));
}

/** 게이트 요약 (메시지 코드) */
export function gateSummaryMsg(d: GateDetail): Msg {
  const add = d.files.reduce((n, f) => n + f.added, 0);
  const del = d.files.reduce((n, f) => n + f.deleted, 0);
  const parts: MsgParam[] = [msg('gate.summary', { from: d.from, to: d.to, commits: d.commits.length, files: d.files.length, add, del })];
  if (d.tests.length) parts.push(msg('gate.summaryTests', { ok: d.tests.filter((t) => t.ok).length, total: d.tests.length }));
  if (d.reviews.length) parts.push(msg('gate.summaryReviews', { n: d.reviews.reduce((n, r) => n + (r.blocking ?? 0), 0) }));
  return joinDot(parts) as Msg;
}

/** 사유 → Task 필드 (문자열이면 reason만, Msg면 한국어 reason + reasonMsg) */
const reasonOf = (r: string | Msg): Pick<Task, 'reason' | 'reasonMsg'> => (typeof r === 'string' ? { reason: r } : { reason: koText(r), reasonMsg: r });
/** 게이트 요약 필드 */
const summaryOf = (m: Msg): Pick<Gate, 'summary' | 'summaryMsg'> => ({ summary: koText(m), summaryMsg: m });

/** 보류 사유 목록 → 한 사유 */
const heldText = (list: Msg[]): Msg => joinDot(list) as Msg;

/** extra의 사유 (Msg가 있으면 Msg) */
const extraReason = (e: Partial<Task>): string | Msg | undefined => e.reasonMsg ?? e.reason;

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
  /** blocked(승인·질문 대기)에서 풀린 시각 — 승인 대기 시간은 멈춤으로 세지 않는다 (D49) */
  unblockedAt?: number;
}

/**
 * 오피스 하네스 런타임 (H3).
 * - 대기열에서 deps가 끝난 Task → 배정 규칙(D13, assign.ts)으로 담당을 골라 지시 파일을 쓰고 prompt → running.
 *   담당마다 하나. 이미 실행 중인 Task가 있으면 역할이 모두 다르고 write가 없을 때만 함께 돈다 (worktree는 H4).
 * - `.oma/tasks/*-result.md` 마지막 줄 `<역할> done|failed` → done, 또는 failed → 재시도 (같은 담당 1회 → 다른 담당 → 사람, D16).
 * - 담당이 idle이고 트랜스크립트의 턴도 끝났는데(백그라운드 작업 없음) 결과 파일이 그 뒤 noResultMs 동안 없으면
 *   pane 출력을 모아 실패로 본다 (재시도 대상). 턴 진행 중·백그라운드 대기면 기다리고 오래 조용하면 멈춤 경고만.
 * - 역할 설정 오류(error)가 있으면 새 배정을 멈춘다 (role-error).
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
  private roleErrors: string[] = [];
  private stateKey = '';
  private ticking: Promise<void> | undefined;
  private again = false;
  private saving: Promise<void> = Promise.resolve();
  private started = false;
  /** worktree 병렬 (git이 있고 저장소에 커밋이 있을 때) */
  private wt: Worktrees | undefined;
  private gateList: Gate[] = [];
  private gateSaving: Promise<void> = Promise.resolve();
  /** 테스트·머지 단계를 돌리는 Task (메모리) */
  private readonly pipelines = new Set<string>();
  private pipelineRuns = new Set<Promise<void>>();
  /** herdr 러너 (pane 배정·감시). 없으면 herdr 없음 */
  private readonly herdr: HerdrRunner | undefined;
  private readonly runners: Runners;

  constructor(private readonly opts: HarnessRuntimeOptions) {
    this.officeId = opts.officeId;
    this.root = opts.root;
    this.prefix = opts.prefix;
    this.now = opts.now ?? Date.now;
    this.noResultMs = opts.noResultMs ?? NO_RESULT_MS;
    this.limits = opts.limits ?? new RateLimits(this.now);
    this.herdr = opts.runners?.herdr ?? (opts.dispatcher ? new HerdrRunner({ dispatcher: opts.dispatcher, ...(opts.autoStart ? { autoStart: opts.autoStart } : {}) }) : undefined);
    this.runners = {
      ...(this.herdr ? { herdr: this.herdr } : {}),
      headless: opts.runners?.headless ?? new UnavailableRunner('headless'),
      mcp: opts.runners?.mcp ?? new UnavailableRunner('mcp'),
    };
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
    if (this.opts.git) {
      const wt = new Worktrees(this.root, this.opts.git);
      if (await wt.usable()) this.wt = wt;
    }
    this.gateList = await loadGates(this.root);
    await this.noticeCarried();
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
    await Promise.all(this.pipelineRuns);
    await this.saving;
    await this.gateSaving;
  }

  runtimeState(): HarnessRuntimeState {
    const s: HarnessRuntimeState = { officeId: this.officeId, state: this.state.paused ? 'paused' : 'running', prefix: this.prefix, planner: this.opts.planner.id };
    if (!this.herdr) s.herdrMissing = true;
    s.budget = { ...this.budget };
    s.limits = this.limits.active();
    if (this.roleErrors.length) s.roleErrors = [...this.roleErrors];
    if (this.wt) {
      s.worktrees = true;
      s.gatesPending = this.gateList.filter((g) => g.status === 'pending').length;
    }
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

  /** 테스트용: 돌고 있는 게이트 단계(테스트·머지)와 tick이 모두 끝날 때까지 */
  async settle(): Promise<void> {
    for (let i = 0; i < 50 && (this.pipelineRuns.size || this.ticking); i++) {
      await Promise.all([...this.pipelineRuns, this.ticking]);
    }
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
    const goalBatch = planned[0] ? { id: rename.get(planned[0].id)!, goal } : undefined;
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
      if (goalBatch) task.goalBatch = { ...goalBatch };
      return task;
    });
    this.state.tasks.push(...added);
    for (const t of added) this.emit(t);
    await this.persist();
    void this.tick();
    return added;
  }

  async patch(id: string, body: unknown): Promise<Task | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) return { error: 'unknown task', status: 404 };
    if (task.status === 'running') return omaErr(409, msg('edit.running'));
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return { error: 'body must be an object', status: 400 };
    const b = body as Record<keyof TaskPatch, unknown>;
    // 끝난 Task는 다시 대기열에 넣을 때만 (그때 함께 고칠 수 있다)
    if ((task.status === 'done' || task.status === 'skipped') && b.status !== 'queued')
      return omaErr(409, msg(task.status === 'done' ? 'edit.done' : 'edit.skipped'));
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
        return omaErr(400, msg('edit.badAssignee', { a: `${this.prefix}-${next.role ?? '<role>'}`, b: `${this.prefix}-${next.role ?? '<role>'}-<n>` }));
      else next.pin = b.assigneeName;
    } else if (next.pin && next.role !== task.role && (!next.role || !isRoleAgent(next.pin, this.prefix, next.role, roleNames))) {
      delete next.pin; // 역할이 바뀌어 고정이 맞지 않음
    }
    if (b.otherAgent !== undefined && typeof b.otherAgent !== 'boolean') return { error: 'otherAgent must be a boolean', status: 400 };
    if (b.status !== undefined) {
      if (b.status === 'queued') {
        next.status = 'queued';
        for (const k of ['attention', 'reason', 'reasonMsg', 'fallbackOutput', 'endedAt', 'screenTail', 'failedOn', 'avoid'] as const) delete next[k];
        if (b.otherAgent === true) {
          const avoid = [...new Set([...(task.failedOn ?? []), ...(task.avoid ?? []), ...(task.assigneeName ? [task.assigneeName] : [])])];
          if (avoid.length) next.avoid = avoid;
        }
      } else if (b.status === 'skipped') {
        next.status = 'skipped';
        delete next.attention;
        Object.assign(next, reasonOf(msg('task.skippedByUser')));
        next.endedAt = this.now();
      } else return { error: "status must be 'queued' | 'skipped'", status: 400 };
    }
    // 역할·담당이 바뀌면 예전 담당 알림은 의미가 없다
    if ((next.role !== task.role || next.pin !== task.pin) && WAIT_ATTENTIONS.has(next.attention)) delete next.attention;
    Object.assign(task, next);
    for (const k of Object.keys(task) as (keyof Task)[]) if (!(k in next)) delete task[k];
    this.emit(task);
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
    if (this.opts.roleErrors) {
      try {
        this.roleErrors = await this.opts.roleErrors();
      } catch {
        // 읽지 못하면 지난 값 유지
      }
    }
    const today = officeCostToday(this.opts.ctx.agents(), this.officeId, this.now());
    this.budget = budgetState(today, this.config?.dailyBudgetUsd ?? null);
    const s = this.runtimeState();
    const key = JSON.stringify([s.budget?.state, s.budget?.todayUsd.toFixed(2), s.budget?.limitUsd, s.limits?.map((l) => [l.kind, l.until]), s.roleErrors]);
    if (key !== this.stateKey) {
      const first = this.stateKey === '';
      this.stateKey = key;
      if (!first) this.opts.onState?.(s);
    }
  }

  private async step(): Promise<void> {
    await this.refresh();
    const d = this.herdr;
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
    if (this.wt) {
      for (const t of running) {
        if (t.phase === 'test' || t.phase === 'merge') this.startPipeline(t);
        else if (t.phase === 'review') await this.driveReview(t);
      }
    }
    if (panes) await this.clearPending(panes);
    if (this.state.paused) return;
    await this.dispatchReady(panes);
  }

  private update(task: Task, patch: Partial<Task>, remove: (keyof Task)[] = []): boolean {
    // reasonMsg는 reason을 따라간다: 문자열 사유로 바꾸거나 사유를 지우면 예전 코드도 지운다
    if (('reason' in patch && !('reasonMsg' in patch)) || remove.includes('reason')) remove = [...remove, 'reasonMsg'];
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
    if (changed) this.emit(task);
    return changed;
  }

  /** 바뀐 Task 알리기 (판 번호를 올린다 — 웹은 더 낮은 판의 응답을 버린다) */
  private emit(task: Task): void {
    task.rev = (task.rev ?? 0) + 1;
    this.opts.onTask?.({ ...task });
  }

  private flag(task: Task, attention: TaskAttention, reason?: string | Msg): boolean {
    return this.update(task, { attention, ...reasonOf(reason ?? attentionMsg(attention)) });
  }

  /** 대기 알림 지우기 (needs-human 등 사람 알림은 그대로) */
  private unflag(task: Task, ...only: TaskAttention[]): boolean {
    if (!task.attention || !WAIT_ATTENTIONS.has(task.attention) || (only.length && !only.includes(task.attention))) return false;
    return this.update(task, {}, ['attention', 'reason']);
  }

  private async dispatchReady(panes: HerdrPane[] | undefined): Promise<void> {
    const all = readyTasks(this.state.tasks);
    if (!all.length) return;
    let changed = false;
    const roles = await this.opts.roles();
    const roleOf = (name: string | undefined) => roles.find((r) => r.name === name);
    // 러너 선택 (D51): herdr로 갈 Task만 아래 배정 규칙으로. 나머지는 고른 러너를 쓸 수 없다고 알린다
    const ready: Task[] = [];
    for (const t of all) {
      const role = roleOf(t.role);
      const choice: RunnerChoice | undefined = role ? pickRunner(this.runners, role) : undefined;
      if (choice ? choice.ok && choice.runner === 'herdr' : !!this.herdr) ready.push(t);
      else changed = this.flagRunner(t, role, choice) || changed;
    }
    if (!ready.length) {
      if (changed) await this.persist();
      return;
    }
    if (this.roleErrors.length) {
      // 역할 파일이 틀린 채로 배정하면 어느 정의를 쓸지 모른다 → 고칠 때까지 (경고는 막지 않는다)
      const why = msg('task.roleErrors', { errors: this.roleErrors.join(' · ').slice(0, 460) });
      for (const t of ready) changed = this.flag(t, 'role-error', why) || changed;
      if (changed) await this.persist();
      return;
    }
    if (this.budget.state === 'stop') {
      const why = msg('task.budgetStop', { today: usd(this.budget.todayUsd), limit: usd(this.budget.limitUsd ?? 0) });
      for (const t of ready) changed = this.flag(t, 'budget-stop', why) || changed;
      if (changed) await this.persist();
      return;
    }
    if (!panes) {
      for (const t of ready) changed = this.flag(t, 'dispatch-failed', msg('task.agentListFailed')) || changed;
      if (changed) await this.persist();
      return;
    }
    const roleNames = roles.map((r) => r.name);
    const running = this.state.tasks.filter(holdsAgent);
    const busy = new Set(running.flatMap((t) => (t.assigneeName ? [t.assigneeName] : [])));
    const runningRoles = running.map((t) => roleOf(t.role));
    const limitedKinds = new Set(this.limits.active().map((l) => l.kind as string));
    const agents = this.opts.ctx.agents();
    // herdr는 idle인데 트랜스크립트는 턴 진행 중 → working으로 본다 (턴 중간에 새 지시를 끼워 넣지 않는다)
    const byId = new Map(agents.map((a) => [a.id, a]));
    const now = this.now();
    const live = panes.map((p) => ((p.status === 'idle' || p.status === 'done') && midTurn(byId.get(p.agentId), now) ? { ...p, status: 'working' as const } : p));
    for (const task of ready) {
      const role = roleOf(task.role);
      if (!role) {
        changed = this.flag(task, 'no-agent-for-role', task.role ? msg('task.roleFileMissing', { role: task.role }) : msg('task.noRole')) || changed;
        continue;
      }
      // worktree가 있으면 담당마다 하나씩 병렬 (D12). 없으면 예전 규칙 (쓰기·같은 역할은 하나씩)
      if (!this.wt && !canRunAlongside(role, runningRoles)) {
        // 다른 Task가 끝나길 기다린다 (예산·리밋 알림은 지금 상황이 아니면 지운다)
        changed = this.unflag(task, 'budget-stop', 'rate-limited', 'role-error') || changed;
        if (!task.attention && !task.reason) changed = this.update(task, reasonOf(SERIAL_MSG)) || changed;
        continue;
      }
      // 충돌 점검이 보류한 것 (외부 사용 중인 담당, 메인 트리 점유 중 쓰기 Task)
      const holds = this.opts.holds?.();
      if (holds?.writeTasks && role.permissions.write) {
        changed = this.flag(task, 'conflict-hold', holds.writeTasks) || changed;
        continue;
      }
      const auto = this.herdr!.autoStarts ? this.herdr! : undefined;
      const found = candidates(live, agents, this.prefix, role, roleNames);
      // 자동으로 띄운 담당은 연결 확인(핸드셰이크)이 끝나야 배정한다
      const all = auto ? found.filter((c) => !auto.pending(c.name)) : found;
      if (auto && found.length && !all.length) {
        const note = auto.pending(found[0]!.name)!;
        changed = this.flag(task, note.attention, note.reason) || changed;
        continue;
      }
      if (auto && !found.length && !limitedKinds.has(role.kind)) {
        // 담당이 아예 없음 → 자동 시작 (꺼져 있으면 undefined → 아래 배정 규칙이 "역할 담당 없음")
        const note = auto.missing(role);
        if (note) {
          changed = this.flag(task, note.attention, note.reason) || changed;
          continue;
        }
      }
      const usable = holds ? all.filter((c) => !holds.agents[c.name]) : all;
      if (all.length && !usable.length) {
        changed = this.flag(task, 'conflict-hold', heldText(all.map((c) => msg('task.held', { name: c.name, reason: holds?.agents[c.name] ?? '' })))) || changed;
        continue;
      }
      const r = assign({ task, role, candidates: usable, busy, limitedKinds, prefix: this.prefix });
      if (!r.ok) {
        if (r.attention === 'needs-human') {
          this.update(task, { status: 'failed', attention: 'needs-human', ...reasonOf(r.reason), endedAt: this.now() });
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

  /**
   * 고른 러너를 쓸 수 없는 Task 알림. herdr(명시 또는 auto의 기본 자리)가 없으면 예전처럼 herdr-missing,
   * 직접 고른 headless·mcp가 아직 없으면 runner-unavailable
   */
  private flagRunner(task: Task, role: RoleDef | undefined, choice: RunnerChoice | undefined): boolean {
    if (!role || !choice || choice.runner === 'herdr' || choice.pref === 'auto') return this.flag(task, 'herdr-missing');
    const a = this.runners[choice.runner]?.availability(role);
    return this.flag(task, 'runner-unavailable', a && !a.ok ? a.reason : msg('task.runnerUnavailable', { runner: choice.runner }));
  }

  /** claude에게 `/clear`를 보내고 idle을 잠깐 기다린다. codex는 아직 없음 (D29) */
  private async clear(agent: Candidate): Promise<void> {
    const d = this.herdr!;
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
    const d = this.herdr!;
    const name = agent.name;
    if (clearFirst || this.pendingClear.has(name)) await this.clear(agent);
    let workdir = this.root;
    let reviewRange: string | undefined;
    const writes = !!this.wt && role.permissions.write && !task.reviewOf;
    if (writes) {
      const p = await this.wt!.prepare(name, task.id);
      if (!p.ok) {
        this.update(task, { status: 'failed', attention: 'needs-human', ...reasonOf(p.reasonMsg ?? p.reason), endedAt: this.now() });
        this.opts.log?.('harness worktree prepare failed', { office: this.officeId, task: task.id, agent: name, reason: p.reason });
        await this.persist();
        return false;
      }
      workdir = p.path;
      this.update(task, { worktree: p.path, branch: p.branch });
      if (task.conflictFiles?.length) {
        // 병합 충돌 뒤 사람이 다시 보냄 → 통합 브랜치를 먼저 머지해 두고 충돌 표시만 고치게 한다
        const m = await this.wt!.mergeIntegrationInto(p.path);
        const note = !m.ok
          ? `Merging ${INTEGRATION_BRANCH} into ${p.branch} failed (${m.reason}). Make the change on top of the current ${INTEGRATION_BRANCH} content.`
          : m.conflicts.length
            ? `The harness started merging ${INTEGRATION_BRANCH} into ${p.branch}. Resolve the conflict markers in: ${m.conflicts.join(', ')}. Do not commit or abort the merge — the harness commits it after you finish.`
            : `The harness merged ${INTEGRATION_BRANCH} into ${p.branch} cleanly. Check that the goal still holds on top of it.`;
        this.update(task, { lastFailure: `${task.lastFailure ? `${task.lastFailure}\n\n` : ''}${note}` });
        this.opts.log?.('harness conflict re-run prepared', { office: this.officeId, task: task.id, conflicts: m.ok ? m.conflicts : undefined, reason: m.ok ? undefined : m.reason });
      }
    } else if (task.reviewOf) {
      const parent = this.state.tasks.find((t) => t.id === task.reviewOf);
      if (parent?.branch) reviewRange = `${INTEGRATION_BRANCH}...${parent.branch}`;
    }
    const tasksDir = join(this.root, TASKS_DIR);
    const n = Math.max(this.state.counters[name] ?? 0, await maxInstructionN(tasksDir, name)) + 1;
    this.state.counters[name] = n;
    const instructionPath = instructionRel(name, n);
    const resultPath = resultRel(name, n);
    await mkdir(tasksDir, { recursive: true });
    const summaryLang = (await this.opts.summaryLang?.().catch(() => undefined)) ?? 'en';
    await writeFile(
      join(this.root, instructionPath),
      renderInstruction({ task, role, agentName: name, workdir, resultPath, previousFailure: task.lastFailure, root: this.root, summaryLang, ...(reviewRange ? { reviewRange } : {}) }),
      { flag: 'wx' },
    );
    const sent = await d.start({ task, role, agent: name, workdir, instructionPath, resultPath });
    if (!sent.ok) {
      this.flag(task, sent.blocked ? 'agent-blocked' : 'dispatch-failed', sent.blocked ? msg('task.agentBlocked', { name }) : msg('task.promptFailed', { message: sent.message.slice(0, 200) }));
      await this.persist();
      return false;
    }
    this.watches.set(task.id, { workingSince: this.now() });
    this.update(
      task,
      { status: 'running', runner: d.id, assignee: agent.agentId, assigneeName: name, attempts: (task.attempts ?? 0) + 1, instructionPath, resultPath, startedAt: this.now(), ...(writes ? { phase: 'work' as const } : {}) },
      ['attention', 'reason', 'summary', 'fallbackOutput', 'endedAt', 'lastFailure', 'screenTail', 'test', 'review', 'conflictFiles', 'mergedAs', 'reviewTask', ...(writes ? [] : (['phase'] as const))],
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
    if (s && this.limits.mark(kind, { until: s.until, reason: `${who}: ${s.reason}`, ...(s.reasonMsg ? { reasonMsg: msg('join.colon', { a: who, b: s.reasonMsg }) } : {}) })) {
      this.opts.log?.('harness rate limit detected', { office: this.officeId, kind, agent: who, until: s.until, reason: s.reason });
    }
  }

  /** running Task 담당 점검: 멈춤·승인 대기·결과 없음 */
  private async watch(task: Task, panes: HerdrPane[] | undefined): Promise<void> {
    const d = this.herdr;
    const name = task.assigneeName;
    if (!d || !name || !d.owns(name) || !panes || this.finishing.has(task.id)) return; // herdr가 잠깐 응답 없음 → 다음 tick
    if (task.phase && task.phase !== 'work') return; // 담당 일은 끝남 (테스트·리뷰·머지는 서버가)
    const w = this.watches.get(task.id) ?? {};
    this.watches.set(task.id, w);
    const pane = panes.find((p) => p.name === name);
    const now = this.now();
    const cfg = this.config?.stall;
    let changed = false;

    if (pane && pane.status === 'working') {
      delete w.idleSince;
      if (w.blockedSince !== undefined) w.unblockedAt = now;
      delete w.blockedSince;
      w.workingSince ??= now;
      const agent = this.opts.ctx.agents().find((a) => a.id === pane.agentId);
      const last = Math.max(task.startedAt ?? 0, w.workingSince, w.unblockedAt ?? 0, lastEventTs(agent) ?? 0);
      if (stallState({ status: 'working', lastActivity: last, blockedSince: undefined, now, cfg }) === 'stalled') {
        changed = this.flag(task, 'stalled', msg('task.stalledWorking', { name, elapsed: elapsedMsg(now - last) }));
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
          const tail = await d.read(name, SCREEN_TAIL_LINES).catch((e: Error) => koText(msg('task.readFailed', { error: e.message.slice(0, 200) })));
          changed = this.update(task, { attention: 'approval-waiting', ...reasonOf(msg('task.approvalWaiting', { name, elapsed: elapsedMsg(now - w.blockedSince) })), screenTail: tail.split('\n').slice(-SCREEN_TAIL_LINES).join('\n') });
        }
      } else if (task.attention !== 'agent-blocked') changed = this.flag(task, 'agent-blocked', msg('task.agentBlocked', { name }));
      if (changed) await this.persist();
      return;
    }
    if (w.blockedSince !== undefined) w.unblockedAt = now;
    delete w.blockedSince;

    // herdr는 idle이어도 트랜스크립트로 보면 아직 일하는 중일 수 있다 (백그라운드 작업 완료 알림 대기, 턴 진행 중).
    // 그동안은 결과 없음으로 보지 않고 기다린다 — 너무 오래 조용하면 멈춤 경고만 (H3 멈춤 기준)
    const agent = pane ? this.opts.ctx.agents().find((a) => a.id === pane.agentId) : undefined;
    const turn = turnState(agent);
    if (turn.kind === 'background' || turn.kind === 'in-turn') {
      delete w.idleSince;
      const last = Math.max(task.startedAt ?? 0, w.unblockedAt ?? 0, lastEventTs(agent) ?? 0);
            if (stallState({ status: 'working', lastActivity: last, blockedSince: undefined, now, cfg }) === 'stalled') {
        changed = this.flag(task, 'stalled', turn.kind === 'background' ? msg('task.stalledIdleBackground', { name, elapsed: elapsedMsg(now - last), n: turn.ids.length }) : msg('task.stalledIdleTurn', { name, elapsed: elapsedMsg(now - last) }));
      } else if (task.attention === 'stalled' || task.attention === 'agent-blocked' || task.attention === 'approval-waiting') {
        changed = this.update(task, {}, ['attention', 'reason', 'screenTail']);
      }
      if (changed) await this.persist();
      return;
    }
    if (task.attention === 'agent-blocked' || task.attention === 'approval-waiting' || task.attention === 'stalled') {
      if (this.update(task, {}, ['attention', 'reason', 'screenTail'])) await this.persist();
    }

    // idle·done·사라짐 + 턴 끝: 결과 파일을 기다린다 (턴이 끝난 시각부터 noResultMs)
    if (w.idleSince === undefined) {
      w.idleSince = now;
      return;
    }
    const since = turn.kind === 'ended' ? Math.max(w.idleSince, turn.at) : w.idleSince;
    if (now - since < this.noResultMs) return;
    if (task.resultPath && (await this.watcher.check(task.resultPath))) return;
    if (task.status !== 'running' || this.finishing.has(task.id)) return;
    this.finishing.add(task.id);
    let out = '';
    try {
      out = pane ? await d.read(name, FALLBACK_LINES) : koText(msg('task.agentGone'));
    } catch (e) {
      out = koText(msg('task.readFailed', { error: (e as Error).message.slice(0, 200) }));
    }
    this.noteLimit(out, this.kindOf(pane, task), name);
    const lines = out.split('\n');
    try {
      await this.finish(task, 'failed', { attention: 'no-result-file', reason: 'no result file', reasonMsg: msg('task.noResultFile'), fallbackOutput: lines.slice(-FALLBACK_LINES).join('\n') }, panes);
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
    if (!panes && this.herdr) panes = await this.herdr.list().catch(() => undefined);

    if (outcome === 'done' && task.phase === 'work' && this.wt && task.worktree && task.branch) {
      // 쓰기 Task: 담당 일은 끝 → 테스트 게이트 (D17). 상태는 running, 단계만 바뀐다
      this.update(task, { phase: 'test', ...extra }, ['attention', 'screenTail', ...(extra.reason ? [] : (['reason'] as const))]);
      if (role && name) this.contextPolicy(task, role, name, panes);
      this.startPipeline(task);
      return;
    }
    if (outcome === 'done') {
      const remove: (keyof Task)[] = ['attention', 'failedOn', 'avoid', 'lastFailure', 'screenTail'];
      if (!extra.reason) remove.push('reason');
      this.update(task, { status: 'done', endedAt: this.now(), ...extra }, remove);
      if (role && name) this.contextPolicy(task, role, name, panes);
      return;
    }

    const reasonM = extraReason(extra) ?? 'failed';
    // 에이전트에게 보내는 이전 실패 줄은 영어 원문(reason)을 먼저 — 화면은 reasonMsg로 번역 (qa-10 P2-15)
    const reason = extra.reason ?? textOf(reasonM);
    const failedOn = [...(task.failedOn ?? []), ...(name ? [name] : [])];
    const roleAgents = role && panes ? panes.flatMap((p) => (p.name && isRoleAgent(p.name, this.prefix, role.name, roles.map((r) => r.name)) ? [p.name] : [])) : [];
    const decision = name ? decideRetry(failedOn, roleAgents, task.pin) : { action: 'needs-human' as const };
    const output = extra.summary ?? extra.fallbackOutput;
    if (decision.action === 'needs-human') {
      this.update(task, { ...extra, status: 'failed', endedAt: this.now(), failedOn, attention: 'needs-human', ...reasonOf(msg('task.needsHuman', { reason: reasonM, n: failedOn.length })) }, ['avoid', 'screenTail']);
      this.opts.log?.('harness needs human', { office: this.officeId, task: task.id, failedOn });
      return;
    }
    const patch: Partial<Task> = { ...extra, status: 'queued', failedOn, lastFailure: failureNote(name!, reason, output), ...reasonOf(msg(decision.action === 'retry-same' ? 'task.retrySame' : 'task.retryOther', { reason: reasonM })) };
    delete patch.attention;
    delete patch.phase;
    if (decision.action === 'retry-other') patch.avoid = decision.avoid;
    this.update(task, patch, ['attention', 'endedAt', 'screenTail', 'phase', ...(decision.action === 'retry-same' ? (['avoid'] as const) : [])]);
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
    if (task.role && r.role !== task.role) Object.assign(extra, reasonOf(msg('task.roleMismatch', { got: r.role, want: task.role })));
    else if (r.outcome === 'failed') extra.reason = `${r.role} failed`;
    if (task.reviewOf && r.outcome === 'done' && !extra.reason) {
      // D31: 판정 줄은 결과 파일 전체에서 찾는다
      const text = await readRegularText(join(this.root, r.path), OMA_STATE_MAX).catch(() => r.summary);
      extra.review = { blocking: parseBlocking(text), taskId: task.reviewOf };
    }
    try {
      await this.finish(task, r.outcome, extra);
    } finally {
      this.finishing.delete(task.id);
    }
    this.opts.log?.('harness result', { office: this.officeId, task: task.id, outcome: r.outcome });
    await this.persist();
    void this.tick();
  }

  // ─── 게이트 (H4: 테스트 → 리뷰 → oma/integration 머지 → 사람 승인) ─────────

  /** 테스트·머지 단계를 백그라운드로 (Task마다 하나) */
  private startPipeline(task: Task): void {
    if (!this.wt || this.pipelines.has(task.id) || !this.started) return;
    this.pipelines.add(task.id);
    const run = this.pipeline(task)
      .catch((err: unknown) => {
        this.opts.log?.('harness gate pipeline failed', { office: this.officeId, task: task.id, err: String(err) });
        if (task.status === 'running') this.update(task, { status: 'failed', attention: 'gate-failed', ...reasonOf(msg('task.gateError', { error: String(err).slice(0, 200) })), endedAt: this.now() });
      })
      .finally(() => {
        this.pipelines.delete(task.id);
        this.pipelineRuns.delete(run);
        void this.persist();
        void this.tick();
      });
    this.pipelineRuns.add(run);
  }

  private async pipeline(task: Task): Promise<void> {
    const wt = this.wt!;
    const branch = task.branch;
    if (!branch || !task.worktree) {
      this.update(task, { status: 'failed', attention: 'gate-failed', ...reasonOf(msg('task.noWorktree')), endedAt: this.now() });
      return;
    }
    if (task.phase === 'test') {
      try {
        const committed = await wt.commitAll(task.worktree, `oma: ${task.title}`);
        if (committed) this.opts.log?.('harness committed leftover changes', { office: this.officeId, task: task.id, branch });
      } catch (e) {
        this.update(task, { status: 'failed', attention: 'gate-failed', ...reasonOf(msg('task.commitFailed', { error: gitErrorText(e) })), endedAt: this.now() });
        return;
      }
      if ((await wt.ahead(INTEGRATION_BRANCH, branch)) === 0) {
        this.update(task, { status: 'done', endedAt: this.now(), ...reasonOf(msg('task.noChanges', { branch, integration: INTEGRATION_BRANCH })) }, ['phase', 'attention']);
        return;
      }
      const cfg = this.config;
      const timeoutMs = (cfg?.testTimeoutMin ?? TEST_TIMEOUT_MIN) * 60_000;
      const result = await (this.opts.runTest ?? runTestCommand)(cfg?.testCommand ?? '', task.worktree, timeoutMs);
      if (task.status !== 'running' || task.phase !== 'test') return; // 사이에 사람이 바꿈
      this.update(task, { test: result });
      this.opts.log?.('harness test gate', { office: this.officeId, task: task.id, ok: result.ok, code: result.code, ms: result.ms });
      if (!result.ok) {
        // 실패 사유(출력 끝)를 붙여 재시도 체인으로 (D16)
        const why = result.timedOut ? msg('task.testTimeout') : msg('task.testFailed', { code: result.code ?? '?' });
        await this.finish(task, 'failed', { ...reasonOf(why), fallbackOutput: result.tail });
        return;
      }
      // 리뷰 전에 통합 브랜치와 충돌하는지 본다 (리뷰가 충돌을 Blocking으로 돌려보내 재시도만 쓰지 않게)
      const pre = await wt.conflicts(INTEGRATION_BRANCH, branch);
      if (pre?.length) {
        this.markConflict(task, branch, pre);
        return;
      }
      const roles = await this.opts.roles();
      const reviewer = roles.find((r) => isReviewRole(r.name) && !r.orchestrator);
      if (reviewer) {
        this.createReview(task, reviewer);
        return;
      }
      this.update(task, { phase: 'merge' });
      await this.persist();
    }
    if (task.phase === 'merge') await this.merge(task, branch);
  }

  /** 리뷰 Task `review-<id>`를 대기열에 (대상은 review 단계에서 기다린다) */
  private createReview(task: Task, reviewer: RoleDef): Task {
    const ids = new Set(this.state.tasks.map((t) => t.id));
    let id = `review-${task.id}`;
    for (let n = 2; ids.has(id); n++) id = `review-${task.id}-${n}`;
    const review: Task = {
      id,
      title: `리뷰: ${task.title}`,
      deps: [task.id],
      office: this.officeId,
      status: 'queued',
      attempts: 0,
      createdAt: this.now(),
      role: reviewer.name,
      reviewOf: task.id,
      goal: `Review the change of task ${task.id} ("${task.title}") on branch ${task.branch}. Report problems; do not edit code.`,
      doneCriteria: 'The result has exactly one verdict line: `Blocking: none` or `Blocking: <n>`.',
    };
    if (task.branch) review.branch = task.branch;
    if (task.feature) review.feature = task.feature;
    this.state.tasks.push(review);
    this.emit(review);
    this.update(task, { phase: 'review', reviewTask: id });
    this.opts.log?.('harness review queued', { office: this.officeId, task: task.id, review: id, role: reviewer.name });
    return review;
  }

  /** review 단계: 리뷰 Task 결과에 따라 머지·재작업·사람 (D31) */
  private async driveReview(task: Task): Promise<void> {
    const rt = task.reviewTask ? this.state.tasks.find((t) => t.id === task.reviewTask) : undefined;
    if (!rt) {
      const roles = await this.opts.roles();
      const reviewer = roles.find((r) => isReviewRole(r.name) && !r.orchestrator);
      if (reviewer) this.createReview(task, reviewer);
      else this.update(task, { phase: 'merge' }); // 리뷰 역할이 없어짐
      await this.persist();
      return;
    }
    if (rt.status === 'skipped') {
      // 사람이 리뷰를 건너뜀 → 머지
      this.update(task, { phase: 'merge' });
    } else if (rt.status === 'done') {
      const blocking = rt.review?.blocking ?? null;
      this.update(task, { review: { blocking, taskId: rt.id } });
      // 리뷰하는 동안 다른 Task가 통합됐을 수 있다 → 충돌이면 판정보다 먼저 사람에게 (재작업으로는 못 푼다)
      const conflicts = task.branch ? await this.wt!.conflicts(INTEGRATION_BRANCH, task.branch) : undefined;
      if (conflicts?.length) this.markConflict(task, task.branch!, conflicts);
      else if (blocking === 0) this.update(task, { phase: 'merge' });
      else if (blocking === null) {
        this.update(task, { status: 'failed', attention: 'gate-failed', ...reasonOf(msg('task.reviewNoVerdict', { id: rt.id })), endedAt: this.now() });
      } else {
        // 막는 문제가 있음 → 리뷰 내용을 붙여 작업자에게 다시 (재시도 체인)
        await this.finish(task, 'failed', { ...reasonOf(msg('task.reviewBlocking', { n: blocking, id: rt.id })), ...(rt.summary ? { fallbackOutput: rt.summary } : {}) });
      }
    } else if (rt.status === 'failed' && rt.attention === 'needs-human') {
      this.update(task, { status: 'failed', attention: 'gate-failed', ...reasonOf(msg('task.reviewFailed', { id: rt.id })), endedAt: this.now() });
    } else return;
    await this.persist();
    if (task.status === 'running' && task.phase === 'merge') this.startPipeline(task);
  }

  private async merge(task: Task, branch: string): Promise<void> {
    const r = await this.wt!.mergeToIntegration(branch, `oma: merge ${branch} — ${task.title}`);
    if (r.ok) {
      this.update(task, { status: 'done', mergedAs: r.commit, endedAt: this.now() }, ['phase', 'attention', 'reason', 'failedOn', 'avoid', 'lastFailure']);
      this.opts.log?.('harness merged to integration', { office: this.officeId, task: task.id, branch, commit: r.commit });
      await this.persist();
      await this.refreshMainGate(task.id);
      return;
    }
    if (r.conflict) {
      this.markConflict(task, branch, r.files);
      return;
    }
    this.update(task, { status: 'failed', attention: 'gate-failed', ...reasonOf(r.reasonMsg ?? r.reason), endedAt: this.now() });
  }

  /** 병합 충돌 → 사람 (U8). 다시 보내면 통합 브랜치를 먼저 머지해 둔다 (dispatch) */
  private markConflict(task: Task, branch: string, files: string[]): void {
    this.update(
      task,
      {
        status: 'failed',
        attention: 'merge-conflict',
        ...reasonOf(msg('task.mergeConflict', { integration: INTEGRATION_BRANCH, files: files.join(', ') })),
        conflictFiles: files,
        endedAt: this.now(),
        lastFailure: `Merging ${branch} into ${INTEGRATION_BRANCH} conflicted in: ${files.join(', ')}.`,
      },
      ['phase'],
    );
    this.opts.log?.('harness merge conflict', { office: this.officeId, task: task.id, files });
  }

  /**
   * qa-23 M5: 시작할 때 `oma/integration`에 이미 커밋이 있는데 기다리는 merge-main 게이트가 없다 → 승인받지 않은 작업
   * (지난 하네스가 남긴 것, 또는 거절된 게이트의 작업). 다음 게이트에 "함께 들어가요"로 알리고 "통합 비우기"를 권한다
   */
  private async noticeCarried(): Promise<void> {
    const wt = this.wt;
    if (!wt || this.state.carried || this.gateList.some((g) => g.kind === 'merge-main' && g.status === 'pending')) return;
    try {
      if (!(await wt.branchExists(INTEGRATION_BRANCH))) return;
      const n = await wt.ahead(await wt.defaultBranch(), INTEGRATION_BRANCH);
      if (n === 0) return;
      const gates = this.rejectedSinceApproval();
      this.state.carried = { commits: n, gates, leftover: gates.length === 0 };
      this.opts.log?.('harness integration carries unapproved work', { office: this.officeId, ...this.state.carried });
      await this.persist();
    } catch (e) {
      this.opts.log?.('harness integration check failed', { office: this.officeId, err: gitErrorText(e) });
    }
  }

  /** 마지막 승인 뒤로 거절된 merge-main 게이트 */
  private rejectedSinceApproval(): string[] {
    const merges = this.gateList.filter((g) => g.kind === 'merge-main');
    const lastOk = merges.reduce((at, g) => (g.status === 'approved' ? Math.max(at, g.decidedAt ?? g.createdAt) : at), 0);
    return merges.filter((g) => g.status === 'rejected' && (g.decidedAt ?? g.createdAt) >= lastOk).map((g) => g.id);
  }

  /** "통합 비우기" 미리보기: 무엇이 parked 브랜치로 옮겨지나 (지우지 않는다) */
  async integrationPreview(): Promise<IntegrationPreview | RuntimeError> {
    const wt = this.wt;
    if (!wt) return omaErr(409, msg('gate.noWorktree'));
    try {
      const to = await wt.defaultBranch();
      const has = await wt.branchExists(INTEGRATION_BRANCH);
      const busy = this.state.tasks.filter((t) => t.status === 'running' && t.branch).length;
      return {
        from: INTEGRATION_BRANCH,
        to,
        commits: has ? await wt.commits(to, INTEGRATION_BRANCH) : [],
        files: has ? await wt.files(to, INTEGRATION_BRANCH) : [],
        parkAs: this.parkName(),
        ...(this.state.carried ? { carried: { ...this.state.carried } } : {}),
        busy,
      };
    } catch (e) {
      return { error: gitErrorText(e), status: 500 };
    }
  }

  private parkName(): string {
    const d = new Date(this.now());
    const p = (n: number) => String(n).padStart(2, '0');
    return `oma/parked-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  /**
   * "통합 비우기" (사용자가 미리보기를 보고 확인 — body.confirm === true): 통합 내용을 `oma/parked-…`로 남기고 통합을 기본 브랜치로.
   * 쓰기 Task가 도는 중이면 거절 (그 브랜치들이 지금 통합에서 갈라졌다). 대기 중인 merge-main 게이트는 거절로 닫는다
   */
  async discardIntegration(body: unknown): Promise<IntegrationPreview | RuntimeError> {
    if (!this.wt) return omaErr(409, msg('gate.noWorktree'));
    if ((body as { confirm?: unknown } | undefined)?.confirm !== true) return omaErr(400, msg('integ.confirmRequired'));
    const busy = this.state.tasks.filter((t) => t.status === 'running' && t.branch).length;
    if (busy) return omaErr(409, msg('integ.busy', { n: busy }));
    const parked = this.parkName();
    const r = await this.wt.resetIntegration(parked);
    if (!r.ok) return { error: r.reason, ...(r.reasonMsg ? { errorMsg: r.reasonMsg } : {}), status: 409 };
    const closed = new Set<string>();
    for (const g of this.gateList) {
      if (g.kind !== 'merge-main' || g.status !== 'pending') continue;
      g.status = 'rejected';
      g.decidedAt = this.now();
      Object.assign(g, reasonOf(msg('integ.gateClosed', { branch: r.parked ?? '-' })));
      closed.add(g.id);
    }
    // 승인받지 못한 채 통합에 있던 Task: "done"이지만 main에는 없다 → 어디에 남았는지 적는다
    const ids = new Set([...(this.state.carried?.gates ?? []), ...closed].flatMap((id) => this.gateList.find((g) => g.id === id)?.taskIds ?? []));
    if (r.parked) for (const t of this.state.tasks) if (ids.has(t.id) && t.mergedAs) this.update(t, reasonOf(msg('task.mergeParked', { branch: r.parked })));
    delete this.state.carried;
    this.opts.log?.('harness integration discarded', { office: this.officeId, parked: r.parked, to: r.to, gates: [...closed] });
    await this.saveGateList();
    await this.persist();
    const after = await this.integrationPreview();
    return 'error' in after ? after : { ...after, parkAs: r.parked ?? after.parkAs };
  }

  /** 통합 브랜치에 새 머지가 있으면 merge-main 게이트를 만들거나 (대기 중이면) 갱신 */
  private async refreshMainGate(taskId?: string): Promise<void> {
    const wt = this.wt;
    if (!wt) return;
    let detail: GateDetail;
    try {
      const to = await wt.defaultBranch();
      if ((await wt.ahead(to, INTEGRATION_BRANCH)) === 0) return;
      detail = { from: INTEGRATION_BRANCH, to, commits: await wt.commits(to, INTEGRATION_BRANCH), files: await wt.files(to, INTEGRATION_BRANCH), tests: [], reviews: [], ...(this.state.carried ? { carried: { ...this.state.carried } } : {}) };
    } catch (e) {
      this.opts.log?.('harness gate summary failed', { office: this.officeId, err: gitErrorText(e) });
      return;
    }
    let gate = this.gateList.find((g) => g.kind === 'merge-main' && g.status === 'pending');
    const taskIds = [...new Set([...(gate?.taskIds ?? []), ...(taskId ? [taskId] : [])])];
    for (const id of taskIds) {
      const t = this.state.tasks.find((x) => x.id === id);
      if (t?.test) detail.tests.push({ taskId: id, ok: t.test.ok, command: t.test.command, tail: t.test.tail });
      if (t?.review) detail.reviews.push({ taskId: t.review.taskId, blocking: t.review.blocking });
    }
    if (gate) Object.assign(gate, { taskIds, detail, ...summaryOf(gateSummaryMsg(detail)) });
    else {
      gate = { id: this.gateId('merge-main'), office: this.officeId, kind: 'merge-main', taskIds, ...summaryOf(gateSummaryMsg(detail)), status: 'pending', createdAt: this.now(), detail };
      this.gateList.push(gate);
      this.opts.log?.('harness gate created', { office: this.officeId, gate: gate.id, kind: gate.kind });
    }
    await this.saveGateList();
  }

  private gateId(kind: GateKind): string {
    const ids = new Set(this.gateList.map((g) => g.id));
    let n = this.gateList.length + 1;
    while (ids.has(`${kind}-${n}`)) n++;
    return `${kind}-${n}`;
  }

  private saveGateList(): Promise<void> {
    this.gateList = pruneGates(this.gateList);
    const snap = this.gateList.map((g) => ({ ...g }));
    this.gateSaving = this.gateSaving.then(() => saveGates(this.root, snap)).catch((err: unknown) => this.opts.log?.('harness gates save failed', { err: String(err) }));
    this.opts.onGates?.(this.gates());
    this.opts.onState?.(this.runtimeState());
    return this.gateSaving;
  }

  gates(): Gate[] {
    return this.gateList.map((g) => ({ ...g }));
  }

  /** push·PR 게이트 만들기 (게이트 탭 버튼). 같은 종류가 대기 중이면 그것 */
  async createGate(kind: unknown): Promise<Gate | RuntimeError> {
    if (!this.wt) return omaErr(409, msg('gate.noWorktree'));
    if (kind !== 'push' && kind !== 'pr') return { error: "kind must be 'push' | 'pr'", status: 400 };
    const have = this.gateList.find((g) => g.kind === kind && g.status === 'pending');
    if (have) return { ...have };
    let to = 'main';
    try {
      to = await this.wt.defaultBranch();
    } catch {
      // 기본값
    }
    const gate: Gate = {
      id: this.gateId(kind),
      office: this.officeId,
      kind,
      taskIds: [],
      ...summaryOf(msg(kind === 'push' ? 'gate.pushSummary' : 'gate.prSummary', { to })),
      status: 'pending',
      createdAt: this.now(),
    };
    this.gateList.push(gate);
    await this.saveGateList();
    return { ...gate };
  }

  /**
   * 승인. merge-main: main worktree가 기본 브랜치이고 깨끗할 때만 `oma/integration`을 머지한다 (아니면 사유를 남기고 대기 유지, 409).
   * push·pr: 실제 push/PR은 저장소 안전 조작(미리보기→토큰→확인)으로 이미 했고, 여기서는 기록만 (body.note).
   */
  async approveGate(id: string, body: unknown): Promise<Gate | RuntimeError> {
    const gate = this.gateList.find((g) => g.id === id);
    if (!gate) return { error: 'unknown gate', status: 404 };
    if (gate.status !== 'pending') return omaErr(409, msg(gate.status === 'approved' ? 'gate.alreadyApproved' : 'gate.alreadyRejected'));
    if (gate.kind === 'merge-main') {
      const r = await this.wt!.mergeToMain(`Merge ${INTEGRATION_BRANCH} (oma gate ${gate.id})`);
      if (!r.ok) {
        gate.reason = r.reason;
        if (r.reasonMsg) gate.reasonMsg = r.reasonMsg;
        else delete gate.reasonMsg;
        await this.saveGateList();
        this.opts.log?.('harness gate approve refused', { office: this.officeId, gate: id, reason: r.reason });
        return { error: r.reason, ...(r.reasonMsg ? { errorMsg: r.reasonMsg } : {}), status: 409 };
      }
      this.opts.log?.('harness merged integration to main', { office: this.officeId, gate: id, branch: r.branch, commit: r.commit });
      if (this.state.carried) {
        delete this.state.carried;
        await this.persist();
      }
    }
    const note = typeof (body as { note?: unknown } | undefined)?.note === 'string' ? (body as { note: string }).note.trim().slice(0, 500) : '';
    gate.status = 'approved';
    gate.decidedAt = this.now();
    delete gate.reasonMsg;
    if (note) gate.reason = note;
    else delete gate.reason;
    await this.saveGateList();
    return { ...gate };
  }

  async rejectGate(id: string, body: unknown): Promise<Gate | RuntimeError> {
    const gate = this.gateList.find((g) => g.id === id);
    if (!gate) return { error: 'unknown gate', status: 404 };
    if (gate.status !== 'pending') return omaErr(409, msg('gate.alreadyDecided'));
    const reason = typeof (body as { reason?: unknown } | undefined)?.reason === 'string' ? (body as { reason: string }).reason.trim().slice(0, 1000) : '';
    if (!reason) return omaErr(400, msg('gate.reasonRequired'));
    gate.status = 'rejected';
    gate.decidedAt = this.now();
    gate.reason = reason;
    delete gate.reasonMsg;
    if (gate.kind === 'merge-main' && this.wt) {
      // the rejected work stays in oma/integration until "Discard integration" — the next gate must say so (qa-23 M5)
      const n = await this.wt.ahead(await this.wt.defaultBranch(), INTEGRATION_BRANCH).catch(() => 0);
      const prev: IntegrationCarried | undefined = this.state.carried;
      if (n > 0) this.state.carried = { commits: n, gates: [...new Set([...(prev?.gates ?? []), gate.id])], leftover: prev?.leftover ?? false };
      for (const tid of gate.taskIds) {
        const t = this.state.tasks.find((x) => x.id === tid);
        if (t?.mergedAs) this.update(t, reasonOf(msg('task.mergeRejected', { gate: gate.id })));
      }
      await this.persist();
    }
    await this.saveGateList();
    return { ...gate };
  }

  private persist(): Promise<void> {
    const snap: RuntimeState = { ...this.state, counters: { ...this.state.counters }, tasks: this.tasks() };
    this.saving = this.saving.then(() => saveState(this.root, snap)).catch((err: unknown) => this.opts.log?.('harness state save failed', { err: String(err) }));
    return this.saving;
  }
}
