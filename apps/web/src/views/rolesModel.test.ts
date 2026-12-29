import { describe, expect, it } from 'vitest';
import type { RoleDef, RoleRow } from '@oma/shared';
import { canStart, emptyDraft, paneLine, parsePaths, rowDraft, sameDraft, sortIssues } from './rolesModel.ts';

const role: RoleDef = {
  name: 'dev',
  kind: 'claude',
  orchestrator: false,
  permissions: { write: true, git: 'none', paths: [] },
  context: { clearAt: 50, keepForFollowUp: true },
  lang: 'en',
  extra: { team: 'x' },
  body: '# 책임\n',
};

describe('roles model', () => {
  it('draft helpers', () => {
    expect(emptyDraft('ko')).toMatchObject({ name: '', kind: 'claude', lang: 'ko', permissions: { write: false, git: 'none' } });
    expect(parsePaths(' src/**, docs/**\n\n tests/** ')).toEqual(['src/**', 'docs/**', 'tests/**']);
    const d = rowDraft({ file: 'dev.md', role, issues: [], panes: [] })!;
    expect(d).not.toHaveProperty('extra'); // 모르는 키는 서버가 보존
    expect(sameDraft(d, { ...d })).toBe(true);
    expect(sameDraft(d, { ...d, lang: 'ko' })).toBe(false);
    expect(rowDraft({ file: 'bad.md', issues: [], panes: [] })).toBeUndefined();
  });
  it('pane line and start button', () => {
    const row: RoleRow = { file: 'dev.md', role, issues: [], panes: [] };
    expect(paneLine(row)).toBe('터미널 창이 없어요');
    expect(canStart(row, true)).toBe(true);
    expect(canStart(row, false)).toBe(false);
    const live = { ...row, panes: [{ name: 'app-dev', status: 'blocked', paneId: 'w1:p2' }] };
    expect(paneLine(live)).toBe('app-dev · 승인을 기다려요 (w1:p2)');
    expect(canStart(live, true)).toBe(false);
    expect(canStart({ file: 'bad.md', issues: [], panes: [] }, true)).toBe(false);
  });
  it('errors before warnings', () => {
    const w = { field: 'a', message: 'w', severity: 'warning' as const };
    const e = { field: 'b', message: 'e', severity: 'error' as const };
    expect(sortIssues([w, e])).toEqual([e, w]);
  });
});
