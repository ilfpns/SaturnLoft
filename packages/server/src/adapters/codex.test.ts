import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dayKey, type AgentEvent } from '@oma/shared';
import { CodexAdapter, parseCodexLine } from './codex.ts';

const TS = '2026-12-24T02:08:43.879Z';
const T = Date.parse(TS);
const line = (type: string, payload: Record<string, unknown>) => ({ timestamp: TS, type, payload });

describe('parseCodexLine', () => {
  it.each<[string, unknown, Partial<AgentEvent> | null]>([
    ['event_msg/task_started → thinking', line('event_msg', { type: 'task_started' }), { kind: 'thinking' }],
    ['event_msg/task_complete → done', line('event_msg', { type: 'task_complete' }), { kind: 'done' }],
    ['task_complete detail = last_agent_message (plain)', line('event_msg', { type: 'task_complete', last_agent_message: '**완료!**\n- 파일 2개 수정' }), { kind: 'done', detail: '완료! 파일 2개 수정' }],
    ['event_msg/turn_aborted → idle', line('event_msg', { type: 'turn_aborted' }), { kind: 'idle' }],
    ['response_item/reasoning → thinking', line('response_item', { type: 'reasoning' }), { kind: 'thinking' }],
    ['response_item/function_call → tool', line('response_item', { type: 'function_call', name: 'shell' }), { kind: 'tool', detail: 'shell' }],
    ['response_item/custom_tool_call → tool', line('response_item', { type: 'custom_tool_call', name: 'apply_patch' }), { kind: 'tool', detail: 'apply_patch' }],
    ['response_item/local_shell_call → tool', line('response_item', { type: 'local_shell_call' }), { kind: 'tool', detail: 'local_shell_call' }],
    ['message assistant → writing', line('response_item', { type: 'message', role: 'assistant' }), { kind: 'writing' }],
    ['message user → thinking', line('response_item', { type: 'message', role: 'user' }), { kind: 'thinking' }],
    ['message developer → null', line('response_item', { type: 'message', role: 'developer' }), null],
    ['session_meta → null', line('session_meta', { id: 'x' }), null],
    ['turn_context → null', line('turn_context', { cwd: '/x' }), null],
    ['other event_msg → null', line('event_msg', { type: 'item_completed' }), null],
    ['no payload → null', { type: 'event_msg' }, null],
  ])('%s', (_label, obj, expected) => {
    const got = parseCodexLine(obj, 1);
    if (expected === null) expect(got).toBeNull();
    else expect(got).toMatchObject({ ts: T, ...expected });
  });

  it('token_count → tokens from last_token_usage (not the cumulative total)', () => {
    const got = parseCodexLine(
      line('event_msg', {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: 99999, output_tokens: 99999 },
          last_token_usage: { input_tokens: 13898, cached_input_tokens: 10624, output_tokens: 247 },
        },
      }),
    );
    expect(got).toEqual({ ts: T, tokens: { in: 13898, out: 247 } });
    expect(got?.kind).toBeUndefined();
  });

  it('token_count with unknown shape → null or flat fields', () => {
    expect(parseCodexLine(line('event_msg', { type: 'token_count', info: null }))).toBeNull();
    expect(parseCodexLine(line('event_msg', { type: 'token_count', input_tokens: 3, output_tokens: 4 }))?.tokens).toEqual({ in: 3, out: 4 });
  });
});

describe('CodexAdapter (fixture dir)', () => {
  let root: string | undefined;
  let adapter: CodexAdapter | undefined;
  afterEach(async () => {
    await adapter?.stop();
    if (root) await rm(root, { recursive: true, force: true });
    adapter = undefined;
    root = undefined;
  });

  it('reads rollout files as codex agents, carrying status through token_count lines', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-codex-'));
    const day = join(root, '2026', '12', '24');
    await mkdir(day, { recursive: true });
    const uuid = '01a2a5ce-589e-71e0-84c7-7f60717623d6';
    const file = join(day, `rollout-2026-12-24T11-08-13-${uuid}.jsonl`);
    const jl = (...objs: unknown[]) => objs.map((o) => JSON.stringify(o)).join('\n') + '\n';
    await writeFile(
      file,
      jl(
        line('session_meta', { id: 'sess-from-meta', cwd: '/Users/me/new-chat' }),
        line('event_msg', { type: 'task_started' }),
        line('response_item', { type: 'message', role: 'assistant' }),
        line('turn_context', { model: 'gpt-5.5-codex', cwd: '/Users/me/new-chat' }),
        line('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 20 }, last_token_usage: { input_tokens: 70, output_tokens: 5 }, model_context_window: 258400 } }),
        line('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 180, cached_input_tokens: 120, output_tokens: 30 }, last_token_usage: { input_tokens: 80, output_tokens: 10 }, model_context_window: 258400 } }),
      ),
    );

    const events: AgentEvent[] = [];
    adapter = new CodexAdapter({ root, usePolling: true, now: () => T + 60_000 });
    expect(await adapter.detect()).toBe(true);
    await adapter.start((e) => events.push(e));

    expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual([
      'codex:sess-from-meta:thinking',
      'codex:sess-from-meta:writing',
      'codex:sess-from-meta:writing', // token_count는 상태 유지
      'codex:sess-from-meta:writing',
    ]);
    expect(events[3]).toMatchObject({ name: 'new-chat', source: 'codex' });
    expect(events[3]!.tokens).toBeUndefined();
    // total_token_usage는 더하지 않고 대체 (180-120 / 120 / 30)
    expect(events[3]!.usage).toEqual({
      input: 60,
      cacheRead: 120,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      output: 30,
      turns: 1,
      model: 'gpt-5.5-codex',
      contextTokens: 80,
      contextWindow: 258400,
      firstTs: T,
      daily: { [dayKey(T)]: { input: 60, cacheRead: 120, cacheWrite5m: 0, cacheWrite1h: 0, output: 30 } },
    });

    await appendFile(file, jl(line('event_msg', { type: 'task_complete' })));
    await vi.waitFor(() => expect(events.at(-1)?.kind).toBe('done'));
  });

  it('skips sessions whose replayed events are all older than 30 minutes, until a new line arrives', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-codex-'));
    await mkdir(join(root, '2026', '12', '24'), { recursive: true });
    const file = join(root, '2026', '12', '24', 'rollout-x-22222222-2222-2222-2222-222222222222.jsonl');
    await writeFile(file, JSON.stringify(line('event_msg', { type: 'task_started' })) + '\n'); // 파일 mtime은 지금
    const events: AgentEvent[] = [];
    let now = T + 31 * 60_000;
    adapter = new CodexAdapter({ root, usePolling: true, now: () => now });
    await adapter.start((e) => events.push(e));
    expect(events).toEqual([]);
    now = T + 40 * 60_000;
    await appendFile(file, JSON.stringify({ ...line('event_msg', { type: 'task_complete' }), timestamp: new Date(now).toISOString() }) + '\n');
    await vi.waitFor(() => expect(events.map((e) => e.kind)).toEqual(['done']));
  });

  it('falls back to the uuid in the file name without session_meta', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-codex-'));
    const uuid = '11111111-2222-3333-4444-555555555555';
    await mkdir(join(root, '2026', '12', '27'), { recursive: true });
    await writeFile(join(root, '2026', '12', '27', `rollout-x-${uuid}.jsonl`), JSON.stringify(line('event_msg', { type: 'task_started' })) + '\n');
    const events: AgentEvent[] = [];
    adapter = new CodexAdapter({ root, usePolling: true, now: () => T + 60_000 });
    await adapter.start((e) => events.push(e));
    expect(events.map((e) => e.agentId)).toEqual([`codex:${uuid}`]);
  });
});
