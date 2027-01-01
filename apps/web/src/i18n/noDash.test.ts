import { describe, expect, it } from 'vitest';
import { SRV_KO } from '@oma/shared';
import { en, enSrv } from './en.ts';
import { ko } from './ko.ts';

/**
 * dev3-60: no dash joins anywhere in the UI copy ("A — B", "A - B"), in either language. Sentences join with ":", ".",
 * ", so" or "(…)". A number range ("1–32") is fine. Allowlist: values where the dash is literal content, not a join
 */
const ALLOW: Record<string, string> = {};
const joins = (cat: Record<string, string>) =>
  Object.entries(cat)
    .filter(([k]) => !(k in ALLOW))
    .filter(([, v]) => /—| - |(?<!\d)–|–(?!\d)/.test(v))
    .map(([k, v]) => `${k}: ${v}`);

describe('dev3-60: catalog-wide no dash joins', () => {
  it('EN UI and server messages', () => {
    expect(joins(en as Record<string, string>)).toEqual([]);
    expect(joins(enSrv as Record<string, string>)).toEqual([]);
  });
  it('KO UI and server messages', () => {
    expect(joins(ko as Record<string, string>)).toEqual([]);
    expect(joins(SRV_KO as Record<string, string>)).toEqual([]);
  });
  it('"Drop task" is the one word for dropping a task (qa-40 m1)', () => {
    expect(enSrv['inbox.btnSkip']).toBe('Drop task and continue');
    expect(en['tb.stateSkipped']).toBe('dropped');
    expect(ko['tb.stateSkipped']).toBe('뺌');
    for (const cat of [en, enSrv] as Record<string, string>[]) expect(Object.values(cat).filter((v) => /\bSkip(ped)? (this )?task/i.test(v))).toEqual([]);
  });
});
