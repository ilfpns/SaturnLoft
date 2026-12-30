import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { GIT_INIT_IGNORE } from '@oma/shared';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { checkGitArgs, checkGitWriteArgs, GitRunner, rawExec, type RawExec } from './exec.ts';
import { excludePattern, folderRefusal, GitInitService, isSecretPath, shortPath } from './gitInit.ts';

// Runs only in temp folders, with git's global / system config switched off (the user's config isn't read or changed).
const HOME = '/Users/me';
let dir: string;
let fakeHome: string;
const isolated: RawExec = (cmd, args, opts) => rawExec(cmd, args, { ...opts, env: { ...opts.env, HOME: fakeHome, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, HOME: fakeHome, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
const exists = (p: string) => stat(p).then(() => true, () => false);

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-git-init-')));
  fakeHome = join(dir, 'home');
  await mkdir(fakeHome);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('D119 folder rules (pure)', () => {
  it('refuses home, /, system and library folders, Desktop / Documents / Downloads themselves', () => {
    for (const p of [HOME, '/', '/Users', '/System/Library', '/usr/local/src', '/etc', '/tmp', `${HOME}/Library`, `${HOME}/Library/Application Support/x`, `${HOME}/Documents`, `${HOME}/Desktop`, `${HOME}/Downloads`])
      expect(folderRefusal(p, HOME), p).toBe('broad');
  });
  it('refuses a cloud-sync root but not a project inside it', () => {
    for (const p of [`${HOME}/Dropbox`, `${HOME}/OneDrive - Work`, `${HOME}/Library/Mobile Documents/com~apple~CloudDocs`, `${HOME}/Library/CloudStorage/GoogleDrive-a@b.c`])
      expect(folderRefusal(p, HOME), p).toBe('sync');
    expect(folderRefusal(`${HOME}/Library/CloudStorage`, HOME)).toBe('broad');
    expect(folderRefusal(`${HOME}/Library/CloudStorage/Dropbox/notes`, HOME)).toBeUndefined();
    expect(folderRefusal(`${HOME}/Library/Mobile Documents/com~apple~CloudDocs/기획서`, HOME)).toBeUndefined();
  });
  it('allows a normal project folder', () => {
    for (const p of [`${HOME}/Documents/기획서`, `${HOME}/code/app`, '/tmp/x/demo', '/Volumes/Disk/proj']) expect(folderRefusal(p, HOME), p).toBeUndefined();
  });
  it('spots secret-looking files and writes exact, escaped exclude lines', () => {
    for (const p of ['.env', 'app/.env.local', 'key.pem', 'certs/server.key', 'id_ed25519', 'credentials.json', 'credentials-prod.json', 'db.sqlite', 'x/db.sqlite3', 'cert.p12']) expect(isSecretPath(p), p).toBe(true);
    for (const p of ['src/env.ts', 'README.md', 'keys/notes.txt', 'package.json']) expect(isSecretPath(p), p).toBe(false);
    expect(excludePattern('a/.env')).toBe('/a/.env');
    expect(excludePattern('#x[1]*.key')).toBe('/\\#x\\[1\\]\\*.key');
  });
  it('shortens paths (~/…/name)', () => {
    expect(shortPath(`${HOME}/Documents/기획서`, HOME)).toBe('~/…/기획서');
    expect(shortPath(`${HOME}/notes`, HOME)).toBe('~/notes');
    expect(shortPath('/srv/a/b', HOME)).toBe('…/b');
  });
});

describe('D119 git allowlist', () => {
  it('allows only init on main and the exact folder-only author', () => {
    expect(checkGitWriteArgs(['init', '--quiet', '--initial-branch=main'])).toBeUndefined();
    expect(checkGitWriteArgs(['init'])).toBeDefined();
    expect(checkGitWriteArgs(['init', '--quiet', '--initial-branch=dev'])).toBeDefined();
    expect(checkGitWriteArgs(['init', '--bare', '--initial-branch=main'])).toBeDefined();
    expect(checkGitWriteArgs(['config', 'user.name', 'SaturnLoft'])).toBeUndefined();
    expect(checkGitWriteArgs(['config', 'user.email', 'saturnloft@local'])).toBeUndefined();
    expect(checkGitWriteArgs(['config', 'user.name', 'Someone'])).toBeDefined();
    expect(checkGitWriteArgs(['config', '--global', 'user.name', 'SaturnLoft'])).toBeDefined();
    expect(checkGitWriteArgs(['config', 'core.hooksPath', '/tmp/x'])).toBeDefined();
    // index-only removal of named files (no -r / -f, no option-looking paths)
    expect(checkGitWriteArgs(['rm', '--cached', '--quiet', '--', ':(literal).env', ':(literal)a/key.pem'])).toBeUndefined();
    // sec-34 S34-1: literal pathspecs only — no bare names, globs, :/ or other pathspec magic, no escape from the repo
    for (const p of ['.env', '*', ':/', ':(icase)x.pem', ':(exclude)a.pem', ':(glob)*.pem', ':(literal)../x', ':(literal)/x', ':(literal)-r'])
      expect(checkGitWriteArgs(['rm', '--cached', '--quiet', '--', p]), p).toBeDefined();
    expect(checkGitWriteArgs(['rm', '--', '.env'])).toBeDefined();
    expect(checkGitWriteArgs(['rm', '--cached', '--quiet', '--', '-r'])).toBeDefined();
    expect(checkGitWriteArgs(['rm', '-r', '--cached', '--quiet', '--', 'x'])).toBeDefined();
    expect(checkGitWriteArgs(['rm', '--cached', '--quiet', '--', '/etc/passwd'])).toBeDefined();
    // read side: only the identity
    expect(checkGitArgs(['config', '--get', 'user.name'])).toBeUndefined();
    expect(checkGitArgs(['config', '--get', 'core.sshCommand'])).toBeDefined();
    expect(checkGitArgs(['config', 'user.name', 'SaturnLoft'])).toBeDefined();
    expect(checkGitArgs(['init', '--quiet', '--initial-branch=main'])).toBeDefined();
  });
});

describe('GitInitService (real git, temp folders)', () => {
  const make = (path: string, limits?: { files: number; bytes: number }) =>
    new GitInitService({ runner: new GitRunner(isolated, undefined), offices: () => [{ id: 'o1', name: 'notes', path }, { id: 'lounge', name: 'l', path: '' }], home: fakeHome, logFile: join(dir, 'log.jsonl'), ...(limits ? { limits } : {}) });

  it('preview → create → undo: default .gitignore, secrets kept out, SaturnLoft author in this folder only, branch main', async () => {
    const root = join(fakeHome, 'notes');
    await mkdir(join(root, 'node_modules', 'x'), { recursive: true });
    await mkdir(join(root, 'docs'));
    await writeFile(join(root, 'plan.md'), '# plan');
    await writeFile(join(root, 'docs', 'a.md'), 'a');
    await writeFile(join(root, '.env'), 'SECRET=1');
    await writeFile(join(root, 'server.key'), 'k');
    await writeFile(join(root, 'node_modules', 'x', 'i.js'), '');
    let created: string | undefined;
    const svc = new GitInitService({ runner: new GitRunner(isolated, undefined), offices: () => [{ id: 'o1', name: 'notes', path: root }], home: fakeHome, logFile: join(dir, 'log.jsonl'), onCreated: (id) => (created = id) });

    const p = await svc.preview('o1');
    expect(p).toMatchObject({ short: '~/notes', files: 3, excluded: ['.env', 'server.key'], excludedCount: 2, gitignoreNew: true, author: 'saturnloft', branch: 'main' });
    expect(p).not.toHaveProperty('refused');

    const r = await svc.create('o1');
    expect(r).toMatchObject({ ok: true, files: 3, excludedCount: 2, undoable: true });
    expect(created).toBe('o1');
    const tracked = sh(root, 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n').sort();
    expect(tracked).toEqual(['.gitignore', 'docs/a.md', 'plan.md']);
    expect(sh(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
    expect(sh(root, 'log', '-1', '--format=%an <%ae>').trim()).toBe('SaturnLoft <saturnloft@local>');
    expect(sh(root, 'remote').trim()).toBe('');
    expect((await readFile(join(root, '.gitignore'), 'utf8')).split('\n')).toEqual(expect.arrayContaining([...GIT_INIT_IGNORE]));
    // files themselves are untouched
    expect(await readFile(join(root, '.env'), 'utf8')).toBe('SECRET=1');
    // now it's a repository: the card says so and offers undo
    expect(await svc.preview('o1')).toMatchObject({ refused: 'already', undoable: true });
    expect(await svc.create('o1')).toMatchObject({ status: 409, refused: 'already' });

    expect(await svc.undo('o1')).toEqual({ ok: true });
    expect(await exists(join(root, '.git'))).toBe(false);
    expect(await exists(join(root, '.gitignore'))).toBe(false);
    expect(await exists(join(root, 'plan.md'))).toBe(true);
    const log = (await readFile(join(dir, 'log.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { action: string; ok: boolean });
    expect(log.map((e) => [e.action, e.ok])).toEqual([['create', true], ['undo', true]]);
  });

  it("keeps an existing .gitignore, uses the user's own git name, and a '!' rule can't put a secret back", async () => {
    const root = join(fakeHome, 'app');
    await mkdir(root);
    await writeFile(join(root, '.gitignore'), '!.env.example\n');
    await writeFile(join(root, '.env.example'), 'A=');
    await writeFile(join(root, 'index.js'), '');
    await writeFile(join(fakeHome, '.gitconfig'), '[user]\n\tname = Me\n\temail = me@example.com\n');
    // this one test reads a global config: the fake home's
    const withGlobal: RawExec = (cmd, args, opts) => rawExec(cmd, args, { ...opts, env: { ...opts.env, HOME: fakeHome, GIT_CONFIG_GLOBAL: join(fakeHome, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } });
    const svc = new GitInitService({ runner: new GitRunner(withGlobal, undefined), offices: () => [{ id: 'o1', name: 'app', path: root }], home: fakeHome, logFile: join(dir, 'log.jsonl') });
    expect(await svc.preview('o1')).toMatchObject({ gitignoreNew: false, author: 'user', excluded: ['.env.example'] });
    expect(await svc.create('o1')).toMatchObject({ ok: true });
    const tracked = sh(root, 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n').sort();
    expect(tracked).toEqual(['.gitignore', 'index.js']);
    // no folder-only author was set (git config exits 1 when nothing matches)
    expect(() => sh(root, 'config', '--local', '--get-regexp', '^user\\.')).toThrow();
    // undo keeps the user's own .gitignore
    await svc.undo('o1');
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('!.env.example\n');
  });

  it('sec-34 S34-1: a secret-looking name that looks like pathspec magic is still kept out of the first snapshot', async () => {
    const root = join(fakeHome, 'magic');
    await mkdir(root);
    await writeFile(join(root, '.gitignore'), '!*.pem\n');
    await writeFile(join(root, ':(icase)x.pem'), 'k1');
    await writeFile(join(root, 'x.pem'), 'k2');
    await writeFile(join(root, 'a.txt'), 'a');
    expect(await make(root).create('o1')).toMatchObject({ ok: true, files: 2 });
    expect(sh(root, 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n').sort()).toEqual(['.gitignore', 'a.txt']);
    // the files themselves stay
    expect(await readFile(join(root, ':(icase)x.pem'), 'utf8')).toBe('k1');
    expect(await readFile(join(root, 'x.pem'), 'utf8')).toBe('k2');
  });

  it('sec-34 S34-1: if a secret-looking file is still staged after the removal, nothing is recorded and our .git is rolled back', async () => {
    const root = join(fakeHome, 'stuck');
    await mkdir(root);
    await writeFile(join(root, '.gitignore'), '!*.pem\n');
    await writeFile(join(root, 'x.pem'), 'k');
    await writeFile(join(root, 'a.txt'), 'a');
    // a git whose "rm --cached" quietly does nothing
    const noRm: RawExec = (cmd, args, opts) => (args.includes('rm') && args.includes('--cached') ? Promise.resolve('') : isolated(cmd, args, opts));
    const svc = new GitInitService({ runner: new GitRunner(noRm, undefined), offices: () => [{ id: 'o1', name: 'stuck', path: root }], home: fakeHome, logFile: join(dir, 'log.jsonl') });
    expect(await svc.create('o1')).not.toMatchObject({ ok: true });
    expect(await exists(join(root, '.git'))).toBe(false);
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('!*.pem\n');
    expect(await readFile(join(root, 'x.pem'), 'utf8')).toBe('k');
  });

  it('undo goes away once there is another commit', async () => {
    const root = join(fakeHome, 'w');
    await mkdir(root);
    await writeFile(join(root, 'a.txt'), 'a');
    const svc = make(root);
    await svc.create('o1');
    await writeFile(join(root, 'b.txt'), 'b');
    sh(root, 'add', '.');
    sh(root, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'more');
    expect(await svc.preview('o1')).toMatchObject({ refused: 'already' });
    expect(await svc.preview('o1')).not.toHaveProperty('undoable');
    expect(await svc.undo('o1')).toMatchObject({ status: 409 });
    expect(await exists(join(root, '.git'))).toBe(true);
  });

  it('refuses inside another repository, the home folder, and big folders — and changes nothing', async () => {
    const repo = join(fakeHome, 'repo');
    await mkdir(join(repo, 'sub'), { recursive: true });
    sh(repo, 'init', '-q', '-b', 'main');
    expect(await make(join(repo, 'sub')).preview('o1')).toMatchObject({ refused: 'inside', repoTop: '~/repo' });
    expect(await make(join(repo, 'sub')).create('o1')).toMatchObject({ status: 400, refused: 'inside' });
    expect(await exists(join(repo, 'sub', '.git'))).toBe(false);

    expect(await make(fakeHome).preview('o1')).toMatchObject({ refused: 'broad' });
    expect(await exists(join(fakeHome, '.git'))).toBe(false);

    const big = join(fakeHome, 'big');
    await mkdir(big);
    for (let i = 0; i < 6; i++) await writeFile(join(big, `f${i}.txt`), 'x');
    expect(await make(big, { files: 5, bytes: 1e9 }).preview('o1')).toMatchObject({ refused: 'big' });
    expect(await make(big, { files: 5, bytes: 1e9 }).create('o1')).toMatchObject({ refused: 'big' });
    expect(await exists(join(big, '.git'))).toBe(false);
    expect(await make(join(fakeHome, 'gone')).preview('o1')).toMatchObject({ status: 400, refused: 'missing' });
  });

  it('an empty folder fails cleanly (no half-made repository left)', async () => {
    const root = join(fakeHome, 'empty');
    await mkdir(root);
    await writeFile(join(root, '.gitignore'), '*\n');
    const r = await make(root).create('o1');
    expect(r).toMatchObject({ status: 500 });
    expect(await exists(join(root, '.git'))).toBe(false);
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('*\n');
  });
});

describe('sec-32: never touch a .git the app didn\'t make', () => {
  const svcFor = (path: string, exec: RawExec = isolated) =>
    new GitInitService({ runner: new GitRunner(exec, undefined), offices: () => [{ id: 'o1', name: 'p', path }], home: fakeHome, logFile: join(dir, 'log.jsonl') });

  it('S32-1: a broken .git (no HEAD) is refused, and a forced create keeps the user’s history', async () => {
    const root = join(fakeHome, 'work', 'proj');
    await mkdir(join(root, '.git', 'objects', 'pack'), { recursive: true });
    await writeFile(join(root, '.git', 'objects', 'pack', 'user-history.pack'), 'PRECIOUS');
    await writeFile(join(root, '.gitignore'), '*\n');
    await writeFile(join(root, 'a.txt'), 'a');
    const svc = svcFor(root);
    expect(await svc.preview('o1')).toMatchObject({ refused: 'gitBroken', files: 0 });
    expect(await svc.create('o1')).toMatchObject({ status: 409, refused: 'gitBroken' });
    expect(await readFile(join(root, '.git', 'objects', 'pack', 'user-history.pack'), 'utf8')).toBe('PRECIOUS');
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('*\n');
  });

  it('S32-1: a worktree / submodule .git file whose gitdir moved is refused and left as it is', async () => {
    const root = join(fakeHome, 'wt');
    await mkdir(root);
    await writeFile(join(root, '.git'), 'gitdir: /missing/place\n');
    await writeFile(join(root, 'a.txt'), 'a');
    const svc = svcFor(root);
    expect(await svc.preview('o1')).toMatchObject({ refused: 'gitBroken' });
    expect(await svc.create('o1')).toMatchObject({ status: 409, refused: 'gitBroken' });
    expect(await readFile(join(root, '.git'), 'utf8')).toBe('gitdir: /missing/place\n');
  });

  it('S32-1: a .git that appears between the preview and the create is not ours — refused, not removed', async () => {
    const root = join(fakeHome, 'race');
    await mkdir(root);
    await writeFile(join(root, 'a.txt'), 'a');
    // the folder is plain at preview time; a .git shows up before the create (create inspects again and re-checks right before init)
    const svc = svcFor(root);
    expect(await svc.preview('o1')).not.toHaveProperty('refused');
    await mkdir(join(root, '.git'));
    await writeFile(join(root, '.git', 'keep'), 'user');
    expect(await svc.create('o1')).toMatchObject({ status: 409, refused: 'gitBroken' });
    expect(await readFile(join(root, '.git', 'keep'), 'utf8')).toBe('user');
  });

  it('S32-2: only "not a git repository" means a plain folder — dubious ownership / timeouts are refused', async () => {
    const root = join(fakeHome, 'odd');
    await mkdir(root);
    await writeFile(join(root, 'a.txt'), 'a');
    for (const msg of ["fatal: detected dubious ownership in repository at '/x'", 'Command failed: git rev-parse (timeout)', 'fatal: bad object HEAD']) {
      const failing: RawExec = (cmd, args, opts) =>
        args[0] === 'rev-parse' && args[1] === '--show-toplevel' ? Promise.reject(Object.assign(new Error(msg), { code: 128 })) : isolated(cmd, args, opts);
      const svc = svcFor(root, failing);
      expect(await svc.preview('o1'), msg).toMatchObject({ refused: 'gitError' });
      expect(await svc.create('o1'), msg).toMatchObject({ status: 400, refused: 'gitError' });
      expect(await exists(join(root, '.git'))).toBe(false);
    }
    // git's own wording keeps the normal path
    const plain: RawExec = (cmd, args, opts) =>
      args[0] === 'rev-parse' && args[1] === '--show-toplevel'
        ? Promise.reject(Object.assign(new Error('Command failed'), { code: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' }))
        : isolated(cmd, args, opts);
    expect(await svcFor(root, plain).preview('o1')).not.toHaveProperty('refused');
  });

  it('S32-3: credential files are kept out; ordinary source files are not', () => {
    for (const p of ['.npmrc', 'deploy/prod.tfvars', 'infra/terraform.tfstate', 'infra/terraform.tfstate.backup', 'gcp-service-account.json', 'service_account.json', '.aws/credentials', '.kube/config', 'kubeconfig', 'credentials', 'credentials.json', '.env.local', '.netrc', '.pypirc', '.htpasswd', '.git-credentials', '.docker/config.json', 'android/release.jks', 'app.keystore', 'vault.kdbx', 'office.ovpn'])
      expect(isSecretPath(p), p).toBe(true);
    for (const p of ['src/credentials.ts', 'docs/service-accounts.md', 'src/keys.ts', 'README.md', 'config.json', 'kube/config.yaml'])
      expect(isSecretPath(p), p).toBe(false);
  });
});

describe('routes', () => {
  const TOKEN = 't';
  const ORIGIN = 'http://127.0.0.1:5173';
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('GET previews; POST needs the web origin + session token', async () => {
    const calls: string[] = [];
    const svc = {
      preview: async () => ({ root: '/x', short: '~/x', files: 1, excluded: [], excludedCount: 0, gitignoreNew: true, author: 'user' as const, branch: 'main' as const }),
      create: async (id: string) => (calls.push(`create:${id}`), { ok: true as const, commit: 'abc', files: 1, excludedCount: 0, undoable: true }),
      undo: async (id: string) => (calls.push(`undo:${id}`), { error: 'not undoable', status: 409 }),
    };
    app = (await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), gitInit: svc, actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) } })).app;
    expect((await app.inject({ method: 'GET', url: '/api/offices/o1/git-init' })).json()).toMatchObject({ short: '~/x' });
    expect((await app.inject({ method: 'POST', url: '/api/offices/o1/git-init' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/offices/o1/git-init', headers: { origin: 'http://evil.example', 'x-oma-session': TOKEN } })).statusCode).toBe(403);
    expect(calls).toEqual([]);
    const ok = await app.inject({ method: 'POST', url: '/api/offices/o1/git-init', headers: { origin: ORIGIN, 'x-oma-session': TOKEN } });
    expect(ok.json()).toMatchObject({ ok: true, commit: 'abc' });
    const undo = await app.inject({ method: 'POST', url: '/api/offices/o1/git-init/undo', headers: { origin: ORIGIN, 'x-oma-session': TOKEN } });
    expect(undo.statusCode).toBe(409);
    expect(calls).toEqual(['create:o1', 'undo:o1']);
  });
});
