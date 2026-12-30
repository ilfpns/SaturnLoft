import { describe, expect, it } from 'vitest';
import { interpolate, objParticle, particle, SRV_KO, withObj } from '@oma/shared';
import { en } from './en.ts';
import { ko } from './ko.ts';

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

describe('이/가 · 은/는 · 과/와 · (으)로 (dev3-41 item 7)', () => {
  it('picks the particle from the final sound (ㄹ takes 로)', () => {
    expect(['리뷰어', '작업', 'checkout-api', 'db-migration', 'Master'].map((w) => particle(w, 'subj'))).toEqual(['가', '이', '가', '이', '가']);
    expect(particle('하네스', 'top')).toBe('는');
    expect(particle('쿠폰', 'with')).toBe('과');
    expect(['main', 'oma2', 'feat/login', 'fix/scroll', '서울', '집'].map((w) => particle(w, 'dir'))).toEqual(['으로', '로', '으로', '로', '로', '으로']);
  });
  it('templates fill them in — no "이(가)" ever reaches the screen', () => {
    expect(interpolate('{a:subj} {b}에게 작업을 넘겨요', { a: 'checkout-api', b: 'test-runner' })).toBe('checkout-api가 test-runner에게 작업을 넘겨요');
    expect(interpolate('접두사를 {to:dir} 바꿨어요', { to: 'acme' })).toBe('접두사를 acme로 바꿨어요');
    expect(interpolate('접두사를 {to:dir} 바꿨어요', { to: 'main' })).toBe('접두사를 main으로 바꿨어요');
  });
  it('no slash-style particles in the catalogs', () => {
    const bad = /이\(가\)|을\(를\)|은\(는\)|와\(과\)|\(으\)로/;
    for (const [k, v] of [...Object.entries(ko), ...Object.entries(SRV_KO), ...Object.entries(en)]) expect(bad.test(v), k).toBe(false);
  });
});

