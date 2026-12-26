/**
 * 쉬는 캐릭터가 라운지에 커피를 마시러 다녀오는 길 (순수 함수).
 * 좌표는 방 좌표의 "발 위치" (캐릭터 상자 아래 가운데).
 * 길: 자리 → 바로 윗줄 통로 → 가까운 옆 통로(방 좌우 여백) → 벽 앞 통로 → 라운지.
 * 첫 줄 자리라면 윗줄 통로가 곧 벽 앞 통로라 옆 통로를 거치지 않는다.
 */

export interface Pt {
  x: number;
  y: number;
}

export type Dir = 'up' | 'down' | 'left' | 'right';

/** 걷는 속도 (논리 px/초) */
export const WALK_SPEED = 36;
/** 한 걸음 (이만큼 갈 때마다 다음 프레임) */
export const STEP_PX = 3;
/** 동시에 걷는(라운지에 가 있는) 최대 인원. 50명이어도 이 수만 움직인다 */
export const MAX_WALKERS = 3;
/** 다음 커피까지 30~90초 */
export const BREAK_MIN_MS = 30_000;
export const BREAK_SPAN_MS = 60_000;
/** 라운지에 머무는 시간 6~10초 */
export const STAY_MIN_MS = 6_000;
export const STAY_SPAN_MS = 4_000;
/** 자리가 꽉 찼을 때 다시 시도하기까지 */
export const RETRY_MS = 5_000;

export interface RouteInput {
  /** 일어선 자리 (책상 뒤) */
  seat: Pt;
  /** 이 줄 바로 위 통로 y */
  corridorY: number;
  /** 벽 앞 통로 y */
  topY: number;
  /** 방 좌우 옆 통로 x */
  aisleXs: readonly number[];
  /** 라운지 앞 서는 자리 */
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

/** 걷기 4프레임 */
export function walkFrame(dist: number): number {
  return Math.floor(Math.max(0, dist) / STEP_PX) % 4;
}

export interface Trip {
  path: Pt[];
  length: number;
  startedAt: number;
  stayMs: number;
}

export type TripPhase = 'out' | 'stay' | 'back' | 'over';

export interface TripState {
  phase: TripPhase;
  pos: Pt;
  dir: Dir;
  frame: number;
  /** 커피 들고 있음 (돌아오는 길) */
  carrying: boolean;
}

export function tripDuration(trip: Trip, speed = WALK_SPEED): number {
  return (trip.length / speed) * 1000 * 2 + trip.stayMs;
}

/** 다녀오는 중 now 시각의 모습 */
export function tripState(trip: Trip, now: number, speed = WALK_SPEED): TripState {
  const walkMs = (trip.length / speed) * 1000;
  const t = now - trip.startedAt;
  if (t < walkMs) {
    const d = (t / 1000) * speed;
    return { phase: 'out', ...pointAt(trip.path, d), frame: walkFrame(d), carrying: false };
  }
  if (t < walkMs + trip.stayMs) {
    // 라운지에서는 정면을 보고 커피를 마신다
    return { phase: 'stay', pos: { ...trip.path[trip.path.length - 1]! }, dir: 'down', frame: 0, carrying: true };
  }
  if (t < walkMs * 2 + trip.stayMs) {
    const d = trip.length - ((t - walkMs - trip.stayMs) / 1000) * speed;
    const back = pointAt(trip.path, d);
    // 돌아갈 때는 방향이 반대
    const flip: Record<Dir, Dir> = { up: 'down', down: 'up', left: 'right', right: 'left' };
    return { phase: 'back', pos: back.pos, dir: flip[back.dir], frame: walkFrame(trip.length - d), carrying: true };
  }
  return { phase: 'over', pos: { ...trip.path[0]! }, dir: 'down', frame: 0, carrying: false };
}

/** 32bit 정수 섞기 */
function mix(n: number): number {
  let x = n >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/** n번째 휴식까지 기다릴 시간 (30~90초, 에이전트와 회차로 정해짐) */
export function breakDelay(seed: number, n: number): number {
  return BREAK_MIN_MS + (mix(seed + Math.imul(n + 1, 0x27d4eb2d)) % BREAK_SPAN_MS);
}

export function stayDelay(seed: number, n: number): number {
  return STAY_MIN_MS + (mix(seed ^ Math.imul(n + 7, 0x165667b1)) % STAY_SPAN_MS);
}

/** 지금 새로 출발해도 되는가 */
export function canStartTrip(walking: number, reduced: boolean, max = MAX_WALKERS): boolean {
  return !reduced && walking < max;
}
