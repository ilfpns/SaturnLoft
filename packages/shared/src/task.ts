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
  | 'rate-limited';

/** 대시보드 "주의 필요"에 올리는 하네스 알림 */
export const HUMAN_ATTENTIONS: readonly TaskAttention[] = ['needs-human', 'approval-waiting', 'stalled', 'budget-stop'];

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
  /** 건드릴 영역 / 건드리지 않을 영역 */
  scope?: string;
  /** 검증 가능한 완료 기준 */
  doneCriteria?: string;
  worktree?: string;
  branch?: string;
  /** 지시를 보낸 횟수 */
  attempts?: number;
  /** 저장소 기준 상대 경로 (`.oma/tasks/<agent>-<N>.md`) */
  instructionPath?: string;
  /** 저장소 기준 상대 경로 (`.oma/tasks/<agent>-<N>-result.md`) */
  resultPath?: string;
  /** 담당 herdr 이름 (`<접두사>-<역할>`) */
  assigneeName?: string;
  attention?: TaskAttention;
  /** 사람이 읽을 사유 (attention·실패) */
  reason?: string;
  /** 결과 파일 앞부분 (~20줄) */
  summary?: string;
  /** 결과 파일이 없을 때 모은 pane 출력 (마지막 80줄) */
  fallbackOutput?: string;
  /** 같은 기능 태그 (컨텍스트 정책: 같은 기능의 후속 Task면 정리하지 않음) */
  feature?: string;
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
}

/** 오피스 하네스 런타임 상태 */
export interface HarnessRuntimeState {
  officeId: string;
  state: 'running' | 'paused';
  prefix: string;
  /** Harness.plan()을 하는 하네스 id (noop 또는 OMA_HARNESS) */
  planner: string;
  /** herdr를 찾지 못함 → 지시를 보낼 수 없음 */
  herdrMissing?: boolean;
  budget?: HarnessBudget;
  /** 레이트리밋 쿨다운 중인 종류 */
  limits?: HarnessLimit[];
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
}

/** GET /api/offices/:id/tasks */
export interface OfficeTasks {
  runtime: HarnessRuntimeState;
  tasks: Task[];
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
}
