import { describe, expect, it } from 'vitest';
import type { AgentState, RepoCommit, RepoState } from '@oma/shared';
import { boardBranch, changedCount, commitAuthors, commitGraph, foldDiff, groupChanges, parseDiff, repoSummary, touchedBy, workSummary } from './repo.ts';
import { reduceMessage, type Data } from './store.ts';

const repo = (over: Partial<RepoState> = {}): RepoState => ({
  officeId: 'o1',
  name: 'r',
  path: '/r',
  ok: true,
  branch: 'main',
  head: 'abcdef0123',
  detached: false,
  changes: [],
  stashCount: 0,
  branches: [],
  worktrees: [],
  commits: [],
  remote: { provider: 'local' },
  updatedAt: 0,
  ...over,
});

describe('repo summary', () => {
  it('counts a file staged and unstaged once; detached shows the short sha', () => {
    const r = repo({
      changes: [
        { path: 'a', group: 'staged', status: 'M' },
        { path: 'a', group: 'unstaged', status: 'M' },
        { path: 'b', group: 'untracked', status: '?' },
      ],
      ahead: 2,
    });
    expect(changedCount(r)).toBe(2);
    expect(repoSummary(r)).toEqual({ branch: 'main', changes: 2, ci: 'none', ahead: 2, behind: 0 });
    expect(repoSummary(repo({ branch: undefined, detached: true }))!.branch).toBe('@abcdef0');
    expect(repoSummary(repo({ ok: false }))).toBeUndefined();
    expect(groupChanges(r.changes).map((g) => [g.group, g.items.length])).toEqual([
      ['staged', 1],
      ['unstaged', 1],
      ['untracked', 1],
    ]);
  });

  it('fits branch names to the pixel board', () => {
    expect(boardBranch('feat/login-ui', 8)).toBe('FEAT/LO~');
    expect(boardBranch('main', 8)).toBe('MAIN');
    expect(boardBranch('기능', 8)).toBe('??');
  });
});

describe('agent work on files and commits', () => {
  const agent = (id: string, files: [string, number][], commits: string[] = []): AgentState =>
    ({ id, name: id, source: 'claude-code', status: 'idle', lastTs: 0, tokens: { in: 0, out: 0 }, log: [], work: { touchedFiles: files.map(([path, lastTs]) => ({ path, count: 1, lastTs })), commits, prs: [] } }) as AgentState;

  it('maps paths to the agents that touched them, most recent first', () => {
    const map = touchedBy([agent('a', [['x.ts', 10]]), agent('b', [['x.ts', 20], ['y.ts', 5]])]);
    expect(map.get('x.ts')).toEqual(['b', 'a']);
    expect(map.get('y.ts')).toEqual(['b']);
    expect(commitAuthors([agent('a', [], ['s1']), agent('b', [], ['s1', 's2'])]).get('s1')).toEqual(['a', 'b']);
    expect(workSummary({ touchedFiles: [{ path: 'a', count: 1, lastTs: 0, uncommitted: true }, { path: 'b', count: 1, lastTs: 0 }], commits: ['x'], prs: [1] })).toEqual({ touched: 2, uncommitted: 1, commits: 1, prs: 1 });
  });
});

describe('parseDiff / foldDiff', () => {
  const text = ['diff --git a/f b/f', 'index 1..2 100644', '--- a/f', '+++ b/f', '@@ -1,3 +1,4 @@', ' one', '-two', '+TWO', '+three', ' four', '\\ No newline at end of file', ''].join('\n');

  it('numbers old/new lines and classifies them', () => {
    const lines = parseDiff(text);
    expect(lines.map((l) => [l.kind, l.oldNo ?? null, l.newNo ?? null, l.text])).toEqual([
      ['meta', null, null, 'diff --git a/f b/f'],
      ['meta', null, null, 'index 1..2 100644'],
      ['meta', null, null, '--- a/f'],
      ['meta', null, null, '+++ b/f'],
      ['hunk', null, null, '@@ -1,3 +1,4 @@'],
      ['ctx', 1, 1, 'one'],
      ['del', 2, null, 'two'],
      ['add', null, 2, 'TWO'],
      ['add', null, 3, 'three'],
      ['ctx', 3, 4, 'four'],
      ['meta', null, null, '\\ No newline at end of file'],
    ]);
  });

  it('folds long unchanged runs away from changes', () => {
    const body = ['@@ -1,30 +1,30 @@', ...Array.from({ length: 20 }, (_, i) => ` c${i}`), '-old', '+new', ...Array.from({ length: 10 }, (_, i) => ` d${i}`)].join('\n');
    const blocks = foldDiff(parseDiff(body));
    expect(blocks.map((b) => [b.kind, b.lines.length])).toEqual([
      ['lines', 1], // hunk 머리
      ['fold', 17],
      ['lines', 3 + 2 + 10], // 뒤쪽 7줄은 minFold(8)보다 짧아 펼친 채로
    ]);
    // 짧은 구간은 접지 않는다
    expect(foldDiff(parseDiff(text)).every((b) => b.kind === 'lines')).toBe(true);
  });
});

describe('commitGraph', () => {
  const c = (sha: string, parents: string[]): RepoCommit => ({ sha, short: sha, subject: sha, author: 'a', ts: 0, parents, claude: false });
  it('keeps a linear history in lane 0 and opens a lane for a merged branch', () => {
    const rows = commitGraph([c('m', ['a', 'f']), c('f', ['a']), c('a', ['z']), c('z', [])]);
    expect(rows.map((r) => [r.sha, r.lane, r.mergeFrom ?? null])).toEqual([
      ['m', 0, 1],
      ['f', 1, null],
      ['a', 0, null],
      ['z', 0, null],
    ]);
    expect(rows[0]!.lanes).toEqual([0, 1]);
    expect(rows[2]!.lanes).toEqual([0]);
  });
});

describe('store: repo messages', () => {
  const empty: Data = { agents: {}, tasks: [], events: [], firstSeen: [], repos: {}, runtimes: {}, gates: {}, conflicts: {}, projects: [], inbox: {} };
  it('snapshot fills repos, repo message replaces one office', () => {
    const d = { ...empty, ...reduceMessage(empty, { type: 'snapshot', agents: [], tasks: [], repos: [repo()] }) };
    expect(Object.keys(d.repos)).toEqual(['o1']);
    const next = { ...d, ...reduceMessage(d, { type: 'repo', officeId: 'o1', repo: repo({ branch: 'dev' }) }) };
    expect(next.repos.o1!.branch).toBe('dev');
    // repos가 없는 옛 서버 스냅샷은 기존 값을 지우지 않는다
    expect(reduceMessage(next, { type: 'snapshot', agents: [], tasks: [] }).repos).toBeUndefined();
  });
});
