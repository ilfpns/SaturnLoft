/**
 * brief-30 §45 ② (dev-80): dashboard lists don't scroll inside — they show the first N and a "+N more" row that expands
 * in place (the page just gets longer). Pure helpers (tested).
 */

/** first N per list (brief-30 §45): agents 6 · waiting 5 · activity 8 */
export const DASH_N = { agents: 6, waiting: 5, activity: 8 } as const;
/** this many sleeping agents or more fold into one "sleeping N · expand" line */
export const SLEEP_FOLD = 3;

/** what to show: all when expanded (or when only the "more" row would be hidden), else the first n; rest = how many are hidden */
export function expandSlice<T>(items: readonly T[], n: number, open: boolean): { shown: T[]; rest: number } {
  if (open || items.length <= n) return { shown: [...items], rest: 0 };
  return { shown: items.slice(0, n), rest: items.length - n };
}

/** agent rows: sleeping ones fold into one line when there are SLEEP_FOLD or more (and the fold isn't opened) */
export function foldSleeping<T>(rows: readonly T[], isSleeping: (r: T) => boolean, open: boolean): { rows: T[]; folded: number } {
  const sleeping = rows.filter(isSleeping);
  if (open || sleeping.length < SLEEP_FOLD) return { rows: [...rows], folded: 0 };
  return { rows: rows.filter((r) => !isSleeping(r)), folded: sleeping.length };
}

/** dev-85: waiting items older than this many days fold under "old questions n" (still counted, never dropped) */
export const OLD_WAIT_DAYS = 3;

/** split waiting entries by age; an entry without a time is never old */
export function splitOld<T extends { since?: number }>(items: readonly T[], now: number, days: number = OLD_WAIT_DAYS): { fresh: T[]; old: T[] } {
  const cut = now - days * 86_400_000;
  const fresh: T[] = [];
  const old: T[] = [];
  for (const x of items) (x.since !== undefined && x.since < cut ? old : fresh).push(x);
  return { fresh, old };
}

const KEY = 'u.dash.expand.';
type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const kv = (): KV | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};
/** expanded state per list, kept on this device */
export function loadExpanded(id: string, store: KV | undefined = kv()): boolean {
  try {
    return store?.getItem(KEY + id) === '1';
  } catch {
    return false;
  }
}
export function saveExpanded(id: string, open: boolean, store: KV | undefined = kv()): void {
  try {
    if (open) store?.setItem(KEY + id, '1');
    else store?.removeItem(KEY + id);
  } catch {
    /* private mode: this visit only */
  }
}
