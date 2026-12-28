import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessConfig, RoleFileInfo } from '@oma/shared';
import { GitRunner } from '../../git/exec.ts';
import { resolveRepo } from '../../git/collect.ts';
import { checkOfficeRoles, parseRole, serializeRole, splitFrontmatter } from './roleFile.ts';
import { readConfig, validateConfig, writeConfig } from './config.ts';
import { ensureExcluded, excludePath, isExcluded } from './exclude.ts';
import { acquireLock, readLock, releaseLock } from './lock.ts';
import { checkPrefix, sameRepo, suggestPrefix } from './prefix.ts';
import { presetRoles } from './presets.ts';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-harness-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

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
});

describe('config', () => {
  const cfg: HarnessConfig = { prefix: 'demo', testCommand: 'pnpm test', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, hooksConsent: false, createdAt: '2026-01-01T00:00:00.000Z', version: 1 };

  it('round-trips', async () => {
    await mkdir(join(dir, '.oma'));
    expect(await readConfig(dir)).toBeNull();
    await writeConfig(dir, cfg);
    expect(await readConfig(dir)).toEqual(cfg);
    await writeConfig(dir, { ...cfg, dailyBudgetUsd: 12.5, hooksConsent: true });
    expect(await readConfig(dir)).toMatchObject({ dailyBudgetUsd: 12.5, hooksConsent: true });
  });

  it('validates', async () => {
    // 이유는 메시지 코드 (qa-8 P2-1)
    expect(validateConfig({ ...cfg, version: 2 })).toEqual({ code: 'cfg.version', params: { version: '2' } });
    expect(validateConfig({ ...cfg, prefix: 'Bad_Prefix' })).toEqual({ code: 'cfg.prefixFormat' });
    expect(validateConfig({ ...cfg, dailyBudgetUsd: -1 })).toEqual({ code: 'cfg.budget' });
    await mkdir(join(dir, '.oma'));
    await writeFile(join(dir, '.oma/config.json'), '{oops');
    expect(await readConfig(dir)).toMatchObject({ error: expect.stringContaining('JSON') as string });
  });
});

describe('exclude', () => {
  it('is idempotent and covers worktrees via the common dir', async () => {
    const root = join(dir, 'repo');
    await mkdir(root);
    sh(root, 'init', '-b', 'main');
    sh(root, '-c', 'user.name=F', '-c', 'user.email=f@e.x', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'init');
    await writeFile(join(root, '.gitignore'), 'node_modules\n');
    const wt = join(dir, 'repo.oma-wt', 'dev');
    sh(root, 'worktree', 'add', '-b', 'wt', wt);

    const runner = new GitRunner();
    const main = (await resolveRepo(runner, root))!;
    const other = (await resolveRepo(runner, wt))!;
    expect(other.commonDir).toBe(main.commonDir);

    expect(await isExcluded(main.commonDir)).toBe(false);
    expect(await ensureExcluded(other.commonDir)).toBe(true);
    expect(await ensureExcluded(main.commonDir)).toBe(false);
    const text = await readFile(excludePath(main.commonDir), 'utf8');
    expect(text.match(/^\.oma\/$/gm)).toHaveLength(1);
    expect(await isExcluded(main.commonDir)).toBe(true);
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('node_modules\n');

    // .oma/는 두 트리 모두에서 추적 대상이 아니다
    for (const t of [root, wt]) {
      await mkdir(join(t, '.oma'), { recursive: true });
      await writeFile(join(t, '.oma/config.json'), '{}');
      expect(sh(t, 'status', '--porcelain', '--untracked-files=all')).not.toContain('.oma');
    }
  });

  it('creates info/exclude when missing, keeps existing lines', async () => {
    const common = join(dir, 'git');
    expect(await ensureExcluded(common)).toBe(true);
    expect(await readFile(excludePath(common), 'utf8')).toContain('.oma/\n');
    await writeFile(excludePath(common), '*.log');
    expect(await ensureExcluded(common)).toBe(true);
    expect(await readFile(excludePath(common), 'utf8')).toBe('*.log\n# SaturnLoft harness\n.oma/\n');
  });
});

describe('lock', () => {
  const env = (pid: number, alive: Set<number>) => ({ pid, host: 'h1', alive: (p: number) => alive.has(p), now: () => new Date('2026-01-01T00:00:00Z') });

  it('acquires, refuses a live holder, reclaims a dead one', async () => {
    await mkdir(join(dir, '.oma'));
    const alive = new Set([100, 200]);
    expect(await readLock(dir)).toBeNull();
    expect(await acquireLock(dir, env(100, alive))).toMatchObject({ ok: true, reclaimed: false, lock: { pid: 100, host: 'h1', harness: 'oh-my-agents' } });
    expect(await acquireLock(dir, env(100, alive))).toMatchObject({ ok: true, reclaimed: false });
    expect(await acquireLock(dir, env(200, alive))).toMatchObject({ ok: false, heldBy: { pid: 100 } });
    expect(await readLock(dir, env(200, alive))).toMatchObject({ pid: 100, stale: false });

    alive.delete(100);
    expect(await readLock(dir, env(200, alive))).toMatchObject({ pid: 100, stale: true });
    expect(await acquireLock(dir, env(200, alive))).toMatchObject({ ok: true, reclaimed: true, lock: { pid: 200 } });
    expect(await releaseLock(dir, env(100, alive))).toBe(false);
    expect(await releaseLock(dir, env(200, alive))).toBe(true);
    expect(await readLock(dir)).toBeNull();
  });

  it('treats other-host locks as live and broken locks as stale', async () => {
    await mkdir(join(dir, '.oma'));
    await writeFile(join(dir, '.oma/lock'), JSON.stringify({ harness: 'oh-my-agents', pid: 1, startedAt: '', host: 'elsewhere' }));
    expect(await acquireLock(dir, env(5, new Set()))).toMatchObject({ ok: false });
    await writeFile(join(dir, '.oma/lock'), 'garbage');
    expect(await readLock(dir)).toMatchObject({ stale: true });
    expect(await acquireLock(dir, env(5, new Set()))).toMatchObject({ ok: true, reclaimed: true });
  });
});

describe('prefix', () => {
  it('suggests from the repo name', () => {
    expect(suggestPrefix('Oh-my-Agents')).toBe('oh-my-agents');
    expect(suggestPrefix('My Cool_Project.v2')).toBe('my-cool-proj');
    expect(suggestPrefix('a-very-long-name-')).toBe('a-very-long');
    expect(suggestPrefix('한글')).toBe('oma');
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
