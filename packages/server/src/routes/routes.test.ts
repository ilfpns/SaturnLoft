import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { loadHarness, noopHarness, type Harness } from '../harness/index.ts';

let app: FastifyInstance | undefined;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oma-routes-'));
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** UI-only mutations need the CSRF guard (web origin + session token) */
const TOKEN = 'test-token';
const actionRoutes = { sessionToken: TOKEN };
const ui = { origin: 'http://127.0.0.1:5173', 'x-oma-session': TOKEN };

const okFetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;

describe('tasks API', () => {
  it('POST /api/goals → noop harness makes one pending task', async () => {
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes });
    app = built.app;
    const res = await app.inject({ method: 'POST', url: '/api/goals', headers: ui, payload: { goal: '픽셀 오피스 다듬기' } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { harness: string; tasks: { title: string; status: string; deps: string[] }[] };
    expect(body.harness).toBe('noop');
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0]).toMatchObject({ title: '픽셀 오피스 다듬기', status: 'pending', deps: [] });
    expect((await app.inject('/api/tasks')).json()).toEqual(body.tasks);
    expect((await app.inject({ method: 'POST', url: '/api/goals', headers: ui, payload: { goal: '  ' } })).statusCode).toBe(400);
  });

  it('PUT /api/tasks upserts one or many; DELETE clears', async () => {
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes });
    app = built.app;
    expect((await app.inject({ method: 'PUT', url: '/api/tasks', payload: { id: 'a', title: 'A' } })).json()).toEqual({ accepted: 1 });
    await app.inject({ method: 'PUT', url: '/api/tasks', payload: [{ id: 'a', title: 'A', status: 'running', assignee: 'cc:1' }, { id: 'b', title: 'B', deps: ['a'] }] });
    expect((await app.inject('/api/tasks')).json()).toEqual([
      { id: 'a', title: 'A', deps: [], status: 'running', assignee: 'cc:1' },
      { id: 'b', title: 'B', deps: ['a'], status: 'pending' },
    ]);
    expect((await app.inject({ method: 'PUT', url: '/api/tasks', payload: { id: 'c' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/tasks', payload: [{ id: 'c', title: 'C', status: 'nope' }] })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: '/api/tasks', headers: ui })).json()).toEqual({ ok: true });
    expect((await app.inject('/api/tasks')).json()).toEqual([]);
  });

  it('uses a custom harness (plan + assign + onEvent)', async () => {
    const seen: string[] = [];
    const harness: Harness = {
      id: 'test',
      async plan(goal) {
        return [
          { id: '1', title: `${goal} 조사`, deps: [], status: 'pending' },
          { id: '2', title: `${goal} 구현`, deps: ['1'], status: 'pending', assignee: 'fixed' },
        ];
      },
      assign: (_t, agents) => agents[0]?.id,
      onEvent: (e) => void seen.push(e.agentId),
    };
    const built = await buildApp({ harness, connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes });
    app = built.app;
    await app.inject({ method: 'POST', url: '/api/events', payload: { agentId: 'worker', kind: 'idle' } });
    const body = (await app.inject({ method: 'POST', url: '/api/goals', headers: ui, payload: { goal: 'X' } })).json() as { tasks: { assignee?: string }[] };
    expect(body.tasks.map((t) => t.assignee)).toEqual(['worker', 'fixed']);
    expect(seen).toEqual(['worker']);
  });
});

describe('harness loading', () => {
  it('noop by default; loads OMA_HARNESS module (object or factory)', async () => {
    expect(await loadHarness(undefined)).toBe(noopHarness);
    const obj = join(dir, 'h1.mjs');
    await writeFile(obj, "export default { id: 'mine', async plan(goal) { return [{ id: 'x', title: goal, deps: [], status: 'pending' }]; } };\n");
    expect((await loadHarness(obj)).id).toBe('mine');
    const factory = join(dir, 'h2.mjs');
    await writeFile(factory, "export default () => ({ id: 'made', plan: async () => [] });\n");
    expect((await loadHarness(factory)).id).toBe('made');
    const bad = join(dir, 'h3.mjs');
    await writeFile(bad, 'export default 42;\n');
    await expect(loadHarness(bad)).rejects.toThrow('Harness');
  });

  it('noop plan returns a single pending task for the goal', async () => {
    const [t, ...rest] = await noopHarness.plan('목표', {} as never);
    expect(rest).toEqual([]);
    expect(t).toMatchObject({ title: '목표', status: 'pending', deps: [] });
    expect(t!.assignee).toBeUndefined();
  });
});

describe('connections API', () => {
  it('POST pings and creates an agent; GET masks keys; DELETE removes the agent', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const built = await buildApp({ connections: store, fetch: okFetch, actionRoutes });
    app = built.app;
    const res = await app.inject({
      method: 'POST',
      url: '/api/connections',
      headers: ui,
      payload: { provider: 'anthropic', name: '회사 키', apiKey: 'sk-ant-api03-TOPSECRETVALUE-9xyz', model: 'claude-x' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toContain('TOPSECRET');
    const { connection, ping } = res.json() as { connection: { id: string; apiKeyMasked: string }; ping: { ok: boolean } };
    expect(connection.apiKeyMasked).toBe('sk-...9xyz');
    expect(ping.ok).toBe(true);
    expect(built.bus.snapshot().agents[0]).toMatchObject({ id: `api:${connection.id}`, source: 'api', status: 'idle', name: '회사 키', detail: 'claude-x' });

    const list = await app.inject('/api/connections');
    expect(list.body).not.toContain('TOPSECRET');
    expect(list.json()).toEqual([{ id: connection.id, provider: 'anthropic', name: '회사 키', model: 'claude-x', apiKeyMasked: 'sk-...9xyz' }]);

    expect((await app.inject({ method: 'DELETE', url: `/api/connections/${connection.id}`, headers: ui })).json()).toEqual({ ok: true });
    expect(built.bus.snapshot().agents).toEqual([]);
    expect((await app.inject({ method: 'DELETE', url: `/api/connections/${connection.id}`, headers: ui })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/connections', headers: ui, payload: { provider: 'openai' } })).statusCode).toBe(400);
  });
});
