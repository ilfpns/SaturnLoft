import { describe, expect, it } from 'vitest';
import { roleToDraft, type RoleDef, type RoleDraft, type RoleFileInfo } from '@oma/shared';
import { presetRoles } from './presets.ts';
import { parseRole, serializeRole } from './roleFile.ts';
import { previewRole } from './roleForm.ts';

const presets = () => presetRoles({ user: 'ko', worker: 'en' });
const files = (roles: RoleDef[]): RoleFileInfo[] => roles.map((role) => ({ file: `${role.name}.md`, role, issues: [] }));
const draft = (over: Partial<RoleDraft> = {}): RoleDraft => ({
  name: 'reviewer',
  kind: 'claude',
  orchestrator: false,
  permissions: { write: false, git: 'read', paths: [] },
  context: { clearAt: 40, keepForFollowUp: false },
  lang: 'en',
  result: '- Summary\n- Blocking: none | <n>',
  body: '# 책임\nPR diff를 읽고 문제점을 보고한다.\n',
  ...over,
});

describe('role form ↔ parser', () => {
  it('round trip: form → file text → parser → same form', () => {
    const d = draft({ model: 'sonnet', prefer: 'claude', permissions: { write: true, git: 'none', paths: ['src/**'] } });
    const p = previewRole(d, { files: [] });
    expect(p.ok).toBe(true);
    expect(p.file).toBe('.oma/roles/reviewer.md');
    const { role, issues } = parseRole(p.text, { file: 'reviewer.md' });
    expect(issues).toEqual([]);
    expect(roleToDraft(role!)).toEqual(d);
  });
  it('runner (D51): round trip, auto = default (not written), bad value is an error', () => {
    for (const runner of ['herdr', 'headless', 'mcp'] as const) {
      const p = previewRole(draft({ runner }), { files: [] });
      expect(p.ok).toBe(true);
      expect(p.text).toContain(`runner: ${runner}\n`);
      expect(roleToDraft(parseRole(p.text, { file: 'reviewer.md' }).role!)).toEqual(draft({ runner }));
    }
    const auto = previewRole(draft({ runner: 'auto' }), { files: [] });
    expect(auto.ok).toBe(true);
    expect(auto.text).not.toContain('runner:');
    expect(auto.role?.runner).toBeUndefined();
    const bad = previewRole(draft({ runner: 'tmux' as never }), { files: [] });
    expect(bad.ok).toBe(false);
    expect(bad.issues.map((i) => [i.field, i.severity])).toContainEqual(['runner', 'error']);
    // 예전 파일의 모르는 키였던 runner는 이제 extra가 아니다
    expect(parseRole('---\nname: dev\nkind: claude\nrunner: herdr\n---\n').role).toMatchObject({ runner: 'herdr', extra: {} });
  });
  it('presets: role → form → text is byte-identical to serializeRole', () => {
    for (const r of presets()) {
      const p = previewRole(roleToDraft(r), { files: files(presets()), editing: r.name });
      expect(p.text).toBe(serializeRole(r));
    }
  });
  it('parser errors come through (bad kind, bad name, v2 kind)', () => {
    expect(previewRole(draft({ kind: 'gpt' as never }), { files: [] }).issues.map((i) => i.field)).toContain('kind');
    expect(previewRole(draft({ name: 'Bad Name' }), { files: [] })).toMatchObject({ ok: false, file: '' });
    const v2 = previewRole(draft({ kind: 'ollama' as never }), { files: [] });
    expect(v2.ok).toBe(false);
    expect(v2.issues[0]!.message).toContain('v2');
  });
  it('issues carry message codes so the EN UI shows English (qa-8 P2-1)', () => {
    expect(previewRole(draft({ name: 'Bad Name' }), { files: [] }).issues).toContainEqual(expect.objectContaining({ field: 'name', messageMsg: { code: 'rv.nameFormat' } }));
    const dup = previewRole(draft({ name: 'dev' }), { files: files(presets()) });
    expect(dup.issues).toContainEqual({ field: 'name', message: "역할 'dev'이(가) 이미 있어요 — 편집하거나 다른 이름을 써 주세요", messageMsg: { code: 'rv.exists', params: { name: 'dev' } }, severity: 'error' });
  });
  it('lang defaults to the worker language when empty', () => {
    const p = previewRole({ ...draft(), lang: '' }, { files: [], defaultLang: 'ko' });
    expect(parseRole(p.text).role!.lang).toBe('ko');
  });
  it('edit keeps unknown keys; name cannot change; new name must be free', () => {
    const base = { ...presets()[1]!, extra: { team: 'core' } };
    const edited = previewRole({ ...roleToDraft(base), body: '# 책임\n새 본문\n' }, { files: files([base]), editing: base.name });
    expect(edited.ok).toBe(true);
    expect(parseRole(edited.text).role!.extra).toEqual({ team: 'core' });
    expect(previewRole({ ...roleToDraft(base), name: 'dev2' }, { files: files([base]), editing: base.name }).ok).toBe(false);
    const dup = previewRole(roleToDraft(base), { files: files([base]) });
    expect(dup).toMatchObject({ ok: false, exists: true });
  });
});

describe('overlap warnings', () => {
  it('second git: write → warning (still savable)', () => {
    const p = previewRole(draft({ name: 'merger', permissions: { write: false, git: 'write', paths: [] } }), { files: files(presets()) });
    expect(p.ok).toBe(true);
    expect(p.overlaps).toEqual([expect.objectContaining({ field: 'permissions.git', severity: 'warning' })]);
    expect(p.overlaps[0]!.message).toContain('git, merger');
  });
  it('second orchestrator → error (not savable)', () => {
    const p = previewRole(draft({ name: 'boss', orchestrator: true }), { files: files(presets()) });
    expect(p.ok).toBe(false);
    expect(p.overlaps.some((i) => i.field === 'orchestrator' && i.severity === 'error')).toBe(true);
  });
  it('second unscoped write role → warning', () => {
    const p = previewRole(draft({ name: 'dev2', permissions: { write: true, git: 'none', paths: [] } }), { files: files(presets()) });
    expect(p.overlaps.map((i) => i.field)).toEqual(['permissions.write']);
    const scoped = previewRole(draft({ name: 'docs', permissions: { write: true, git: 'none', paths: ['docs/**'] } }), { files: files(presets()) });
    expect(scoped.overlaps).toEqual([]);
  });
});
