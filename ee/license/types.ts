// SPDX-License-Identifier: Elastic-2.0
/**
 * License-key provider adapters (team features). One adapter per payment provider (Polar now, Lemon Squeezy later).
 * The only data an adapter may send is the license key and this install's instance id (+ the provider's public
 * routing ids, e.g. Polar's organization id). No telemetry, no usage data.
 */

/** What a valid key grants. Kept minimal: no customer name/email is stored. */
export interface Entitlement {
  /** Epoch ms the key expires at; null = no expiry */
  expiresAt: number | null;
  /** Max activations (seats) if the provider limits them; null = unlimited / unknown */
  seats: number | null;
}

/** This install as known to the provider */
export interface LicenseInstance {
  /** Random id generated once per install (never derived from hardware or the user) */
  instanceId: string;
  /** Provider-side activation id returned by activate() (Polar), if any */
  activationId?: string;
}

export type LicenseFailure = 'invalid' | 'expired' | 'revoked' | 'activation-limit';

/**
 * Result of a provider call. `unreachable` = network error / provider down (5xx, timeout) — it is NOT a verdict on the key.
 * `detail` never contains the key.
 */
export type LicenseCheck =
  | { status: 'valid'; entitlement: Entitlement; activationId?: string }
  | { status: LicenseFailure; detail?: string }
  | { status: 'unreachable'; detail: string };

export interface LicenseProvider {
  readonly id: string;
  /** First entry of a key: register this install (Polar: creates an activation labelled with the instance id) */
  activate(key: string, instanceId: string): Promise<LicenseCheck>;
  /** Periodic re-check */
  validate(key: string, instance: LicenseInstance): Promise<LicenseCheck>;
  /** Key removed: free the activation (best-effort; callers ignore `unreachable`) */
  deactivate(key: string, instance: LicenseInstance): Promise<{ ok: boolean; detail?: string }>;
}

/** `ee.license` in ~/.oh-my-agents/config.json */
export interface LicenseProviderConfig {
  provider?: 'polar' | 'mock';
  /** Polar organization id (public; required for the Polar customer-portal endpoints) */
  organizationId?: string;
  /** Use Polar's sandbox API (testing) */
  sandbox?: boolean;
}
