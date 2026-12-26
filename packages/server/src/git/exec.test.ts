import { describe, expect, it } from 'vitest';
import { checkGhArgs, checkGitArgs, CommandRejected, GitRunner, type RawExec } from './exec.ts';

describe('git command whitelist', () => {
  it.each([
    [['status', '--porcelain=v2', '--branch', '--show-stash', '-z']],
    [['log', '-n30', '--format=%H', '--numstat', '-z']],
    [['diff', '--cached', '--numstat', '-z']],
    [['diff', '--no-color', '--no-ext-diff', '--', 'src/a.ts']],
    [['show', '-s', '--format=%H', 'abc1234^{commit}']],
    [['rev-parse', '--show-toplevel']],
    [['rev-list', '--left-right', '--count', 'a...b']],
    [['for-each-ref', '--format=%(refname)', 'refs/heads']],
    [['remote', '-v']],
    [['worktree', 'list', '--porcelain']],
    [['stash', 'list']],
  ])('allows read-only %j', (args) => {
    expect(checkGitArgs(args)).toBeUndefined();
  });

  it.each([
    // 저장소를 바꾸는 명령
    [['fetch']],
    [['pull']],
    [['push']],
    [['commit', '-m', 'x']],
    [['checkout', 'main']],
    [['switch', 'main']],
    [['reset', '--hard']],
    [['merge', 'x']],
    [['rebase', 'main']],
    [['branch', '-D', 'x']],
    [['tag', 'v1']],
    [['add', '.']],
    [['rm', 'a']],
    [['clean', '-fd']],
    [['gc']],
    [['config', 'user.name', 'x']],
    [['update-ref', 'refs/heads/x', 'abc']],
    [['symbolic-ref', 'HEAD', 'refs/heads/x']],
    // 읽기 명령의 쓰기 형태
    [['stash']],
    [['stash', 'push']],
    [['stash', 'drop']],
    [['remote', 'add', 'o', 'u']],
    [['remote', 'set-url', 'origin', 'u']],
    [['worktree', 'add', '../x']],
    [['worktree', 'remove', 'x']],
    [['status']], // porcelain v2만 (사람용 출력은 쓰지 않는다)
    // 파일을 쓰거나 외부 프로그램을 부르는 옵션
    [['diff', '--output=/tmp/x']],
    [['log', '--output', '/tmp/x']],
    [['diff', '--ext-diff']],
    // 전역 옵션으로 하위 명령 위치를 바꾸기
    [['-C', '/tmp', 'commit']],
    [['-c', 'core.pager=sh', 'log']],
    [['--git-dir=/x', 'status', '--porcelain=v2']],
    [['status', '--porcelain=v2', '--work-tree=/x']],
    [[]],
  ])('rejects %j', (args) => {
    expect(checkGitArgs(args)).toBeTypeOf('string');
  });
});

describe('gh command whitelist', () => {
  it('allows only JSON reads', () => {
    expect(checkGhArgs(['pr', 'list', '--repo', 'a/b', '--json', 'number'])).toBeUndefined();
    expect(checkGhArgs(['pr', 'view', '12', '--json', 'number'])).toBeUndefined();
    expect(checkGhArgs(['run', 'list', '--json', 'status'])).toBeUndefined();
    expect(checkGhArgs(['repo', 'view', 'a/b', '--json', 'url'])).toBeUndefined();
  });

  it.each([
    [['pr', 'create', '--fill']],
    [['pr', 'merge', '12']],
    [['pr', 'close', '12']],
    [['pr', 'checkout', '12']],
    [['pr', 'list']], // --json 없음
    [['pr', 'view', '12', '--web', '--json', 'x']],
    [['run', 'rerun', '1']],
    [['run', 'cancel', '1']],
    [['repo', 'delete', 'a/b']],
    [['repo', 'clone', 'a/b']],
    [['api', '-X', 'POST', '/repos/a/b/issues']],
    [['auth', 'logout']],
    [['workflow', 'run', 'ci']],
  ])('rejects %j', (args) => {
    expect(checkGhArgs(args)).toBeTypeOf('string');
  });
});

describe('GitRunner', () => {
  it('runs allowed commands without a shell, read-only env, and audits them', async () => {
    const calls: { cmd: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; timeout: number }[] = [];
    const exec: RawExec = async (cmd, args, o) => {
      calls.push({ cmd, args, cwd: o.cwd, env: o.env, timeout: o.timeout });
      return 'ok';
    };
    const r = new GitRunner(exec, undefined);
    expect(await r.git(['status', '--porcelain=v2'], { cwd: '/repo' })).toBe('ok');
    expect(await r.gh(['pr', 'list', '--json', 'number'], { cwd: '/repo' })).toBe('ok');
    expect(calls[0]).toMatchObject({ cmd: 'git', cwd: '/repo', timeout: 5000 });
    expect(calls[0]!.env.GIT_OPTIONAL_LOCKS).toBe('0'); // status가 인덱스를 쓰지 않게
    expect(calls[1]).toMatchObject({ cmd: 'gh', timeout: 15000 });
    expect(r.audit()).toMatchObject({ total: 2, rejected: 0, byCommand: { 'git status': 1, 'gh pr list': 1 } });
  });

  it('rejects before executing anything not on the whitelist', async () => {
    let ran = 0;
    const r = new GitRunner(async () => {
      ran++;
      return '';
    }, undefined);
    await expect(r.git(['fetch'], { cwd: '/repo' })).rejects.toBeInstanceOf(CommandRejected);
    await expect(r.gh(['pr', 'create'], { cwd: '/repo' })).rejects.toBeInstanceOf(CommandRejected);
    await expect(r.git(['status', '--porcelain=v2'], { cwd: 'relative/path' })).rejects.toBeInstanceOf(CommandRejected);
    expect(ran).toBe(0);
    expect(r.audit()).toMatchObject({ total: 0, rejected: 2 });
  });
});
