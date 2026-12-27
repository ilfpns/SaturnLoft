import { describe, expect, it } from 'vitest';
import { BAR_MAX, barLength, BOARD_ROWS, fishAt, fishCount, RestZoneView } from './rest.ts';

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
