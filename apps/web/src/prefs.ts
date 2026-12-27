import { useCallback, useState } from 'react';

/**
 * 화면 보기 설정 (localStorage, brief-10): 대시보드 보기 설정, 작업 보드/그래프, "자세히" 열림 상태.
 * 저장소를 못 쓰면 이번 화면에서만 기억한다.
 */

export function readPref<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    if (raw === null) return fallback;
    const v: unknown = JSON.parse(raw);
    return valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 이번 화면에서만
  }
}

/** localStorage에 기억하는 useState (값이 틀리면 기본값) */
export function usePref<T>(key: string, fallback: T, valid: (v: unknown) => v is T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => readPref(key, fallback, valid));
  const set = useCallback(
    (v: T) => {
      writePref(key, v);
      setValue(v);
    },
    [key],
  );
  return [value, set];
}

export const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
export const oneOf =
  <T extends string>(...values: readonly T[]) =>
  (v: unknown): v is T =>
    typeof v === 'string' && (values as readonly string[]).includes(v);

// ─── 대시보드 보기 설정 ─────────────────────────────────────

/** 기본 4열(상태·이름·하는 일·마지막 활동) 밖에서 켤 수 있는 열 */
export const DASH_EXTRA_COLUMNS = ['model', 'context', 'tokens', 'cost', 'repo'] as const;
export type DashColumn = (typeof DASH_EXTRA_COLUMNS)[number];

export interface DashView {
  /** KPI 5칸 */
  kpis: boolean;
  /** 최근 30분 활동(스윔레인) + 이벤트 기록 */
  lanes: boolean;
  columns: DashColumn[];
}

export const DASH_VIEW_KEY = 'oma.dash.view';
export const DEFAULT_DASH_VIEW: DashView = { kpis: false, lanes: false, columns: [] };

export function isDashView(v: unknown): v is DashView {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.kpis === 'boolean' &&
    typeof o.lanes === 'boolean' &&
    Array.isArray(o.columns) &&
    o.columns.every((c) => (DASH_EXTRA_COLUMNS as readonly unknown[]).includes(c))
  );
}

/** 열 하나 켜기/끄기 (순서는 DASH_EXTRA_COLUMNS 순서로) */
export function toggleColumn(view: DashView, col: DashColumn): DashView {
  const on = new Set(view.columns);
  if (on.has(col)) on.delete(col);
  else on.add(col);
  return { ...view, columns: DASH_EXTRA_COLUMNS.filter((c) => on.has(c)) };
}

// ─── 작업: 보드 / 그래프 ────────────────────────────────────

export type TaskViewMode = 'board' | 'graph';
export const TASK_VIEW_KEY = 'oma.tasks.view';
export const isTaskViewMode = oneOf<TaskViewMode>('board', 'graph');
