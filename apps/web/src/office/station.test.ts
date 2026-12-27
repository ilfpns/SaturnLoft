import { describe, expect, it } from 'vitest';
import {
  AIRLOCK_FRAME,
  AIRLOCK_H,
  AIRLOCK_W,
  arcY,
  opsBoardW,
  assignSlots,
  CELL,
  computeStation,
  CONSOLE_W,
  contentHeight,
  DESK_GEOM,
  ENTRY_W,
  FIXED_W,
  fixedW,
  floorHeight,
  MAX_COLS,
  maxModulesFor,
  MIN_COLS,
  MIN_FLOOR_H,
  placePoint,
  REST_MARGIN,
  REST_SLOT,
  restModulesFor,
  restPoint,
  restW,
  ROW_PITCH,
  SHELF_MAX_H,
  stationFit,
  stationOffset,
  stationSize,
  GALLEY_W,
  AISLE_W,
  CROSS_AISLE_H,
} from './station.ts';

/** 오피스 캔버스 높이 근사 (헤더 제외) */
const H = (w: number) => (w >= 1920 ? 1000 : w >= 1440 ? 840 : 740);

describe('stationFit (A-4: room follows agent count, not viewport)', () => {
  it('cols = min(clamp(3, 8, floor((W/s − fixed(m))/92)), max(3, ceil(desks/2))), rows = max(2, ceil(desks/cols))', () => {
    const table: Record<string, { scale: number; cols: number; rows: number; modules: number }> = {};
    // (인원, 쉬는 인원): brief-3 v3.3 §3-3 표의 구성
    for (const w of [1280, 1440, 1920])
      for (const [n, resting] of [
        [5, 2],
        [7, 2],
        [12, 4],
        [30, 10],
        [50, 10],
      ] as const) {
        const f = stationFit(w, H(w), n, undefined, restModulesFor(resting));
        table[`${w}/${n}`] = { scale: f.scale, cols: f.cols, rows: f.rows, modules: f.modules };
        expect(f.cols).toBe(Math.min(Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((w / f.scale - fixedW(f.modules)) / CELL))), Math.max(MIN_COLS, Math.ceil(n / 2))));
        expect(f.rows).toBe(Math.max(2, Math.ceil(n / f.cols)));
        expect(f.cols * f.rows).toBeGreaterThanOrEqual(n);
      }
    expect(table).toEqual({
      '1280/5': { scale: 2, cols: 3, rows: 2, modules: 1 },
      '1280/7': { scale: 2, cols: 3, rows: 3, modules: 1 },
      '1280/12': { scale: 2, cols: 3, rows: 4, modules: 1 },
      '1280/30': { scale: 2, cols: 3, rows: 10, modules: 1 },
      '1280/50': { scale: 2, cols: 3, rows: 17, modules: 1 },
      '1440/5': { scale: 2, cols: 3, rows: 2, modules: 1 }, // 폭은 4열이지만 5명이면 3열
      '1440/7': { scale: 2, cols: 4, rows: 2, modules: 1 },
      '1440/12': { scale: 2, cols: 4, rows: 3, modules: 1 },
      '1440/30': { scale: 2, cols: 4, rows: 8, modules: 1 },
      '1440/50': { scale: 2, cols: 4, rows: 13, modules: 1 },
      '1920/5': { scale: 3, cols: 3, rows: 2, modules: 1 },
      '1920/7': { scale: 2, cols: 4, rows: 2, modules: 1 }, // 폭은 6열이지만 7명이면 4열
      '1920/12': { scale: 2, cols: 4, rows: 3, modules: 2 },
      '1920/30': { scale: 2, cols: 4, rows: 8, modules: 2 }, // 3개를 원하지만 화면 폭에는 2개 (나머지는 자기 책상에서 쉰다)
      '1920/50': { scale: 2, cols: 4, rows: 13, modules: 2 },
    });
  });

  it('scale = largest s in {4,3,2} where the whole station (with hull) fits; else 2 with scroll', () => {
    const big = stationFit(3000, 2000, 4);
    expect(big.scale).toBe(4);
    expect(big.width * 4).toBeLessThanOrEqual(3000);
    const mid = stationFit(1920, 1000, 5);
    expect(mid.scale).toBe(3);
    expect(mid.overflow).toBe(false);
    const many = stationFit(1280, 740, 50);
    expect(many.scale).toBe(2);
    expect(many.overflow).toBe(true);
    const tiny = stationFit(500, 300, 3);
    expect(tiny.scale).toBe(2);
    expect(tiny.cols).toBe(MIN_COLS);
  });

  it('more agents never shrink the station; the station size matches cols/rows', () => {
    let prevH = 0;
    for (let n = 0; n <= 50; n += 5) {
      const f = stationFit(1280, 740, n);
      const s = stationSize(f.cols, f.rows, f.modules);
      expect([f.width, f.height]).toEqual([s.w, s.h]);
      expect(f.height).toBeGreaterThanOrEqual(prevH);
      prevH = f.height;
    }
  });

  it('hysteresis: scale and cols go up only with slack, down immediately', () => {
    const edge = stationSize(3, 2).w * 3; // 3배로 딱 들어가는 폭
    const f = stationFit(edge, 1000, 5);
    expect(f.scale).toBe(3);
    expect(stationFit(edge - 1, 1000, 5, f).scale).toBe(2); // 바로 내려감
    const down = stationFit(edge - 1, 1000, 5);
    expect(stationFit(edge, 1000, 5, down).scale).toBe(2); // 여유 없이는 안 올라감
    expect(stationFit(edge + 16, 1000 + 16, 5, down).scale).toBe(3);
    // 열: 경계에서 흔들려도 늘었다 줄었다 하지 않는다
    const base = stationFit(1100, 2000, 40);
    const colEdge = fixedW(base.modules) + (base.cols + 1) * CELL; // 한 열 더 들어가는 논리 폭
    const at = stationFit(colEdge * 2 + 2, 2000, 40, base);
    expect(at.cols).toBe(base.cols);
    expect(stationFit(colEdge * 2 + 32, 2000, 40, base).cols).toBe(base.cols + 1);
  });

  it('station is centered, never negative', () => {
    expect(stationOffset(1280, 640, 2)).toBe(0);
    expect(stationOffset(1280, 624, 2)).toBe(16);
    expect(stationOffset(1440, 640, 2)).toBe(80);
    expect(stationOffset(500, 640, 2)).toBe(0);
  });
});

describe('rest modules (brief-3 v3.3 §3-3: m = clamp(1, 3, ceil(resting / 2)), width = m × 178 + 48)', () => {
  it('module count follows the resting headcount', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 10, 40].map(restModulesFor)).toEqual([1, 1, 1, 2, 2, 3, 3, 3, 3, 3]);
  });

  it('rest zone width = aisle + m × 178 + 2 × 24 (226 / 404 / 582 without the aisle); freed width goes to desks', () => {
    expect([1, 2, 3].map((m) => restW(m) - AISLE_W)).toEqual([226, 404, 582]);
    expect(FIXED_W).toBe(fixedW(1));
    for (const m of [1, 2, 3]) {
      const st = computeStation(4, 2, m);
      expect(st.rest.w).toBe(restW(m));
      expect(st.width).toBe(fixedW(m) + 4 * CELL);
    }
    // 7명(휴식 2명)이면 모듈 1개: 휴식 구역이 정거장 폭의 절반을 넘지 않는다
    const f = stationFit(1920, 1000, 7, undefined, restModulesFor(2));
    const st = computeStation(f.cols, f.rows, f.modules);
    expect(st.rest.w).toBeLessThan(st.width / 2);
  });

  it('modules are capped so the station never overflows the canvas width at 2× with 3 desk columns', () => {
    expect([1280, 1440, 1579, 1580, 1935, 1936].map(maxModulesFor)).toEqual([1, 1, 1, 2, 2, 3]);
    for (const w of [1100, 1280, 1440, 1600, 1920, 2560])
      for (const n of [5, 12, 30, 50]) {
        const f = stationFit(w, H(w), n, undefined, 3);
        expect(f.modules).toBe(maxModulesFor(w));
        expect(f.modules === 1 || f.width * f.scale <= w).toBe(true);
      }
  });

  it('the rest group (board · console · aquarium) fits a two-row floor', () => {
    expect(floorHeight(2)).toBe(MIN_FLOOR_H);
    expect(MIN_FLOOR_H).toBeGreaterThanOrEqual(CROSS_AISLE_H + REST_SLOT.height);
    expect(floorHeight(3)).toBeGreaterThan(floorHeight(2));
    expect(floorHeight(5) - floorHeight(4)).toBe(ROW_PITCH);
  });
});

describe('computeStation', () => {
  it('modules left → right: entry · work · rest (aisle + console modules, galley wall at its right end)', () => {
    for (const [cols, rows, m] of [
      [3, 2, 1],
      [5, 2, 2],
      [8, 7, 3],
      [3, 10, 3],
    ] as const) {
      const st = computeStation(cols, rows, m);
      expect(st.entry.x + st.entry.w).toBe(st.work.x);
      expect(st.work.x + st.work.w).toBe(st.rest.x);
      expect(st.rest.x + st.rest.w).toBe(st.inner.x + st.inner.w);
      expect(st.galley.x + st.galley.w).toBe(st.rest.x + st.rest.w);
      expect(st.galley.w).toBe(GALLEY_W);
      expect(st.desks.length).toBe(cols * rows);
      // 모듈: 통로 + 24부터 178씩, 오른쪽 여백도 24
      expect(st.consoles.length).toBe(m);
      expect(st.consoles[0]!.x).toBe(st.rest.x + AISLE_W + REST_MARGIN);
      expect(st.rest.x + st.rest.w - (st.consoles[m - 1]!.x + CONSOLE_W)).toBe(REST_MARGIN);
      st.consoles.forEach((c, i) => {
        expect(c.board).toBe(i === 0);
        expect(c.y).toBeGreaterThanOrEqual(st.floorY + CROSS_AISLE_H);
      });
      // 운영 보드: 모듈 1개면 142, 2개 이상이면 묶음 폭 − 36 (최대 284), 묶음 가운데
      const span = m * CONSOLE_W;
      expect(st.opsBoard).toMatchObject({ w: m === 1 ? 142 : Math.min(284, span - 36), h: 44 });
      expect(st.opsBoard.x).toBe(st.consoles[0]!.x + Math.floor((span - st.opsBoard.w) / 2));
      // 어항은 하나로 이어진다 (모듈 폭 − 10), 3단 그룹은 바닥 안
      expect(st.aquarium).toMatchObject({ w: m * CONSOLE_W - 10, h: 34 });
      expect(st.consoles[0]!.y + REST_SLOT.height).toBeLessThanOrEqual(st.inner.y + st.inner.h);
      // 자리 = 모듈 × 2, 모니터 오른쪽 (모니터 x + 52), 콘솔 상판 위
      expect(st.restCap).toBe(2 * m);
      expect(st.seats.length).toBe(2 * m);
      st.seats.forEach((p, i) => {
        const c = st.consoles[Math.floor(i / 2)]!;
        expect(p.x).toBe(c.x + (i % 2 ? 94 : 8) + 52);
        expect(p.y).toBeLessThan(c.y + REST_SLOT.arcEnd);
      });
      // 수경 선반: 작업 구역이 3줄 이상일 때만, 관제 그룹 아래, 모듈마다, 높이 ≤ 68
      if (rows < 3) expect(st.shelves).toEqual([]);
      else {
        expect(st.shelves.length).toBeGreaterThan(0);
        expect(st.shelves.length % m).toBe(0);
        expect(st.shelves.length / m).toBeLessThanOrEqual(rows - 2);
        for (const s of st.shelves) {
          expect(s.y).toBeGreaterThanOrEqual(st.consoles[0]!.y + REST_SLOT.height);
          expect(s.y + s.h).toBeLessThanOrEqual(st.inner.y + st.inner.h);
          expect(s.h).toBeLessThanOrEqual(SHELF_MAX_H);
        }
      }
    }
  });

  it('console top is a gentle arc: middle 8 px higher than the ends', () => {
    expect(arcY(0)).toBe(REST_SLOT.arcEnd);
    expect(arcY(CONSOLE_W / 2)).toBe(REST_SLOT.arcMid);
    expect(REST_SLOT.arcEnd - REST_SLOT.arcMid).toBe(8);
    for (let dx = 1; dx < CONSOLE_W / 2; dx++) expect(arcY(dx)).toBeLessThanOrEqual(arcY(dx - 1));
  });

  it('2–3 modules share one arc over the whole width (no W dip at module joins)', () => {
    for (const m of [2, 3]) {
      const span = m * CONSOLE_W;
      expect(arcY(0, span)).toBe(REST_SLOT.arcEnd);
      expect(arcY(span - 1, span)).toBe(REST_SLOT.arcEnd);
      expect(arcY(span / 2, span)).toBe(REST_SLOT.arcMid);
      for (let dx = 1; dx <= span / 2; dx++) expect(arcY(dx, span)).toBeLessThanOrEqual(arcY(dx - 1, span));
      for (let dx = span / 2 + 1; dx < span; dx++) expect(arcY(dx, span)).toBeGreaterThanOrEqual(arcY(dx - 1, span));
      expect(opsBoardW(m)).toBe(284);
    }
    expect(opsBoardW(1)).toBe(142);
  });

  it('desks sit inside the work module on a 92 px pitch; monitor left, star right (no overlap); hotspots inside the hull', () => {
    const st = computeStation(4, 3);
    for (const d of st.desks) {
      expect(d.x).toBeGreaterThanOrEqual(st.work.x);
      expect(d.x + CELL).toBeLessThanOrEqual(st.work.x + st.work.w);
      expect(d.y).toBeLessThan(st.inner.y + st.inner.h);
    }
    expect(st.desks[1]!.x - st.desks[0]!.x).toBe(92);
    const m = DESK_GEOM.monitor;
    // type 포즈 위성별은 x ±12 → 모니터 오른쪽 끝보다 오른쪽
    expect(DESK_GEOM.core.x - 12 - 1).toBeGreaterThan(m.x + m.w);
    expect(DESK_GEOM.core.x + 12 + 1).toBeLessThan(CELL - 3);
    for (const r of Object.values(st.hotspots)) {
      expect(r.x).toBeGreaterThanOrEqual(st.inner.x);
      expect(r.x + r.w).toBeLessThanOrEqual(st.inner.x + st.inner.w);
      expect(r.y).toBeGreaterThanOrEqual(st.inner.y);
    }
    expect(Object.keys(st.hotspots).sort()).toEqual(['airlock', 'comms', 'gitScreen', 'rack', 'whiteboard']);
    // brief-6 §3-2: 에어록 해치 36 + 문틀 5 (양옆 6px 여백), 세로 통로 24, 가로 통로 20
    expect(st.hotspots.airlock).toMatchObject({ w: AIRLOCK_W, h: AIRLOCK_H });
    expect(st.hotspots.airlock.x - AIRLOCK_FRAME - st.entry.x).toBeGreaterThanOrEqual(6);
    expect(st.entry.x + ENTRY_W - (st.hotspots.airlock.x + AIRLOCK_W + AIRLOCK_FRAME)).toBeGreaterThanOrEqual(6);
    expect(st.hotspots.airlock.y - AIRLOCK_FRAME - 7).toBeGreaterThanOrEqual(st.hotspots.comms.y + st.hotspots.comms.h);
    expect([AISLE_W, CROSS_AISLE_H]).toEqual([24, 20]);
    // 문은 입구 모듈, 첫 줄 통로 = 벽 아래 가로 통로
    expect(st.doorX).toBeGreaterThan(st.entry.x);
    expect(st.doorX).toBeLessThan(st.work.x);
    expect(st.crossY).toBe(st.desks[0]!.corridorY);
  });

  it('offline stars go to the window first, then outside below the hull', () => {
    const st = computeStation(3, 2, 1, 40);
    expect(st.windowSlots).toBeGreaterThan(0);
    for (const p of st.outside.slice(0, st.windowSlots)) expect(st.windows.some((w) => p.x >= w.x && p.x <= w.x + w.w && p.y >= w.y && p.y <= w.y + w.h)).toBe(true);
    for (const p of st.outside.slice(st.windowSlots)) expect(p.y).toBeGreaterThan(st.height);
    expect(st.outside.length).toBeGreaterThanOrEqual(40);
    expect(contentHeight(st, 40)).toBeGreaterThan(st.height);
    expect(contentHeight(st, 1)).toBe(st.height);
  });

  it('place points: desk seat, console seat, door, outside slot', () => {
    const st = computeStation(3, 2, 1, 1);
    expect(placePoint(st, { kind: 'desk', desk: 2 })).toEqual(st.desks[2]!.seat);
    expect(placePoint(st, { kind: 'rest', slot: 1 })).toEqual(st.seats[1]);
    expect(restPoint(st, 1)).toEqual(st.seats[1]);
    expect(placePoint(st, { kind: 'door' })).toEqual(st.doorPoint);
    expect(placePoint(st, { kind: 'outside', slot: 0 })).toEqual(st.outside[0]);
  });

  it('console seats never overlap (stars ±12 px apart from the next seat and the monitors)', () => {
    const st = computeStation(4, 2, 3);
    for (let i = 1; i < st.seats.length; i++) expect(st.seats[i]!.x - st.seats[i - 1]!.x).toBeGreaterThan(24);
  });
});

describe('assignSlots (idle first, then sleep; same agent keeps its seat; overflow rests at its own desk)', () => {
  it('idle sit first, sleepers next, in order', () => {
    const m = assignSlots(new Map(), ['i1', 'i2'], ['s1'], 4);
    expect([...m]).toEqual([
      ['i1', 0],
      ['i2', 1],
      ['s1', 2],
    ]);
  });

  it('more resting agents than seats: idle win, the rest stay off the map (their own desk)', () => {
    const m = assignSlots(new Map(), ['i1', 'i2', 'i3'], ['s1', 's2'], 2);
    expect([...m.keys()]).toEqual(['i1', 'i2']);
    const six = assignSlots(new Map(), ['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h', 'i', 'j'], 6);
    expect(six.size).toBe(6);
    expect(['g', 'h', 'i', 'j'].some((id) => six.has(id))).toBe(false);
  });

  it('keeps existing seats (falling asleep keeps the same seat); a newcomer takes the free one', () => {
    const prev = new Map([
      ['a', 1],
      ['b', 0],
    ]);
    const m = assignSlots(prev, ['b', 'c'], ['a'], 4);
    expect(m.get('a')).toBe(1);
    expect(m.get('b')).toBe(0);
    expect(m.get('c')).toBe(2);
  });

  it('drops seats beyond the current capacity', () => {
    const m = assignSlots(new Map([['a', 9]]), ['a'], [], 6);
    expect(m.get('a')).toBe(0);
  });
});
