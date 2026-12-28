import { describe, expect, it } from 'vitest';
import {
  BAR_MAX,
  barLength,
  benchLength,
  boardGeom,
  BOARD_ROWS,
  CELL_PITCH,
  EQUIP_KINDS,
  equipKind,
  equipLayout,
  equipRows,
  equipSlots,
  equipWave,
  fishAt,
  fishCount,
  fuelCellCount,
  LOCKER_PITCH,
  LOW_MIN_H,
  lockerCount,
  palletCount,
  RestZoneView,
  SLOT_H,
  TANK_PITCH,
  tankCount,
  TANK_H,
  tankTop,
  TANK_W,
  warnAlpha,
} from './rest.ts';

describe('ops board bars (brief-3 v3.3 §3-1: length ∝ agents in that status, max 40)', () => {
  it('seven rows, one per status', () => {
    expect(BOARD_ROWS).toEqual(['tool', 'thinking', 'writing', 'waiting-user', 'error', 'done', 'idle']);
  });

  it('longest status = 40 px, others proportional, empty = 0 (at least 2 px when someone is there)', () => {
    expect(RestZoneView.bars([4, 2, 0, 1, 0, 0, 8])).toEqual([20, 10, 0, 5, 0, 0, BAR_MAX]);
    expect(barLength(1, 50)).toBe(2);
    expect(barLength(0, 5)).toBe(0);
    expect(RestZoneView.bars([0, 0, 0, 0, 0, 0, 0])).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('a wider board (2+ modules) stretches the bar and sparkline areas', () => {
    expect(boardGeom(142)).toEqual({ barX: 15, barMax: BAR_MAX, sparkX: 76, sparkW: 56 });
    const g = boardGeom(284);
    expect(g.barMax).toBe(BAR_MAX + 71);
    expect(g.sparkW).toBe(56 + 71);
    expect(g.sparkX + g.sparkW).toBe(284 - 10);
    expect(g.barX + g.barMax).toBeLessThan(g.sparkX);
    expect(RestZoneView.bars([1, 0, 0, 0, 0, 0, 2], g.barMax)).toEqual([56, 0, 0, 0, 0, 0, 111]);
  });
});

describe('aquarium fish', () => {
  it('3 per module, at most 9', () => {
    expect([1, 2, 3, 4].map(fishCount)).toEqual([3, 6, 9, 9]);
  });

  it('stay inside the water, swim back and forth, flip when turning', () => {
    const w = 168;
    const dirs = new Set<number>();
    for (let i = 0; i < 9; i++)
      for (let t = 0; t < 200; t += 1.7) {
        const p = fishAt(i, 9, w, t, false);
        expect(p.x).toBeGreaterThanOrEqual(8 - 1);
        expect(p.x).toBeLessThanOrEqual(w - 8 + 1);
        expect(p.y).toBeGreaterThanOrEqual(4);
        expect(p.y).toBeLessThanOrEqual(34 - 6);
        dirs.add(p.dir);
      }
    expect(dirs).toEqual(new Set([1, -1]));
  });

  it('reduced motion: fixed, non-overlapping spots that do not change with time', () => {
    const at0 = Array.from({ length: 6 }, (_, i) => fishAt(i, 6, 340, 0, true));
    const at9 = Array.from({ length: 6 }, (_, i) => fishAt(i, 6, 340, 9, true));
    expect(at9).toEqual(at0);
    for (let i = 1; i < at0.length; i++) expect(at0[i]!.x - at0[i - 1]!.x).toBeGreaterThan(8);
  });
});

describe('station equipment under the rest zone (brief-11 A)', () => {
  it('rotates lockers → cargo + fuel → tanks → bench by row index % 4, never the same kind twice in a row', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(equipKind)).toEqual(['lockers', 'cargo', 'tanks', 'bench', 'lockers', 'cargo', 'tanks', 'bench']);
    for (let i = 1; i < 12; i++) expect(equipKind(i)).not.toBe(equipKind(i - 1));
    expect(EQUIP_KINDS).not.toContain('shelf');
  });

  it('merges module slots of the same row into one, top to bottom', () => {
    const rows = equipRows([
      { x: 280, y: 400, w: 174, h: 68 },
      { x: 102, y: 400, w: 174, h: 68 },
      { x: 102, y: 300, w: 174, h: 68 },
      { x: 280, y: 300, w: 174, h: 68 },
    ]);
    expect(rows).toEqual([
      { x: 102, y: 300, w: 352, h: 68 },
      { x: 102, y: 400, w: 352, h: 68 },
    ]);
  });

  it('repeat counts follow the width (no stretching)', () => {
    expect([174, 352, 530].map(lockerCount)).toEqual([5, 12, 19]);
    expect([174, 352, 530].map(tankCount)).toEqual([3, 6, 9]);
    expect([174, 352, 530].map(palletCount)).toEqual([2, 4, 5]);
    expect([174, 352, 530].map(fuelCellCount)).toEqual([5, 18, 32]);
    expect([174, 352].map(benchLength)).toEqual([96, 194]);
    // mock width 180: 6 lockers, 3 tanks, 5 fuel cells
    expect([lockerCount(180), tankCount(180), fuelCellCount(180)]).toEqual([6, 3, 5]);
  });

  it('every layout is centred with side margins ≥ 6 and fixed pitches', () => {
    for (const w of [174, 352, 530])
      for (let row = 0; row < 5; row++) {
        const r = { x: 100, y: 300, w, h: 68 };
        const kind = row === 4 ? 'crates' : undefined;
        const L = equipLayout(r, row, kind);
        expect(L).toEqual(equipLayout(r, row, kind));
        const left = L.left - r.x;
        const right = r.x + r.w - L.right;
        expect(left).toBeGreaterThanOrEqual(6);
        expect(right).toBeGreaterThanOrEqual(6);
        expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
        const pitch = { lockers: LOCKER_PITCH, cargo: CELL_PITCH, tanks: TANK_PITCH }[L.kind as 'lockers'];
        if (pitch) for (let i = 1; i < L.xs.length; i++) expect(L.xs[i]! - L.xs[i - 1]!).toBe(pitch);
        if (L.kind === 'bench') expect(L.xs).toHaveLength(2);
        if (L.kind === 'crates') for (let i = 1; i < L.xs.length; i++) expect(L.xs[i]! - L.xs[i - 1]!).toBe(90);
      }
  });

  it('life-support tanks: mock size 36×28 on the floor line, 3 on one module like the mock', () => {
    const r = { x: 102, y: 400, w: 174, h: 68 };
    const L = equipLayout(r, 2);
    expect(L.kind).toBe('tanks');
    expect(L.xs).toHaveLength(3);
    expect([TANK_W, TANK_H]).toEqual([36, 28]);
    // same floor as lockers / bench (slot bottom − 8), pipes hang off the tank top, all inside the slot
    expect(tankTop(r) + TANK_H).toBe(r.y + r.h - 8);
    expect(tankTop(r) - 22).toBeGreaterThanOrEqual(r.y);
    const span = L.xs[L.xs.length - 1]! + TANK_W - L.xs[0]!;
    expect(L.xs[0]! - r.x).toBeGreaterThanOrEqual(6);
    expect(r.x + r.w - (L.xs[0]! + span)).toBeGreaterThanOrEqual(6);
  });

  it('full-height rows keep their slots and rotation', () => {
    const shelves = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 102, y: 321 + i * 69, w: 174, h: 68 }));
    expect(equipSlots(shelves).map((s) => [s.r.y, s.r.h, s.kind])).toEqual(shelves.map((r, i) => [r.y, 68, equipKind(i)]));
  });

  it('a leftover gap shorter than one slot: low cargo crates only, nothing under 40, never squashed lockers', () => {
    const row = (y: number, h: number) => ({ x: 102, y, w: 174, h });
    // one short gap (12 agents, 3 desk rows)
    expect(equipSlots([row(321, 30)])).toEqual([]);
    expect(equipSlots([row(321, 39)])).toEqual([]);
    expect(equipSlots([row(321, 40)])).toEqual([{ r: row(321, 40), row: 0, kind: 'crates' }]);
    expect(equipSlots([row(321, 57)]).map((s) => s.kind)).toEqual(['crates']);
    // two 57-tall rows → one full slot + 45 left → crates
    const two = equipSlots([row(321, 57), row(378, 57)]);
    expect(two.map((s) => [s.r.y, s.r.h, s.kind])).toEqual([
      [321, SLOT_H, 'lockers'],
      [390, 45, 'crates'],
    ]);
    // five 67-tall rows (gap 1) → four full slots + 63 left
    const five = equipSlots([0, 1, 2, 3, 4].map((i) => row(321 + i * 67, 67)));
    expect(five.map((s) => s.kind)).toEqual(['lockers', 'cargo', 'tanks', 'bench', 'crates']);
    for (const s of [...two, ...five]) {
      if (s.kind !== 'crates') expect(s.r.h).toBe(SLOT_H);
      else expect(s.r.h).toBeGreaterThanOrEqual(LOW_MIN_H);
    }
    // module slots on one row merge first, the crates row spans both
    const wide = equipSlots([row(321, 50), { x: 280, y: 321, w: 174, h: 50 }]);
    expect(wide).toEqual([{ r: { x: 102, y: 321, w: 352, h: 50 }, row: 0, kind: 'crates' }]);
    // the crates sit on the same floor as the other kinds and are never clipped (top crate dropped)
    const L = equipLayout(wide[0]!.r, 0, 'crates');
    expect(L.xs).toHaveLength(palletCount(352));
  });

  it('motion: lights pulse 1 ↔ 0.55, liquid and gauges move ±1 px; all still under reduced motion', () => {
    const as = Array.from({ length: 50 }, (_, i) => warnAlpha(i * 0.05, false));
    expect(Math.max(...as)).toBeLessThanOrEqual(1);
    expect(Math.min(...as)).toBeGreaterThanOrEqual(0.55);
    expect(warnAlpha(0, false)).toBeCloseTo(1);
    expect(warnAlpha(1.2, false)).toBeCloseTo(0.55);
    const ws = new Set(Array.from({ length: 80 }, (_, i) => equipWave(3, i * 0.1, 4, false)));
    expect(ws).toEqual(new Set([-1, 0, 1]));
    for (const t of [0, 1.3, 7.7]) {
      expect(warnAlpha(t, true)).toBe(1);
      expect(equipWave(2, t, 6, true)).toBe(0);
    }
  });
});
