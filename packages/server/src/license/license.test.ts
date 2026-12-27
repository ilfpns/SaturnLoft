import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { LICENSE_CHECK_MS, LICENSE_GRACE_MS, type LicenseStatus } from '@oma/shared';
import { MockLicenseProvider, type LicenseCheck } from '@oma/ee/license';
import { buildApp } from '../app.ts';
import { ConnectionStore, parseEeConfig } from '../connections.ts';
import { LicenseService, licenseStatus, type LicenseFile } from './service.ts';
import { requireTeam } from './requireTeam.ts';

const DAY = 86_400_000;
const KEY = 'MOCK-VALID-7f3a9c2e-SECRET';
const TOKEN = 'test-token';
const ui = { origin: 'http://127.0.0.1:5173', 'x-oma-session': TOKEN };

let dir: string;
let app: FastifyInstance | undefined;
let svc: LicenseService | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oma-license-'));
});
afterEach(async () => {
  svc?.stop();
  svc = undefined;
  await app?.close();
  app = undefined;
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

const make = (provider = new MockLicenseProvider(), log?: (msg: string, extra?: Record<string, unknown>) => void) => {
  svc = new LicenseService({ provider, path: join(dir, 'license.json'), ...(log ? { log } : {}) });
  return { svc, provider };
};
const readFileJson = async () => JSON.parse(await readFile(join(dir, 'license.json'), 'utf8')) as LicenseFile;

describe('licenseStatus', () => {
  const now = 1_000 * DAY;
  const base: LicenseFile = { instanceId: 'i', key: KEY, provider: 'mock', result: 'valid', lastCheck: now - DAY, lastSuccess: now - DAY, entitlement: { expiresAt: null, seats: null } };
  it('no key → none / none', () => {
    expect(licenseStatus({ instanceId: 'i' }, 'mock', now)).toEqual({ state: 'none', teamAccess: 'none', provider: 'mock' });
  });
  it('valid, masked key, grace window from the last success', () => {
    const s = licenseStatus(base, 'mock', now);
    expect(s).toMatchObject({ state: 'valid', teamAccess: 'full', keyMasked: 'MOC...CRET', graceUntil: now - DAY + LICENSE_GRACE_MS });
    expect(JSON.stringify(s)).not.toContain(KEY);
  });
  it('unreachable after the last success → grace (full) until 14 days, then grace-over (read-only)', () => {
    const offline = { ...base, lastCheck: now, lastSuccess: now - 13 * DAY };
    expect(licenseStatus(offline, 'mock', now)).toMatchObject({ state: 'grace', teamAccess: 'full' });
    expect(licenseStatus(offline, 'mock', now + 2 * DAY)).toMatchObject({ state: 'grace-over', teamAccess: 'read-only' });
  });
  it('provider verdicts and a passed cached expiry are read-only', () => {
    for (const result of ['invalid', 'expired', 'revoked'] as const) expect(licenseStatus({ ...base, result }, 'mock', now)).toMatchObject({ state: result, teamAccess: 'read-only' });
    expect(licenseStatus({ ...base, result: 'activation-limit' }, 'mock', now).state).toBe('invalid');
    expect(licenseStatus({ ...base, entitlement: { expiresAt: now - 1, seats: null } }, 'mock', now)).toMatchObject({ state: 'expired', teamAccess: 'read-only' });
  });
});

describe('LicenseService', () => {
  it('valid key: activates with the instance id, saves 0600, full access', async () => {
    const { svc, provider } = make();
    const r = await svc.enter(`  ${KEY} `);
    expect(r.ok).toBe(true);
    expect(r.status).toMatchObject({ state: 'valid', teamAccess: 'full', provider: 'mock' });
    const f = await readFileJson();
    expect(f.key).toBe(KEY);
    expect(f.instanceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(provider.calls).toEqual([{ op: 'activate', key: KEY, instanceId: f.instanceId }]);
    expect((await stat(join(dir, 'license.json'))).mode & 0o777).toBe(0o600);
    expect(await svc.teamAccess()).toBe('full');
  });

  it('invalid / expired / revoked / limit keys are not saved and never replace a working key', async () => {
    const { svc } = make();
    for (const [key, reason] of [['nope', 'invalid'], ['MOCK-EXPIRED-1', 'expired'], ['MOCK-REVOKED-1', 'revoked'], ['MOCK-FULL-1', 'activation-limit']] as const) {
      const r = await svc.enter(key);
      expect(r).toMatchObject({ ok: false, reason, status: { state: 'none', teamAccess: 'none' } });
    }
    await svc.enter(KEY);
    expect((await svc.enter('nope')).status.state).toBe('valid');
    expect((await readFileJson()).key).toBe(KEY);
  });

  it('entering a key while the provider is down fails with unreachable (nothing saved)', async () => {
    const { svc, provider } = make();
    provider.online = false;
    expect(await svc.enter(KEY)).toMatchObject({ ok: false, reason: 'unreachable' });
    expect((await svc.status()).state).toBe('none');
  });

  it('re-check: revoked → read-only; back to valid when the provider grants again', async () => {
    let verdict: LicenseCheck = { status: 'valid', entitlement: { expiresAt: null, seats: 1 } };
    const { svc } = make(new MockLicenseProvider({ verdict: () => verdict }));
    await svc.enter(KEY);
    verdict = { status: 'revoked' };
    expect(await svc.check()).toMatchObject({ state: 'revoked', teamAccess: 'read-only' });
    verdict = { status: 'expired' };
    expect((await svc.check()).state).toBe('expired');
    verdict = { status: 'valid', entitlement: { expiresAt: null, seats: 1 } };
    expect((await svc.check()).state).toBe('valid');
  });

  it('network down within grace keeps full access; grace expiry → read-only; recovery restores', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(100 * DAY);
    const { svc, provider } = make();
    await svc.enter(KEY);
    provider.online = false;
    vi.setSystemTime(105 * DAY);
    const s = await svc.check();
    expect(s).toMatchObject({ state: 'grace', teamAccess: 'full', lastSuccess: 100 * DAY, lastCheck: 105 * DAY, graceUntil: 114 * DAY });
    expect(s.detail).toBe('mock: offline');
    vi.setSystemTime(114 * DAY + 1);
    expect(await svc.status()).toMatchObject({ state: 'grace-over', teamAccess: 'read-only' });
    expect(await svc.check()).toMatchObject({ state: 'grace-over', teamAccess: 'read-only' });
    provider.online = true;
    expect(await svc.check()).toMatchObject({ state: 'valid', teamAccess: 'full', lastSuccess: 114 * DAY + 1 });
  });

  it('remove: deactivates at the provider, keeps the instance id, drops the key', async () => {
    const { svc, provider } = make();
    await svc.enter(KEY);
    const id = (await readFileJson()).instanceId;
    expect(await svc.remove()).toMatchObject({ state: 'none', teamAccess: 'none' });
    expect(provider.calls.at(-1)).toEqual({ op: 'deactivate', key: KEY, instanceId: id });
    expect(await readFileJson()).toEqual({ instanceId: id });
  });

  it('daily re-check: start() checks only if >24h since the last check, then once a day (fake timers)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(10 * DAY);
    const provider = new MockLicenseProvider();
    await writeFile(
      join(dir, 'license.json'),
      JSON.stringify({ instanceId: 'inst', key: KEY, provider: 'mock', result: 'valid', lastCheck: 10 * DAY - 2 * 3_600_000, lastSuccess: 10 * DAY - 2 * 3_600_000, entitlement: { expiresAt: null, seats: null } }),
      { mode: 0o600 },
    );
    const { svc } = make(provider);
    await svc.start();
    // checked 2h ago → no request on start, next one 22h later
    expect(provider.calls).toHaveLength(0);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(22 * 3_600_000 - 1000);
    expect(provider.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(provider.calls).toHaveLength(1));
    expect(provider.calls[0]).toMatchObject({ op: 'validate', instanceId: 'inst' });
    // re-armed for a day later, even when the provider is down (at most one request a day)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    provider.online = false;
    await vi.advanceTimersByTimeAsync(LICENSE_CHECK_MS);
    await vi.waitFor(() => expect(provider.calls).toHaveLength(2));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(LICENSE_CHECK_MS - 1000);
    expect(provider.calls).toHaveLength(2);
    svc.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('start(): stale check (>24h) → validates immediately; no key → no request and no timer', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(10 * DAY);
    await writeFile(join(dir, 'license.json'), JSON.stringify({ instanceId: 'inst', key: KEY, result: 'valid', lastCheck: 8 * DAY, lastSuccess: 8 * DAY }));
    const provider = new MockLicenseProvider();
    const { svc } = make(provider);
    await svc.start();
    expect(provider.calls.map((c) => c.op)).toEqual(['validate']);
    svc.stop();
    await rm(join(dir, 'license.json'));
    const empty = make(new MockLicenseProvider());
    await empty.svc.start();
    expect(empty.provider.calls).toHaveLength(0);
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('requireTeam', () => {
  const build = async (access: 'full' | 'read-only' | 'none' | undefined) => {
    const a = Fastify();
    const src = access ? { teamAccess: async () => access } : undefined;
    a.get('/r', { preHandler: requireTeam(src, 'read') }, async () => ({ ok: true }));
    a.post('/w', { preHandler: requireTeam(src, 'full') }, async () => ({ ok: true }));
    app = a;
    return a;
  };
  it('full → read+write, read-only → read, none → 403, ee off → 404', async () => {
    let a = await build('full');
    expect((await a.inject('/r')).statusCode).toBe(200);
    expect((await a.inject({ method: 'POST', url: '/w' })).statusCode).toBe(200);
    await a.close();
    a = await build('read-only');
    expect((await a.inject('/r')).statusCode).toBe(200);
    expect((await a.inject({ method: 'POST', url: '/w' })).json()).toEqual({ error: 'team license is read-only', teamAccess: 'read-only' });
    await a.close();
    a = await build('none');
    expect((await a.inject('/r')).statusCode).toBe(403);
    await a.close();
    a = await build(undefined);
    expect((await a.inject('/r')).statusCode).toBe(404);
  });
});

describe('license API', () => {
  it('ee off: no /api/license, info has no ee flag', async () => {
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes: { sessionToken: TOKEN } });
    app = built.app;
    expect((await app.inject('/api/license')).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/license', headers: ui, payload: { key: KEY } })).statusCode).toBe(404);
    expect((await app.inject('/api/info')).json().ee).toBeUndefined();
  });

  it('GET/POST/DELETE behind the CSRF guard; the key never appears in responses or logs', async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const logs: string[] = [];
    const { svc } = make(new MockLicenseProvider(), (msg, extra) => logs.push(`${msg} ${JSON.stringify(extra ?? {})}`));
    const built = await buildApp({
      connections: new ConnectionStore(join(dir, 'c.json')),
      actionRoutes: { sessionToken: TOKEN },
      license: svc,
      logger: { level: 'trace', stream } as unknown as { level: string },
    });
    app = built.app;
    expect((await app.inject('/api/info')).json().ee).toBe(true);
    const bodies: string[] = [];
    const req = async (o: string | InjectOptions) => {
      const r = await app!.inject(o);
      bodies.push(r.body);
      return r;
    };
    expect((await req('/api/license')).json()).toMatchObject({ state: 'none', teamAccess: 'none' });
    // no Origin / token → 403
    expect((await req({ method: 'POST', url: '/api/license', payload: { key: KEY } })).statusCode).toBe(403);
    expect((await req({ method: 'POST', url: '/api/license', headers: { origin: 'http://evil.example', 'x-oma-session': TOKEN }, payload: { key: KEY } })).statusCode).toBe(403);
    expect((await req({ method: 'DELETE', url: '/api/license' })).statusCode).toBe(403);
    expect((await req({ method: 'POST', url: '/api/license', headers: ui, payload: {} })).statusCode).toBe(400);
    const bad = await req({ method: 'POST', url: '/api/license', headers: ui, payload: { key: 'MOCK-REVOKED-SECRET-VALUE' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ reason: 'revoked' });
    const ok = await req({ method: 'POST', url: '/api/license', headers: ui, payload: { key: KEY } });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as LicenseStatus).keyMasked).toBe('MOC...CRET');
    expect((await req('/api/license')).json()).toMatchObject({ state: 'valid', teamAccess: 'full' });
    await svc.check();
    expect((await req({ method: 'DELETE', url: '/api/license', headers: ui })).json()).toMatchObject({ state: 'none' });
    const offline = make(Object.assign(new MockLicenseProvider(), { online: false }));
    expect((await offline.svc.enter(KEY)).ok).toBe(false);
    expect(logs.length).toBeGreaterThan(0);
    expect(lines.length).toBeGreaterThan(0);
    for (const text of [...bodies, ...lines, ...logs]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain('MOCK-REVOKED-SECRET-VALUE');
    }
  });

  it('personal routes never consult the license', async () => {
    const provider = new MockLicenseProvider();
    const { svc } = make(provider);
    await svc.enter(KEY);
    provider.calls.length = 0;
    const spies = (['status', 'teamAccess', 'enter', 'remove', 'check', 'nextCheckAt'] as const).map((m) => vi.spyOn(svc, m));
    const built = await buildApp({ connections: new ConnectionStore(join(dir, 'c.json')), actionRoutes: { sessionToken: TOKEN }, license: svc, fetch: (async () => new Response('{}')) as typeof fetch });
    app = built.app;
    const personal = [
      '/api/health',
      '/api/info',
      '/api/agents',
      '/api/sources',
      '/api/system',
      '/api/connections',
      '/api/tasks',
      '/api/repos',
      '/api/session',
      '/api/skills/oma-agent',
    ];
    for (const url of personal) expect((await app.inject(url)).statusCode, url).toBeLessThan(500);
    await app.inject({ method: 'POST', url: '/api/events', payload: { agentId: 'x', source: 'webhook', kind: 'idle' } });
    await app.inject({ method: 'POST', url: '/api/goals', headers: ui, payload: { goal: 'g' } });
    for (const s of spies) expect(s, s.getMockName()).not.toHaveBeenCalled();
    expect(provider.calls).toHaveLength(0);
  });

  it('personal source files do not import the license gate', async () => {
    const root = join(__dirname, '..');
    const allowed = new Set(['app.ts', 'index.ts', 'connections.ts', 'routes/license.ts']);
    const files: string[] = [];
    const walk = async (d: string, rel = ''): Promise<void> => {
      for (const e of await readdir(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (r !== 'license' && e.name !== 'fixtures') await walk(join(d, e.name), r);
        } else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) files.push(r);
      }
    };
    await walk(root);
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      if (allowed.has(f)) continue;
      const text = await readFile(join(root, f), 'utf8');
      expect(/license\/|@oma\/ee|requireTeam/.test(text), f).toBe(false);
    }
  });
});

describe('config ee', () => {
  it('parseEeConfig: default off, lenient', () => {
    expect(parseEeConfig(undefined)).toEqual({ enabled: false, license: {} });
    expect(parseEeConfig({ enabled: 'yes', license: { provider: 'other' } })).toEqual({ enabled: false, license: {} });
    expect(parseEeConfig({ enabled: true, license: { provider: 'mock', organizationId: ' org ', sandbox: true } })).toEqual({
      enabled: true,
      license: { provider: 'mock', organizationId: 'org', sandbox: true },
    });
  });
  it('ConnectionStore.ee reads config.json', async () => {
    await writeFile(join(dir, 'c.json'), JSON.stringify({ connections: [], ee: { enabled: true } }));
    expect((await new ConnectionStore(join(dir, 'c.json')).ee()).enabled).toBe(true);
  });
});
