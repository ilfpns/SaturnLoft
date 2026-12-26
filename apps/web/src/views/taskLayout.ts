import type { Task } from '@oma/shared';

export const COL_W = 260;
export const ROW_H = 110;

export interface TaskPos {
  id: string;
  depth: number;
  row: number;
  x: number;
  y: number;
}

export interface TaskEdge {
  id: string;
  /** 먼저 끝나야 하는 작업 */
  source: string;
  target: string;
}

/**
 * deps 기준 최장 경로 깊이. 없는 dep과 자기 자신은 무시한다.
 * 순환이 있으면 순환을 닫는 간선을 무시해서 항상 끝난다.
 */
export function taskDepths(tasks: readonly Task[]): Map<string, number> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depth = new Map<string, number>();
  const visiting = new Set<string>();

  const visit = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return -1; // 순환: 이 간선은 깊이에 반영하지 않음
    visiting.add(id);
    let d = 0;
    for (const dep of byId.get(id)?.deps ?? []) {
      if (dep === id || !byId.has(dep)) continue;
      d = Math.max(d, visit(dep) + 1);
    }
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };

  for (const t of tasks) visit(t.id);
  return depth;
}

/** 열 = 깊이(x = depth*COL_W), 같은 깊이 안에서 들어온 순서대로 행(y = row*ROW_H). */
export function layoutTasks(tasks: readonly Task[]): { nodes: TaskPos[]; edges: TaskEdge[] } {
  const depths = taskDepths(tasks);
  const rows = new Map<number, number>();
  const seen = new Set<string>();
  const nodes: TaskPos[] = [];
  for (const t of tasks) {
    if (seen.has(t.id)) continue; // 같은 id가 두 번 오면 첫 번째만
    seen.add(t.id);
    const depth = depths.get(t.id) ?? 0;
    const row = rows.get(depth) ?? 0;
    rows.set(depth, row + 1);
    nodes.push({ id: t.id, depth, row, x: depth * COL_W, y: row * ROW_H });
  }
  const edges: TaskEdge[] = [];
  for (const t of tasks) {
    for (const dep of new Set(t.deps)) {
      if (dep === t.id || !seen.has(dep)) continue;
      edges.push({ id: `${dep}->${t.id}`, source: dep, target: t.id });
    }
  }
  return { nodes, edges };
}
