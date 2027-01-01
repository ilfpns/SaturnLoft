import type { Gate, Task, TaskPhase } from '@oma/shared';
import { blockGoal, currentBatch, stoppedByUser } from './blockModel.ts';

/**
 * Tasks page goal panel v2 (brief-27 §3-6, pure): the current goal, how many tasks the lead split it into,
 * the average task progress (finished = 100 %, a running task counts by its stage) and a 40-cell bar.
 */
/** ticks in the goal panel bar (brief-27 §3-8) */
export const GOAL_CELLS = 80;
const PHASE: Record<TaskPhase, number> = { work: 0.25, test: 0.5, review: 0.75, merge: 0.9 };

export interface GoalPanel {
  title: string;
  total: number;
  done: number;
  running: number;
  /** 0..1 average task progress (≤ 0.95 while work is left and the merged part isn't in main — brief-34 §3-7; all done = 1, dev-90) */
  progress: number;
  /** filled cells of GOAL_CELLS */
  cells: number;
  /** the lead is still planning (only the plan task exists so far) */
  planning?: boolean;
  /** qa-40 m8: the plan task failed and nothing is planning any more (no stale "planning" line) */
  planFailed?: true;
  /** a lead (plan task) actually split this goal — else it went as it is (qa-27 B2: no "Master split it") */
  split: boolean;
  /** what comes next: the work is done but waits for the user's merge into main */
  next?: 'merge-approval';
  /** dev2-55: the user stopped the goal (dropped its last open task); done / progress count only the work really done */
  stopped?: true;
  /** dev-90 (qa-40 m3): dropped tasks, left out of done, total and progress ("2/2 끝 · 1개 뺌") */
  dropped?: number;
}

export function taskProgress(x: Pick<Task, 'status' | 'phase'>): number {
  if (x.status === 'done' || x.status === 'skipped') return 1;
  if (x.status === 'running') return x.phase ? PHASE[x.phase] : 0.25;
  return 0;
}

/** what the panel knows about merge-main gates: the gate list (Tasks page, store) or at least how many wait */
export interface GoalGates {
  gates?: readonly Gate[] | undefined;
  gatesPending?: number | undefined;
}

/**
 * qa-26 M1 / brief-34 §3-7: a lead-planned goal is its goalBatch (not each task's own `goal`); plan/replan and review tasks
 * aren't counted; waiting tasks stay in the denominator. Work merged only into the integration branch keeps the goal at
 * ≤ 95% with "next: merge — your approval"; 100% only once a merge-main gate with those tasks was approved
 */
export function goalPanel(tasks: readonly Task[], g: GoalGates = {}): GoalPanel | undefined {
  const goal = blockGoal(tasks);
  if (!goal || goal.total + (goal.dropped ?? 0) === 0) return undefined;
  const main = tasks.filter((x) => !x.reviewOf);
  const batch = currentBatch(main);
  let list: Task[];
  let planning = false;
  let planFailed = false;
  if (batch) {
    planning = batch.work.length === 0;
    const plans = batch.all.filter((x) => x.kind === 'plan' || x.kind === 'replan');
    planFailed = planning && plans.some((x) => x.status === 'failed') && !plans.some((x) => x.status === 'running' || x.status === 'queued' || x.status === 'pending');
    list = planning ? batch.all : batch.work;
  } else {
    const mine = main.filter((x) => (x.goal ?? x.title) === goal.title);
    list = mine.length ? mine : main;
  }
  const stopped = !planning && stoppedByUser(list);
  // dev-90 (qa-40 m3): a dropped task is neither done nor left to do; it leaves done, total and progress alike
  const kept = list.filter((x) => x.status !== 'skipped');
  const dropped = planning ? 0 : list.length - kept.length;
  const raw = kept.length ? kept.reduce((n, x) => n + taskProgress(x), 0) / kept.length : 0;
  // merged into the integration branch, but is it in main yet?
  const merged = list.filter((x) => x.mergedAs);
  let onMain = true;
  if (merged.length) {
    if (g.gates) {
      const approved = new Set(g.gates.filter((x) => x.kind === 'merge-main' && x.status === 'approved').flatMap((x) => x.taskIds));
      onMain = merged.every((x) => approved.has(x.id));
    } else onMain = !(g.gatesPending && g.gatesPending > 0);
  }
  const done = kept.filter((x) => x.status === 'done').length;
  // dev-90 (qa-40 c3): a finished count reads 100% (the merge still waiting is said by `next`), never "1/1 · 95%"
  const allDone = kept.length > 0 && done === kept.length;
  const progress = planning ? 0 : onMain || allDone ? raw : Math.min(raw, 0.95);
  return {
    title: goal.title,
    total: planning ? 0 : kept.length,
    done: planning ? 0 : done,
    running: list.filter((x) => x.status === 'running').length,
    progress,
    cells: Math.round(progress * GOAL_CELLS),
    split: batch ? batch.all.some((x) => x.kind === 'plan' || x.kind === 'replan') : list.length > 1,
    ...(planning && !planFailed ? { planning: true } : {}),
    ...(planFailed ? { planFailed: true as const } : {}),
    ...(!planning && !onMain && allDone ? { next: 'merge-approval' as const } : {}),
    ...(stopped ? { stopped: true as const } : {}),
    ...(dropped ? { dropped } : {}),
  };
}
