import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { costThisWeek, costToday, dayKey, priceUsage, SNAPSHOT_LOG_LIMIT, trimDaily, weekDayKeys, type AgentUsage, type ServerMessage } from '@oma/shared';
import { ClaudeUsageAccumulator } from './adapters/claudeUsage.ts';
import { CodexUsageState } from './adapters/codex.ts';
import { Bus, LOG_LIMIT } from './bus.ts';
import { buildApp } from './app.ts';

/** 로컬 시각 (테스트가 어느 시간대에서 돌아도 같은 날짜 경계) */
const local = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

const asst = (id: string, at: number, usage: Record<string, unknown>, model = 'claude-opus-5-5') => ({
  type: 'assistant',
  timestamp: iso(at),
  message: { id, model, content: [{ type: 'text', text: 'x' }], usage },
});
const tokenCount = (at: number, input: number, cached: number, output: number) => ({
  timestamp: iso(at),
  type: 'event_msg',
  payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } },
});

describe('daily buckets — Claude', () => {
  it('buckets by local day of the message across midnight; repeated lines of one message stay on its first day', () => {
    const acc = new ClaudeUsageAccumulator();
    const before = local(2026, 12, 26, 23, 59);
    const after = local(2026, 12, 27, 0, 1);
    acc.add(asst('m1', before, { input_tokens: 10, output_tokens: 5 }));
    acc.add(asst('m1', after, { input_tokens: 10, output_tokens: 9 })); // 같은 응답의 다음 줄 (자정 넘어 기록)
    acc.add(asst('m2', after, { input_tokens: 3, cache_read_input_tokens: 100, output_tokens: 1 }));
    acc.add(asst('m2', after, { input_tokens: 3, cache_read_input_tokens: 100, output_tokens: 1 })); // 재생 겹침
    const s = acc.snapshot(after);
    expect(s.daily).toEqual({
      '2026-12-26': { input: 10, output: 9, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
      '2026-12-27': { input: 3, output: 1, cacheRead: 100, cacheWrite5m: 0, cacheWrite1h: 0 },
    });
    expect(s.output).toBe(10); // 합계와 버킷 합이 같다
  });

  it('keeps only the last 14 local days in the snapshot (totals keep everything)', () => {
    const acc = new ClaudeUsageAccumulator();
    const now = local(2026, 12, 27);
    acc.add(asst('old', local(2026, 12, 13), { input_tokens: 1, output_tokens: 1 })); // 15일째 → 잘림
    acc.add(asst('edge', local(2026, 12, 14, 0, 5), { input_tokens: 2, output_tokens: 2 })); // 14일째 → 남음
    acc.add(asst('new', now, { input_tokens: 4, output_tokens: 4 }));
    const s = acc.snapshot(now);
    expect(Object.keys(s.daily!).sort()).toEqual(['2026-12-14', '2026-12-27']);
    expect(s.input).toBe(7);
    expect(trimDaily({}, now)).toBeUndefined();
  });
});

describe('daily buckets — Codex', () => {
  it('buckets the delta between cumulative token_count totals by event day; replayed older lines add nothing', () => {
    const st = new CodexUsageState();
    const d1 = local(2026, 12, 26, 23, 50);
    const d2 = local(2026, 12, 27, 0, 10);
    st.add(tokenCount(d1, 100, 40, 10));
    st.add(tokenCount(d2, 250, 140, 30));
    st.add(tokenCount(d1, 100, 40, 10)); // 끝부분 재생으로 같은 줄이 또
    st.add(tokenCount(d2, 250, 140, 30));
    const s = st.snapshot(d2);
    expect(s.daily).toEqual({
      '2026-12-26': { input: 60, cacheRead: 40, output: 10, cacheWrite5m: 0, cacheWrite1h: 0 },
      '2026-12-27': { input: 50, cacheRead: 100, output: 20, cacheWrite5m: 0, cacheWrite1h: 0 },
    });
    expect(s).toMatchObject({ input: 110, cacheRead: 140, output: 30 });
  });
});

describe('costToday / costThisWeek', () => {
  const day = (costUsd: number) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, costUsd });
  // 2026-12-21 = 월요일, 12-27 = 일요일, 12-28 = 다음 주 월요일
  const usage: AgentUsage = {
    input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 0, costUsd: 100,
    daily: { '2026-12-20': day(1), '2026-12-21': day(2), '2026-12-24': day(4), '2026-12-27': day(8), '2026-12-28': day(16) },
  };

  it('today = bucket of the local day at read time (rollover without recomputing)', () => {
    expect(costToday(usage, local(2026, 12, 27, 23, 59))).toBe(8);
    expect(costToday(usage, local(2026, 12, 28, 0, 1))).toBe(16);
    expect(costToday(usage, local(2026, 12, 25))).toBe(0);
  });

  it('week starts Monday (local); Sunday belongs to the week before', () => {
    expect(weekDayKeys(local(2026, 12, 27))).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
    expect(costThisWeek(usage, local(2026, 12, 27, 23))).toBe(2 + 4 + 8);
    expect(costThisWeek(usage, local(2026, 12, 28, 0, 30))).toBe(16);
    expect(costThisWeek(usage, local(2026, 12, 21, 0, 0))).toBe(2);
  });

  it('unknown model → undefined; priceUsage prices each day with the session model', () => {
    expect(costToday({ ...usage, costUsd: undefined } as AgentUsage)).toBeUndefined();
    expect(costThisWeek(undefined)).toBeUndefined();
    const priced = priceUsage({
      model: 'claude-opus-5-5', input: 2_000_000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 1,
      daily: { [dayKey(local(2026, 12, 26))]: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }, [dayKey(local(2026, 12, 27))]: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 } },
    });
    expect(priced.costUsd).toBeCloseTo(8);
    expect(costToday(priced, local(2026, 12, 27))).toBeCloseTo(4);
    expect(priceUsage({ ...priced, model: 'mystery' }).daily!['2026-12-27']!.costUsd).toBeUndefined();
  });
});

describe('longer history', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const fill = (bus: Bus, n: number) => {
    for (let i = 0; i < n; i++) bus.emit({ agentId: 'a', source: 'webhook', kind: i % 2 ? 'tool' : 'thinking', ts: 1000 + i });
  };

  it('Bus keeps LOG_LIMIT (500) entries by default, configurable via logLimit', () => {
    expect(LOG_LIMIT).toBe(500);
    const bus = new Bus();
    fill(bus, 520);
    const log = bus.snapshot().agents[0]!.log;
    expect(log).toHaveLength(500);
    expect(log[0]!.ts).toBe(1020);
    const small = new Bus({ logLimit: 3 });
    fill(small, 10);
    expect(small.snapshot().agents[0]!.log.map((e) => e.ts)).toEqual([1007, 1008, 1009]);
  });

  it('GET /api/agents/:id/log returns the full log, filtered by since', async () => {
    const bus = new Bus();
    fill(bus, 300);
    app = (await buildApp({ bus })).app;
    const all = (await app.inject('/api/agents/a/log')).json() as { log: { ts: number }[] };
    expect(all.log).toHaveLength(300);
    const recent = (await app.inject('/api/agents/a/log?since=1290')).json() as { log: { ts: number }[] };
    expect(recent.log.map((e) => e.ts)).toEqual([1290, 1291, 1292, 1293, 1294, 1295, 1296, 1297, 1298, 1299]);
    expect((await app.inject('/api/agents/nope/log')).statusCode).toBe(404);
    expect((await app.inject('/api/agents/a/log?since=abc')).statusCode).toBe(400);
  });

  it('WS snapshot and agent messages carry at most SNAPSHOT_LOG_LIMIT log entries', async () => {
    const bus = new Bus();
    fill(bus, 300);
    app = (await buildApp({ bus })).app;
    await app.ready();
    const msgs: ServerMessage[] = [];
    const ws = await app.injectWS('/ws', { headers: { host: '127.0.0.1:4317' } }, {
      onInit: (s) => s.on('message', (d: Buffer) => msgs.push(JSON.parse(d.toString()) as ServerMessage)),
    });
    await vi.waitFor(() => expect(msgs[0]?.type).toBe('snapshot'));
    const snap = msgs[0] as Extract<ServerMessage, { type: 'snapshot' }>;
    expect(snap.agents[0]!.log).toHaveLength(SNAPSHOT_LOG_LIMIT);
    expect(snap.agents[0]!.log.at(-1)!.ts).toBe(1299);
    bus.emit({ agentId: 'a', source: 'webhook', kind: 'done', ts: 5000 });
    await vi.waitFor(() => expect(msgs.some((m) => m.type === 'agent')).toBe(true));
    const agentMsg = msgs.find((m) => m.type === 'agent') as Extract<ServerMessage, { type: 'agent' }>;
    expect(agentMsg.agent.log).toHaveLength(SNAPSHOT_LOG_LIMIT);
    expect(agentMsg.agent.log.at(-1)!.ts).toBe(5000);
    expect(bus.snapshot().agents[0]!.log).toHaveLength(301); // 서버에는 그대로
    ws.terminate();
  });
});
