import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentState, Gate, RepoState, Task } from '@oma/shared';
import { DEFAULT_DASH_VIEW, isDashView, readPref, toggleColumn, writePref } from './prefs.ts';
import { recommendedAction } from './repoActions.ts';
import { advancedSummary, presetPreview, TEAM_PRESETS, WIZARD_STEPS } from './harness.ts';
import { boardColumn, buildBoard, columnCount, taskTimeline } from './views/taskBoard.ts';
import { dashFilterCounts, dashGroup, matchesDashFilter } from './views/dashModel.ts';
import { setLang } from './i18n/index.ts';

const task = (over: Partial<Task> = {}): Task => ({ id: 't1', title: 'T', deps: [], status: 'queued', office: 'o1', ...over });

describe('dashboard view prefs', () => {
  it('defaults: everything extra off', () => {
    expect(DEFAULT_DASH_VIEW).toEqual({ kpis: false, lanes: false, columns: [] });
    expect(readPref('oma.test.none', DEFAULT_DASH_VIEW, isDashView)).toEqual(DEFAULT_DASH_VIEW);
  });
  it('validates stored values and keeps column order', () => {
    expect(isDashView({ kpis: true, lanes: false, columns: ['cost'] })).toBe(true);
    expect(isDashView({ kpis: true, lanes: false, columns: ['cpu'] })).toBe(false);
    expect(isDashView(null)).toBe(false);
    const v = toggleColumn(toggleColumn(DEFAULT_DASH_VIEW, 'repo'), 'model');
    expect(v.columns).toEqual(['model', 'repo']);
    expect(toggleColumn(v, 'repo').columns).toEqual(['model']);
  });
  afterEach(() => vi.unstubAllGlobals());
  it('round-trips through storage (falls back when broken)', () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    writePref('oma.test.dash', { kpis: true, lanes: true, columns: ['tokens'] });
    expect(readPref('oma.test.dash', DEFAULT_DASH_VIEW, isDashView)).toEqual({ kpis: true, lanes: true, columns: ['tokens'] });
    localStorage.setItem('oma.test.dash', '{oops');
    expect(readPref('oma.test.dash', DEFAULT_DASH_VIEW, isDashView)).toEqual(DEFAULT_DASH_VIEW);
  });
});

describe('dashboard filter groups', () => {
  const a = (status: AgentState['status']) => ({ status }) as AgentState;
  it('waiting/error = attention, thinking/tool/writing = working, rest = resting', () => {
    expect(['waiting-user', 'error', 'tool', 'thinking', 'writing', 'idle', 'offline', 'done'].map((s) => dashGroup(a(s as AgentState['status'])))).toEqual([
      'attention', 'attention', 'working', 'working', 'working', 'resting', 'resting', 'resting',
    ]);
    const list = [a('waiting-user'), a('tool'), a('idle'), a('idle')];
    expect(dashFilterCounts(list)).toEqual({ all: 4, attention: 1, working: 1, resting: 2 });
    // offline is not counted (same rule as the header count, qa-18 C6)
    expect(dashFilterCounts([...list, a('offline')])).toEqual({ all: 4, attention: 1, working: 1, resting: 2 });
    expect(list.filter((x) => matchesDashFilter(x, 'resting'))).toHaveLength(2);
    expect(list.filter((x) => matchesDashFilter(x, 'all'))).toHaveLength(4);
  });
});

describe('task board columns', () => {
  it('maps status/attention to columns', () => {
    expect(boardColumn(task({ status: 'pending' }))).toBe('todo');
    expect(boardColumn(task({ status: 'queued', attention: 'agent-busy' }))).toBe('todo');
    expect(boardColumn(task({ status: 'running' }))).toBe('doing');
    expect(boardColumn(task({ status: 'failed', attention: 'gate-failed' }))).toBe('doing');
    expect(boardColumn(task({ status: 'running', attention: 'approval-waiting' }))).toBe('approval');
    expect(boardColumn(task({ status: 'failed', attention: 'needs-human' }))).toBe('approval');
    expect(boardColumn(task({ status: 'done' }))).toBe('done');
    expect(boardColumn(task({ status: 'skipped' }))).toBe('done');
  });
  it('puts pending gates in the approval column; failed first in doing', () => {
    const gate = (id: string, status: Gate['status']): Gate => ({ id, office: 'o1', kind: 'merge-main', taskIds: [], summary: '', status, createdAt: 1 });
    const b = buildBoard(
      [task({ id: 'a', status: 'running', startedAt: 5 }), task({ id: 'b', status: 'failed', startedAt: 1 }), task({ id: 'c', status: 'done' })],
      [gate('g1', 'pending'), gate('g2', 'approved')],
    );
    expect(b.columns.doing.map((t) => t.id)).toEqual(['b', 'a']);
    expect(b.gates.map((g) => g.id)).toEqual(['g1']);
    expect(columnCount(b, 'approval')).toBe(1);
    expect(columnCount(b, 'done')).toBe(1);
  });
});

describe('task timeline', () => {
  const states = (t: Task) => taskTimeline(t).map((s) => `${s.id}:${s.state}`);
  it('plain task: assigned → work', () => {
    expect(states(task({ status: 'queued' }))).toEqual(['assigned:current', 'work:todo']);
    expect(states(task({ status: 'running', startedAt: 10 }))).toEqual(['assigned:done', 'work:current']);
    expect(states(task({ status: 'done', startedAt: 10, endedAt: 20 }))).toEqual(['assigned:done', 'work:done']);
    expect(taskTimeline(task({ status: 'done', startedAt: 10, endedAt: 20 })).map((s) => s.ts)).toEqual([10, 20]);
  });
  it('write task follows the phase and marks the failing step', () => {
    const w = { branch: 'oma/t1' };
    expect(states(task({ ...w, status: 'running', phase: 'review' }))).toEqual(['assigned:done', 'work:done', 'test:done', 'review:current', 'merge:todo']);
    expect(states(task({ ...w, status: 'failed', test: { ok: false, command: 'x', code: 1, tail: '', ms: 1 }, endedAt: 30 }))).toEqual([
      'assigned:done', 'work:done', 'test:failed', 'review:todo', 'merge:todo',
    ]);
    expect(taskTimeline(task({ ...w, status: 'failed', attention: 'gate-failed', endedAt: 30 }))[2]).toEqual({ id: 'test', state: 'failed', ts: 30 });
    expect(states(task({ ...w, status: 'failed', attention: 'merge-conflict' }))[4]).toBe('merge:failed');
    const passed = { test: { ok: true, command: 'x', code: 0, tail: '', ms: 1 }, review: { blocking: 0, taskId: 'r1' } };
    expect(states(task({ ...w, ...passed, status: 'done', mergedAs: 'abc' }))).toEqual(['assigned:done', 'work:done', 'test:done', 'review:done', 'merge:done']);
    expect(states(task({ ...w, ...passed, status: 'done' }))[4]).toBe('merge:todo');
    // qa-23 C1: a finished task shows only the steps it went through (no test command, no review role → no "Review — done")
    expect(states(task({ ...w, status: 'done', mergedAs: 'abc' }))).toEqual(['assigned:done', 'work:done', 'merge:done']);
  });
  it('a task that changed nothing: merge is skipped, not "not yet" (qa-25 C1)', () => {
    const w = { branch: 'oma/t1' };
    const none = task({ ...w, status: 'done', startedAt: 10, endedAt: 20, reasonMsg: { code: 'task.noChanges', params: { branch: 'oma/t1', integration: 'oma/integration' } } });
    expect(states(none)).toEqual(['assigned:done', 'work:done', 'merge:skipped']);
    expect(taskTimeline(none)[1]).toEqual({ id: 'work', state: 'done', ts: 20 });
    expect(states(task({ ...w, status: 'running', reasonMsg: { code: 'task.noChanges' } })).pop()).toBe('merge:todo');
  });
});

describe('git board recommended action', () => {
  const repo = (over: Partial<RepoState> = {}): RepoState => ({
    officeId: 'o1', name: 'r', path: '/r', ok: true, branch: 'main', detached: false, changes: [], stashCount: 0, branches: [], worktrees: [], commits: [],
    remote: { provider: 'local', url: '/tmp/remote.git' }, updatedAt: 0, ...over,
  });
  it('changes → commit, behind or diverged → pull (never fetch/push loops, qa-8 P2-3), ahead → push, clean → none', () => {
    expect(recommendedAction(repo({ changes: [{ path: 'a', status: 'M', group: 'unstaged' }], ahead: 2 }))).toBe('commit');
    expect(recommendedAction(repo({ ahead: 2, behind: 1 }))).toBe('pull');
    expect(recommendedAction(repo({ behind: 1 }))).toBe('pull');
    expect(recommendedAction(repo({ ahead: 2 }))).toBe('push');
    expect(recommendedAction(repo())).toBeNull();
    expect(recommendedAction(repo({ ahead: 2, detached: true }))).toBeNull();
    expect(recommendedAction(repo({ behind: 1, remote: { provider: 'local' } }))).toBeNull();
  });
});

describe('harness 3-step wizard', () => {
  it('three steps, recommended preset first; presets map to role sets', () => {
    setLang('en', false);
    expect(WIZARD_STEPS).toHaveLength(3);
    expect(TEAM_PRESETS.map((p) => [p.id, p.size])).toEqual([['small', 2], ['preset', 3], ['empty', 0]]); // plan-16 Q1: solo developer recommended
    const lang = { user: 'en', worker: 'en' };
    expect(presetPreview(lang).map((r) => r.name)).toEqual(['master', 'dev', 'git']);
    expect(presetPreview(lang, 'small').map((r) => r.name)).toEqual(['master', 'dev']);
    expect(presetPreview(lang, 'empty')).toEqual([]);
  });
  it('advanced summary shows the current values', () => {
    setLang('en', false);
    expect(advancedSummary({ lang: { user: 'en', worker: 'en' }, prefix: 'my-app', testCommand: 'npm test', budget: null })).toBe('Language (English) · Name (my-app) · Test (npm test) · Daily budget (none)');
    setLang('ko', false);
    expect(advancedSummary({ lang: { user: 'ko', worker: 'en' }, prefix: 'my-app', testCommand: '', budget: 5 })).toBe('언어(한국어) · 이름(my-app) · 테스트(없음) · 하루 예산 ($5)');
    setLang('en', false);
  });
});

describe('gh missing hint (qa-7 P2-4)', () => {
  it('recognises the server ENOENT reason and shows install text in the UI language', async () => {
    const { ghMissing, ghReasonText } = await import('./repo.ts');
    const reason = 'gh CLI가 설치되어 있지 않습니다';
    expect(ghMissing(reason)).toBe(true);
    expect(ghMissing('gh에 로그인되어 있지 않습니다 (gh auth login)')).toBe(false);
    expect(ghMissing(undefined)).toBe(false);
    setLang('en', false);
    expect(ghReasonText(reason)).toBe("The GitHub CLI (gh) isn't installed");
    expect(ghReasonText('rate limit')).toBe('rate limit');
  });
});

describe('render: board, attention strip, menu', () => {
  it('board shows 4 columns with counts and gate approve/review buttons', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { TaskBoard } = await import('./views/TaskBoard.tsx');
    setLang('en', false);
    const gate: Gate = { id: 'g', office: 'o1', kind: 'merge-main', taskIds: [], summary: '', status: 'pending', createdAt: 1 };
    const html = renderToStaticMarkup(
      createElement(TaskBoard, { tasks: [task({ id: 'a', status: 'queued' }), task({ id: 'b', status: 'failed', branch: 'oma/b', attention: 'gate-failed' })], gates: [gate], agents: {}, onApprove: () => undefined, onReview: () => undefined }),
    );
    expect(html.match(/class="tb-col /g)).toHaveLength(4);
    // counts carry a unit (brief-27: "3 tasks", no bare numbers)
    expect(html).toContain('queued<span class="tb-count">1 task</span>');
    expect(html).toContain('working<span class="tb-count">1 task</span>');
    expect(html).toContain('approval<span class="tb-count">1 task</span>');
    expect(html).toContain('Add to your project?');
    expect(html).toContain('Check (tests) failed');
    expect(html.match(/btn sm primary/g)).toHaveLength(1);
  });
  it('attention strip renders nothing when there is nothing to check', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { AttentionStrip } = await import('./views/dashboard/AttentionStrip.tsx');
    expect(renderToStaticMarkup(createElement(AttentionStrip, { items: [], now: 0, onOpen: () => undefined }))).toBe('');
  });
  it('menu button is collapsed by default and labelled', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { MenuButton } = await import('./components/Menu.tsx');
    const html = renderToStaticMarkup(createElement(MenuButton, { ariaLabel: 'More Git actions', label: '···', items: [{ id: 'f', label: 'Fetch', onSelect: () => undefined }] }));
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="More Git actions"');
    expect(html).not.toContain('role="menu"');
  });
});
