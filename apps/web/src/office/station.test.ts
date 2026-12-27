import { describe, expect, it } from 'vitest';
import {
  assignSlots,
  CELL,
  computeStation,
  contentHeight,
  DESK_GEOM,
  FIXED_W,
  fixedW,
  MAX_COLS,
  MIN_COLS,
  placePoint,
  restPoint,
  stationFit,
  stationOffset,
  stationSize,
  VP_CAP,
  VP_UNIT,
} from './station.ts';

/** 오피스 캔버스 높이 근사 (헤더 제외) */
const H = (w: number) => (w >= 1920 ? 1000 : w >= 1440 ? 840 : 740);

describe('stationFit (A-4: room follows agent count, not viewport)', () => {
  it('cols = min(clamp(3, 8, floor((W/s − fixed)/92)), max(3, ceil(desks/2))), rows = max(2, ceil(desks/cols))', () => {
    const table: Record<string, { scale: number; cols: number; rows: number }> = {};
    for (const w of [1280, 1440, 1920])
      for (const n of [5, 7, 30, 50]) {
        const f = stationFit(w, H(w), n);
        table[`${w}/${n}`] = { scale: f.scale, cols: f.cols, rows: f.rows };
        expect(f.cols).toBe(Math.min(Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((w / f.scale - fixedW(f.viewports)) / CELL))), Math.max(MIN_COLS, Math.ceil(n / 2))));
        expect(f.rows).toBe(Math.max(2, Math.ceil(n / f.cols)));
        expect(f.cols * f.rows).toBeGreaterThanOrEqual(n);
      }
    expect(table).toEqual({
      '1280/5': { scale: 2, cols: 3, rows: 2 },
      '1280/7': { scale: 2, cols: 3, rows: 3 },
      '1280/30': { scale: 2, cols: 3, rows: 10 },
      '1280/50': { scale: 2, cols: 3, rows: 17 },
      '1440/5': { scale: 2, cols: 3, rows: 2 }, // 폭은 4열이지만 5명이면 3열
      '1440/7': { scale: 2, cols: 4, rows: 2 },
      '1440/30': { scale: 2, cols: 4, rows: 8 },
      '1440/50': { scale: 2, cols: 4, rows: 13 },
      '1920/5': { scale: 3, cols: 3, rows: 2 },
      '1920/7': { scale: 2, cols: 4, rows: 2 }, // 폭은 6열이지만 7명이면 4열
      '1920/30': { scale: 2, cols: 4, rows: 8 }, // 관측창이 옆으로 하나 더 (R3)
      '1920/50': { scale: 2, cols: 4, rows: 13 },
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
      const s = stationSize(f.cols, f.rows, f.viewports);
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
    const colEdge = fixedW(base.viewports) + (base.cols + 1) * CELL; // 한 열 더 들어가는 논리 폭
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

describe('viewports (R3 / v3.2: the rest zone grows sideways, never repeats vertically)', () => {
  it('one viewport per 12 agents, only while the work module keeps its 3 columns', () => {
    expect(stationFit(1280, 740, 30).viewports).toBe(1);
    expect(stationFit(1920, 1000, 30).viewports).toBe(2);
    expect(stationFit(3000, 1000, 40).viewports).toBe(4);
    expect(stationFit(1920, 1000, 5).viewports).toBe(1);
    for (const n of [5, 30, 50]) {
      const f = stationFit(1920, 1000, n);
      expect(f.width).toBe(fixedW(f.viewports) + f.cols * CELL);
      expect(f.cols).toBeGreaterThanOrEqual(MIN_COLS);
    }
  });

  it('viewports go up only with slack (no flapping at the edge)', () => {
    const f = stationFit(1920, 1000, 30);
    const edge = (FIXED_W + MIN_COLS * CELL + VP_UNIT) * 2; // 관측창 2개가 딱 들어가는 폭
    const one = stationFit(edge - 2, 1000, 30);
    expect(one.viewports).toBe(1);
    expect(stationFit(edge, 1000, 30, one).viewports).toBe(1);
    expect(stationFit(edge + 40, 1000, 30, one).viewports).toBe(2);
    expect(f.viewports).toBe(2);
  });
});

describe('computeStation', () => {
  it('modules left → right: entry · work · rest (aisle + viewports) · galley', () => {
    for (const [cols, vps] of [
      [3, 1],
      [5, 2],
      [8, 3],
    ] as const) {
      const st = computeStation(cols, 2, vps);
      expect(st.entry.x + st.entry.w).toBe(st.work.x);
      expect(st.work.x + st.work.w).toBe(st.rest.x);
      expect(st.rest.x + st.rest.w).toBe(st.galley.x);
      expect(st.galley.x + st.galley.w).toBe(st.inner.x + st.inner.w);
      expect(st.viewports.length).toBe(vps);
      expect(st.restCap).toBe(vps * VP_CAP);
      expect(st.desks.length).toBe(cols * 2);
      // 관측창은 모두 같은 줄에 옆으로 (세로 반복 없음)
      expect(new Set(st.viewports.map((v) => v.cy)).size).toBe(1);
      for (const v of st.viewports) {
        expect(v.cx - v.rx).toBeGreaterThan(st.rest.x);
        expect(v.cx + v.rx).toBeLessThan(st.galley.x);
        expect(v.cy + v.ry + 5).toBeLessThan(st.inner.y + st.inner.h);
      }
    }
    expect(VP_CAP).toBe(3);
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
    expect(st.hotspots.airlock).toMatchObject({ w: 30, h: 60 });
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

  it('place points: desk seat, rest orbit, door, outside slot', () => {
    const st = computeStation(3, 2, 1, 1);
    expect(placePoint(st, { kind: 'desk', desk: 2 })).toEqual(st.desks[2]!.seat);
    expect(placePoint(st, { kind: 'rest', slot: 1 }, 3)).toEqual(restPoint(st, 1, false, 3));
    expect(placePoint(st, { kind: 'door' })).toEqual(st.doorPoint);
    expect(placePoint(st, { kind: 'outside', slot: 0 })).toEqual(st.outside[0]);
  });
});

describe('restPoint (idle docks above the viewport, sleep on a slower inner orbit)', () => {
  const st = computeStation(4, 2, 2);
  const vp = st.viewports[0]!;

  it('stays above the glass: idle on the outer orbit, sleep on the inner one, each slot on its own viewport', () => {
    for (let t = 0; t < 120; t += 7) {
      for (let s = 0; s < VP_CAP; s++) {
        const idle = restPoint(st, s, false, t);
        const sleep = restPoint(st, s, true, t);
        for (const p of [idle, sleep]) {
          expect(Math.abs(p.x - vp.cx)).toBeLessThanOrEqual(vp.rx * 0.6 + 1);
          expect(p.y).toBeLessThan(vp.cy);
          expect(p.y).toBeGreaterThan(vp.cy - vp.ry - 16);
        }
        expect(Math.abs(sleep.x - vp.cx)).toBeLessThanOrEqual(vp.rx * 0.3 + 1);
      }
      expect(Math.abs(restPoint(st, VP_CAP, false, t).x - st.viewports[1]!.cx)).toBeLessThanOrEqual(vp.rx * 0.6 + 1);
    }
  });

  it('idle stars on one viewport never meet (same speed, evenly spaced phases); sleep orbits slower', () => {
    for (let t = 0; t < 200; t += 3) {
      const pts = Array.from({ length: VP_CAP }, (_, s) => restPoint(st, s, false, t));
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y)).toBeGreaterThan(18);
    }
    const moved = (sleeping: boolean) => Math.hypot(restPoint(st, 0, sleeping, 5).x - restPoint(st, 0, sleeping, 0).x, restPoint(st, 0, sleeping, 5).y - restPoint(st, 0, sleeping, 0).y);
    expect(moved(true)).toBeLessThan(moved(false));
  });
});

describe('assignSlots (resting → viewport slot, overflow rests at the desk)', () => {
  it('fills seats in order; extra resting agents get no seat', () => {
    const m = assignSlots(new Map(), ['a', 'b', 'c', 'd', 'e'], 3);
    expect([...m]).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
    expect(m.has('d')).toBe(false);
  });

  it('keeps existing seats stable; a freed seat goes to the next one waiting', () => {
    const prev = new Map([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
    const m = assignSlots(prev, ['b', 'c', 'd', 'e'], 3);
    expect(m.get('b')).toBe(1);
    expect(m.get('c')).toBe(2);
    expect(m.get('d')).toBe(0);
    expect(m.has('e')).toBe(false);
  });

  it('drops seats beyond the current capacity', () => {
    const m = assignSlots(new Map([['a', 5]]), ['a'], 3);
    expect(m.get('a')).toBe(0);
  });
});
