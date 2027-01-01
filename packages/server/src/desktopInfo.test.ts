import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { ConnectionStore } from './connections.ts';

// app-5: the desktop app's server says so in /api/info, so the web app can offer "restart" instead of terminal advice
describe('/api/info desktop flag', () => {
  let app: FastifyInstance | undefined;
  let dir = '';
  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  const start = async (info?: { desktop?: boolean }) => {
    dir = await mkdtemp(join(tmpdir(), 'oma-info-'));
    app = (await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), ...(info ? { info } : {}) })).app;
    return (await app.inject({ method: 'GET', url: '/api/info' })).json() as Record<string, unknown>;
  };

  it('is absent for the CLI and dev server', async () => {
    expect(await start()).not.toHaveProperty('desktop');
  });

  it('is true when the desktop app started the server', async () => {
    expect((await start({ desktop: true })).desktop).toBe(true);
  });

  it('false is not reported', async () => {
    expect(await start({ desktop: false })).not.toHaveProperty('desktop');
  });
});
