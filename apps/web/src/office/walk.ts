/**
 * 별 요정이 책상과 라운지 소파 사이를 걷는 길 (순수 함수). 좌표는 정거장 좌표의 중심별 위치.
 * 길: 자리 → 바로 윗줄 통로 → 가까운 옆 통로 → 소파 앞 통로 → 소파.
 */

export interface Pt {
  x: number;
  y: number;
}

export type Dir = 'up' | 'down' | 'left' | 'right';

/** 걷는 속도 (논리 px/초) */
export const WALK_SPEED = 36;

export interface RouteInput {
  /** 일어선 자리 (책상 뒤) */
  seat: Pt;
  /** 이 줄 바로 위 통로 y */
  corridorY: number;
  /** 도착지 앞 통로 y (소파 앞) */
  topY: number;
  /** 옆 통로 x 후보 */
  aisleXs: readonly number[];
  /** 도착 자리 (소파) */
  lounge: Pt;
}

/** 자리 → 라운지 경로 (꺾이는 점들). 같은 점이 이어지면 하나로 줄인다. */
export function walkPath(r: RouteInput): Pt[] {
  const pts: Pt[] = [r.seat, { x: r.seat.x, y: r.corridorY }];
  if (r.corridorY !== r.topY) {
    // 가까운 옆 통로를 고른다 (자리→통로 + 통로→라운지 거리 합이 짧은 쪽)
    const aisle = [...r.aisleXs].sort((a, b) => Math.abs(r.seat.x - a) + Math.abs(a - r.lounge.x) - (Math.abs(r.seat.x - b) + Math.abs(b - r.lounge.x)))[0] ?? r.seat.x;
    pts.push({ x: aisle, y: r.corridorY }, { x: aisle, y: r.topY });
  }
  pts.push({ x: r.lounge.x, y: r.topY }, r.lounge);
  return pts.filter((p, i) => i === 0 || p.x !== pts[i - 1]!.x || p.y !== pts[i - 1]!.y);
}

export function pathLength(path: readonly Pt[]): number {
  let n = 0;
  for (let i = 1; i < path.length; i++) n += Math.abs(path[i]!.x - path[i - 1]!.x) + Math.abs(path[i]!.y - path[i - 1]!.y);
  return n;
}

/** 경로 위 dist 지점의 위치와 방향 (경로는 가로/세로 선분만) */
export function pointAt(path: readonly Pt[], dist: number): { pos: Pt; dir: Dir } {
  let left = Math.max(0, dist);
  let dir: Dir = 'down';
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    dir = b.x > a.x ? 'right' : b.x < a.x ? 'left' : b.y < a.y ? 'up' : 'down';
    if (left <= len) {
      const t = len === 0 ? 0 : left / len;
      return { pos: { x: Math.round(a.x + (b.x - a.x) * t), y: Math.round(a.y + (b.y - a.y) * t) }, dir };
    }
    left -= len;
  }
  return { pos: { ...path[path.length - 1]! }, dir };
}

/** 걷는 중인 이동 하나 */
export interface Move {
  path: Pt[];
  length: number;
  startedAt: number;
}

export function makeMove(path: Pt[], startedAt: number): Move {
  return { path, length: pathLength(path), startedAt };
}

export interface MoveState {
  pos: Pt;
  /** 가로 진행 방향 (세로로 걸을 때는 직전 가로 방향을 유지하도록 0) */
  dx: -1 | 0 | 1;
  done: boolean;
  /** 지금까지 걸은 거리 */
  dist: number;
}

/** now 시각의 위치 */
export function moveState(m: Move, now: number, speed = WALK_SPEED): MoveState {
  const dist = Math.min(m.length, Math.max(0, ((now - m.startedAt) / 1000) * speed));
  const p = pointAt(m.path, dist);
  return { pos: p.pos, dx: p.dir === 'left' ? -1 : p.dir === 'right' ? 1 : 0, done: dist >= m.length, dist };
}

/** 걷던 길을 지금 자리에서 되돌아간다 (출발지로) */
export function reverseMove(m: Move, now: number, speed = WALK_SPEED): Move {
  const { dist, pos } = moveState(m, now, speed);
  // 이미 지나온 꺾임점들 (출발점 포함)
  const passed: Pt[] = [];
  let acc = 0;
  for (let i = 0; i < m.path.length; i++) {
    if (i > 0) acc += Math.abs(m.path[i]!.x - m.path[i - 1]!.x) + Math.abs(m.path[i]!.y - m.path[i - 1]!.y);
    if (acc < dist || i === 0) passed.push(m.path[i]!);
  }
  const pts = [pos, ...passed.reverse()];
  return makeMove(
    pts.filter((p, i) => i === 0 || p.x !== pts[i - 1]!.x || p.y !== pts[i - 1]!.y),
    now,
  );
}
