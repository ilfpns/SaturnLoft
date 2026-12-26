import { describe, expect, it } from 'vitest';
import {
  CELL_H,
  CELL_W,
  chooseCols,
  chooseColsStable,
  computeLayout,
  fitScaleStable,
  RESIZE_SLACK,
  fitScale,
  GAP_TOP,
  layoutKey,
  MARGIN_BOTTOM,
  MARGIN_X,
  MIN_ROWS,
  MAX_COLS,
  MIN_COLS,
  OFFLINE_SHOW_MS,
  orderAgents,
  roomWidth,
  SUB_SEAT_OFFSETS,
  BOSS_SUB_SEAT_OFFSETS,
  BOSS_W,
  visibleInOffice,
  WALL_H,
  type LayoutAgent,
} from './layout.ts';

const A = (id: string, extra: Partial<LayoutAgent> = {}): LayoutAgent => ({ id, offline: false, ...extra });
const heightFor = (rows: number) => WALL_H + GAP_TOP + rows * CELL_H + MARGIN_BOTTOM;

describe('computeLayout', () => {
  it('empty office keeps the minimum size', () => {
    const l = computeLayout([]);
    expect(l.desks).toEqual([]);
    expect(l.rows).toBe(MIN_ROWS);
    expect(l.width).toBe(roomWidth(MIN_COLS));
    expect(l.height).toBe(heightFor(MIN_ROWS));
  });

  it('places desks in a 4-column grid, rows grow with agent count', () => {
    const agents = Array.from({ length: 9 }, (_, i) => A(`a${i}`));
    const l = computeLayout(agents, 4);
    expect(l.desks.map((d) => [d.col, d.row])).toEqual([
      [0, 0], [1, 0], [2, 0], [3, 0],
      [0, 1], [1, 1], [2, 1], [3, 1],
      [0, 2],
    ]);
    expect(l.desks[5]).toMatchObject({ x: MARGIN_X + CELL_W, y: WALL_H + GAP_TOP + CELL_H });
    expect(l.rows).toBe(3);
    expect(l.height).toBe(heightFor(3));
    // 모든 책상이 방 안에
    for (const d of l.desks) {
      expect(d.x + CELL_W).toBeLessThanOrEqual(l.width);
      expect(d.y + CELL_H).toBeLessThanOrEqual(l.height);
    }
  });

  it('more columns → wider room, fewer rows', () => {
    const agents = Array.from({ length: 17 }, (_, i) => A(`a${i}`));
    const l4 = computeLayout(agents, 4);
    const l7 = computeLayout(agents, 7);
    expect([l4.rows, l7.rows]).toEqual([5, 3]);
    expect(l7.width).toBe(roomWidth(7));
    expect(l7.desks[7]).toMatchObject({ col: 0, row: 1 });
    expect(l7.desks[6]).toMatchObject({ col: 6, row: 0, x: MARGIN_X + 6 * CELL_W });
  });

  it.each([4, 5, 6, 7, 8])('wall objects fit and do not overlap at %i columns', (cols) => {
    const l = computeLayout([A('a')], cols);
    expect(l.width).toBe(MARGIN_X * 2 + cols * CELL_W);
    const o = l.objects;
    const rects = [...o.windows, o.whiteboard, o.clock, o.gitBoard, o.rack, o.panel, o.door].sort((p, q) => p.x - q.x);
    for (let i = 0; i < rects.length; i++) {
      expect(rects[i]!.x).toBeGreaterThanOrEqual(0);
      expect(rects[i]!.x + rects[i]!.w).toBeLessThanOrEqual(l.width);
      if (i > 0) expect(rects[i]!.x).toBeGreaterThanOrEqual(rects[i - 1]!.x + rects[i - 1]!.w);
    }
    if (cols >= 6) expect(o.windows.length).toBeGreaterThan(2);
  });
});

describe('chooseCols', () => {
  it('fits columns to the width at scale 2, clamped to 4..8', () => {
    expect(chooseCols(400)).toBe(MIN_COLS);
    expect(chooseCols(1280)).toBe(7); // 640 - 32 = 608 / 80
    expect(chooseCols(1000)).toBe(5);
    expect(chooseCols(4000)).toBe(MAX_COLS);
    // 고른 열 수의 방은 배율 2로 가로에 들어간다
    for (const w of [720, 1000, 1280, 1440]) expect(roomWidth(chooseCols(w)) * 2).toBeLessThanOrEqual(w);
  });
});

describe('visibleInOffice', () => {
  const now = 100 * 60_000;
  it('hides offline agents older than 10 minutes; others always visible', () => {
    expect(visibleInOffice({ status: 'idle', lastTs: 0 }, now)).toBe(true);
    expect(visibleInOffice({ status: 'offline', lastTs: 0, statusSince: now - OFFLINE_SHOW_MS }, now)).toBe(true);
    expect(visibleInOffice({ status: 'offline', lastTs: now, statusSince: now - OFFLINE_SHOW_MS - 1 }, now)).toBe(false);
    // statusSince가 없으면 lastTs 기준
    expect(visibleInOffice({ status: 'offline', lastTs: now - 60_000 }, now)).toBe(true);
    expect(visibleInOffice({ status: 'offline', lastTs: 0 }, now)).toBe(false);
  });
});

describe('main agent desk', () => {
  it('puts the main agent at a big desk front-center; the grid starts one row lower', () => {
    const l = computeLayout([A('a'), A('m'), A('b'), A('m:s', { parent: 'm' })], 4, 'm');
    const boss = l.desks[0]!;
    expect(boss).toMatchObject({ agentId: 'm', boss: true, y: WALL_H + GAP_TOP, x: Math.floor((l.width - BOSS_W) / 2) });
    expect(l.desks.slice(1).map((d) => [d.agentId, d.col, d.row, d.y])).toEqual([
      ['a', 0, 0, WALL_H + GAP_TOP + CELL_H],
      ['b', 1, 0, WALL_H + GAP_TOP + CELL_H],
    ]);
    expect(l.subs).toEqual([{ agentId: 'm:s', parentId: 'm', seat: 0, x: boss.x + BOSS_SUB_SEAT_OFFSETS[0]!.x, y: boss.y + BOSS_SUB_SEAT_OFFSETS[0]!.y }]);
    expect(boss.x + BOSS_W).toBeLessThanOrEqual(l.width);
    expect(l.rows).toBe(MIN_ROWS);
    expect(computeLayout(Array.from({ length: 9 }, (_, i) => A(`a${i}`)), 4, 'a0').rows).toBe(3); // 1(메인) + ceil(8/4)
  });

  it('unknown main id → normal grid', () => {
    expect(computeLayout([A('a')], 4, 'ghost').desks.every((d) => !d.boss)).toBe(true);
    expect(layoutKey([A('a')], 4, 'a')).not.toBe(layoutKey([A('a')], 4));
  });
});

describe('subagent seats', () => {
  it('seats subagents next to their parent desk', () => {
    const l = computeLayout([A('p'), A('q'), A('p:s1', { parent: 'p' }), A('p:s2', { parent: 'p' })]);
    expect(l.desks.map((d) => d.agentId)).toEqual(['p', 'q']);
    const p = l.desks[0]!;
    expect(l.subs).toEqual([
      { agentId: 'p:s1', parentId: 'p', seat: 0, x: p.x + SUB_SEAT_OFFSETS[0]!.x, y: p.y + SUB_SEAT_OFFSETS[0]!.y },
      { agentId: 'p:s2', parentId: 'p', seat: 1, x: p.x + SUB_SEAT_OFFSETS[1]!.x, y: p.y + SUB_SEAT_OFFSETS[1]!.y },
    ]);
    // 보조 의자는 그 칸 안에
    for (const s of l.subs) {
      expect(s.x + 10).toBeLessThanOrEqual(p.x + CELL_W);
    }
  });

  it('gives overflow subagents and orphans a normal desk', () => {
    const l = computeLayout([
      A('p'),
      A('p:1', { parent: 'p' }),
      A('p:2', { parent: 'p' }),
      A('p:3', { parent: 'p' }),
      A('orphan', { parent: 'missing' }),
    ]);
    expect(l.subs.map((s) => s.agentId)).toEqual(['p:1', 'p:2']);
    expect(l.desks.map((d) => d.agentId)).toEqual(['p', 'p:3', 'orphan']);
  });

  it('a sub of a seated sub gets its own desk', () => {
    const l = computeLayout([A('p'), A('s', { parent: 'p' }), A('ss', { parent: 's' })]);
    expect(l.subs.map((s) => s.agentId)).toEqual(['s']);
    expect(l.desks.map((d) => d.agentId)).toEqual(['p', 'ss']);
  });
});

describe('orderAgents', () => {
  it('keeps first-seen order and pushes offline to the back (stable)', () => {
    const agents = [A('c'), A('a', { offline: true }), A('b'), A('d', { offline: true }), A('new')];
    const order = orderAgents(agents, ['a', 'b', 'c', 'd']).map((a) => a.id);
    expect(order).toEqual(['b', 'c', 'new', 'a', 'd']);
  });

  it('layoutKey changes only when set/order/offline/parent/cols changes', () => {
    expect(layoutKey([A('a')], 4)).not.toBe(layoutKey([A('a')], 5));
    const k1 = layoutKey([A('a'), A('b')]);
    expect(layoutKey([A('a'), A('b')])).toBe(k1);
    expect(layoutKey([A('b'), A('a')])).not.toBe(k1);
    expect(layoutKey([A('a'), A('b', { offline: true })])).not.toBe(k1);
    expect(layoutKey([A('a'), A('b', { parent: 'a' })])).not.toBe(k1);
  });
});

describe('fitScale', () => {
  it('picks the largest integer scale that fits both ways, centered', () => {
    expect(fitScale(1000, 600, 352, 208)).toEqual({ scale: 2, x: 148, y: 92 });
    expect(fitScale(1500, 900, 352, 208)).toEqual({ scale: 4, x: 46, y: 34 });
  });

  it('keeps scale 2 when only the height is short (vertical scroll instead of shrinking)', () => {
    expect(fitScale(1280, 760, 592, 528)).toEqual({ scale: 2, x: 48, y: 0 });
  });

  it('drops to 1 only when the width cannot fit scale 2', () => {
    expect(fitScale(500, 300, 352, 208)).toMatchObject({ scale: 1, x: 74 });
    expect(fitScale(200, 100, 352, 208)).toMatchObject({ scale: 1, x: 0, y: 0 });
  });
});

describe('resize hysteresis', () => {
  it('cols shrink immediately but only grow with RESIZE_SLACK of room to spare', () => {
    // 배율 2에서 5열 경계 = (2*16 + 5*80) * 2 = 864px
    expect(chooseCols(864)).toBe(5);
    expect(chooseColsStable(864, 4)).toBe(4); // 경계 딱 위에서는 아직 4열 유지
    expect(chooseColsStable(864 + RESIZE_SLACK, 4)).toBe(5);
    expect(chooseColsStable(863, 5)).toBe(4); // 줄일 때는 바로
    expect(chooseColsStable(870, 5)).toBe(5);
    expect(chooseColsStable(1280, 0)).toBe(chooseCols(1280)); // 처음
  });

  it('a width that wobbles around a boundary never flips the column count back and forth', () => {
    let cols = chooseColsStable(850, 0);
    const seen = new Set([cols]);
    for (const w of [860, 866, 862, 868, 861, 870, 865]) {
      cols = chooseColsStable(w, cols);
      seen.add(cols);
    }
    expect(seen).toEqual(new Set([4]));
  });

  it('scale goes up only with slack, down immediately', () => {
    const roomW = 352;
    const roomH = 208;
    expect(fitScaleStable(1056, 900, roomW, roomH, 2).scale).toBe(2); // 3배 경계 딱 위 → 유지
    expect(fitScaleStable(1056 + RESIZE_SLACK, 900, roomW, roomH, 2).scale).toBe(3);
    expect(fitScaleStable(1000, 900, roomW, roomH, 3).scale).toBe(2);
    expect(fitScaleStable(1056, 900, roomW, roomH, 0).scale).toBe(3);
  });
});
