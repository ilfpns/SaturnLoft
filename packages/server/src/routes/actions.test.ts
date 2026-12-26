import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { allowedOrigins, SESSION_HEADER, type ActionSource } from './actions.ts';

let app: FastifyInstance | undefined;
let dir: string | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

const ORIGIN = 'http://127.0.0.1:5173';

async function build(): Promise<{ calls: string[] }> {
  dir = await mkdtemp(join(tmpdir(), 'oma-actroutes-'));
  const calls: string[] = [];
  const actions: ActionSource = {
    preview: async (id, body) => {
      calls.push(`preview ${id} ${JSON.stringify(body)}`);
      return { token: 't1', expiresAt: 0, kind: 'fetch', summary: 's', command: 'git fetch --prune', needsConfirm: false };
    },
    execute: async (id) => {
      calls.push(`execute ${id}`);
      return { error: 'stale', status: 409 };
    },
    draft: async () => ({ message: 'm', source: 'template' }),
    info: async () => ({ log: [], autoFetch: false }),
    setAutoFetch: (id) => id === 'o1',
  };
  const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actions, actionRoutes: { sessionToken: 'secret' } });
  app = built.app;
  return { calls };
}

describe('action routes: CSRF', () => {
  it('GET /api/session hands out the per-process token', async () => {
    await build();
    expect((await app!.inject('/api/session')).json()).toEqual({ token: 'secret' });
  });

  it('POST requires the web origin AND the session token header', async () => {
    const { calls } = await build();
    const post = (headers: Record<string, string>) => app!.inject({ method: 'POST', url: '/api/repos/o1/actions/preview', headers, payload: { kind: 'fetch' } });
    expect((await post({})).statusCode).toBe(403);
    expect((await post({ origin: ORIGIN })).statusCode).toBe(403);
    expect((await post({ [SESSION_HEADER]: 'secret' })).statusCode).toBe(403);
    expect((await post({ origin: 'http://evil.example', [SESSION_HEADER]: 'secret' })).statusCode).toBe(403);
    expect((await post({ origin: ORIGIN, [SESSION_HEADER]: 'wrong!' })).statusCode).toBe(403);
    expect(calls).toEqual([]);
    const ok = await post({ origin: ORIGIN, [SESSION_HEADER]: 'secret' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ token: 't1' });
    expect(calls).toEqual(['preview o1 {"kind":"fetch"}']);
  });

  it('execute / draft / auto-fetch are guarded too and map service errors to status codes', async () => {
    await build();
    const h = { origin: ORIGIN, [SESSION_HEADER]: 'secret' };
    for (const url of ['/api/repos/o1/actions', '/api/repos/o1/actions/draft', '/api/repos/o1/actions/auto-fetch']) {
      expect((await app!.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(403);
    }
    expect((await app!.inject({ method: 'POST', url: '/api/repos/o1/actions', headers: h, payload: { token: 'x' } })).statusCode).toBe(409);
    expect((await app!.inject({ method: 'POST', url: '/api/repos/o1/actions/draft', headers: h, payload: {} })).json()).toEqual({ message: 'm', source: 'template' });
    expect((await app!.inject({ method: 'POST', url: '/api/repos/o1/actions/auto-fetch', headers: h, payload: { on: true } })).json()).toEqual({ autoFetch: true });
    expect((await app!.inject({ method: 'POST', url: '/api/repos/o2/actions/auto-fetch', headers: h, payload: { on: true } })).statusCode).toBe(404);
    expect((await app!.inject({ method: 'POST', url: '/api/repos/o1/actions/auto-fetch', headers: h, payload: { on: 'yes' } })).statusCode).toBe(400);
    expect((await app!.inject('/api/repos/o1/actions')).json()).toEqual({ log: [], autoFetch: false });
  });

  it('allowedOrigins adds OMA_WEB_ORIGIN', () => {
    expect([...allowedOrigins({ OMA_WEB_ORIGIN: 'http://127.0.0.1:4000/, http://x:1' })]).toEqual([ORIGIN, 'http://localhost:5173', 'http://127.0.0.1:4000', 'http://x:1']);
  });
});
