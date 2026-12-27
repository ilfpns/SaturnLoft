/**
 * Team-feature license (ee/, off unless OMA_EE=1 or config `ee.enabled`). Personal features never consult it.
 * - none: no key entered
 * - valid: last check succeeded
 * - grace: last check couldn't reach the provider, still within 14 days of the last success
 * - invalid / expired / revoked: the provider said so (or the cached expiry passed)
 * - grace-over: no successful check for 14 days
 */
export type LicenseState = 'none' | 'valid' | 'grace' | 'invalid' | 'expired' | 'revoked' | 'grace-over';

/** full = team features usable, read-only = team data visible but no changes, none = no license */
export type TeamAccess = 'full' | 'read-only' | 'none';

/** GET /api/license — the key itself is never sent, only a masked form */
export interface LicenseStatus {
  state: LicenseState;
  teamAccess: TeamAccess;
  provider: string;
  /** e.g. POLA...WXYZ */
  keyMasked?: string;
  /** Last check attempt (epoch ms) */
  lastCheck?: number;
  /** Last successful check */
  lastSuccess?: number;
  /** Team access stays full until this time if the provider can't be reached */
  graceUntil?: number;
  /** Key expiry from the provider; null = no expiry */
  expiresAt?: number | null;
  /** Last check's problem (no key inside), e.g. "license server unreachable" */
  detail?: string;
}

export const LICENSE_GRACE_MS = 14 * 86_400_000;
export const LICENSE_CHECK_MS = 86_400_000;
