import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dayKey, DEFAULT_PRICING, estimateCost, findPrice, normalizeModel, parsePricing, priceUsage, type AgentEvent } from '@oma/shared';
import { ClaudeUsageAccumulator, readClaudeUsage, scanClaudeUsage } from './adapters/claudeUsage.ts';
import { ClaudeCodeAdapter } from './adapters/claudeCode.ts';
import { Bus } from './bus.ts';

const TS = (min: number) => new Date(Date.UTC(2026, 11, 26, 10, min)).toISOString();
const asst = (id: string, min: number, usage: Record<string, unknown>, model = 'claude-opus-5-5') => ({
  type: 'assistant',
  uuid: `u-${id}-${min}`,
  timestamp: TS(min),
  message: { id, model, content: [{ type: 'text', text: 'x' }], stop_reason: 'tool_use', usage },
});
const userLine = (uuid: string, min: number, content: unknown = '해 줘') => ({ type: 'user', uuid, timestamp: TS(min), message: { role: 'user', content } });

describe('pricing', () => {
  it('prefix-matches model ids, ignoring date suffix and [1m] tags; longest key wins', () => {
    expect(normalizeModel('claude-opus-5-5-20261001[1m]')).toBe('claude-opus-5-5');
    expect(findPrice('claude-opus-5-5-20261001')).toBe(DEFAULT_PRICING['claude-opus-5-5']);
    expect(findPrice('claude-opus-5')).toBe(DEFAULT_PRICING['claude-opus-5']);
    expect(findPrice('claude-opus-5-1')).toBe(DEFAULT_PRICING['claude-opus-5']); // opus-5 계열
    expect(findPrice('claude-sonnet-4-6[1m]')).toBe(DEFAULT_PRICING['claude-sonnet-4-6']);
    expect(findPrice('claude-haiku-4-5-20251001')!.context).toBe(200_000);
    expect(findPrice('claude-sonnet-4-5-20250929')).toBe(DEFAULT_PRICING['claude-sonnet-4-5']); // qa-5 P2-10
    expect(findPrice('gpt-5.5-codex')).toBeUndefined();
    expect(findPrice('claude-opus-55')).toBeUndefined(); // 경계가 '-'가 아니면 매칭 안 함
    expect(findPrice(undefined)).toBeUndefined();
  });

  it('cost = input·in + output·out + cacheRead·cr + 5m·in·1.25 + 1h·in·2', () => {
    const p = DEFAULT_PRICING['claude-opus-5-5']!; // 4 / 20 / 0.2
    const u = { input: 1_000_000, output: 100_000, cacheRead: 2_000_000, cacheWrite5m: 400_000, cacheWrite1h: 100_000 };
    expect(estimateCost(u, p)).toBeCloseTo(4 + 2 + 0.4 + 0.4 * 4 * 1.25 + 0.1 * 4 * 2, 10);
  });

  it('priceUsage fills costUsd/contextWindow for known models only', () => {
    const base = { input: 10, output: 10, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 1 };
    expect(priceUsage({ ...base, model: 'claude-sonnet-5' })).toMatchObject({ contextWindow: 1_000_000 });
    expect(priceUsage({ ...base, model: 'claude-sonnet-5' }).costUsd).toBeGreaterThan(0);
    const unknown = priceUsage({ ...base, model: 'mystery-1', costUsd: 9 });
    expect(unknown.costUsd).toBeUndefined();
    expect(unknown.contextWindow).toBeUndefined();
    // Codex처럼 contextWindow를 직접 준 경우 유지
    expect(priceUsage({ ...base, model: 'claude-haiku-4-5', contextWindow: 123 }).contextWindow).toBe(123);
  });

  it('parsePricing accepts the same shape and drops bad entries', () => {
    expect(parsePricing({ 'my-model': { input: 1, output: 2, cacheRead: 0.1, context: 50_000 }, bad: { input: 'x' }, half: { input: 3, output: 6 } })).toEqual({
      'my-model': { input: 1, output: 2, cacheRead: 0.1, context: 50_000 },
      half: { input: 3, output: 6, cacheRead: 0.30000000000000004, context: 200_000 },
    });
    expect(parsePricing(null)).toEqual({});
  });
});

describe('ClaudeUsageAccumulator', () => {
  it('dedupes repeated message ids, splits 5m/1h cache writes, tracks context/model/turns/firstTs', () => {
    const acc = new ClaudeUsageAccumulator();
    const u1 = { input_tokens: 3, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 300 }, output_tokens: 40 };
    acc.add(userLine('a', 0));
    acc.add(asst('m1', 1, u1)); // thinking 블록
    acc.add(asst('m1', 1, { ...u1, output_tokens: 60 })); // 같은 응답의 다음 블록 (output이 늘어남)
    acc.add(userLine('t', 2, [{ type: 'tool_result', content: 'ok' }])); // 도구 결과는 turn이 아님
    acc.add({ ...userLine('meta', 2), isMeta: true }); // 메타 줄도 아님
    acc.add(asst('m2', 3, { input_tokens: 5, cache_read_input_tokens: 2000, cache_creation_input_tokens: 70, output_tokens: 10 }, 'claude-sonnet-5'));
    acc.add(asst('m2', 3, { input_tokens: 5, cache_read_input_tokens: 2000, cache_creation_input_tokens: 70, output_tokens: 10 }, 'claude-sonnet-5'));
    acc.add(userLine('b', 4, [{ type: 'text', text: '다음' }]));
    acc.add(userLine('a', 0)); // 같은 줄을 다시 (스캔 + 재생 겹침)
    expect(acc.snapshot(Date.parse(TS(5)))).toEqual({
      input: 8,
      cacheRead: 3000,
      cacheWrite5m: 200 + 70, // 나뉘어 있지 않으면 전부 5m
      cacheWrite1h: 300,
      output: 70,
      turns: 2,
      model: 'claude-sonnet-5',
      contextTokens: 5 + 2000 + 70,
      firstTs: Date.parse(TS(0)),
      daily: { [dayKey(Date.parse(TS(1)))]: { input: 8, cacheRead: 3000, cacheWrite5m: 270, cacheWrite1h: 300, output: 70 } },
    });
  });

  it('older lines do not move model/context backwards; <synthetic> is ignored', () => {
    const acc = new ClaudeUsageAccumulator();
    acc.add(asst('new', 10, { input_tokens: 1, cache_read_input_tokens: 900, output_tokens: 1 }));
    acc.add(asst('old', 5, { input_tokens: 1, cache_read_input_tokens: 100, output_tokens: 1 }, 'claude-haiku-4-5'));
    acc.add(asst('syn', 11, { input_tokens: 0, output_tokens: 0 }, '<synthetic>'));
    const s = acc.snapshot();
    expect(s.model).toBe('claude-opus-5-5');
    expect(s.contextTokens).toBe(0); // 가장 최근(11분) 메시지의 컨텍스트
    expect(readClaudeUsage({ cache_creation_input_tokens: 9 })).toMatchObject({ cacheWrite5m: 9, cacheWrite1h: 0, cacheWriteTotal: 9 });
  });
});

describe('full-file scan', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oma-usage-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('streams the whole file once', async () => {
    const lines = [];
    for (let i = 0; i < 3000; i++) lines.push(JSON.stringify(asst(`m${i}`, i % 60, { input_tokens: 1, output_tokens: 2 })));
    lines.push('{"type":"permission-mode"}', 'not json');
    const f = join(dir, 's.jsonl');
    await writeFile(f, lines.join('\n') + '\n');
    const acc = new ClaudeUsageAccumulator();
    expect(await scanClaudeUsage(f, acc)).toBeGreaterThan(0);
    expect(acc.snapshot()).toMatchObject({ input: 3000, output: 6000 });
    expect(await scanClaudeUsage(join(dir, 'missing.jsonl'), new ClaudeUsageAccumulator())).toBe(0);
  });

  it('adapter: usage covers the whole session even though state replay reads only the last bytes; ensureSession revives old sessions', async () => {
    const proj = join(dir, '-Users-me-proj');
    await mkdir(proj);
    const f = join(proj, 'sess-old.jsonl');
    const lines = [JSON.stringify(userLine('first', 0))];
    for (let i = 0; i < 200; i++) lines.push(JSON.stringify(asst(`m${i}`, 1, { input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 5 })));
    await writeFile(f, lines.join('\n') + '\n');
    const events: AgentEvent[] = [];
    const now = Date.parse(TS(1)) + 15 * 86400_000; // 15일 뒤 → 30분 규칙으로는 안 살아남
    const adapter = new ClaudeCodeAdapter({ root: dir, usePolling: true, now: () => now, initialBytes: 4096 });
    await adapter.start((e) => events.push(e));
    expect(events).toEqual([]);
    expect(await adapter.ensureSession('sess-old')).toBe(true);
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
    const last = events.at(-1)!;
    expect(last.agentId).toBe('cc:sess-old');
    // 끝 4KB만 재생했지만 사용량은 파일 전체 (200개 응답)
    expect(last.usage).toMatchObject({ input: 2000, cacheRead: 20000, output: 1000, turns: 1, firstTs: Date.parse(TS(0)) });
    expect(await adapter.ensureSession('nope')).toBe(false);
    await adapter.stop();
  });
});

describe('Bus usage', () => {
  it('replaces usage with the snapshot, derives tokens, prices it, and keeps logs light', () => {
    const bus = new Bus();
    const seen: AgentEvent[] = [];
    bus.on('event', (e) => seen.push(e));
    const usage = { model: 'claude-opus-5-5', input: 100, output: 50, cacheRead: 1000, cacheWrite5m: 10, cacheWrite1h: 5, turns: 2, contextTokens: 1115 };
    bus.emit({ agentId: 'a', source: 'claude-code', kind: 'tool', ts: 1, usage, tokens: { in: 999, out: 999 } });
    bus.emit({ agentId: 'a', source: 'claude-code', kind: 'tool', ts: 2, usage: { ...usage, output: 60 } });
    const a = bus.snapshot().agents[0]!;
    expect(a.tokens).toEqual({ in: 1115, out: 60 });
    expect(a.usage).toMatchObject({ output: 60, contextWindow: 1_000_000 });
    expect(a.usage!.costUsd).toBeCloseTo((100 * 4 + 60 * 20 + 1000 * 0.2 + 10 * 4 * 1.25 + 5 * 4 * 2) / 1e6, 12);
    expect(a.log.every((e) => e.usage === undefined)).toBe(true);
    expect(seen.every((e) => e.usage === undefined)).toBe(true);
  });

  it('setPricing re-prices existing agents; setResources attaches resources', () => {
    const bus = new Bus();
    bus.emit({ agentId: 'a', source: 'api', kind: 'idle', ts: 1, usage: { model: 'my-model', input: 1_000_000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 0 } });
    expect(bus.snapshot().agents[0]!.usage!.costUsd).toBeUndefined();
    bus.setPricing({ ...DEFAULT_PRICING, 'my-model': { input: 7, output: 1, cacheRead: 0, context: 1000 } });
    expect(bus.snapshot().agents[0]!.usage).toMatchObject({ costUsd: 7, contextWindow: 1000 });
    bus.setResources('a', { cpu: 12.5, rssMb: 300, ts: 5, pid: 42 });
    bus.setResources('ghost', { cpu: 1, rssMb: 1, ts: 5 });
    expect(bus.snapshot().agents.map((x) => x.resources)).toEqual([{ cpu: 12.5, rssMb: 300, ts: 5, pid: 42 }]);
  });
});
