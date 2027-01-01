import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkState, koText, repoCiState, type RepoState } from '@oma/shared';
import {
  attachNumstat,
  ghFailureReason,
  githubSlug,
  hasClaudeTrailer,
  isClaudeCoAuthor,
  parseBranches,
  parseGhPrs,
  parseGhRepo,
  parseGhRuns,
  parseLeftRight,
  parseLog,
  parseNumstatZ,
  parseRemotes,
  parseStatusV2,
  parseWorktrees,
  redactUrl,
  summarizeChecks,
} from './parse.ts';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
const z = (...parts: string[]) => parts.join('\0') + '\0';

describe('parseStatusV2', () => {
  it('reads branch headers, stash count and splits XY into staged/unstaged', () => {
    const out = z(
      '# branch.oid 7d53da4c2f07862aa9d2e899da0217233dd3bc4c',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '# stash 3',
      '1 M. N... 100644 100644 100644 aaa bbb src/a.ts',
      '1 .M N... 100644 100644 100644 aaa bbb src/with space.ts',
      '1 MM N... 100644 100644 100644 aaa bbb both.ts',
      '1 A. N... 000000 100644 100644 000 bbb new.ts',
      '2 R. N... 100644 100644 100644 aaa bbb R100 renamed.ts',
      'old name.ts',
      'u UU N... 100644 100644 100644 100644 a b c conflict.ts',
      '? notes.md',
      '? build/',
    );
    const s = parseStatusV2(out);
    expect(s).toMatchObject({ head: '7d53da4c2f07862aa9d2e899da0217233dd3bc4c', branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, stashCount: 3, detached: false });
    expect(s.changes).toEqual([
      { path: 'src/a.ts', group: 'staged', status: 'M' },
      { path: 'src/with space.ts', group: 'unstaged', status: 'M' },
      { path: 'both.ts', group: 'staged', status: 'M' },
      { path: 'both.ts', group: 'unstaged', status: 'M' },
      { path: 'new.ts', group: 'staged', status: 'A' },
      { path: 'renamed.ts', group: 'staged', status: 'R', origPath: 'old name.ts' },
      { path: 'conflict.ts', group: 'conflict', status: 'U' },
      { path: 'notes.md', group: 'untracked', status: '?' },
      { path: 'build/', group: 'untracked', status: '?' },
    ]);
  });

  it('handles detached HEAD and a fresh repo without commits', () => {
    expect(parseStatusV2(z('# branch.oid abc', '# branch.head (detached)'))).toMatchObject({ detached: true, head: 'abc' });
    const fresh = parseStatusV2(z('# branch.oid (initial)', '# branch.head main'));
    expect(fresh.head).toBeUndefined();
    expect(fresh.branch).toBe('main');
    expect(fresh.ahead).toBeUndefined();
  });
});

describe('parseNumstatZ', () => {
  it('parses counts, binaries and renames', () => {
    const out = '3\t1\tsrc/a.ts\0-\t-\timg.png\0' + '5\t0\t\0old.ts\0new.ts\0';
    expect(parseNumstatZ(out)).toEqual([
      { path: 'src/a.ts', added: 3, deleted: 1, binary: false },
      { path: 'img.png', binary: true },
      { path: 'new.ts', origPath: 'old.ts', added: 5, deleted: 0, binary: false },
    ]);
  });

  it('attaches +/- to matching status entries of the same group', () => {
    const changes = parseStatusV2(z('1 MM N... 1 1 1 a b both.ts', '1 .M N... 1 1 1 a b img.png')).changes;
    attachNumstat(changes, 'unstaged', parseNumstatZ('2\t2\tboth.ts\0-\t-\timg.png\0'));
    attachNumstat(changes, 'staged', parseNumstatZ('7\t0\tboth.ts\0'));
    expect(changes).toEqual([
      { path: 'both.ts', group: 'staged', status: 'M', added: 7, deleted: 0 },
      { path: 'both.ts', group: 'unstaged', status: 'M', added: 2, deleted: 2 },
      { path: 'img.png', group: 'unstaged', status: 'M', binary: true },
    ]);
  });
});

describe('Claude trailer detection', () => {
  it('detects Claude in Co-Authored-By values', () => {
    expect(isClaudeCoAuthor(['Claude Opus 5.5 <noreply@anthropic.com>'])).toBe(true);
    expect(isClaudeCoAuthor(['Someone <noreply@anthropic.com>'])).toBe(true);
    expect(isClaudeCoAuthor(['Jane Doe <jane@example.com>'])).toBe(false);
    expect(isClaudeCoAuthor(['Claudette <c@example.com>'])).toBe(false);
  });

  it('finds trailers in a full message (case-insensitive key)', () => {
    expect(hasClaudeTrailer('feat: x\n\nbody\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n')).toBe(true);
    expect(hasClaudeTrailer('feat: x\n\nco-authored-by: claude <x@y>')).toBe(true);
    expect(hasClaudeTrailer('feat: Claude 문서 수정\n\nSigned-off-by: a <b>')).toBe(false);
  });
});

describe('parseLog', () => {
  it('parses records with trailers and numstat (real `git log -z` shape)', () => {
    const rec1 = '\x1e' + ['aaaa1111', 'aaaa111', 'p1 p2', 'octo-dev', '1798320831', 'HEAD -> main, origin/main', "Merge branch 'x'", 'Claude Opus 5.5 <noreply@anthropic.com>', ''].join('\0') + '\0';
    const rec2 = '\x1e' + ['bbbb2222', 'bbbb222', 'p0', 'octo-dev', '1798320000', '', 'feat: 기능', '', ''].join('\0') + '\0\n10\t2\ta.ts\0-\t-\tb.png\0' + '3\t0\t\0old\0new\0';
    const list = parseLog(rec1 + rec2);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      sha: 'aaaa1111',
      short: 'aaaa111',
      subject: "Merge branch 'x'",
      author: 'octo-dev',
      ts: 1798320831000,
      parents: ['p1', 'p2'],
      claude: true,
      refs: ['HEAD -> main', 'origin/main'],
    });
    expect(list[1]).toMatchObject({ sha: 'bbbb2222', claude: false, parents: ['p0'], stats: { files: 3, added: 13, deleted: 2 } });
    expect(list[1]!.refs).toBeUndefined();
  });
});

describe('refs / worktrees / remotes', () => {
  it('parses branches with HEAD marker and upstream', () => {
    const out = 'main\0aaa\x001798320831\0origin/main\0*\nfeat/x\0bbb\x001798320000\0\0 \n';
    expect(parseBranches(out)).toEqual([
      { name: 'main', sha: 'aaa', ts: 1798320831000, current: true, upstream: 'origin/main' },
      { name: 'feat/x', sha: 'bbb', ts: 1798320000000, current: false },
    ]);
  });

  it('parses rev-list --left-right --count', () => {
    expect(parseLeftRight('3\t5\n')).toEqual({ left: 3, right: 5 });
    expect(parseLeftRight('')).toBeUndefined();
  });

  it('parses worktree list --porcelain', () => {
    const out = 'worktree /r\nHEAD aaa\nbranch refs/heads/main\n\nworktree /r-wt\nHEAD bbb\ndetached\n\nworktree /bare\nbare\n';
    expect(parseWorktrees(out, '/r')).toEqual([
      { path: '/r', head: 'aaa', branch: 'main', current: true },
      { path: '/r-wt', head: 'bbb', detached: true, current: false },
      { path: '/bare', bare: true, current: false },
    ]);
  });

  it('parses remotes and recognises GitHub URLs only', () => {
    const map = parseRemotes('origin\tgit@github.com:acme/app.git (fetch)\norigin\tgit@github.com:acme/app.git (push)\nup\thttps://gitlab.com/a/b (fetch)\n');
    expect([...map]).toEqual([
      ['origin', 'git@github.com:acme/app.git'],
      ['up', 'https://gitlab.com/a/b'],
    ]);
    expect(githubSlug('git@github.com:acme/app.git')).toBe('acme/app');
    expect(githubSlug('https://github.com/acme/my.app')).toBe('acme/my.app');
    expect(githubSlug('https://x-token:abc@github.com/acme/app.git')).toBe('acme/app');
    expect(githubSlug('ssh://git@github.com/acme/app.git')).toBe('acme/app');
    expect(githubSlug('https://gitlab.com/acme/app.git')).toBeUndefined();
    expect(githubSlug('https://github.com.evil.io/acme/app')).toBeUndefined();
    expect(redactUrl('https://x-token:abc@github.com/acme/app.git')).toBe('https://github.com/acme/app.git');
  });
});

describe('gh JSON', () => {
  it('parses pr list with CI check summary and review state', () => {
    const prs = parseGhPrs(fixture('gh-pr-list.json'));
    expect(prs).toHaveLength(2);
    expect(prs[0]).toEqual({
      number: 42,
      title: '로그인 화면',
      url: 'https://github.com/acme/app/pull/42',
      branch: 'feat/login',
      base: 'main',
      state: 'OPEN',
      draft: false,
      review: 'APPROVED',
      checks: { total: 5, passed: 3, failed: 1, pending: 1 },
      author: 'octo-dev',
      createdAt: Date.parse('2026-12-20T03:00:00Z'),
      updatedAt: Date.parse('2026-12-21T05:30:00Z'),
    });
    expect(prs[1]).toMatchObject({ number: 43, draft: true, review: '', checks: { total: 0 } });
    expect(checkState(prs[0]!.checks)).toBe('failed');
    expect(checkState(summarizeChecks([{ status: 'QUEUED' }]))).toBe('pending');
    expect(checkState(summarizeChecks([{ state: 'SUCCESS' }]))).toBe('passed');
    expect(checkState(prs[1]!.checks)).toBe('none');
  });

  it('parses run list and repo view', () => {
    const runs = parseGhRuns(fixture('gh-run-list.json'));
    expect(runs.map((r) => [r.id, r.status, r.conclusion, r.branch])).toEqual([
      [901, 'completed', 'failure', 'feat/login'],
      [902, 'in_progress', '', 'main'],
    ]);
    expect(parseGhRepo(fixture('gh-repo-view.json'))).toEqual({ repo: 'acme/app', url: 'https://github.com/acme/app', defaultBranch: 'trunk' });
  });

  it('repoCiState prefers the current PR checks, else the branch run', () => {
    const base = { branch: 'feat/login' } as RepoState;
    const runs = parseGhRuns(fixture('gh-run-list.json'));
    const prs = parseGhPrs(fixture('gh-pr-list.json'));
    const gh = (extra: object) => ({ ...base, remote: { provider: 'github', available: true, repo: 'a/b', url: '', defaultBranch: 'main', prs, runs, fetchedAt: 0, ...extra } }) as RepoState;
    expect(repoCiState(gh({ currentPr: prs[0] }))).toBe('failed');
    expect(repoCiState(gh({}))).toBe('failed'); // run 901 failure on feat/login
    expect(repoCiState({ ...gh({}), branch: 'main' })).toBe('pending');
    expect(repoCiState({ ...base, remote: { provider: 'local' } } as RepoState)).toBe('none');
  });

  it('maps gh failures to readable reasons', () => {
    expect(ghFailureReason({ code: 'ENOENT' })).toEqual({ code: 'gh.notInstalled' });
    expect(ghFailureReason({ code: 1, stderr: 'To get started with GitHub CLI, please run:  gh auth login' })).toEqual({ code: 'gh.notLoggedIn' });
    expect(ghFailureReason({ code: 1, stderr: 'API rate limit exceeded' })).toEqual({ code: 'gh.rateLimited' });
    expect(ghFailureReason({ code: 1, stderr: 'boom\nmore' })).toEqual({ code: 'gh.failed', params: { error: 'boom' } });
    expect(koText(ghFailureReason({ code: 'ENOENT' }))).toMatch(/설치/);
  });
});
