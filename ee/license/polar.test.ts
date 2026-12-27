// SPDX-License-Identifier: Elastic-2.0
import { describe, expect, it } from 'vitest';
import { PolarLicenseProvider, POLAR_API, POLAR_SANDBOX_API } from './polar.ts';
import { createLicenseProvider } from './index.ts';
import { MockLicenseProvider } from './mock.ts';

const KEY = 'POLAR-1234-SECRET-KEY-VALUE';
const ORG = 'org_123';

type Call = { url: string; body: Record<string, unknown> };

function fakeFetch(res: (url: string) => Response | Error): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    const r = res(url);
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  return { fetch: f, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const granted = (extra: Record<string, unknown> = {}) => ({ status: 'granted', expires_at: null, limit_activations: 3, key: KEY, customer: { email: 'x@y.z' }, ...extra });

describe('PolarLicenseProvider', () => {
  it('activate sends only key, label (instance id) and organization id; returns the activation id', async () => {
    const { fetch, calls } = fakeFetch(() => json(200, { id: 'act_1', license_key: granted() }));
    const p = new PolarLicenseProvider({ organizationId: ORG, fetch });
    const r = await p.activate(KEY, 'inst-1');
    expect(r).toEqual({ status: 'valid', entitlement: { expiresAt: null, seats: 3 }, activationId: 'act_1' });
    expect(calls).toEqual([{ url: `${POLAR_API}/v1/customer-portal/license-keys/activate`, body: { key: KEY, label: 'inst-1', organization_id: ORG } }]);
  });

  it('validate passes the activation id and maps status / expiry', async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    let body: unknown = granted({ expires_at: future });
    const { fetch, calls } = fakeFetch(() => json(200, body));
    const p = new PolarLicenseProvider({ organizationId: ORG, fetch, sandbox: true });
    const r = await p.validate(KEY, { instanceId: 'inst-1', activationId: 'act_1' });
    expect(r.status).toBe('valid');
    expect(calls[0]).toEqual({ url: `${POLAR_SANDBOX_API}/v1/customer-portal/license-keys/validate`, body: { key: KEY, activation_id: 'act_1', organization_id: ORG } });
    body = granted({ expires_at: '2020-01-01T00:00:00Z' });
    expect((await p.validate(KEY, { instanceId: 'inst-1' })).status).toBe('expired');
    body = granted({ status: 'revoked' });
    expect((await p.validate(KEY, { instanceId: 'inst-1' })).status).toBe('revoked');
    body = granted({ status: 'disabled' });
    expect((await p.validate(KEY, { instanceId: 'inst-1' })).status).toBe('revoked');
  });

  it('4xx are verdicts, 5xx / 429 / network errors are unreachable (never invalid)', async () => {
    let next: Response | Error = json(404, { error: 'ResourceNotFound', detail: 'Not found' });
    const p = new PolarLicenseProvider({ organizationId: ORG, fetch: fakeFetch(() => next).fetch });
    expect((await p.validate(KEY, { instanceId: 'i' })).status).toBe('invalid');
    next = json(403, { error: 'NotPermitted', detail: 'limit' });
    expect((await p.activate(KEY, 'i')).status).toBe('activation-limit');
    for (const r of [json(502, {}), json(429, {}), new TypeError('fetch failed')]) {
      next = r;
      const v = await p.validate(KEY, { instanceId: 'i' });
      expect(v.status).toBe('unreachable');
      expect(JSON.stringify(v)).not.toContain(KEY);
    }
  });

  it('no organization id → unreachable without any request', async () => {
    const { fetch, calls } = fakeFetch(() => json(200, granted()));
    const p = new PolarLicenseProvider({ organizationId: '', fetch });
    expect((await p.validate(KEY, { instanceId: 'i' })).status).toBe('unreachable');
    expect(calls).toHaveLength(0);
  });

  it('deactivate: 204 ok, no activation → no request', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(null, { status: 204 }));
    const p = new PolarLicenseProvider({ organizationId: ORG, fetch });
    expect(await p.deactivate(KEY, { instanceId: 'i' })).toEqual({ ok: true });
    expect(calls).toHaveLength(0);
    expect(await p.deactivate(KEY, { instanceId: 'i', activationId: 'act_1' })).toEqual({ ok: true });
    expect(calls[0]?.body).toEqual({ key: KEY, activation_id: 'act_1', organization_id: ORG });
  });
});

describe('createLicenseProvider', () => {
  it('picks the provider from config (default polar)', () => {
    expect(createLicenseProvider().id).toBe('polar');
    expect(createLicenseProvider({ provider: 'mock' })).toBeInstanceOf(MockLicenseProvider);
  });
});
