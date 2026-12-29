import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatMsg, PR_FOOTER, type AgentState, type GitActionPreview, type GitActionResult, type GitActionsInfo, type RepoState } from '@oma/shared';
import { GitRunner, rawExec, type RawExec } from './exec.ts';
import { RepoWatcher } from './repoWatcher.ts';
import { branchNameProblem, failureLine, findGitAgent, GitActions, knownFailure, isActionError, parseRequest, splitUpstream, templateMessage, type ActionError, type ActionRepos } from './actions.ts';

// 실제 git으로 임시 저장소(+ 로컬 bare 원격)를 만들어 돌린다. 사용자 저장소는 건드리지 않는다.
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let dir: string;
let root: string;
let bare: string;
let logFile: string;
let watcher: RepoWatcher;
const OFFICE = 'o-fixture';

async function setup(): Promise<void> {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-actions-')));
  root = join(dir, 'repo');
  bare = join(dir, 'remote.git');
  logFile = join(dir, 'log', 'git-actions.log');
  await mkdir(root);
  sh(dir, 'init', '--bare', '-b', 'main', bare);
  sh(root, 'init', '-b', 'main');
  for (const [k, v] of [
    ['user.name', 'Fixture'],
    ['user.email', 'fixture@example.com'],
    ['commit.gpgsign', 'false'],
    ['core.hooksPath', '/dev/null'],
  ] as const)
    sh(root, 'config', k, v);
  await writeFile(join(root, 'a.txt'), 'one\n');
  sh(root, 'add', 'a.txt');
  sh(root, 'commit', '-m', 'init');
  sh(root, 'remote', 'add', 'origin', bare);
  sh(root, 'push', '-u', 'origin', 'main');
}

function makeWatcher(runner: GitRunner): RepoWatcher {
  return new RepoWatcher({ runner, offices: () => [{ id: OFFICE, name: 'fixture', path: root }], watchFiles: false });
}

function make(opts: Partial<ConstructorParameters<typeof GitActions>[0]> = {}, runner = new GitRunner(rawExec, undefined)): GitActions {
  watcher = makeWatcher(runner);
  return new GitActions({ runner, repos: watcher, agents: () => [], logFile, ...opts });
}

async function preview(a: GitActions, body: unknown): Promise<GitActionPreview> {
  await watcher.refreshOffice(OFFICE);
  const p = await a.preview(OFFICE, body);
  if (isActionError(p)) throw new Error(`preview failed: ${p.status} ${p.error}`);
  return p;
}

async function infoOf(a: GitActions): Promise<GitActionsInfo> {
  const r = await a.info(OFFICE);
  if (isActionError(r)) throw new Error(`info failed: ${r.status} ${r.error}`);
  return r;
}

async function run(a: GitActions, body: unknown, confirmText?: string): Promise<GitActionResult> {
  const p = await preview(a, body);
  const r = await a.execute(OFFICE, confirmText === undefined ? { token: p.token } : { token: p.token, confirmText });
  if (isActionError(r)) throw new Error(`execute failed: ${r.status} ${r.error}`);
  return r;
}

const expectError = (r: object, status: number): ActionError => {
  expect(isActionError(r)).toBe(true);
  expect((r as ActionError).status).toBe(status);
  return r as ActionError;
};

beforeEach(async () => {
  await setup();
});
afterEach(async () => {
  await watcher?.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('GitActions on a fixture repo', () => {
  it('stage → commit (confirm) → log entry with commit hash', async () => {
    const a = make();
    await watcher.sync();
    await writeFile(join(root, 'a.txt'), 'one\ntwo\n');
    await writeFile(join(root, 'b.txt'), 'new\n');

    const staged = await run(a, { kind: 'stage', paths: ['a.txt', 'b.txt'] });
    expect(staged.ok).toBe(true);
    expect(sh(root, 'diff', '--cached', '--name-only').trim().split('\n')).toEqual(['a.txt', 'b.txt']);

    // unstage 하나
    expect((await run(a, { kind: 'unstage', paths: ['b.txt'] })).ok).toBe(true);
    expect(sh(root, 'diff', '--cached', '--name-only').trim()).toBe('a.txt');

    const p = await preview(a, { kind: 'commit', message: 'feat: two\n' });
    expect(p).toMatchObject({ kind: 'commit', needsConfirm: true, message: 'feat: two', files: [{ path: 'a.txt', status: 'M' }], target: { branch: 'main' } });
    // 명령의 자리표시자는 코드로 (EN UI에 한국어가 새지 않게)
    expect(p.command).toBe('git commit -m <메시지>');
    expect(formatMsg(p.commandMsg!, (c) => (c === 'ph.message' ? '<message>' : undefined))).toBe('git commit -m <message>');
    const r = await a.execute(OFFICE, { token: p.token });
    expect(r).toMatchObject({ ok: true, kind: 'commit' });
    const head = sh(root, 'rev-parse', 'HEAD').trim();
    expect((r as GitActionResult).commit).toBe(head);
    expect(sh(root, 'log', '-1', '--format=%s').trim()).toBe('feat: two');

    const lines = (await readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { action: string; commit?: string; ok: boolean; officeId: string });
    expect(lines.map((l) => l.action)).toEqual(['stage', 'unstage', 'commit']);
    expect(lines[2]).toMatchObject({ ok: true, commit: head, officeId: OFFICE });
    const info = await infoOf(a);
    expect(info.log[0]).toMatchObject({ action: 'commit', commit: head });
  });

  it('rejects path escapes, option injection and files outside the change list (no git call)', async () => {
    const a = make();
    await watcher.sync();
    await writeFile(join(root, 'a.txt'), 'changed\n');
    await watcher.refreshOffice(OFFICE);
    for (const bad of ['../outside.txt', 'a/../../x', '/etc/passwd', '--output=/tmp/x', '-A']) {
      expectError(await a.preview(OFFICE, { kind: 'stage', paths: [bad] }), 400);
    }
    expectError(await a.preview(OFFICE, { kind: 'stage', paths: ['not-changed.txt'] }), 400);
    expectError(await a.preview(OFFICE, { kind: 'unstage', paths: ['a.txt'] }), 400); // 스테이징 안 됨
    expectError(await a.preview(OFFICE, { kind: 'stage', paths: 'a.txt' }), 400);
    expectError(await a.preview(OFFICE, { kind: 'reset' }), 400);
  });

  it('token: single use, stale after HEAD/index change, expires', async () => {
    let now = 1_000_000;
    const a = make({ now: () => now });
    await watcher.sync();
    await writeFile(join(root, 'a.txt'), 'x\n');
    await writeFile(join(root, 'c.txt'), 'c\n');
    sh(root, 'add', 'a.txt');

    // 미리보기 뒤에 다른 파일이 스테이징됨 → 거절
    const p = await preview(a, { kind: 'commit', message: 'm' });
    sh(root, 'add', 'c.txt');
    expectError(await a.execute(OFFICE, { token: p.token }), 409);
    expect(sh(root, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
    // 같은 토큰은 다시 못 씀
    expectError(await a.execute(OFFICE, { token: p.token }), 404);

    // 만료
    const p2 = await preview(a, { kind: 'commit', message: 'm' });
    now += 3 * 60_000;
    expectError(await a.execute(OFFICE, { token: p2.token }), 410);
    // 다른 오피스로는 못 씀
    const p3 = await preview(a, { kind: 'fetch' });
    expectError(await a.execute('o-other', { token: p3.token }), 404);
    expectError(await a.execute(OFFICE, {}), 400);
  });

  it('one action per repo at a time (lock)', async () => {
    const a = make();
    await watcher.sync();
    const p1 = await preview(a, { kind: 'fetch' });
    const p2 = await preview(a, { kind: 'fetch' });
    const [r1, r2] = await Promise.all([a.execute(OFFICE, { token: p1.token }), a.execute(OFFICE, { token: p2.token })]);
    expect(r1).toMatchObject({ ok: true, kind: 'fetch' });
    expect(expectError(r2, 409).error).toContain('실행 중');
  });

  it('switch is blocked on a dirty tree; new branch validated with check-ref-format', async () => {
    const a = make();
    await watcher.sync();
    expect((await run(a, { kind: 'branch', name: 'feat/x' })).ok).toBe(true);
    expect(sh(root, 'branch', '--show-current').trim()).toBe('feat/x');
    expectError(await a.preview(OFFICE, { kind: 'branch', name: 'feat/x' }), 409); // 이미 있음
    expectError(await a.preview(OFFICE, { kind: 'branch', name: 'bad..name' }), 400);
    expectError(await a.preview(OFFICE, { kind: 'branch', name: 'has space' }), 400);
    expectError(await a.preview(OFFICE, { kind: 'branch', name: '-x' }), 400);
    // check-ref-format --branch가 통과시키는 헷갈리는 이름 (B4)
    for (const bad of ['@', 'HEAD', 'a@{1}', '@{-1}', 'origin', 'origin/main', 'origin/feat/y'])
      expectError(await a.preview(OFFICE, { kind: 'branch', name: bad }), 400);
    expect(sh(root, 'branch', '--list', 'origin*', '@').trim()).toBe('');
    expectError(await a.preview(OFFICE, { kind: 'switch', branch: 'nope' }), 404);

    await writeFile(join(root, 'a.txt'), 'dirty\n');
    await watcher.refreshOffice(OFFICE);
    expect(expectError(await a.preview(OFFICE, { kind: 'switch', branch: 'main' }), 409).error).toContain('stash');
    sh(root, 'checkout', '--', 'a.txt'); // (테스트 정리용 — 서버는 이런 명령을 실행하지 않는다)
    // 추적 안 된 새 파일은 막지 않는다
    await writeFile(join(root, 'untracked.txt'), 'u\n');
    expect((await run(a, { kind: 'switch', branch: 'main' })).ok).toBe(true);
    expect(sh(root, 'branch', '--show-current').trim()).toBe('main');
  });

  it('push: new branch sets upstream; default branch needs typed confirmation; real push to a local bare remote', async () => {
    const a = make();
    await watcher.sync();
    // 보낼 커밋이 없으면 거절
    expectError(await a.preview(OFFICE, { kind: 'push' }), 409);

    // upstream 없는 새 브랜치는 새 커밋이 없어도 올린다 (B7: 브랜치 공개 + -u)
    await run(a, { kind: 'branch', name: 'feat/empty' });
    const pe = await preview(a, { kind: 'push' });
    expect(pe).toMatchObject({ command: 'git push -u origin feat/empty:feat/empty', target: { setUpstream: true }, commits: [] });
    expect(pe.summary).toContain('feat/empty branch를 origin에 push해요');
    expect(await a.execute(OFFICE, { token: pe.token })).toMatchObject({ ok: true });
    expect(sh(root, 'rev-parse', '--abbrev-ref', '@{u}').trim()).toBe('origin/feat/empty');
    // 올린 뒤엔 다시 보낼 커밋이 없다
    await watcher.refreshOffice(OFFICE);
    expectError(await a.preview(OFFICE, { kind: 'push' }), 409);
    await run(a, { kind: 'switch', branch: 'main' });

    await run(a, { kind: 'branch', name: 'feat/p' });
    await writeFile(join(root, 'p.txt'), 'p\n');
    await run(a, { kind: 'stage', paths: ['p.txt'] });
    await run(a, { kind: 'commit', message: 'feat: p' });
    const p = await preview(a, { kind: 'push' });
    expect(p).toMatchObject({ needsConfirm: true, target: { remote: 'origin', branch: 'feat/p', setUpstream: true }, command: 'git push -u origin feat/p:feat/p' });
    expect(p.confirmText).toBeUndefined();
    expect(p.commits?.map((c) => c.subject)).toEqual(['feat: p']);
    expect(await a.execute(OFFICE, { token: p.token })).toMatchObject({ ok: true });
    expect(sh(bare, 'rev-parse', 'refs/heads/feat/p').trim()).toBe(sh(root, 'rev-parse', 'HEAD').trim());
    expect(sh(root, 'rev-parse', '--abbrev-ref', '@{u}').trim()).toBe('origin/feat/p');

    // main으로 push: 이름을 입력해야 함
    await run(a, { kind: 'switch', branch: 'main' });
    await writeFile(join(root, 'm.txt'), 'm\n');
    await run(a, { kind: 'stage', paths: ['m.txt'] });
    await run(a, { kind: 'commit', message: 'chore: m' });
    const pm = await preview(a, { kind: 'push' });
    expect(pm).toMatchObject({ confirmText: 'main', target: { remote: 'origin', branch: 'main', setUpstream: false } });
    expectError(await a.execute(OFFICE, { token: pm.token }), 400);
    const pm2 = await preview(a, { kind: 'push' });
    expectError(await a.execute(OFFICE, { token: pm2.token, confirmText: 'mai' }), 400);
    const pm3 = await preview(a, { kind: 'push' });
    expect(await a.execute(OFFICE, { token: pm3.token, confirmText: 'main' })).toMatchObject({ ok: true });
    expect(sh(bare, 'rev-parse', 'refs/heads/main').trim()).toBe(sh(root, 'rev-parse', 'HEAD').trim());
  });

  it('push rejected by the remote reports a failure with git output (no force)', async () => {
    const a = make();
    await watcher.sync();
    // 다른 클론이 먼저 main에 push
    const other = join(dir, 'other');
    sh(dir, 'clone', bare, other);
    sh(other, 'config', 'user.email', 'o@example.com');
    sh(other, 'config', 'user.name', 'O');
    sh(other, 'config', 'commit.gpgsign', 'false');
    await writeFile(join(other, 'o.txt'), 'o\n');
    sh(other, 'add', 'o.txt');
    sh(other, 'commit', '-m', 'other');
    sh(other, 'push', 'origin', 'main');

    await writeFile(join(root, 'l.txt'), 'l\n');
    await run(a, { kind: 'stage', paths: ['l.txt'] });
    await run(a, { kind: 'commit', message: 'local' });
    const r = await run(a, { kind: 'push' }, 'main');
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/rejected|fetch first|non-fast-forward/);
    const last = (await infoOf(a)).log[0];
    expect(last).toMatchObject({ action: 'push', ok: false });
  });

  it('commit draft: template without an API key, LLM when a connection exists', async () => {
    await writeFile(join(root, 'n.txt'), 'n\n');
    sh(root, 'add', 'n.txt');
    const a = make();
    await watcher.sync();
    const d = await a.draft(OFFICE);
    expect(d).toMatchObject({ source: 'template' });
    expect((d as { message: string }).message).toContain('chore: add n.txt');

    const prompts: string[] = [];
    const b = make({
      llm: {
        connections: async () => [{ id: 'k1' }],
        complete: async (_id, prompt) => {
          prompts.push(prompt);
          return '```\nfeat: add n\n```';
        },
      },
    });
    await watcher.sync();
    expect(await b.draft(OFFICE)).toEqual({ message: 'feat: add n\n', source: 'llm' });
    expect(prompts[0]).toContain('A n.txt');
    expect(prompts[0]).toContain('+n');
  });

  it('commit draft (sec-2 F9): never sends .env/key file contents, redacts secrets, names the provider in info', async () => {
    await writeFile(join(root, 'n.txt'), 'n\nconst k = "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA";\n');
    await writeFile(join(root, '.env.local'), 'DB_PASSWORD=hunter2-very-secret\n');
    await mkdir(join(root, 'keys'), { recursive: true });
    await writeFile(join(root, 'keys', 'id_ed25519'), 'PRIVATE-KEY-BODY\n');
    await writeFile(join(root, 'keys', 'srv.pem'), 'PEM-BODY\n');
    sh(root, 'add', '-f', 'n.txt', '.env.local', 'keys');
    const prompts: string[] = [];
    const b = make({ llm: { connections: async () => [{ id: 'k1', provider: 'anthropic', name: 'mine' }], complete: async (_id, p) => (prompts.push(p), 'feat: x') } });
    await watcher.sync();
    await b.draft(OFFICE);
    const p = prompts[0]!;
    expect(p).toContain('.env.local (+1 -0) [content not shown]');
    expect(p).toContain('keys/id_ed25519');
    expect(p).not.toContain('hunter2');
    expect(p).not.toContain('PRIVATE-KEY-BODY');
    expect(p).not.toContain('PEM-BODY');
    expect(p).not.toContain('sk-ant-api03');
    expect(p).toContain('+n');
    expect((await infoOf(b)).draftProvider).toBe('Anthropic');
    const c = make();
    await watcher.sync();
    expect((await infoOf(c)).draftProvider).toBeUndefined();
  });

  it('auto-fetch: off by default, runs every 10 minutes when on', async () => {
    let now = 0;
    const a = make({ now: () => now });
    await watcher.sync();
    expect((await infoOf(a)).autoFetch).toBe(false);
    expect(a.setAutoFetch(OFFICE, true)).toBe(true);
    await a.autoTick();
    expect((await infoOf(a)).log).toHaveLength(0);
    now += 10 * 60_000;
    await a.autoTick();
    expect((await infoOf(a)).log[0]).toMatchObject({ action: 'fetch', ok: true, summary: '자동 fetch' });
    expect(a.setAutoFetch('o-unknown', true)).toBe(false);
    expect(await a.info('o-unknown')).toEqual({ error: 'unknown repo', status: 404 });
  });
});

describe('GitActions: PR (gh mocked) and delegate (herdr mocked)', () => {
  it('creates a PR via gh with the SaturnLoft footer', async () => {
    const ghCalls: string[][] = [];
    const exec: RawExec = async (cmd, args, o) => {
      if (cmd === 'gh') {
        ghCalls.push(args);
        return 'https://github.com/me/fx/pull/7\n';
      }
      return rawExec(cmd, args, o);
    };
    const runner = new GitRunner(exec, undefined);
    const inner = makeWatcher(runner);
    // 원격은 로컬 bare지만, GitHub에 연결된 것처럼 상태를 바꿔 준다
    const repos: ActionRepos = {
      target: (id) => {
        const t = inner.target(id);
        if (!t) return undefined;
        const state: RepoState = { ...t.state, remote: { provider: 'github', available: true, repo: 'me/fx', url: 'https://github.com/me/fx', defaultBranch: 'main', prs: [], runs: [], fetchedAt: 0 } };
        return { root: t.root, state };
      },
      refreshOffice: (id) => inner.refreshOffice(id),
    };
    watcher = inner;
    const a = new GitActions({ runner, repos, agents: () => [], logFile });
    await inner.sync();

    // 아직 push 안 한 브랜치 → 거절
    await run(a, { kind: 'branch', name: 'feat/pr' });
    await writeFile(join(root, 'pr.txt'), 'pr\n');
    await run(a, { kind: 'stage', paths: ['pr.txt'] });
    await run(a, { kind: 'commit', message: 'feat: pr' });
    expectError(await a.preview(OFFICE, { kind: 'pr', title: 'T', body: 'B', base: 'main' }), 409);
    await run(a, { kind: 'push' });

    const p = await preview(a, { kind: 'pr', title: ' Add PR ', body: 'Body line', base: 'main' });
    expect(p).toMatchObject({ kind: 'pr', needsConfirm: true, message: 'Add PR', target: { branch: 'feat/pr', base: 'main' } });
    expect(p.body?.endsWith(PR_FOOTER)).toBe(true);
    const r = await a.execute(OFFICE, { token: p.token });
    expect(r).toMatchObject({ ok: true, url: 'https://github.com/me/fx/pull/7' });
    expect(ghCalls[0]).toEqual(['pr', 'create', '--repo', 'me/fx', '--base', 'main', '--head', 'feat/pr', '--title', 'Add PR', '--body', `Body line\n\n${PR_FOOTER}`]);
    expectError(await a.preview(OFFICE, { kind: 'pr', title: 'T', body: '', base: 'feat/pr' }), 400); // base = head
  });

  it('delegates to the office git agent via herdr instead of running git', async () => {
    const sent: [string, string][] = [];
    const agent = { id: 'cc:1', name: 'oma-git', status: 'idle', office: { id: OFFICE, name: 'fixture', path: '' }, meta: { herdr: { name: 'oma-git' } }, log: [], tokens: { in: 0, out: 0 }, source: 'claude-code', lastTs: 0 } as AgentState;
    const a = make({
      agents: () => [agent],
      herdr: async (name, text) => {
        sent.push([name, text]);
        return '';
      },
    });
    await watcher.sync();
    const p = await preview(a, { kind: 'delegate', request: 'Commit the staged files' });
    expect(p).toMatchObject({ needsConfirm: false, agent: { name: 'oma-git', status: 'idle' } });
    expect(await a.execute(OFFICE, { token: p.token })).toMatchObject({ ok: true });
    expect(sent).toEqual([['oma-git', 'Commit the staged files']]);
    expect((await infoOf(a)).gitAgent).toMatchObject({ name: 'oma-git' });

    const none = make({ agents: () => [], herdr: async () => '' });
    await watcher.sync();
    expectError(await none.preview(OFFICE, { kind: 'delegate', request: 'x' }), 404);
  });
});

describe('pure helpers', () => {
  it('parseRequest validates shapes', () => {
    expect(parseRequest({ kind: 'push', extra: 1 })).toEqual({ kind: 'push' });
    expect(parseRequest({ kind: 'commit', message: '' })).toBeTypeOf('string');
    expect(parseRequest({ kind: 'switch', branch: '--orphan' })).toBeTypeOf('string');
    expect(parseRequest({ kind: 'pr', title: 'x', body: 'y', base: '-x' })).toBeTypeOf('string');
    expect(parseRequest({ kind: 'clean' })).toBeTypeOf('string');
    expect(parseRequest(null)).toBeTypeOf('string');
  });

  it('templateMessage / splitUpstream / findGitAgent', () => {
    expect(templateMessage([{ path: 'src/a.ts', status: 'M', added: 2, deleted: 1 }])).toBe('chore: update a.ts\n\n- M src/a.ts (+2 −1)\n');
    expect(templateMessage([{ path: 'a', status: 'A' }, { path: 'b', status: 'A' }]).split('\n')[0]).toBe('chore: add 2 files');
    expect(splitUpstream('origin/feat/x', ['origin', 'up'])).toEqual(['origin', 'feat/x']);
    expect(splitUpstream('x/y', ['origin'])).toBeUndefined();
    const mk = (name: string, office: string, status = 'idle') => ({ id: name, status, office: { id: office }, meta: { herdr: { name } } }) as unknown as AgentState;
    expect(findGitAgent([mk('oma-dev', 'o1'), mk('oma-git', 'o2'), mk('oma-git', 'o1')], 'o1')?.name).toBe('oma-git');
    expect(findGitAgent([mk('oma-git', 'o1', 'offline')], 'o1')).toBeUndefined();
  });
});

describe('branchNameProblem (B4)', () => {
  it('rejects @, @{ and names shadowing a remote; accepts ordinary names', () => {
    const remotes = ['origin', 'upstream'];
    for (const bad of ['@', 'HEAD', 'x@{u}', 'origin', 'origin/main', 'upstream/x']) expect(branchNameProblem(bad, remotes)).toBeDefined();
    for (const ok of ['feat/x', 'origin-fix', 'my/origin/x', 'a@b']) expect(branchNameProblem(ok, remotes)).toBeUndefined();
  });
});

describe('push failure reason (qa-8 P2-3)', () => {
  const rejected = [
    'To /tmp/remote/acme-shop.git',
    ' ! [rejected]        main -> main (fetch first)',
    "error: failed to push some refs to '/tmp/remote/acme-shop.git'",
    'hint: Updates were rejected because the remote contains work that you do not',
  ].join('\n');
  it('maps a non-fast-forward rejection to the plain pull-first message', () => {
    expect(knownFailure(rejected)?.code).toBe('git.pushRejectedBehind');
    expect(knownFailure('fatal: could not read Username')).toBeUndefined();
  });
  it('picks the real reason line instead of the "To <remote>" header', () => {
    expect(failureLine(rejected)).toBe("error: failed to push some refs to '/tmp/remote/acme-shop.git'");
    expect(failureLine('To x\n ! [remote rejected] main -> main (pre-receive hook declined)')).toBe('! [remote rejected] main -> main (pre-receive hook declined)');
    expect(failureLine('some plain message')).toBe('some plain message');
    expect(failureLine('')).toBeUndefined();
  });
});
