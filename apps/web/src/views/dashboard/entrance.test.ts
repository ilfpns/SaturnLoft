import { describe, expect, it } from 'vitest';
import { formatPart, splitNumber } from './entrance.tsx';

describe('dashboard entrance count-up (brief-30 §22)', () => {
  it('keeps units, symbols, decimals and grouping', () => {
    expect(splitNumber('$13.95')).toMatchObject({ pre: '$', value: 13.95, decimals: 2, post: '' });
    expect(splitNumber('52.2M')).toMatchObject({ pre: '', value: 52.2, decimals: 1, post: 'M' });
    expect(splitNumber('1,204개')).toMatchObject({ value: 1204, grouped: true, post: '개' });
    expect(splitNumber('—')).toBeNull();
    expect(formatPart(1203.6, 0, true)).toBe('1,204');
    expect(formatPart(6.5, 2, false)).toBe('6.50');
  });
});
