import { describe, expect, it } from 'vitest';
import { AGENT_KINDS } from '@oma/shared';
import { hashString, STATUS_COLORS, STATUS_LABELS } from './palette.ts';

describe('palette', () => {
  it('every status has a color and a label', () => {
    for (const k of AGENT_KINDS) {
      expect(STATUS_COLORS[k]).toBeTypeOf('number');
      expect(STATUS_LABELS[k]).toBeTruthy();
    }
  });
});

describe('hashString', () => {
  it('is stable and spreads nearby ids', () => {
    expect(hashString('cc:a')).toBe(hashString('cc:a'));
    expect(new Set(Array.from({ length: 50 }, (_, i) => hashString(`cc:${i}`))).size).toBe(50);
  });
});
