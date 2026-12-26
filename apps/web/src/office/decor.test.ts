import { describe, expect, it } from 'vitest';
import { computeLayout, roomForViewport, routeInput, TILE, type LayoutAgent, type Rect } from './layout.ts';
import { DECOR_DENSITY, DECOR_TILES, decorFocus, decorKeepOut, packDecor, type DecorItem } from './decor.ts';
import { DESK, BOSS_DESK } from './sprites.ts';
import { walkPath } from './walk.ts';
import { hashString } from './palette.ts';

const A = (id: string): LayoutAgent => ({ id, offline: false });
const agents = (n: number) => Array.from({ length: n }, (_, i) => A(`a${i}`));

function scene(w: number, h: number, n: number, seed = 'Oh-my-Agents', main = true) {
  const list = agents(n);
  const mainId = main && n > 0 ? 'a0' : undefined;
  const room = roomForViewport(w, h, n - (mainId ? 1 : 0), { boss: !!mainId });
  const l = computeLayout(list, room.cols, mainId, room);
  const items = packDecor({ wTiles: l.width / TILE, hTiles: l.height / TILE, keepOut: decorKeepOut(l), focus: decorFocus(l), seed: hashString(seed) });
  return { l, items };
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 경로 선분을 걷는 캐릭터 몸 폭(16px)·키(24px)만큼 넓힌 사각형 */
function segRect(p: { x: number; y: number }, q: { x: number; y: number }): Rect {
  const x0 = Math.min(p.x, q.x) - 8;
  const x1 = Math.max(p.x, q.x) + 8;
  const y0 = Math.min(p.y, q.y) - 24;
  const y1 = Math.max(p.y, q.y);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

describe('packDecor', () => {
  it('is deterministic per office id, different between offices', () => {
    const a = scene(1440, 860, 6).items;
    expect(scene(1440, 860, 6).items).toEqual(a);
    const b = scene(1440, 860, 6, 'other-office').items;
    expect(b).not.toEqual(a);
  });

  it.each([
    [1440, 860, 6],
    [1920, 1040, 4],
    [1024, 660, 9],
    [792, 860, 3],
    [2560, 1380, 12],
  ])('%ix%i with %i agents: no overlap with desks, keep-out zones, walk paths, or each other', (w, h, n) => {
    const { l, items } = scene(w, h, n);
    const keep = decorKeepOut(l);
    for (const d of items) {
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.y).toBeGreaterThanOrEqual(0);
      expect(d.x + d.w).toBeLessThanOrEqual(l.width);
      expect(d.y + d.h).toBeLessThanOrEqual(l.height);
      expect(d.x % TILE).toBe(0);
      expect(DECOR_TILES[d.kind]).toEqual({ w: d.w / TILE, h: d.h / TILE });
      for (const k of keep) expect(overlaps(d, k)).toBe(false);
      for (const s of l.desks) expect(overlaps(d, { x: s.x, y: s.y, w: s.boss ? 112 : 80, h: 64 })).toBe(false);
    }
    // 서로 겹치지 않고 한 타일씩 떨어져 있다
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        expect(overlaps({ x: a.x - TILE, y: a.y - TILE, w: a.w + 2 * TILE, h: a.h + 2 * TILE }, items[j]!)).toBe(false);
      }
    // 모든 책상의 라운지 길이 장식을 피한다
    for (const d of l.desks) {
      const path = walkPath(routeInput(l, d, (d.boss ? BOSS_DESK : DESK).charX, 1));
      for (let i = 1; i < path.length; i++) for (const it of items) expect(overlaps(segRect(path[i - 1]!, path[i]!), it)).toBe(false);
    }
  });

  it('density grows with free floor and stays within the budget', () => {
    const area = (items: DecorItem[]) => items.reduce((s, d) => s + (d.w / TILE) * (d.h / TILE), 0);
    const small = scene(1024, 660, 4);
    const big = scene(1920, 1040, 4);
    expect(big.items.length).toBeGreaterThan(small.items.length);
    expect(big.items.length).toBeGreaterThanOrEqual(6);
    expect(big.items.some((d) => d.kind === 'meeting' || d.kind === 'sofa')).toBe(true);
    for (const { l, items } of [small, big]) {
      const free = (l.width / TILE) * (l.height / TILE) - decorKeepOut(l).reduce((s, r) => s + Math.ceil(r.w / TILE) * Math.ceil(r.h / TILE), 0);
      expect(area(items)).toBeLessThanOrEqual(free * DECOR_DENSITY + 1);
    }
  });

  it('nothing inside the desk grid; when desks fill the height, decor only goes beside the grid', () => {
    const { l, items } = scene(1440, 860, 40);
    expect(l.height).toBeGreaterThan(860 / 2); // 스크롤하는 방
    for (const d of items) {
      expect(overlaps(d, l.grid)).toBe(false);
      const beside = d.x + d.w <= l.grid.x || d.x >= l.grid.x + l.grid.w;
      const below = d.y >= l.grid.y + l.grid.h;
      expect(beside || below).toBe(true);
    }
  });

  it('empty floor (no free tiles) → no decor', () => {
    expect(packDecor({ wTiles: 10, hTiles: 6, keepOut: [{ x: 0, y: 0, w: 160, h: 96 }], seed: 1 })).toEqual([]);
  });
});
