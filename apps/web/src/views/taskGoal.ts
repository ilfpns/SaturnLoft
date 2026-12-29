import type { Task, TaskPhase } from '@oma/shared';
import { blockGoal } from './blockModel.ts';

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
  /** 0..1 average task progress */
  progress: number;
  /** filled cells of GOAL_CELLS */
  cells: number;
}

export function taskProgress(x: Pick<Task, 'status' | 'phase'>): number {
  if (x.status === 'done' || x.status === 'skipped') return 1;
  if (x.status === 'running') return x.phase ? PHASE[x.phase] : 0.25;
  return 0;
}

export function goalPanel(tasks: readonly Task[]): GoalPanel | undefined {
  const goal = blockGoal(tasks);
  if (!goal || goal.total === 0) return undefined;
  const main = tasks.filter((x) => !x.reviewOf);
  const mine = main.filter((x) => (x.goal ?? x.title) === goal.title);
  const list = mine.length ? mine : main;
  const progress = list.reduce((n, x) => n + taskProgress(x), 0) / list.length;
  return {
    title: goal.title,
    total: list.length,
    done: list.filter((x) => x.status === 'done' || x.status === 'skipped').length,
    running: list.filter((x) => x.status === 'running').length,
    progress,
    cells: Math.round(progress * GOAL_CELLS),
  };
}
