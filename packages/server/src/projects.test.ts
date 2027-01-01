import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { Bus } from './bus.ts';
import { ConnectionStore } from './connections.ts';
import { hasTeamOrHistory, ProjectList } from './projects.ts';

/** dev2-56 (qa-38 A1): a project with a team or goal history stays listed until the user removes it */
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oma-projects-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ProjectList', () => {
  it('keeps, saves (0600), reloads, forgets; a folder that is gone is not listed', async () => {
    const file = join(dir, 'home', 'projects.json');
    const changes: number[] = [];
    const a = new ProjectList({ file, onChange: (l) => changes.push(l.length) });
    const shop = { id: 'o-shop', name: 'shop', path: dir };
    expect(a.keep(shop)).toBe(true);
    expect(a.keep(shop)).toBe(false); // same → no change
    expect(a.keep({ id: 'o-none', name: 'none', path: '' })).toBe(false); // the lounge / named offices have no folder
    expect(a.keep({ id: 'o-gone', name: 'gone', path: join(dir, 'gone') })).toBe(true);
    expect(a.list()).toEqual([shop]); // gone folder isn't listed
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, 'utf8')).projects.map((p: { id: string }) => p.id)).toEqual(['o-shop', 'o-gone']);
    const b = new ProjectList({ file });
    expect(b.list()).toEqual([shop]);
    expect(b.forget('o-shop')).toBe(true);
    expect(b.forget('o-shop')).toBe(false);
    expect(new ProjectList({ file }).list()).toEqual([]);
    expect(changes).toEqual([1, 1]);
  });

  it('a team (.oma/roles) or goal / task history (.oma/tasks/state.json) counts; a bare folder does not', async () => {
    expect(hasTeamOrHistory(dir)).toBe(false);
    await mkdir(join(dir, '.oma', 'roles'), { recursive: true });
    expect(hasTeamOrHistory(dir)).toBe(true);
    const other = await mkdtemp(join(tmpdir(), 'oma-projects-h-'));
    try {
      await mkdir(join(other, '.oma', 'tasks'), { recursive: true });
      expect(hasTeamOrHistory(other)).toBe(false);
      await (await import('node:fs/promises')).writeFile(join(other, '.oma', 'tasks', 'state.json'), '{}');
      expect(hasTeamOrHistory(other)).toBe(true);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});

describe('app: kept projects', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('an office with a team is kept when its agent is seen, stays an office after every agent is gone, and the user can remove it', async () => {
    const team = join(dir, 'team');
    const bare = join(dir, 'bare');
    await mkdir(join(team, '.oma', 'roles'), { recursive: true });
    await mkdir(bare, { recursive: true });
    const bus = new Bus({ office: (a) => (a.id === 't' ? { id: 'o-team', name: 'team', path: team } : { id: 'o-bare', name: 'bare', path: bare }) });
    const projects = new ProjectList({ file: join(dir, 'home', 'projects.json') });
    const built = await buildApp({ bus, projects, connections: new ConnectionStore(join(dir, 'home', 'config.json')), actionRoutes: { sessionToken: 't' } });
    app = built.app;
    bus.emit({ agentId: 't', source: 'claude-code', kind: 'idle', ts: 1 });
    bus.emit({ agentId: 'b', source: 'claude-code', kind: 'idle', ts: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(projects.list().map((p) => p.id)).toEqual(['o-team']);
    // every agent aged out (the 30 min transcript rule / prune): the team project is still an office, the bare one is not
    bus.remove('t');
    bus.remove('b');
    const counts = (await app.inject('/api/inbox/count')).json() as { offices?: Record<string, unknown> };
    expect(JSON.stringify(counts)).toContain('o-team');
    expect(JSON.stringify(counts)).not.toContain('o-bare');
    // removing: CSRF-guarded, then gone; an unknown id is 404
    expect((await app.inject({ method: 'DELETE', url: '/api/projects/o-team' })).statusCode).toBe(403);
    const h = { origin: 'http://127.0.0.1:5173', 'x-oma-session': 't' };
    expect((await app.inject({ method: 'DELETE', url: '/api/projects/o-team', headers: h })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'DELETE', url: '/api/projects/o-team', headers: h })).statusCode).toBe(404);
    expect(projects.list()).toEqual([]);
    expect(JSON.stringify((await app.inject('/api/inbox/count')).json())).not.toContain('o-team');
  });
});
