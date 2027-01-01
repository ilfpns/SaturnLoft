import type { HarnessLock, HarnessTakeoverView, HarnessOrchestration, RunnerId } from './harness.ts';
import type { Msg } from './messages.ts';
import type { HarnessGoal, PlanEffort, PlanTaskSize } from './plan.ts';

/**
 * - pending: 외부 하네스(PUT /api/tasks)·예전 형식의 대기
 * - queued: 오피스 하네스 대기열 (deps가 끝나고 담당이 비면 실행)
 * - skipped: 사람이 건너뜀 (후행 Task의 deps로는 끝난 것으로 본다)
 */
export type TaskStatus = 'pending' | 'queued' | 'running' | 'done' | 'failed' | 'skipped';

export const TASK_STATUSES: readonly TaskStatus[] = ['pending', 'queued', 'running', 'done', 'failed', 'skipped'];

/**
 * 하네스가 사람에게 알리는 이유 (Task는 그대로 대기하거나 실패):
 * - no-agent-for-role: `<접두사>-<역할>` herdr 에이전트가 없음
 * - agent-busy: 담당이 working (대기)
 * - agent-blocked: 담당이 승인/질문 대기라 지시를 보낼 수 없음
 * - dispatch-failed: herdr 호출 실패
 * - no-result-file: 담당이 멈췄는데 결과 파일이 없음
 * - herdr-missing: herdr를 찾을 수 없음
 * - stalled: 실행 중인데 담당이 오래 아무 이벤트도 내지 않음 (경고만, 멈추지 않음)
 * - approval-waiting: 실행 중 담당이 오래 승인/질문 대기 (screenTail에 화면 끝부분)
 * - needs-human: 재시도(같은 담당 → 다른 담당)까지 실패 → 사람이 결정
 * - budget-stop: 오피스 일일 예산 초과로 새 배정 중지
 * - rate-limited: 담당 종류(claude/codex)가 레이트리밋 쿨다운 중
 * - merge-conflict: `oma/integration`에 머지하다 충돌 (머지는 취소됨, conflictFiles) → 사람이 결정
 * - gate-failed: 테스트·리뷰 게이트 불통과 또는 worktree 문제 → 사람이 결정
 * - role-error: 역할 파일에 오류(orchestrator 여럿, 이름 중복, 잘못된 kind 등)가 있어 배정 중지
 * - runner-unavailable: 역할의 러너(headless·mcp)를 아직 쓸 수 없음 (D51)
 * - plan-invalid: planner가 쓴 기준 목록·Task 그래프가 한 번 고친 뒤에도 검사를 통과하지 못함 → 사람
 * - specialist-needed: 계획이 오피스에 없는 전문가 역할을 씀 → 대신 맡을 역할로 보냄 (전문가 추가는 D84)
 * - awaiting-approval: 등급 L 계획 미리보기 — 사용자가 승인할 때까지 배정하지 않음 (D89)
 * - goal-escalated: 진전이 없고 재계획 상한을 넘음 등 → 사람 (H7c, escalation 코드)
 * - contract-review: 계약을 쓰고 멈춤 → 리뷰어·리더·사용자가 승인하면 구현 지시를 다시 보냄 (H7c)
 * - role-changed: 역할 파일이 SaturnLoft 밖에서 바뀜 → 사람이 한 번 확인할 때까지 그 역할에 배정하지 않음 (sec-25 S25-2)
 * - conflict-hold: 다른 하네스와의 충돌로 보류 (담당이 외부 사용 중·승인 모드, 메인 트리 점유 등. 충돌 탭)
 */
export type TaskAttention =
  | 'no-agent-for-role'
  | 'agent-busy'
  | 'agent-blocked'
  | 'dispatch-failed'
  | 'no-result-file'
  | 'herdr-missing'
  | 'stalled'
  | 'approval-waiting'
  | 'needs-human'
  | 'budget-stop'
  | 'rate-limited'
  | 'merge-conflict'
  | 'gate-failed'
  | 'role-error'
  | 'conflict-hold'
  | 'runner-unavailable'
  | 'plan-invalid'
  | 'specialist-needed'
  | 'awaiting-approval'
  | 'goal-escalated'
  | 'contract-review'
  | 'role-changed'
  | 'protected-review'
  /** dev2-56 (qa-38 B1): a team made outside the app, never OK'd — nothing is sent until the user says [맡기기] */
  | 'team-approval';

/** 대시보드 "주의 필요"에 올리는 하네스 알림 */
export const HUMAN_ATTENTIONS: readonly TaskAttention[] = ['needs-human', 'merge-conflict', 'gate-failed', 'approval-waiting', 'stalled', 'budget-stop', 'plan-invalid', 'awaiting-approval', 'goal-escalated', 'contract-review', 'role-changed', 'protected-review'];

/**
 * 쓰기 Task가 running인 동안의 단계 (H4, worktree가 있을 때만):
 * work(담당이 작업) → test(오피스 테스트 명령) → review(리뷰 역할 Task) → merge(`oma/integration`에 머지) → done
 */
export type TaskPhase = 'work' | 'test' | 'review' | 'merge';

/** 하네스가 만들고 그래프 뷰가 그리는 작업 단위. */
export interface Task {
  id: string;
  title: string;
  /** 먼저 끝나야 하는 Task id 목록 */
  deps: string[];
  /** 담당 agentId */
  assignee?: string;
  status: TaskStatus;
  detail?: string;

  // ─── 오피스 하네스 (.oma/) — 외부 하네스 Task에는 없다 ───
  /** 오피스 id (이 값이 있으면 오피스 하네스 Task) */
  office?: string;
  /** 역할 태그 (`.oma/roles/<role>.md`) */
  role?: string;
  /** 한 문장 목표 (없으면 title) */
  goal?: string;
  /** 어디서 온 목표인지 (chat = Master 대화의 [목표로 보내기], plan-11 §3) */
  origin?: 'chat';
  /** 이 Task를 만든 목표 하나 (runtime.plan 한 번 = 한 묶음; id = 그 묶음의 첫 Task id). 작업 화면 목표 판이 이걸로 묶는다 */
  goalBatch?: { id: string; goal: string; /** display title (qa-28 N1, `goalTitle(goal)`) */ title?: string };
  /** 건드릴 영역 / 건드리지 않을 영역 */
  scope?: string;
  /** 검증 가능한 완료 기준 */
  doneCriteria?: string;
  /** 작업 경로 (쓰기 Task: `<repo>.oma-wt/<담당>/` 절대 경로) */
  worktree?: string;
  /** 쓰기 Task의 브랜치 (`oma/<taskId>`) */
  branch?: string;
  /** running 중 단계 (worktree가 있는 쓰기 Task) */
  phase?: TaskPhase;
  /** 테스트 게이트 결과 (출력 끝부분) */
  test?: TaskTestResult;
  /** 이 Task를 검토하는 리뷰 Task id (`review-<id>`) */
  reviewTask?: string;
  /** 리뷰 Task: 검토 대상 쓰기 Task id */
  reviewOf?: string;
  /** 리뷰 판정 (`Blocking: none` → 0, `Blocking: <n>` → n, 줄이 없으면 null) */
  review?: { blocking: number | null; taskId: string };
  /** merge-conflict일 때 충돌한 파일 */
  conflictFiles?: string[];
  /** `oma/integration`에 머지한 커밋 (머지 커밋 해시) */
  mergedAs?: string;
  /** 지시를 보낸 횟수 */
  attempts?: number;
  /** 저장소 기준 상대 경로 (`.oma/tasks/<agent>-<N>.md`) */
  instructionPath?: string;
  /** 저장소 기준 상대 경로 (`.oma/tasks/<agent>-<N>-result.md`) */
  resultPath?: string;
  /** 담당 herdr 이름 (`<접두사>-<역할>`) */
  assigneeName?: string;
  /** 이 Task를 실행한 러너 (D51, 화면 "dev · herdr") */
  runner?: RunnerId;
  attention?: TaskAttention;
  /** 사람이 읽을 사유 (attention·실패) */
  reason?: string;
  /** reason의 메시지 코드 (웹이 지금 언어로 그린다) */
  reasonMsg?: Msg;
  /** 결과 파일 앞부분 (~20줄) */
  summary?: string;
  /** 결과 파일이 없을 때 모은 pane 출력 (마지막 80줄) */
  fallbackOutput?: string;
  /** 같은 기능 태그 (컨텍스트 정책: 같은 기능의 후속 Task면 정리하지 않음) */
  feature?: string;

  // ─── 목표 분해 (plan-12 §3, D81/D82) — planner가 만든 Task에만 있다. 있으면 지시 파일이 계획 템플릿을 쓴다 ───
  /** 덮는 기준 id (`c<n>`) */
  covers?: string[];
  /** 이 Task가 쓸 수 있는 저장소 기준 glob. 쓰기 Task면 게이트가 바뀐 파일 ⊆ owns를 확인한다 */
  owns?: string[];
  /** 참고할 영역 glob */
  reads?: string[];
  size?: PlanTaskSize;
  effort?: PlanEffort;
  /** 남이 쓰는 인터페이스를 바꿈 */
  changesInterface?: boolean;
  /** 구현 전 계약 단계 */
  contract?: boolean;
  /** 도구·출처 안내 (지시 4요소) */
  toolsHint?: string;
  /** 2층 결과 외에 더 낼 것 (역할 produces 등) */
  outputFormat?: string;
  /** 기준 목록·원장의 목표 id (`g-…`)와 계획 판 */
  planGoalId?: string;
  planRev?: number;
  /** plan = 목표 → 기준 목록·Task 그래프를 쓰는 계획 Task, replan = 진전이 없을 때 다시 계획 (H7b/H7c) */
  kind?: 'plan' | 'replan';
  /** 계획 Task: 검사 실패 뒤 고쳐 달라고 다시 보낸 횟수 (최대 1) */
  planRepairs?: number;
  /** how many times the user rejected this task's change (P2) — subtracted from attempts for replan/escalation (qa-26 N3) */
  userRejects?: number;
  /** dev2-51 (qa-35 N1): the command the user said no to from the app — the task is held (no silent retry); the "try another way" note starts with it */
  deniedCommand?: string;
  /** 계획이 고른 역할이 오피스에 없어 다른 역할로 보냈을 때 원래 역할 */
  plannedRole?: string;
  /** 사용자가 고친 계획 Task — 재계획이 바꾸지 않는다 */
  pinnedByUser?: boolean;
  /** 계약 단계 (H7c): 담당이 쓴 계약 파일 (저장소 기준) · 승인됨 */
  contractPath?: string;
  contractApproved?: boolean;
  /** 계약 리뷰 Task: 대상 Task id */
  contractOf?: string;
  /** 자동 리뷰가 확인한 기준 — 이 Task가 머지될 때만 통과로 (실패·재시도·재계획으로 빠지면 버린다) */
  reviewConfirm?: { ids: string[]; by: string };
  /** owns 밖에서 바뀐 파일 (게이트가 찾음 → 리뷰 + 사람, 자동 머지 안 함) */
  ownsViolation?: string[];
  /** P2 거절 되돌리기가 실패 (D106) → [브랜치 버리고 처음부터 다시] */
  revertFailed?: boolean;
  /** dev2-44 (qa-29 B2): uncommitted changes this task left in its worktree, kept on their own branch when the role's next task started */
  kept?: { branch: string; files: number; at: number };
  /** 테스트 게이트가 본 브랜치 끝 커밋 (S27-5) — 머지 때 다르면 머지하지 않는다 */
  testedHead?: string;
  /** protected-review에서 사용자가 보는 커밋 (S27-5) — diff·승인이 이 커밋에 묶인다 */
  gatedHead?: string;
  /** Codex 화면 결과 표시의 nonce (S27-3) — 이 배정의 지시가 `=== RESULT <nonce> ===`를 안내했을 때만 */
  screenNonce?: string;
  /** 바뀐 P2 보호 파일 (`package.json`, D101) — 실패가 아니라 사용자 확인 대기 (protected-review), 자동 머지 안 함 */
  gatedFiles?: string[];
  /** 사람이 고정한 담당 herdr 이름 (`<접두사>-<역할>` 또는 `<접두사>-<역할>-<n>`) */
  pin?: string;
  /** 이 Task에서 실패한 담당 herdr 이름 (순서대로, 재시도 판단용) */
  failedOn?: string[];
  /** 다음 배정에서 피할 담당 (다른 담당에게 재시도) */
  avoid?: string[];
  /** 다음 지시에 붙일 지난 실패 사유 */
  lastFailure?: string;
  /** approval-waiting일 때 담당 화면 끝부분 (~20줄) */
  screenTail?: string;
  /** epoch ms */
  createdAt?: number;
  startedAt?: number;
  endedAt?: number;
  /** 바뀔 때마다 1씩 오르는 판 번호 (웹: 더 오래된 PATCH 응답이 새 WS 갱신을 덮지 않게) */
  rev?: number;
}

export interface TaskTestResult {
  ok: boolean;
  /** 테스트 명령 (빈 문자열 = 없음 → 통과로 본다) */
  command: string;
  /** 종료 코드 (시간 초과·실행 실패면 null) */
  code: number | null;
  timedOut?: boolean;
  /** 출력 끝부분 (~40줄) */
  tail: string;
  ms: number;
  /**
   * dev2-57 (qa-39 B1): the command itself couldn't run (exit 127 / 126, or the shell couldn't start it) — a setup problem on
   * this computer, not a failing test. tool = the missing program when the output names it (`sh: npm: command not found`)
   */
  cantRun?: { tool?: string };
}

/** 오피스 하네스 런타임 상태 */
export interface HarnessRuntimeState {
  officeId: string;
  /**
   * locked: 다른 SaturnLoft 서버가 `.oma/lock`을 잡고 있어 이 서버는 이 오피스를 돌리지 않는다 (lockedBy).
   * stopped: 이 서버가 런타임을 내렸다 (예: 도는 중에 `.oma/`가 커밋됨 — qa-23 M8). 웹은 이 오피스의 런타임을 지운다
   */
  state: 'running' | 'paused' | 'locked' | 'stopped';
  prefix: string;
  /** Harness.plan()을 하는 하네스 id (noop 또는 OMA_HARNESS) */
  planner: string;
  /** herdr를 찾지 못함 → 지시를 보낼 수 없음 */
  herdrMissing?: boolean;
  budget?: HarnessBudget;
  /** 레이트리밋 쿨다운 중인 종류 */
  limits?: HarnessLimit[];
  /** 승인 대기 게이트 수 */
  gatesPending?: number;
  /** worktree 병렬 (git 저장소이고 커밋이 있으면 true) */
  worktrees?: boolean;
  /** 역할 설정 오류 (있으면 새 배정 중지. 경고는 넣지 않는다) */
  roleErrors?: string[];
  /** `.oma/config.json`의 orchestration이 사용자가 승인한 값과 다름 → 승인 전까지 쓰지 않는다 (sec-25 S25-4) */
  orchestrationPending?: Partial<HarnessOrchestration>;
  /** state가 locked일 때 잠금을 잡은 서버 */
  lockedBy?: HarnessLock;
  /** 이어받기 진행 (dev-73) */
  takeover?: HarnessTakeoverView;
  /** D78 (dev-79): when this server reconnected the approved team by itself (the web shows "reconnected [Stop]") */
  reconnectedAt?: number;
  /** dev2-56 (qa-38 B1): a team made outside the app, never OK'd — no work goes out until the user's [맡기기] */
  teamApproval?: true;
}

export type GateKind = 'merge-main' | 'push' | 'pr';
export type GateStatus = 'pending' | 'approved' | 'rejected';

/** 사람 승인 게이트 (`.oma/tasks/gates.json`) */
export interface Gate {
  id: string;
  office: string;
  kind: GateKind;
  /** 이 게이트에 들어간 Task (merge-main: 통합 브랜치에 머지된 Task) */
  taskIds: string[];
  /** 한 줄 요약 (한국어) */
  summary: string;
  summaryMsg?: Msg;
  status: GateStatus;
  createdAt: number;
  decidedAt?: number;
  /** 거절 사유, 또는 승인을 실행하지 못한 이유 (pending 유지) */
  reason?: string;
  reasonMsg?: Msg;
  detail?: GateDetail;
}

export interface GateDetail {
  /** 대상 (merge-main: `oma/integration` → 기본 브랜치) */
  from: string;
  to: string;
  commits: { short: string; subject: string }[];
  files: { path: string; added: number; deleted: number }[];
  tests: { taskId: string; ok: boolean; command: string; tail: string }[];
  reviews: { taskId: string; blocking: number | null }[];
  /**
   * qa-23 M5: the integration branch also carries work that wasn't approved — commits left from an earlier harness
   * (leftover) and/or work from rejected merge-main gates. Approving would merge it too → the UI offers "Discard integration"
   */
  carried?: IntegrationCarried;
}

/**
 * gate tests that ran a command (qa-29 N6): with no test command the test step passes with an empty command — that is
 * "no test command", never "tests 1/1 passed"
 */
export function ranTests<T extends { command: string }>(tests: readonly T[]): T[] {
  return tests.filter((x) => x.command.trim() !== '');
}

/** every test record is a "no test command" pass */
export function noTestCommand(tests: readonly { command: string }[]): boolean {
  return tests.length > 0 && ranTests(tests).length === 0;
}

/** work sitting in `oma/integration` that no one approved (qa-23 M5) */
export interface IntegrationCarried {
  /** commits ahead of the default branch when it was noticed */
  commits: number;
  /** rejected merge-main gates whose work is still in integration */
  gates: string[];
  /** integration already had commits when this runtime started (earlier harness / earlier session) */
  leftover: boolean;
}

/** GET /api/offices/:id/integration — what "Discard integration" would park (nothing is deleted) */
export interface IntegrationPreview {
  from: string;
  to: string;
  commits: { short: string; subject: string }[];
  files: { path: string; added: number; deleted: number }[];
  /** the branch the current integration content is kept in (`oma/parked-…`) */
  parkAs: string;
  carried?: IntegrationCarried;
  /** running write tasks block a discard (their branches start from the current integration) */
  busy: number;
}

/**
 * 오피스 일일 예산 (오늘 = 서버 로컬 날짜).
 * - none: 상한 없음 (경고만 없음) / ok / warning: 80%↑ / stop: 100%↑ → 새 배정 중지
 */
export interface HarnessBudget {
  todayUsd: number;
  limitUsd: number | null;
  state: 'none' | 'ok' | 'warning' | 'stop';
}

/** 계정 레이트리밋 쿨다운 (종류 전체) */
export interface HarnessLimit {
  kind: 'claude' | 'codex';
  /** epoch ms */
  until: number;
  reason: string;
  reasonMsg?: Msg;
}

/** GET /api/offices/:id/tasks */
export interface OfficeTasks {
  runtime: HarnessRuntimeState;
  tasks: Task[];
  /** 계획한 목표들 (plan-12) */
  goals?: HarnessGoal[];
}

/** PATCH /api/offices/:id/tasks/:taskId (실행 중인 Task는 편집 불가) */
export interface TaskPatch {
  title?: string;
  goal?: string;
  scope?: string;
  doneCriteria?: string;
  role?: string;
  deps?: string[];
  /** queued = 다시 대기열로 (실패·건너뜀 → 재실행), skipped = 건너뛰기 */
  status?: 'queued' | 'skipped';
  /** status: 'queued'와 함께: 마지막 담당을 피해서 다른 담당에게 */
  otherAgent?: boolean;
  /** 담당 고정 (null = 고정 해제). `<접두사>-<역할>` 또는 `<접두사>-<역할>-<n>` */
  assigneeName?: string | null;
  feature?: string;
}

/** GET /api/offices/:id/tasks/:taskId/files — 지시·결과 파일 (읽기 전용) */
export interface TaskFiles {
  instruction?: { path: string; text: string };
  result?: { path: string; text: string };
  /** `…-detail.md` next to the result (2-layer result, D45) — only when it exists */
  detail?: { path: string; text: string };
}

/**
 * qa-29 N7: finished work that is in the integration branch but not yet added to the project — some task was merged
 * (`mergedAs`) and no approved merge-main gate includes it. "Done" is only said after that approval.
 */
export function awaitingMainMerge(tasks: readonly Task[], gates: readonly Gate[]): boolean {
  return tasks.some((t) => !!t.mergedAs && !gates.some((g) => g.kind === 'merge-main' && g.status === 'approved' && g.taskIds.includes(t.id)));
}
