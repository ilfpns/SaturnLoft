/** AgentState.meta에서 화면용 문자열을 뽑는 작은 함수들 */

/** meta.herdr → "oma-dev · wC:p2" (이름이 없으면 pane만) */
export function herdrLine(h: unknown): string | undefined {
  if (typeof h !== 'object' || h === null) return undefined;
  const { name, pane_id: pane } = h as { name?: unknown; pane_id?: unknown };
  const parts = [name, pane].filter((x): x is string => typeof x === 'string' && x !== '');
  return parts.length ? parts.join(' · ') : undefined;
}

/** meta.harnessTask (오피스 하네스가 맡긴 Task) → 제목. 없거나 null이면 undefined */
export function harnessTaskTitle(t: unknown): string | undefined {
  if (typeof t !== 'object' || t === null) return undefined;
  const { title } = t as { title?: unknown };
  return typeof title === 'string' && title ? title : undefined;
}

/** meta.harnessTask → where it lives (qa-27 U6: the agent panel's task line opens Tasks). Missing pieces → undefined */
export function harnessTaskRef(t: unknown): { officeId: string; taskId: string } | undefined {
  if (typeof t !== 'object' || t === null) return undefined;
  const { officeId, taskId } = t as { officeId?: unknown; taskId?: unknown };
  return typeof officeId === 'string' && officeId && typeof taskId === 'string' && taskId ? { officeId, taskId } : undefined;
}
