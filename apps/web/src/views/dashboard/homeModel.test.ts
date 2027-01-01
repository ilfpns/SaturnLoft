import { describe, expect, it } from 'vitest';
import type { AgentState, Gate, Task } from '@oma/shared';
import { cellsOf, homeModel } from './homeModel.ts';
import { t } from '../../i18n/index.ts';
import type { OfficeSummary } from '../../offices.ts';

const office = { id: 'o1', name: 'acme', path: '/x' };
const NOW = new Date(2026, 11, 29, 10, 0, 0).getTime();
const mk = (id: string, status: AgentState['status'], extra: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'claude-code', status, lastTs: NOW, tokens: { in: 0, out: 0 }, log: [], office, ...extra });
const sum: OfficeSummary = { ...office, agentIds: [], total: 4, working: 2, waiting: 1, errors: 0, mainId: 'lead' };

describe('dashboard v3 model', () => {
  it('now rows: working → waiting → stuck → lead splitting → resting; waiting items; answered today; done today vs yesterday', () => {
    const agents = Object.fromEntries(
      [
        mk('rest', 'idle', { log: [{ agentId: 'rest', source: 'claude-code', kind: 'waiting-user', detail: 'Allow Bash: pnpm add dayjs?', ts: NOW - 3_600_000 }] }),
        mk('lead', 'thinking'),
        mk('w', 'waiting-user', { detail: 'Allow Bash: x?' }),
        mk('busy', 'tool', { log: [{ agentId: 'busy', source: 'claude-code', kind: 'tool', ts: NOW - 60_000 }] }),
        mk('e', 'error'),
      ].map((a) => [a.id, a]),
    );
    const tasks: Task[] = [
      { id: 'a', title: 'A', deps: [], status: 'done', office: 'o1', endedAt: NOW - 1000, assignee: 'busy' },
      { id: 'b', title: 'B', deps: [], status: 'done', office: 'o1', endedAt: NOW - 86_400_000 - 1000 },
      { id: 'c', title: 'C', deps: [], status: 'done', office: 'o1', endedAt: NOW - 2000 },
    ];
    const m = homeModel({ agents, tasks, runtimes: { o1: { officeId: 'o1', state: 'running', prefix: 'x', planner: 'noop', gatesPending: 1 } }, offices: [sum], now: NOW });
    expect(m.now.rows.map((r) => r.id)).toEqual(['busy', 'w', 'e', 'lead', 'rest']);
    expect(m.now).toMatchObject({ working: 2, total: 5, waiting: 1 });
    expect(m.waiting.questions.map((q) => q.text)).toEqual(['Allow Bash: x?']);
    expect(m.waiting.approvals).toEqual([{ officeId: 'o1', name: 'acme', n: 1 }]);
    expect(m.waiting.did).toEqual([{ ts: NOW - 3_600_000, kind: 'accept', text: 'rest: Bash: pnpm add dayjs?' }]);
    expect(m.waiting.gates).toEqual([]);
    expect(m.done).toMatchObject({ today: 2, yesterday: 1 });
    expect(m.done.recent[0]).toMatchObject({ title: 'A', who: 'busy' });
    expect(m.tokens.peak).toBe(9);
    expect(m.projects[0]).toMatchObject({ id: 'o1', total: 4 });
  });
  it('middle row (brief-30 §17): per-agent cost, period totals from usage.daily, 7-day task bars, tokens split', () => {
    const day = (ts: number) => { const d = new Date(ts); const p = (x: number) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
    const Y = NOW - 86_400_000;
    const u = (today: number, yest: number, cacheRead = 0) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 1, costUsd: today + yest, daily: { [day(NOW)]: { input: 100, output: 50, cacheRead, cacheWrite5m: 0, cacheWrite1h: 0, costUsd: today }, [day(Y)]: { input: 300, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, costUsd: yest } } });
    const agents = { a: mk('a', 'tool', { usage: u(2, 1, 50) }), b: mk('b', 'idle', { usage: u(0.5, 0), source: 'codex' }) };
    const tasks: Task[] = [
      { id: 't1', title: 'T1', deps: [], status: 'done', office: 'o1', endedAt: NOW - 1000 },
      { id: 't2', title: 'T2', deps: [], status: 'done', office: 'o1', endedAt: Y },
      { id: 't3', title: 'T3', deps: [], status: 'done', office: 'o1', endedAt: NOW - 3 * 86_400_000 },
    ];
    const m = homeModel({ agents, tasks, runtimes: { o1: { officeId: 'o1', state: 'running', prefix: 'x', planner: 'noop' } }, offices: [sum], now: NOW });
    // §34-1: money only for API-key agents — these are subscription CLIs
    expect(m.cost).toMatchObject({ apiKeys: 0, agents: [] });
    expect(m.cost.yesterday).toBeUndefined();
    const api = homeModel({ agents: { k: mk('k', 'tool', { source: 'api', usage: u(2, 1) }), a: agents.a }, tasks: [], runtimes: {}, offices: [sum], now: NOW });
    expect(api.cost).toMatchObject({ apiKeys: 1, agents: [{ name: 'k', usd: 2 }], yesterday: 1 });
    expect(m.cost.month).toBeUndefined(); // Dec 29: the month started before the 14-day usage window → "—"
    expect(m.done.days!.map((d) => d.n)).toEqual([1, 1, undefined, undefined, undefined, undefined, undefined]); // Mon..Sun, today = Tue
    expect(m.done.days!.map((d) => d.today)).toEqual([false, true, false, false, false, false, false]);
    expect(m.done.week).toBe(2); // Tue Dec 29: the week started Mon Dec 28 (today + yesterday)
    expect(m.tokens).toMatchObject({ input: 250, output: 100, yesterday: 600, tools: [{ name: 'Claude Code', n: 200 }, { name: 'Codex', n: 150 }] });
    expect(m.tokens.cache).toBeCloseTo(50 / 250);
  });
  it('Today Did + pending gate details (brief-30 §16)', () => {
    const gate = (id: string, status: Gate['status'], extra: Partial<Gate> = {}): Gate => ({ id, office: 'o1', kind: 'merge-main', taskIds: [], summary: id, status, createdAt: NOW - 120_000, ...extra });
    const agents = { q: mk('q', 'tool', { log: [{ agentId: 'q', source: 'claude-code', kind: 'waiting-user', detail: 'Use a coupon once?', ts: NOW - 60_000 }] }) };
    const gates = { o1: [gate('g1', 'pending'), gate('g2', 'approved', { decidedAt: NOW - 1000, detail: { from: 'oma/integration', to: 'main', commits: [], files: [], tests: [], reviews: [] } }), gate('g3', 'rejected', { decidedAt: NOW - 86_400_000 })] };
    const m = homeModel({ agents, tasks: [], runtimes: {}, offices: [sum], now: NOW, gates });
    expect(m.waiting.gates.map((x) => x.gate.id)).toEqual(['g1']);
    expect(m.waiting.did).toEqual([
      { ts: NOW - 1000, kind: 'merge', text: t('gate.routeMerge') }, // qa-42 N4: plain words, not 'oma/integration → main',
      { ts: NOW - 60_000, kind: 'reply', text: 'q: Use a coupon once?' },
    ]);
  });
  it('done today: commits for projects without a harness, compared only when git knows yesterday (§3-7a)', () => {
    const o2 = { id: 'o2', name: 'site', path: '/s' };
    const dev = mk('dev', 'tool', { office: o2, work: { touchedFiles: [], commits: ['c1', 'c0'], prs: [] } });
    const sum2: OfficeSummary = { ...o2, agentIds: ['dev'], total: 1, working: 1, waiting: 0, errors: 0 };
    const repo = { commits: [{ sha: 'c1', short: 'c1', subject: 'Fix header\n\nbody', author: 't', ts: NOW - 60_000, parents: [], claude: true }, { sha: 'c0', short: 'c0', subject: 'Old', author: 't', ts: NOW - 86_400_000, parents: [], claude: true }] } as never;
    const base = { agents: { dev }, tasks: [], runtimes: {}, offices: [sum2], now: NOW, repos: { o2: repo } };
    // git hasn't answered: list the agents' commits, no comparison
    const a = homeModel(base);
    expect(a.done).toEqual({ kind: 'commits', today: 1, recent: [{ ts: NOW - 60_000, title: 'Fix header', who: 'dev', kind: 'commit' }] });
    // git answered: counts from git for both days
    const b = homeModel({ ...base, commitCounts: { o2: { today: 3, yesterday: 1 } } });
    expect(b.done).toMatchObject({ kind: 'commits', today: 3, yesterday: 1 });
    // git could not tell yesterday: no comparison
    expect(homeModel({ ...base, commitCounts: { o2: { today: 3 } } }).done.yesterday).toBeUndefined();
    // mixed: harness tasks + commits, newest first
    const lead = mk('lead', 'idle');
    const m = homeModel({ ...base, agents: { dev, lead }, offices: [sum, sum2], runtimes: { o1: { officeId: 'o1', state: 'running', prefix: 'x', planner: 'noop' } }, tasks: [{ id: 't', title: 'Task T', deps: [], status: 'done', office: 'o1', endedAt: NOW - 1000 }], commitCounts: { o2: { today: 2, yesterday: 0 } } });
    expect(m.done.kind).toBe('mixed');
    expect(m.done.today).toBe(3);
    expect(m.done.yesterday).toBe(0);
    expect(m.done.recent.map((x) => x.kind)).toEqual(['task', 'commit']);
  });
  it('cells clamp', () => {
    expect(cellsOf(0.42, 30)).toBe(13);
    expect(cellsOf(2, 30)).toBe(30);
    expect(cellsOf(undefined, 10)).toBe(0);
  });
});
