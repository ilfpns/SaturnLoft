import { describe, expect, it } from 'vitest';
import { resizePair, template } from './ResizeRow.tsx';

describe('dashboard gutters (brief-30 §20-2)', () => {
  const px = (fr: number[], total: number) => fr.map((f) => Math.round((f / fr.reduce((a, b) => a + b, 0)) * total));
  it('only the two neighbours trade width, each stops at its minimum', () => {
    const w = [300, 300, 300];
    expect(px(resizePair(w, [260, 260, 260], 0, 20), 900)).toEqual([320, 280, 300]);
    expect(px(resizePair(w, [260, 260, 260], 0, 200), 900)).toEqual([340, 260, 300]);
    expect(px(resizePair(w, [260, 260, 260], 1, -200), 900)).toEqual([300, 260, 340]);
  });
  it('open cards\' fr are normalised to sum to 1 (a lone 0.84fr card must still fill the row — §34-2 fix 4)', () => {
    expect(template([0.84, 1.16, 1], [false, true, true], [260, 260, 260])).toBe('minmax(260px, 1fr) 12px 56px 12px 56px');
    const sum = (tpl: string) => [...tpl.matchAll(/([\d.]+)fr/g)].reduce((n, m) => n + Number(m[1]), 0);
    expect(sum(template([0.84, 1.16, 1], [false, false, true], [260, 260, 260]))).toBeCloseTo(1, 3);
    expect(sum(template([0.84, 1.16, 1], [false, false, false], [260, 260, 260]))).toBeCloseTo(1, 3);
  });
});
