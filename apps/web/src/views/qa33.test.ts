import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { AutoStartStatus, OfficeRoles, RoleDef } from '@oma/shared';
import { getLang, setLang } from '../i18n/index.ts';
import { AutoStartBar } from './AutoStart.tsx';
import { TeamListView, retiredRows, scaleRows } from '../universe/RoleScale.tsx';

const before = getLang();
afterEach(() => setLang(before, false));

describe('qa-33 B1: the start offer says what is newly allowed', () => {
  const status = (team: AutoStartStatus['team']): AutoStartStatus => ({ herdr: true, enabled: false, maxPanes: 4, needed: ['dev'], agents: [], ...(team ? { team } : {}) });
  const bar = (s: AutoStartStatus) => renderToStaticMarkup(createElement(AutoStartBar, { officeId: 'o1', status: s, now: 0, onOffer: () => undefined, onToast: () => undefined }));
  it('a pending team change lists the new permissions next to the offer (EN / KO)', () => {
    const team = { state: 'changed' as const, changes: [{ role: 'dev', kind: 'changed' as const, field: 'git' as const, from: 'none', to: 'write', weaker: true }] };
    setLang('en', false);
    expect(bar(status(team))).toContain('Newly allowed:');
    setLang('ko', false);
    expect(bar(status(team))).toContain('새로 허용되는 것:');
    expect(bar(status({ state: 'none' }))).not.toContain('새로 허용되는 것');
  });
});

describe('qa-33 N2: panes of a deleted role', () => {
  const dev: RoleDef = { name: 'dev', kind: 'claude', orchestrator: false, permissions: { write: true, git: 'none', paths: [] } } as unknown as RoleDef;
  const roles = (retired: OfficeRoles['retired']): OfficeRoles => ({
    prefix: 'shop',
    herdr: true,
    officeIssues: [],
    roles: [{ file: 'dev.md', role: dev, issues: [], panes: [{ name: 'shop-dev', status: 'idle' }] } as never, { file: 'master.md', role: { ...dev, name: 'master', orchestrator: true }, issues: [], panes: [{ name: 'shop-master', status: 'idle' }] } as never],
    ...(retired ? { retired } : {}),
  });
  const two = [
    { role: 'dev2', pane: { name: 'shop-dev2', status: 'idle' } },
    { role: 'dev2', pane: { name: 'shop-dev2-2', status: 'working' } },
  ];
  it('they count toward the 4-agent cap until closed', () => {
    setLang('en', false);
    expect(scaleRows(roles(undefined), true)[0]!.why).toBeUndefined();
    expect(scaleRows(roles(two), true)[0]!.why).toContain('4');
  });
  it('listed as "role deleted": Close when idle, a note while working (EN / KO)', () => {
    setLang('en', false);
    const out = renderToStaticMarkup(createElement(TeamListView, { officeId: 'o1', rows: [], renderRow: () => null, scale: [], retired: retiredRows(roles(two)) }));
    expect(out).toContain('shop-dev2');
    expect(out).toContain('role deleted');
    expect(out.match(/>Close</g)).toHaveLength(1);
    expect(out).toContain('still working');
    setLang('ko', false);
    const ko = renderToStaticMarkup(createElement(TeamListView, { officeId: 'o1', rows: [], renderRow: () => null, scale: [], retired: retiredRows(roles(two)) }));
    expect(ko).toContain('역할 삭제됨');
    expect(ko).toContain('>닫기<');
  });
});

describe('dev3-55: one card for a role file that appears on disk', async () => {
  const { RoleTeamNote } = await import('./ChangeReview.tsx');
  const { uncoveredChanges } = await import('./TeamReconnect.tsx');
  const added = { role: 'qa', kind: 'added' as const, weaker: true };
  const widened = { role: 'dev', kind: 'changed' as const, field: 'git' as const, from: 'none', to: 'write', weaker: true };
  const prefix = { role: '', kind: 'prefix' as const, from: 'a', to: 'b', weaker: true };
  it('the role-trust card lists its team change (EN / KO)', () => {
    setLang('en', false);
    const en = renderToStaticMarkup(createElement(RoleTeamNote, { team: [added] }));
    expect(en).toContain('Accepting it also approves this team change');
    expect(en).toContain('qa');
    setLang('ko', false);
    expect(renderToStaticMarkup(createElement(RoleTeamNote, { team: [added] }))).toContain('받아들이면 이 팀 변경도 함께 승인해요');
  });
  it('the D78 card keeps only what no role-trust card covers (a prefix change always stays)', () => {
    expect(uncoveredChanges([added, widened, prefix], ['qa'])).toEqual([widened, prefix]);
    expect(uncoveredChanges([added], ['qa'])).toEqual([]);
    expect(uncoveredChanges([added, widened], [])).toEqual([added, widened]);
  });
});
