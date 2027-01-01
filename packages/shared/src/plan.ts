/**
 * 목표 분해 산출물 (plan-12 §3, D81–D85). JSON Schema 원본은 `@oma/harness-core` `schemas/`.
 * planner가 기준 목록(acceptance) → Task 그래프(plan)를 쓰고, 서버가 검증한 뒤 대기열에 넣는다.
 */

/** 노력 등급 (plan-12 §3.3) */
export type EffortTier = 'XS' | 'S' | 'M' | 'L';
export const EFFORT_TIERS: readonly EffortTier[] = ['XS', 'S', 'M', 'L'];

/** 등급별 상한: Task 수 · 동시에 돌 수 있는 전문가 역할 수 · 재계획 횟수 (planner.md 표) */
/** 오피스 하루 상한 (plan-13, sec-25 S25-8): 전문가 추가·재계획. 올리려면 사용자 확인 (홈 설정) */
export const DAILY_CAPS = { specialists: 10, replans: 6 } as const;
export type DailyCaps = { specialists: number; replans: number };

export const TIER_CAPS: Record<EffortTier, { tasks: number; specialists: number; replans: number }> = {
  XS: { tasks: 1, specialists: 0, replans: 0 },
  S: { tasks: 4, specialists: 1, replans: 1 },
  M: { tasks: 10, specialists: 2, replans: 2 },
  L: { tasks: 25, specialists: 3, replans: 3 },
};

/** 기준을 확인하는 방식 */
export type CriterionVerify = 'test' | 'e2e' | 'review' | 'manual';

export interface AcceptanceCriterion {
  /** `c<n>` */
  id: string;
  /** 관찰 가능한 결과 (구현 단계가 아님) */
  text: string;
  verify: CriterionVerify;
  verifyHint?: string;
  /** 검증자(테스트 게이트·리뷰어·사용자)만 바꾼다 */
  passes: boolean;
  /** `taskId:gate|review|user` */
  passedBy?: string;
  /** 사용자가 고정 — 재계획이 문구·확인 방식을 바꾸지 못한다 */
  pinnedByUser?: boolean;
}

/** `oma/acceptance-list/v1` */
export interface AcceptanceList {
  /** `g-<6+ 소문자·숫자>` */
  goalId: string;
  goal: string;
  tier: EffortTier;
  tierReason?: string;
  outOfScope?: string[];
  criteria: AcceptanceCriterion[];
}

/** Task 크기: S ≤30분·파일 ≤5, M ≤90분. L은 없다 (쪼갠다) */
export type PlanTaskSize = 'S' | 'M';

export interface PlanEffort {
  toolCalls?: number;
  minutes?: number;
}

/** Task 그래프의 Task 하나 */
export interface PlanTask {
  id: string;
  title: string;
  role: string;
  /** 덮는 기준 id */
  covers: string[];
  /** 이 Task가 쓸 수 있는 저장소 기준 glob (쓰기 역할은 필수, 읽기 전용 역할은 비움) */
  owns?: string[];
  reads?: string[];
  size: PlanTaskSize;
  effort?: PlanEffort;
  deps: string[];
  /** 남이 쓰는 시그니처·스키마·API를 바꿈 → 그걸 쓰는 Task보다 먼저 */
  changesInterface?: boolean;
  /** 구현 전 계약 단계 */
  contract?: boolean;
  feature?: string;
  objective: string;
  outputFormat?: string;
  toolsHint?: string;
  boundaries: string;
  doneCriteria: string;
}

/** `oma/task-graph/v1` */
export interface TaskGraph {
  goalId: string;
  tier: EffortTier;
  /** 재계획마다 1씩 */
  rev?: number;
  replanReason?: string;
  /** 오피스에 아직 없을 수 있는 카탈로그 역할 (전문가 추가, D84) */
  neededRoles?: string[];
  tasks: PlanTask[];
}

/** stopped: the user dropped the goal's last task (dev2-54) — ended by the user, not done and not stuck */
export type ProgressState = 'planning' | 'preview' | 'running' | 'stalled' | 'replanning' | 'escalated' | 'verifying' | 'done' | 'stopped';
/** 사용자에게 올리는 고정 사유 코드 */
export type EscalationCode = 'replan-cap' | 'criteria-conflict' | 'permission-widen' | 'task-3-fails' | 'budget-80' | 'test-setup';

/** `oma/progress-ledger/v1` — 서버가 tick마다 쓴다 (`.oma/ledger/<goalId>.progress.json`) */
export interface ProgressLedger {
  goalId: string;
  planRev: number;
  criteriaPassed: number;
  criteriaTotal: number;
  merged?: number;
  /** 목표 시작 뒤 Task 완료 + 실패 수 */
  rounds: number;
  /** criteriaPassed·merged가 마지막으로 오른 뒤 지난 rounds */
  stallRounds: number;
  replans: number;
  replanCap?: number;
  failuresByCriterion?: Record<string, number>;
  state: ProgressState;
  next?: { taskId?: string; assignee?: string }[];
  escalation?: EscalationCode | string;
}

/** 목표 진행 카운터 (plan-12 §3.5) */
export interface GoalProgress {
  /** 목표의 Task 완료 + 실패 수 */
  rounds: number;
  /** 기준 통과 수·머지 수가 마지막으로 오른 뒤 지난 rounds */
  stallRounds: number;
  criteriaPassed: number;
  criteriaTotal: number;
  merged: number;
  /** 마지막 재계획 뒤 기준별 실패 */
  failuresByCriterion: Record<string, number>;
}

/** 런타임이 기억하는 목표 하나 (`.oma/tasks/state.json`) — 기준·계획 본문은 `.oma/ledger/<goalId>.*` */
export interface HarnessGoal {
  goalId: string;
  /** the full goal text the planner gets (a chat goal carries "Acceptance criteria the user confirmed in chat: …" after a blank line) */
  goal: string;
  /** display title = `goalTitle(goal)` (qa-28 N1); older state files don't have it */
  title?: string;
  /** 처음 계획 Task id (목표 판의 goalBatch id) */
  planTaskId: string;
  tier?: EffortTier;
  state: ProgressState;
  /** 계획 판 (재계획마다 +1) */
  rev: number;
  replans: number;
  escalation?: EscalationCode;
  /** 계획이 쓰는데 오피스에 없는 역할 */
  neededRoles?: string[];
  /** 지금 도는 계획·재계획 Task */
  planningTaskId?: string;
  /** 진행 카운터 (H7c 바깥 루프) */
  progress?: GoalProgress;
  /** 지표 (재작업·충돌·게이트 실패 등, 로컬에만 — H10 평가용) */
  metrics?: Record<string, number>;
  /** 확정된 기준 목록·Task 그래프 — 서버가 가진 원본 (sec-25 S25-10). `.oma/ledger/*`는 보여 주는 사본일 뿐 */
  acceptance?: AcceptanceList;
  graph?: TaskGraph;
  /** 끝났을 때 사용자 보고 파일 (`.oma/ledger/<goalId>.report.md`) */
  reportPath?: string;
  createdAt: number;
  updatedAt?: number;
}

/**
 * qa-28 N1: what a goal is called on screen — its first non-empty line, spaces collapsed. The rest (e.g. the acceptance criteria a
 * chat goal carries) stays in the instruction only. Every view (task titles, goal card, Master tag, inbox) uses this one form
 */
export function goalTitle(goal: string): string {
  for (const line of goal.split(/\r?\n/)) {
    const s = line.replace(/\s+/g, ' ').trim();
    if (s) return s;
  }
  return '';
}
