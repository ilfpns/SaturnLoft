import { describe, expect, it } from 'vitest';
import { checkGhArgs, checkGhWriteArgs, checkGitArgs, checkGitWriteArgs, CommandRejected, GitRunner, safePath, type RawExec } from './exec.ts';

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
    // calls[0] = repo-local filter probe (`git config --list --show-scope`, sec-7 S7-1)
    expect(calls[0]!.args.slice(0, 2)).toEqual(['config', '--null']);
    expect(calls[1]).toMatchObject({ cmd: 'git', args: ['status', '--porcelain=v2'], cwd: '/repo', timeout: 5000 });
    expect(calls[1]!.env.GIT_OPTIONAL_LOCKS).toBe('0'); // status가 인덱스를 쓰지 않게
    expect(calls[2]).toMatchObject({ cmd: 'gh', timeout: 15000 });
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

describe('git write whitelist (phase 2 safe actions)', () => {
  it.each([
    [['fetch', '--prune']],
    [['fetch', '--prune', 'origin']],
    [['switch', 'feat/x']],
    [['switch', '-c', 'feat/new-thing']],
    [['add', '--', 'src/a.ts', 'docs/']],
    [['restore', '--staged', '--', 'src/a.ts']],
    [['commit', '-m', 'feat: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>']],
    [['commit', '-m', '--looks-like-an-option']], // 메시지는 값
    [['push', 'origin', 'main:main']],
    [['push', '-u', 'origin', 'feat/x:feat/x']],
    [['check-ref-format', '--branch', 'feat/x']],
    // 읽기 화이트리스트도 그대로
    [['status', '--porcelain=v2']],
  ])('allows %j', (args) => {
    expect(checkGitWriteArgs(args)).toBeUndefined();
  });

  it.each([
    // 파괴적·기록 변경 명령은 어떤 형태로도 없음
    [['reset', '--hard']],
    [['clean', '-fd']],
    [['rebase', 'main']],
    [['branch', '-D', 'x']],
    [['stash', 'drop']],
    [['checkout', '--', '.']],
    [['commit', '--amend', '-m', 'x']],
    [['commit', '-m', 'x', '--no-verify']],
    [['commit', '-am', 'x']],
    [['commit', '-m', '  ']],
    // 강제·삭제 push
    [['push', '--force', 'origin', 'main']],
    [['push', '-f', 'origin', 'main']],
    [['push', '--force-with-lease', 'origin', 'main']],
    [['push', 'origin', '+main:main']],
    [['push', 'origin', ':main']],
    [['push', '--delete', 'origin', 'x']],
    [['push', '--mirror', 'origin']],
    [['push', '--all', 'origin']],
    [['push', '--tags', 'origin']],
    [['push']],
    // 옵션 주입
    [['fetch', '--upload-pack=touch /tmp/pwn']],
    [['fetch', '--prune', '--upload-pack=x']],
    [['push', '--receive-pack=x', 'origin', 'main:main']],
    [['push', 'origin', '--exec=x']],
    [['fetch']],
    [['switch', '--discard-changes', 'main']],
    [['switch', '-f', 'main']],
    [['switch', '-C', 'main']],
    [['switch', '--orphan', 'x']],
    [['switch', '-c', '-x']],
    [['switch', 'a..b']],
    [['add', '.']],
    [['add', '-A']],
    [['add', '--', '../outside.txt']],
    [['add', '--', 'a/../../outside']],
    [['add', '--', '/etc/passwd']],
    [['add', '--', '--output=/tmp/x']],
    [['add', '--']],
    [['restore', '--', 'a.ts']], // --staged 없이는 작업 트리를 되돌림 → 금지
    [['restore', '--staged', 'a.ts']],
    [['restore', '--staged', '--worktree', '--', 'a.ts']],
  ])('rejects %j', (args) => {
    expect(checkGitWriteArgs(args)).toBeTypeOf('string');
  });

  it('safePath', () => {
    expect(safePath('src/a.ts')).toBe(true);
    expect(safePath('dir/')).toBe(true);
    expect(safePath('..')).toBe(false);
    expect(safePath('a/../b')).toBe(false);
    expect(safePath('-p')).toBe(false);
    expect(safePath('/abs')).toBe(false);
    expect(safePath('C:/x')).toBe(false);
    expect(safePath('a\0b')).toBe(false);
  });

  it('gh pr create: only flag/value pairs, no --web/--fill', () => {
    const ok = ['pr', 'create', '--repo', 'a/b', '--base', 'main', '--head', 'feat/x', '--title', 'T', '--body', 'B'];
    expect(checkGhWriteArgs(ok)).toBeUndefined();
    expect(checkGhWriteArgs([...ok, '--web'])).toBeTypeOf('string');
    expect(checkGhWriteArgs(['pr', 'create', '--fill'])).toBeTypeOf('string');
    expect(checkGhWriteArgs(['pr', 'create', '--repo', 'a/b', '--base', '--web', '--head', 'x', '--title', 'T'])).toBeTypeOf('string');
    expect(checkGhWriteArgs(['pr', 'create', '--repo', 'a/b', '--base', 'main', '--head', 'x'])).toBeTypeOf('string'); // 제목 없음
    expect(checkGhWriteArgs(['pr', 'merge', '1'])).toBeTypeOf('string');
    expect(checkGhWriteArgs(['pr', 'list', '--json', 'number'])).toBeUndefined();
  });

  it('read-only git() still refuses write commands; gitWrite uses a long timeout and no prompts', async () => {
    const calls: { args: string[]; env: NodeJS.ProcessEnv; timeout: number }[] = [];
    const r = new GitRunner(async (_c, args, o) => {
      calls.push({ args, env: o.env, timeout: o.timeout });
      return '';
    }, undefined);
    await expect(r.git(['fetch', '--prune'], { cwd: '/repo' })).rejects.toBeInstanceOf(CommandRejected);
    await expect(r.gitWrite(['push', '--force', 'origin', 'main'], { cwd: '/repo' })).rejects.toBeInstanceOf(CommandRejected);
    await r.gitWrite(['fetch', '--prune'], { cwd: '/repo' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.timeout).toBe(60_000);
    expect(calls[0]!.env.GIT_TERMINAL_PROMPT).toBe('0');
  });
});

describe('sec-34 S34-2: the merged rm rule (D106 worktree delete || D119 index-only) never mixes its two forms', () => {
  const wt = '/r/repo.oma-wt/t1';
  it('each form alone is allowed where it belongs', () => {
    expect(checkGitWriteArgs(['rm', '--quiet', '--', ':(literal)a'], wt)).toBeUndefined(); // D106 in an oma worktree
    expect(checkGitWriteArgs(['rm', '--cached', '--quiet', '--', ':(literal)a'], wt)).toBeUndefined(); // D119 form in a worktree: index only
    expect(checkGitWriteArgs(['rm', '--cached', '--quiet', '--', ':(literal)a'], '/r/repo')).toBeUndefined(); // D119 in a user folder: index only
  });
  it('cross cases are refused', () => {
    for (const [a, cwd] of [
      [['rm', '--quiet', '--cached', '--', ':(literal)a'], wt], // mixed order
      [['rm', '--quiet', '--', '--cached', ':(literal)a'], wt], // flag after --
      [['rm', '--cached', '--', ':(literal)a'], '/r/repo'], // D119 without --quiet
      [['rm', '--quiet', '--', ':(literal)a'], '/r/repo'], // a work-tree delete outside an oma worktree
      [['rm', '--quiet', '--', ':(literal)a'], '/r/repo.oma-wt/../evil'],
      [['rm', '--cached', '--quiet', '--'], '/r/repo'], // no path
      [['rm', '--cached', '--quiet', '--', 'a'], '/r/repo'], // D119 needs :(literal) (S34-1)
      [['rm', '--cached', '--quiet', '--', ':/'], wt], // whole-tree pathspec
    ] as [string[], string][])
      expect(checkGitWriteArgs(a, cwd), `${a.join(' ')} @ ${cwd}`).toBeDefined();
  });
});
