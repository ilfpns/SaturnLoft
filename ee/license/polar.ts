// SPDX-License-Identifier: Elastic-2.0
import type { Entitlement, LicenseCheck, LicenseInstance, LicenseProvider } from './types.ts';

/**
 * Polar license keys via the public customer-portal endpoints (no auth, meant for desktop/public clients):
 *   POST /v1/customer-portal/license-keys/activate   { key, organization_id, label }            → { id, license_key }
 *   POST /v1/customer-portal/license-keys/validate   { key, organization_id, activation_id? }   → ValidatedLicenseKey
 *   POST /v1/customer-portal/license-keys/deactivate { key, organization_id, activation_id }    → 204
 * The activation label is the random instance id. Nothing else is sent.
 */
export const POLAR_API = 'https://api.polar.sh';
export const POLAR_SANDBOX_API = 'https://sandbox-api.polar.sh';

export interface PolarOptions {
  organizationId: string;
  sandbox?: boolean;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** The fields we read from Polar's LicenseKeyRead / ValidatedLicenseKey */
interface PolarKey {
  status?: unknown;
  expires_at?: unknown;
  limit_activations?: unknown;
}

const iso = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};

/** Polar key → verdict. `granted` + not past expires_at = valid */
export function polarVerdict(k: PolarKey, now = Date.now()): LicenseCheck {
  if (k.status === 'revoked' || k.status === 'disabled') return { status: 'revoked' };
  if (k.status !== 'granted') return { status: 'invalid', detail: 'unknown key status' };
  // an expiry we can't read fails closed (absent/null = no expiry; anything else must parse)
  if (k.expires_at !== undefined && k.expires_at !== null && iso(k.expires_at) === null) return { status: 'invalid', detail: 'unreadable expiry date' };
  const entitlement: Entitlement = {
    expiresAt: iso(k.expires_at),
    seats: typeof k.limit_activations === 'number' ? k.limit_activations : null,
  };
  if (entitlement.expiresAt !== null && entitlement.expiresAt <= now) return { status: 'expired' };
  return { status: 'valid', entitlement };
}

/** 4xx answers that are a verdict on the key: 400/422 malformed key, 403 activation limit, 404 no such key/activation */
const VERDICT_4XX = new Set([400, 403, 404, 422]);

export class PolarLicenseProvider implements LicenseProvider {
  readonly id = 'polar';
  private readonly base: string;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: PolarOptions) {
    this.base = opts.sandbox ? POLAR_SANDBOX_API : POLAR_API;
    this.fetch = opts.fetch ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  /** POST JSON. Network errors / 5xx / 429 → unreachable (never a verdict on the key). Error text never includes the key. */
  private async post(path: string, body: Record<string, unknown>): Promise<{ status: number; json: unknown } | { unreachable: string }> {
    if (!this.opts.organizationId) return { unreachable: 'license provider not configured (organization id missing)' };
    try {
      const res = await this.fetch(`${this.base}/v1/customer-portal/license-keys/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ ...body, organization_id: this.opts.organizationId }),
        signal: AbortSignal.timeout(this.timeoutMs),
        // never follow redirects: a 307/308 would re-send the key in the body to whatever host Location names
        redirect: 'error',
      });
      // only 2xx and the 4xx codes Polar uses for a verdict count; anything else (3xx, 401, 407 proxy, 408, 429, 5xx) says nothing about the key
      if (!(res.status >= 200 && res.status < 300) && !VERDICT_4XX.has(res.status)) return { unreachable: `license server HTTP ${res.status}` };
      const json = res.status === 204 ? null : await res.json().catch(() => undefined);
      // a 200 that isn't a JSON object (captive portal / TLS-inspecting proxy page) is not a verdict either
      if (res.status === 200 && (typeof json !== 'object' || json === null || Array.isArray(json))) return { unreachable: 'license server sent an unexpected response' };
      return { status: res.status, json };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      return { unreachable: name === 'TimeoutError' || name === 'AbortError' ? 'license server timed out' : 'license server unreachable' };
    }
  }

  /** 4xx → verdict. 404 = no such key, 403 = activation limit reached (activate), 422/400 = malformed key */
  private failure(status: number): LicenseCheck {
    if (status === 403) return { status: 'activation-limit' };
    return { status: 'invalid', detail: `HTTP ${status}` };
  }

  async activate(key: string, instanceId: string): Promise<LicenseCheck> {
    const r = await this.post('activate', { key, label: instanceId });
    if ('unreachable' in r) return { status: 'unreachable', detail: r.unreachable };
    if (r.status !== 200) return this.failure(r.status);
    const j = (r.json ?? {}) as { id?: unknown; license_key?: PolarKey };
    const v = polarVerdict(j.license_key ?? {});
    return v.status === 'valid' && typeof j.id === 'string' ? { ...v, activationId: j.id } : v;
  }

  async validate(key: string, instance: LicenseInstance): Promise<LicenseCheck> {
    const r = await this.post('validate', { key, ...(instance.activationId ? { activation_id: instance.activationId } : {}) });
    if ('unreachable' in r) return { status: 'unreachable', detail: r.unreachable };
    if (r.status !== 200) return this.failure(r.status);
    return polarVerdict((r.json ?? {}) as PolarKey);
  }

  async deactivate(key: string, instance: LicenseInstance): Promise<{ ok: boolean; detail?: string }> {
    if (!instance.activationId) return { ok: true };
    const r = await this.post('deactivate', { key, activation_id: instance.activationId });
    if ('unreachable' in r) return { ok: false, detail: r.unreachable };
    return r.status === 204 || r.status === 200 || r.status === 404 ? { ok: true } : { ok: false, detail: `HTTP ${r.status}` };
  }
}
