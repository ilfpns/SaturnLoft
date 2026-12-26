import { describe, expect, it } from 'vitest';
import type { RepoCommit, RepoState } from '@oma/shared';
import { commitShasFromOutput, detectGitActions, matchSessionWork, MATCH_AFTER_MS, prNumbersFromOutput, WorkAccumulator } from './sessionWork.ts';

const T0 = Date.parse('2026-12-27T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

const toolUse = (id: string, name: string, input: Record<string, unknown>, ts: number, extra: Record<string, unknown> = {}) => ({
  type: 'assistant',
  timestamp: iso(ts),
  message: { content: [{ type: 'tool_use', id, name, input }] },
  ...extra,
});
const toolResult = (id: string, text: string, ts: number, isError = false) => ({
  type: 'user',
  timestamp: iso(ts),
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...(isError ? { is_error: true } : {}) }] },
});

const commit = (sha: string, ts: number): RepoCommit => ({ sha, short: sha.slice(0, 7), subject: sha, author: 'a', ts, parents: [], claude: false });

const repo = (over: Partial<RepoState> = {}): Pick<RepoState, 'path' | 'changes' | 'commits' | 'remote'> => ({
  path: '/repo',
  changes: [],
  commits: [],
  remote: { provider: 'local' },
  ...over,
});

describe('detectGitActions', () => {
  it('finds commit / merge / pr create in Bash commands', () => {
    expect(detectGitActions('git commit -m "x"')).toEqual(['commit']);
    expect(detectGitActions('git add -A && git commit -m "$(cat <<EOF\nmsg\nEOF\n)"')).toEqual(['commit']);
    expect(detectGitActions('git -C /repo commit --amend --no-edit')).toEqual(['commit']);
    expect(detectGitActions('git -c user.name=x commit -m y')).toEqual(['commit']);
    expect(detectGitActions('git switch main && git merge --no-ff feat/x')).toEqual(['merge']);
    expect(detectGitActions('gh pr create --fill')).toEqual(['pr-create']);
    expect(detectGitActions('git commit -m a && git push && gh pr create -t t -b b')).toEqual(['commit', 'pr-create']);
  });

  it('ignores reads and non-committing forms', () => {
    expect(detectGitActions('git log --oneline')).toEqual([]);
    expect(detectGitActions('git status')).toEqual([]);
    expect(detectGitActions('git merge --abort')).toEqual([]);
    expect(detectGitActions('echo "commit"')).toEqual([]);
    expect(detectGitActions('gh pr list')).toEqual([]);
    expect(detectGitActions('git show HEAD:commit.txt')).toEqual([]);
  });

  it('ignores git words inside heredoc bodies and quoted text (task files, messages)', () => {
    expect(detectGitActions("cat > .herdr/tasks/git-3.md <<'EOF'\n# git-3\n1. git merge --no-ff feat/x\n2. git commit -m x\nEOF\nherdr agent prompt oma-git \"Read and do it\"")).toEqual([]);
    expect(detectGitActions('echo "run git commit later" && grep -n \'git merge\' PLAN.md')).toEqual([]);
    expect(detectGitActions("python3 - <<'EOF'\nos.system('git commit -m x')\nEOF")).toEqual([]);
  });

  it('still finds real commands after env assignments, in $( ), and with a heredoc message', () => {
    expect(detectGitActions('GIT_EDITOR=true git merge --continue')).toEqual([]);
    expect(detectGitActions('GIT_EDITOR=true git merge feat/x')).toEqual(['merge']);
    expect(detectGitActions('cd /r && git add a && git commit -q -m "$(printf \'v2: x\')"')).toEqual(['commit']);
    expect(detectGitActions("git commit -F - <<'EOF'\nfeat: x\n\nCo-Authored-By: Claude\nEOF")).toEqual(['commit']);
    expect(detectGitActions("git commit -m \"$(cat <<'EOF'\nmsg with git merge inside\nEOF\n)\"")).toEqual(['commit']);
    expect(detectGitActions('(cd sub; git commit -am wip)')).toEqual(['commit']);
  });
});

describe('output parsing', () => {
  it('reads commit shas and PR numbers from tool output', () => {
    expect(commitShasFromOutput('[main 1a2b3c4] feat: x\n 2 files changed')).toEqual(['1a2b3c4']);
    expect(commitShasFromOutput('[feat/x (root-commit) abcdef0] init')).toEqual(['abcdef0']);
    expect(commitShasFromOutput('[detached HEAD 9f8e7d6] wip')).toEqual(['9f8e7d6']);
    expect(commitShasFromOutput('nothing to commit, working tree clean')).toEqual([]);
    expect(prNumbersFromOutput('https://github.com/acme/app/pull/57\n')).toEqual([57]);
  });
});

describe('WorkAccumulator', () => {
  it('collects edit targets (count, last time) and git actions; same line twice counts once', () => {
    const acc = new WorkAccumulator();
    const lines = [
      toolUse('t1', 'Edit', { file_path: '/repo/src/a.ts' }, T0),
      toolUse('t2', 'Write', { file_path: '/repo/src/b.ts' }, T0 + 1000),
      toolUse('t3', 'MultiEdit', { file_path: '/repo/src/a.ts' }, T0 + 2000),
      toolUse('t4', 'NotebookEdit', { notebook_path: '/repo/nb.ipynb' }, T0 + 2500),
      toolUse('t5', 'Read', { file_path: '/repo/src/c.ts' }, T0 + 3000),
      toolUse('t6', 'Bash', { command: 'git commit -m x' }, T0 + 4000),
      toolResult('t6', '[main abc1234] x', T0 + 5000),
      toolUse('t7', 'Bash', { command: 'gh pr create --fill' }, T0 + 6000),
      toolResult('t7', 'https://github.com/acme/app/pull/9', T0 + 8000),
    ];
    for (const l of lines) acc.add(l);
    const rev = acc.rev;
    for (const l of lines) acc.add(l); // 전체 스캔 + 끝 재생
    expect(acc.rev).toBe(rev);
    const s = acc.snapshot();
    expect([...s.edits]).toEqual([
      ['/repo/src/a.ts', { count: 2, lastTs: T0 + 2000 }],
      ['/repo/src/b.ts', { count: 1, lastTs: T0 + 1000 }],
      ['/repo/nb.ipynb', { count: 1, lastTs: T0 + 2500 }],
    ]);
    expect(s.actions).toEqual([
      { kind: 'commit', toolUseId: 't6', ts: T0 + 4000, resultTs: T0 + 5000, shas: ['abc1234'] },
      { kind: 'pr-create', toolUseId: 't7', ts: T0 + 6000, resultTs: T0 + 8000, prs: [9] },
    ]);
  });

  it('skips sidechain lines in a main transcript when asked, and marks failed results', () => {
    const acc = new WorkAccumulator();
    acc.add(toolUse('s1', 'Edit', { file_path: '/repo/x.ts' }, T0, { isSidechain: true }), { skipSidechain: true });
    acc.add(toolUse('c1', 'Bash', { command: 'git commit -m x' }, T0));
    acc.add(toolResult('c1', 'pre-commit hook failed', T0 + 1000, true));
    const s = acc.snapshot();
    expect(s.edits.size).toBe(0);
    expect(s.actions[0]).toMatchObject({ failed: true });
  });
});

describe('matchSessionWork', () => {
  it('maps touched files into the repo (relative, newest first) and flags uncommitted ones', () => {
    const acc = new WorkAccumulator();
    acc.add(toolUse('1', 'Edit', { file_path: '/repo/src/a.ts' }, T0));
    acc.add(toolUse('2', 'Edit', { file_path: '/repo/src/b.ts' }, T0 + 10));
    acc.add(toolUse('3', 'Edit', { file_path: '/elsewhere/c.ts' }, T0 + 20));
    acc.add(toolUse('4', 'Write', { file_path: 'rel/d.ts' }, T0 + 30));
    acc.add(toolUse('5', 'Write', { file_path: '/repo/newdir/e.ts' }, T0 + 40));
    const w = matchSessionWork(
      acc.snapshot(),
      repo({
        changes: [
          { path: 'src/a.ts', group: 'unstaged', status: 'M' },
          { path: 'newdir/', group: 'untracked', status: '?' },
        ],
      }),
      '/repo/pkg',
    );
    expect(w.touchedFiles).toEqual([
      { path: 'newdir/e.ts', count: 1, lastTs: T0 + 40, uncommitted: true },
      { path: 'pkg/rel/d.ts', count: 1, lastTs: T0 + 30 },
      { path: 'src/b.ts', count: 1, lastTs: T0 + 10 },
      { path: 'src/a.ts', count: 1, lastTs: T0, uncommitted: true },
    ]);
  });

  it('links commits by sha from the output when present', () => {
    const acc = new WorkAccumulator();
    acc.add(toolUse('c', 'Bash', { command: 'git commit -m x' }, T0));
    acc.add(toolResult('c', '[main abc1234] x', T0 + 2000));
    const commits = [commit('abc1234ffff', T0 + 1000), commit('def5678aaaa', T0 + 1500)]; // 같은 시각의 다른 커밋은 제외
    expect(matchSessionWork(acc.snapshot(), repo({ commits })).commits).toEqual(['abc1234ffff']);
  });

  it('falls back to the time window: commits created between the command and its result', () => {
    const acc = new WorkAccumulator();
    acc.add(toolUse('m', 'Bash', { command: 'git merge --no-ff feat/x' }, T0));
    acc.add(toolResult('m', "Merge made by the 'ort' strategy.", T0 + 3000));
    const commits = [
      commit('late', T0 + 60_000), // 다른 세션의 나중 커밋
      commit('merge', T0 + 1000),
      commit('early', T0 - 60_000), // 명령 전 (fast-forward된 옛 커밋 등)
    ];
    expect(matchSessionWork(acc.snapshot(), repo({ commits })).commits).toEqual(['merge']);
  });

  it('without a result yet, looks ahead MATCH_AFTER_MS; failed commands link nothing', () => {
    const pending = new WorkAccumulator();
    pending.add(toolUse('p', 'Bash', { command: 'git commit -m x' }, T0));
    const commits = [commit('soon', T0 + 30_000), commit('toolate', T0 + MATCH_AFTER_MS + 10_000)];
    expect(matchSessionWork(pending.snapshot(), repo({ commits })).commits).toEqual(['soon']);

    const failed = new WorkAccumulator();
    failed.add(toolUse('f', 'Bash', { command: 'git commit -m x' }, T0));
    failed.add(toolResult('f', 'hook failed', T0 + 1000, true));
    expect(matchSessionWork(failed.snapshot(), repo({ commits })).commits).toEqual([]);
  });

  it('links PRs from the output URL, else by PR creation time on GitHub', () => {
    const withUrl = new WorkAccumulator();
    withUrl.add(toolUse('a', 'Bash', { command: 'gh pr create --fill' }, T0));
    withUrl.add(toolResult('a', 'https://github.com/acme/app/pull/12', T0 + 3000));
    expect(matchSessionWork(withUrl.snapshot(), repo()).prs).toEqual([12]);

    const noUrl = new WorkAccumulator();
    noUrl.add(toolUse('b', 'Bash', { command: 'gh pr create --fill' }, T0));
    const pr = (number: number, createdAt: number) => ({ number, title: '', url: '', branch: 'x', base: 'main', state: 'OPEN' as const, draft: false, review: '', checks: { total: 0, passed: 0, failed: 0, pending: 0 }, createdAt, updatedAt: createdAt });
    const remote = { provider: 'github' as const, available: true as const, repo: 'acme/app', url: '', defaultBranch: 'main', prs: [pr(13, T0 + 4000), pr(5, T0 - 86_400_000)], runs: [], fetchedAt: T0 };
    expect(matchSessionWork(noUrl.snapshot(), repo({ remote })).prs).toEqual([13]);
  });
});
