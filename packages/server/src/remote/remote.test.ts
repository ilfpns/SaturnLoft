import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { NetworkInterfaceInfo } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  REMOTE_IDLE_MS,
  REMOTE_IDLE_OFF_MS,
  REMOTE_MAX_AGE_MS,
  REMOTE_PAIR_TTL_MS,
  REMOTE_PENDING_MS,
  REMOTE_TYPED_CODE_ALPHABET,
  REMOTE_TYPED_CODE_LEN,
  REMOTE_WS_REVOKED,
  REMOTE_WS_UNAUTHORIZED,
  SNAPSHOT_LOG_LIMIT,
  normalizeTypedCode,
  type RemoteDevice,
  type RemotePairing,
  type RemoteStatus,
  type ServerMessage,
} from '@oma/shared';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import type { RemoteManager } from './manager.ts';
import { REMOTE_WS_MAX_PAYLOAD, type RemoteListener } from './listener.ts';
import { bindKind, isPhysicalIface, remoteInterfaces, type InterfaceMap } from './net.ts';
import { parseDeviceName, sasCode, uaSummary } from './devices.ts';
import { remoteView } from './view.ts';

const TOKEN = 'sec-token';
const UI = { origin: 'http://127.0.0.1:5173', 'x-oma-session': TOKEN };
const LAN = '192.168.50.10';
const TS = '100.101.1.2';

const iface = (address: string, internal = false): NetworkInterfaceInfo => ({ address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal, cidr: `${address}/24` });

let dir: string;
let app: FastifyInstance | undefined;
let remote: RemoteManager;
let t: number;
let ifaces: InterfaceMap;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-remote-')));
  t = 1_800_000_000_000;
  ifaces = { lo0: [iface('127.0.0.1', true)], en0: [iface(LAN)], utun4: [iface(TS)] };
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function build(config?: object) {
  if (config) await writeFile(join(dir, 'config.json'), JSON.stringify(config));
  const r = await buildApp({
    connections: new ConnectionStore(join(dir, 'config.json')),
    actionRoutes: { sessionToken: TOKEN, origins: new Set([UI.origin]) },
    info: { port: 4317 },
    // never a real interface in tests: the "LAN" address is fake, the socket is loopback on a free port
    remote: { interfaces: () => ifaces, listenOn: () => ({ host: '127.0.0.1', port: 0 }), now: () => t, home: '/Users/alice' },
  });
  app = r.app;
  remote = r.remote;
  return r.app;
}

async function enable(a: FastifyInstance, bind = LAN): Promise<RemoteListener> {
  const res = await a.inject({ method: 'PUT', url: '/api/remote', headers: UI, payload: { enabled: true, bind } });
  expect(res.statusCode, res.body).toBe(200);
  return remote.current!;
}

/** Request against the remote listener with the right Host */
const rq = (l: RemoteListener, url: string, opts: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD'; token?: string; payload?: object; headers?: Record<string, string> } = {}) =>
  l.app.inject({
    method: opts.method ?? 'GET',
    url,
    headers: { host: l.origin.slice(7), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
    ...(opts.payload ? { payload: opts.payload } : {}),
  });

async function pairing(a: FastifyInstance): Promise<RemotePairing> {
  const res = await a.inject({ method: 'POST', url: '/api/remote/pairing', headers: UI });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<RemotePairing>();
}

async function pairDevice(a: FastifyInstance, l: RemoteListener, approve = true): Promise<{ token: string; device: RemoteDevice }> {
  const { code } = await pairing(a);
  const res = await rq(l, '/api/remote/pair', { method: 'POST', payload: { code, deviceName: 'My phone' }, headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit Version/18.0 Mobile Safari/604.1' } });
  expect(res.statusCode, res.body).toBe(200);
  const r = res.json<{ token: string; device: RemoteDevice }>();
  if (approve) expect((await a.inject({ method: 'POST', url: `/api/remote/devices/${r.device.id}/approve`, headers: UI })).statusCode).toBe(200);
  return r;
}

describe('bind targets (M1)', () => {
  it('lists LAN and Tailscale IPv4 only; 100.64/10 is Tailscale only on a Tailscale interface', () => {
    const map: InterfaceMap = {
      lo0: [iface('127.0.0.1', true)],
      en0: [iface('192.168.1.5'), { ...iface('fe80::1'), family: 'IPv6', scopeid: 1 } as NetworkInterfaceInfo],
      en1: [iface('100.70.3.4')], // carrier-grade NAT on Wi-Fi/hotspot
      utun4: [iface('100.101.1.2')],
      tailscale0: [iface('100.64.0.9')],
      eth9: [iface('8.8.8.8'), iface('169.254.1.1'), iface('172.32.0.1'), iface('172.16.0.1'), iface('10.0.0.1')],
    };
    expect(remoteInterfaces(map)).toEqual([
      { name: 'tailscale0', address: '100.64.0.9', kind: 'tailscale', group: 'primary' },
      { name: 'utun4', address: '100.101.1.2', kind: 'tailscale', group: 'primary' },
      { name: 'en0', address: '192.168.1.5', kind: 'lan', group: 'primary' },
      { name: 'en1', address: '100.70.3.4', kind: 'lan', group: 'primary' },
      { name: 'eth9', address: '172.16.0.1', kind: 'lan', group: 'primary' },
      { name: 'eth9', address: '10.0.0.1', kind: 'lan', group: 'primary' },
    ]);
    expect(bindKind('100.70.3.4', map)).toBe('lan');
    for (const bad of ['0.0.0.0', '127.0.0.1', '8.8.8.8', '192.168.1.6', '169.254.1.1', '192.168.01.5', '', '::']) expect(bindKind(bad, map), bad).toBeUndefined();
  });
});

describe('interface classification (bridge100 bug)', () => {
  it('puts Wi-Fi/Ethernet first and folds bridges, VM/container nets and non-Tailscale tunnels under other', () => {
    const map: InterfaceMap = {
      bridge100: [iface('192.168.64.1')], // macOS VM / Internet Sharing
      vmnet8: [iface('172.16.12.1')],
      vboxnet0: [iface('192.168.56.1')],
      docker0: [iface('172.17.0.1')],
      'br-1a2b': [iface('172.18.0.1')],
      utun3: [iface('10.8.0.2')], // corporate VPN (not 100.64/10)
      awdl0: [iface('192.168.200.1')],
      llw0: [iface('192.168.201.1')],
      ap1: [iface('192.168.202.1')],
      en10: [iface('192.168.5.20')],
      en0: [iface('192.168.1.79')],
      wlp2s0: [iface('10.0.0.7')],
      enp3s0: [iface('10.0.1.7')],
      utun7: [iface('100.90.1.1')],
    };
    const list = remoteInterfaces(map);
    expect(list.map((i) => `${i.name}:${i.group}`)).toEqual([
      'utun7:primary',
      'en0:primary',
      'en10:primary',
      'enp3s0:primary',
      'wlp2s0:primary',
      'ap1:other',
      'awdl0:other',
      'br-1a2b:other',
      'bridge100:other',
      'docker0:other',
      'llw0:other',
      'utun3:other',
      'vboxnet0:other',
      'vmnet8:other',
    ]);
    // without Tailscale the first entry is the primary Wi-Fi/Ethernet, never the bridge
    const noTs = { ...map, utun7: [] };
    expect(remoteInterfaces(noTs)[0]).toEqual({ name: 'en0', address: '192.168.1.79', kind: 'lan', group: 'primary' });
    // 'other' addresses stay bindable (the user can still pick one under "Other networks")
    expect(bindKind('192.168.64.1', map)).toBe('lan');
    expect(isPhysicalIface('eth0')).toBe(true);
    expect(isPhysicalIface('enx00e04c680001')).toBe(true);
    expect(isPhysicalIface('wlan0')).toBe(true);
    expect(isPhysicalIface('bridge0')).toBe(false);
    expect(isPhysicalIface('veth12ab')).toBe(false);
    expect(isPhysicalIface('virbr0')).toBe(false);
  });
});

describe('local settings routes', () => {
  it('is off by default and touches no files', async () => {
    const a = await build();
    expect((await a.inject('/api/remote')).json()).toEqual({ settings: { enabled: false, bind: '', port: 4318 }, running: false });
    expect((await a.inject('/api/remote/interfaces')).json<{ interfaces: unknown[] }>().interfaces).toHaveLength(2);
    expect(remote.current).toBeUndefined();
    await expect(stat(join(dir, 'devices.json'))).rejects.toThrow();
    await expect(stat(join(dir, 'config.json'))).rejects.toThrow();
  });

  it('refuses bad bind/port, needs CSRF, and never accepts the remote origin on the local listener (M2)', async () => {
    const a = await build();
    for (const bind of ['0.0.0.0', '127.0.0.1', '8.8.8.8', '192.168.50.11']) {
      const r = await a.inject({ method: 'PUT', url: '/api/remote', headers: UI, payload: { enabled: true, bind } });
      expect(r.statusCode, bind).toBe(400);
      expect(r.json()).toMatchObject({ reason: 'bad-bind' });
    }
    expect((await a.inject({ method: 'PUT', url: '/api/remote', headers: UI, payload: { enabled: true } })).json()).toMatchObject({ reason: 'bad-bind' });
    for (const port of [4317, 80, 70000, 1.5]) expect((await a.inject({ method: 'PUT', url: '/api/remote', headers: UI, payload: { enabled: true, bind: LAN, port } })).json(), String(port)).toMatchObject({ reason: 'bad-port' });
    expect((await a.inject({ method: 'PUT', url: '/api/remote', payload: { enabled: true, bind: LAN } })).statusCode).toBe(403);
    const l = await enable(a);
    // a page served from the phone origin can't pass the loopback gate or the CSRF guard
    expect((await a.inject({ method: 'POST', url: '/api/remote/pairing', headers: { ...UI, origin: l.origin } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'POST', url: '/api/events', headers: { origin: l.origin }, payload: { agentId: 'x', kind: 'idle' } })).statusCode).toBe(403);
    expect((await a.inject({ url: '/api/agents', headers: { host: l.origin.slice(7) } })).statusCode).toBe(403);
  });

  it('enables on a LAN address, reports url + transport, persists to config.json (0600)', async () => {
    const a = await build();
    const l = await enable(a);
    const s = (await a.inject('/api/remote')).json<RemoteStatus>();
    expect(s).toMatchObject({ settings: { enabled: true, bind: LAN, port: 4318 }, running: true, transport: 'lan', url: l.origin });
    expect(JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')).remote).toEqual({ enabled: true, bind: LAN, port: 4318 });
    expect((await stat(join(dir, 'config.json'))).mode & 0o777).toBe(0o600);
    await enable(a, TS);
    expect((await a.inject('/api/remote')).json()).toMatchObject({ transport: 'tailscale' });
  });

  it('does not reopen after a restart even when saved as on (S1)', async () => {
    const a = await build({ remote: { enabled: true, bind: LAN, port: 4318 } });
    expect((await a.inject('/api/remote')).json()).toEqual({ settings: { enabled: true, bind: LAN, port: 4318 }, running: false, error: 'paused-after-restart' });
    expect(remote.current).toBeUndefined();
  });

  it('pairing needs a running listener', async () => {
    const a = await build();
    const r = await a.inject({ method: 'POST', url: '/api/remote/pairing', headers: UI });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ reason: 'not-running' });
  });
});

describe('pairing (M3, M4, M8)', () => {
  it('pairs a pending device with SAS, IP and UA summary; the token is never stored', async () => {
    const a = await build();
    const l = await enable(a);
    const p = await pairing(a);
    expect(p.url).toBe(`${l.origin}/pair#c=${p.code}`);
    expect(Buffer.from(p.code, 'base64url')).toHaveLength(16);
    expect(p.expiresAt).toBe(t + REMOTE_PAIR_TTL_MS);
    const { token, device } = await pairDevice(a, l, false);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(device).toMatchObject({ name: 'My phone', role: 'view', status: 'pending', agent: 'iPhone · Safari', transport: 'lan', ip: '127.0.0.1' });
    expect(device.sas).toMatch(/^\d{6}$/);
    expect(device.expiresAt).toBe(t + REMOTE_PENDING_MS);
    const listed = (await a.inject('/api/remote/devices')).json<{ devices: RemoteDevice[] }>().devices;
    expect(listed).toEqual([device]);
    const file = await readFile(join(dir, 'devices.json'), 'utf8');
    expect(file).not.toContain(token);
    expect((await stat(join(dir, 'devices.json'))).mode & 0o777).toBe(0o600);
    // phone sees the same digits while waiting
    expect((await rq(l, '/api/remote/me', { token })).json()).toEqual({ device });
  });

  it('code is single use (burned when presented, even on failure), expires after 120 s, one active at a time', async () => {
    const a = await build();
    const l = await enable(a);
    const pair = (code: string, deviceName: unknown = 'p') => rq(l, '/api/remote/pair', { method: 'POST', payload: { code, deviceName } });
    const c1 = await pairing(a);
    expect((await pair(c1.code, '‮\u0007')).json()).toMatchObject({ reason: 'bad-name' });
    const again = await pair(c1.code);
    expect(again.statusCode).toBe(410);
    expect(again.json()).toMatchObject({ reason: 'code-used' });
    // a newer code replaces the older one
    const c2 = await pairing(a);
    const c3 = await pairing(a);
    expect((await pair(c2.code)).statusCode).toBe(400);
    expect((await pair('wrong')).statusCode).toBe(400);
    // a wrong guess doesn't burn the active code — but expiry does
    t += REMOTE_PAIR_TTL_MS;
    expect((await pair(c3.code)).json()).toMatchObject({ reason: 'bad-code' });
    expect((await a.inject('/api/remote/devices')).json()).toEqual({ devices: [] });
  });

  it('typed code pairs the same way; presenting either form burns both', async () => {
    const a = await build();
    const l = await enable(a);
    const pair = (code: string, deviceName: unknown = 'p') => rq(l, '/api/remote/pair', { method: 'POST', payload: { code, deviceName } });
    const c1 = await pairing(a);
    expect(c1.typedCode).toMatch(new RegExp(`^[${REMOTE_TYPED_CODE_ALPHABET}]{${REMOTE_TYPED_CODE_LEN}}$`));
    expect(c1.url).not.toContain(c1.typedCode);
    // dash, spaces and lower case are accepted
    const typed = `${c1.typedCode.slice(0, 4).toLowerCase()}- ${c1.typedCode.slice(4)}`;
    const ok = await pair(typed);
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ device: RemoteDevice }>().device.status).toBe('pending');
    // the QR form of the same pairing is gone too (and vice versa)
    expect((await pair(c1.code)).json()).toMatchObject({ reason: 'code-used' });
    expect((await pair(c1.typedCode)).json()).toMatchObject({ reason: 'code-used' });
    const c2 = await pairing(a);
    expect((await pair(c2.code)).statusCode).toBe(200);
    expect((await pair(c2.typedCode)).json()).toMatchObject({ reason: 'code-used' });
    // typed codes expire with the pairing; a newer pairing replaces the older typed code
    t += 60_000; // rate window
    const c3 = await pairing(a);
    const c4 = await pairing(a);
    expect((await pair(c3.typedCode)).json()).toMatchObject({ reason: 'bad-code' });
    t += REMOTE_PAIR_TTL_MS;
    expect((await pair(c4.typedCode)).json()).toMatchObject({ reason: 'bad-code' });
    expect(normalizeTypedCode('abcd 2345')).toBe('ABCD2345');
    expect(normalizeTypedCode('ABCD234O')).toBeNull();
    expect(normalizeTypedCode('ABCD234')).toBeNull();
  });

  it('rate-limits pair attempts to 5/min per IP', async () => {
    const a = await build();
    const l = await enable(a);
    for (let i = 0; i < 5; i++) expect((await rq(l, '/api/remote/pair', { method: 'POST', payload: { code: 'x', deviceName: 'p' } })).statusCode).toBe(400);
    expect((await rq(l, '/api/remote/pair', { method: 'POST', payload: { code: 'x', deviceName: 'p' } })).statusCode).toBe(429);
    t += 60_000;
    expect((await rq(l, '/api/remote/pair', { method: 'POST', payload: { code: 'x', deviceName: 'p' } })).statusCode).toBe(400);
  });

  it('caps the pair body at 1 KB and cleans device names', async () => {
    const a = await build();
    const l = await enable(a);
    expect((await rq(l, '/api/remote/pair', { method: 'POST', payload: { code: 'x', deviceName: 'p'.repeat(2000) } })).statusCode).toBe(413);
    expect(parseDeviceName('  Sehyeon‮’s\u0000 phone\u0085 ')).toBe('Sehyeon’s phone');
    expect(parseDeviceName('x'.repeat(41))).toBeUndefined();
    expect(parseDeviceName('⁦⁩')).toBeUndefined();
    expect(uaSummary('Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(sasCode('00000001'.padEnd(64, '0'))).toBe('000001');
  });

  it('deletes a pending device after 10 min; deny deletes it at once', async () => {
    const a = await build();
    const l = await enable(a);
    const one = await pairDevice(a, l, false);
    t += REMOTE_PENDING_MS;
    expect((await rq(l, '/api/remote/me', { token: one.token })).statusCode).toBe(401);
    expect((await a.inject('/api/remote/devices')).json()).toEqual({ devices: [] });
    const two = await pairDevice(a, l, false);
    expect((await a.inject({ method: 'DELETE', url: `/api/remote/devices/${two.device.id}`, headers: UI })).json()).toEqual({ ok: true });
    expect((await rq(l, '/api/remote/me', { token: two.token })).statusCode).toBe(401);
  });
});

describe('remote auth', () => {
  it('pending is rejected; approved reads; revoked / idle / absolute-expired tokens are rejected', async () => {
    const a = await build();
    const l = await enable(a);
    const { token, device } = await pairDevice(a, l, false);
    const pend = await rq(l, '/api/agents', { token });
    expect(pend.statusCode).toBe(403);
    expect(pend.json()).toMatchObject({ reason: 'pending' });
    await a.inject({ method: 'POST', url: `/api/remote/devices/${device.id}/approve`, headers: UI });
    const ok = await rq(l, '/api/agents', { token });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.json()).toEqual({ agents: [], tasks: [] });
    expect((await rq(l, '/api/agents')).statusCode).toBe(401);
    expect((await rq(l, '/api/agents', { token: `${token}x` })).statusCode).toBe(401);
    // idle 30 d
    t += REMOTE_IDLE_MS;
    expect((await rq(l, '/api/agents', { token })).statusCode).toBe(401);
    // absolute 90 d, even when used daily
    const b = await pairDevice(a, l);
    for (let d = 0; d < 89; d++) {
      t += 86_400_000;
      expect((await rq(l, '/api/health', { token: b.token })).statusCode, `day ${d}`).toBe(200);
    }
    t += REMOTE_MAX_AGE_MS - 89 * 86_400_000;
    expect((await rq(l, '/api/health', { token: b.token })).statusCode).toBe(401);
    // revoke
    const c = await pairDevice(a, l);
    expect((await a.inject({ method: 'DELETE', url: `/api/remote/devices/${c.device.id}`, headers: UI })).statusCode).toBe(200);
    expect((await rq(l, '/api/health', { token: c.token })).statusCode).toBe(401);
  });

  it('rename / approve unknown / revoke-all', async () => {
    const a = await build();
    const l = await enable(a);
    const { token, device } = await pairDevice(a, l);
    expect((await a.inject({ method: 'PATCH', url: `/api/remote/devices/${device.id}`, headers: UI, payload: { name: 'iPad' } })).json()).toMatchObject({ device: { name: 'iPad' } });
    expect((await a.inject({ method: 'PATCH', url: `/api/remote/devices/${device.id}`, headers: UI, payload: { name: '' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/api/remote/devices/nope/approve', headers: UI })).statusCode).toBe(404);
    expect((await a.inject({ method: 'POST', url: '/api/remote/revoke-all', headers: UI })).json()).toEqual({ ok: true, revoked: 1 });
    expect((await rq(l, '/api/health', { token })).statusCode).toBe(401);
  });

  it('checks Host and Origin exactly', async () => {
    const a = await build();
    const l = await enable(a);
    const { token } = await pairDevice(a, l);
    expect((await rq(l, '/api/health', { token, headers: { host: '127.0.0.1:4318' } })).statusCode).toBe(403);
    expect((await rq(l, '/api/health', { token, headers: { host: `evil.example:${l.origin.split(':')[2]}` } })).statusCode).toBe(403);
    expect((await rq(l, '/api/health', { token, headers: { origin: 'http://127.0.0.1:5173' } })).statusCode).toBe(403);
    expect((await rq(l, '/api/health', { token, headers: { origin: l.origin } })).statusCode).toBe(200);
  });

  it('rate-limits bad bearer tokens to 20/min per IP and logs the failures', async () => {
    const a = await build();
    const l = await enable(a);
    const { token } = await pairDevice(a, l);
    for (let i = 0; i < 20; i++) expect((await rq(l, '/api/health', { token: `bad${i}` })).statusCode).toBe(401);
    expect((await rq(l, '/api/health', { token })).statusCode).toBe(429);
    t += 60_000;
    expect((await rq(l, '/api/health', { token })).statusCode).toBe(200);
    const log = (await a.inject('/api/remote/log')).json<{ entries: { status: number }[] }>().entries;
    expect(log.filter((e) => e.status === 401)).toHaveLength(20);
  });
});

describe('remote allowlist (M6)', () => {
  it('registers exactly the golden route list', async () => {
    const a = await build();
    const l = await enable(a);
    expect([...l.routes].sort()).toEqual(
      [
        'POST /api/remote/pair',
        'GET /api/remote/me',
        'GET /api/health',
        'GET /api/info',
        'GET /api/agents',
        'GET /api/tasks',
        'GET /api/repos',
        'GET /api/repos/:officeId',
        'GET /api/offices/:id/harness',
        'GET /api/offices/:id/tasks',
        'GET /api/offices/:id/gates',
        'GET /api/offices/:id/conflicts',
        'GET /ws',
      ].sort(),
    );
  });

  it('non-listed GETs are 404 and mutations are 405 remotely, while still working locally', async () => {
    const a = await build();
    const l = await enable(a);
    const { token } = await pairDevice(a, l);
    for (const url of [
      '/api/session',
      '/api/system',
      '/api/diagnostics',
      '/api/sources',
      '/api/connections',
      '/api/license',
      '/api/herdr',
      '/api/skills/oma-agent',
      '/api/agents/a/log',
      '/api/repos/x/diff?path=a',
      '/api/repos/x/commits/abc',
      '/api/repos/x/actions',
      '/api/offices/x/roles',
      '/api/offices/x/autostart/plan',
      '/api/offices/x/harness/prefix-check',
      '/api/offices/x/tasks/t/files',
      '/api/remote',
      '/api/remote/devices',
      '/api/remote/log',
      '/api/remote/interfaces',
      '/api/agents/../session',
      '/api/repos/%2e%2e%2fsession',
    ]) {
      const r = await rq(l, url, { token });
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).not.toContain(TOKEN);
    }
    for (const [method, url] of [
      ['POST', '/api/events'],
      ['POST', '/api/hooks/claude'],
      ['PUT', '/api/tasks'],
      ['DELETE', '/api/tasks'],
      ['POST', '/api/goals'],
      ['PUT', '/api/remote'],
      ['POST', '/api/remote/pairing'],
      ['POST', '/api/offices/x/goals'],
      ['PATCH', '/api/offices/x/tasks/t'],
      ['HEAD', '/api/agents'],
    ] as const) {
      expect((await rq(l, url, { method, token, payload: method === 'HEAD' ? undefined : {} })).statusCode, `${method} ${url}`).toBe(405);
    }
    // locally unchanged
    expect((await a.inject('/api/session')).json()).toEqual({ token: TOKEN });
    expect((await a.inject({ method: 'POST', url: '/api/events', payload: { agentId: 'x', kind: 'idle' } })).statusCode).toBe(200);
    expect((await a.inject('/api/system')).statusCode).toBe(200);
    // …and the new agent shows up remotely
    expect((await rq(l, '/api/agents', { token })).json<{ agents: { id: string }[] }>().agents.map((x) => x.id)).toEqual(['x']);
  });

  it('access log: route pattern, device, status — no query, no token (0600)', async () => {
    const a = await build();
    const l = await enable(a);
    const { token, device } = await pairDevice(a, l);
    await rq(l, '/api/offices/abc/tasks?secret=1', { token });
    const entries = (await a.inject('/api/remote/log?limit=2')).json<{ entries: unknown[] }>().entries;
    expect(entries[0]).toEqual({ ts: t, deviceId: device.id, ip: '127.0.0.1', method: 'GET', route: '/api/offices/:id/tasks', status: 404 });
    const raw = await readFile(join(dir, 'remote-access.log'), 'utf8');
    expect(raw).not.toContain('secret');
    expect(raw).not.toContain(token);
    expect(raw).not.toContain('abc');
    expect((await stat(join(dir, 'remote-access.log'))).mode & 0o777).toBe(0o600);
  });
});

describe('remote payload filter (M7, S5)', () => {
  it('redacts secrets and strips absolute paths', () => {
    const v = remoteView(
      { office: { id: 'o1', name: 'repo', path: '/Users/alice/work/repo' }, cwd: '/Users/alice/x', files: [{ path: 'src/a.ts' }], log: [{ text: 'read /Users/alice/work/repo/.env sk-ant-aaaaaaaaaaaaaaaaaaaaaaaa' }] },
      '/Users/alice',
    );
    expect(v).toEqual({ office: { id: 'o1', name: 'repo', path: 'repo' }, cwd: 'x', files: [{ path: 'src/a.ts' }], log: [{ text: 'read ~/work/repo/.env «redacted»' }] });
  });

  it('applies to REST answers', async () => {
    const a = await build();
    const l = await enable(a);
    const { token } = await pairDevice(a, l);
    const info = (await rq(l, '/api/info', { token })).json<{ actionsLogPath: string }>();
    expect(info.actionsLogPath).not.toContain('/');
  });
});

describe('remote WebSocket (M5)', () => {
  const open = async (l: RemoteListener, headers: Record<string, string> = {}) => {
    const msgs: ServerMessage[] = [];
    let closed: number | undefined;
    const ws = await l.app.injectWS('/ws', { headers: { host: l.origin.slice(7), origin: l.origin, ...headers } }, {
      onInit: (s) => {
        s.on('message', (d: Buffer) => msgs.push(JSON.parse(d.toString()) as ServerMessage));
        s.on('close', (code: number) => (closed = code));
      },
    });
    return { ws, msgs, closed: () => closed };
  };

  it('needs the phone Origin on the upgrade', async () => {
    const a = await build();
    const l = await enable(a);
    await expect(l.app.injectWS('/ws', { headers: { host: l.origin.slice(7) } })).rejects.toThrow(/403/);
    await expect(l.app.injectWS('/ws', { headers: { host: l.origin.slice(7), origin: 'http://127.0.0.1:5173' } })).rejects.toThrow(/403/);
  });

  it('sends nothing before auth; a bad token is closed 4401', async () => {
    const a = await build();
    const l = await enable(a);
    const s = await open(l);
    await new Promise((r) => setTimeout(r, 50));
    expect(s.msgs).toEqual([]);
    s.ws.send(JSON.stringify({ type: 'auth', token: 'nope' }));
    await vi.waitFor(() => expect(s.closed()).toBe(REMOTE_WS_UNAUTHORIZED));
    expect(s.msgs).toEqual([]);
  });

  it('closes a socket that never authenticates after 5 s, without a frame', async () => {
    const a = await build();
    const l = await enable(a);
    const s = await open(l);
    await vi.waitFor(() => expect(s.closed()).toBe(REMOTE_WS_UNAUTHORIZED), { timeout: 7000 });
    expect(s.msgs).toEqual([]);
  });

  it('streams after auth; revoke closes 4410; local-only status messages never reach phones', async () => {
    const a = await build();
    const l = await enable(a);
    const { token, device } = await pairDevice(a, l);
    const s = await open(l);
    s.ws.send(JSON.stringify({ type: 'auth', token }));
    await vi.waitFor(() => expect(s.msgs[0]?.type).toBe('snapshot'));
    await a.inject({ method: 'POST', url: '/api/events', payload: { agentId: 'y', kind: 'idle' } });
    await vi.waitFor(() => expect(s.msgs.some((m) => m.type === 'agent')).toBe(true));
    await a.inject({ method: 'POST', url: `/api/remote/devices/${device.id}/approve`, headers: UI });
    await a.inject({ method: 'DELETE', url: `/api/remote/devices/${device.id}`, headers: UI });
    await vi.waitFor(() => expect(s.closed()).toBe(REMOTE_WS_REVOKED));
    expect(s.msgs.some((m) => m.type === 'remote')).toBe(false);
  });

  it('kill switch: turning off drops sockets and closes the listener', async () => {
    const a = await build();
    const l = await enable(a);
    const { token } = await pairDevice(a, l);
    const s = await open(l);
    s.ws.send(JSON.stringify({ type: 'auth', token }));
    await vi.waitFor(() => expect(s.msgs[0]?.type).toBe('snapshot'));
    const port = Number(l.origin.split(':')[2]);
    // the real loopback socket answers before…
    const hit = () =>
      new Promise<number>((resolve, reject) => {
        const r = request({ host: '127.0.0.1', port, path: '/api/health', headers: { host: `${LAN}:${port}`, authorization: `Bearer ${token}` } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', reject);
        r.end();
      });
    expect(await hit()).toBe(200);
    const off = await a.inject({ method: 'PUT', url: '/api/remote', headers: UI, payload: { enabled: false } });
    expect(off.json()).toMatchObject({ running: false, settings: { enabled: false } });
    await vi.waitFor(() => expect(s.closed()).toBe(REMOTE_WS_REVOKED));
    // …and is gone after
    await expect(hit()).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe('auto-off (S1, S2)', () => {
  it('closes when the bind address disappears or changes kind', async () => {
    const a = await build();
    await enable(a);
    ifaces = { en0: [iface('192.168.60.1')] };
    await remote.check();
    expect((await a.inject('/api/remote')).json()).toMatchObject({ running: false, error: 'network-changed' });
  });

  it('turns off after 12 h without an authenticated request', async () => {
    const a = await build();
    const l = await enable(a);
    const { token } = await pairDevice(a, l);
    t += REMOTE_IDLE_OFF_MS - 1000;
    expect((await rq(l, '/api/health', { token })).statusCode).toBe(200);
    t += REMOTE_IDLE_OFF_MS - 1000;
    await remote.check();
    expect(remote.current).toBeDefined();
    t += 1000;
    await remote.check();
    expect((await a.inject('/api/remote')).json()).toMatchObject({ running: false, error: 'idle-off', settings: { enabled: false } });
  });
});

describe('sec-16 hardening', () => {
  it('F1: remote GET /api/agents carries only the last SNAPSHOT_LOG_LIMIT activity lines (not the full 500-line log)', async () => {
    const a = await build();
    const l = await enable(a);
    const { token } = await pairDevice(a, l);
    for (let i = 0; i < 150; i++) await a.inject({ method: 'POST', url: '/api/events', payload: { agentId: 'x', kind: 'tool', detail: `step ${i}` } });
    const local = (await a.inject({ method: 'GET', url: '/api/agents' })).json<{ agents: { log: { detail?: string }[] }[] }>();
    expect(local.agents[0]!.log.length).toBeGreaterThan(SNAPSHOT_LOG_LIMIT);
    const res = await rq(l, '/api/agents', { token });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ agents: { log: { detail?: string }[] }[]; tasks: unknown[] }>();
    expect(body.agents[0]!.log).toHaveLength(SNAPSHOT_LOG_LIMIT);
    expect(body.agents[0]!.log.at(-1)!.detail).toBe('step 149');
    expect(Array.isArray(body.tasks)).toBe(true);
  });

  it('F2: an oversized WS frame is refused (1009) before auth, without a data frame', async () => {
    const a = await build();
    const l = await enable(a);
    const msgs: unknown[] = [];
    let closed: number | undefined;
    const ws = await l.app.injectWS('/ws', { headers: { host: l.origin.slice(7), origin: l.origin } }, {
      onInit: (s) => {
        s.on('message', (d: Buffer) => msgs.push(d));
        s.on('close', (c: number) => (closed = c));
      },
    });
    ws.send('x'.repeat(REMOTE_WS_MAX_PAYLOAD + 1));
    await vi.waitFor(() => expect(closed).toBe(1009));
    expect(msgs).toEqual([]);
  });
});
