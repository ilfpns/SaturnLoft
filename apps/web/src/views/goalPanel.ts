import { goalTitle, type Task, type TaskPhase } from '@oma/shared';
import { stoppedByUser } from './blockModel.ts';

/** 같은 목표에서 나온 작업으로 묶는 간격: 마지막 작업이 생긴 때부터 이 안에 생긴 작업 */
export const GOAL_BATCH_MS = 60_000;
/** 목표 판 세로 칸 수 (brief-27 §3-6) */
export const GOAL_CELLS = 40;

/** 하는 중인 작업의 진행률: 단계(작업 → 테스트 → 리뷰 → merge)로 어림한다 */
const PHASE_PROGRESS: Record<TaskPhase, number> = { work: 0.25, test: 0.5, review: 0.75, merge: 0.9 };

export interface GoalSummary {
  /** 지금 목표 (첫 작업의 goal, 없으면 title) */
  title: string;
  total: number;
  done: number;
  running: number;
  /** 작업별 진행률 평균 0..100 (끝난 작업 = 100) */
  pct: number;
  /** 채울 칸 수 = round(pct × 칸) */
  filled: number;
  /** 아직 안 끝난 다른 목표들 (오래된 것 → 최신). 둘 이상 동시에 돌 때 판 아래에 적는다 (qa-18 C3) */
  others: string[];
  /** dev2-55: the user stopped this goal (dropped its last open task) */
  stopped?: true;
  /** dev-90 (qa-40 m3): dropped tasks, left out of total, done and pct */
  dropped?: number;
}

export function taskProgress(task: Task): number {
  if (task.status === 'done' || task.status === 'skipped') return 1;
  if (task.status === 'running') return task.phase ? PHASE_PROGRESS[task.phase] : 0.25;
  return 0;
}

const ACTIVE: ReadonlySet<Task['status']> = new Set(['pending', 'queued', 'running']);

/**
 * 작업 화면 목표 판: 가장 최근 목표에서 나온 작업 묶음 (리뷰 작업은 빼고 센다).
 * 서버가 붙인 goalBatch로 묶는다. goalBatch가 없는 예전 작업만 생긴 시각이 가까운 것끼리 (GOAL_BATCH_MS) 한 묶음으로 본다.
 */
export function goalSummary(tasks: readonly Task[], cells = GOAL_CELLS): GoalSummary | null {
  const own = tasks.filter((t) => !t.reviewOf);
  if (!own.length) return null;
  const newest = own.reduce((a, b) => ((b.createdAt ?? 0) >= (a.createdAt ?? 0) ? b : a));
  const key = newest.goalBatch?.id;
  const latest = newest.createdAt ?? 0;
  const batch = (key ? own.filter((t) => t.goalBatch?.id === key) : own.filter((t) => !t.goalBatch && (t.createdAt ?? 0) >= latest - GOAL_BATCH_MS)).sort(
    (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
  );
  const first = batch[0]!;
  // dev-90 (qa-40 m3): a dropped task is neither done nor left to do
  const kept = batch.filter((t) => t.status !== 'skipped');
  const dropped = batch.length - kept.length;
  const done = kept.filter((t) => t.status === 'done').length;
  const running = kept.filter((t) => t.status === 'running').length;
  const stopped = stoppedByUser(batch.filter((t) => !t.kind));
  const avg = kept.length ? kept.reduce((n, t) => n + taskProgress(t), 0) / kept.length : 0;
  const pct = Math.round(avg * 100);
  // 다른 목표 중 아직 하는 중인 것 (같은 묶음은 한 번만)
  const seen = new Map<string, { goal: string; at: number }>();
  for (const t of own) {
    const g = t.goalBatch;
    if (!g || g.id === key || !ACTIVE.has(t.status)) continue;
    const at = Math.min(seen.get(g.id)?.at ?? Infinity, t.createdAt ?? 0);
    seen.set(g.id, { goal: g.title ?? goalTitle(g.goal), at });
  }
  return {
    title: first.goalBatch ? (first.goalBatch.title ?? goalTitle(first.goalBatch.goal)) : first.goal ? goalTitle(first.goal) : first.title,
    total: kept.length,
    done,
    running,
    pct,
    filled: Math.round((pct / 100) * cells),
    others: [...seen.values()].sort((a, b) => a.at - b.at).map((o) => o.goal),
    ...(stopped ? { stopped: true as const } : {}),
    ...(dropped ? { dropped } : {}),
  };
}
