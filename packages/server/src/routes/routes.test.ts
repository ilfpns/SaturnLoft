import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { HerdrCallError } from '@oma/harness-runtime';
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
  it('POST /api/goals without a harness (noop) → 409 harness.none, no task created', async () => {
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes });
    app = built.app;
    const res = await app.inject({ method: 'POST', url: '/api/goals', headers: ui, payload: { goal: '픽셀 오피스 다듬기' } });
    expect(res.statusCode).toBe(409);
    const body = res.json() as { error: string; errorMsg: { code: string } };
    expect(body.errorMsg.code).toBe('harness.none');
    expect(JSON.stringify(body)).not.toContain('noop');
    expect((await app.inject('/api/tasks')).json()).toEqual([]);
    expect((await app.inject({ method: 'POST', url: '/api/goals', headers: ui, payload: { goal: '  ' } })).statusCode).toBe(400);
  });

  it('GET /api/herdr re-runs detection on every request', async () => {
    let installed = false;
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes, herdrInstalled: () => installed });
    app = built.app;
    expect((await app.inject('/api/herdr')).json()).toEqual({ installed: false, connected: false, started: false });
    installed = true;
    expect((await app.inject('/api/herdr')).json()).toEqual({ installed: true, connected: false, started: false });
    await app.close();
    const wired = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes, herdrInstalled: () => false, herdr: async () => '' });
    app = wired.app;
    expect((await app.inject('/api/herdr')).json()).toEqual({ installed: true, connected: true, started: true });
  });

  it('qa-23 M2/M9: GET /api/herdr — installed but the herdr server is down → not connected; no workspace → says so', async () => {
    let mode: 'down' | 'empty' = 'down';
    const herdr = async (args: string[]) => {
      if (mode === 'down') throw new HerdrCallError('{"id":"cli","error":{"code":"server_not_running","message":"no herdr server is running"}}', 'server_not_running');
      return args[0] === 'workspace' ? '{"result":{"workspaces":[]}}' : '{"result":{"agents":[]}}';
    };
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes, herdrInstalled: () => true, herdr });
    app = built.app;
    expect((await app.inject('/api/herdr')).json()).toEqual({ installed: true, connected: false, started: true, down: 'not-running' });
    mode = 'empty';
    await new Promise((r) => setTimeout(r, 2100)); // probe cache
    expect((await app.inject('/api/herdr')).json()).toEqual({ installed: true, connected: true, started: true, down: 'no-workspace' });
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
    const bad = await app.inject({ method: 'POST', url: '/api/connections', headers: ui, payload: { provider: 'openai' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'name 값이 필요해요', errorMsg: { code: 'val.required', params: { field: 'name' } } });
  });

  it('POST /:id/check re-checks a failed key and updates its agent (qa-8 P1-2 retry)', async () => {
    let up = false;
    const flaky = (async () => (up ? new Response('{}', { status: 200 }) : new Response('{}', { status: 401 }))) as typeof fetch;
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), fetch: flaky, actionRoutes });
    app = built.app;
    const res = await app.inject({ method: 'POST', url: '/api/connections', headers: ui, payload: { provider: 'openai', name: 'K', apiKey: 'sk-FAKE-0000000000', model: 'm' } });
    const { connection, ping } = res.json() as { connection: { id: string }; ping: { ok: boolean } };
    expect(ping.ok).toBe(false);
    expect(built.bus.snapshot().agents[0]).toMatchObject({ status: 'error', detail: 'HTTP 401' });

    const url = `/api/connections/${connection.id}/check`;
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(403); // CSRF guard
    up = true;
    const again = await app.inject({ method: 'POST', url, headers: ui });
    expect(again.json()).toMatchObject({ ping: { ok: true } });
    expect(again.body).not.toContain('FAKE');
    expect(built.bus.snapshot().agents[0]).toMatchObject({ status: 'idle' });
    expect((await app.inject({ method: 'POST', url: '/api/connections/nope/check', headers: ui })).statusCode).toBe(404);
  });
});
