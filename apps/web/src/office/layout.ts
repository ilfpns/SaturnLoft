/** 오피스에 누가 보이고 어떤 순서로 책상을 받는지 (순수 함수). 정거장 좌표는 station.ts. */

/** offline이 된 지 이 시간 안이면 오피스에 "자리 비움" 책상으로 남긴다 */
export const OFFLINE_SHOW_MS = 10 * 60_000;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 오피스에 그릴 에이전트인가: 오래된 offline(OFFLINE_SHOW_MS 초과)은 숨긴다. 대시보드에는 남는다. */
export function visibleInOffice(a: { status: string; lastTs: number; statusSince?: number }, now: number): boolean {
  if (a.status !== 'offline') return true;
  return now - (a.statusSince ?? a.lastTs) <= OFFLINE_SHOW_MS;
}

/**
 * 같은 이름의 살아 있는(offline이 아닌) 에이전트가 있으면 offline 쪽(이전 세션)은 오피스에서 숨긴다.
 * 이름표로 둘을 구분할 수 없어서다. 대시보드에는 그대로 남는다. 서브에이전트(parent)는 건드리지 않는다.
 */
export function hideOfflineDuplicates<T extends { name: string; status: string; meta?: Record<string, unknown> }>(agents: readonly T[]): T[] {
  const top = (a: T) => !(typeof a.meta?.parent === 'string' && a.meta.parent);
  const live = new Set(agents.filter((a) => a.status !== 'offline' && top(a)).map((a) => a.name.toLowerCase()));
  return agents.filter((a) => a.status !== 'offline' || !top(a) || !live.has(a.name.toLowerCase()));
}

export interface LayoutAgent {
  id: string;
  /** 서브에이전트면 부모 agentId */
  parent?: string;
  offline: boolean;
}

/**
 * 책상 순서: 메인 에이전트가 맨 앞, 그다음 들어온 순서(firstSeen), offline은 뒤로. 안정 정렬.
 * firstSeen에 없는 id는 맨 뒤(들어온 순서대로).
 */
export function orderAgents<T extends LayoutAgent>(agents: T[], firstSeen: readonly string[], mainId?: string): T[] {
  const rank = new Map(firstSeen.map((id, i) => [id, i]));
  return agents
    .map((a, i) => ({ a, i, r: rank.get(a.id) ?? firstSeen.length + i }))
    .sort((p, q) => Number(q.a.id === mainId) - Number(p.a.id === mainId) || Number(p.a.offline) - Number(q.a.offline) || p.r - q.r)
    .map((p) => p.a);
}

/** 레이아웃을 다시 만들어야 하는지 판단하는 키 (에이전트 집합·순서·offline 여부·열·줄·메인) */
export function layoutKey(agents: readonly LayoutAgent[], cols: number, rows: number, mainId = ''): string {
  return `${cols}x${rows}|${mainId}\n${agents.map((a) => `${a.id}|${a.offline ? 1 : 0}|${a.parent ?? ''}`).join('\n')}`;
}
