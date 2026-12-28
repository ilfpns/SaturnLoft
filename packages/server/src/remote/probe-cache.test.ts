import { mkdtemp, realpath, rm } from 'node:fs/promises';
import type { NetworkInterfaceInfo } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { RemoteInterface } from '@oma/shared';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';

/**
 * sec-18 L1: GET /api/remote/interfaces carries no Origin when a cross-site page fires it (img / no-cors fetch), so the
 * local gate lets it through. It must not spawn `tailscale` / `networksetup` per request: lookups are shared and cached.
 */
const iface = (address: string): NetworkInterfaceInfo => ({ address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: `${address}/24` });

let dir: string;
let app: FastifyInstance | undefined;
let t: number;
let tsIps: string[] | undefined;
let tsCalls: number;
let ssidCalls: number;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-probe-cache-')));
  t = 1_800_000_000_000;
  tsIps = undefined;
  tsCalls = 0;
  ssidCalls = 0;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function build(): Promise<FastifyInstance> {
  const r = await buildApp({
    connections: new ConnectionStore(join(dir, 'config.json')),
    actionRoutes: { sessionToken: 'sec-token', origins: new Set(['http://127.0.0.1:5173']) },
    info: { port: 4317 },
    remote: {
      interfaces: () => ({ en0: [iface('192.168.50.10')], utun4: [iface('100.101.1.2')] }),
      listenOn: () => ({ host: '127.0.0.1', port: 0 }),
      now: () => t,
      home: '/Users/alice',
      tailscaleIps: async () => {
        tsCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return tsIps;
      },
      wifiSsid: async () => {
        ssidCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return 'Home';
      },
    },
  });
  app = r.app;
  return r.app;
}

const burst = (a: FastifyInstance, n: number) =>
  Promise.all(Array.from({ length: n }, () => a.inject({ method: 'GET', url: '/api/remote/interfaces', headers: { host: '127.0.0.1:4317' } })));

describe('sec-18 L1: interface probes are shared and cached', () => {
  it('a burst of origin-less requests runs each OS probe once', async () => {
    const a = await build();
    const rs = await burst(a, 40);
    expect(rs.every((r) => r.statusCode === 200)).toBe(true);
    const list = rs[0]!.json<{ interfaces: RemoteInterface[] }>().interfaces;
    expect(list.find((i) => i.name === 'en0')?.ssid).toBe('Home');
    // CLI missing: the utun address stays unconfirmed (not Tailscale)
    expect(list.find((i) => i.name === 'utun4')?.kind).toBe('lan');
    expect([tsCalls, ssidCalls]).toEqual([1, 1]);
    // a failed Tailscale probe is not retried right away; the SSID answer is reused
    await burst(a, 10);
    expect([tsCalls, ssidCalls]).toEqual([1, 1]);
  });

  it('probes again after the cache windows; a confirmed Tailscale address is picked up', async () => {
    const a = await build();
    await burst(a, 5);
    tsIps = ['100.101.1.2'];
    t += 5_000;
    const r = (await burst(a, 5))[0]!.json<{ interfaces: RemoteInterface[] }>().interfaces;
    expect(tsCalls).toBe(2);
    expect(r.find((i) => i.name === 'utun4')?.kind).toBe('tailscale');
    t += 10_000;
    await burst(a, 5);
    expect(ssidCalls).toBe(2);
    expect(tsCalls).toBe(2); // success cached 30 s
  });
});
