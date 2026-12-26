import type { AgentUsage, DailyUsage } from './events.ts';

/** usage.daily에 남기는 날 수 (오늘 포함) */
export const DAILY_KEEP_DAYS = 14;

const DAY_MS = 86_400_000;

const pad = (n: number) => String(n).padStart(2, '0');

/** epoch ms → 로컬 시간대 날짜 키 YYYY-MM-DD */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 빈 하루 버킷 */
export function emptyDay(): DailyUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
}

/** now 기준 최근 keepDays일(오늘 포함)만 남긴 복사본. 비면 undefined. */
export function trimDaily(
  daily: Record<string, DailyUsage> | undefined,
  now: number,
  keepDays: number = DAILY_KEEP_DAYS,
): Record<string, DailyUsage> | undefined {
  if (!daily) return undefined;
  const cutoff = dayKey(startOfDay(now) - (keepDays - 1) * DAY_MS + DAY_MS / 2); // 서머타임에도 정확한 날
  const out: Record<string, DailyUsage> = {};
  for (const [k, v] of Object.entries(daily)) if (k >= cutoff) out[k] = { ...v };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 로컬 자정 (epoch ms) */
function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 이번 주(월요일 시작, 로컬)의 날짜 키들 — 월요일부터 오늘까지 */
export function weekDayKeys(now: number): string[] {
  const d = new Date(now);
  const sinceMonday = (d.getDay() + 6) % 7;
  const keys: string[] = [];
  for (let i = sinceMonday; i >= 0; i--) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i, 12);
    keys.push(dayKey(day.getTime()));
  }
  return keys;
}

/**
 * 오늘(로컬) 추정 비용. 단가를 모르는 모델이면 undefined, 알지만 오늘 쓴 게 없으면 0.
 * 날이 바뀌어도 맞도록 읽을 때마다 daily에서 계산한다.
 */
export function costToday(usage: AgentUsage | undefined, now: number = Date.now()): number | undefined {
  return costOnDays(usage, [dayKey(now)]);
}

/** 이번 주(월요일 시작, 로컬) 추정 비용 */
export function costThisWeek(usage: AgentUsage | undefined, now: number = Date.now()): number | undefined {
  return costOnDays(usage, weekDayKeys(now));
}

function costOnDays(usage: AgentUsage | undefined, keys: readonly string[]): number | undefined {
  if (usage?.costUsd === undefined) return undefined;
  let sum = 0;
  for (const k of keys) sum += usage.daily?.[k]?.costUsd ?? 0;
  return sum;
}
