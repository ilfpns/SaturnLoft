import { describe, expect, it } from 'vitest';
import type { AgentState } from '@oma/shared';
import { alertsFor, contextRatio, formatDuration, formatUsd, gaugeLevel, pickMainAgent, teamRows, teamTotals } from './control.ts';

const A = (id: string, extra: Partial<AgentState> = {}): AgentState => ({
  id,
  name: id,
  source: 'claude-code',
  status: 'idle',
  lastTs: 0,
  tokens: { in: 0, out: 0 },
  log: [],
  ...extra,
});
const rec = (...list: AgentState[]) => Object.fromEntries(list.map((a) => [a.id, a]));
const herdr = (name: string) => ({ herdr: { name, pane_id: 'p' } });
const sub = (parent: string) => ({ parent });

describe('pickMainAgent', () => {
  it('pinned → herdr *master → most subagents → none', () => {
    const agents = rec(A('dev', { meta: herdr('oma-dev') }), A('m', { meta: herdr('oma-master') }), A('busy'), A('busy:1', { meta: sub('busy') }), A('busy:2', { meta: sub('busy') }));
    expect(pickMainAgent(agents, 'dev')).toBe('dev');
    expect(pickMainAgent(agents, 'gone')).toBe('m');
    const noMaster = rec(A('a'), A('b'), A('b:1', { meta: sub('b') }), A('a:1', { meta: sub('a') }), A('a:2', { meta: sub('a') }));
    expect(pickMainAgent(noMaster, null)).toBe('a');
    expect(pickMainAgent(rec(A('x'), A('y')), null)).toBeUndefined();
  });

  it('ignores offline candidates for automatic picks', () => {
    expect(pickMainAgent(rec(A('m', { meta: herdr('master'), status: 'offline' }), A('n')), null)).toBeUndefined();
    expect(pickMainAgent(rec(A('m', { meta: herdr('Master'), status: 'done' })), null)).toBe('m');
  });
});

describe('teamRows', () => {
  it('main first, then dashboard order, subagents indented under their parent; offline excluded', () => {
    const agents = rec(
      A('idle'),
      A('main', { status: 'done' }),
      A('err', { status: 'error' }),
      A('wait', { status: 'waiting-user' }),
      A('main:s', { meta: sub('main'), status: 'tool' }),
      A('err:s', { meta: sub('err') }),
      A('orphan', { meta: sub('missing') }),
      A('off', { status: 'offline' }),
    );
    expect(teamRows(agents, 'main').map((r) => `${'  '.repeat(r.depth)}${r.agent.id}`)).toEqual(['main', '  main:s', 'wait', 'err', '  err:s', 'idle', 'orphan']);
  });
});

describe('context gauge', () => {
  it('ratio and thresholds (80% warn, 90% danger)', () => {
    expect(contextRatio({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 0, contextTokens: 250_000, contextWindow: 1_000_000 })).toBe(0.25);
    expect(contextRatio(undefined)).toBeUndefined();
    expect(contextRatio({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 0, contextTokens: 5 })).toBeUndefined();
    expect([0.5, 0.79, 0.8, 0.89, 0.9, 1.2].map(gaugeLevel)).toEqual(['ok', 'ok', 'warn', 'warn', 'danger', 'danger']);
  });
});

describe('alerts / totals / format', () => {
  const usage = (ctx: number, cost?: number) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 0, contextTokens: ctx, contextWindow: 100, ...(cost !== undefined ? { costUsd: cost } : {}) });
  it('alerts: waiting → error → context ≥80%', () => {
    const list = [A('c', { usage: usage(85) }), A('e', { status: 'error', detail: '429' }), A('w', { status: 'waiting-user' }), A('fine', { usage: usage(50) })];
    expect(alertsFor(list).map((a) => `${a.kind}:${a.agentId}`)).toEqual(['waiting:w', 'error:e', 'context:c']);
  });

  it('totals count live agents and sum tokens/cost (offline costs still count)', () => {
    const t = teamTotals([
      A('a', { status: 'tool', tokens: { in: 10, out: 1 }, usage: usage(1, 0.5) }),
      A('b', { status: 'waiting-user', tokens: { in: 5, out: 5 } }),
      A('c', { status: 'offline', tokens: { in: 1, out: 1 }, usage: usage(1, 0.25) }),
    ]);
    expect(t).toEqual({ agents: 2, working: 1, waiting: 1, tokensIn: 16, tokensOut: 7, costUsd: 0.75, costToday: 0, costWeek: 0, unpriced: 1 });
  });

  it('totals split today / this week (Mon-start, local) from usage.daily at read time', () => {
    const now = new Date(2026, 11, 27, 12).getTime(); // 일요일
    const day = (costUsd: number) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, costUsd });
    const withDaily = { ...usage(1, 10), daily: { '2026-12-20': day(1), '2026-12-22': day(2), '2026-12-27': day(3) } };
    const list = [A('a', { usage: withDaily }), A('b', { usage: { ...withDaily, costUsd: 5, daily: { '2026-12-27': day(0.5) } } })];
    expect(teamTotals(list, now)).toMatchObject({ costUsd: 15, costToday: 3.5, costWeek: 5.5 });
    // 다음 날(다음 주 월요일)로 넘어가면 다시 계산만으로 0
    expect(teamTotals(list, new Date(2026, 11, 28, 0, 5).getTime())).toMatchObject({ costToday: 0, costWeek: 0, costUsd: 15 });
  });

  it('formats', () => {
    expect([undefined, 0.01234, 3.456, 123.4].map(formatUsd)).toEqual(['—', '$0.01', '$3.46', '$123.40']);
    expect([5_000, 12 * 60_000, 83 * 60_000].map(formatDuration)).toEqual(['5s', '12m', '1h 23m']);
  });
});
