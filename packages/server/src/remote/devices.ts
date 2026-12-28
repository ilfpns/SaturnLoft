import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  REMOTE_IDLE_MS,
  REMOTE_MAX_AGE_MS,
  REMOTE_PAIR_TTL_MS,
  REMOTE_PENDING_MS,
  REMOTE_TYPED_CODE_ALPHABET,
  REMOTE_TYPED_CODE_LEN,
  normalizeTypedCode,
  type RemoteDevice,
  type RemoteDeviceStatus,
  type RemoteRole,
  type RemoteTransport,
} from '@oma/shared';

/**
 * Paired phones (~/.oh-my-agents/devices.json, dir 0700, file 0600) + the one-time pairing code (memory only).
 * - Code: 128-bit random base64url (QR link), 120 s, at most one active (a new one replaces the old). Burned by the
 *   first pair request that presents it, success or failure (sec-15 M3) → at most one pending device per code.
 * - Typed code: the same pairing as 8 chars from 30 unambiguous symbols (~39 bits) for the iOS home-screen app.
 *   Presenting either the QR code or the typed code burns both. Guessing is bounded by the 5/min/IP pair limit
 *   within 120 s (see dev-58 result for the numbers); a hit still needs the user's SAS approval.
 * - Token: 256-bit random base64url, returned once at pairing; only its sha256 is stored.
 * - A new device is 'pending' until the user approves it in the local UI, comparing the 6-digit SAS shown on
 *   both screens plus the requester IP / user agent. Pending for 10 min → deleted (M4).
 * - Expiry: idle 30 days (since last use), absolute 90 days (since pairing). Expired devices are dropped.
 */

/** Stored row (tokenHash = sha256 hex of the token) */
export interface DeviceRecord {
  id: string;
  name: string;
  role: RemoteRole;
  status: RemoteDeviceStatus;
  createdAt: number;
  lastSeen: number;
  tokenHash: string;
  ip: string;
  agent: string;
  transport: RemoteTransport;
}

/** Who is pairing (shown on the approval card) */
export interface PairRequester {
  ip: string;
  userAgent?: string;
  transport: RemoteTransport;
}

export type PairResult = { token: string; device: DeviceRecord } | 'bad-code' | 'code-used' | 'bad-name';

export const DEVICE_NAME_MAX = 40;
/** lastSeen is persisted at most this often per device (every request updates it in memory) */
const TOUCH_PERSIST_MS = 60_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest();

/**
 * User-entered device name (shown in the local UI and log): C0/C1 controls and bidi controls/overrides
 * (U+200E/F, U+202A–202E, U+2066–2069) stripped, trimmed, 1–40 chars. undefined = invalid
 */
export function parseDeviceName(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 400) return undefined;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return name && [...name].length <= DEVICE_NAME_MAX ? name : undefined;
}

/** "iPhone · Safari" from a User-Agent (only the summary is stored, never the raw header) */
export function uaSummary(ua: string | undefined): string {
  if (!ua) return 'unknown';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'other';
  const br = /EdgA?\//.test(ua)
    ? 'Edge'
    : /SamsungBrowser\//.test(ua)
      ? 'Samsung Internet'
      : /(?:Firefox|FxiOS)\//.test(ua)
        ? 'Firefox'
        : /(?:Chrome|CriOS)\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'other';
  return `${os} · ${br}`;
}

/** 6-digit short authentication string from the token hash (the phone gets the same value from the server) */
export function sasCode(tokenHash: string): string {
  return String(Buffer.from(tokenHash, 'hex').readUInt32BE(0) % 1_000_000).padStart(6, '0');
}

export function deviceExpiresAt(d: Pick<DeviceRecord, 'createdAt' | 'lastSeen' | 'status'>): number {
  if (d.status === 'pending') return d.createdAt + REMOTE_PENDING_MS;
  return Math.min(d.lastSeen + REMOTE_IDLE_MS, d.createdAt + REMOTE_MAX_AGE_MS);
}

export function toDevice(d: DeviceRecord): RemoteDevice {
  return {
    id: d.id,
    name: d.name,
    role: d.role,
    status: d.status,
    createdAt: d.createdAt,
    lastSeen: d.lastSeen,
    expiresAt: deviceExpiresAt(d),
    sas: sasCode(d.tokenHash),
    ip: d.ip,
    agent: d.agent,
    transport: d.transport,
  };
}

function isRecord(x: unknown): x is DeviceRecord {
  const r = x as Partial<DeviceRecord> | null;
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    r.role === 'view' &&
    (r.status === 'pending' || r.status === 'approved') &&
    typeof r.createdAt === 'number' &&
    typeof r.lastSeen === 'number' &&
    typeof r.tokenHash === 'string' &&
    /^[0-9a-f]{64}$/.test(r.tokenHash) &&
    typeof r.ip === 'string' &&
    typeof r.agent === 'string' &&
    (r.transport === 'tailscale' || r.transport === 'lan')
  );
}

export class DeviceStore {
  private devices: DeviceRecord[] | undefined;
  /** sha256 of the QR code and of the typed code (same pairing) */
  private code: { hashes: [Buffer, Buffer]; expiresAt: number } | undefined;
  /** Hashes of codes already presented (until they would have expired) → 'code-used' */
  private burned = new Map<string, number>();
  private persisted = new Map<string, number>();
  private writing: Promise<void> = Promise.resolve();

  constructor(
    readonly path: string,
    private readonly now: () => number = Date.now,
  ) {}

  private async load(): Promise<DeviceRecord[]> {
    if (!this.devices) {
      let parsed: DeviceRecord[] = [];
      try {
        const raw = JSON.parse(await readFile(this.path, 'utf8')) as { devices?: unknown };
        if (Array.isArray(raw.devices)) parsed = raw.devices.filter(isRecord);
      } catch {
        // missing, unreadable or corrupt → no devices (every phone has to pair again); never throw into a request
      }
      // a concurrent first load may have won (and already changed the list)
      this.devices ??= parsed;
    }
    const t = this.now();
    const live = this.devices.filter((d) => deviceExpiresAt(d) > t);
    if (live.length !== this.devices.length) {
      this.devices = live;
      await this.save().catch(() => undefined);
    }
    return this.devices;
  }

  /** Atomic: a fresh temp file created 0600 at open ('wx'), then rename. Writes are serialized */
  private save(): Promise<void> {
    const body = `${JSON.stringify({ devices: this.devices ?? [] }, null, 2)}\n`;
    const run = async () => {
      const dir = dirname(this.path);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      const tmp = `${this.path}.${process.pid}.tmp`;
      await rm(tmp, { force: true });
      await writeFile(tmp, body, { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.path);
    };
    this.writing = this.writing.then(run, run);
    return this.writing;
  }

  /** Wait for queued writes */
  async flush(): Promise<void> {
    await this.writing.catch(() => undefined);
  }

  /** New one-time code + its typed form (replaces any active one) */
  createCode(): { code: string; typedCode: string; expiresAt: number } {
    const code = randomBytes(16).toString('base64url');
    let typedCode = '';
    // randomInt is uniform (no modulo bias)
    for (let i = 0; i < REMOTE_TYPED_CODE_LEN; i++) typedCode += REMOTE_TYPED_CODE_ALPHABET[randomInt(REMOTE_TYPED_CODE_ALPHABET.length)];
    const expiresAt = this.now() + REMOTE_PAIR_TTL_MS;
    this.code = { hashes: [sha256(code), sha256(typedCode)], expiresAt };
    return { code, typedCode, expiresAt };
  }

  /** Drop the active code (listener stopped) */
  clearCode(): void {
    this.code = undefined;
  }

  /**
   * Spend the code → new pending device + its token (shown once). The code is burned as soon as it is presented,
   * even if the name is then rejected (M3). A wrong code doesn't burn the active one.
   */
  async pair(code: unknown, rawName: unknown, who: PairRequester): Promise<PairResult> {
    const t = this.now();
    for (const [h, exp] of this.burned) if (exp <= t) this.burned.delete(h);
    if (typeof code !== 'string' || !code || code.length > 64) return 'bad-code';
    // a typed code may come with a dash/spaces or in lower case; a QR code (22 chars) never normalizes to 8
    const h = sha256(normalizeTypedCode(code) ?? code);
    if (this.burned.has(h.toString('hex'))) return 'code-used';
    const active = this.code;
    if (!active || active.expiresAt <= t) return 'bad-code';
    // compare both, always (constant time either way)
    const hitQr = timingSafeEqual(h, active.hashes[0]);
    const hitTyped = timingSafeEqual(h, active.hashes[1]);
    if (!hitQr && !hitTyped) return 'bad-code';
    this.code = undefined;
    for (const x of active.hashes) this.burned.set(x.toString('hex'), active.expiresAt);
    const name = parseDeviceName(rawName);
    if (!name) return 'bad-name';
    const devices = await this.load();
    const token = randomBytes(32).toString('base64url');
    const device: DeviceRecord = {
      id: randomBytes(6).toString('hex'),
      name,
      role: 'view',
      status: 'pending',
      createdAt: t,
      lastSeen: t,
      tokenHash: sha256(token).toString('hex'),
      ip: who.ip,
      agent: uaSummary(who.userAgent),
      transport: who.transport,
    };
    devices.push(device);
    await this.save();
    return { token, device };
  }

  /** Token → live device (pending or approved). Compares every stored hash in constant time */
  async authenticate(token: string): Promise<DeviceRecord | undefined> {
    if (typeof token !== 'string' || !token || token.length > 128) return undefined;
    const h = sha256(token);
    let hit: DeviceRecord | undefined;
    for (const d of await this.load()) if (timingSafeEqual(h, Buffer.from(d.tokenHash, 'hex'))) hit = d;
    return hit;
  }

  /** Is this device still paired, approved and unexpired (sync; for open WS sockets) */
  valid(id: string): boolean {
    const d = this.devices?.find((x) => x.id === id);
    return !!d && d.status === 'approved' && deviceExpiresAt(d) > this.now();
  }

  /** Record use (idle expiry). Persisted at most once a minute per device */
  async touch(d: DeviceRecord): Promise<void> {
    const t = this.now();
    d.lastSeen = t;
    if (t - (this.persisted.get(d.id) ?? 0) < TOUCH_PERSIST_MS) return;
    this.persisted.set(d.id, t);
    // best effort: callers don't await it, so a failed write must not become an unhandled rejection
    await this.save().catch(() => undefined);
  }

  async list(): Promise<DeviceRecord[]> {
    return [...(await this.load())].sort((a, b) => b.createdAt - a.createdAt);
  }

  async approve(id: string): Promise<DeviceRecord | undefined> {
    const d = (await this.load()).find((x) => x.id === id);
    if (!d) return undefined;
    d.status = 'approved';
    // idle expiry counts from approval
    d.lastSeen = this.now();
    await this.save();
    return d;
  }

  async rename(id: string, name: string): Promise<DeviceRecord | undefined> {
    const d = (await this.load()).find((x) => x.id === id);
    if (!d) return undefined;
    d.name = name;
    await this.save();
    return d;
  }

  async remove(id: string): Promise<boolean> {
    const devices = await this.load();
    const rest = devices.filter((d) => d.id !== id);
    if (rest.length === devices.length) return false;
    this.devices = rest;
    await this.save();
    return true;
  }

  async removeAll(): Promise<number> {
    const n = (await this.load()).length;
    this.devices = [];
    await this.save();
    return n;
  }
}
