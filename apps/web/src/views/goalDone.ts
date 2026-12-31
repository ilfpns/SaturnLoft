import { awaitingMainMerge, goalTitle, type Gate, type Task } from '@oma/shared';
import { blockGoal, currentBatch } from './blockModel.ts';

/**
 * qa-27 U5: "Done: <goal> [See the result]". A project's current goal is done when every counted task finished
 * (lead-planned: the goalBatch work; otherwise the goal's tasks). Key = which goal, so each one is announced once.
 */
export interface GoalDone {
  officeId: string;
  key: string;
  goal: string;
  /** the task whose result to open (the last one that ended) */
  taskId: string;
  /** qa-29 N7: finished, but the merge into the project still waits for approval ("끝났어요. 합치기 승인을 기다려요: <goal>") */
  waiting?: boolean;
  /** dev2-54: the user dropped the goal's last task, so the server stopped the goal ("내가 멈췄어요: <goal>") */
  stopped?: boolean;
}

const finished = (x: Task) => x.status === 'done' || x.status === 'skipped';

/** dev2-54: a goal the user stopped (dropped its last task) — every task finished and one carries the server's stop reason */
export const stoppedByUser = (work: readonly Task[]): boolean => work.length > 0 && work.every(finished) && work.some((x) => x.reasonMsg?.code === 'task.goalStopped');

/** gates per office (when known): a goal whose work is merged but not yet approved into the project is `waiting`, not done (qa-29 N7) */
export function doneGoals(tasks: readonly Task[], gates: Readonly<Record<string, readonly Gate[]>> = {}): GoalDone[] {
  const byOffice = new Map<string, Task[]>();
  for (const x of tasks) if (x.office) byOffice.set(x.office, [...(byOffice.get(x.office) ?? []), x]);
  const out: GoalDone[] = [];
  for (const [officeId, mine] of byOffice) {
    const main = mine.filter((x) => !x.reviewOf);
    const batch = currentBatch(main);
    const work = batch ? batch.work : (() => {
      const g = blockGoal(main);
      return g ? main.filter((x) => (x.goal ?? x.title) === g.title) : [];
    })();
    if (!work.length || !work.every(finished)) continue;
    // display title only (qa-28 N1): a chat goal's criteria never reach the card
    const goal = goalTitle(batch?.goal ?? blockGoal(main)?.title ?? work[0]!.title);
    const last = work.reduce((a, b) => ((b.endedAt ?? 0) >= (a.endedAt ?? 0) ? b : a));
    const waiting = awaitingMainMerge(work, gates[officeId] ?? []);
    const stopped = stoppedByUser(work);
    out.push({ officeId, key: `${officeId}:${batch?.id ?? goal}:${work.length}${waiting ? ':waiting' : ''}${stopped ? ':stopped' : ''}`, goal, taskId: last.id, ...(waiting ? { waiting } : {}), ...(stopped ? { stopped } : {}) });
  }
  return out;
}
