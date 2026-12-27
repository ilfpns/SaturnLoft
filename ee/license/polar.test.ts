// SPDX-License-Identifier: Elastic-2.0
import { describe, expect, it } from 'vitest';
import { PolarLicenseProvider, POLAR_API, POLAR_SANDBOX_API } from './polar.ts';
import { createLicenseProvider, DisabledMockLicenseProvider, mockProviderAllowed, polarVerdict } from './index.ts';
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

  it('sec-5: never follows redirects (a 307/308 would re-send the key to another host)', async () => {
    let init: RequestInit | undefined;
    const p = new PolarLicenseProvider({
      organizationId: ORG,
      fetch: (async (_u: string, i?: RequestInit) => {
        init = i;
        return json(200, granted());
      }) as typeof fetch,
    });
    await p.validate(KEY, { instanceId: 'i' });
    expect(init?.redirect).toBe('error');
    // real fetch with redirect:'error' rejects on a redirect → unreachable
    const viaReal = new PolarLicenseProvider({ organizationId: ORG, fetch: fakeFetch(() => new TypeError('fetch failed')).fetch });
    expect((await viaReal.validate(KEY, { instanceId: 'i' })).status).toBe('unreachable');
  });

  it('sec-5: non-verdict statuses and non-object 200 bodies are unreachable, not invalid', async () => {
    let next: Response = json(200, {});
    const p = new PolarLicenseProvider({ organizationId: ORG, fetch: fakeFetch(() => next).fetch });
    for (const r of [
      new Response(null, { status: 307, headers: { location: 'https://evil.example/' } }),
      json(401, {}),
      json(407, {}),
      json(408, {}),
      new Response('<html>blocked by proxy</html>', { status: 200 }),
      json(200, null),
      json(200, []),
    ]) {
      next = r;
      expect((await p.validate(KEY, { instanceId: 'i' })).status).toBe('unreachable');
    }
    for (const s of [400, 404, 422]) {
      next = json(s, {});
      expect((await p.validate(KEY, { instanceId: 'i' })).status).toBe('invalid');
    }
  });

  it('sec-5: an unreadable expires_at fails closed (invalid), absent/null still means no expiry', async () => {
    for (const expires_at of ['not a date', '', 12345, true, {}, []]) {
      expect(polarVerdict({ status: 'granted', expires_at })).toEqual({ status: 'invalid', detail: 'unreadable expiry date' });
    }
    expect(polarVerdict({ status: 'granted', expires_at: null })).toMatchObject({ status: 'valid', entitlement: { expiresAt: null } });
    expect(polarVerdict({ status: 'granted' })).toMatchObject({ status: 'valid', entitlement: { expiresAt: null } });
    const p = new PolarLicenseProvider({ organizationId: ORG, fetch: fakeFetch(() => json(200, granted({ expires_at: 'garbage' }))).fetch });
    expect((await p.validate(KEY, { instanceId: 'i' })).status).toBe('invalid');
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

  it('sec-5: mock only with NODE_ENV=test or OMA_EE_DEV=1; otherwise every key is invalid, no network', async () => {
    expect(mockProviderAllowed({ NODE_ENV: 'test' })).toBe(true);
    expect(mockProviderAllowed({ OMA_EE_DEV: '1' })).toBe(true);
    for (const env of [{}, { NODE_ENV: 'production' }, { NODE_ENV: 'development' }, { OMA_EE_DEV: 'true' }, { OMA_EE_DEV: '0' }]) {
      expect(mockProviderAllowed(env)).toBe(false);
    }
    expect(createLicenseProvider({ provider: 'mock' }, undefined, { OMA_EE_DEV: '1' })).toBeInstanceOf(MockLicenseProvider);
    const { fetch, calls } = fakeFetch(() => json(200, granted()));
    const p = createLicenseProvider({ provider: 'mock' }, fetch, { NODE_ENV: 'production' });
    expect(p).toBeInstanceOf(DisabledMockLicenseProvider);
    for (const key of ['MOCK-VALID-1', 'MOCK-OFFLINE-1', 'anything']) {
      expect((await p.activate(key, 'i')).status).toBe('invalid');
      expect((await p.validate(key, { instanceId: 'i' })).status).toBe('invalid');
    }
    expect(await p.deactivate('MOCK-VALID-1', { instanceId: 'i', activationId: 'a' })).toEqual({ ok: true });
    expect(calls).toHaveLength(0);
  });
});
