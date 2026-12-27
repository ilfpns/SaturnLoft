// SPDX-License-Identifier: Elastic-2.0
import { MockLicenseProvider } from './mock.ts';
import { PolarLicenseProvider } from './polar.ts';
import type { LicenseCheck, LicenseProvider, LicenseProviderConfig } from './types.ts';

export * from './types.ts';
export { MockLicenseProvider } from './mock.ts';
export { PolarLicenseProvider, polarVerdict, POLAR_API, POLAR_SANDBOX_API } from './polar.ts';

/**
 * Polar organization id of the SaturnLoft store. Empty until the store exists — then the Polar provider reports
 * "not configured" (unreachable) instead of calling Polar. Overridable with `ee.license.organizationId`.
 */
export const DEFAULT_POLAR_ORGANIZATION_ID = '';

/** The mock provider grants any `MOCK-VALID…` key, so it's only selectable in tests or with an explicit dev opt-in */
export function mockProviderAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === 'test' || env.OMA_EE_DEV === '1';
}

/**
 * Stand-in when config asks for the mock provider but it isn't allowed: every key is invalid (fails closed —
 * a stored mock key drops to read-only instead of riding the offline grace). Never touches the network.
 */
export class DisabledMockLicenseProvider implements LicenseProvider {
  readonly id = 'mock';
  private readonly verdict: LicenseCheck = { status: 'invalid', detail: 'mock license provider is disabled (set OMA_EE_DEV=1 for local dev)' };
  async activate(): Promise<LicenseCheck> {
    return this.verdict;
  }
  async validate(): Promise<LicenseCheck> {
    return this.verdict;
  }
  async deactivate(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
}

/** Provider chosen by config (default: Polar). `mock` only in tests / with OMA_EE_DEV=1 */
export function createLicenseProvider(cfg: LicenseProviderConfig = {}, fetchImpl?: typeof fetch, env: Record<string, string | undefined> = process.env): LicenseProvider {
  if (cfg.provider === 'mock') return mockProviderAllowed(env) ? new MockLicenseProvider() : new DisabledMockLicenseProvider();
  return new PolarLicenseProvider({
    organizationId: cfg.organizationId ?? DEFAULT_POLAR_ORGANIZATION_ID,
    ...(cfg.sandbox ? { sandbox: true } : {}),
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}
