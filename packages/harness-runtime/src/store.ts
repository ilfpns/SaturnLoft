import { mkdir, rename, writeFile } from 'node:fs/promises';
import { OMA_STATE_MAX, readRegularText } from './safeRead.ts';
import { dirname, join } from 'node:path';
import { TASK_STATUSES, type HarnessGoal, type IntegrationCarried, type Task } from '@oma/shared';
import { TASKS_DIR } from './instruction.ts';

export const STATE_FILE = `${TASKS_DIR}/state.json`;

/** `.oma/tasks/state.json` */
export interface RuntimeState {
  version: 1;
  paused: boolean;
  /** herdr 이름 → 마지막으로 쓴 지시 번호 N */
  counters: Record<string, number>;
  tasks: Task[];
  /** 계획한 목표 (plan-12, 리더 계획) */
  goals: HarnessGoal[];
  /** work in `oma/integration` no one approved (qa-23 M5) — cleared by an approved merge or "Discard integration" */
  carried?: IntegrationCarried;
}

export const emptyState = (): RuntimeState => ({ version: 1, paused: false, counters: {}, tasks: [], goals: [] });

const isGoal = (v: unknown): v is HarnessGoal => {
  if (typeof v !== 'object' || v === null) return false;
  const g = v as Record<string, unknown>;
  return typeof g.goalId === 'string' && typeof g.goal === 'string' && typeof g.planTaskId === 'string' && typeof g.state === 'string' && typeof g.rev === 'number';
};

const isTask = (v: unknown): v is Task => {
  if (typeof v !== 'object' || v === null) return false;
  const t = v as Record<string, unknown>;
  return typeof t.id === 'string' && typeof t.title === 'string' && Array.isArray(t.deps) && TASK_STATUSES.includes(t.status as Task['status']);
};

/** 없거나 깨졌으면 빈 상태 (깨진 파일은 덮어쓰기 전에 `.bad`로 남긴다) */
export async function loadState(root: string): Promise<RuntimeState> {
  const path = join(root, STATE_FILE);
  let text: string;
  try {
    text = await readRegularText(path, OMA_STATE_MAX);
  } catch {
    return emptyState();
  }
  try {
    const j = JSON.parse(text) as Partial<RuntimeState>;
    if (j.version !== 1 || !Array.isArray(j.tasks)) throw new Error('bad state');
    const counters: Record<string, number> = {};
    for (const [k, v] of Object.entries(j.counters ?? {})) if (typeof v === 'number' && v >= 0) counters[k] = v;
    const c = j.carried;
    const carried =
      c && typeof c.commits === 'number' && Array.isArray(c.gates) ? { commits: c.commits, gates: c.gates.filter((g): g is string => typeof g === 'string').slice(0, 50), leftover: c.leftover === true } : undefined;
    return { version: 1, paused: j.paused === true, counters, tasks: j.tasks.filter(isTask), goals: Array.isArray(j.goals) ? j.goals.filter(isGoal) : [], ...(carried ? { carried } : {}) };
  } catch {
    await writeFile(`${path}.bad`, text).catch(() => undefined);
    return emptyState();
  }
}

/** 원자적 쓰기 (tmp → rename) */
export async function saveState(root: string, state: RuntimeState): Promise<void> {
  const path = join(root, STATE_FILE);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`);
  await rename(tmp, path);
}
