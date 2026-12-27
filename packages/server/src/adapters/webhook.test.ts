import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { costToday, type AgentKind, type ServerMessage } from '@oma/shared';
import { Bus } from '../bus.ts';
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
    ['Stop', 'done'],
    ['SubagentStop', 'thinking'],
    ['SessionEnd', 'offline'],
  ];

  it.each(table)('%s → %s', (hook, kind) => {
    const e = mapClaudeHook({ ...base, hook_event_name: hook }, 123);
    expect(e).toMatchObject({ agentId: 'cc:s1', source: 'claude-code', kind, ts: 123, meta: { cwd: '/work/my-proj', hook } });
    // 이름은 SessionStart 때만 (트랜스크립트의 aiTitle을 덮지 않도록)
    expect(e?.name).toBe(hook === 'SessionStart' ? 'my-proj' : undefined);
  });

  it('PreToolUse detail = tool name + short input summary', () => {
    const e = mapClaudeHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pnpm  -r\n test' } });
    expect(e?.detail).toBe('Bash: pnpm -r test');
    const long = mapClaudeHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'x'.repeat(200) } });
    expect(long?.detail?.length).toBeLessThanOrEqual('Grep: '.length + 60);
    const read = mapClaudeHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/a/b/c.ts' } });
    expect(read?.detail).toBe('Read: c.ts');
    const bare = mapClaudeHook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: { todos: [] } });
    expect(bare?.detail).toBe('TodoWrite');
  });

  it('Notification detail = message', () => {
    const e = mapClaudeHook({ ...base, hook_event_name: 'Notification', message: 'Claude needs your permission to use `Bash`' });
    expect(e?.detail).toBe('Claude needs your permission to use Bash');
  });

  it('Stop → done, detail from last_assistant_message when present', () => {
    expect(mapClaudeHook({ ...base, hook_event_name: 'Stop' })?.detail).toBeUndefined();
    const e = mapClaudeHook({ ...base, hook_event_name: 'Stop', last_assistant_message: '**끝났습니다.** 확인해 주세요' });
    expect(e).toMatchObject({ kind: 'done', detail: '끝났습니다. 확인해 주세요' });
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
    ['agentId over 200 chars', { agentId: 'a'.repeat(201), kind: 'idle' }],
    ['name over 120 chars', { agentId: 'x', kind: 'idle', name: 'n'.repeat(121) }],
    ['bad model', { agentId: 'x', kind: 'idle', model: 3 }],
    ['usage not an object', { agentId: 'x', kind: 'idle', usage: 5 }],
    ['usage missing output', { agentId: 'x', kind: 'idle', usage: { input: 1 } }],
    ['negative usage', { agentId: 'x', kind: 'idle', usage: { input: 1, output: -1 } }],
  ])('POST /api/events → 400 on %s', async (_label, payload) => {
    const { app, bus } = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/events', payload });
    expect(res.statusCode).toBe(400);
    expect(bus.snapshot().agents).toHaveLength(0);
  });

  it('POST /api/events accepts ids/names at the length caps', async () => {
    const { app, bus } = await setup();
    const res = await app.inject({ method: 'POST', url: '/api/events', payload: { agentId: 'a'.repeat(200), name: 'n'.repeat(120), kind: 'idle' } });
    expect(res.statusCode).toBe(200);
    expect(bus.snapshot().agents[0]!.name).toHaveLength(120);
  });

  it('POST /api/events model + usage → accumulated usage with cost today and context (N5)', async () => {
    const { app, bus } = await setup();
    const send = (payload: object) => app.inject({ method: 'POST', url: '/api/events', payload });
    expect((await send({ agentId: 'bot', kind: 'thinking', model: 'claude-sonnet-4-6', usage: { input: 1000, output: 200, cacheRead: 3000 } })).statusCode).toBe(200);
    await send({ agentId: 'bot', kind: 'done', usage: { input: 500, output: 100 } });
    const a = bus.snapshot().agents[0]!;
    expect(a.usage).toMatchObject({ model: 'claude-sonnet-4-6', input: 1500, output: 300, cacheRead: 3000, cacheWrite5m: 0, contextTokens: 500 });
    expect(a.usage?.costUsd).toBeGreaterThan(0);
    expect(costToday(a.usage)).toBeCloseTo(a.usage!.costUsd!, 10);
    expect(a.tokens).toEqual({ in: 4500, out: 300 });
    // 로그에는 사용량을 싣지 않는다
    expect(a.log.every((e) => e.usageDelta === undefined)).toBe(true);
    // model만 와도 모델이 붙는다 (컨텍스트는 그대로)
    await send({ agentId: 'bot2', kind: 'idle', model: 'claude-sonnet-4-6' });
    expect(bus.snapshot().agents.find((x) => x.id === 'bot2')?.usage).toMatchObject({ model: 'claude-sonnet-4-6', input: 0 });
  });

  it('GET /api/info reports port, version, the actions log path, Node and OS family; snapshot carries the version', async () => {
    const built = await buildApp({ info: { port: 4999, version: '1.2.3+abc1234', actionsLogPath: '/tmp/x/git-actions.log', node: 'v22.0.0', os: 'macOS' } });
    app = built.app;
    expect((await app.inject('/api/info')).json()).toEqual({ port: 4999, version: '1.2.3+abc1234', actionsLogPath: '/tmp/x/git-actions.log', node: 'v22.0.0', os: 'macOS' });
    await app.ready();
    const msgs: ServerMessage[] = [];
    const ws = await app.injectWS('/ws', { headers: { host: '127.0.0.1:4317' } }, { onInit: (s) => s.on('message', (d: Buffer) => msgs.push(JSON.parse(d.toString()) as ServerMessage)) });
    await vi.waitFor(() => expect(msgs[0]).toMatchObject({ type: 'snapshot', version: '1.2.3+abc1234' }));
    ws.terminate();
  });

  it('GET /api/repos/<unknown>/actions → 404 without a repo source (N4)', async () => {
    const { app } = await setup();
    expect((await app.inject('/api/repos/o-nope/actions')).statusCode).toBe(404);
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

  it('GET /api/sources lists adapters plus webhook', async () => {
    const built = await buildApp({ sources: () => [{ id: 'codex', detected: false, running: false }] });
    app = built.app;
    expect((await app.inject('/api/sources')).json()).toEqual([
      { id: 'codex', detected: false, running: false },
      { id: 'webhook', detected: true, running: true },
    ]);
  });

  it("broadcasts 'agent-removed' over /ws when an offline agent is pruned", async () => {
    let t = 0;
    const bus = new Bus({ now: () => t, pruneAfterMs: 1000 });
    const built = await buildApp({ bus });
    app = built.app;
    await app.ready();
    bus.emit({ agentId: 'x', source: 'webhook', kind: 'offline', ts: 0 });
    const msgs: ServerMessage[] = [];
    const ws = await app.injectWS('/ws', { headers: { host: '127.0.0.1:4317' } }, {
      onInit: (s) => s.on('message', (d: Buffer) => msgs.push(JSON.parse(d.toString()) as ServerMessage)),
    });
    await vi.waitFor(() => expect(msgs[0]?.type).toBe('snapshot'));
    t = 1000;
    bus.sweep();
    await vi.waitFor(() => expect(msgs.at(-1)).toEqual({ type: 'agent-removed', id: 'x' }));
    ws.terminate();
  });

  it('hook and transcript events for the same session merge into one agent', async () => {
    const { app, bus } = await setup();
    await app.inject({ method: 'POST', url: '/api/hooks/claude', payload: { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } } });
    const hookTs = bus.snapshot().agents[0]!.lastTs;
    // 트랜스크립트 재생으로 들어온 더 오래된 이벤트는 상태를 덮지 않는다
    bus.emit({ agentId: 'cc:s1', source: 'claude-code', kind: 'waiting-user', ts: hookTs - 1000, name: 'Title', tokens: { in: 5, out: 6 } });
    const agents = bus.snapshot().agents;
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ id: 'cc:s1', name: 'Title', status: 'tool', detail: 'Bash: ls', tokens: { in: 5, out: 6 } });
    expect(agents[0]!.log).toHaveLength(2);
  });
});
