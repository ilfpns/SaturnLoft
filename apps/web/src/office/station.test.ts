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
  REST_MARGIN,
  restColsFor,
  VP_CAP,
  VP_GAP,
  VP_H,
  VP_TOP,
  VP_W,
  vpRowsFit,
  floorHeight,
  GALLEY_W,
  AISLE_W,
  CROSS_AISLE_H,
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
        expect(f.cols).toBe(Math.min(Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((w / f.scale - fixedW(restColsFor(f.rows, f.viewports))) / CELL))), Math.max(MIN_COLS, Math.ceil(n / 2))));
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
      '1920/30': { scale: 2, cols: 6, rows: 5 }, // 관측창은 세로로 쌓고 남는 폭은 책상 열로 (dev2-6)
      '1920/50': { scale: 2, cols: 6, rows: 9 },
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
    const colEdge = fixedW(restColsFor(base.rows, base.viewports)) + (base.cols + 1) * CELL; // 한 열 더 들어가는 논리 폭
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

describe('viewports (dev2-6: stacked vertically, a 2nd column only when the floor is too short)', () => {
  it('one viewport per 12 agents; one column while they fit the floor height, freed width goes to desks', () => {
    expect(stationFit(1280, 740, 30).viewports).toBe(3);
    expect(stationFit(1920, 1000, 30).viewports).toBe(3);
    expect(stationFit(3000, 1000, 40).viewports).toBe(4);
    expect(stationFit(1920, 1000, 5).viewports).toBe(1);
    for (const n of [5, 30, 50]) {
      const f = stationFit(1920, 1000, n);
      expect(restColsFor(f.rows, f.viewports)).toBe(1);
      expect(f.width).toBe(fixedW(1) + f.cols * CELL);
      expect(f.cols).toBeGreaterThanOrEqual(MIN_COLS);
    }
    // 1열 휴식 구역 = 관측창 폭 + 양쪽 24 (벽 소품 최소 폭 이상)
    const st = computeStation(4, 2, 1);
    expect(st.rest.w).toBeGreaterThanOrEqual(AISLE_W + VP_W + 2 * REST_MARGIN);
  });

  it('2 columns when the floor is too short for the stack (and only if the work module keeps 3 columns)', () => {
    const f = stationFit(1920, 1000, 13); // 2개를 원하지만 바닥은 한 개 높이
    expect(f.viewports).toBe(2);
    expect(restColsFor(f.rows, f.viewports)).toBe(2);
    expect(vpRowsFit(floorHeight(f.rows))).toBe(1);
    expect(f.width).toBe(fixedW(2) + f.cols * CELL);
    // 2열이 들어갈 폭이 없으면 한 열에 들어가는 만큼만
    const narrow = stationFit(900, 2000, 13);
    expect(restColsFor(narrow.rows, narrow.viewports)).toBe(1);
    expect(narrow.viewports).toBeLessThanOrEqual(vpRowsFit(floorHeight(narrow.rows)));
  });

  it('the 2nd column goes up only with slack (no flapping at the edge)', () => {
    const cols2 = (f: ReturnType<typeof stationFit>) => restColsFor(f.rows, f.viewports);
    let edge = 900;
    while (cols2(stationFit(edge, 400, 13)) === 1) edge++; // 2열이 처음 되는 폭 (s=2로 고정되는 낮은 화면)
    expect(edge).toBeLessThan(1920);
    const one = stationFit(edge - 1, 400, 13);
    expect(cols2(one)).toBe(1);
    expect(cols2(stationFit(edge, 400, 13, one))).toBe(1);
    expect(cols2(stationFit(edge + 40, 400, 13, one))).toBe(2);
    // 내릴 때는 바로
    const two = stationFit(edge + 40, 400, 13);
    expect(cols2(stationFit(edge - 1, 400, 13, two))).toBe(1);
  });
});

describe('computeStation', () => {
  it('modules left → right: entry · work · rest (aisle + viewports, galley wall at its right end)', () => {
    for (const [cols, rows, vps] of [
      [3, 2, 1],
      [5, 2, 2],
      [8, 7, 3],
      [6, 9, 4],
    ] as const) {
      const st = computeStation(cols, rows, vps);
      expect(st.entry.x + st.entry.w).toBe(st.work.x);
      expect(st.work.x + st.work.w).toBe(st.rest.x);
      expect(st.rest.x + st.rest.w).toBe(st.inner.x + st.inner.w);
      expect(st.galley.x + st.galley.w).toBe(st.rest.x + st.rest.w);
      expect(st.galley.w).toBe(GALLEY_W);
      expect(st.viewports.length).toBe(vps);
      expect(st.restCap).toBe(2 * vps * VP_CAP);
      expect(st.desks.length).toBe(cols * rows);
      const restCols = restColsFor(rows, vps);
      expect(new Set(st.viewports.map((v) => v.cx)).size).toBe(Math.min(vps, restCols));
      // 묶음이 휴식 구역 바닥 가운데 (좌우·위아래 여백이 같다, 반올림 ±1)
      const left = Math.min(...st.viewports.map((v) => v.cx)) - VP_W / 2;
      const right = Math.max(...st.viewports.map((v) => v.cx)) + VP_W / 2;
      expect(Math.abs(left - (st.rest.x + AISLE_W) - (st.rest.x + st.rest.w - right))).toBeLessThanOrEqual(1);
      const top = Math.min(...st.viewports.map((v) => v.cy)) - VP_TOP;
      const bottom = Math.max(...st.viewports.map((v) => v.cy)) - VP_TOP + VP_H;
      expect(Math.abs(top - (st.floorY + CROSS_AISLE_H) - (st.inner.y + st.inner.h - bottom))).toBeLessThanOrEqual(1);
      for (const v of st.viewports) {
        expect(v.cx - VP_W / 2).toBeGreaterThanOrEqual(st.rest.x + AISLE_W + REST_MARGIN - 1);
        expect(v.cx + VP_W / 2).toBeLessThanOrEqual(st.rest.x + st.rest.w - REST_MARGIN + 1);
        expect(v.cy - VP_TOP).toBeGreaterThanOrEqual(st.floorY + CROSS_AISLE_H);
        expect(v.cy + v.ry + 5).toBeLessThan(st.inner.y + st.inner.h);
      }
      // 세로로 쌓인 관측창은 겹치지 않는다
      const cys = [...new Set(st.viewports.map((v) => v.cy))].sort((p, q) => p - q);
      for (let i = 1; i < cys.length; i++) expect(cys[i]! - cys[i - 1]!).toBe(VP_H + VP_GAP);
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
    expect(placePoint(st, { kind: 'rest', slot: 1 }, 3)).toEqual(restPoint(st, 1, 3));
    expect(placePoint(st, { kind: 'door' })).toEqual(st.doorPoint);
    expect(placePoint(st, { kind: 'outside', slot: 0 })).toEqual(st.outside[0]);
  });
});

describe('restPoint (idle docks above the viewport on the outer orbit, sleep on a slower inner orbit)', () => {
  const st = computeStation(4, 2, 2);
  const vp = st.viewports[0]!;
  const ring = st.restCap / 2;

  it('stays above the glass: first half of the slots on the outer orbit, second half on the inner one, each slot on its own viewport', () => {
    for (let t = 0; t < 120; t += 7) {
      for (let s = 0; s < VP_CAP; s++) {
        const idle = restPoint(st, s, t);
        const sleep = restPoint(st, ring + s, t);
        for (const p of [idle, sleep]) {
          expect(Math.abs(p.x - vp.cx)).toBeLessThanOrEqual(vp.rx * 0.6 + 1);
          expect(p.y).toBeLessThan(vp.cy);
          expect(p.y).toBeGreaterThan(vp.cy - vp.ry - 16);
        }
        expect(Math.abs(sleep.x - vp.cx)).toBeLessThanOrEqual(vp.rx * 0.3 + 1);
      }
      const v1 = st.viewports[1]!;
      expect(Math.abs(restPoint(st, VP_CAP, t).x - v1.cx)).toBeLessThanOrEqual(vp.rx * 0.6 + 1);
      expect(Math.abs(restPoint(st, ring + VP_CAP, t).x - v1.cx)).toBeLessThanOrEqual(vp.rx * 0.3 + 1);
    }
  });

  it('stars on one viewport never meet (same speed per orbit, evenly spaced phases); the inner orbit is slower', () => {
    for (let t = 0; t < 200; t += 3) {
      const outer = Array.from({ length: VP_CAP }, (_, s) => restPoint(st, s, t));
      for (let i = 0; i < outer.length; i++) for (let j = i + 1; j < outer.length; j++) expect(Math.hypot(outer[i]!.x - outer[j]!.x, outer[i]!.y - outer[j]!.y)).toBeGreaterThan(18);
      const inner = Array.from({ length: VP_CAP }, (_, s) => restPoint(st, ring + s, t));
      for (let i = 0; i < inner.length; i++) for (let j = i + 1; j < inner.length; j++) expect(Math.hypot(inner[i]!.x - inner[j]!.x, inner[i]!.y - inner[j]!.y)).toBeGreaterThan(8);
    }
    const moved = (slot: number) => Math.hypot(restPoint(st, slot, 5).x - restPoint(st, slot, 0).x, restPoint(st, slot, 5).y - restPoint(st, slot, 0).y);
    expect(moved(ring)).toBeLessThan(moved(0));
  });
});

describe('assignSlots (idle → outer orbit, sleep → inner orbit; the desk only when the rest zone is full)', () => {
  it('idle and sleeping stars both get a seat while there is room (separate orbits)', () => {
    // 1 관측창 = 바깥 3 + 안쪽 3. dev2-5 states: idle 2 + sleep 3 → 모두 관측창
    const m = assignSlots(new Map(), ['sit', 'rest'], ['archivist', 'courier', 'cartographer'], 6);
    expect([...m]).toEqual([
      ['sit', 0],
      ['rest', 1],
      ['archivist', 3],
      ['courier', 4],
      ['cartographer', 5],
    ]);
  });

  it('a full orbit overflows into the other one; only beyond the whole rest zone does a star stay at its desk', () => {
    const m = assignSlots(new Map(), [], ['a', 'b', 'c', 'd', 'e'], 6);
    expect(m.get('d')).toBe(0);
    expect(m.get('e')).toBe(1);
    const full = assignSlots(new Map(), ['i1', 'i2', 'i3', 'i4'], ['s1', 's2', 's3', 's4'], 6);
    expect(full.size).toBe(6);
    expect(full.has('i4') && full.has('s4')).toBe(false);
    expect(full.get('i1')).toBe(0);
    expect(full.get('s1')).toBe(3);
  });

  it('keeps existing seats on the right orbit; falling asleep moves the star inward when there is room', () => {
    const prev = new Map([
      ['a', 0],
      ['b', 1],
      ['c', 3],
    ]);
    const m = assignSlots(prev, ['b'], ['c', 'a'], 6);
    expect(m.get('b')).toBe(1);
    expect(m.get('c')).toBe(3);
    expect(m.get('a')).toBe(4);
    // 안쪽 궤도가 꽉 찼으면 잠든 별은 예전(바깥) 자리를 지킨다
    const crowded = assignSlots(new Map([['x', 2], ['p', 3], ['q', 4], ['r', 5]]), [], ['p', 'q', 'r', 'x'], 6);
    expect(crowded.get('x')).toBe(2);
  });

  it('drops seats beyond the current capacity', () => {
    const m = assignSlots(new Map([['a', 9]]), ['a'], [], 6);
    expect(m.get('a')).toBe(0);
  });
});
