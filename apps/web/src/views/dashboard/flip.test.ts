import { describe, expect, it } from 'vitest';
import { stepOf, windowStep } from './flip.ts';

describe('step glide triggers (brief-30 §20-4)', () => {
  it('steps follow the container-query widths and the window steps', () => {
    expect(stepOf(900)).toBe(0);
    expect(stepOf(700)).toBe(1);
    expect(stepOf(290)).toBe(5);
    expect([windowStep(1440), windowStep(1099), windowStep(760), windowStep(759)]).toEqual([2, 1, 1, 0]);
  });
});
