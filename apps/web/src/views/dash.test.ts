import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentOffice, AgentState } from '@oma/shared';
import { compact } from './dashboardModel.ts';
import { formatUsd } from '../control.ts';
import { attentionItems, groupByOffice, lastActivity, matchesQuery, sortAgents } from './dashModel.ts';
import { buildLanes, DONE_SHOW_MS, fetchAgentLog, laneSegments, mergeEvents, needsFullLog } from './swimlane.ts';
import { SNAPSHOT_LOG_LIMIT } from '@oma/shared';
import { chordTarget } from '../shortcuts.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ATTENTION_CAP, AttentionStrip } from './dashboard/AttentionStrip.tsx';

const M = 60_000;
const NOW = 1000 * M;
const OMA: AgentOffice = { id: 'o-oma', name: 'Oh-my-Agents', path: '/w/oma' };
const RES: AgentOffice = { id: 'o-res', name: 'Research', path: '' };
const ev = (kind: AgentEvent['kind'], minAgo: number, extra: Partial<AgentEvent> = {}): AgentEvent => ({ agentId: 'a', source: 'claude-code', kind, ts: NOW - minAgo * M, ...extra });
const A = (id: string, extra: Partial<AgentState> = {}): AgentState => ({
  id,
  name: id,
  source: 'claude-code',
  status: 'idle',
  lastTs: NOW,
  tokens: { in: 0, out: 0 },
  log: [],
  office: OMA,
  ...extra,
});
const usage = (ctx: number, win = 100, cost?: number) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 0, contextTokens: ctx, contextWindow: win, ...(cost !== undefined ? { costUsd: cost } : {}) });

describe('number formats (one rule)', () => {
  it('compact: 3 significant digits with uppercase K/M/B', () => {
    expect([0, 999, 1000, 1234, 12_345, 123_456, 999_499, 999_999, 1_234_567, 401_500_000, 2_310_000_000].map(compact)).toEqual([
      '0', '999', '1.00K', '1.23K', '12.3K', '123K', '999K', '1.00M', '1.23M', '402M', '2.31B',
    ]);
    expect(compact(NaN)).toBe('—');
  });

  it('usd: $12.34 everywhere', () => {
    expect([undefined, 0, 0.001, 0.01234, 3.456, 963.4, 1234.5].map(formatUsd)).toEqual(['—', '$0.00', '<$0.01', '$0.01', '$3.46', '$963.40', '$1,234.50']);
  });
});

describe('attention', () => {
  it('waiting (oldest first) → error → context ≥80% (highest first); offline ignored', () => {
    const items = attentionItems([
      A('ctx85', { usage: usage(85) }),
      A('w-new', { status: 'waiting-user', statusSince: NOW - M }),
      A('err', { status: 'error', detail: '429' }),
      A('w-old', { status: 'waiting-user', statusSince: NOW - 5 * M, detail: '권한 요청' }),
      A('ctx95', { usage: usage(95) }),
      A('fine', { usage: usage(50) }),
      A('off', { status: 'offline', usage: usage(99) }),
    ]);
    expect(items.map((i) => `${i.kind}:${i.agent.id}`)).toEqual(['waiting:w-old', 'waiting:w-new', 'error:err', 'context:ctx95', 'context:ctx85']);
    expect(items[0]).toMatchObject({ text: '권한 요청', since: NOW - 5 * M, office: OMA });
  });
});

describe('attention strip cap (B12)', () => {
  it(`shows ${ATTENTION_CAP} cards then a "나머지 N개 보기" expander`, () => {
    const items = attentionItems(Array.from({ length: 16 }, (_, i) => A(`w${i}`, { status: 'waiting-user', statusSince: NOW - i * M })));
    const html = renderToStaticMarkup(createElement(AttentionStrip, { items, now: NOW, onOpen: () => undefined }));
    expect(html.match(/class="att-card/g)).toHaveLength(ATTENTION_CAP);
    expect(html).toContain(`나머지 ${16 - ATTENTION_CAP}개 보기`);
    expect(html).toContain('aria-expanded="false"');
    const few = renderToStaticMarkup(createElement(AttentionStrip, { items: items.slice(0, 3), now: NOW, onOpen: () => undefined }));
    expect(few).not.toContain('개 보기');
  });

  it('caps harness + agent cards together, harness first', () => {
    const items = attentionItems(Array.from({ length: 5 }, (_, i) => A(`w${i}`, { status: 'waiting-user', statusSince: NOW - i * M })));
    const harness = Array.from({ length: 3 }, (_, i) => ({ key: `h${i}`, kind: 'needs-human' as const, officeId: 'o-oma', officeName: 'Oh-my-Agents', title: `t${i}`, text: '' }));
    const html = renderToStaticMarkup(createElement(AttentionStrip, { items, harness, now: NOW, onOpen: () => undefined }));
    expect(html.match(/class="att-card/g)).toHaveLength(ATTENTION_CAP);
    expect(html.match(/class="att-card harness/g)).toHaveLength(3);
    expect(html).toContain(`나머지 ${8 - ATTENTION_CAP}개 보기`);
    expect(html).toContain('나를 기다리는 것 · 8</span></p>'); // dev2-53 (qa-36): Korean on KO screens
  });
});

describe('table grouping / sorting / search', () => {
  const list = [
    A('dev', { status: 'tool', tokens: { in: 100, out: 1 }, usage: usage(60, 100, 2) }),
    A('git', { tokens: { in: 5, out: 0 }, usage: usage(10, 100, 0.5) }),
    A('old', { status: 'offline' }),
    A('bot', { office: RES, status: 'waiting-user' }),
    A('lounge', { office: undefined } as Partial<AgentState>),
  ];

  it('groups by office, attention first, offline into the collapsed "away" list', () => {
    const groups = groupByOffice(list, 'status', 'asc');
    expect(groups.map((g) => [g.office.name, g.active.map((a) => a.id), g.away.map((a) => a.id)])).toEqual([
      ['Research', ['bot'], []],
      ['Oh-my-Agents', ['dev', 'git'], ['old']],
      ['공용 라운지', ['lounge'], []],
    ]);
  });

  it('sorts by column and direction', () => {
    expect(sortAgents(list, 'tokens', 'desc').map((a) => a.id).slice(0, 2)).toEqual(['dev', 'git']);
    // subscription agents show no dollars, so their hidden cost never orders them (qa-20 N5): ties by name
    expect(sortAgents(list, 'cost', 'asc').map((a) => a.id)).toEqual(['bot', 'dev', 'git', 'lounge', 'old']);
    expect(sortAgents(list, 'cost', 'desc').map((a) => a.id)).toEqual(['bot', 'dev', 'git', 'lounge', 'old']);
    const api = [A('k2', { source: 'api', usage: usage(1, 100, 3) }), A('hook', { source: 'webhook', usage: usage(1, 100, 30) }), A('k1', { source: 'api', usage: usage(1, 100, 0.5) }), A('a-hook', { source: 'webhook' })];
    expect(sortAgents(api, 'cost', 'desc').map((a) => a.id)).toEqual(['k2', 'k1', 'a-hook', 'hook']);
    expect(sortAgents(api, 'cost', 'asc').map((a) => a.id)).toEqual(['a-hook', 'hook', 'k1', 'k2']);
    expect(sortAgents(list, 'name', 'asc').map((a) => a.id)).toEqual(['bot', 'dev', 'git', 'lounge', 'old']);
    expect(sortAgents(list, 'context', 'desc')[0]!.id).toBe('dev');
  });

  it('search matches name, detail, office, model (all words)', () => {
    const a = A('x', { name: 'oma-dev', detail: 'Bash: pnpm test', usage: { ...usage(1), model: 'claude-opus-5-5' } });
    expect(matchesQuery(a, 'oma pnpm')).toBe(true);
    expect(matchesQuery(a, 'opus oh-my')).toBe(true);
    expect(matchesQuery(a, 'codex')).toBe(false);
    expect(matchesQuery(a, '  ')).toBe(true);
  });

  it('last activity ignores herdr weak/meta signals', () => {
    const a = A('x', { lastTs: NOW, log: [ev('tool', 20), ev('idle', 0, { mode: 'weak' })] });
    expect(lastActivity(a)).toBe(NOW - 20 * M);
    expect(lastActivity(A('y', { lastTs: 5 }))).toBe(5);
  });
});

describe('swimlane segments', () => {
  it('state before the window carries in; segments are clipped and merged', () => {
    const segs = laneSegments([ev('tool', 40, { detail: 'Bash' }), ev('tool', 25, { detail: 'Read' }), ev('thinking', 20), ev('writing', 10), ev('waiting-user', 5, { detail: '권한' })], NOW);
    expect(segs.map((s) => [s.kind, (NOW - s.start) / M, (NOW - s.end) / M])).toEqual([
      ['tool', 30, 20], // 40분 전 시작 → 창 시작(30분 전)부터, 25분 전 tool과 합쳐짐
      ['thinking', 20, 10],
      ['writing', 10, 5],
      ['waiting-user', 5, 0],
    ]);
    expect(segs[0]!.detail).toBe('Read');
  });

  it('done shows briefly, then idle; weak events are ignored', () => {
    const segs = laneSegments([ev('tool', 10), ev('done', 8), ev('thinking', 6, { mode: 'weak' })], NOW);
    expect(segs.map((s) => s.kind)).toEqual(['tool', 'done', 'idle']);
    expect(segs[1]!.end - segs[1]!.start).toBe(DONE_SHOW_MS);
  });

  it('events entirely before the window produce one carried-in segment; future events are ignored', () => {
    expect(laneSegments([ev('error', 90)], NOW).map((s) => [s.kind, s.end - s.start])).toEqual([['error', 30 * M]]);
    expect(laneSegments([ev('tool', -5)], NOW)).toEqual([]);
  });

  it('mergeEvents dedupes log + live events', () => {
    const e1 = ev('tool', 3, { detail: 'x' });
    expect(mergeEvents([e1], [{ ...e1 }, ev('thinking', 1)])).toHaveLength(2);
  });

  it('buildLanes keeps only agents busy in the window, most recent first, counts quiet ones', () => {
    const agents = {
      a: A('a', { log: [ev('tool', 20), ev('idle', 15)] }),
      b: A('b', { log: [{ ...ev('thinking', 2), agentId: 'b' }] }),
      c: A('c', { log: [{ ...ev('idle', 5), agentId: 'c' }] }),
      d: A('d', { status: 'offline', log: [] }),
    };
    const { lanes, quiet } = buildLanes(agents, [{ ...ev('writing', 1), agentId: 'a' }], NOW);
    expect(lanes.map((l) => l.agentId)).toEqual(['a', 'b']);
    expect(lanes[0]!.segments.map((s) => s.kind)).toEqual(['tool', 'idle', 'writing']);
    expect(quiet).toBe(1);
    expect(buildLanes(agents, [], NOW, undefined, 1).quiet).toBe(2);
  });
});

describe('swimlane full log', () => {
  // WS로 온 로그는 최근 100개뿐: 10분 전부터 촘촘한 이벤트
  const trimmed = Array.from({ length: SNAPSHOT_LOG_LIMIT }, (_, i) => ev(i % 2 ? 'tool' : 'thinking', 10 - (i * 10) / SNAPSHOT_LOG_LIMIT));

  it('needsFullLog only when the wire log is full and does not reach the window start', () => {
    expect(needsFullLog(A('a', { log: trimmed }), NOW)).toBe(true);
    expect(needsFullLog(A('a', { log: trimmed.slice(1) }), NOW)).toBe(false); // 다 받음
    expect(needsFullLog(A('a', { log: [ev('tool', 40), ...trimmed.slice(1)] }), NOW)).toBe(false); // 창 시작 전까지 닿음
  });

  it('fetchAgentLog asks /api/agents/:id/log?since and tolerates failures', async () => {
    const urls: string[] = [];
    const ok = (async (u: string) => {
      urls.push(u);
      return new Response(JSON.stringify({ log: [ev('tool', 25)] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await fetchAgentLog('cc:s1:x', NOW - 30 * M, ok)).toHaveLength(1);
    expect(urls).toEqual([`/api/agents/cc%3As1%3Ax/log?since=${NOW - 30 * M}`]);
    expect(await fetchAgentLog('a', 0, (async () => new Response('', { status: 404 })) as unknown as typeof fetch)).toBeUndefined();
    expect(await fetchAgentLog('a', 0, (async () => { throw new Error('down'); }) as unknown as typeof fetch)).toBeUndefined();
  });

  it('buildLanes uses the fetched log to fill the window before the trimmed wire log', () => {
    const agents = { a: A('a', { log: trimmed }) };
    const before = buildLanes(agents, [], NOW).lanes[0]!.segments;
    expect(before[0]!.start).toBe(NOW - 10 * M);
    const fetched = [ev('writing', 25, { detail: 'older' }), ev('error', 18), ...trimmed];
    const after = buildLanes(agents, fetched, NOW).lanes[0]!.segments;
    expect(after[0]).toMatchObject({ kind: 'writing', start: NOW - 25 * M, detail: 'older' });
    expect(after[1]).toMatchObject({ kind: 'error', start: NOW - 18 * M, end: NOW - 10 * M });
  });
});

describe('shortcuts', () => {
  it('g chords map to views', () => {
    expect(['o', 'l', 'd', 't', 'c', 'x'].map(chordTarget)).toEqual(['office', 'lobby', 'dashboard', 'graph', 'connections', undefined]);
  });
});
