import { describe, expect, it } from 'vitest';
import { CLAUDE_TRAILER, isProtectedBranch, SRV_KO, type GitActionKind, type GithubPr, type RepoRemote, type RepoState } from '@oma/shared';
import { availability, CONFIRM_QUESTION, CONFIRM_UNDO, delegateText, isDirty, prDefaults, withTrailer } from './repoActions.ts';
import { setLang } from './i18n/index.ts';
import { ko } from './i18n/ko.ts';

const repo = (over: Partial<RepoState> = {}): RepoState => ({
  officeId: 'o1',
  name: 'r',
  path: '/r',
  ok: true,
  branch: 'feat/x',
  head: 'abcdef0123',
  detached: false,
  changes: [],
  stashCount: 0,
  branches: [],
  worktrees: [],
  commits: [],
  remote: { provider: 'local', url: '/tmp/remote.git' },
  defaultBranch: 'main',
  updatedAt: 0,
  ...over,
});

const github = (over: Partial<Extract<RepoRemote, { available: true }>> = {}): RepoRemote => ({
  provider: 'github',
  available: true,
  repo: 'me/r',
  url: 'https://github.com/me/r',
  defaultBranch: 'main',
  prs: [],
  runs: [],
  fetchedAt: 0,
  ...over,
});

describe('action availability (disabled reasons)', () => {
  it('commit needs staged files; push needs commits ahead', () => {
    const clean = availability(repo({ upstream: 'origin/feat/x', ahead: 0 }), null, null);
    expect(clean.commit).toEqual({ ok: false, reason: '변경된 파일이 없어요' });
    expect(clean.push.ok).toBe(false);
    expect(clean.push.reason).toContain('올릴 commit이 없어요');

    const unstaged = availability(repo({ changes: [{ path: 'a', group: 'unstaged', status: 'M' }] }), null, null);
    expect(unstaged.commit.reason).toContain('stage한 파일이 없어요');

    const ready = availability(repo({ changes: [{ path: 'a', group: 'staged', status: 'M' }], upstream: 'origin/feat/x', ahead: 2 }), null, null);
    expect(ready.commit.ok).toBe(true);
    expect(ready.push.ok).toBe(true);
    // upstream이 없으면 새로 push (-u)
    expect(availability(repo(), null, null).push.ok).toBe(true);
    // 갈라짐 (앞서고 뒤처짐): push는 거절되니 먼저 받아 합치기 (qa-8 P2-3)
    const diverged = availability(repo({ upstream: 'origin/feat/x', ahead: 1, behind: 1 }), null, null);
    expect(diverged.push).toEqual({ ok: false, reason: expect.stringContaining('git pull --rebase') });
    expect(availability(repo({ detached: true }), null, null).push.ok).toBe(false);
    expect(availability(repo({ remote: { provider: 'local' } }), null, null).fetch.reason).toContain('원격');
  });

  it('PR: GitHub only, not from the default branch, pushed first, no open PR', () => {
    expect(availability(repo(), null, null).pr.reason).toContain('GitHub');
    expect(availability(repo({ remote: github(), branch: 'main' }), null, null).pr.reason).toContain('기본 branch');
    expect(availability(repo({ remote: github() }), null, null).pr.reason).toContain('먼저 push해 주세요');
    expect(availability(repo({ remote: github(), upstream: 'origin/feat/x', ahead: 1 }), null, null).pr.reason).toContain('먼저 push해 주세요');
    const pr = { number: 3, state: 'OPEN' } as GithubPr;
    expect(availability(repo({ remote: github({ currentPr: pr }), upstream: 'origin/feat/x', ahead: 0 }), null, null).pr.reason).toContain('#3');
    expect(availability(repo({ remote: github(), upstream: 'origin/feat/x', ahead: 0 }), null, null).pr.ok).toBe(true);
  });

  it('delegate needs a git agent; everything is disabled while running', () => {
    expect(availability(repo(), null, null).delegate.ok).toBe(false);
    expect(availability(repo(), { log: [], autoFetch: false, gitAgent: { id: 'a', name: 'oma-git', status: 'idle' } }, null).delegate.ok).toBe(true);
    const busy = availability(repo(), null, 'push');
    expect(Object.values(busy).every((a) => !a.ok && a.reason === '실행 중: push')).toBe(true);
  });

  it('isDirty ignores untracked files; protected branches', () => {
    expect(isDirty(repo({ changes: [{ path: 'n', group: 'untracked', status: '?' }] }))).toBe(false);
    expect(isDirty(repo({ changes: [{ path: 'n', group: 'unstaged', status: 'M' }] }))).toBe(true);
    expect(isProtectedBranch('main', 'develop')).toBe(true);
    expect(isProtectedBranch('develop', 'develop')).toBe(true);
    expect(isProtectedBranch('feat/x', 'main')).toBe(false);
  });
});

describe('message helpers', () => {
  it('withTrailer adds/removes the Co-Authored-By line once', () => {
    const on = withTrailer('feat: x\n\nbody\n', true);
    expect(on).toBe(`feat: x\n\nbody\n\n${CLAUDE_TRAILER}\n`);
    expect(withTrailer(on, true)).toBe(on);
    expect(withTrailer(on, false)).toBe('feat: x\n\nbody\n');
    expect(withTrailer('', true)).toBe('');
  });

  it('prDefaults uses the branch commits; delegateText mentions the repo', () => {
    const r = repo({
      branches: [{ name: 'feat/x', sha: 'a', ts: 0, current: true, aheadMain: 2 }],
      commits: [
        { sha: '2', short: '2', subject: 'feat: second', author: 'a', ts: 0, parents: [], claude: false },
        { sha: '1', short: '1', subject: 'feat: first', author: 'a', ts: 0, parents: [], claude: false },
        { sha: '0', short: '0', subject: 'init', author: 'a', ts: 0, parents: [], claude: false },
      ],
    });
    expect(prDefaults(r)).toEqual({ title: 'feat: second', body: '- feat: second\n- feat: first', base: 'main' });
    expect(delegateText('push', r)).toContain('/r');
    expect(delegateText('push', r)).toContain('force push는 하지 말아 주세요');
  });
});

describe('git confirm copy (qa-8 P2-4, brief-10 §3-17)', () => {
  const kinds: GitActionKind[] = ['fetch', 'switch', 'branch', 'stage', 'unstage', 'commit', 'push', 'pr', 'delegate'];
  it('every confirm title is a question and has an undo note, in both languages', () => {
    for (const lang of ['en', 'ko'] as const) {
      setLang(lang, false);
      for (const k of kinds) {
        expect(CONFIRM_QUESTION[k], `${lang} ${k}`).toMatch(/\?$/);
        expect(CONFIRM_UNDO[k].length, `${lang} ${k}`).toBeGreaterThan(0);
      }
    }
    setLang('ko', false);
    expect(CONFIRM_QUESTION.push).toBe('원격에 올릴까요?');
  });

  it('KO git copy uses the polite 해요 tone and avoids the 로/으로 particle after a branch name', () => {
    const git = [
      ...Object.entries(ko).filter(([k]) => /^(ra|act|rp)\./.test(k)),
      ...Object.entries(SRV_KO).filter(([k]) => k.startsWith('git.')),
    ];
    for (const [k, v] of git) {
      expect(v, k).not.toMatch(/(합니다|습니다|입니다|됩니다|냅니다|뺍니다|듭니다)/);
      expect(v, k).not.toMatch(/\{branch\}로/);
    }
  });
});
