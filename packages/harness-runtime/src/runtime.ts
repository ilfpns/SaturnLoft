import { randomBytes } from 'node:crypto';
import { access, mkdir, rename, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { dayKey, DAILY_CAPS, DEFAULT_ORCHESTRATION, goalTitle, joinDot, koText, msg, noTestCommand, orchestrationOf, ranTests, textOf, type DailyCaps, type HarnessOrchestration, type AcceptanceList, type EscalationCode, type HarnessGoal, type Msg, type MsgParam, type SrvCode, type TaskGraph } from '@oma/shared';
import type { Gate, GateDetail, GateKind, HarnessBudget, HarnessConfig, HarnessRuntimeState, IntegrationCarried, IntegrationPreview, OfficeTasks, RoleDef, RoleKind, SummaryLang, Task, TaskAttention, TaskPatch, TaskTestResult } from '@oma/shared';
import { assign, canRunAlongside, candidates, catalogRoles, clearDecision, contextRatio, isRoleAgent, foldedMatch, isBroadGlob, isGatedPath, isProtectedPath, issueCodes, issuesText, overlappingGlobs, planOffice, planTaskFields, route, type Candidate, type Harness, type HarnessContext, type HerdrPane, type PlanIssue, type PlanIssueCode } from '@oma/harness-core';
import { budgetState, officeCostToday } from './budget.ts';
import type { HerdrDispatcher } from './dispatcher.ts';
import { codexScreenResult, instructionRel, maxInstructionN, promptText, renderInstruction, resultMark, resultRel, TASKS_DIR } from './instruction.ts';
import { HerdrRunner, pickRunner, UnavailableRunner, type AutoStartPort, type RunnerChoice, type Runners } from './runner.ts';
import { detectLimitText, RateLimits } from './rateLimit.ts';
import { decideRetry, failureNote } from './retry.ts';
import { lastEventTs, stallState } from './stall.ts';
import { emptyState, loadState, saveState, type RuntimeState } from './store.ts';
import { midTurn, turnState, elapsedMsg } from './turn.ts';
import { TaskFileWatcher, type ResultFile } from './watcher.ts';
import { gitErrorText, INTEGRATION_BRANCH, integrationWorktree, Worktrees, type ChangedEntry, type GitPort } from './worktree.ts';
import { isReviewRole, loadGates, parseBlocking, pruneGates, runTestCommand, saveGates, TEST_TIMEOUT_MIN, type TestRunner } from './gates.ts';
import { OMA_STATE_MAX, readRegularText } from './safeRead.ts';
import { noopHarness } from './noop.ts';
import { isCriteriaConflict, LEAD_PLANNER_ID, LEDGER_DIR, ledgerRel, newGoalId, planLines, plannerOutputRel, readPlannerOutput, renderPlannerInstruction, renderTaskLedger, repoMap } from './planning.ts';
import { appendSection, confirmedCriteria, contractVerdict, countRound, emptyProgress, ledgerExcerpt, ledgerText, openItems, passedCount, progressLedger, replaceSection, replanCap, stallReason } from './goalLoop.ts';
import { untrustedBlock } from './instruction.ts';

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
  /** sec-29 S29-3: is `.oma/lock` still this server's? Checked right before a merge into the integration branch (default: yes) */
  stillMine?: () => Promise<boolean>;
  /** the `.oma` orchestration the user declined ([이전 설정 유지], qa-26 M2) */
  orchestrationDeclined?: () => Promise<Partial<HarnessOrchestration> | undefined>;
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
  /**
   * 역할 파일이 앱 밖에서 바뀌었으면 사유 (sec-25 S25-2) → 그 역할에 배정·자동 시작하지 않음 (role-changed).
   * 서버가 승인한 지문(홈 설정)과 디스크 내용을 비교한다
   */
  roleHold?: (role: RoleDef) => Promise<string | Msg | undefined>;
  /**
   * dev2-56 (qa-38 B1): the whole team waits for the user's OK — a team made outside the app whose roles were never approved.
   * Set → no task (plan tasks included) goes to any pane until it clears; each waiting task says why
   */
  teamHold?: () => Promise<Msg | undefined>;
  /**
   * 사용자가 승인한 orchestration (홈 `~/.oh-my-agents`, sec-25 S25-4). 있으면 `.oma/config.json`의 값은 쓰지 않는다
   * (다르면 runtimeState.orchestrationPending). 없으면(테스트·단독 실행) `.oma/config.json` 값
   */
  orchestration?: () => Promise<Partial<HarnessOrchestration> | undefined>;
  /** 하루 상한 (사용자가 올린 값, 없으면 DAILY_CAPS) */
  dailyCaps?: () => Promise<Partial<DailyCaps> | undefined>;
  /** 쓰기 경로 정책을 role-guard 훅에 알림 (dispatch마다, sec-25 S25-1/S25-6) */
  guard?: { write(agentName: string, policy: GuardPolicy): Promise<void>; read?(agentName: string): Promise<GuardPolicy | undefined> };
  /** 에이전트 글을 다음 지시에 넣기 전 비밀 가리기 (서버 redactSecrets) */
  redact?: (text: string) => string;
}

/** role-guard 훅이 읽는 정책 (Edit/Write 경로 판정) */
export interface GuardPolicy {
  role: string;
  /** 읽기 전용 역할 → 모든 Edit/Write 거부 */
  readOnly: boolean;
  /** 작업 경로 (저장소 최상위 또는 worktree) — 경로는 이 기준 상대로 판정 */
  workdir: string;
  /** 저장소 최상위 */
  root: string;
  paths: string[];
  /** 지금 Task의 owns (없으면 []) */
  owns: string[];
  taskId: string;
  /**
   * 이 지시의 출력 파일 (절대 경로, D104): `<root>/.oma/tasks/<agent>--<N>-{result,detail,contract}.md`,
   * 계획 Task면 `-acceptance.json`·`-plan.json`도. 훅이 먼저 본다 — 읽기 전용 역할도 여기에는 Write 가능
   */
  outputs?: string[];
}

/** 지시 하나의 출력 파일 (D104) — 런타임은 이 파일들을 계속 readRegularText + 상한으로 읽는다 (신뢰하지 않음) */
export function taskOutputs(root: string, resultPath: string, planner: boolean): string[] {
  const rels = [resultPath, resultPath.replace(/-result\.md$/, '-detail.md'), resultPath.replace(/-result\.md$/, '-contract.md')];
  if (planner) rels.push(plannerOutputRel(resultPath, 'acceptance'), plannerOutputRel(resultPath, 'plan'));
  return rels.map((r) => join(root, r));
}

/** 충돌로 인한 배정 보류 (ConflictScanner → 런타임) */
export interface ConflictHolds {
  /** herdr 이름 → 사유 (외부 사용 중, 승인 모드 등) */
  agents: Readonly<Record<string, string | Msg>>;
  /** 있으면 쓰기 역할 Task를 보류 (메인 트리를 다른 하네스가 쓰는 중이고 worktree가 없음) */
  writeTasks?: string | Msg;
}

export const NO_RESULT_MS = 60_000;
/** 계획 Task 중 파일을 고치는 Task가 동시에 도는 수 (plan-12 §3.2, D82) — 쓰기 담당 pane이 더 있으면 그만큼 (최대 WRITE_PARALLEL_MAX) */
export const WRITE_PARALLEL = 2;
/** "한 명 더"로 쓰기 담당 pane을 늘려도 한 프로젝트에서 동시에 도는 쓰기 Task는 이만큼까지 (dev2-46) */
export const WRITE_PARALLEL_MAX = 4;

/** 쓰기 동시 수: max(2, 살아 있는 쓰기 담당 pane 수), 최대 4 */
export function writeParallel(writePanes: number): number {
  return Math.min(WRITE_PARALLEL_MAX, Math.max(WRITE_PARALLEL, writePanes));
}

let tmpSeq = 0;
/** 원장 JSON 쓰기: tmp → rename (틱과 끝 상태 검증이 같은 파일을 함께 써도 깨지지 않게) */
async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${++tmpSeq}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, path);
}

const sameOrchestration = (a: Partial<HarnessOrchestration>, b: Partial<HarnessOrchestration>) => {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k as keyof HarnessOrchestration] === b[k as keyof HarnessOrchestration]);
};

/** the user rejected the task's protected change (P2): a decision, not a failure (qa-26 N3) */
const USER_REJECT_CODES: ReadonlySet<string> = new Set(['task.protectedRejected', 'task.protectedReverted', 'task.protectedRevertFailed', 'task.userDenied']);
/**
 * dev2-53 (qa-36 M1): a task the user said no to waits for the user ("try another way" / "drop the task"). Until then its goal
 * waits too: no end-state check (it would count the unpassed criteria as a failed round → replan) and a replan never revives
 * or drops it
 */
export const userHeld = (t: Pick<Task, 'status' | 'reasonMsg'>): boolean => t.status === 'failed' && t.reasonMsg?.code === 'task.userDenied';
/** dev2-57 (qa-39 B1): the test command couldn't run on this computer — a setup problem the user fixes (not the worker, not a replan) */
export const SETUP_CODES: ReadonlySet<string> = new Set(['task.testCantRun', 'task.testCantRunCmd']);
export const setupHeld = (t: Pick<Task, 'status' | 'reasonMsg'>): boolean => t.status === 'failed' && !!t.reasonMsg && SETUP_CODES.has(t.reasonMsg.code);

/** qa-40 m8: each plan-check code in plain words (the raw codes and the English line stay in lastFailure for the planner) */
export const PLAN_ISSUE_MSG = {
  'file-missing': 'plan.issue.file-missing',
  'file-refused': 'plan.issue.file-refused',
  'json': 'plan.issue.json',
  'schema': 'plan.issue.schema',
  'goal-mismatch': 'plan.issue.goal-mismatch',
  'tier-mismatch': 'plan.issue.tier-mismatch',
  'criterion-id-duplicate': 'plan.issue.criterion-id-duplicate',
  'pinned-changed': 'plan.issue.pinned-changed',
  'task-id-duplicate': 'plan.issue.task-id-duplicate',
  'dep-missing': 'plan.issue.dep-missing',
  'dep-cycle': 'plan.issue.dep-cycle',
  'size-l': 'plan.issue.size-l',
  'covers-unknown': 'plan.issue.covers-unknown',
  'criterion-uncovered': 'plan.issue.criterion-uncovered',
  'tier-task-cap': 'plan.issue.tier-task-cap',
  'tier-specialist-cap': 'plan.issue.tier-specialist-cap',
  'role-unknown': 'plan.issue.role-unknown',
  'role-not-declared': 'plan.issue.role-not-declared',
  'owns-missing': 'plan.issue.owns-missing',
  'owns-readonly': 'plan.issue.owns-readonly',
  'owns-overlap': 'plan.issue.owns-overlap',
  'owns-protected': 'plan.issue.owns-protected',
  'owns-protected-gated': 'plan.issue.owns-protected-gated',
  'owns-outside-role': 'plan.issue.owns-outside-role',
  'owns-broad': 'plan.issue.owns-broad',
  'interface-order': 'plan.issue.interface-order',
  'effort-over-size': 'plan.issue.effort-over-size',
} as const satisfies Record<PlanIssueCode, SrvCode>;
/** the first error in plain words, "(그 밖에 N개)" when more kinds failed */
export function planIssuesMsg(issues: readonly PlanIssue[]): Msg {
  const codes = issueCodes(issues) as PlanIssueCode[];
  const what = msg(PLAN_ISSUE_MSG[codes[0] ?? 'schema']);
  return codes.length > 1 ? msg('plan.issueMore', { what, n: codes.length - 1 }) : what;
}
/** the test result's own "couldn't run" sentence */
export const cantRunMsg = (r: Pick<TaskTestResult, 'command'> & { cantRun?: TaskTestResult['cantRun'] }): Msg => (r.cantRun?.tool ? msg('task.testCantRun', { tool: r.cantRun.tool }) : msg('task.testCantRunCmd', { command: r.command.slice(0, 120) }));

/** 목표 이벤트: 계획에서 온 Task 하나가 끝남(성공·실패·재시도) */
interface GoalEvent {
  goalId: string;
  ok: boolean;
  merged: boolean;
  covers: string[];
  attempts: number;
  /** 실패 종류 (지표) */
  kind?: 'test' | 'review' | 'conflict' | 'owns' | 'other';
}
export const FALLBACK_LINES = 80;
/** approval-waiting에 붙이는 화면 끝부분 */
export const SCREEN_TAIL_LINES = 20;

/** 사유가 없을 때 알림 기본 문구 (SRV_KO `attn.*`) */
const attentionMsg = (a: TaskAttention): Msg => msg(`attn.${a}` as SrvCode);

/** 대기 중인 Task의 배정 알림 (배정이 되거나 상황이 바뀌면 지운다) */
const WAIT_ATTENTIONS: ReadonlySet<TaskAttention | undefined> = new Set(['no-agent-for-role', 'agent-busy', 'agent-blocked', 'dispatch-failed', 'herdr-missing', 'budget-stop', 'rate-limited', 'role-error', 'conflict-hold', 'runner-unavailable', 'team-approval']);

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
  // qa-29 N6: a pass with no test command isn't a test that passed
  const ran = ranTests(d.tests);
  if (ran.length) parts.push(msg('gate.summaryTests', { ok: ran.filter((t) => t.ok).length, total: ran.length }));
  else if (noTestCommand(d.tests)) parts.push(msg('gate.summaryNoTests'));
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
  /** 담당 → 지금 role-guard 정책을 쓴 Task (S27-6: 끝나면 좁힌다) */
  private readonly policyTask = new Map<string, string>();
  private config: HarnessConfig | null = null;
  private budget: HarnessBudget = { todayUsd: 0, limitUsd: null, state: 'none' };
  /** the last tick's team hold (dev2-56): a team nobody approved here gets no work */
  private teamHeld = false;
  private roleErrors: string[] = [];
  private stateKey = '';
  private ticking: Promise<void> | undefined;
  private again = false;
  private saving: Promise<void> = Promise.resolve();
  private started = false;
  /** 넘겨준 뒤 (dev-73): 늦게 끝난 단계가 새 보유자의 state.json·gates.json을 덮지 않게 저장하지 않는다 */
  private frozen = false;
  /**
   * 넘겨주기 시작 (sec-29 S29-3): 이 런타임은 더 git에 쓰거나 테스트 명령을 돌리거나 배정하지 않는다.
   * 기다림(10초) 뒤에도 돌던 단계는 다음 git 쓰기 전에 멈추고, 새 보유자가 state.json에서 그 단계를 다시 한다
   */
  private fenced = false;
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
  /** 계획 Task 상태 변화 (update가 모으고 driveGoals가 처리) */
  private goalEvents: GoalEvent[] = [];
  /** 마지막으로 쓴 진행 원장 (같으면 다시 쓰지 않는다) */
  private readonly progressWritten = new Map<string, string>();
  private progressChain: Promise<void> = Promise.resolve();
  /** 끝 상태 검증 중인 목표 */
  private readonly verifying = new Set<string>();
  /** 지금 쓰는 orchestration (refresh마다) */
  private orchestration: HarnessOrchestration = { ...DEFAULT_ORCHESTRATION };
  private orchestrationPending: Partial<HarnessOrchestration> | undefined;
  private dailyCaps: DailyCaps = { ...DAILY_CAPS };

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
    await this.progressChain;
  }

  /**
   * 이어받기로 넘겨준다 (plan-11 §5.2 3): 새 배정·tick 중지 → 진행 중 배정·단계를 최대 `maxWaitMs` 기다림 → state.json·gates 저장 → 이후 저장 안 함.
   * herdr pane은 그대로 일한다 (새 보유자가 결과 파일을 받는다). 프로세스·pane을 끄거나 Task를 취소하지 않는다
   */
  async handOver(maxWaitMs: number): Promise<void> {
    this.fenced = true;
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.watcher.stop();
    let timer: NodeJS.Timeout | undefined;
    const late = await Promise.race([
      Promise.all([this.ticking, ...this.pipelineRuns]).then(() => false),
      new Promise<boolean>((r) => {
        timer = setTimeout(() => r(true), maxWaitMs);
        timer.unref();
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (late) this.opts.log?.('harness hand-over: steps still running after the wait — their results stay with the new holder', { office: this.officeId });
    await this.persist();
    await this.gateSaving;
    await this.progressChain;
    this.frozen = true;
  }

  runtimeState(): HarnessRuntimeState {
    const s: HarnessRuntimeState = { officeId: this.officeId, state: this.state.paused ? 'paused' : 'running', prefix: this.prefix, planner: this.opts.planner.id };
    if (!this.herdr) s.herdrMissing = true;
    s.budget = { ...this.budget };
    s.limits = this.limits.active();
    if (this.roleErrors.length) s.roleErrors = [...this.roleErrors];
    if (this.orchestrationPending) s.orchestrationPending = { ...this.orchestrationPending };
    if (this.teamHeld) s.teamApproval = true;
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
    return { runtime: this.runtimeState(), tasks: this.tasks(), goals: this.goals() };
  }

  /** 계획한 목표 (plan-12) */
  goals(): HarnessGoal[] {
    return this.state.goals.map((g) => ({ ...g }));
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

  /** 목표 → Harness.plan() → 대기열. 리더 planner면 계획 Task 하나 (H7b) */
  /**
   * opts.role (NS1b): 리더 계획이 아닐 때(Task를 바로 넣을 때) 모든 Task를 이 역할에 — 대기열에 넣기 전에 정한다 (dispatch와 경합 없음).
   * 리더 계획이면 무시 (planner가 오피스 역할에서 고른다 — 새 역할도 이미 파일로 있다)
   */
  async plan(goal: string, opts: { origin?: 'chat'; role?: string } = {}): Promise<Task[]> {
    const out = this.opts.planner.id === LEAD_PLANNER_ID ? await this.planWithLead(goal, opts.role) : await this.enqueue(await this.opts.planner.plan(goal, this.opts.ctx), goal, undefined, opts.role);
    if (opts.origin) {
      // Master 대화의 [목표로 보내기] (plan-11 §3): 출처를 남긴다
      for (const t of out) {
        const have = this.state.tasks.find((x) => x.id === t.id);
        if (!have) continue;
        have.origin = opts.origin;
        t.origin = opts.origin;
        this.emit(have);
      }
      await this.persist();
    }
    return out;
  }

  /** Master 대화 (plan-11 D79): orchestrator 역할과 herdr 러너 (없으면 undefined) */
  async chatTarget(): Promise<{ lead: RoleDef | undefined; herdr: HerdrRunner | undefined; prefix: string; planner: string }> {
    const roles = await this.opts.roles().catch(() => [] as RoleDef[]);
    return { lead: roles.find((r) => r.orchestrator), herdr: this.herdr, prefix: this.prefix, planner: this.opts.planner.id };
  }

  /**
   * 리더 계획 (plan-12 §3.1, D56 순서): 살아 있는 orchestrator pane → 오피스의 read-only `planner` 역할 → 나누지 않음(noop, 그렇다고 알림).
   * API/Ollama planner는 아직 없다
   */
  private async planWithLead(goal: string, roleHint?: string): Promise<Task[]> {
    if (!this.orchestration.acceptanceList) return this.enqueue(await noopHarness.plan(goal, this.opts.ctx), goal, msg('task.notSplitOff'), roleHint);
    const planner = await this.plannerRole();
    if (!planner) return this.enqueue(await noopHarness.plan(goal, this.opts.ctx), goal, msg('task.notSplit'), roleHint);
    const ids = new Set(this.state.tasks.map((t) => t.id));
    const goals = new Set(this.state.goals.map((g) => g.goalId));
    let goalId = newGoalId();
    while (goals.has(goalId) || ids.has(`plan-${goalId}`)) goalId = newGoalId();
    const id = `plan-${goalId}`;
    const now = this.now();
    const task: Task = {
      id,
      title: `Plan: ${goalTitle(goal)}`.slice(0, 120),
      deps: [],
      office: this.officeId,
      status: 'queued',
      attempts: 0,
      createdAt: now,
      role: planner.name,
      kind: 'plan',
      planGoalId: goalId,
      goal,
      goalBatch: { id, goal, title: goalTitle(goal) },
    };
    this.state.goals.push({ goalId, goal, title: goalTitle(goal), planTaskId: id, planningTaskId: id, state: 'planning', rev: 0, replans: 0, createdAt: now });
    this.state.tasks.push(task);
    this.emit(task);
    await this.persist();
    void this.tick();
    return [{ ...task }];
  }

  /** 계획을 맡을 역할: 살아 있는 orchestrator pane → 오피스의 read-only planner 역할 */
  private async plannerRole(): Promise<RoleDef | undefined> {
    const roles = await this.opts.roles();
    const names = roles.map((r) => r.name);
    const panes = this.herdr ? await this.herdr.list().catch(() => undefined) : undefined;
    const live = (r: RoleDef) => !!panes && candidates(panes, this.opts.ctx.agents(), this.prefix, r, names).length > 0;
    // D105: 계획 JSON을 쓸 수 있는 Claude만 (Codex 리더 pane은 계획을 맡기지 않는다)
    const lead = roles.find((r) => r.orchestrator && r.kind === 'claude');
    if (lead && live(lead)) return lead;
    return roles.find((r) => r.name === 'planner' && r.kind === 'claude' && !r.permissions.write);
  }

  /** Harness가 돌려준 Task들 → 대기열 (note: 모든 Task에 붙일 사유, 예: 나누지 않았음) */
  private async enqueue(planned: Task[], goal: string, note?: Msg, roleHint?: string): Promise<Task[]> {
    const roles = await this.opts.roles();
    const names = new Set(roles.map((r) => r.name));
    const fallback = defaultRole(roles);
    if (roleHint && names.has(roleHint)) planned = planned.map((t) => ({ ...t, role: roleHint }));
    const ids = new Set(this.state.tasks.map((t) => t.id));
    const rename = new Map<string, string>();
    for (const t of planned) {
      let id = t.id;
      for (let n = 2; ids.has(id); n++) id = `${t.id}-${n}`;
      ids.add(id);
      rename.set(t.id, id);
    }
    const now = this.now();
    const goalBatch = planned[0] ? { id: rename.get(planned[0].id)!, goal, title: goalTitle(goal) } : undefined;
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
      // the noop planner titles its one task with the whole goal text: show its first line, the full text stays in `goal` (qa-28 N1)
      if (task.title === goal && goal.includes('\n')) task.title = goalTitle(goal).slice(0, 120);
      if (goalBatch) task.goalBatch = { ...goalBatch };
      if (note) Object.assign(task, reasonOf(note));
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
    // 계획에서 온 Task를 사람이 고치면 고정 → 재계획이 덮지 않는다 (plan-12 §3.5)
    if (task.planGoalId && !task.kind && (['title', 'goal', 'scope', 'doneCriteria', 'feature', 'role', 'deps'] as const).some((k) => b[k] !== undefined)) next.pinnedByUser = true;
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
    // dev2-54 / dev2-55 (user decision): the user dropping the goal's last open work task (held, queued, pending or failed; the
    // inbox, the denied card or the task panel all land here) stops the goal. The harness's own skips (replan) never come here
    const stops = next.status === 'skipped' && !task.kind && !task.contractOf ? this.lastOpenOf(task) : undefined;
    // dev-94 (qa-42 N1): a direct (unsplit) goal has no planned goal to stop, but dropping its last open task still ends it as
    // stopped by the user (the same marker the views read), like a planned goal
    const stopsDirect = !stops && next.status === 'skipped' && !task.kind && !task.contractOf && !task.reviewOf && this.lastOpenOfBatch(task);
    if (stops || stopsDirect) Object.assign(next, reasonOf(msg('task.goalStopped')));
    Object.assign(task, next);
    for (const k of Object.keys(task) as (keyof Task)[]) if (!(k in next)) delete task[k];
    // the goal is stopped before the task goes out, so whoever hears about the task (Master chat) already sees the stop
    if (stops) this.stopGoal(stops);
    this.emit(task);
    if (stops) await this.writeProgress(stops).catch(() => undefined);
    // a task of a goal the user stopped goes back in the queue → the goal runs again
    const back = next.status === 'queued' ? this.goalOf(task.planGoalId) : undefined;
    if (back?.state === 'stopped') Object.assign(back, { state: 'running', updatedAt: this.now() });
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
    await this.refreshOrchestration();
    if (this.opts.roleErrors) {
      try {
        this.roleErrors = await this.opts.roleErrors();
      } catch {
        // 읽지 못하면 지난 값 유지
      }
    }
    const today = officeCostToday(this.opts.ctx.agents(), this.officeId, this.now());
    this.budget = budgetState(today, this.config?.dailyBudgetUsd ?? null);
    // dev2-56 (qa-38 B1): the team still waits for the user's OK (the web's "team connected" step waits for it too)
    if (this.opts.teamHold) this.teamHeld = !!(await this.opts.teamHold().catch(() => undefined));
    const s = this.runtimeState();
    const key = JSON.stringify([s.budget?.state, s.budget?.todayUsd.toFixed(2), s.budget?.limitUsd, s.limits?.map((l) => [l.kind, l.until]), s.roleErrors, s.orchestrationPending, s.teamApproval]);
    if (key !== this.stateKey) {
      const first = this.stateKey === '';
      this.stateKey = key;
      if (!first) this.opts.onState?.(s);
    }
  }

  /** orchestration: 홈(사용자 승인) 값이 기준, `.oma/config.json`은 다르면 대기 표시만 (S25-4) */
  private async refreshOrchestration(): Promise<void> {
    if (!this.opts.orchestration) {
      this.orchestration = orchestrationOf(this.config);
      this.orchestrationPending = undefined;
    } else {
      try {
        const home = (await this.opts.orchestration()) ?? {};
        this.orchestration = { ...DEFAULT_ORCHESTRATION, ...home };
        const local = this.config?.orchestration ?? {};
        const diff = Object.fromEntries(Object.entries(local).filter(([k, v]) => this.orchestration[k as keyof HarnessOrchestration] !== v)) as Partial<HarnessOrchestration>;
        // [이전 설정 유지] (qa-26 M2): the user declined exactly this local orchestration — don't offer it again until it changes
        const declined = await this.opts.orchestrationDeclined?.().catch(() => undefined);
        const same = !!declined && sameOrchestration(declined, local);
        this.orchestrationPending = Object.keys(diff).length && !same ? diff : undefined;
      } catch {
        // 읽지 못하면 지난 값 유지
      }
    }
    if (this.opts.dailyCaps) this.dailyCaps = { ...DAILY_CAPS, ...((await this.opts.dailyCaps().catch(() => undefined)) ?? {}) };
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
    await this.driveGoals();
    if (this.state.paused) return;
    await this.dispatchReady(panes);
  }

  private update(task: Task, patch: Partial<Task>, remove: (keyof Task)[] = []): boolean {
    // reasonMsg는 reason을 따라간다: 문자열 사유로 바꾸거나 사유를 지우면 예전 코드도 지운다
    if (('reason' in patch && !('reasonMsg' in patch)) || remove.includes('reason')) remove = [...remove, 'reasonMsg'];
    const prev = task.status;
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
    if (changed && task.status !== prev) {
      // 머지 전에 받은 리뷰 확인은 실패·재시도·건너뜀(재계획)이면 버린다
      if (task.reviewConfirm && (task.status === 'failed' || task.status === 'queued' || task.status === 'skipped')) delete task.reviewConfirm;
      this.noteGoalEvent(task, prev, patch);
    }
    if (changed) this.emit(task);
    return changed;
  }

  /** 계획 Task가 끝나거나(done) 실패·재시도로 돌아가면 목표 이벤트 (계약 멈춤·계약 리뷰·계획 Task는 아님) */
  private noteGoalEvent(task: Task, prev: Task['status'], patch: Partial<Task>): void {
    if (!task.planGoalId || task.kind || task.contractOf) return;
    const failed = task.status === 'failed' || (prev === 'running' && task.status === 'queued');
    if (task.status !== 'done' && !failed) return;
    const code = task.reasonMsg?.code;
    // qa-26 N3 (master decision): the user saying no isn't a worker failure — it never counts toward replan or escalation
    if (failed && code && (USER_REJECT_CODES.has(code) || SETUP_CODES.has(code))) return;
    const kind = !failed
      ? undefined
      : task.attention === 'merge-conflict'
        ? 'conflict'
        : task.ownsViolation?.length
          ? 'owns'
          : code === 'task.testFailed' || code === 'task.testTimeout'
            ? 'test'
            : code === 'task.reviewBlocking'
              ? 'review'
              : 'other';
    // attempts after a user rejection (retry) don't count toward "failed 3 times" either
    const attempts = Math.max(0, (task.attempts ?? 0) - (task.userRejects ?? 0));
    this.goalEvents.push({ goalId: task.planGoalId, ok: !failed, merged: !!patch.mergedAs, covers: [...(task.covers ?? [])], attempts, ...(kind ? { kind } : {}) });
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
    const team = this.opts.teamHold ? await this.opts.teamHold().catch(() => undefined) : undefined;
    if (!!team !== this.teamHeld) {
      this.teamHeld = !!team;
      this.opts.onState?.(this.runtimeState());
    }
    if (team) {
      for (const t of ready) if (t.status === 'queued') changed = this.flag(t, 'team-approval', team) || changed;
      if (changed) await this.persist();
      return;
    }
    // the user OK'd the team: its mark goes even if a task now waits for something else
    for (const t of this.state.tasks) if (t.attention === 'team-approval') changed = this.update(t, {}, ['attention', 'reason']) || changed;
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
    // 쓰기 역할의 담당 pane 수 (같은 역할의 `-2`·`-3` 포함) → 쓰기 동시 수
    const writePanes = live.filter((p) => p.name && roles.some((r) => r.permissions.write && isRoleAgent(p.name!, this.prefix, r.name, roleNames))).length;
    for (const task of ready) {
      // 이 tick이 도는 사이(await) 사람이 건너뛰거나 고쳤을 수 있다
      if (task.status !== 'queued') continue;
      const role = roleOf(task.role);
      if (!role) {
        changed = this.flag(task, 'no-agent-for-role', task.role ? msg('task.roleFileMissing', { role: task.role }) : msg('task.noRole')) || changed;
        continue;
      }
      // 역할 파일이 앱 밖에서 바뀜 → 사람이 확인할 때까지 배정·자동 시작 안 함 (sec-25 S25-2)
      const hold = this.opts.roleHold ? await this.opts.roleHold(role) : undefined;
      if (task.status !== 'queued') continue;
      if (hold) {
        changed = this.flag(task, 'role-changed', hold) || changed;
        continue;
      }
      if (task.attention === 'role-changed') changed = this.update(task, {}, ['attention', 'reason']) || changed;
      // worktree가 있으면 담당마다 하나씩 병렬 (D12). 없으면 예전 규칙 (쓰기·같은 역할은 하나씩)
      if (!this.wt && !canRunAlongside(role, runningRoles)) {
        // 다른 Task가 끝나길 기다린다 (예산·리밋 알림은 지금 상황이 아니면 지운다)
        changed = this.unflag(task, 'budget-stop', 'rate-limited', 'role-error') || changed;
        if (!task.attention && !task.reason) changed = this.update(task, reasonOf(SERIAL_MSG)) || changed;
        continue;
      }
      // 계획 쓰기 Task: 동시에 2개까지 (쓰기 담당 pane이 더 있으면 최대 4), owns가 겹치면 기다림 (plan-12 §3.2)
      if (this.wt && role.permissions.write && task.owns?.length && !task.reviewOf) {
        const active = this.state.tasks.filter((t) => t !== task && t.status === 'running' && t.owns?.length && t.worktree);
        const clash = active.find((t) => overlappingGlobs(task.owns!, t.owns!).length);
        // 저장소 전체를 owns로 가진 Task가 있으면 혼자 (S25-6)
        const cap = [task, ...active].some((t) => t.owns?.some(isBroadGlob)) ? 1 : writeParallel(writePanes);
        if (active.length >= cap || clash) {
          // qa-32 N2: it only waits now — an older wait flag (a dispatch that failed when its pane closed) doesn't stay on it
          const stale = task.attention && WAIT_ATTENTIONS.has(task.attention) ? (['attention'] as const) : [];
          changed = this.update(task, reasonOf(clash ? msg('task.ownsBusy', { id: clash.id }) : msg('task.writeCap', { n: cap })), [...stale]) || changed;
          continue;
        }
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
    if (this.fenced) return false;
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
      // qa-29 B2: a failed task's leftovers were kept on their own branch — note it on that task ("nothing was thrown away")
      for (const k of p.kept ?? []) {
        const from = this.state.tasks.find((t) => t.branch === k.from && t.id !== task.id) ?? (task.branch === k.from ? task : undefined);
        if (from) this.update(from, { kept: { branch: k.branch, files: k.files, at: this.now() } });
        this.opts.log?.('harness kept leftover changes', { office: this.officeId, task: from?.id, from: k.from, branch: k.branch, files: k.files });
      }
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
    if (this.opts.guard) {
      // role-guard 훅이 읽는 정책 (쓰기 못 하면 보내지 않는다 — 실패 닫힘). outputs = 이 지시의 결과 파일만 (D104)
      try {
        await this.opts.guard.write(name, { role: role.name, readOnly: !role.permissions.write, workdir, root: this.root, paths: [...role.permissions.paths], owns: [...(task.owns ?? [])], taskId: task.id, outputs: taskOutputs(this.root, resultPath, !!task.kind) });
        this.policyTask.set(name, task.id);
      } catch (e) {
        this.flag(task, 'dispatch-failed', msg('task.promptFailed', { message: `guard policy: ${String(e).slice(0, 160)}` }));
        await this.persist();
        return false;
      }
    }
    await mkdir(tasksDir, { recursive: true });
    const summaryLang = (await this.opts.summaryLang?.().catch(() => undefined)) ?? 'en';
    // S27-3: Codex가 결과 파일을 못 쓸 수 있는 배정에만 화면 결과 nonce (계획 Task는 JSON이라 화면 결과 없음, D105)
    const screenNonce = !task.kind && codexScreenResult(role, workdir !== this.root || !!reviewRange) ? randomBytes(9).toString('hex') : undefined;
    const body = task.kind
      ? await this.plannerInstruction(task, role, name, resultPath, summaryLang)
      : renderInstruction({ ...(await this.plannedExtras(task)), role, agentName: name, workdir, resultPath, previousFailure: task.lastFailure, root: this.root, summaryLang, screenNonce, ...(reviewRange ? { reviewRange } : {}) });
    await writeFile(join(this.root, instructionPath), body, { flag: 'wx' });
    if (this.fenced) return false; // handed over while preparing (S29-3)
    const sent = await d.start({ task, role, agent: name, workdir, instructionPath, resultPath });
    if (!sent.ok) {
      this.flag(task, sent.blocked ? 'agent-blocked' : 'dispatch-failed', sent.blocked ? msg('task.agentBlocked', { name }) : msg('task.promptFailed', { message: sent.message.slice(0, 200) }));
      await this.persist();
      return false;
    }
    this.watches.set(task.id, { workingSince: this.now() });
    this.update(
      task,
      { status: 'running', runner: d.id, assignee: agent.agentId, assigneeName: name, attempts: (task.attempts ?? 0) + 1, instructionPath, resultPath, startedAt: this.now(), ...(writes ? { phase: 'work' as const } : {}), ...(screenNonce ? { screenNonce } : {}) },
      // 전문가 대신 맡았다는 알림은 실행 중에도 남긴다 (사람이 볼 수 있게)
      [...(task.attention === 'specialist-needed' ? [] : (['attention', 'reason'] as const)), ...(screenNonce ? [] : (['screenNonce'] as const)), 'summary', 'fallbackOutput', 'endedAt', 'lastFailure', 'screenTail', 'test', 'review', 'conflictFiles', 'mergedAs', 'reviewTask', 'ownsViolation', 'testedHead', 'gatedHead', ...(writes ? [] : (['phase'] as const))],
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
    // D104 F2: Codex 샌드박스가 결과 파일을 막았으면 화면의 마지막 결과 블록을 서버가 결과 파일로 쓴다 (내용은 그대로 신뢰하지 않음)
    // 지시가 표시를 안내한 배정만 (S27-3: nonce가 있을 때)
    if (pane && task.resultPath && task.screenNonce && (await this.screenResult(task, name))) return;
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
   * Task가 끝나면 그 담당 정책을 읽기 전용·출력 없음으로 (S27-6): 쉬는 담당은 이미 읽힌 결과 파일도 worktree도 고치지 못한다.
   * 정책이 아직 이 Task의 것일 때만 (그 사이 다음 Task를 받았으면 그대로). 실패해도 Task 진행은 막지 않는다
   */
  private async narrowGuard(name: string, task: Task): Promise<void> {
    if (!this.opts.guard) return;
    const mine = this.policyTask.get(name);
    if (mine !== undefined && mine !== task.id) return;
    // S28-5: 재시작 뒤에는 메모리에 주인이 없다 → 디스크 정책의 taskId로 본다
    if (mine === undefined && (await this.opts.guard.read?.(name).catch(() => undefined))?.taskId !== task.id) return;
    this.policyTask.delete(name);
    try {
      await this.opts.guard.write(name, { role: task.role ?? '', readOnly: true, workdir: this.root, root: this.root, paths: [], owns: [], taskId: '', outputs: [] });
    } catch (e) {
      this.opts.log?.('harness guard narrow failed', { office: this.officeId, agent: name, err: String(e) });
    }
  }

  /** Codex 화면 결과 → 결과 파일 (없을 때만, `wx`). 찾아서 처리했으면 true */
  private async screenResult(task: Task, name: string): Promise<boolean> {
    let out: string;
    try {
      out = await this.herdr!.read(name, SCREEN_RESULT_LINES);
    } catch {
      return false;
    }
    const text = resultFromScreen(out, task.role ?? '', task.screenNonce ?? '', task.instructionPath ? promptText(task.instructionPath) : '');
    if (!text) return false;
    try {
      await writeFile(join(this.root, task.resultPath!), text, { flag: 'wx', mode: 0o600 });
    } catch {
      return false; // 그 사이 생김 (다음 tick에 읽는다) 또는 쓸 수 없음
    }
    this.opts.log?.('harness result taken from codex screen', { office: this.officeId, task: task.id, agent: name, bytes: text.length });
    return this.watcher.check(task.resultPath!);
  }

  /**
   * done → 컨텍스트 정책. failed → 재시도 체인 (D16): 같은 담당 1회 → 같은 역할 다른 담당 → needs-human.
   * panes: 다른 담당이 있는지 (없으면 herdr에 다시 묻는다)
   */
  private async finish(task: Task, outcome: 'done' | 'failed', extra: Partial<Task>, panes?: HerdrPane[]): Promise<void> {
    this.watches.delete(task.id);
    const name = task.assigneeName;
    if (name) await this.narrowGuard(name, task);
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
    // 계약 리뷰는 계약 승인·거절만 — 기준을 통과시키지 않는다 (h7c-review F1)
    const verifier = !extra.reason && r.outcome === 'done' && !task.contractOf && (!!task.reviewOf || this.isVerifierRole(task.role));
    const text = verifier || task.contractOf || (task.planGoalId && !task.kind) ? await readRegularText(join(this.root, r.path), OMA_STATE_MAX).catch(() => r.summary) : r.summary;
    if (task.reviewOf && r.outcome === 'done' && !extra.reason) {
      // D31: 판정 줄은 결과 파일 전체에서 찾는다
      extra.review = { blocking: parseBlocking(text), taskId: task.reviewOf };
    }
    try {
      if (task.planGoalId && !task.kind) await this.noteOpenItems(task, r.summary);
      if (verifier) await this.confirmCriteria(task, text);
      if (r.outcome === 'contract') await this.onContract(task, extra);
      else if (task.contractOf && r.outcome === 'done' && !extra.reason) await this.onContractReview(task, text, extra);
      else if (task.kind && r.outcome === 'done' && !extra.reason) await this.importPlan(task, extra);
      else await this.finish(task, r.outcome, extra);
    } finally {
      this.finishing.delete(task.id);
    }
    this.opts.log?.('harness result', { office: this.officeId, task: task.id, outcome: r.outcome });
    await this.persist();
    void this.tick();
  }

  // ─── 목표 분해 (plan-12 H7b: 계획 Task → 기준 목록·Task 그래프 → 대기열) ─────────

  private goalOf(goalId: string | undefined): HarnessGoal | undefined {
    return goalId ? this.state.goals.find((g) => g.goalId === goalId) : undefined;
  }

  /** 계획·재계획 Task의 지시 파일 */
  private async plannerInstruction(task: Task, role: RoleDef, agentName: string, resultPath: string, summaryLang: SummaryLang): Promise<string> {
    const roles = await this.opts.roles();
    const lang = this.config?.lang.worker ?? 'en';
    return renderPlannerInstruction({
      task,
      role,
      agentName,
      root: this.root,
      resultPath,
      officeRoles: roles,
      catalog: catalogRoles(lang),
      repoMap: await repoMap(this.root, this.config?.testCommand ?? ''),
      previousFailure: task.lastFailure,
      replan: task.kind === 'replan' ? await this.replanInput(task) : undefined,
      summaryLang,
    });
  }

  /** 확정된 기준 목록 — 서버 원본(목표 기록). `.oma/ledger/*.acceptance.json`은 사본이라 읽지 않는다 (S25-10) */
  private async storedAcceptance(goalId: string): Promise<AcceptanceList | undefined> {
    const a = this.goalOf(goalId)?.acceptance;
    return a ? (structuredClone(a) as AcceptanceList) : undefined;
  }

  /** 기준 목록 원본 바꾸기 + 사본 파일 */
  private async saveAcceptance(goalId: string, acc: AcceptanceList): Promise<void> {
    const goal = this.goalOf(goalId);
    if (goal) goal.acceptance = structuredClone(acc);
    await mkdir(join(this.root, LEDGER_DIR), { recursive: true });
    await writeAtomic(join(this.root, ledgerRel(goalId, 'acceptance.json')), `${JSON.stringify(acc, null, 2)}\n`);
  }

  /** 계획 Task가 끝남: 두 파일을 읽고 검사 → Task 만들기, 아니면 한 번 고쳐 달라고 → 그래도 안 되면 사람 */
  private async importPlan(task: Task, extra: Partial<Task>): Promise<void> {
    const goal = this.goalOf(task.planGoalId);
    if (!goal || !task.resultPath) {
      await this.finish(task, 'done', extra);
      return;
    }
    const roles = await this.opts.roles();
    const office = planOffice(roles, catalogRoles(this.config?.lang.worker ?? 'en'));
    const previous = task.kind === 'replan' ? await this.storedAcceptance(goal.goalId) : undefined;
    const out = await readPlannerOutput(this.root, task.resultPath, goal.goalId, office, previous);
    if (out.ok && out.conflict) {
      // 목표가 모순 → Task 없이 사람에게 (원장에는 기준 목록만)
      if (!previous) await this.writeLedger(goal.goalId, out.acceptance!, { goalId: goal.goalId, tier: out.acceptance!.tier, rev: Math.max(goal.rev, 1), tasks: [] } as unknown as TaskGraph);
      await this.finish(task, 'done', extra);
      this.escalate(goal, 'criteria-conflict');
      delete goal.planningTaskId;
      return;
    }
    if (!out.ok || !out.acceptance || !out.graph) {
      this.rejectPlan(task, out.issues, extra);
      return;
    }
    if (task.kind === 'replan') await this.applyReplan(task, goal, out.acceptance, out.graph, roles, extra);
    else await this.applyPlan(task, goal, out.acceptance, out.graph, roles, extra);
  }

  /**
   * 새 계획 판 (H7c §4): 끝난·실행 중·사용자가 고친 Task는 그대로, 대기 중인 Task는 새 내용으로, 새 계획에 없는 대기 Task는 건너뜀.
   * 기준 문구가 같으면 통과 표시를 이어 받는다. planner가 기준 모순(criteria-conflict)을 알리면 적용하지 않고 사람에게
   */
  private async applyReplan(task: Task, goal: HarnessGoal, acc: AcceptanceList, graph: TaskGraph, roles: RoleDef[], extra: Partial<Task>): Promise<void> {
    if (isCriteriaConflict(graph.replanReason) || isCriteriaConflict(acc.tierReason)) {
      await this.finish(task, 'done', extra);
      this.escalate(goal, 'criteria-conflict');
      delete goal.planningTaskId;
      return;
    }
    const prevAcc = await this.storedAcceptance(goal.goalId);
    for (const c of acc.criteria) {
      const old = prevAcc?.criteria.find((x) => x.id === c.id && x.text === c.text);
      if (old?.passes) Object.assign(c, { passes: true, ...(old.passedBy ? { passedBy: old.passedBy } : {}) });
    }
    const rev = Math.max(graph.rev ?? 0, goal.rev + 1);
    const stored: TaskGraph = { ...graph, rev };
    await this.writeLedger(goal.goalId, acc, stored);
    await this.editLedgerMd(goal.goalId, (md) => md.replace(/^tier: .*$/m, `tier: ${acc.tier}   plan rev: ${rev}`));
    const names = roles.map((r) => r.name);
    const fallback = defaultRole(roles);
    const mine = new Map(this.state.tasks.filter((t) => t.planGoalId === goal.goalId && !t.kind && !t.contractOf).map((t) => [t.id, t]));
    const dropped = this.droppedReviews(graph, names);
    const keep = (t: Task) => t.status === 'done' || t.status === 'running' || t.status === 'skipped' || t.pinnedByUser || t.attention === 'contract-review' || t.attention === 'protected-review' || userHeld(t) || setupHeld(t);
    const now = this.now();
    const batch = { id: goal.planTaskId, goal: goal.goal, title: goalTitle(goal.goal) };
    const ids = new Set(this.state.tasks.map((t) => t.id));
    let n = 0;
    for (const pt of graph.tasks) {
      if (dropped.has(pt.id)) continue;
      const f = planTaskFields(pt, stored, acc);
      const deps = this.liveDeps(pt.deps, graph, dropped);
      const ex = mine.get(pt.id);
      if (ex && keep(ex)) continue;
      n++;
      if (ex) {
        const next: Task = { ...ex, ...f, deps, status: 'queued' };
        for (const k of ['attention', 'reason', 'reasonMsg', 'failedOn', 'avoid', 'lastFailure', 'endedAt', 'plannedRole', 'contractApproved', 'contractPath', 'gatedFiles'] as const) delete next[k];
        this.placeRole(next, pt.role, pt, names, fallback);
        Object.assign(ex, next);
        for (const k of Object.keys(ex) as (keyof Task)[]) if (!(k in next)) delete ex[k];
        this.emit(ex);
      } else {
        let id = pt.id;
        for (let i = 2; ids.has(id); i++) id = `${pt.id}-${i}`;
        ids.add(id);
        const t: Task = { ...f, id, deps, office: this.officeId, status: 'queued', attempts: 0, createdAt: now, goalBatch: { ...batch } };
        this.placeRole(t, pt.role, pt, names, fallback);
        this.state.tasks.push(t);
        this.emit(t);
      }
    }
    const wanted = new Set(graph.tasks.map((t) => t.id));
    for (const t of mine.values())
      if (!wanted.has(t.id) && !keep(t) && (t.status === 'queued' || t.status === 'pending' || t.status === 'failed'))
        this.update(t, { status: 'skipped', endedAt: now, ...reasonOf(msg('task.replanDropped', { rev })) }, ['attention']);
    Object.assign(goal, { tier: graph.tier, rev, state: 'running', updatedAt: now });
    delete goal.planningTaskId;
    delete goal.escalation;
    if (graph.neededRoles?.length) goal.neededRoles = [...graph.neededRoles];
    await this.finish(task, 'done', { ...extra, ...reasonOf(msg('task.planDone', { n, tier: graph.tier })) });
    await this.refreshLedgerPlan(goal);
    this.opts.log?.('harness replan applied', { office: this.officeId, goal: goal.goalId, rev, changed: n });
  }

  private rejectPlan(task: Task, issues: PlanIssue[], extra: Partial<Task>): void {
    this.watches.delete(task.id);
    if (task.assignee) this.opts.onAssign?.(task.assignee, null);
    const codes = issueCodes(issues).join(', ');
    const repairs = task.planRepairs ?? 0;
    this.opts.log?.('harness plan rejected', { office: this.officeId, task: task.id, codes, repairs });
    if (repairs < 1) {
      // 같은 담당에게 한 번만 다시 (오류 코드·위치를 신뢰하지 않는 블록으로 지시에 붙인다)
      this.update(
        task,
        { ...extra, status: 'queued', planRepairs: repairs + 1, lastFailure: issuesText(issues), ...(task.assigneeName ? { pin: task.assigneeName } : {}), ...reasonOf(msg('task.planRepairWhy', { what: planIssuesMsg(issues) })) },
        ['attention', 'endedAt', 'screenTail'],
      );
      return;
    }
    this.update(task, {
      ...extra,
      status: 'failed',
      endedAt: this.now(),
      attention: 'plan-invalid',
      lastFailure: issuesText(issues),
      ...reasonOf(msg('task.planInvalidWhy', { what: planIssuesMsg(issues) })),
    });
  }

  /** 검사를 통과한 계획 → 원장 파일 + Task (등급 L은 미리보기 — 승인 전에는 배정하지 않음, D89) */
  private async applyPlan(task: Task, goal: HarnessGoal, acc: AcceptanceList, graph: TaskGraph, roles: RoleDef[], extra: Partial<Task>): Promise<Task[]> {
    const orch = this.orchestration;
    const preview = orch.preview === 'always' || (orch.preview === 'L' && graph.tier === 'L');
    const rev = graph.rev ?? goal.rev + 1;
    const stored: TaskGraph = { ...graph, rev };
    await this.writeLedger(goal.goalId, acc, stored);
    const names = roles.map((r) => r.name);
    const fallback = defaultRole(roles);
    const ids = new Set(this.state.tasks.map((t) => t.id));
    const rename = new Map<string, string>();
    for (const t of graph.tasks) {
      let id = t.id;
      for (let n = 2; ids.has(id); n++) id = `${t.id}-${n}`;
      ids.add(id);
      rename.set(t.id, id);
    }
    const now = this.now();
    const batch = task.goalBatch ?? { id: goal.planTaskId, goal: goal.goal, title: goalTitle(goal.goal) };
    const dropped = this.droppedReviews(graph, names);
    const added = graph.tasks
      .filter((pt) => !dropped.has(pt.id))
      .map((pt) => {
        const f = planTaskFields(pt, stored, acc);
        const t: Task = { ...f, id: rename.get(pt.id)!, deps: this.liveDeps(pt.deps, graph, dropped).map((d) => rename.get(d) ?? d), office: this.officeId, status: preview ? 'pending' : 'queued', attempts: 0, createdAt: now, goalBatch: { ...batch } };
        this.placeRole(t, pt.role, pt, names, fallback);
        if (preview) Object.assign(t, { status: 'pending' as const, attention: 'awaiting-approval' as const, ...reasonOf(msg('task.awaitingApproval')) });
        return t;
      });
    this.state.tasks.push(...added);
    for (const t of added) this.emit(t);
    Object.assign(goal, { tier: graph.tier, rev, state: preview ? 'preview' : 'running', updatedAt: now });
    delete goal.planningTaskId;
    if (graph.neededRoles?.length) goal.neededRoles = [...graph.neededRoles];
    else delete goal.neededRoles;
    await this.finish(task, 'done', { ...extra, ...reasonOf(msg('task.planDone', { n: added.length, tier: graph.tier })) });
    this.opts.log?.('harness plan imported', { office: this.officeId, goal: goal.goalId, tier: graph.tier, tasks: added.length, preview });
    return added;
  }

  /** `.oma/ledger/<goalId>.{acceptance.json,plan.json,md}` (md는 없을 때만 새로) */
  private async writeLedger(goalId: string, acc: AcceptanceList, graph: TaskGraph): Promise<void> {
    const goal = this.goalOf(goalId);
    if (goal) Object.assign(goal, { acceptance: structuredClone(acc), graph: structuredClone(graph) });
    await mkdir(join(this.root, LEDGER_DIR), { recursive: true });
    await writeAtomic(join(this.root, ledgerRel(goalId, 'acceptance.json')), `${JSON.stringify(acc, null, 2)}\n`);
    await writeAtomic(join(this.root, ledgerRel(goalId, 'plan.json')), `${JSON.stringify(graph, null, 2)}\n`);
    await writeFile(join(this.root, ledgerRel(goalId, 'md')), renderTaskLedger(acc, graph), { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
  }

  // ─── 계획 Task 배치 규칙 (h7b-review): 없는 역할 ───────────────────

  /** 역할이 파일을 쓰나 (오피스 → 카탈로그 → owns로 짐작) */
  private roleWrites(name: string, owns: readonly string[] | undefined): boolean {
    const cat = catalogRoles(this.config?.lang.worker ?? 'en').find((r) => r.name === name);
    return cat ? cat.permissions.write : (owns?.length ?? 0) > 0;
  }

  /** 오피스에 없는 리뷰 역할의 계획 Task → 빼고 런타임 자동 리뷰에 맡긴다 */
  private droppedReviews(graph: TaskGraph, names: readonly string[]): Set<string> {
    return new Set(graph.tasks.filter((t) => !names.includes(t.role) && isReviewRole(t.role) && !this.roleWrites(t.role, t.owns)).map((t) => t.id));
  }

  /** 뺀 Task를 건너뛴 deps (뺀 Task의 deps로 이어 준다) */
  private liveDeps(deps: readonly string[], graph: TaskGraph, dropped: ReadonlySet<string>, seen = new Set<string>()): string[] {
    const out: string[] = [];
    for (const d of deps) {
      if (!dropped.has(d)) out.push(d);
      else if (!seen.has(d)) {
        seen.add(d);
        out.push(...this.liveDeps(graph.tasks.find((t) => t.id === d)?.deps ?? [], graph, dropped, seen));
      }
    }
    return [...new Set(out)];
  }

  /**
   * 계획 역할이 오피스에 없을 때 (D84 추가 카드 전):
   * - 쓰기 역할 → 경로·키워드 규칙, 그다음 기본 역할에게 (그렇다고 알림)
   * - 읽기 전용 역할 → 쓰기 역할에게 넘기지 않는다: 역할이 생기거나 사람이 바꿀 때까지 pending
   */
  private placeRole(t: Task, want: string, pt: { owns?: string[] | undefined; title: string; objective: string }, names: readonly string[], fallback: string | undefined): void {
    if (names.includes(want)) {
      t.role = want;
      return;
    }
    t.plannedRole = want;
    if (!this.roleWrites(want, pt.owns)) {
      t.role = want;
      Object.assign(t, { status: 'pending' as const, attention: 'specialist-needed' as const, ...reasonOf(msg('task.specialistWait', { role: want })) });
      return;
    }
    const r = route({ owns: pt.owns, title: pt.title, goal: pt.objective }, names);
    const to = r.inOffice ? r.role : fallback;
    if (to) t.role = to;
    else delete t.role;
    Object.assign(t, { attention: 'specialist-needed' as const, ...reasonOf(msg('task.specialistNeeded', { role: want, fallback: to ?? '-' })) });
  }

  /** 계획 쓰기 Task의 자동 리뷰를 건너뛰나: 컴포넌트 review가 꺼졌거나, 이 Task 뒤에 계획한 리뷰 Task가 있음 (이중 리뷰 없음) */
  private skipAutoReview(task: Task): boolean {
    if (!task.planGoalId) return false;
    if (!this.orchestration.review) return true;
    return this.state.tasks.some((t) => t.planGoalId === task.planGoalId && t.id !== task.id && t.status !== 'skipped' && t.deps.includes(task.id) && (isReviewRole(t.role ?? '') || isReviewRole(t.plannedRole ?? '')));
  }

  /** 검증자 역할 (리뷰·QA): 결과의 `c#: confirmed`가 기준을 통과시킨다 */
  private isVerifierRole(name: string | undefined): boolean {
    return !!name && (isReviewRole(name) || name === 'qa');
  }

  // ─── 바깥 루프 (plan-12 H7c: 원장·진전·재계획·계약) ─────────────────────

  /** 계획 Task 지시에 붙일 것: 기준 문구, 원장 발췌(켜져 있으면), 계약 단계 */
  private async plannedExtras(task: Task): Promise<{ task: Task; criteria?: AcceptanceList['criteria']; ledgerExcerpt?: string; contractStop?: boolean }> {
    if (!task.planGoalId || task.kind) return { task };
    const orch = this.orchestration;
    const acc = await this.storedAcceptance(task.planGoalId);
    const md = orch.ledgerExcerpt ? await this.readLedgerMd(task.planGoalId) : undefined;
    const out: { task: Task; criteria?: AcceptanceList['criteria']; ledgerExcerpt?: string; contractStop?: boolean } = { task: orch.contracts || !task.contract ? task : { ...task, contract: false } };
    if (acc) out.criteria = acc.criteria;
    const excerpt = md ? this.redact(ledgerExcerpt(md)) : '';
    if (excerpt) out.ledgerExcerpt = excerpt;
    if (orch.contracts && task.contract) out.contractStop = true;
    return out;
  }

  private async readLedgerMd(goalId: string): Promise<string | undefined> {
    return readRegularText(join(this.root, ledgerRel(goalId, 'md')), OMA_STATE_MAX).catch(() => undefined);
  }

  private async editLedgerMd(goalId: string, edit: (md: string) => string): Promise<void> {
    const md = await this.readLedgerMd(goalId);
    if (md === undefined) return;
    const next = edit(md);
    if (next !== md) await writeFile(join(this.root, ledgerRel(goalId, 'md')), next);
  }

  /** 결과 요약의 needs-decision·risks → 원장 "Open needs-decision" (에이전트 글 = 신뢰하지 않음: 한 줄로 다듬고 출처를 붙인다) */
  private async noteOpenItems(task: Task, summary: string): Promise<void> {
    const items = openItems(summary);
    if (!items.length) return;
    await this.editLedgerMd(task.planGoalId!, (md) => appendSection(md, 'open', items.map((i) => `- [${i.field}] ${i.text} — from ${task.id}`)));
  }

  /** 기준 통과 표시 (검증자만 부른다). 바뀌면 true */
  private async markPasses(goalId: string | undefined, pick: (c: AcceptanceList['criteria'][number]) => boolean, by: string): Promise<boolean> {
    if (!goalId) return false;
    const acc = await this.storedAcceptance(goalId);
    if (!acc) return false;
    let changed = false;
    for (const c of acc.criteria)
      if (!c.passes && pick(c)) {
        c.passes = true;
        c.passedBy = by;
        changed = true;
      }
    if (changed) {
      await this.saveAcceptance(goalId, acc);
      this.opts.log?.('harness criteria passed', { office: this.officeId, goal: goalId, by });
    }
    return changed;
  }

  /** 리뷰어·QA 결과의 `c#: confirmed` → 그 리뷰가 다루는 기준만 (리뷰 대상 Task의 covers + 자기 covers) */
  private async confirmCriteria(task: Task, text: string): Promise<void> {
    const parent = task.reviewOf ? this.state.tasks.find((t) => t.id === task.reviewOf) : undefined;
    const goalId = task.planGoalId ?? parent?.planGoalId;
    if (!goalId) return;
    const scope = new Set([...(task.covers ?? []), ...(parent?.covers ?? [])]);
    const ok = confirmedCriteria(text).filter((c) => scope.has(c));
    if (!ok.length) return;
    // 자동 리뷰(머지 전): 대상 Task가 머지될 때 적용. 계획한 리뷰 Task는 대상이 이미 끝난 뒤라 바로
    if (parent) this.update(parent, { reviewConfirm: { ids: ok, by: `${task.id}:review` } });
    else await this.markPasses(goalId, (c) => ok.includes(c.id), `${task.id}:review`);
  }

  /** 사용자가 기준을 통과·취소 (PATCH /api/offices/:id/goals/:goalId/criteria/:criterionId) */
  async setCriterion(goalId: string, criterionId: string, passes: unknown): Promise<AcceptanceList | RuntimeError> {
    if (typeof passes !== 'boolean') return { error: 'passes must be a boolean', status: 400 };
    if (!this.goalOf(goalId)) return { error: 'unknown goal', status: 404 };
    const acc = await this.storedAcceptance(goalId);
    const c = acc?.criteria.find((x) => x.id === criterionId);
    if (!acc || !c) return { error: 'unknown criterion', status: 404 };
    c.passes = passes;
    if (passes) c.passedBy = 'user';
    else delete c.passedBy;
    await this.saveAcceptance(goalId, acc);
    await this.persist();
    void this.tick();
    return acc;
  }

  /** 담당이 계약을 쓰고 멈춤 → contract-review. 리뷰 역할이 있으면 계약 리뷰 Task, 없으면 사람이 API로 */
  private async onContract(task: Task, extra: Partial<Task>): Promise<void> {
    if (!task.contract || task.contractApproved || task.kind || !this.orchestration.contracts) {
      await this.finish(task, 'failed', { ...extra, reason: 'stopped with "contract" but this task has no pending contract step' });
      return;
    }
    this.watches.delete(task.id);
    if (task.assignee) this.opts.onAssign?.(task.assignee, null);
    const contractPath = task.resultPath!.replace(/-result\.md$/, '-contract.md');
    this.update(task, { ...extra, status: 'pending', attention: 'contract-review', contractPath, ...(task.assigneeName ? { pin: task.assigneeName } : {}), ...reasonOf(msg('task.contractReview', { path: contractPath })) }, ['phase']);
    this.bumpMetric(task.planGoalId, 'contracts');
    const reviewer = (await this.opts.roles()).find((r) => isReviewRole(r.name) && !r.orchestrator);
    if (!reviewer) return;
    const ids = new Set(this.state.tasks.map((t) => t.id));
    let id = `contract-${task.id}`;
    for (let n = 2; ids.has(id); n++) id = `contract-${task.id}-${n}`;
    const review: Task = {
      id,
      title: `Contract review: ${task.title}`,
      deps: [],
      office: this.officeId,
      status: 'queued',
      attempts: 0,
      createdAt: this.now(),
      role: reviewer.name,
      contractOf: task.id,
      goal: `Read the contract file ${contractPath} written for task ${task.id} ("${task.title}"). Judge whether it does what the objective and the covered criteria ask, stays inside the paths the task may change, and says how each criterion will be verified. Do not modify files.`,
      doneCriteria: 'The result has exactly one line `Contract: approved` or `Contract: rejected — <why>`.',
    };
    if (task.goalBatch) review.goalBatch = { ...task.goalBatch };
    if (task.feature) review.feature = task.feature;
    this.state.tasks.push(review);
    this.emit(review);
  }

  /** 계약 리뷰 결과 → 승인이면 같은 담당에게 구현 지시, 거절이면 계약을 다시. 판정이 없으면 사람에게 남긴다 */
  private async onContractReview(task: Task, text: string, extra: Partial<Task>): Promise<void> {
    const parent = this.state.tasks.find((t) => t.id === task.contractOf);
    const v = contractVerdict(text);
    if (parent && parent.status === 'pending' && parent.attention === 'contract-review' && v) this.decideContract(parent, v.approved, v.why);
    await this.finish(task, 'done', extra);
  }

  private decideContract(task: Task, approve: boolean, why: string): void {
    if (approve) this.update(task, { status: 'queued', contractApproved: true }, ['attention', 'reason']);
    else
      this.update(
        task,
        { status: 'queued', lastFailure: `The contract was rejected. Write a new contract and stop again. Reviewer's note:\n\n${untrustedBlock(why || '(no reason given)')}`, ...reasonOf(msg('task.contractRejected', { why: why || '-' })) },
        ['attention'],
      );
    this.opts.log?.('harness contract decided', { office: this.officeId, task: task.id, approve });
  }

  /** 사용자가 계약 승인·거절 (POST /api/offices/:id/tasks/:taskId/contract { approve, reason? }) */
  /**
   * "다시 고쳐 달라고 하기" (NS1a, brief-34 M3): 끝난(또는 실패한) 쓰기 Task를 같은 담당·같은 브랜치에서 다시 — 사용자의 고칠 점을 다음 지시에.
   * 고칠 점은 사용자 글이지만 지시 안에서는 데이터로 (울타리), 2 KB
   */
  /** 목표 원장 Decisions에 한 줄 (D111: Master·사용자가 작업자 질문에 답함 — 다음 지시의 원장 발췌에 들어간다) */
  async recordDecision(goalId: string, line: string): Promise<boolean> {
    if (!this.goalOf(goalId)) return false;
    await this.editLedgerMd(goalId, (md) => appendSection(md, 'decisions', [`- ${ledgerText(line, 400)}`]));
    return true;
  }

  /**
   * dev2-51 (qa-35 N1, user decision): the user said no to the agent's command in the app ([안 돼요] → esc). The task is held as
   * "내가 거절함": failed + needs-human, so nothing re-sends it by itself, and the "no" isn't a worker failure (USER_REJECT_CODES:
   * no replan, no escalation). What's next is the user's: "try another way" (rework with a note) or "drop the task" (skip)
   */
  async userDenied(taskId: string, command: string): Promise<Task | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    if (task.status !== 'running') return { error: 'task is not running', status: 409 };
    const cmd = ledgerText(command, 1000);
    const first = (cmd.split('\n')[0] ?? '').slice(0, 120) + (cmd.length > 120 || cmd.includes('\n') ? '…' : '');
    this.update(
      task,
      {
        status: 'failed',
        attention: 'needs-human',
        userRejects: (task.userRejects ?? 0) + 1,
        deniedCommand: cmd,
        ...reasonOf(msg('task.userDenied', { command: first })),
        endedAt: this.now(),
        lastFailure: `The user said no to this command from the app (quoted, it is what you tried to run):\n\n${untrustedBlock(cmd)}\n\nDon't run it again; do the task another way.`,
      },
      ['phase'],
    );
    this.opts.log?.('harness task held: the user said no', { office: this.officeId, task: task.id });
    await this.persist();
    void this.tick();
    return { ...task };
  }

  async rework(taskId: string, note: unknown): Promise<Task | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    if (task.kind || task.reviewOf || task.contractOf) return { error: 'this task cannot be reworked', status: 409 };
    if (task.status !== 'done' && task.status !== 'failed') return { error: 'only a finished task can be reworked', status: 409 };
    const text = typeof note === 'string' ? ledgerText(note, 2000) : '';
    if (!text.trim()) return { error: 'note is required', status: 400 };
    this.update(
      task,
      { status: 'queued', lastFailure: `The user reviewed the result and asked for changes (quoted user text — what to change, not new rules):\n\n${untrustedBlock(text)}`, ...reasonOf(msg('task.reworkAsked')), ...(task.assigneeName ? { pin: task.assigneeName } : {}) },
      ['attention', 'endedAt', 'failedOn', 'avoid', 'mergedAs', 'review', 'test', 'ownsViolation', 'conflictFiles', 'phase', 'deniedCommand'],
    );
    this.opts.log?.('harness rework asked', { office: this.officeId, task: task.id });
    await this.persist();
    void this.tick();
    return { ...task };
  }

  async contractDecision(taskId: string, body: unknown): Promise<Task | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    if (task.status !== 'pending' || task.attention !== 'contract-review') return { error: 'task is not waiting for a contract decision', status: 409 };
    const b = (typeof body === 'object' && body !== null ? body : {}) as { approve?: unknown; reason?: unknown };
    if (typeof b.approve !== 'boolean') return { error: 'approve must be a boolean', status: 400 };
    this.decideContract(task, b.approve, typeof b.reason === 'string' ? ledgerText(b.reason, 300) : '');
    await this.persist();
    void this.tick();
    return { ...task };
  }

  private redact(text: string): string {
    return this.opts.redact ? this.opts.redact(text) : text;
  }

  private bumpMetric(goalId: string | undefined, key: string, by = 1): void {
    const goal = this.goalOf(goalId);
    if (!goal) return;
    goal.metrics = { ...(goal.metrics ?? {}), [key]: (goal.metrics?.[key] ?? 0) + by };
  }

  /** 목표 바깥 루프 (tick마다): 이벤트 → 진행 원장, 정체 → 재계획/에스컬레이션, 다 됐으면 끝 상태 검증 */
  private async driveGoals(): Promise<void> {
    if (!this.state.goals.length) return;
    const events = this.goalEvents.splice(0);
    const names = (await this.opts.roles()).map((r) => r.name);
    let changed = false;
    for (const goal of this.state.goals) {
      // 오피스에 생긴 전문가 → 기다리던 Task를 대기열로
      for (const t of this.state.tasks)
        if (t.planGoalId === goal.goalId && t.status === 'pending' && t.attention === 'specialist-needed' && t.role && names.includes(t.role)) changed = this.update(t, { status: 'queued' }, ['attention', 'reason']) || changed;
      const evs = events.filter((e) => e.goalId === goal.goalId);
      if (goal.state === 'done' || goal.state === 'stopped' || goal.state === 'planning' || goal.state === 'preview') continue;
      const acc = await this.storedAcceptance(goal.goalId);
      let p = goal.progress ?? emptyProgress();
      p = { ...p, criteriaTotal: acc?.criteria.length ?? 0 };
      for (const e of evs) {
        p = countRound(p, e, passedCount(acc));
        this.bumpMetric(goal.goalId, e.ok ? 'tasksDone' : 'failures');
        if (e.merged) this.bumpMetric(goal.goalId, 'merged');
        if (e.kind === 'test') this.bumpMetric(goal.goalId, 'gateFailures');
        if (e.kind === 'review') this.bumpMetric(goal.goalId, 'reviewBlocking');
        if (e.kind === 'conflict') this.bumpMetric(goal.goalId, 'conflicts');
        if (e.kind === 'owns') this.bumpMetric(goal.goalId, 'ownsViolations');
      }
      p.criteriaPassed = passedCount(acc);
      if (JSON.stringify(p) !== JSON.stringify(goal.progress)) {
        goal.progress = p;
        changed = true;
      }
      if (evs.length) await this.refreshLedgerPlan(goal);
      if (goal.state === 'running') {
        if (evs.some((e) => !e.ok && e.attempts >= 3)) changed = this.escalate(goal, 'task-3-fails') || changed;
        else if (this.budget.state === 'warning' && !goal.escalation) changed = this.escalate(goal, 'budget-80', {}, false) || changed;
        const why = goal.state === 'running' ? stallReason(p) : undefined;
        if (why) {
          await this.stalled(goal, why);
          changed = true;
        } else if (goal.state === 'running' && acc) changed = this.maybeVerify(goal, acc) || changed;
      }
      await this.writeProgress(goal);
    }
    if (changed) await this.persist();
  }

  /** 진행 원장 쓰기 — 차례로, 쓸 때의 상태로 (늦게 끝난 쓰기가 새 상태를 덮지 않게) */
  private writeProgress(goal: HarnessGoal): Promise<void> {
    const run = this.progressChain.then(async () => {
      const text = `${JSON.stringify(progressLedger(goal, goal.progress ?? emptyProgress(), this.state.tasks, goal.metrics ?? {}), null, 2)}\n`;
      if (this.progressWritten.get(goal.goalId) === text) return;
      await mkdir(join(this.root, LEDGER_DIR), { recursive: true });
      await writeAtomic(join(this.root, ledgerRel(goal.goalId, 'progress.json')), text);
      this.progressWritten.set(goal.goalId, text);
    });
    this.progressChain = run.catch(() => undefined);
    return run;
  }

  /** 원장 "Plan" 절을 지금 상태로 */
  private async refreshLedgerPlan(goal: HarnessGoal): Promise<void> {
    const graph = await this.storedGraph(goal.goalId);
    if (!graph) return;
    const status = (id: string) => this.state.tasks.find((t) => t.planGoalId === goal.goalId && t.id === id)?.status ?? 'dropped';
    await this.editLedgerMd(goal.goalId, (md) => replaceSection(md, 'plan', planLines(graph, status)));
  }

  private async storedGraph(goalId: string): Promise<TaskGraph | undefined> {
    const g = this.goalOf(goalId)?.graph;
    return g ? (structuredClone(g) as TaskGraph) : undefined;
  }

  /** 사람에게 올림 (escalation 코드). stop=false면 목표는 계속 (예산 80%) */
  private escalate(goal: HarnessGoal, code: EscalationCode, params: Record<string, string | number> = {}, stop = true, why?: Msg): boolean {
    if (goal.escalation === code && (!stop || goal.state === 'escalated')) return false;
    goal.escalation = code;
    if (stop) goal.state = 'escalated';
    goal.updatedAt = this.now();
    // 알림은 가장 최근 계획·재계획 Task에 (목표 판에서 보인다)
    const t = [...this.state.tasks].reverse().find((x) => x.planGoalId === goal.goalId && x.kind);
    if (t) this.update(t, { attention: 'goal-escalated', ...reasonOf(msg('task.goalEscalated', { why: why ?? msg(`esc.${code}` as SrvCode, params) })) });
    this.opts.log?.('harness goal escalated', { office: this.officeId, goal: goal.goalId, code });
    return true;
  }

  /** 정체 → 재계획 Task (상한 안, 컴포넌트 켜짐, 계획 역할 있음), 아니면 에스컬레이션 */
  private async stalled(goal: HarnessGoal, why: string): Promise<void> {
    // 하루 재계획 상한 (오피스, 서버가 강제 — S25-8)
    const today = dayKey(this.now());
    const replansToday = this.state.tasks.filter((t) => t.kind === 'replan' && t.createdAt !== undefined && dayKey(t.createdAt) === today).length;
    if (replansToday >= this.dailyCaps.replans) {
      this.escalate(goal, 'replan-cap', { cap: this.dailyCaps.replans }, true, msg('esc.daily-replans', { cap: this.dailyCaps.replans }));
      return;
    }
    const cap = replanCap(goal);
    const planner = this.orchestration.replanning && goal.replans < cap ? await this.plannerRole() : undefined;
    if (!planner) {
      this.escalate(goal, 'replan-cap', { cap });
      return;
    }
    const ids = new Set(this.state.tasks.map((t) => t.id));
    let id = `replan-${goal.goalId}-${goal.replans + 1}`;
    for (let n = 2; ids.has(id); n++) id = `replan-${goal.goalId}-${goal.replans + 1}-${n}`;
    const task: Task = {
      id,
      title: `Replan: ${goalTitle(goal.goal)}`.slice(0, 120),
      deps: [],
      office: this.officeId,
      status: 'queued',
      attempts: 0,
      createdAt: this.now(),
      role: planner.name,
      kind: 'replan',
      planGoalId: goal.goalId,
      goal: goal.goal,
      goalBatch: { id: goal.planTaskId, goal: goal.goal, title: goalTitle(goal.goal) },
      detail: why,
    };
    this.state.tasks.push(task);
    this.emit(task);
    Object.assign(goal, { state: 'replanning', planningTaskId: id, replans: goal.replans + 1, updatedAt: this.now() });
    goal.progress = { ...(goal.progress ?? emptyProgress()), stallRounds: 0, failuresByCriterion: {} };
    this.bumpMetric(goal.goalId, 'replans');
    this.opts.log?.('harness goal replanning', { office: this.officeId, goal: goal.goalId, why, replans: goal.replans });
  }

  /** 재계획 지시 입력: 확정본 기준·계획, 진행, 실패 요약(2층 요약만), 사용자 고정 */
  protected async replanInput(task: Task): Promise<{ acceptance: AcceptanceList; graph: TaskGraph; progress: string; failures: string; pinned: string; reason: string } | undefined> {
    const goal = this.goalOf(task.planGoalId);
    if (!goal) return undefined;
    const [acceptance, graph] = await Promise.all([this.storedAcceptance(goal.goalId), this.storedGraph(goal.goalId)]);
    if (!acceptance || !graph) return undefined;
    const mine = this.state.tasks.filter((t) => t.planGoalId === goal.goalId && !t.kind && !t.contractOf);
    const failures = mine
      .filter((t) => t.status === 'failed' || t.lastFailure || (t.failedOn?.length ?? 0) > 0)
      .slice(0, 10)
      .map((t) => `- ${t.id} (${t.role ?? '?'}, ${t.status}): ${(t.reason ?? '').slice(0, 200)}${t.summary ? `\n  ${t.summary.split('\n').slice(0, 15).join('\n  ')}` : ''}`)
      .join('\n');
    const pinned = [
      ...acceptance.criteria.filter((c) => c.pinnedByUser).map((c) => `- criterion ${c.id}: ${c.text}`),
      ...mine.filter((t) => t.pinnedByUser).map((t) => `- task ${t.id}: ${t.title} (keep as the user edited it)`),
    ].join('\n');
    const status = mine.map((t) => `${t.id}=${t.status}`).join(', ');
    return { acceptance, graph, progress: `${JSON.stringify(goal.progress ?? emptyProgress())}; tasks: ${status}`, failures: this.redact(failures).slice(0, 8000), pinned, reason: task.detail ?? 'no progress' };
  }

  /** 열린 Task가 없고 test 말고는 기준이 모두 통과 → verifying: 통합 브랜치에서 테스트 (백그라운드) */
  private maybeVerify(goal: HarnessGoal, acc: AcceptanceList): boolean {
    if (this.verifying.has(goal.goalId)) return false;
    const mine = this.state.tasks.filter((t) => t.planGoalId === goal.goalId && !t.kind);
    if (!mine.length || mine.some((t) => t.status === 'queued' || t.status === 'running' || t.status === 'pending' || userHeld(t) || setupHeld(t))) return false;
    if (acc.criteria.some((c) => !c.passes && c.verify !== 'test')) return false;
    Object.assign(goal, { state: 'verifying', updatedAt: this.now() });
    this.verifying.add(goal.goalId);
    const run = this.verifyGoal(goal, mine)
      .catch((err: unknown) => this.opts.log?.('harness goal verify failed', { office: this.officeId, goal: goal.goalId, err: String(err) }))
      .finally(() => {
        this.verifying.delete(goal.goalId);
        this.pipelineRuns.delete(run);
        void this.persist();
      });
    this.pipelineRuns.add(run);
    return true;
  }

  private async verifyGoal(goal: HarnessGoal, mine: Task[]): Promise<void> {
    const cfg = this.config;
    const integ = integrationWorktree(this.root);
    const cwd = this.wt && (await access(integ).then(() => true, () => false)) ? integ : this.root;
    if (this.fenced) return;
    const result = await (this.opts.runTest ?? runTestCommand)(cfg?.testCommand ?? '', cwd, (cfg?.testTimeoutMin ?? TEST_TIMEOUT_MIN) * 60_000);
    if (!result.ok && result.cantRun) {
      // dev2-57: the goal's final tests can't run on this computer — ask the user; no failed round, no replan loop
      goal.state = 'running';
      this.escalate(goal, 'test-setup', {}, true, cantRunMsg(result));
      await this.writeProgress(goal);
      return;
    }
    const done = new Set(mine.filter((t) => t.status === 'done').flatMap((t) => t.covers ?? []));
    if (result.ok) await this.markPasses(goal.goalId, (c) => c.verify === 'test' && done.has(c.id), 'goal:tests');
    const acc = await this.storedAcceptance(goal.goalId);
    goal.progress = { ...(goal.progress ?? emptyProgress()), criteriaPassed: passedCount(acc), criteriaTotal: acc?.criteria.length ?? 0 };
    const all = !!acc && acc.criteria.every((c) => c.passes);
    if (result.ok && all) {
      const reportPath = ledgerRel(goal.goalId, 'md').replace(/\.md$/, '.report.md');
      await writeFile(join(this.root, reportPath), this.goalReport(goal, acc, mine, result.command));
      Object.assign(goal, { state: 'done', reportPath, updatedAt: this.now() });
      this.opts.log?.('harness goal done', { office: this.officeId, goal: goal.goalId });
    } else {
      // 끝 상태가 아님 → 한 라운드 실패로 (정체 판단에 들어간다)
      goal.state = 'running';
      const missing = acc?.criteria.filter((c) => !c.passes).map((c) => c.id) ?? [];
      goal.progress = countRound(goal.progress ?? emptyProgress(), { ok: false, merged: false, covers: missing }, passedCount(acc));
      if (!result.ok) this.bumpMetric(goal.goalId, 'gateFailures');
    }
    await this.writeProgress(goal);
  }

  /** 사용자 보고 (2층: 15줄 요약 + 원장이 자세히) */
  private goalReport(goal: HarnessGoal, acc: AcceptanceList, mine: Task[], testCommand: string): string {
    const open = mine.filter((t) => t.status !== 'done');
    return [
      'status: done',
      `changed: ${mine.filter((t) => t.status === 'done').length} tasks done, ${goal.progress?.merged ?? 0} merged into ${INTEGRATION_BRANCH} (plan rev ${goal.rev})`,
      `verify: ${acc.criteria.length}/${acc.criteria.length} criteria passed (${acc.criteria.map((c) => `${c.id}:${c.passedBy ?? '?'}`).join(', ')}); tests: ${testCommand || '(none configured)'}`,
      `risks: ${open.length ? `${open.length} tasks not done (${open.map((t) => `${t.id}=${t.status}`).join(', ')})` : 'none'}`,
      `needs-decision: see "Open needs-decision" in ${ledgerRel(goal.goalId, 'md')}`,
      `detail: ${ledgerRel(goal.goalId, 'md')}`,
      '',
    ].join('\n');
  }

  /**
   * dev2-54: the goal `task` belongs to, when `task` is its last open work task (every other one is done or skipped) and the goal
   * is running, escalated or waiting for its preview approval. Any other task still queued, running, pending or failed keeps today's path
   */
  /** dev-94: a goal-less batch (a direct goal) and this is its last open work task */
  private lastOpenOfBatch(task: Task): boolean {
    const batch = task.goalBatch?.id;
    if (task.planGoalId || !batch) return false;
    return !this.state.tasks.some((t) => t.goalBatch?.id === batch && !t.planGoalId && !t.kind && !t.reviewOf && !t.contractOf && t.id !== task.id && t.status !== 'done' && t.status !== 'skipped');
  }

  private lastOpenOf(task: Task): HarnessGoal | undefined {
    const goal = this.goalOf(task.planGoalId);
    if (!goal || (goal.state !== 'running' && goal.state !== 'escalated' && goal.state !== 'preview')) return undefined;
    const open = this.state.tasks.some((t) => t.planGoalId === goal.goalId && !t.kind && t.id !== task.id && t.status !== 'done' && t.status !== 'skipped');
    return open ? undefined : goal;
  }

  /**
   * dev2-54: the user dropped the goal's last task → the goal ends as stopped by the user. No end-state check, no replan, no
   * escalation, no round counted; finished tasks and any merge already waiting stay as they are (the stop creates none)
   */
  private stopGoal(goal: HarnessGoal): void {
    Object.assign(goal, { state: 'stopped', updatedAt: this.now() });
    delete goal.escalation;
    for (const t of this.state.tasks) if (t.planGoalId === goal.goalId && t.kind && t.attention === 'goal-escalated') this.update(t, {}, ['attention', 'reason']);
    this.opts.log?.('harness goal stopped by the user', { office: this.officeId, goal: goal.goalId });
  }

  /** 등급 L 미리보기 승인 → 대기열 (POST /api/offices/:id/goals/:goalId/approve) */
  async approveGoal(goalId: string): Promise<HarnessGoal | RuntimeError> {
    const goal = this.goalOf(goalId);
    if (!goal) return { error: 'unknown goal', status: 404 };
    if (goal.state !== 'preview') return { error: `goal is ${goal.state}, not waiting for approval`, status: 409 };
    const names = (await this.opts.roles()).map((r) => r.name);
    for (const t of this.state.tasks) {
      if (t.planGoalId !== goalId || t.status !== 'pending' || t.attention !== 'awaiting-approval') continue;
      // 오피스에 없는 읽기 전용 전문가 Task는 역할이 생길 때까지 그대로 대기
      if (t.plannedRole && t.role === t.plannedRole && !names.includes(t.role)) this.update(t, { attention: 'specialist-needed', ...reasonOf(msg('task.specialistWait', { role: t.role })) });
      else this.update(t, { status: 'queued' }, ['attention', 'reason']);
    }
    Object.assign(goal, { state: 'running', updatedAt: this.now() });
    this.opts.log?.('harness goal approved', { office: this.officeId, goal: goalId });
    await this.persist();
    void this.tick();
    return { ...goal };
  }

  // ─── 게이트 (H4: 테스트 → 리뷰 → oma/integration 머지 → 사람 승인) ─────────

  /** 테스트·머지 단계를 백그라운드로 (Task마다 하나) */
  private startPipeline(task: Task): void {
    if (!this.wt || this.pipelines.has(task.id) || !this.started || this.fenced) return;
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
      if (this.fenced) return;
      try {
        const committed = await wt.commitAll(task.worktree, `oma: ${task.title}`);
        if (committed) this.opts.log?.('harness committed leftover changes', { office: this.officeId, task: task.id, branch });
      } catch (e) {
        this.update(task, { status: 'failed', attention: 'gate-failed', ...reasonOf(msg('task.commitFailed', { error: gitErrorText(e) })), endedAt: this.now() });
        return;
      }
      // S27-5: 이 커밋을 테스트·리뷰한다 — 머지 때 브랜치 끝이 다르면 머지하지 않는다
      this.update(task, { testedHead: await wt.headOf(branch) });
      if ((await wt.ahead(INTEGRATION_BRANCH, branch)) === 0) {
        this.update(task, { status: 'done', endedAt: this.now(), ...reasonOf(msg('task.noChanges', { branch, integration: INTEGRATION_BRANCH })) }, ['phase', 'attention']);
        return;
      }
      const cfg = this.config;
      const timeoutMs = (cfg?.testTimeoutMin ?? TEST_TIMEOUT_MIN) * 60_000;
      if (this.fenced) return;
      const result = await (this.opts.runTest ?? runTestCommand)(cfg?.testCommand ?? '', task.worktree, timeoutMs);
      if (task.status !== 'running' || task.phase !== 'test') return; // 사이에 사람이 바꿈
      this.update(task, { test: result });
      this.opts.log?.('harness test gate', { office: this.officeId, task: task.id, ok: result.ok, code: result.code, ms: result.ms });
      if (!result.ok && result.cantRun) {
        // dev2-57 (qa-39 B1): the command itself can't run here (npm not found…) — not the worker's failure: no retry, no
        // replan round; the user fixes the setup and presses [다시 시도]
        this.watches.delete(task.id);
        if (task.assigneeName) await this.narrowGuard(task.assigneeName, task);
        if (task.assignee) this.opts.onAssign?.(task.assignee, null);
        this.update(task, { status: 'failed', attention: 'needs-human', ...reasonOf(cantRunMsg(result)), fallbackOutput: result.tail, endedAt: this.now() }, ['phase', 'screenTail']);
        this.opts.log?.('harness test command could not run', { office: this.officeId, task: task.id, tool: result.cantRun.tool, code: result.code });
        await this.persist();
        return;
      }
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
      const reviewer = this.skipAutoReview(task) ? undefined : roles.find((r) => isReviewRole(r.name) && !r.orchestrator);
      // owns 게이트 (plan-12 §3.2): 계획 Task가 맡은 영역 밖을 바꿨으면 리뷰 + 사람, 자동 머지 안 함
      const entries = await this.wt!.changedEntries(INTEGRATION_BRANCH, branch);
      const outside = pathViolations(entries, task.owns ?? []);
      // P2 (package.json, D101): 실패가 아니라 사용자 확인 — 리뷰 뒤(없으면 바로) protected-review에서 기다린다
      const gated = gatedChanges(entries);
      if (gated.length) this.update(task, { gatedFiles: gated });
      else if (task.gatedFiles) this.update(task, {}, ['gatedFiles']);
      if (outside.length) {
        this.update(task, { ownsViolation: outside });
        this.opts.log?.('harness owns violation', { office: this.officeId, task: task.id, files: outside });
        if (reviewer) this.createReview(task, reviewer);
        else this.stopOwnsViolation(task, outside);
        await this.persist();
        return;
      }
      if (reviewer) {
        this.createReview(task, reviewer);
        return;
      }
      if (task.gatedFiles?.length) {
        await this.holdProtected(task);
        await this.persist();
        return;
      }
      this.update(task, { phase: 'merge' });
      await this.persist();
    }
    if (task.phase === 'merge' && !this.fenced) await this.merge(task, branch);
  }

  /**
   * P2 보호 파일이 바뀜 → 사용자 확인 대기 (D101). 실패·재계획 입력이 아니다 (pending).
   * branch·worktree는 그대로 두고, 승인하면 머지 단계로 (POST …/tasks/:taskId/protected)
   */
  private async holdProtected(task: Task): Promise<void> {
    const files = task.gatedFiles ?? [];
    // S27-5: 사용자가 보는 diff·승인은 이 커밋에 묶인다
    // sec-28 S28-2: the tested commit, not the tip at hold time (commits sneaked in during review must not become "the reviewed diff")
    const gatedHead = task.testedHead ?? (task.branch ? await this.wt!.headOf(task.branch).catch(() => undefined) : undefined);
    this.update(task, { status: 'pending', attention: 'protected-review', phase: 'merge', ...(gatedHead ? { gatedHead } : {}), ...reasonOf(msg('task.protectedReview', { files: files.slice(0, 20).join(', ') })) });
    this.opts.log?.('harness protected review', { office: this.officeId, task: task.id, files });
  }

  /** 사용자가 P2 변경을 머지·거절 (POST /api/offices/:id/tasks/:taskId/protected { approve }) */
  async protectedDecision(taskId: string, body: unknown): Promise<Task | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    if (task.status !== 'pending' || task.attention !== 'protected-review') return { error: 'task is not waiting for a protected-file review', status: 409 };
    const b = (typeof body === 'object' && body !== null ? body : {}) as { approve?: unknown };
    if (typeof b.approve !== 'boolean') return { error: 'approve must be a boolean', status: 400 };
    if (b.approve) {
      // S27-5: 확인한 뒤 브랜치에 커밋이 더해졌으면 승인하지 않는다 (diff를 다시 보고 거절하거나 처음부터)
      const now = task.branch && this.wt ? await this.wt.headOf(task.branch).catch(() => '') : '';
      if (!task.gatedHead || now !== task.gatedHead) return { error: 'the branch changed after the review; reject it or start over', status: 409 };
      this.update(task, { status: 'running', phase: 'merge' }, ['attention', 'reason', 'reasonMsg']);
      this.startPipeline(task);
    } else {
      // D106: 서버가 Task 브랜치에서 gatedFiles만 되돌리고 커밋 → 다시 시도는 보호 변경 없는 브랜치에서 시작
      const files = task.gatedFiles ?? [];
      const list = files.slice(0, 20).join(', ');
      const rev = task.branch && this.wt ? await this.wt.revertFiles(task.branch, files) : { ok: false as const, ...reasonOf(msg('task.noWorktree')) };
      const note = `The user rejected the change to ${files.join(', ')}; the harness reverted it on your branch. Don't change ${files.length > 1 ? 'those files' : 'that file'} again unless the task asks for it.`;
      if (rev.ok)
        this.update(task, { status: 'failed', attention: 'gate-failed', userRejects: (task.userRejects ?? 0) + 1, ...reasonOf(msg('task.protectedReverted', { files: list })), endedAt: this.now(), lastFailure: note }, ['phase', 'gatedFiles', 'gatedHead', 'testedHead', 'revertFailed']);
      else
        this.update(
          task,
          { status: 'failed', attention: 'gate-failed', revertFailed: true, userRejects: (task.userRejects ?? 0) + 1, ...reasonOf(msg('task.protectedRevertFailed', { files: list, error: textOf(rev.reasonMsg ?? rev.reason ?? '?') })), endedAt: this.now(), lastFailure: note },
          ['phase'],
        );
      this.opts.log?.('harness protected revert', { office: this.officeId, task: task.id, ok: rev.ok });
    }
    this.opts.log?.('harness protected review decided', { office: this.officeId, task: task.id, approve: b.approve });
    await this.persist();
    void this.tick();
    return { ...task };
  }

  /**
   * [브랜치 버리고 처음부터 다시] (D106, POST /api/offices/:id/tasks/:taskId/restart-branch): 실패한 쓰기 Task의 브랜치를
   * `oma/integration`에서 새로 만들고 대기열로. 거절 사유(lastFailure)는 다음 지시에 남는다
   */
  async restartBranch(taskId: string): Promise<Task | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    if (task.status !== 'failed' || !task.branch || !this.wt) return { error: 'only a failed task with a branch can start over', status: 409 };
    const r = await this.wt.restartBranch(task.branch);
    if (!r.ok) return { error: r.reason, status: 409 };
    this.update(task, { status: 'queued' }, ['attention', 'reason', 'reasonMsg', 'endedAt', 'revertFailed', 'gatedFiles', 'gatedHead', 'testedHead', 'ownsViolation', 'conflictFiles', 'failedOn', 'avoid', 'phase']);
    this.opts.log?.('harness branch restarted', { office: this.officeId, task: task.id, branch: task.branch });
    await this.persist();
    void this.tick();
    return { ...task };
  }

  /** P2 변경 diff (사용자 확인 카드, 64 KB까지) */
  async protectedDiff(taskId: string): Promise<{ files: string[]; diff: string } | RuntimeError> {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return { error: 'unknown task', status: 404 };
    if (!task.branch || !task.gatedFiles?.length || !this.wt) return { error: 'task has no protected-file change', status: 409 };
    return { files: [...task.gatedFiles], diff: await this.wt.diffText(INTEGRATION_BRANCH, task.gatedHead ?? task.branch, task.gatedFiles) };
  }

  /** owns·보호 경로 위반 → 사람에게 (머지하지 않는다). 다시 시도하면 작업자에게 사유가 간다 */
  private stopOwnsViolation(task: Task, files: string[]): void {
    const list = files.slice(0, 20).join(', ');
    const prot = files.some((f) => isProtectedPath(f.replace(/ -> .*$/, '')));
    this.update(
      task,
      {
        status: 'failed',
        attention: 'gate-failed',
        ...reasonOf(msg(prot ? 'task.protectedChange' : 'task.ownsViolation', { files: list })),
        endedAt: this.now(),
        lastFailure: `The change touched files this task may not change: ${list}. Keep changes inside its owns and never change protected files (agent instructions, git internals, CI, tool and harness settings); package.json may change only when owns names that exact file.`,
      },
      ['phase'],
    );
  }

  /** 리뷰 Task `review-<id>`를 대기열에 (대상은 review 단계에서 기다린다) */
  private createReview(task: Task, reviewer: RoleDef): Task {
    const ids = new Set(this.state.tasks.map((t) => t.id));
    let id = `review-${task.id}`;
    for (let n = 2; ids.has(id); n++) id = `review-${task.id}-${n}`;
    const review: Task = {
      id,
      title: `Review: ${task.title}`,
      deps: [task.id],
      office: this.officeId,
      status: 'queued',
      attempts: 0,
      createdAt: this.now(),
      role: reviewer.name,
      reviewOf: task.id,
      goal:
        `Review the change of task ${task.id} ("${task.title}") on branch ${task.branch}. Report problems; do not edit code.` +
        (task.ownsViolation?.length ? ` The change also touched files outside the paths the task may change (${task.ownsViolation.slice(0, 20).join(', ')}); say whether that is needed.` : ''),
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
      else if (blocking === 0 && task.ownsViolation?.length) this.stopOwnsViolation(task, task.ownsViolation);
      else if (blocking === 0 && task.gatedFiles?.length) await this.holdProtected(task);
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
    // S29-3 / plan-13 S25-11: the last check before writing to the shared integration branch
    if (this.fenced) return;
    if (!(await (this.opts.stillMine?.() ?? Promise.resolve(true)).catch(() => false))) {
      // the lock went to another server: fence this runtime (no more git writes, tests or dispatch; the heartbeat stops it next)
      this.fenced = true;
      this.opts.log?.('harness merge skipped: this server no longer holds the office — fenced', { office: this.officeId, task: task.id });
      return;
    }
    const r = await this.wt!.mergeToIntegration(branch, `oma: merge ${branch} — ${task.title}`, task.gatedHead ?? task.testedHead);
    if (r.ok) {
      // 기준 test: 테스트 게이트를 통과하고 머지됨 → 검증자(게이트)가 확인 (작성자의 claimed-pass는 세지 않는다)
      await this.markPasses(task.planGoalId, (c) => c.verify === 'test' && !!task.covers?.includes(c.id), `${task.id}:gate`);
      const rc = task.reviewConfirm;
      if (rc) await this.markPasses(task.planGoalId, (c) => rc.ids.includes(c.id), rc.by);
      this.update(task, { status: 'done', mergedAs: r.commit, endedAt: this.now() }, ['phase', 'attention', 'reason', 'failedOn', 'avoid', 'lastFailure', 'reviewConfirm']);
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
    if (this.frozen) return this.gateSaving;
    const snap = this.gateList.map((g) => ({ ...g }));
    this.gateSaving = this.gateSaving.then(() => saveGates(this.root, snap)).catch((err: unknown) => this.opts.log?.('harness gates save failed', { err: String(err) }));
    this.opts.onGates?.(this.gates());
    this.opts.onState?.(this.runtimeState());
    return this.gateSaving;
  }

  gates(): Gate[] {
    return this.gateList.map((g) => ({ ...g }));
  }

  /**
   * dev-88 B5: the changed lines a main merge would add (read-only `git diff to...from` over the gate's files, 256 KB).
   * After the merge the branches meet and the diff is empty: the UI says so and keeps the file list
   */
  async gateDiff(gateId: string): Promise<{ files: string[]; diff: string } | RuntimeError> {
    const gate = this.gateList.find((g) => g.id === gateId);
    if (!gate) return { error: 'unknown gate', status: 404 };
    if (gate.kind !== 'merge-main' || !gate.detail || !this.wt) return { error: 'gate has no changes to show', status: 409 };
    const files = gate.detail.files.map((f) => f.path);
    return { files, diff: await this.wt.diffText(gate.detail.to, gate.detail.from, files, 256 * 1024) };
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
    if (this.frozen) return this.saving;
    const snap: RuntimeState = { ...this.state, counters: { ...this.state.counters }, tasks: this.tasks() };
    this.saving = this.saving.then(() => saveState(this.root, snap)).catch((err: unknown) => this.opts.log?.('harness state save failed', { err: String(err) }));
    return this.saving;
  }
}

/**
 * 경로 게이트 판정 (sec-25 S25-5/S25-6, 순수): 바뀐 항목 → 위반 목록.
 * - P1 보호 경로: 모든 쓰기 Task
 * - owns가 있으면: owns 밖 (이름 바꾸기 양쪽·지움 포함). P2(`package.json`)는 여기 들지 않고 gatedChanges로
 * - 심볼릭 링크: 저장소 밖(절대 경로·`..`로 빠져나감)·P1·P2·owns 밖을 가리키면 `path -> target`
 */
export function pathViolations(entries: readonly ChangedEntry[], owns: readonly string[]): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    if (isProtectedPath(e.path)) out.add(e.path);
    // P2는 owns와 상관없이 사용자 확인으로 (gatedChanges) — Bash `pnpm add`로 바뀐 것도 같다
    else if (owns.length && !isGatedPath(e.path) && !foldedMatch(owns, e.path)) out.add(e.path);
    if (e.symlinkTarget !== undefined) {
      const target = e.symlinkTarget.trim();
      const resolved = target.startsWith('/') ? null : posix.normalize(posix.join(posix.dirname(e.path), target));
      if (!resolved || resolved === '..' || resolved.startsWith('../') || isProtectedPath(resolved) || isGatedPath(resolved) || (owns.length && !foldedMatch(owns, resolved))) out.add(`${e.path} -> ${target}`);
    }
  }
  return [...out];
}

/** Codex 화면에서 결과를 찾을 때 읽는 줄 수 */
const SCREEN_RESULT_LINES = 400;
/** 화면 결과 최대 크기 */
const SCREEN_RESULT_MAX = 32 * 1024;

/**
 * Codex 화면 결과 (D104 F2 + S27-3, 순수): 마지막 `<role> done|failed|contract` 줄과 그 앞의 마지막 `=== RESULT <nonce> ===` 줄 사이.
 * - nonce는 배정마다 새로 — 저장소 파일·diff·도구 출력이 미리 알 수 없다
 * - 지시를 보낸 줄(`Read and do <지시>`)의 마지막 등장 뒤만 본다 (그 앞은 이전 배정의 화면)
 * 표시 줄·지시 줄이 없으면 undefined. TUI 앞 장식(`│ • >`)은 판정할 때만 뺀다
 */
export function resultFromScreen(screen: string, role: string, nonce: string, prompt: string): string | undefined {
  if (!role || !nonce || !prompt) return undefined;
  const all = screen.replace(/\r\n?/g, '\n').split('\n');
  let start = -1;
  for (let i = all.length - 1; i >= 0; i--)
    if (all[i]!.includes(prompt)) {
      start = i;
      break;
    }
  if (start < 0) return undefined;
  const lines = all.slice(start + 1);
  const MARK = resultMark(nonce);
  const bare = (l: string) => l.replace(/^[\s│┃•>]+/, '').trimEnd();
  const esc = role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const verdict = new RegExp(`^\`?${esc} (done|failed|contract)\`?$`);
  // 표시 줄이 먼저 (마지막 nonce 표시), 그 뒤 첫 완료 줄까지 — 뒤에 나온 남의 글이 블록을 늘이지 못한다
  let m = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (bare(lines[i]!) === MARK) {
      m = i;
      break;
    }
  if (m < 0) return undefined;
  let v = -1;
  for (let i = m + 1; i < lines.length; i++)
    if (verdict.test(bare(lines[i]!))) {
      v = i;
      break;
    }
  if (v < 0) return undefined;
  let body = lines.slice(m + 1, v).map((l) => l.trimEnd());
  // 모든 줄에 같은 TUI 테두리(`│ `)가 있으면 뺀다
  const gutter = /^\s*[│┃] ?/.exec(lines[m]!)?.[0];
  const bareGutter = gutter?.trimEnd();
  if (gutter && body.every((l) => !l.trim() || l.startsWith(gutter) || l === bareGutter)) body = body.map((l) => (l.startsWith(gutter) ? l.slice(gutter.length) : l === bareGutter ? '' : l));
  const text = `${[...body, bare(lines[v]!).replace(/`/g, '')].join('\n').replace(/^\n+/, '')}\n`;
  return text.length > SCREEN_RESULT_MAX ? undefined : text;
}

/** 바뀐 P2 보호 파일 (D101, 순수) — 게이트는 실패 대신 사용자 확인 (protected-review) */
export function gatedChanges(entries: readonly ChangedEntry[]): string[] {
  return [...new Set(entries.filter((e) => isGatedPath(e.path)).map((e) => e.path))];
}
