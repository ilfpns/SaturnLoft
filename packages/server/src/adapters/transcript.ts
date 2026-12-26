import { isRecord } from './summary.ts';

/** 트랜스크립트 줄의 timestamp(ISO 문자열 또는 epoch ms)를 ms로. 없거나 깨졌으면 now. */
export function lineTs(obj: Record<string, unknown>, now: number): number {
  const t = obj.timestamp;
  if (typeof t === 'number' && Number.isFinite(t)) return t;
  if (typeof t === 'string') {
    const ms = Date.parse(t);
    if (Number.isFinite(ms)) return ms;
  }
  return now;
}

/** JSON 한 줄을 객체로. 객체가 아니거나 깨졌으면 undefined. */
export function parseJsonLine(line: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return isRecord(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
