import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.ts';
import { ConnectionStore } from './connections.ts';
import { allowedOrigins } from './routes/actions.ts';
import { CSP, resolveStatic } from './static.ts';

let app: FastifyInstance | undefined;
let dir: string | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function build(webDir?: (root: string) => string): Promise<FastifyInstance> {
  dir = await mkdtemp(join(tmpdir(), 'oma-static-'));
  const web = join(dir, 'web');
  await mkdir(join(web, 'assets'), { recursive: true });
  await writeFile(join(web, 'index.html'), '<!doctype html><title>SaturnLoft</title>');
  await writeFile(join(web, 'assets', 'app-abc.js'), 'console.log(1)');
  await writeFile(join(web, 'favicon.svg'), '<svg/>');
  await writeFile(join(web, 'manifest.webmanifest'), '{}');
  await writeFile(join(dir, 'secret.txt'), 'nope');
  const built = await buildApp({
    connections: new ConnectionStore(join(dir, 'c.json')),
    runtimeGit: false,
    info: { port: 4917 },
    ...(webDir ? { webDir: webDir(web) } : {}),
    actionRoutes: { sessionToken: 'secret' },
  });
  app = built.app;
  return app;
}

describe('static web build (CLI)', () => {
  it('serves index, hashed assets (immutable) and public files; unknown routes fall back to index', async () => {
    const a = await build((w) => w);
    const root = await a.inject('/');
    expect(root.statusCode).toBe(200);
    expect(root.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(root.headers['cache-control']).toBe('no-cache');
    expect(root.body).toContain('<title>SaturnLoft</title>');
    const js = await a.inject('/assets/app-abc.js?v=1');
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(js.headers['cache-control']).toContain('immutable');
    expect((await a.inject('/favicon.svg')).headers['content-type']).toBe('image/svg+xml');
    expect((await a.inject('/manifest.webmanifest')).headers['content-type']).toBe('application/manifest+json');
    expect((await a.inject('/some/view')).body).toContain('SaturnLoft');
    expect((await a.inject('/missing.js')).statusCode).toBe(404);
  });

  it('keeps API 404s as JSON and never leaves the web folder', async () => {
    const a = await build((w) => w);
    const api = await a.inject('/api/nope');
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: 'not found' });
    expect((await a.inject('/api/health')).json()).toEqual({ ok: true });
    for (const url of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/%E0%A4%A']) {
      const r = await a.inject(url);
      expect(r.body).not.toContain('nope');
    }
    expect(resolveStatic('/w', '/../x')).toBeUndefined();
    expect(resolveStatic('/w', '/%2e%2e/x')).toBeUndefined();
    expect(resolveStatic('/w', '/a/b.js')).toBe('/w/a/b.js');
  });

  it('sends CSP / anti-framing headers on HTML and CORP + nosniff on every file', async () => {
    const a = await build((w) => w);
    for (const url of ['/', '/some/view']) {
      const h = (await a.inject(url)).headers;
      expect(h['content-security-policy'], url).toBe(CSP);
      expect(h['x-frame-options'], url).toBe('DENY');
      expect(h['cross-origin-opener-policy'], url).toBe('same-origin');
    }
    const js = (await a.inject('/assets/app-abc.js')).headers;
    expect(js['x-content-type-options']).toBe('nosniff');
    expect(js['cross-origin-resource-policy']).toBe('same-origin');
    expect(js['content-security-policy']).toBeUndefined();
    expect(CSP).toContain("frame-ancestors 'none'");
    expect(CSP).toContain("script-src 'self'");
    expect(CSP).not.toContain('unsafe-eval');
  });

  it('without webDir nothing is served at /', async () => {
    const a = await build();
    expect((await a.inject('/')).statusCode).toBe(404);
  });

  it('allows the served origin (actual port) for guarded POSTs', async () => {
    const a = await build((w) => w);
    const token = (await a.inject('/api/session')).json<{ token: string }>().token;
    const post = (origin: string) =>
      a.inject({ method: 'POST', url: '/api/repos/o1/actions/auto-fetch', headers: { origin, 'x-oma-session': token }, payload: { on: true } });
    expect((await post('http://127.0.0.1:4917')).statusCode).not.toBe(403);
    expect((await post('http://127.0.0.1:4918')).statusCode).toBe(403);
    expect([...allowedOrigins({}, 4917)]).toEqual(['http://127.0.0.1:4917', 'http://localhost:4917']);
    expect([...allowedOrigins({})]).toEqual(['http://127.0.0.1:5173', 'http://localhost:5173']);
    expect([...allowedOrigins({ OMA_WEB_ORIGIN: 'http://devbox.lan:5173/' }, 4917)]).toContain('http://devbox.lan:5173');
    // CLI mode: the vite dev port is not trusted (it may be any other local dev server)
    expect((await post('http://127.0.0.1:5173')).statusCode).toBe(403);
  });
});
