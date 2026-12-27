// SPDX-License-Identifier: Elastic-2.0
import { MockLicenseProvider } from './mock.ts';
import { PolarLicenseProvider } from './polar.ts';
import type { LicenseProvider, LicenseProviderConfig } from './types.ts';

export * from './types.ts';
export { MockLicenseProvider } from './mock.ts';
export { PolarLicenseProvider, polarVerdict, POLAR_API, POLAR_SANDBOX_API } from './polar.ts';

/**
 * Polar organization id of the SaturnLoft store. Empty until the store exists — then the Polar provider reports
 * "not configured" (unreachable) instead of calling Polar. Overridable with `ee.license.organizationId`.
 */
export const DEFAULT_POLAR_ORGANIZATION_ID = '';

/** Provider chosen by config (default: Polar) */
export function createLicenseProvider(cfg: LicenseProviderConfig = {}, fetchImpl?: typeof fetch): LicenseProvider {
  if (cfg.provider === 'mock') return new MockLicenseProvider();
  return new PolarLicenseProvider({
    organizationId: cfg.organizationId ?? DEFAULT_POLAR_ORGANIZATION_ID,
    ...(cfg.sandbox ? { sandbox: true } : {}),
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}
