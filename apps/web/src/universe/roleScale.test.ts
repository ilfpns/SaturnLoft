import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OfficeRoles, RoleDef, RoleRow } from '@oma/shared';
import { getLang, setLang } from '../i18n/index.ts';
import { RoleScale, RoleScaleStrip, scaleRows } from './RoleScale.tsx';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const role = (name: string, over: Partial<RoleDef> = {}, perms: Partial<RoleDef['permissions']> = {}): RoleDef =>
  ({ name, kind: 'claude', orchestrator: false, permissions: { write: true, git: 'none', paths: [], ...perms }, context: { clearAt: 50, keepForFollowUp: false }, lang: 'en', body: '', ...over }) as RoleDef;
const row = (r: RoleDef, panes: string[]): RoleRow => ({ file: `${r.name}.md`, role: r, issues: [], panes: panes.map((name) => ({ name, status: 'idle' })) }) as unknown as RoleRow;
const office = (rows: RoleRow[], herdr = true): OfficeRoles => ({ prefix: 'shop', roles: rows, officeIssues: [], herdr });
const master = row(role('master', { orchestrator: true }, { write: false, git: 'read' }), ['shop-master']);
const git = row(role('git', {}, { write: false, git: 'write' }), ['shop-git']);

describe('dev2-46 "한 명 더" rows', () => {
  it('only write roles that already have their main pane; lead and read-only roles stay one', () => {
    const rows = withLang('en', () => scaleRows(office([master, row(role('dev'), ['shop-dev']), git, row(role('docs'), [])]), true));
    expect(rows).toEqual([{ role: 'dev', label: 'Developer', n: 1, canLess: false }]);
  });
  it('off with a plain reason: no working copies, role at 3, project at 4 agents, no herdr', () => {
    withLang('ko', () => {
      expect(scaleRows(office([master, row(role('dev'), ['shop-dev'])]), false)[0]).toMatchObject({ label: '개발', why: '작업용 사본이 없어서 한 번에 하나씩만 해요' });
      expect(scaleRows(office([row(role('dev'), ['shop-dev', 'shop-dev-2', 'shop-dev-3'])]), true)[0]).toMatchObject({ n: 3, why: '이미 3명이에요 — 한 역할은 3명까지예요', canLess: true });
      expect(scaleRows(office([master, git, row(role('dev'), ['shop-dev', 'shop-dev-2'])]), true)[0]!.why).toBe('이 프로젝트는 에이전트가 이미 4명이에요 — 최대예요');
      expect(scaleRows(office([master, row(role('dev'), ['shop-dev', 'shop-dev-2'])]), true)[0]).toEqual({ role: 'dev', label: '개발', n: 2, canLess: true });
    });
    expect(scaleRows(office([row(role('dev'), ['shop-dev'])], false), true)[0]!.why).toBeTruthy();
    expect(scaleRows(null, true)).toEqual([]);
  });
});

describe('dev2-46 strip in the Master panel Team tab', () => {
  const render = (lang: 'en' | 'ko', o: OfficeRoles, worktrees: boolean) => withLang(lang, () => renderToStaticMarkup(createElement(RoleScaleStrip, { officeId: 'o1', rows: scaleRows(o, worktrees) })));
  it('shows "개발 ×2" with the button and "한 명 줄이기"; worktree off → the button is off and the reason is written', () => {
    const o = office([master, row(role('dev'), ['shop-dev', 'shop-dev-2'])]);
    const on = render('ko', o, true);
    expect(on).toContain('개발 ×2');
    expect(on).toContain('>한 명 더<');
    expect(on).toContain('한 명 줄이기');
    expect(on).toContain('aria-disabled="false"');
    const off = render('en', o, false);
    expect(off).toContain('Developer ×2');
    expect(off).toContain('aria-disabled="true"');
    expect(off).toContain('title="No working copies, so it does one thing at a time"');
    expect(off).toContain('id="sc-why-dev"');
  });
  it('nothing to scale (only the lead) → no strip; the panel wrapper renders nothing without roles', () => {
    expect(render('en', office([master]), true)).toBe('');
    expect(renderToStaticMarkup(createElement(RoleScale, { officeId: 'none' }))).toBe('');
  });
});
