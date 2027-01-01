import type { Gate, InboxItem, Task, TaskAttention } from '@oma/shared';

/**
 * 작업 보드 (brief-10 §3-6, 순수 함수): Task 상태 → 보드 열, 작업 상세 진행 단계 타임라인.
 * 서버 데이터 모델은 그대로 — 열·단계는 웹에서 정한다.
 */

export type BoardColumn = 'todo' | 'doing' | 'approval' | 'done';
export const BOARD_COLUMNS: readonly BoardColumn[] = ['todo', 'doing', 'approval', 'done'];

/** 사람이 직접 답하거나 넘겨받아야 하는 알림 → "내 승인 필요" 열 */
export const NEEDS_ME: ReadonlySet<TaskAttention> = new Set(['approval-waiting', 'needs-human', 'protected-review']);

/** held on the user (an answer, an approval, a look): not "the team is working" (dev2-59) */
const HELD: ReadonlySet<TaskAttention> = new Set([...NEEDS_ME, 'agent-blocked', 'team-approval', 'stalled', 'gate-failed', 'merge-conflict', 'role-changed', 'plan-invalid']);
export type TeamActivity = 'working' | 'needsYou' | 'idle';
/**
 * dev2-59 (qa-40 m2): what the Tasks header pill says while the team runs. "Working" only while a task really moves
 * (running, or queued to start) and is not held on the user; failed or held work with nothing moving is "needs you";
 * otherwise the team is idle
 */
export function teamActivity(tasks: readonly Pick<Task, 'id' | 'status' | 'attention' | 'deps'>[], gatesPending = 0): TeamActivity {
  const failed = new Set(tasks.filter((x) => x.status === 'failed').map((x) => x.id));
  const live = tasks.filter((x) => x.status === 'running' || x.status === 'queued' || x.status === 'pending');
  // queued / pending behind a failed task isn't moving either
  const moving = (x: (typeof live)[number]) => (!x.attention || !HELD.has(x.attention)) && (x.status === 'running' || !x.deps.some((d) => failed.has(d)));
  if (live.some(moving)) return 'working';
  if (gatesPending > 0 || live.length > 0 || tasks.some((x) => x.status === 'failed')) return 'needsYou';
  return 'idle';
}

/**
 * 대기·막힘(pending/queued) → 할 일, running → 진행 중, 실패 → 진행 중(빨강 줄),
 * 사람 승인·답을 기다림(NEEDS_ME) → 내 승인 필요, done/skipped → 끝남.
 */
/** dev2-57 (qa-39 A1): its test gate failed or couldn't run — a failure to fix, not something to approve */
/** the test command couldn't run at all (dev2-57): a setup problem, not a failed check */
export const SETUP_CODES: ReadonlySet<string> = new Set(['task.testCantRun', 'task.testCantRunCmd']);
export const testCantRun = (task: Pick<Task, 'status' | 'test' | 'reasonMsg'>): boolean => task.status === 'failed' && (!!task.test?.cantRun || (!!task.reasonMsg && SETUP_CODES.has(task.reasonMsg.code)));
const TEST_CODES: ReadonlySet<string> = new Set(['task.testFailed', 'task.testTimeout', 'task.testCantRun', 'task.testCantRunCmd']);
export const testGateFailed = (task: Pick<Task, 'status' | 'test' | 'reasonMsg'>): boolean => task.status === 'failed' && (task.test?.ok === false || (!!task.reasonMsg && TEST_CODES.has(task.reasonMsg.code)));

export function boardColumn(task: Task): BoardColumn {
  if (task.status === 'done' || task.status === 'skipped') return 'done';
  // qa-39 A1: a failed test gate sits with the failed work (red, first in "doing"), never in "approval"
  if (testGateFailed(task)) return 'doing';
  if (task.attention && NEEDS_ME.has(task.attention)) return 'approval';
  // a contract the user is asked to confirm before work starts (an inbox item, qa-29 N2)
  if (task.attention === 'contract-review' && task.status === 'pending') return 'approval';
  if (task.status === 'running' || task.status === 'failed') return 'doing';
  return 'todo';
}

export interface Board {
  columns: Record<BoardColumn, Task[]>;
  /** 승인 대기 게이트 (main 머지·push·PR) — "내 승인 필요" 열 맨 위 */
  gates: Gate[];
  /** goals stopped for the user (server inbox `goal-escalated`): no task card of their own, so a card in "approval" (qa-29 N2) */
  goals: InboxItem[];
}

/** 열마다 최근 것 먼저 (끝남은 끝난 순, 나머지는 만든 순서 — 할 일은 먼저 만든 것부터) */
export function buildBoard(tasks: readonly Task[], gates: readonly Gate[] = [], inbox: readonly InboxItem[] = []): Board {
  const columns: Record<BoardColumn, Task[]> = { todo: [], doing: [], approval: [], done: [] };
  for (const t of tasks) columns[boardColumn(t)].push(t);
  const created = (t: Task) => t.createdAt ?? 0;
  columns.todo.sort((a, b) => created(a) - created(b));
  columns.doing.sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed') || (b.startedAt ?? 0) - (a.startedAt ?? 0));
  columns.approval.sort((a, b) => created(a) - created(b));
  columns.done.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  return {
    columns,
    gates: gates.filter((g) => g.status === 'pending').sort((a, b) => a.createdAt - b.createdAt),
    goals: inbox.filter((i) => i.kind === 'goal-escalated').sort((a, b) => a.since - b.since),
  };
}

/**
 * 열 머리 개수 (게이트 포함). "approval" counts what the server inbox counts (qa-29 N2): cards that belong to one inbox
 * item (2 tasks failed for the same reason) count once, so the column agrees with the Tasks badge and the rail
 */
export function columnCount(board: Board, col: BoardColumn, inbox: readonly InboxItem[] = []): number {
  if (col !== 'approval') return board.columns[col].length;
  const keys = new Set<string>();
  for (const g of board.gates) keys.add(inbox.find((i) => i.link?.kind === 'gate' && i.link.id === g.id)?.id ?? `gate:${g.id}`);
  for (const t of board.columns.approval) keys.add(inbox.find((i) => i.taskIds?.includes(t.id))?.id ?? `task:${t.id}`);
  for (const g of board.goals) keys.add(g.id);
  return keys.size;
}

/** the task to open for an escalated goal: its newest plan / replan task, else its newest task */
export function goalTaskId(tasks: readonly Task[], goalId: string | undefined): string | undefined {
  if (!goalId) return undefined;
  const mine = tasks.filter((t) => t.planGoalId === goalId);
  const newest = (l: Task[]) => l.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0]?.id;
  return newest(mine.filter((t) => t.kind)) ?? newest(mine);
}

// ─── 작업 상세: 진행 단계 ────────────────────────────────────

export type StepId = 'assigned' | 'work' | 'test' | 'review' | 'merge';
/** skipped: nothing to do for this step (merge of a task that changed nothing, qa-25 C1) */
export type StepState = 'done' | 'failed' | 'current' | 'todo' | 'skipped';

export interface TimelineStep {
  id: StepId;
  state: StepState;
  /** 아는 시각만 (epoch ms) */
  ts?: number;
  /** failed because the user said no (P2 reject) — "rejected by you", not a failed check (qa-26 N2) */
  byUser?: true;
  /** stopped before merging because it changed files outside its area (owns) — its own status, not "merge failed" (qa-28 N4) */
  outside?: true;
  /** the test command never ran (npm not found…): "테스트를 돌리지 못했어요", not "검사(테스트) 실패" (qa-40 m2) */
  cantRun?: true;
}

/** the user rejected this task's change (P2 protected file): not a test / gate failure (qa-26 N2) */
export const USER_REJECT_CODES: ReadonlySet<string> = new Set(['task.protectedRejected', 'task.protectedReverted', 'task.protectedRevertFailed']);
export const rejectedByUser = (task: Pick<Task, 'status' | 'reasonMsg'>) => task.status === 'failed' && !!task.reasonMsg && USER_REJECT_CODES.has(task.reasonMsg.code);
/** the runtime didn't merge it: it changed files outside the role's `owns` area (qa-28 N4) */
export const outsideArea = (task: Pick<Task, 'status' | 'reasonMsg'>) => task.status === 'failed' && task.reasonMsg?.code === 'task.ownsViolation';

const WRITE_STEPS: readonly StepId[] = ['assigned', 'work', 'test', 'review', 'merge'];
const PLAIN_STEPS: readonly StepId[] = ['assigned', 'work'];

/** 실패한 단계: 병합 충돌 → 합치기, 테스트 게이트 → 검사, 리뷰 차단 → 리뷰, 그 밖 → 작업 */
function failedStep(task: Task): StepId {
  if (task.attention === 'merge-conflict' || rejectedByUser(task)) return 'merge';
  if (task.test?.ok === false) return 'test';
  // gate-failed after passing tests (owns / protected-file stop) stopped the merge, not the check (qa-26 N2)
  if (task.attention === 'gate-failed') return task.test?.ok ? 'merge' : 'test';
  if (task.review && task.review.blocking !== null && task.review.blocking > 0) return 'review';
  return 'work';
}

/**
 * 맡김 → 작업 완료 → 검사 → 리뷰 → 합치기. worktree 없는(브랜치 없는) Task는 맡김 → 작업 완료만.
 * 끝난 Task는 실제로 거친 단계만 (검사 기록이 없으면 검사, 리뷰 기록이 없으면 리뷰를 빼다 — qa-23 C1: 리뷰 역할이 없는데 "리뷰 — 완료").
 * 지난 단계 done, 지금 단계 current(실패면 failed), 앞으로 todo.
 */
export function taskTimeline(task: Task): TimelineStep[] {
  const ended = task.status === 'done' || task.status === 'skipped';
  const ids = task.branch ? WRITE_STEPS.filter((id) => !ended || (id !== 'test' && id !== 'review') || (id === 'test' ? !!task.test : !!task.review || !!task.reviewTask)) : PLAIN_STEPS;
  let at: number; // 지금 단계 위치 (ids.length = 모두 끝남)
  let failed = false;
  // a held task (pending at a later phase, e.g. a protected-file review before merge) is at that step, not "handed off" (qa-26 N1)
  if (task.status === 'pending' && task.phase && ids.includes(task.phase)) at = ids.indexOf(task.phase);
  else if (task.status === 'pending' || task.status === 'queued') at = 0;
  else if (task.status === 'done' || task.status === 'skipped') at = ids.length;
  else if (task.status === 'failed') {
    at = Math.max(1, ids.indexOf(failedStep(task)));
    failed = true;
  } else {
    const phase = task.phase ?? 'work';
    at = Math.max(1, ids.indexOf(phase));
  }
  // 끝났는데 합친 기록이 없는 쓰기 Task (건너뜀 등) → 합치기는 아직
  if (at === ids.length && task.branch && !task.mergedAs) at = ids.length - 1;
  const doneAll = task.status === 'done' || task.status === 'skipped';
  // finished with no commits ahead: there is nothing to merge, so the merge step is skipped, not "not yet"
  const nothingToMerge = task.status === 'done' && task.reasonMsg?.code === 'task.noChanges' && !task.mergedAs;
  return ids.map((id, i): TimelineStep => {
    if (id === 'merge' && nothingToMerge) return { id, state: 'skipped' };
    const state: StepState = i < at ? 'done' : i === at ? (failed ? 'failed' : doneAll ? 'todo' : 'current') : 'todo';
    // 시각: 맡김 = 보낸(없으면 만든) 시각, 실패한 단계·마지막으로 끝난 단계 = 끝난 시각
    const ts = id === 'assigned' ? (task.startedAt ?? task.createdAt) : state === 'failed' || (state === 'done' && i === at - 1 && doneAll) ? task.endedAt : undefined;
    const byUser =
      state === 'failed' && rejectedByUser(task)
        ? { byUser: true as const }
        : state === 'failed' && outsideArea(task)
          ? { outside: true as const }
          : state === 'failed' && id === 'test' && testCantRun(task)
            ? { cantRun: true as const }
            : {};
    return ts !== undefined && state !== 'todo' && state !== 'current' ? { id, state, ts, ...byUser } : { id, state, ...byUser };
  });
}
