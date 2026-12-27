/**
 * 별 요정이 걷는 길 위의 움직임 (순수 함수). 좌표는 정거장 좌표의 중심별 위치.
 * 길(꺾이는 점들)은 station.ts routeBetween이 만든다.
 */

export interface Pt {
  x: number;
  y: number;
}

export type Dir = 'up' | 'down' | 'left' | 'right';

/** 걷는 속도 (논리 px/초) */
export const WALK_SPEED = 36;

export function pathLength(path: readonly Pt[]): number {
  let n = 0;
  for (let i = 1; i < path.length; i++) n += Math.abs(path[i]!.x - path[i - 1]!.x) + Math.abs(path[i]!.y - path[i - 1]!.y);
  return n;
}

/** 경로 위 dist 지점의 위치와 방향 (작업 쪽은 가로/세로 선분, 휴식 구역 안에서는 비스듬한 선분도 있다) */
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

/** ease-in-out (brief-3 §3-7: 걷기는 천천히 출발해 천천히 선다) */
export function easeInOut(k: number): number {
  const u = Math.max(0, Math.min(1, k));
  return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
}

/** now 시각의 위치. 걸리는 시간은 길이/속도 그대로, 그 안에서 ease-in-out */
export function moveState(m: Move, now: number, speed = WALK_SPEED): MoveState {
  const ms = (m.length / speed) * 1000;
  const dist = ms <= 0 ? m.length : m.length * easeInOut((now - m.startedAt) / ms);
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
