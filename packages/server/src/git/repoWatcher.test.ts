import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentOffice, RepoCommitDetail, RepoDiff, RepoState } from '@oma/shared';
import { buildApp } from '../app.ts';
import { GitRunner } from './exec.ts';
import { RepoWatcher } from './repoWatcher.ts';

/** 테스트 픽스처 저장소 (만드는 쪽은 테스트 — 서버 코드는 읽기만 한다) */
let dir: string;
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: dir,
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8',
  });

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-repo-')));
  git('init', '-q', '-b', 'main');
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'first');
  await writeFile(join(dir, 'a.txt'), 'one\nTWO\nthree\n');
  git('commit', '-q', '-am', 'second\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>');
  git('branch', 'feat/x');
  // 작업 트리: 수정 1, staged 새 파일 1, 추적 안 된 파일 1
  await writeFile(join(dir, 'a.txt'), 'one\nTWO\nthree\nfour\n');
  await writeFile(join(dir, 'b.txt'), 'staged\n');
  git('add', 'b.txt');
  await writeFile(join(dir, 'c.txt'), 'x\ny\nz\n');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('RepoWatcher (real git, read-only)', () => {
  it('collects local state, serves diff/commit APIs, and never runs a write command', async () => {
    const runner = new GitRunner(undefined, undefined);
    const office: AgentOffice = { id: 'o-test', name: 'test', path: dir };
    const seen: RepoState[] = [];
    const w = new RepoWatcher({ runner, offices: () => [office, { id: 'lounge', name: 'L', path: '' }], onRepo: (r) => seen.push(r), watchFiles: false });
    await w.tick();
    const r = w.get('o-test')!;
    expect(r).toMatchObject({ ok: true, branch: 'main', detached: false, defaultBranch: 'main', stashCount: 0, remote: { provider: 'local' } });
    expect(r.changes).toEqual([
      { path: 'a.txt', group: 'unstaged', status: 'M', added: 1, deleted: 0 },
      { path: 'b.txt', group: 'staged', status: 'A', added: 1, deleted: 0 },
      { path: 'c.txt', group: 'untracked', status: '?', added: 3 },
    ]);
    expect(r.commits.map((c) => [c.subject, c.claude])).toEqual([
      ['second', true],
      ['first', false],
    ]);
    expect(r.commits[0]!.stats).toEqual({ files: 1, added: 2, deleted: 1 });
    expect(r.branches.map((b) => [b.name, b.current, b.aheadMain, b.behindMain])).toEqual(
      expect.arrayContaining([
        ['main', true, undefined, undefined],
        ['feat/x', false, 0, 0],
      ]),
    );
    expect(r.worktrees).toEqual([expect.objectContaining({ path: dir, branch: 'main', current: true })]);
    expect(r.lastFetchTs).toBeUndefined();
    expect(seen).toHaveLength(1);

    // 바뀐 게 없으면 다시 알리지 않는다
    await w.tick();
    expect(seen).toHaveLength(1);

    const { app } = await buildApp({ repos: w });
    try {
      expect((await app.inject('/api/repos')).json()).toHaveLength(1);
      expect((await app.inject('/api/repos/nope')).statusCode).toBe(404);
      // "Done today" commit counts (brief-27 §3-7a): read-only, day0 validated
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
      const cc = await app.inject(`/api/repos/o-test/commit-counts?day0=${midnight.getTime()}`);
      expect(cc.statusCode).toBe(200);
      expect(cc.json()).toMatchObject({ today: 2, yesterday: 0 });
      // dev-85: this week so far (today included) for the Done card's week / daily average
      const monday = new Date(midnight); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      const wk = await app.inject(`/api/repos/o-test/commit-counts?day0=${midnight.getTime()}&week0=${monday.getTime()}`);
      expect(wk.json()).toMatchObject({ today: 2, yesterday: 0, week: 2 });
      expect((await app.inject(`/api/repos/o-test/commit-counts?day0=${midnight.getTime()}&week0=${midnight.getTime() + 1}`)).statusCode).toBe(400);
      expect((await app.inject('/api/repos/o-test/commit-counts?day0=abc')).statusCode).toBe(400);
      expect((await app.inject(`/api/repos/nope/commit-counts?day0=${midnight.getTime()}`)).statusCode).toBe(404);
      const d = (await app.inject(`/api/repos/o-test/diff?path=a.txt`)).json() as RepoDiff;
      expect(d).toMatchObject({ path: 'a.txt', group: 'unstaged', binary: false, truncated: false });
      expect(d.diff).toContain('+four');
      const staged = (await app.inject(`/api/repos/o-test/diff?path=b.txt&group=staged`)).json() as RepoDiff;
      expect(staged.diff).toContain('+staged');
      const un = (await app.inject(`/api/repos/o-test/diff?path=c.txt`)).json() as RepoDiff;
      expect(un.diff).toBe('--- /dev/null\n+++ b/c.txt\n@@ -0,0 +1,3 @@\n+x\n+y\n+z\n');
      // 변경 목록에 없는 경로·이상한 경로는 git에 넘기지 않는다
      expect((await app.inject(`/api/repos/o-test/diff?path=${encodeURIComponent('../../etc/passwd')}`)).statusCode).toBe(404);
      expect((await app.inject(`/api/repos/o-test/diff?path=${encodeURIComponent('--output=/tmp/x')}`)).statusCode).toBe(404);
      expect((await app.inject(`/api/repos/o-test/diff`)).statusCode).toBe(400);

      const sha = r.commits[0]!.sha;
      const c = (await app.inject(`/api/repos/o-test/commits/${sha.slice(0, 10)}`)).json() as RepoCommitDetail;
      expect(c).toMatchObject({ sha, subject: 'second', claude: true, files: [{ path: 'a.txt', added: 2, deleted: 1 }] });
      expect(c.patch).toContain('+three');
      expect((await app.inject(`/api/repos/o-test/commits/HEAD~1`)).statusCode).toBe(400);
      expect((await app.inject(`/api/repos/o-test/commits/deadbeefdead`)).statusCode).toBe(404);
    } finally {
      await app.close();
    }

    // 실행된 명령은 전부 읽기용 하위 명령
    const audit = runner.audit();
    expect(audit.rejected).toBe(0);
    const allowed = new Set(['git status', 'git diff', 'git log', 'git show', 'git rev-parse', 'git rev-list', 'git for-each-ref', 'git remote', 'git worktree']);
    for (const k of Object.keys(audit.byCommand)) expect(allowed.has(k)).toBe(true);
    // 작업 트리는 그대로
    expect(git('status', '--porcelain')).toBe(' M a.txt\nA  b.txt\n?? c.txt\n');
    await w.stop();
  });

  it('ignores offices that are not git top-level folders', async () => {
    const sub = join(dir, 'sub');
    execFileSync('mkdir', [sub]);
    const w = new RepoWatcher({ runner: new GitRunner(undefined, undefined), offices: () => [{ id: 'o-sub', name: 'sub', path: sub }, { id: 'o-tmp', name: 'tmp', path: tmpdir() }], watchFiles: false });
    await w.tick();
    expect(w.list()).toEqual([]);
    await w.stop();
  });
});
