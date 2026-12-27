import { describe, expect, it } from 'vitest';
import {
  CELL_H,
  CELL_W,
  chooseScale,
  chooseScaleStable,
  colsForWidth,
  colsForWidthStable,
  computeLayout,
  contentHeight,
  MAX_ROOM_W,
  RESIZE_SLACK,
  ROOM_BUCKET,
  roomForViewport,
  roomOffset,
  routeInput,
  TILE,
  GAP_TOP,
  layoutKey,
  MARGIN_BOTTOM,
  MARGIN_X,
  MIN_ROWS,
  MAX_COLS,
  MIN_COLS,
  OFFLINE_SHOW_MS,
  hideOfflineDuplicates,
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
    const rects = [...o.windows, ...o.frames, o.whiteboard, o.clock, o.gitBoard, o.rack, o.panel, o.door].sort((p, q) => p.x - q.x);
    for (let i = 0; i < rects.length; i++) {
      expect(rects[i]!.x).toBeGreaterThanOrEqual(0);
      expect(rects[i]!.x + rects[i]!.w).toBeLessThanOrEqual(l.width);
      if (i > 0) expect(rects[i]!.x).toBeGreaterThanOrEqual(rects[i - 1]!.x + rects[i - 1]!.w);
    }
    if (cols >= 6) expect(o.windows.length + o.frames.length).toBeGreaterThan(2);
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

describe('roomForViewport', () => {
  it('picks scale 2 for normal screens, 1 when 4 columns cannot fit, more on very wide screens', () => {
    expect(chooseScale(1440)).toBe(2);
    expect(chooseScale(1920)).toBe(2);
    expect(chooseScale(1024)).toBe(2);
    expect(chooseScale(700)).toBe(1); // 700/2 = 350 < roomWidth(4) = 352
    expect(chooseScale(2560)).toBe(3);
    expect(chooseScale(MAX_ROOM_W * 2)).toBe(2);
    expect(chooseScale(MAX_ROOM_W * 2 + 1)).toBe(3);
  });

  it('the room is the viewport divided by the scale, rounded down to the bucket', () => {
    const r = roomForViewport(1440, 860, 20);
    expect(r).toMatchObject({ scale: 2, wTiles: 44, hTiles: 26, cols: 8 }); // 720/16 = 45 → 44, 430/16 = 26.9 → 26
    for (const [w, h] of [[1440, 860], [1920, 1040], [1024, 660], [792, 860], [1113, 777]] as const) {
      const f = roomForViewport(w, h, 3);
      expect(f.wTiles % ROOM_BUCKET).toBe(0);
      // 남는 폭·높이는 버킷 + 한 타일보다 작다 (그 틈은 BLEED로 덮는다)
      expect(w - f.wTiles * TILE * f.scale).toBeGreaterThanOrEqual(0);
      expect(w - f.wTiles * TILE * f.scale).toBeLessThan((ROOM_BUCKET + 1) * TILE * f.scale);
      expect(h - f.hTiles * TILE * f.scale).toBeLessThan((ROOM_BUCKET + 1) * TILE * f.scale);
      // 책상 칸은 160 CSS px 이상
      expect(CELL_W * f.scale).toBeGreaterThanOrEqual(f.scale >= 2 ? 160 : 80);
      // 그리드 + 옆 통로가 방에 들어간다
      expect(roomWidth(f.cols)).toBeLessThanOrEqual(f.wTiles * TILE);
    }
  });

  it('columns fill the width up to MAX_COLS', () => {
    expect(colsForWidth(22)).toBe(MIN_COLS); // 352px = 4열 딱
    expect(colsForWidth(32)).toBe(6); // 512 - 32 = 480 / 80
    expect(colsForWidth(200)).toBe(MAX_COLS);
    expect(roomForViewport(1024, 660, 30).cols).toBe(6);
  });

  it('few desks → only as many columns as desks (min 4), so the grid gathers in the middle', () => {
    expect(roomForViewport(1920, 1040, 2).cols).toBe(MIN_COLS);
    expect(roomForViewport(1920, 1040, 6).cols).toBe(6);
    expect(roomForViewport(1920, 1040, 50).cols).toBe(MAX_COLS);
    expect(roomForViewport(1024, 660, 7).cols).toBe(6); // 폭이 6열까지
  });

  it('many agents: the room grows downward (scroll) but still spans the full width', () => {
    const r = roomForViewport(1440, 860, 40, { boss: true });
    expect(r.wTiles).toBe(44);
    const rows = 1 + Math.ceil(40 / r.cols);
    expect(r.hTiles).toBe(Math.ceil(contentHeight(rows) / TILE));
    expect(r.hTiles * TILE * r.scale).toBeGreaterThan(860);
    const l = computeLayout(Array.from({ length: 40 }, (_, i) => A(`a${i}`)), r.cols, undefined, r);
    expect(l.width).toBe(r.wTiles * TILE);
    expect(l.height).toBeGreaterThanOrEqual(contentHeight(l.rows));
  });

  it('tiny screens keep the minimum 4-column room (overflow clipped, scale 1)', () => {
    const r = roomForViewport(300, 200, 2);
    expect(r).toMatchObject({ scale: 1, cols: MIN_COLS });
    expect(r.wTiles * TILE).toBeGreaterThanOrEqual(roomWidth(MIN_COLS));
  });

  it('roomOffset centers horizontally, never negative', () => {
    expect(roomOffset(1440, 704, 2)).toBe(16);
    expect(roomOffset(300, 352, 1)).toBe(0);
  });
});

describe('computeLayout in a viewport-sized room', () => {
  it('centers the grid on tile boundaries, boss desk centered over it, aisles just outside the grid', () => {
    const room = roomForViewport(1920, 1040, 3, { boss: true });
    const l = computeLayout([A('m'), A('a'), A('b'), A('c')], room.cols, 'm', room);
    expect(l.width).toBe(room.wTiles * TILE);
    expect(l.height).toBe(room.hTiles * TILE);
    expect(l.grid.x % TILE).toBe(0);
    expect(Math.abs(l.grid.x - (l.width - l.grid.x - l.grid.w))).toBeLessThanOrEqual(TILE);
    const boss = l.desks[0]!;
    expect(boss.x + BOSS_W / 2).toBe(l.grid.x + Math.floor((l.grid.w - BOSS_W) / 2) + BOSS_W / 2);
    expect(l.desks[1]).toMatchObject({ x: l.grid.x, y: WALL_H + GAP_TOP + CELL_H });
    const r = routeInput(l, l.desks[1]!, 10, 0);
    expect(r.aisleXs).toEqual([l.grid.x - MARGIN_X / 2, l.grid.x + l.grid.w + MARGIN_X / 2]);
  });
});

describe('resize hysteresis', () => {
  it('scale goes up only with slack, down immediately', () => {
    const edge = MAX_ROOM_W * 2 + 1; // 여기서부터 3배
    expect(chooseScaleStable(edge, 2)).toBe(2);
    expect(chooseScaleStable(edge + RESIZE_SLACK, 2)).toBe(3);
    expect(chooseScaleStable(edge - 1, 3)).toBe(2);
    expect(chooseScaleStable(edge, 0)).toBe(3);
  });

  it('cols shrink immediately but only grow with one more bucket of width', () => {
    expect(colsForWidth(28)).toBe(5); // 448 - 32 = 416 / 80
    expect(colsForWidthStable(28, 4)).toBe(5 - 1); // 경계 바로 위에서는 아직 4열
    expect(colsForWidthStable(28 + ROOM_BUCKET, 4)).toBe(5);
    expect(colsForWidthStable(26, 5)).toBe(4);
  });

  it('a width that wobbles around a boundary never flips the column count back and forth', () => {
    let prev = { scale: 0, cols: 0 };
    const seen = new Set<number>();
    for (const w of [880, 896, 900, 892, 904, 898, 906, 895]) {
      const r = roomForViewport(w, 800, 5, prev.cols ? { prev } : {});
      prev = { scale: r.scale, cols: r.cols };
      seen.add(r.cols);
    }
    expect(seen.size).toBe(1);
  });

  it('is idempotent: feeding the result back as prev gives the same room', () => {
    for (const w of [700, 1000, 1440, 2100, 2600]) {
      const a = roomForViewport(w, 800, 9, { prev: { scale: 2, cols: 5 } });
      expect(roomForViewport(w, 800, 9, { prev: { scale: a.scale, cols: a.cols } })).toEqual(a);
    }
  });
});

describe('hideOfflineDuplicates (N3)', () => {
  it('hides an offline agent whose name a live agent in the office also uses', () => {
    const list = [
      { id: 'old', name: 'oma-dev', status: 'offline' },
      { id: 'new', name: 'OMA-DEV', status: 'thinking' },
      { id: 'gone', name: 'oma-git', status: 'offline' },
      { id: 'sub', name: 'oma-dev', status: 'offline', meta: { parent: 'new' } },
    ];
    expect(hideOfflineDuplicates(list).map((a) => a.id)).toEqual(['new', 'gone', 'sub']);
  });
});
