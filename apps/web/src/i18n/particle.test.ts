import { describe, expect, it } from 'vitest';
import { objParticle } from './particle.ts';

describe('을/를 (brief-30 §33 addendum)', () => {
  it('Hangul by batchim, digits by reading, Latin by common pronunciation', () => {
    expect(objParticle('작업')).toBe('을');
    expect(objParticle('결제')).toBe('를');
    expect(objParticle('feat/coupons')).toBe('를');
    expect(objParticle('main')).toBe('을');
    expect(objParticle('fix/pool')).toBe('을');
    expect(objParticle('feat/swing')).toBe('을');
    expect(objParticle('release-3')).toBe('을');
    expect(objParticle('v2')).toBe('를');
    expect(objParticle('hotfix-10')).toBe('을');
    expect(objParticle('feat/coupons)')).toBe('를');
  });
});
