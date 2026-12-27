import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LICENSE_CHECK_MS, LICENSE_GRACE_MS, type LicenseState, type LicenseStatus, type TeamAccess } from '@oma/shared';
import type { Entitlement, LicenseCheck, LicenseFailure, LicenseProvider } from '@oma/ee/license';
import { defaultConfigPath, maskKey } from '../connections.ts';

/**
 * Team-feature license (B35): validate on key entry, then at most once a day. 14-day offline grace from the last
 * successful check; a network error is never treated as "invalid". Invalid/expired/revoked or grace over → team
 * features read-only. Personal features never call into this.
 *
 * ~/.oh-my-agents/license.json (dir 0700, file 0600 — same handling as config.json). The key is stored only here;
 * it is never logged and never returned (only `maskKey`).
 */
export interface LicenseFile {
  /** Random per-install id, kept when the key is removed */
  instanceId: string;
  key?: string;
  provider?: string;
  activationId?: string;
  /** Last check attempt (epoch ms) */
  lastCheck?: number;
  /** Last successful check */
  lastSuccess?: number;
  /** Last verdict from the provider (unreachable doesn't overwrite it) */
  result?: 'valid' | LicenseFailure;
  entitlement?: Entitlement;
  /** Last problem text (no key inside) */
  detail?: string;
}

export function defaultLicensePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.OMA_LICENSE ?? join(dirname(defaultConfigPath(env)), 'license.json');
}

/** File → status shown to the UI and used by requireTeam */
export function licenseStatus(f: LicenseFile, provider: string, now: number): LicenseStatus {
  if (!f.key) return { state: 'none', teamAccess: 'none', provider };
  const graceUntil = f.lastSuccess !== undefined ? f.lastSuccess + LICENSE_GRACE_MS : undefined;
  let state: LicenseState;
  if (f.result && f.result !== 'valid') state = f.result === 'activation-limit' ? 'invalid' : f.result;
  else if (f.entitlement?.expiresAt != null && f.entitlement.expiresAt <= now) state = 'expired';
  else if (graceUntil === undefined || now > graceUntil) state = 'grace-over';
  // the last attempt after the last success couldn't reach the provider
  else if (f.lastCheck !== undefined && f.lastCheck > f.lastSuccess!) state = 'grace';
  else state = 'valid';
  const teamAccess: TeamAccess = state === 'valid' || state === 'grace' ? 'full' : 'read-only';
  return {
    state,
    teamAccess,
    provider: f.provider ?? provider,
    keyMasked: maskKey(f.key),
    ...(f.lastCheck !== undefined ? { lastCheck: f.lastCheck } : {}),
    ...(f.lastSuccess !== undefined ? { lastSuccess: f.lastSuccess } : {}),
    ...(graceUntil !== undefined ? { graceUntil } : {}),
    ...(f.entitlement ? { expiresAt: f.entitlement.expiresAt } : {}),
    ...(f.detail ? { detail: f.detail } : {}),
  };
}

export type EnterResult = { ok: true; status: LicenseStatus } | { ok: false; reason: LicenseFailure | 'unreachable' | 'empty'; status: LicenseStatus };

export interface LicenseServiceOptions {
  provider: LicenseProvider;
  path?: string;
  /** Status lines only — never the key */
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export class LicenseService {
  readonly path: string;
  private file: LicenseFile | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  /** Serializes checks / key changes */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: LicenseServiceOptions) {
    this.path = opts.path ?? defaultLicensePath();
  }

  private get provider(): LicenseProvider {
    return this.opts.provider;
  }

  private log(msg: string, extra?: Record<string, unknown>): void {
    this.opts.log?.(msg, extra);
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async load(): Promise<LicenseFile> {
    if (this.file) return this.file;
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8')) as Partial<LicenseFile>;
      this.file = { ...raw, instanceId: typeof raw.instanceId === 'string' && raw.instanceId ? raw.instanceId : randomUUID() };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.log('license file unreadable, starting without a key');
      this.file = { instanceId: randomUUID() };
    }
    return this.file;
  }

  private async save(f: LicenseFile): Promise<void> {
    const dir = dirname(this.path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const tmp = `${this.path}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(f, null, 2)}\n`, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.path);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    this.file = f;
  }

  async status(): Promise<LicenseStatus> {
    return licenseStatus(await this.load(), this.provider.id, Date.now());
  }

  /** Cached status for request gates (requireTeam) — no network, file read only once */
  async teamAccess(): Promise<TeamAccess> {
    return (await this.status()).teamAccess;
  }

  /** Apply a provider answer to the file. `unreachable` only bumps lastCheck (grace keeps running from lastSuccess) */
  private applied(f: LicenseFile, r: LicenseCheck, now: number): LicenseFile {
    const base: LicenseFile = { ...f, lastCheck: now };
    delete base.detail;
    if (r.status === 'unreachable') return { ...base, detail: r.detail };
    if (r.status === 'valid') {
      const next: LicenseFile = { ...base, result: 'valid', lastSuccess: now, entitlement: r.entitlement };
      if (r.activationId) next.activationId = r.activationId;
      return next;
    }
    return { ...base, result: r.status, ...(r.detail ? { detail: r.detail } : {}) };
  }

  /** Enter (or replace) a key. Saved only if the provider accepts it; a wrong key never replaces a working one */
  enter(rawKey: string): Promise<EnterResult> {
    return this.run(async () => {
      const key = rawKey.trim();
      const f = await this.load();
      if (!key) return { ok: false, reason: 'empty', status: licenseStatus(f, this.provider.id, Date.now()) };
      const r = await this.provider.activate(key, f.instanceId);
      const now = Date.now();
      if (r.status !== 'valid') {
        this.log('license key rejected', { result: r.status });
        return { ok: false, reason: r.status, status: licenseStatus(f, this.provider.id, now) };
      }
      // replacing a key: free the old activation (best-effort)
      if (f.key && f.key !== key) await this.provider.deactivate(f.key, { instanceId: f.instanceId, ...(f.activationId ? { activationId: f.activationId } : {}) }).catch(() => undefined);
      const fresh: LicenseFile = { instanceId: f.instanceId, key, provider: this.provider.id };
      await this.save(this.applied(fresh, r, now));
      this.log('license key activated', { provider: this.provider.id });
      this.schedule();
      return { ok: true, status: licenseStatus(this.file!, this.provider.id, now) };
    });
  }

  /** Remove the key (deactivates at the provider best-effort; the instance id stays) */
  remove(): Promise<LicenseStatus> {
    return this.run(async () => {
      const f = await this.load();
      if (f.key) {
        const d = await this.provider.deactivate(f.key, { instanceId: f.instanceId, ...(f.activationId ? { activationId: f.activationId } : {}) }).catch(() => ({ ok: false }));
        if (!d.ok) this.log('license deactivation not confirmed by the provider');
      }
      await this.save({ instanceId: f.instanceId });
      this.clearTimer();
      this.log('license key removed');
      return licenseStatus(this.file!, this.provider.id, Date.now());
    });
  }

  /** Re-validate now (daily timer / start-up) */
  check(): Promise<LicenseStatus> {
    return this.run(async () => {
      const f = await this.load();
      if (!f.key) return licenseStatus(f, this.provider.id, Date.now());
      const r = await this.provider.validate(f.key, { instanceId: f.instanceId, ...(f.activationId ? { activationId: f.activationId } : {}) });
      const now = Date.now();
      await this.save(this.applied(f, r, now));
      const s = licenseStatus(this.file!, this.provider.id, now);
      this.log('license checked', { result: r.status, state: s.state, teamAccess: s.teamAccess });
      return s;
    });
  }

  /** When the next check is due: one day after the last attempt (success or not) → at most one request a day */
  async nextCheckAt(): Promise<number | undefined> {
    const f = await this.load();
    if (!f.key) return undefined;
    return (f.lastCheck ?? 0) + LICENSE_CHECK_MS;
  }

  /** Start: check now if the last check is >24h old, then once a day */
  async start(): Promise<void> {
    this.running = true;
    const due = await this.nextCheckAt();
    if (due !== undefined && due <= Date.now()) await this.check().catch(() => undefined);
    this.schedule();
  }

  stop(): void {
    this.running = false;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    if (!this.running) return;
    this.clearTimer();
    void this.nextCheckAt().then((due) => {
      if (due === undefined || !this.running) return;
      this.clearTimer();
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.check()
          .catch(() => undefined)
          .then(() => this.schedule());
      }, Math.max(0, due - Date.now()));
      this.timer.unref?.();
    });
  }
}
