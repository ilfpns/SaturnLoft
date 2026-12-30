import { describe, expect, it } from 'vitest';
import type { RoleFileInfo } from '@oma/shared';
import { checkOfficeRoles, parseRole, serializeRole, splitFrontmatter } from './roleFile.ts';
import { checkPrefix, sameRepo, suggestPrefix } from './prefix.ts';
import { presetRoles } from './presets.ts';

const fm = (yaml: string, body = '# 책임\n리뷰만 한다.\n') => `---\n${yaml}\n---\n${body}`;

describe('roleFile', () => {
  it('applies defaults', () => {
    const { role, issues } = parseRole(fm('name: reviewer\nkind: claude'), { defaultLang: 'en', file: 'reviewer.md' });
    expect(issues).toEqual([]);
    expect(role).toEqual({
      name: 'reviewer',
      kind: 'claude',
      orchestrator: false,
      permissions: { write: false, git: 'none', paths: [] },
      context: { clearAt: 50, keepForFollowUp: true },
      lang: 'en',
      extra: {},
      body: '# 책임\n리뷰만 한다.\n',
    });
  });

  it('reads the full §2.1 example', () => {
    const text = fm(
      [
        'name: reviewer',
        'kind: codex',
        'model: sonnet',
        'prefer: claude',
        'orchestrator: false',
        'permissions:',
        '  write: true',
        '  git: read',
        '  paths: ["src/**"]',
        'context:',
        '  clearAt: 70',
        '  keepForFollowUp: false',
        'lang: ko',
        'result: |',
        '  - Summary / Files changed',
      ].join('\n'),
    );
    const { role } = parseRole(text);
    expect(role).toMatchObject({ kind: 'codex', model: 'sonnet', prefer: 'claude', permissions: { write: true, git: 'read', paths: ['src/**'] }, context: { clearAt: 70, keepForFollowUp: false }, lang: 'ko', result: '- Summary / Files changed' });
  });

  it('D105: a Codex planner is an error; a Codex lead (orchestrator) only gets a warning; Codex read-only roles stay fine', () => {
    const p = parseRole(fm('name: planner\nkind: codex\npermissions:\n  write: false\n  git: read\n  paths: []'));
    expect(p.role).toBeUndefined();
    expect(p.issues).toEqual([expect.objectContaining({ field: 'kind', severity: 'error', messageMsg: { code: 'rv.plannerClaude' } })]);
    expect(parseRole(fm('name: planner\nkind: claude')).issues).toEqual([]);
    const lead = parseRole(fm('name: master\nkind: codex\norchestrator: true'));
    expect(lead.role?.orchestrator).toBe(true);
    expect(lead.issues).toEqual([expect.objectContaining({ field: 'orchestrator', severity: 'warning', messageMsg: { code: 'rv.orchCodexPlanner' } })]);
    expect(parseRole(fm('name: reviewer\nkind: codex\npermissions:\n  write: false\n  git: read\n  paths: []')).issues).toEqual([]);
  });

  it('rejects api/ollama as v2 and unknown kinds', () => {
    for (const k of ['api', 'ollama']) {
      const r = parseRole(fm(`name: x\nkind: ${k}`));
      expect(r.role).toBeUndefined();
      expect(r.issues).toEqual([{ field: 'kind', message: expect.stringContaining('v2') as string, messageMsg: { code: 'rv.kindLater', params: { kind: k } }, severity: 'error' }]);
    }
    expect(parseRole(fm('name: x\nkind: gpt')).issues[0]).toMatchObject({ field: 'kind', severity: 'error' });
    expect(parseRole(fm('name: x')).issues[0]).toMatchObject({ field: 'kind', severity: 'error' });
  });

  it('rejects bad git value and other bad fields with structured errors', () => {
    const r = parseRole(fm('name: Bad Name\nkind: claude\npermissions:\n  git: admin\ncontext:\n  clearAt: 150\norchestrator: "yes"'));
    expect(r.role).toBeUndefined();
    expect(r.issues.map((i) => i.field).sort()).toEqual(['context.clearAt', 'name', 'orchestrator', 'permissions.git']);
    expect(parseRole('no frontmatter').issues[0]).toMatchObject({ field: '', severity: 'error' });
    expect(parseRole(fm('name: [unclosed')).issues[0]).toMatchObject({ field: '', severity: 'error' });
  });

  it('keeps unknown keys and round-trips through serializeRole', () => {
    const { role, issues } = parseRole(fm('name: dev\nkind: claude\ncustom: 3\nnotes:\n  a: b'), { file: 'other.md' });
    expect(role?.extra).toEqual({ custom: 3, notes: { a: 'b' } });
    expect(issues).toEqual([{ field: 'name', message: expect.stringContaining('other.md') as string, messageMsg: { code: 'rv.fileNameMismatch', params: { file: 'other.md', name: 'dev' } }, severity: 'warning' }]);
    const again = parseRole(serializeRole(role!));
    expect(again.role).toEqual(role);
  });

  it('office checks: multiple orchestrators = error, multiple git: write = warning', () => {
    const mk = (name: string, extra: string): RoleFileInfo => ({ file: `${name}.md`, issues: [], role: parseRole(fm(`name: ${name}\nkind: claude\n${extra}`)).role! });
    const issues = checkOfficeRoles([mk('a', 'orchestrator: true'), mk('b', 'orchestrator: true'), mk('c', 'permissions:\n  git: write'), mk('d', 'permissions:\n  git: write')]);
    expect(issues).toEqual([
      { field: 'orchestrator', message: expect.stringContaining('a, b') as string, messageMsg: { code: 'rv.orchMany', params: { n: 2, list: 'a, b' } }, severity: 'error' },
      { field: 'permissions.git', message: expect.stringContaining('c, d') as string, messageMsg: { code: 'rv.gitWriteMany', params: { list: 'c, d' } }, severity: 'warning' },
    ]);
    expect(checkOfficeRoles([mk('a', 'orchestrator: true')])).toEqual([]);
  });

  it('splitFrontmatter handles CRLF and empty body', () => {
    expect(splitFrontmatter('---\r\nname: a\r\n---\r\n')).toEqual({ yaml: 'name: a', body: '' });
  });
});

describe('presets', () => {
  it('master/dev/git per §2.2 with languages', () => {
    const roles = presetRoles({ user: 'ko', worker: 'en' });
    expect(roles.map((r) => [r.name, r.kind, r.orchestrator, r.permissions.write, r.permissions.git, r.lang])).toEqual([
      ['master', 'claude', true, false, 'read', 'ko'],
      ['dev', 'claude', false, true, 'none', 'en'],
      ['git', 'claude', false, false, 'write', 'en'],
    ]);
    expect(roles[0]!.body).toContain('# 책임');
    expect(roles[1]!.body).toContain('# Responsibilities');
    for (const r of roles) expect(parseRole(serializeRole(r), { file: `${r.name}.md` })).toEqual({ role: r, issues: [] });
    expect(checkOfficeRoles(roles.map((role) => ({ file: `${role.name}.md`, role, issues: [] })))).toEqual([]);
  });

  it('NS1a: the master preset asks for the chat proposal file and new roles for goals ≥ M (ko/en); solo developer = master + dev', () => {
    const [ko] = presetRoles({ user: 'ko', worker: 'en' });
    const [en] = presetRoles({ user: 'en', worker: 'en' });
    expect(ko!.body).toContain('제안 파일');
    expect(ko!.body).toContain('M 이상');
    expect(en!.body).toContain('write the proposal file named at the end of the message');
    expect(en!.body).toContain('size M or larger');
    expect(presetRoles({ user: 'ko', worker: 'en' }, 'small').map((r) => r.name)).toEqual(['master', 'dev']);
  });
});

describe('prefix', () => {
  it('suggests from the repo name', () => {
    expect(suggestPrefix('Oh-my-Agents')).toBe('oh-my-agents');
    expect(suggestPrefix('My Cool_Project.v2')).toBe('my-cool-proj');
    expect(suggestPrefix('a-very-long-name-')).toBe('a-very-long');
    // Korean folder names get a readable name, not "oma" (onb-3 U9); other scripts still fall back
    expect(suggestPrefix('한글')).toBe('hangeul');
    expect(suggestPrefix('기획서')).toBe('gihoekseo');
    expect(suggestPrefix('회의록 2025')).toBe('hoeuirok-202');
    expect(suggestPrefix('日本')).toBe('oma');
  });

  it('uniqueness against herdr panes (other repo = taken) and other offices', () => {
    const root = '/w/demo';
    const world = {
      root,
      panes: [
        { name: 'oma-dev', cwd: '/w/Oh-my-Agents' },
        { name: 'oma2-dev', cwd: '/w/other' },
        { name: 'demo-dev', cwd: '/w/demo/packages/x' },
        { name: 'demo-git', cwd: '/w/demo.oma-wt/demo-git' },
        { name: 'lance-code' },
      ],
      others: [{ prefix: 'web', root: '/w/web' }],
    };
    expect(sameRepo('/w/demo/sub', root)).toBe(true);
    expect(sameRepo('/w/demo2', root)).toBe(false);
    expect(checkPrefix('demo', world)).toEqual({ ok: true, suggestion: 'demo' });
    expect(checkPrefix('oma', world)).toEqual({ ok: false, takenBy: 'herdr oma-dev (/w/Oh-my-Agents)', suggestion: 'oma3' });
    expect(checkPrefix('lance', world)).toMatchObject({ ok: false, takenBy: 'herdr lance-code', suggestion: 'lance2' });
    expect(checkPrefix('web', world)).toMatchObject({ ok: false, takenBy: '오피스 /w/web', suggestion: 'web2' });
    expect(checkPrefix('om', world)).toMatchObject({ ok: true });
    expect(checkPrefix('Bad!', world)).toMatchObject({ ok: false, error: expect.any(String) as string, suggestion: 'bad' });
    expect(checkPrefix('abcdefghijkl', { ...world, panes: [{ name: 'abcdefghijkl-x', cwd: '/x' }] })).toMatchObject({ suggestion: 'abcdefghijk2' });
  });
});
