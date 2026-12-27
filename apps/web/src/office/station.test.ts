import { describe, expect, it } from 'vitest';
import {
  assignLounge,
  CELL,
  computeStation,
  contentHeight,
  FIXED_W,
  loungeColors,
  MAX_COLS,
  MIN_COLS,
  placePoint,
  SOFA_SEATS,
  stationFit,
  stationOffset,
  stationSize,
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
        expect(f.cols).toBe(Math.min(Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor((w / f.scale - FIXED_W) / CELL))), Math.max(MIN_COLS, Math.ceil(n / 2))));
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
      '1920/30': { scale: 2, cols: 6, rows: 5 },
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
      const s = stationSize(f.cols, f.rows);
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
    const colEdge = FIXED_W + (base.cols + 1) * CELL; // 한 열 더 들어가는 논리 폭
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

describe('computeStation', () => {
  it('modules left → right: entry · work · lounge · bar, lounge/bar fixed width', () => {
    for (const cols of [3, 5, 8]) {
      const st = computeStation(cols, 2);
      expect(st.entry.x + st.entry.w).toBe(st.work.x);
      expect(st.work.x + st.work.w).toBe(st.lounge.x);
      expect(st.lounge.x + st.lounge.w).toBe(st.bar.x);
      expect(st.bar.x + st.bar.w).toBe(st.inner.x + st.inner.w);
      expect(st.lounge.w).toBe(computeStation(3, 2).lounge.w);
      expect(st.desks.length).toBe(cols * 2);
      expect(st.pendants.length).toBe(cols);
    }
  });

  it('desks sit inside the work module on a 92 px pitch; hotspots inside the hull', () => {
    const st = computeStation(4, 3);
    for (const d of st.desks) {
      expect(d.x).toBeGreaterThanOrEqual(st.work.x);
      expect(d.x + 84).toBeLessThanOrEqual(st.work.x + st.work.w);
      expect(d.y).toBeLessThan(st.inner.y + st.inner.h);
    }
    expect(st.desks[1]!.x - st.desks[0]!.x).toBe(92);
    for (const r of Object.values(st.hotspots)) {
      expect(r.x).toBeGreaterThanOrEqual(st.inner.x);
      expect(r.x + r.w).toBeLessThanOrEqual(st.inner.x + st.inner.w);
      expect(r.y).toBeGreaterThanOrEqual(st.inner.y);
    }
    expect(Object.keys(st.hotspots).sort()).toEqual(['airlock', 'comms', 'gitScreen', 'rack', 'whiteboard']);
  });

  it('props only in fixed module slots (no floor scattering)', () => {
    const st = computeStation(5, 6);
    for (const p of st.props) {
      const inBar = p.x >= st.bar.x && p.x < st.bar.x + st.bar.w;
      const inEntry = p.x >= st.entry.x && p.x < st.entry.x + st.entry.w;
      expect(inBar || inEntry).toBe(true);
    }
  });

  it('lounge grows a sofa unit per 140 px of floor; offline stars go to the windows first, then outside below the hull', () => {
    expect(computeStation(3, 2).loungeSeats.length).toBe(SOFA_SEATS);
    expect(computeStation(3, 6).loungeSeats.length).toBeGreaterThan(SOFA_SEATS);
    const st = computeStation(3, 2, 40);
    expect(st.windowSlots).toBeGreaterThan(0);
    for (const p of st.outside.slice(0, st.windowSlots)) expect(st.windows.some((w) => p.x >= w.x && p.x <= w.x + w.w && p.y >= w.y && p.y <= w.y + w.h)).toBe(true);
    for (const p of st.outside.slice(st.windowSlots)) expect(p.y).toBeGreaterThan(st.height);
    expect(st.outside.length).toBeGreaterThanOrEqual(40);
    expect(contentHeight(st, 40)).toBeGreaterThan(st.height);
    expect(contentHeight(st, 1)).toBe(st.height);
  });

  it('place points: desk seat, sofa seat, outside slot', () => {
    const st = computeStation(3, 2, 1);
    expect(placePoint(st, { kind: 'desk', desk: 2 })).toEqual(st.desks[2]!.seat);
    expect(placePoint(st, { kind: 'lounge', seat: 1 })).toEqual({ x: st.loungeSeats[1]!.x, y: st.loungeSeats[1]!.y });
    expect(placePoint(st, { kind: 'outside', slot: 0 })).toEqual(st.outside[0]);
  });
});

describe('assignLounge (idle → sofa, overflow rests at the desk)', () => {
  it('fills seats in order; extra resting agents get no seat', () => {
    const m = assignLounge(new Map(), ['a', 'b', 'c', 'd', 'e'], 3);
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
    const m = assignLounge(prev, ['b', 'c', 'd', 'e'], 3);
    expect(m.get('b')).toBe(1);
    expect(m.get('c')).toBe(2);
    expect(m.get('d')).toBe(0);
    expect(m.has('e')).toBe(false);
  });

  it('drops seats beyond the current capacity', () => {
    const m = assignLounge(new Map([['a', 5]]), ['a'], 3);
    expect(m.get('a')).toBe(0);
  });
});

describe('lounge colors', () => {
  it('seeded per office from a fixed palette, deterministic', () => {
    expect(loungeColors(0)).toEqual({ sofa: 0x5a7a6a, rug: 0xb06a50 });
    expect(loungeColors(12345)).toEqual(loungeColors(12345));
    const seen = new Set(Array.from({ length: 64 }, (_, i) => JSON.stringify(loungeColors(i * 2654435761))));
    expect(seen.size).toBeGreaterThan(4);
  });
});
