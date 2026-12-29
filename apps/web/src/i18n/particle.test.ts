import { describe, expect, it } from 'vitest';
import { interpolate, objParticle, withObj } from '@oma/shared';

describe('을/를 (brief-30 §33)', () => {
  it('Hangul: batchim → 을, none → 를', () => {
    expect(objParticle('작업')).toBe('을');
    expect(objParticle('하네스')).toBe('를');
    expect(objParticle('쿠폰')).toBe('을');
  });

  it('digits by Korean reading', () => {
    expect(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => objParticle(`v${d}`)).join('')).toBe('을을를을를를을을을를');
    expect(objParticle('fix-42')).toBe('를');
    expect(objParticle('release-10')).toBe('을');
  });

  it('Latin words by common pronunciation (m / n / l / ng → 을)', () => {
    expect(withObj('feat/coupons')).toBe('feat/coupons를');
    expect(withObj('main')).toBe('main을');
    expect(withObj('feat/login')).toBe('feat/login을');
    expect(withObj('oma/integration')).toBe('oma/integration을');
    expect(withObj('fix/scroll')).toBe('fix/scroll을');
    expect(withObj('feat/dark-theme')).toBe('feat/dark-theme를');
    expect(withObj('feat/streaming')).toBe('feat/streaming을');
    expect(withObj('server')).toBe('server를');
    expect(withObj('feat/form')).toBe('feat/form을');
  });

  it('{name:obj} in templates picks the particle from the value', () => {
    expect(interpolate('Merge {branch:obj} 열었어요', { branch: 'feat/coupons' })).toBe('Merge feat/coupons를 열었어요');
    expect(interpolate('Merge {branch:obj} 열었어요', { branch: 'feat/login' })).toBe('Merge feat/login을 열었어요');
  });

  it('upper-case acronyms by letter name, trailing symbols skipped', () => {
    expect(withObj('API')).toBe('API를');
    expect(withObj('HTML')).toBe('HTML을');
    expect(withObj('feat/coupons/')).toBe('feat/coupons/를');
    expect(objParticle('')).toBe('를');
  });

  it('branch-like names (ex-web helper cases, now the one shared helper)', () => {
    expect(objParticle('결제')).toBe('를');
    expect(objParticle('fix/pool')).toBe('을');
    expect(objParticle('feat/swing')).toBe('을');
    expect(objParticle('release-3')).toBe('을');
    expect(objParticle('v2')).toBe('를');
    expect(objParticle('hotfix-10')).toBe('을');
    expect(objParticle('feat/coupons)')).toBe('를');
  });
});
