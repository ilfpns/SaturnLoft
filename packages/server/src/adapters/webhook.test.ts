import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AgentKind } from '@oma/shared';
import { buildApp } from '../app.ts';
import { mapClaudeHook } from './webhook.ts';

const base = { session_id: 's1', transcript_path: '/tmp/t.jsonl', cwd: '/work/my-proj' };

describe('mapClaudeHook', () => {
  const table: [string, AgentKind][] = [
    ['SessionStart', 'online'],
    ['UserPromptSubmit', 'thinking'],
    ['PreToolUse', 'tool'],
    ['PostToolUse', 'thinking'],
    ['Notification', 'waiting-user'],
    ['Stop', 'waiting-user'],
    ['SubagentStop', 'thinking'],
    ['SessionEnd', 'offline'],
  ];

  it.each(table)('%s → %s', (hook, kind) => {
    const e = mapClaudeHook({ ...base, hook_event_name: hook }, 123);
    expect(e).toMatchObject({ agentId: 'cc:s1', source: 'claude-code', kind, ts: 123, name: 'my-proj' });
  });

  it('PreToolUse detail = tool name + short input summary', () => {
    const e = mapClaudeHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pnpm  -r\n test' } });
    expect(e?.detail).toBe('Bash: pnpm -r test');
    const long = mapClaudeHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'x'.repeat(200) } });
    expect(long?.detail?.length).toBeLessThanOrEqual('Read: '.length + 60);
    const bare = mapClaudeHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: { todos: [] } });
    expect(bare?.detail).toBe('TodoWrite');
  });

  it('Notification detail = message', () => {
    const e = mapClaudeHook({ ...base, hook_event_name: 'Notification', message: 'Claude needs your permission' });
    expect(e?.detail).toBe('Claude needs your permission');
  });

  it('returns null for unknown events or bad payloads', () => {
    expect(mapClaudeHook({ ...base, hook_event_name: 'PreCompact' })).toBeNull();
    expect(mapClaudeHook({ hook_event_name: 'Stop' })).toBeNull();
    expect(mapClaudeHook(null)).toBeNull();
    expect(mapClaudeHook('Stop')).toBeNull();
  });
});

describe('HTTP routes', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function setup() {
    const built = await buildApp();
    app = built.app;
    return built;
  }

  it('POST /api/events accepts one event with defaults', async () => {
    const { app, bus } = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/events', payload: { agentId: 'test', kind: 'thinking' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ accepted: 1 });
    const [agent] = bus.snapshot().agents;
    expect(agent).toMatchObject({ id: 'test', source: 'webhook', status: 'thinking' });
    expect(typeof agent!.lastTs).toBe('number');
  });

  it('POST /api/events accepts an array', async () => {
    const { app, bus } = await setup();
    const res = await app.inject({
      method: 'POST',
      url: '/api/events',
      payload: [
        { agentId: 'a', kind: 'online', source: 'codex' },
        { agentId: 'b', kind: 'tool', tokens: { in: 3, out: 4 } },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ accepted: 2 });
    expect(bus.snapshot().agents.map((a) => `${a.id}:${a.source}:${a.status}`)).toEqual(['a:codex:online', 'b:webhook:tool']);
  });

  it.each([
    ['missing agentId', { kind: 'thinking' }],
    ['missing kind', { agentId: 'x' }],
    ['unknown kind', { agentId: 'x', kind: 'dancing' }],
    ['unknown source', { agentId: 'x', kind: 'idle', source: 'skynet' }],
    ['bad tokens', { agentId: 'x', kind: 'idle', tokens: { in: 'a' } }],
    ['empty array', []],
    ['one bad item in array', [{ agentId: 'x', kind: 'idle' }, { agentId: 'y' }]],
  ])('POST /api/events → 400 on %s', async (_label, payload) => {
    const { app, bus } = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/events', payload });
    expect(res.statusCode).toBe(400);
    expect(bus.snapshot().agents).toHaveLength(0);
  });

  it('POST /api/hooks/claude maps known hooks and ignores unknown with 204', async () => {
    const { app, bus } = await setup();
    const ok = await app.inject({ method: 'POST', url: '/api/hooks/claude', payload: { ...base, hook_event_name: 'UserPromptSubmit' } });
    expect(ok.statusCode).toBe(200);
    const skip = await app.inject({ method: 'POST', url: '/api/hooks/claude', payload: { ...base, hook_event_name: 'PreCompact' } });
    expect(skip.statusCode).toBe(204);
    expect(bus.snapshot().agents.map((a) => `${a.id}:${a.status}`)).toEqual(['cc:s1:thinking']);
  });

  it('GET /api/health and /api/agents', async () => {
    const { app } = await setup();
    expect((await app.inject('/api/health')).json()).toEqual({ ok: true });
    expect((await app.inject('/api/agents')).json()).toEqual({ agents: [], tasks: [] });
  });
});
