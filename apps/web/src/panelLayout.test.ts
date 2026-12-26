import { describe, expect, it } from 'vitest';
import { hiddenColumns, panelMode, teamLayout, tokenShares } from './panelLayout.ts';

describe('panel mode by its own width', () => {
  it('narrow < 440 ≤ medium ≤ 760 < wide', () => {
    expect([320, 439, 440, 600, 760, 761, 1000].map(panelMode)).toEqual(['narrow', 'narrow', 'medium', 'medium', 'medium', 'wide', 'wide']);
  });

  it('team: cards when narrow, key columns + expand when medium, all columns when wide', () => {
    expect(teamLayout('narrow')).toEqual({ layout: 'cards', columns: [], expandable: false });
    const medium = teamLayout('medium');
    expect(medium.columns).toEqual(['name', 'status', 'context', 'cost']);
    expect(medium.expandable).toBe(true);
    expect(hiddenColumns(medium)).toEqual(['model', 'tokens', 'resources']);
    const wide = teamLayout('wide');
    expect(wide.columns).toHaveLength(7);
    expect(hiddenColumns(wide)).toEqual([]);
    expect(hiddenColumns(teamLayout('narrow'))).toEqual([]);
  });
});

describe('tokenShares', () => {
  it('splits input / cache read / cache write (5m+1h) / output, summing to 1', () => {
    const s = tokenShares({ input: 100, cacheRead: 700, cacheWrite5m: 50, cacheWrite1h: 50, output: 100 });
    expect(s.map((x) => [x.key, x.value, x.share])).toEqual([
      ['input', 100, 0.1],
      ['cacheRead', 700, 0.7],
      ['cacheWrite', 100, 0.1],
      ['output', 100, 0.1],
    ]);
    expect(tokenShares({ input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 }).every((x) => x.share === 0)).toBe(true);
  });
});
