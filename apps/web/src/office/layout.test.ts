import { describe, expect, it } from 'vitest';
import {
  CELL_H,
  CELL_W,
  COLS,
  computeLayout,
  fitScale,
  GAP_TOP,
  layoutKey,
  MARGIN_BOTTOM,
  MARGIN_X,
  MIN_ROWS,
  orderAgents,
  ROOM_W,
  SUB_SEAT_OFFSETS,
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
    expect(l.width).toBe(ROOM_W);
    expect(l.height).toBe(heightFor(MIN_ROWS));
  });

  it('places desks in a 4-column grid, rows grow with agent count', () => {
    const agents = Array.from({ length: 9 }, (_, i) => A(`a${i}`));
    const l = computeLayout(agents);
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

  it('room width is fixed to 4 columns, wall objects fit and do not overlap', () => {
    const l = computeLayout([A('a')]);
    expect(l.width).toBe(MARGIN_X * 2 + COLS * CELL_W);
    const o = l.objects;
    const rects = [...o.windows, o.whiteboard, o.rack, o.panel, o.door].sort((p, q) => p.x - q.x);
    for (let i = 0; i < rects.length; i++) {
      expect(rects[i]!.x).toBeGreaterThanOrEqual(0);
      expect(rects[i]!.x + rects[i]!.w).toBeLessThanOrEqual(l.width);
      if (i > 0) expect(rects[i]!.x).toBeGreaterThanOrEqual(rects[i - 1]!.x + rects[i - 1]!.w);
    }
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

  it('layoutKey changes only when set/order/offline/parent changes', () => {
    const k1 = layoutKey([A('a'), A('b')]);
    expect(layoutKey([A('a'), A('b')])).toBe(k1);
    expect(layoutKey([A('b'), A('a')])).not.toBe(k1);
    expect(layoutKey([A('a'), A('b', { offline: true })])).not.toBe(k1);
    expect(layoutKey([A('a'), A('b', { parent: 'a' })])).not.toBe(k1);
  });
});

describe('fitScale', () => {
  it('picks the largest integer scale that fits, min 1, centered', () => {
    expect(fitScale(1000, 600, 352, 208)).toEqual({ scale: 2, x: 148, y: 92 });
    expect(fitScale(1500, 900, 352, 208)).toEqual({ scale: 4, x: 46, y: 34 });
    expect(fitScale(200, 100, 352, 208)).toMatchObject({ scale: 1, y: 0 });
  });
});
