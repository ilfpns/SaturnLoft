/**
 * 남는 바닥 장식 배치 (순수 함수). 화면을 채우는 방에서 책상 그리드·통로 밖의 빈 바닥에
 * 회의 테이블·소파·사물함·프린터·책장·화분·스탠드를 놓는다.
 * 오피스 id로 시드를 정해 새로고침해도 같은 자리, 빈 바닥이 넓을수록 많이 놓는다.
 */
import { MARGIN_X, TILE, type Rect, type RoomLayout } from './layout.ts';

export type DecorKind = 'meeting' | 'sofa' | 'lockers' | 'printer' | 'bookcase' | 'plants' | 'lamp';

/** 종류별 크기 (타일) */
export const DECOR_TILES: Record<DecorKind, { w: number; h: number }> = {
  meeting: { w: 7, h: 4 },
  sofa: { w: 6, h: 4 },
  lockers: { w: 4, h: 2 },
  printer: { w: 2, h: 2 },
  bookcase: { w: 2, h: 2 },
  plants: { w: 2, h: 2 },
  lamp: { w: 1, h: 2 },
};

/** 큰 가구 (빈 바닥이 넓으면 하나씩 더, 종류마다 최대 개수까지) */
const BIG: readonly DecorKind[] = ['meeting', 'sofa', 'lockers', 'printer', 'bookcase'];
/** 종류별 최대 개수 = min(MAX_COUNT, 바퀴 수 × PER_ROUND): 가구점처럼 같은 게 늘어서지 않게 */
const MAX_COUNT: Record<DecorKind, number> = { meeting: 2, sofa: 3, lockers: 2, printer: 2, bookcase: 3, plants: 10, lamp: 6 };
const PER_ROUND: Record<DecorKind, number> = { meeting: 0.5, sofa: 0.75, lockers: 0.5, printer: 0.5, bookcase: 0.75, plants: 2.5, lamp: 1.5 };
/** 빈 바닥이 이 타일 수만큼 늘 때마다 큰 가구를 한 바퀴 더 */
const TILES_PER_ROUND = 360;
/** 남는 틈을 채우는 작은 것 */
const SMALL: readonly DecorKind[] = ['plants', 'lamp'];
/** 빈 바닥 중 장식이 차지할 최대 비율 */
export const DECOR_DENSITY = 0.24;
/** 장식끼리 띄우는 간격 (타일) */
const GAP = 1;

export interface DecorItem {
  kind: DecorKind;
  /** 방 좌표 (논리 px, 타일에 맞춤) */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 그림 변형 번호 (색·소품) */
  variant: number;
}

/** 32bit 정수 섞기 */
function mix(a: number, b: number): number {
  let x = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/**
 * 장식을 놓으면 안 되는 곳: 벽과 벽 앞 통로(첫 책상 줄 위까지), 책상 그리드와 그 둘레 한 타일(옆 통로).
 * 걷는 캐릭터의 길(walk.ts)은 모두 이 안에 있다.
 */
/** 큰 가구가 모일 곳: 책상 그리드 바로 아래 가운데 */
export function decorFocus(l: Pick<RoomLayout, 'grid'>): { x: number; y: number } {
  return { x: l.grid.x + l.grid.w / 2, y: l.grid.y + l.grid.h + 3 * TILE };
}

export function decorKeepOut(l: Pick<RoomLayout, 'width' | 'grid'>): Rect[] {
  const g = l.grid;
  return [
    { x: 0, y: 0, w: l.width, h: g.y },
    { x: g.x - MARGIN_X, y: g.y, w: g.w + MARGIN_X * 2, h: g.h + TILE },
  ];
}

export interface DecorInput {
  wTiles: number;
  hTiles: number;
  keepOut: readonly Rect[];
  seed: number;
  /** 회의 테이블·소파가 모이는 곳 (방 좌표 px). 보통 책상 그리드 바로 아래 가운데 */
  focus?: { x: number; y: number };
}

/**
 * 결정적 배치: 큰 가구를 먼저, 그다음 작은 것으로 빈 바닥의 DECOR_DENSITY까지 채운다.
 * 자리 후보는 시드로 섞되, 사물함·책장·화분·스탠드는 방 가장자리를 좋아한다.
 */
export function packDecor({ wTiles, hTiles, keepOut, seed, focus }: DecorInput): DecorItem[] {
  const W = Math.max(0, Math.floor(wTiles));
  const H = Math.max(0, Math.floor(hTiles));
  const used = new Uint8Array(W * H); // 1 = 막힘(금지 구역), 2 = 장식
  for (const r of keepOut) {
    const x0 = Math.max(0, Math.floor(r.x / TILE));
    const y0 = Math.max(0, Math.floor(r.y / TILE));
    const x1 = Math.min(W, Math.ceil((r.x + r.w) / TILE));
    const y1 = Math.min(H, Math.ceil((r.y + r.h) / TILE));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) used[y * W + x] = 1;
  }
  let free = 0;
  for (const u of used) if (u === 0) free++;
  const budget = free * DECOR_DENSITY;

  // 놓을 수 있나: 자기 자리는 비어 있고, 둘레 GAP 안에 다른 장식이 없어야 한다 (금지 구역에는 붙어도 된다)
  const fits = (x: number, y: number, w: number, h: number): boolean => {
    if (x < 0 || y < 0 || x + w > W || y + h > H) return false;
    for (let j = y - GAP; j < y + h + GAP; j++) {
      if (j < 0 || j >= H) continue;
      for (let i = x - GAP; i < x + w + GAP; i++) {
        if (i < 0 || i >= W) continue;
        const u = used[j * W + i]!;
        const inside = i >= x && i < x + w && j >= y && j < y + h;
        if (inside ? u !== 0 : u === 2) return false;
      }
    }
    return true;
  };
  const edgeLoving = (k: DecorKind) => k !== 'meeting' && k !== 'sofa';

  const rounds = 1 + Math.floor(free / TILES_PER_ROUND);
  const cap = (k: DecorKind) => Math.min(MAX_COUNT[k], Math.max(1, Math.floor(rounds * PER_ROUND[k])));
  const items: DecorItem[] = [];
  const count = new Map<DecorKind, number>();
  let area = 0;
  const place = (kind: DecorKind, n: number): boolean => {
    const { w, h } = DECOR_TILES[kind];
    if (area + w * h > budget || (count.get(kind) ?? 0) >= cap(kind)) return false;
    let best = -1;
    let bestScore = Infinity;
    for (let y = 0; y + h <= H; y++) {
      for (let x = 0; x + w <= W; x++) {
        if (used[y * W + x] !== 0 || !fits(x, y, w, h)) continue;
        const r = mix(seed + n * 131, y * 4096 + x) / 0xffffffff;
        // 가장자리까지 거리 (타일). 큰 가구는 가운데 쪽, 나머지는 가장자리 쪽
        const edge = Math.min(x, y, W - x - w, H - y - h);
        const cx = x + w / 2;
        const cy = y + h / 2;
        // 같은 종류가 가까이 있으면 피한다 (한 줄로 늘어서지 않게)
        let crowd = 0;
        for (const it of items) {
          if (it.kind !== kind) continue;
          const d = Math.abs(it.x / TILE + it.w / TILE / 2 - cx) + Math.abs(it.y / TILE + it.h / TILE / 2 - cy);
          if (d < 12) crowd += (12 - d) / 2;
        }
        // 큰 가구는 focus 쪽으로 모여 휴게·회의 공간을 이루고, 나머지는 방 가장자리를 따라 흩어진다
        const near = focus ? (Math.abs(cx - focus.x / TILE) + Math.abs(cy - focus.y / TILE)) / 3 : -Math.min(edge, 3);
        const score = (edgeLoving(kind) ? edge : near) + crowd + r * 4;
        if (score < bestScore) {
          bestScore = score;
          best = y * W + x;
        }
      }
    }
    if (best < 0) return false;
    const x = best % W;
    const y = Math.floor(best / W);
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) used[j * W + i] = 2;
    area += w * h;
    count.set(kind, (count.get(kind) ?? 0) + 1);
    items.push({ kind, x: x * TILE, y: y * TILE, w: w * TILE, h: h * TILE, variant: mix(seed, n) % 4 });
    return true;
  };

  let n = 0;
  // 큰 가구: 시드로 순서를 섞어 한 바퀴씩, 하나도 못 놓은 바퀴에서 멈춘다
  const order = [...BIG].sort((a, b) => mix(seed, a.length * 7 + a.charCodeAt(0)) - mix(seed, b.length * 7 + b.charCodeAt(0)));
  for (let round = 0; round < rounds; round++) {
    let placed = 0;
    for (const k of order) if (place(k, n++)) placed++;
    if (placed === 0) break;
  }
  // 작은 것: 예산이나 자리가 떨어질 때까지 번갈아
  let misses = 0;
  for (let i = 0; misses < SMALL.length && i < 400; i++) {
    if (place(SMALL[i % SMALL.length]!, n++)) misses = 0;
    else misses++;
  }
  // 아래에 있는 것을 나중에 그린다 (겹치지 않지만 그림자·러그 순서가 자연스럽게)
  return items.sort((a, b) => a.y - b.y || a.x - b.x);
}
