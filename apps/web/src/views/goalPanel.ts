import type { Task, TaskPhase } from '@oma/shared';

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
}

export function taskProgress(task: Task): number {
  if (task.status === 'done' || task.status === 'skipped') return 1;
  if (task.status === 'running') return task.phase ? PHASE_PROGRESS[task.phase] : 0.25;
  return 0;
}

/**
 * 작업 화면 목표 판: 가장 최근 목표에서 나온 작업 묶음 (리뷰 작업은 빼고 센다).
 * 서버가 목표 묶음을 따로 알려 주지 않아서, 생긴 시각이 가까운 작업을 한 묶음으로 본다.
 */
export function goalSummary(tasks: readonly Task[], cells = GOAL_CELLS): GoalSummary | null {
  const own = tasks.filter((t) => !t.reviewOf);
  if (!own.length) return null;
  const latest = Math.max(...own.map((t) => t.createdAt ?? 0));
  const batch = own.filter((t) => (t.createdAt ?? 0) >= latest - GOAL_BATCH_MS).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  const first = batch[0]!;
  const done = batch.filter((t) => t.status === 'done').length;
  const running = batch.filter((t) => t.status === 'running').length;
  const avg = batch.reduce((n, t) => n + taskProgress(t), 0) / batch.length;
  const pct = Math.round(avg * 100);
  return {
    title: first.goal ?? first.title,
    total: batch.length,
    done,
    running,
    pct,
    filled: Math.round((pct / 100) * cells),
  };
}
