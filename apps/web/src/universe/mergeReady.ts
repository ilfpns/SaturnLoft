import type { Gate, Task } from '@oma/shared';

/** a goal's own work (not a plan, review or contract task) */
const work = (t: Task) => !t.kind && !t.reviewOf && !t.contractOf;
/** which goal a task belongs to: the planned goal, else its goal batch (a direct goal) */
const goalKey = (t: Task): string | undefined => t.planGoalId ?? t.goalBatch?.id;

/**
 * qa-38 B4 / dev-94: a merge card asks only once every work task of the goals in this merge is finished (done or dropped),
 * the same rule the runtime uses for the chat's "merge.waiting" line. A task with no goal doesn't hold the merge back
 */
export function mergeReady(gate: Pick<Gate, 'taskIds'>, tasks: readonly Task[]): boolean {
  const goals = new Set(gate.taskIds.flatMap((id) => {
    const t = tasks.find((x) => x.id === id);
    const k = t && goalKey(t);
    return k ? [k] : [];
  }));
  if (!goals.size) return true;
  return !tasks.some((t) => work(t) && t.status !== 'done' && t.status !== 'skipped' && goals.has(goalKey(t) ?? ''));
}
