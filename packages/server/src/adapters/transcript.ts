import type { AgentEvent } from '@oma/shared';
import { isRecord } from './summary.ts';

/** 시작 시 이보다 오래된 세션은 살리지 않는다 (tailer의 maxAgeMs와 같은 값) */
export const DEFAULT_MAX_AGE_MS = 30 * 60_000;

/**
 * 파일을 처음 따라잡은 묶음(replay)인데 그 안의 마지막 이벤트가 cutoff보다 오래됐으면 통째로 버린다.
 * 열려만 있는 옛 세션 파일에 Claude Code가 timestamp 없는 메타 줄(permission-mode 등)을 덧붙여 mtime만 최근이 되는 경우.
 * 나중에 새 줄이 붙으면 그때 에이전트가 생긴다.
 */
export function emitFresh(events: AgentEvent[], replay: boolean, cutoff: number, emit: (e: AgentEvent) => void): boolean {
  if (replay && events.length > 0 && Math.max(...events.map((e) => e.ts)) < cutoff) return false;
  for (const e of events) emit(e);
  return true;
}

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
