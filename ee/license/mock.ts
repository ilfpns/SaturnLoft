// SPDX-License-Identifier: Elastic-2.0
import type { LicenseCheck, LicenseInstance, LicenseProvider } from './types.ts';

const DAY = 86_400_000;

/**
 * Offline provider for tests and local dev (`ee.license.provider: "mock"`; only with NODE_ENV=test or OMA_EE_DEV=1,
 * see `createLicenseProvider`). Never touches the network.
 * Verdict by key prefix: MOCK-VALID… (1 year), MOCK-EXPIRED…, MOCK-REVOKED…, MOCK-FULL… (activation limit),
 * MOCK-OFFLINE… (always unreachable); anything else is invalid. Tests can flip `online` or override `verdict`.
 */
export class MockLicenseProvider implements LicenseProvider {
  readonly id = 'mock';
  /** false = every call is `unreachable` */
  online = true;
  /** Calls seen (keys included — test-only object, never logged) */
  readonly calls: { op: 'activate' | 'validate' | 'deactivate'; key: string; instanceId: string }[] = [];

  constructor(private readonly opts: { verdict?: (key: string) => LicenseCheck; now?: () => number } = {}) {}

  private check(key: string): LicenseCheck {
    if (!this.online || key.startsWith('MOCK-OFFLINE')) return { status: 'unreachable', detail: 'mock: offline' };
    if (this.opts.verdict) return this.opts.verdict(key);
    const now = this.opts.now?.() ?? Date.now();
    if (key.startsWith('MOCK-VALID')) return { status: 'valid', entitlement: { expiresAt: now + 365 * DAY, seats: 5 } };
    if (key.startsWith('MOCK-EXPIRED')) return { status: 'expired' };
    if (key.startsWith('MOCK-REVOKED')) return { status: 'revoked' };
    if (key.startsWith('MOCK-FULL')) return { status: 'activation-limit' };
    return { status: 'invalid' };
  }

  async activate(key: string, instanceId: string): Promise<LicenseCheck> {
    this.calls.push({ op: 'activate', key, instanceId });
    const r = this.check(key);
    return r.status === 'valid' ? { ...r, activationId: `act-${instanceId.slice(0, 8)}` } : r;
  }

  async validate(key: string, instance: LicenseInstance): Promise<LicenseCheck> {
    this.calls.push({ op: 'validate', key, instanceId: instance.instanceId });
    return this.check(key);
  }

  async deactivate(key: string, instance: LicenseInstance): Promise<{ ok: boolean; detail?: string }> {
    this.calls.push({ op: 'deactivate', key, instanceId: instance.instanceId });
    return this.online ? { ok: true } : { ok: false, detail: 'mock: offline' };
  }
}
