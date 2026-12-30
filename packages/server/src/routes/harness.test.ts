import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { HarnessInitResult, HarnessStatus } from '@oma/shared';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { GitRunner } from '../git/exec.ts';
import { OmaService } from '../harness/oma/service.ts';

// 임시 git 저장소에서만 돈다. 사용자 저장소는 건드리지 않는다.
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const TOKEN = 'test-token';
const ORIGIN = 'http://127.0.0.1:5173';
const OFFICE = 'o-demo';

let app: FastifyInstance | undefined;
let dir: string;
let root: string;
let plain: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-harness-api-')));
  root = join(dir, 'demo');
  plain = join(dir, 'plain');
  await mkdir(root);
  await mkdir(plain);
  await mkdir(join(root, 'pkg'));
  sh(root, 'init', '-b', 'main');
  await writeFile(join(root, '.gitignore'), 'node_modules\ndist\n');
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
  await writeFile(join(root, 'pnpm-lock.yaml'), '');
  sh(root, 'add', '.');
  sh(root, '-c', 'user.name=F', '-c', 'user.email=f@e.x', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'init');

  const service = new OmaService({
    runner: new GitRunner(),
    offices: () => [
      { id: OFFICE, name: 'demo', path: root },
      { id: 'o-plain', name: 'plain', path: plain },
      { id: 'o-sub', name: 'sub', path: join(root, 'pkg') },
      { id: 'lounge', name: '라운지', path: '' },
    ],
    panes: () => [{ name: 'taken-dev', cwd: '/somewhere/else' }],
    now: () => new Date('2026-02-03T04:05:06.000Z'),
  });
  app = (await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), harnessOffices: service, actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) } })).app;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

const body = { prefix: 'demo', testCommand: 'pnpm test', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, roleSet: 'preset', addExclude: true, hooksConsent: true };
const init = (payload: object) => app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/init`, payload, headers: { origin: ORIGIN, 'x-oma-session': TOKEN } });

describe('harness API', () => {
  it('GET status before init, notRepo for non-git folders (200), 400 lounge, 404 unknown', async () => {
    const res = await app!.inject(`/api/offices/${OFFICE}/harness`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ root, initialized: false, roles: [], lock: null, excludeRegistered: false, suggestedPrefix: 'demo', suggestedTestCommand: 'pnpm test' });
    expect(res.json().notRepo).toBeUndefined();
    // qa-25 N2: an expected state, not an error → no failed request in the browser
    const plainRes = await app!.inject('/api/offices/o-plain/harness');
    expect(plainRes.statusCode).toBe(200);
    expect(plainRes.json()).toMatchObject({ root: plain, initialized: false, notRepo: 'none', roles: [] });
    expect(plainRes.json().repoTop).toBeUndefined();
    const subRes = await app!.inject('/api/offices/o-sub/harness');
    expect(subRes.statusCode).toBe(200);
    expect(subRes.json()).toMatchObject({ initialized: false, notRepo: 'subfolder', repoTop: root });
    // the other routes still refuse
    const initPlain = await app!.inject({ method: 'POST', url: '/api/offices/o-plain/harness/init', payload: body, headers: { origin: ORIGIN, 'x-oma-session': TOKEN } });
    expect(initPlain.statusCode).toBe(400);
    expect(initPlain.json().errorMsg).toMatchObject({ code: 'oma.notRepoRoot' });
    expect((await app!.inject('/api/offices/o-sub/harness/prefix-check?prefix=x')).statusCode).toBe(400);
    expect(await readdir(plain)).toEqual([]);
    expect((await app!.inject('/api/offices/lounge/harness')).statusCode).toBe(400);
    expect((await app!.inject('/api/offices/nope/harness')).statusCode).toBe(404);
  });

  it('prefix-check', async () => {
    expect((await app!.inject(`/api/offices/${OFFICE}/harness/prefix-check?prefix=demo`)).json()).toEqual({ ok: true, suggestion: 'demo' });
    expect((await app!.inject(`/api/offices/${OFFICE}/harness/prefix-check?prefix=taken`)).json()).toEqual({ ok: false, takenBy: 'herdr taken-dev (/somewhere/else)', suggestion: 'taken2' });
    expect((await app!.inject(`/api/offices/${OFFICE}/harness/prefix-check`)).statusCode).toBe(400);
  });

  it('init creates .oma, presets and exclude; .gitignore untouched; idempotent', async () => {
    const gitignore = await readFile(join(root, '.gitignore'));
    // CSRF
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/init`, payload: body })).statusCode).toBe(403);
    expect((await init({ ...body, roleSet: 'all' })).statusCode).toBe(400);
    expect((await init({ ...body, prefix: 'taken' })).statusCode).toBe(409);

    const res = await init(body);
    expect(res.statusCode).toBe(200);
    const r = res.json() as HarnessInitResult;
    expect(r.created).toEqual(['.oma/', '.oma/roles/', '.oma/tasks/', '.oma/config.json', '.oma/roles/master.md', '.oma/roles/dev.md', '.oma/roles/git.md', '.git/info/exclude']);
    expect(r.status).toMatchObject({ initialized: true, excludeRegistered: true, officeIssues: [] });
    expect(r.status.roles.map((f) => [f.file, f.role?.name, f.issues])).toEqual([
      ['dev.md', 'dev', []],
      ['git.md', 'git', []],
      ['master.md', 'master', []],
    ]);
    expect(JSON.parse(await readFile(join(root, '.oma/config.json'), 'utf8'))).toEqual({
      prefix: 'demo',
      testCommand: 'pnpm test',
      dailyBudgetUsd: null,
      lang: { user: 'ko', worker: 'en' },
      hooksConsent: true,
      createdAt: '2026-02-03T04:05:06.000Z',
      version: 1,
    });
    expect(await readdir(join(root, '.oma/tasks'))).toEqual([]);
    expect(await readFile(join(root, '.gitignore'))).toEqual(gitignore);
    expect(sh(root, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    await expect(readdir(join(root, '.claude'))).rejects.toThrow();

    // 두 번째: 덮어쓰지 않음
    const again = await init({ ...body, testCommand: 'npm test' });
    expect(again.statusCode).toBe(409);
    expect(JSON.parse(await readFile(join(root, '.oma/config.json'), 'utf8')).testCommand).toBe('pnpm test');

    // force: config만 다시 쓰고 역할·exclude는 그대로
    await writeFile(join(root, '.oma/roles/dev.md'), '---\nname: dev\nkind: codex\n---\n');
    const forced = await init({ ...body, testCommand: 'npm test', dailyBudgetUsd: 5, force: true });
    expect(forced.statusCode).toBe(200);
    const f = forced.json() as HarnessInitResult;
    expect(f.created).toEqual(['.oma/config.json']);
    expect(f.skipped).toEqual(['.oma/', '.oma/roles/', '.oma/tasks/', '.oma/roles/master.md', '.oma/roles/dev.md', '.oma/roles/git.md', '.git/info/exclude']);
    expect(f.status.roles.find((x) => x.file === 'dev.md')?.role?.kind).toBe('codex');
    expect(f.status.config).toMatchObject({ testCommand: 'npm test', dailyBudgetUsd: 5 });
    expect((await readFile(join(root, '.git/info/exclude'), 'utf8')).match(/^\.oma\/$/gm)).toHaveLength(1);
    expect(await readFile(join(root, '.gitignore'))).toEqual(gitignore);
  });

  it('empty role set, no exclude consent', async () => {
    const r = (await init({ ...body, roleSet: 'empty', addExclude: false, hooksConsent: false })).json() as HarnessInitResult;
    expect(r.created).toEqual(['.oma/', '.oma/roles/', '.oma/tasks/', '.oma/config.json']);
    expect(await readdir(join(root, '.oma/roles'))).toEqual([]);
    const s = (await app!.inject(`/api/offices/${OFFICE}/harness`)).json() as HarnessStatus;
    expect(s).toMatchObject({ initialized: true, excludeRegistered: false, config: { hooksConsent: false } });
    expect(await readFile(join(root, '.git/info/exclude'), 'utf8')).not.toContain('.oma');
  });

  it('small role set: master + dev only (no git role), same files otherwise', async () => {
    const r = (await init({ ...body, roleSet: 'small' })).json() as HarnessInitResult;
    expect(r.created).toEqual(['.oma/', '.oma/roles/', '.oma/tasks/', '.oma/config.json', '.oma/roles/master.md', '.oma/roles/dev.md', '.git/info/exclude']);
    expect(r.status.roles.map((f) => [f.file, f.role?.name, f.issues])).toEqual([
      ['dev.md', 'dev', []],
      ['master.md', 'master', []],
    ]);
    expect(r.status.officeIssues).toEqual([]);
  });

  it('reports role validation and office issues', async () => {
    await init(body);
    await writeFile(join(root, '.oma/roles/boss.md'), '---\nname: boss\nkind: claude\norchestrator: true\n---\n');
    await writeFile(join(root, '.oma/roles/bot.md'), '---\nname: bot\nkind: api\n---\n');
    const s = (await app!.inject(`/api/offices/${OFFICE}/harness`)).json() as HarnessStatus;
    expect(s.roles.find((f) => f.file === 'bot.md')).toMatchObject({ issues: [{ field: 'kind', severity: 'error' }] });
    expect(s.roles.find((f) => f.file === 'bot.md')?.role).toBeUndefined();
    expect(s.officeIssues).toEqual([expect.objectContaining({ field: 'orchestrator', severity: 'error' })]);
  });
});
