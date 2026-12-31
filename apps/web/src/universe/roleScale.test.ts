import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OfficeRoles, RoleDef, RoleRow } from '@oma/shared';
import { getLang, setLang } from '../i18n/index.ts';
import { rowAction, scaleRows, TeamList, TeamListView, type TeamRowItem } from './RoleScale.tsx';
import { nameParts } from './MasterPanel.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';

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
  it('only write roles that already have their first agent; lead and read-only roles stay one', () => {
    const rows = withLang('en', () => scaleRows(office([master, row(role('dev'), ['shop-dev']), git, row(role('docs'), [])]), true));
    expect(rows).toEqual([{ role: 'dev', label: 'Developer', agent: 'shop-dev', n: 1, extras: [] }]);
  });
  it('off with a plain reason: one thing at a time, role at 3, project at 4 agents, no herdr', () => {
    withLang('ko', () => {
      expect(scaleRows(office([master, row(role('dev'), ['shop-dev'])]), false)[0]).toMatchObject({ label: '개발', why: '이 프로젝트는 한 번에 한 가지 일만 해서 더 띄울 수 없어요' });
      expect(scaleRows(office([row(role('dev'), ['shop-dev', 'shop-dev-2', 'shop-dev-3'])]), true)[0]).toMatchObject({ n: 3, why: '같은 일을 하는 에이전트는 3명까지예요' });
      expect(scaleRows(office([master, git, row(role('dev'), ['shop-dev', 'shop-dev-2'])]), true)[0]!.why).toBe('이 프로젝트는 에이전트를 4명까지 둘 수 있어요 (Master 포함)');
      expect(scaleRows(office([master, row(role('dev'), ['shop-dev', 'shop-dev-2'])]), true)[0]).toEqual({ role: 'dev', label: '개발', agent: 'shop-dev', n: 2, extras: [{ name: 'shop-dev-2', idle: true }] });
    });
    expect(scaleRows(office([row(role('dev'), ['shop-dev'])], false), true)[0]!.why).toBeTruthy();
    expect(scaleRows(null, true)).toEqual([]);
  });
});

describe('dev3-57 the Team tab list carries the actions', () => {
  const items = (...names: string[]): TeamRowItem[] => names.map((name) => ({ id: `a-${name}`, name }));
  const draw = (r: TeamRowItem) => createElement('button', { className: 'mp-row' }, r.name);
  const render = (lang: 'en' | 'ko', o: OfficeRoles, worktrees: boolean, names: string[], extra: Record<string, unknown> = {}) =>
    withLang(lang, () => renderToStaticMarkup(createElement(TeamListView, { officeId: 'o1', rows: items(...names), renderRow: draw, scale: scaleRows(o, worktrees), ...extra })));
  it('[한 명 더] sits on the role\'s first agent row, [닫기] on an idle added one; no separate section or ×N block', () => {
    const o = office([master, row(role('dev'), ['shop-dev', 'shop-dev-2']), git]);
    const ko = render('ko', o, true, ['shop-dev', 'shop-dev-2', 'shop-git']);
    expect(ko).not.toContain('여러 일을 한 번에');
    expect(ko).not.toContain('×');
    expect(ko).not.toContain('mp-k');
    expect(ko.match(/>한 명 더</g)).toHaveLength(1);
    expect(ko).toContain('aria-label="shop-dev 한 명 더 띄우기"');
    expect(ko.match(/>닫기</g)).toHaveLength(1);
    expect(ko).toContain('aria-label="shop-dev-2 닫기"');
    expect(rowAction('shop-git', scaleRows(o, true))).toBeUndefined();
    const off = render('en', o, false, ['shop-dev', 'shop-dev-2']);
    expect(off).toContain('aria-disabled="true"');
    expect(off).toContain('title="This project does one thing at a time, so there is no room for one more"');
    expect(off).toContain('id="sc-why-dev"');
  });
  it('the first time, the row asks in plain words: "<agent> 한 명 더 띄울까요?" [띄우기] [취소] [설정 보기]; never "팀 승인"', () => {
    const o = office([master, row(role('dev'), ['toy-dev'])].map((r) => r));
    const o2 = { ...o, prefix: 'toy' };
    const ko = render('ko', o2, true, ['toy-dev'], { initialAsk: { role: 'dev', agent: 'toy-dev', changed: false } });
    expect(ko).toContain('toy-dev 한 명 더 띄울까요? 설정은 지금과 똑같아요.');
    expect(ko).toContain('>띄우기<');
    expect(ko).toContain('>취소<');
    expect(ko).toContain('>설정 보기<');
    expect(ko).not.toContain('승인');
    const en = render('en', o2, true, ['toy-dev'], { initialAsk: { role: 'dev', agent: 'toy-dev', changed: true } });
    expect(en).toContain('The settings of toy-dev changed outside SaturnLoft. Start one more with the changed settings?');
    expect(en).toContain('>Start<');
  });
  it('plain words: no jargon and no dash joins in any sc.* / scale.* text (KO / EN)', () => {
    for (const dict of [ko, en] as Record<string, string>[]) {
      for (const [k, v] of Object.entries(dict)) {
        if (!/^(sc|scale)\./.test(k)) continue;
        expect(v, k).not.toMatch(/—| - /);
        expect(v, k).not.toMatch(/팀을 승인|팀 승인|approve the team|작업용 사본|working cop/);
      }
    }
  });
  it('no team, nothing to scale → the plain empty line; the wrapper renders the rows it gets', () => {
    expect(withLang('en', () => renderToStaticMarkup(createElement(TeamListView, { officeId: 'o1', rows: [], renderRow: draw, scale: [] })))).toContain('No other agents');
    expect(renderToStaticMarkup(createElement(TeamList, { officeId: 'none', rows: items('x-dev'), renderRow: draw }))).toContain('x-dev');
  });
});

describe('qa-32 minors', () => {
  it('N1: herdr not running (or gone) → One more is off with the reason, Close hidden; unknown (not checked yet) stays on', () => {
    const o = office([master, row(role('dev'), ['shop-dev', 'shop-dev-2'])]);
    withLang('ko', () => {
      expect(scaleRows(o, true, 'stopped')[0]).toMatchObject({ why: 'herdr가 꺼져 있어요. 터미널에서 herdr를 먼저 실행해 주세요', extras: [{ name: 'shop-dev-2', idle: false }] });
      expect(scaleRows(o, true, 'missing')[0]).toMatchObject({ why: 'herdr를 찾지 못했어요', extras: [{ name: 'shop-dev-2', idle: false }] });
      expect(scaleRows(o, true, 'running')[0]).toEqual({ role: 'dev', label: '개발', agent: 'shop-dev', n: 2, extras: [{ name: 'shop-dev-2', idle: true }] });
      expect(scaleRows(o, true, 'unknown')[0]!.why).toBeUndefined();
    });
  });
  it('C1: the "-N" end of a name is kept apart from the part that gets cut', () => {
    expect(nameParts('alpha-dev-3')).toEqual({ head: 'alpha-dev', tail: '-3' });
    expect(nameParts('alpha-dev')).toEqual({ head: 'alpha-dev', tail: '' });
    expect(nameParts('build-2026')).toEqual({ head: 'build', tail: '-2026' });
  });
  it('C2/C3: the limit names the agent team (Master included); added/closed lines put the name after a colon (no particle on a name)', () => {
    expect(ko['sc.full']).toContain('Master 포함');
    expect(en['sc.full']).toContain('Master included');
    for (const k of ['sc.added', 'sc.removed'] as const) {
      expect(ko[k]).toMatch(/: \{agent\}/);
      expect(ko[k]).not.toMatch(/\{agent\}(을|를|이|가)/);
    }
  });
});
