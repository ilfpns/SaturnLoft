// Merged shape (wt/sec gate + wt/dev3 CLI): one origin set for the gate and the action routes, incl. the CLI's own port.
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.ts';
import { ConnectionStore } from './connections.ts';

let app: FastifyInstance | undefined;
let dir: string | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** CLI-like app: serves a web build, listening on `port` (4317 = default, anything else = port fallback) */
async function cli(port: number, webDir = true): Promise<FastifyInstance> {
  dir = await mkdtemp(join(tmpdir(), 'oma-cligate-'));
  const web = join(dir, 'web');
  await mkdir(web, { recursive: true });
  await writeFile(join(web, 'index.html'), '<!doctype html><title>SaturnHub</title>');
  app = (
    await buildApp({
      connections: new ConnectionStore(join(dir, 'c.json')),
      runtimeGit: false,
      info: { port },
      ...(webDir ? { webDir: web } : {}),
      actionRoutes: { sessionToken: 'tok' },
    })
  ).app;
  await app.ready(); // injectWS bypasses onRequest hooks until the app is ready (listen() does this in production)
  return app;
}

const self = (port: number) => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
const guardedPost = (a: FastifyInstance, headers: Record<string, string>) =>
  a.inject({ method: 'POST', url: '/api/repos/o1/actions/auto-fetch', headers: { ...headers, 'x-oma-session': 'tok' }, payload: { on: true } });

describe('CLI-served UI behind the local gate', () => {
  for (const port of [4317, 4318]) {
    it(`port ${port}: the served page's WS and guarded POSTs pass; the page itself loads`, async () => {
      const a = await cli(port);
      expect((await a.inject({ url: '/', headers: { host: `127.0.0.1:${port}` } })).statusCode).toBe(200);
      const ws = await a.injectWS('/ws', { headers: self(port) });
      ws.terminate();
      const ws2 = await a.injectWS('/ws', { headers: { host: `localhost:${port}`, origin: `http://localhost:${port}` } });
      ws2.terminate();
      expect((await guardedPost(a, self(port))).statusCode).not.toBe(403);
    });

    it(`port ${port}: foreign Origin / Host still get 403 (WS, POST, static)`, async () => {
      const a = await cli(port);
      const other = port === 4317 ? 4318 : 4317;
      for (const origin of ['https://evil.example', `http://127.0.0.1:${other}`, `http://evil.example:${port}`, 'null']) {
        await expect(a.injectWS('/ws', { headers: { host: `127.0.0.1:${port}`, origin } }), origin).rejects.toThrow(/403/);
        expect((await guardedPost(a, { host: `127.0.0.1:${port}`, origin })).statusCode, origin).toBe(403);
      }
      const rebinding = { host: `evil.example:${port}`, origin: `http://evil.example:${port}` };
      await expect(a.injectWS('/ws', { headers: rebinding })).rejects.toThrow(/403/);
      expect((await guardedPost(a, rebinding)).statusCode).toBe(403);
      for (const url of ['/', '/index.html', '/api/session']) {
        const r = await a.inject({ url, headers: { host: `evil.example:${port}` } });
        expect(r.statusCode, url).toBe(403);
        expect(r.body).not.toContain('tok');
      }
    });
  }

  it('without webDir (dev server) its own port is not an allowed origin', async () => {
    const a = await cli(4318, false);
    await expect(a.injectWS('/ws', { headers: self(4318) })).rejects.toThrow(/403/);
    expect((await guardedPost(a, self(4318))).statusCode).toBe(403);
  });
});

describe('CLI mode trusts only its own origin', () => {
  it('a page on the vite dev port (:5173) cannot open /ws or POST on the CLI server', async () => {
    const a = await cli(4317);
    const vite = { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:5173' };
    await expect(a.injectWS('/ws', { headers: vite })).rejects.toThrow(/403/);
    await expect(a.injectWS('/ws', { headers: { ...vite, origin: 'http://localhost:5173' } })).rejects.toThrow(/403/);
    expect((await guardedPost(a, vite)).statusCode).toBe(403);
  });

  it('the dev server (no webDir) still trusts the vite origin', async () => {
    const a = await cli(4317, false);
    const ws = await a.injectWS('/ws', { headers: { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:5173' } });
    ws.terminate();
  });
});
