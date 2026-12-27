import type { AgentEvent, AgentKind, AgentOffice, AgentState } from '@oma/shared';
import { LOUNGE_OFFICE, SNAPSHOT_LOG_LIMIT } from '@oma/shared';
import { officeLabel } from '../i18n/index.ts';

/** 공용 라운지 이름은 지금 언어로 */
const officeLabelled = (o: { id: string; name: string; path: string }) => ({ ...o, name: officeLabel(o) ?? o.name });

export const LANE_WINDOW_MS = 30 * 60_000;
/** done은 잠깐 표시하고 쉬는 상태로 본다 (오피스와 같은 규칙) */
export const DONE_SHOW_MS = 15_000;

/** 막대로 그릴 "바쁜" 상태 */
export const BUSY: ReadonlySet<AgentKind> = new Set(['thinking', 'tool', 'writing', 'waiting-user', 'error']);

export interface Segment {
  start: number;
  end: number;
  kind: AgentKind;
  detail?: string;
}

export interface Lane {
  agentId: string;
  name: string;
  office: AgentOffice;
  segments: Segment[];
  /** 마지막으로 바빴던 시각 (정렬용) */
  lastBusy: number;
}

/**
 * 한 에이전트의 이벤트 → 최근 창(now - windowMs ~ now)의 상태 구간 (순수 함수).
 * - 약한(herdr)·메타 이벤트는 실제 상태 변화가 아닐 수 있어 뺀다.
 * - 창 시작 전 마지막 이벤트가 창 시작 시점의 상태가 된다.
 * - 같은 상태가 이어지면 하나로 합친다(detail은 최신).
 */
export function laneSegments(events: readonly AgentEvent[], now: number, windowMs = LANE_WINDOW_MS): Segment[] {
  const from = now - windowMs;
  const list = events.filter((e) => e.mode !== 'weak' && e.mode !== 'meta' && e.ts <= now).sort((a, b) => a.ts - b.ts);
  const out: Segment[] = [];
  const push = (start: number, end: number, kind: AgentKind, detail?: string) => {
    const s = Math.max(start, from);
    const e = Math.min(end, now);
    if (e <= s) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind && last.end >= s) {
      last.end = e;
      if (detail) last.detail = detail;
      return;
    }
    out.push({ start: s, end: e, kind, ...(detail ? { detail } : {}) });
  };
  for (let i = 0; i < list.length; i++) {
    const e = list[i]!;
    const end = list[i + 1]?.ts ?? now;
    if (end <= from) continue;
    if (e.kind === 'done') {
      const doneEnd = Math.min(end, e.ts + DONE_SHOW_MS);
      push(e.ts, doneEnd, 'done', e.detail);
      if (end > doneEnd) push(doneEnd, end, 'idle');
    } else push(e.ts, end, e.kind, e.detail);
  }
  return out;
}

/** 에이전트 로그 + 페이지를 연 뒤 받은 이벤트를 합친다 (같은 ts·kind·detail은 하나로) */
export function mergeEvents(log: readonly AgentEvent[], extra: readonly AgentEvent[]): AgentEvent[] {
  const seen = new Set<string>();
  const out: AgentEvent[] = [];
  for (const e of [...log, ...extra]) {
    const k = `${e.ts}|${e.kind}|${e.detail ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

/**
 * WS로 받은 로그(최근 SNAPSHOT_LOG_LIMIT개)가 창 시작까지 닿지 않는지: 잘려서 왔고(꽉 참) 가장 오래된 것도 창 안이면
 * 서버에 더 있을 수 있으니 GET /api/agents/:id/log로 받아 온다.
 */
export function needsFullLog(a: AgentState, now: number, windowMs = LANE_WINDOW_MS, wireLimit = SNAPSHOT_LOG_LIMIT): boolean {
  return a.log.length >= wireLimit && a.log[0]!.ts > now - windowMs;
}

/** 서버의 보관 로그(최대 500개) 중 since 이후. 실패하면 undefined */
export async function fetchAgentLog(id: string, since: number, fetchFn: typeof fetch = fetch): Promise<AgentEvent[] | undefined> {
  try {
    const res = await fetchFn(`/api/agents/${encodeURIComponent(id)}/log?since=${Math.floor(since)}`);
    if (!res.ok) return undefined;
    const body = (await res.json()) as { log?: unknown };
    return Array.isArray(body.log) ? (body.log as AgentEvent[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 스윔레인: 최근 창 안에서 한 번이라도 바빴던 에이전트만, 최근에 바빴던 순서로 limit개.
 * quiet = 창 안에서 조용했던(살아 있는) 에이전트 수.
 */
export function buildLanes(
  agents: Record<string, AgentState>,
  events: readonly AgentEvent[],
  now: number,
  windowMs = LANE_WINDOW_MS,
  limit = 24,
): { lanes: Lane[]; quiet: number } {
  const byAgent = new Map<string, AgentEvent[]>();
  for (const e of events) {
    const list = byAgent.get(e.agentId);
    if (list) list.push(e);
    else byAgent.set(e.agentId, [e]);
  }
  const lanes: Lane[] = [];
  let quiet = 0;
  for (const a of Object.values(agents)) {
    const segments = laneSegments(mergeEvents(a.log, byAgent.get(a.id) ?? []), now, windowMs);
    const busy = segments.filter((s) => BUSY.has(s.kind));
    if (busy.length === 0) {
      if (a.status !== 'offline') quiet++;
      continue;
    }
    lanes.push({ agentId: a.id, name: a.name, office: officeLabelled(a.office ?? LOUNGE_OFFICE), segments, lastBusy: busy[busy.length - 1]!.end });
  }
  lanes.sort((x, y) => y.lastBusy - x.lastBusy || x.name.localeCompare(y.name));
  return { lanes: lanes.slice(0, limit), quiet: quiet + Math.max(0, lanes.length - limit) };
}
