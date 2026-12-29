import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { REMOTE_IDLE_OFF_MS, REMOTE_WS_REVOKED, type RemoteAccessEntry, type RemoteDevice, type RemoteErrorReason, type RemoteInterface, type RemotePairing, type RemoteSettings, type RemoteStatus } from '@oma/shared';
import { AccessLog } from './accessLog.ts';
import { DeviceStore, parseDeviceName, toDevice } from './devices.ts';
import { RemoteListener, type EventStream } from './listener.ts';
import { bindKind, remoteInterfaces, tailscaleCandidateIps, type InterfaceMap } from './net.ts';
import { tailscaleIps, wifiSsid } from './probe.ts';

/**
 * Phone access lifecycle (local UI only; routes in routes/remote.ts).
 * - Settings live in config.json `remote`; devices in devices.json; access log in remote-access.log (same folder).
 * - Enabling validates bind (LAN/Tailscale IPv4 of this machine) and port, then opens the second listener.
 *   Disabling = kill switch: listener closed and every remote socket dropped at once.
 * - After a server restart the listener is NOT reopened even if saved as on (sec-15 S1): status says
 *   'paused-after-restart' until the user turns it on again.
 * - Every 30 s: the bind address must still exist with the same kind (S2), and the listener turns itself off
 *   after 12 h without an authenticated remote request (S1).
 * - Off (kill switch, idle-off, network-changed) closes phone sockets with 4503 and keeps device tokens valid;
 *   only revoke / deny / revoke-all invalidate tokens (4410) (sec-16 S16-4).
 * - A utun/100.64 address counts as Tailscale only when `tailscale ip -4` lists it (S16-5; cached, probed only when
 *   such an address exists).
 */

export interface RemoteSettingsStore {
  remote(): Promise<RemoteSettings>;
  setRemote(s: RemoteSettings): Promise<void>;
}

export interface RemoteManagerOptions {
  settings: RemoteSettingsStore;
  /** Folder of devices.json / remote-access.log (default: config.json's folder) */
  dir: string;
  local: FastifyInstance;
  stream: EventStream;
  /** The 127.0.0.1 port (the remote port must differ) */
  localPort: number;
  webDir?: string;
  /** Tests: fake interfaces */
  interfaces?: () => InterfaceMap;
  /** Tests: where to actually listen (never a real interface in tests) */
  listenOn?: (bind: string, port: number) => { host: string; port: number };
  now?: () => number;
  /** Tests: check interval */
  checkMs?: number;
  home?: string;
  /** Status changed (local WS broadcast for the "Phone access ON" header indicator) */
  onStatus?: (s: RemoteStatus) => void;
  /** Tests: fake `tailscale ip -4` (undefined = CLI missing / failed) */
  tailscaleIps?: () => Promise<string[] | undefined>;
  /** Tests: fake Wi-Fi name lookup for a port */
  wifiSsid?: (iface: string) => Promise<string | null>;
}

/** Closing the listener never blocks the kill switch longer than this (qa-16 B2) */
const STOP_TIMEOUT_MS = 3_000;

/** How long a `tailscale ip -4` answer is reused */
const TS_CACHE_MS = 30_000;
/** A failed `tailscale ip -4` (CLI missing / logged out) is not retried sooner than this */
const TS_RETRY_MS = 5_000;
/** How long a Wi-Fi name lookup is reused (sec-18 L1: GET /interfaces must not spawn processes per request) */
const SSID_CACHE_MS = 10_000;

export type RemoteResult<T> = T | { status: number; reason: RemoteErrorReason };
export const isRemoteError = (r: unknown): r is { status: number; reason: RemoteErrorReason } =>
  typeof r === 'object' && r !== null && 'reason' in r && 'status' in r && typeof (r as { status: unknown }).status === 'number' && !('settings' in r);

export class RemoteManager {
  readonly devices: DeviceStore;
  readonly log: AccessLog;
  private listener: RemoteListener | undefined;
  /** In-flight / last failed Tailscale probe: concurrent callers share one exec, a failure is not retried at once (sec-18 L1) */
  private tsProbe: Promise<void> | undefined;
  private tsFailedAt: number | undefined;
  /** Wi-Fi name per port: shared in-flight lookup, reused for SSID_CACHE_MS (sec-18 L1) */
  private readonly ssidCache = new Map<string, { at: number; name: Promise<string | null> }>();
  private error: RemoteErrorReason | undefined;
  /** When `error` was set (idle-off / network-changed); paused-after-restart uses the server start */
  private errorAt = 0;
  private readonly startedAt: number;
  private checker: NodeJS.Timeout | undefined;
  private busy: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  private ts: { at: number; ips: ReadonlySet<string> } | undefined;
  /** A listener close is in flight (status must not read as paused-after-restart meanwhile) */
  private stopping = 0;

  constructor(private readonly opts: RemoteManagerOptions) {
    this.now = opts.now ?? Date.now;
    this.startedAt = this.now();
    this.devices = new DeviceStore(join(opts.dir, 'devices.json'), this.now);
    this.log = new AccessLog(join(opts.dir, 'remote-access.log'));
  }

  private ifaces(): InterfaceMap | undefined {
    return this.opts.interfaces?.();
  }

  /** One state change at a time */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.busy.then(fn, fn);
    this.busy = p.catch(() => undefined);
    return p;
  }

  async status(): Promise<RemoteStatus> {
    const settings = await this.opts.settings.remote();
    const l = this.listener;
    if (l) return { settings, running: true, url: l.origin, transport: l.transport };
    const error = this.error ?? (settings.enabled && !this.stopping ? 'paused-after-restart' : undefined);
    const pausedAt = error === 'paused-after-restart' ? this.startedAt : error === 'idle-off' || error === 'network-changed' ? this.errorAt : undefined;
    return { settings, running: false, ...(error ? { error } : {}), ...(pausedAt !== undefined ? { pausedAt } : {}) };
  }

  /**
   * Tailscale addresses confirmed by the CLI. No exec unless a utun/tailscale* interface has a 100.64/10 address.
   * A failed/timed-out probe keeps the last answer (a blip must not flip the kind and trip network-changed).
   */
  private async tailscale(map: InterfaceMap | undefined): Promise<ReadonlySet<string>> {
    if (!tailscaleCandidateIps(map).length) return new Set();
    if (this.ts && this.now() - this.ts.at < TS_CACHE_MS) return this.ts.ips;
    if (!this.tsProbe && !(this.tsFailedAt !== undefined && this.now() - this.tsFailedAt < TS_RETRY_MS)) {
      this.tsProbe = (async () => {
        const ips = await (this.opts.tailscaleIps ?? (() => tailscaleIps()))().catch(() => undefined);
        if (ips?.length) {
          this.ts = { at: this.now(), ips: new Set(ips) };
          this.tsFailedAt = undefined;
        } else this.tsFailedAt = this.now();
      })().finally(() => (this.tsProbe = undefined));
    }
    await this.tsProbe;
    return this.ts?.ips ?? new Set();
  }

  /** Wi-Fi name of a port (cached; one lookup at a time per port) */
  private ssid(name: string): Promise<string | null> {
    const hit = this.ssidCache.get(name);
    if (hit && this.now() - hit.at < SSID_CACHE_MS) return hit.name;
    const lookup = this.opts.wifiSsid ?? ((n: string) => wifiSsid(n));
    const entry = { at: this.now(), name: lookup(name).catch(() => null) };
    this.ssidCache.set(name, entry);
    return entry.name;
  }

  /** Current bind targets with this machine's Tailscale confirmation */
  private async targets(): Promise<{ map: InterfaceMap | undefined; ts: ReadonlySet<string> }> {
    const map = this.ifaces();
    return { map, ts: await this.tailscale(map) };
  }

  /** GET /api/remote/interfaces (local only): adds the Wi-Fi name to Wi-Fi/Ethernet ports when the OS reveals it */
  async interfaces(): Promise<RemoteInterface[]> {
    const { map, ts } = await this.targets();
    const list = remoteInterfaces(map, ts);
    const names = [...new Set(list.filter((i) => i.kind === 'lan' && i.group === 'primary').map((i) => i.name))];
    const ssids = new Map(await Promise.all(names.map(async (n) => [n, await this.ssid(n)] as const)));
    return list.map((i) => {
      const ssid = i.kind === 'lan' && i.group === 'primary' ? ssids.get(i.name) : undefined;
      return ssid ? { ...i, ssid } : i;
    });
  }

  /** PUT /api/remote (partial) */
  update(body: unknown): Promise<RemoteResult<RemoteStatus>> {
    return this.serial(async () => {
      const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
      const cur = await this.opts.settings.remote();
      if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return { status: 400, reason: 'bad-bind' as const };
      const next: RemoteSettings = {
        enabled: b.enabled === undefined ? cur.enabled : b.enabled,
        bind: typeof b.bind === 'string' ? b.bind.trim() : cur.bind,
        port: b.port === undefined ? cur.port : (b.port as number),
      };
      // Kill switch first: turning off never fails on a bad bind/port in the same request
      if (!next.enabled) {
        await this.stop();
        this.error = undefined;
      }
      // after the kill switch: the Tailscale probe may take a moment and must never delay turning off
      const { map, ts } = await this.targets();
      const invalid: RemoteErrorReason | undefined =
        b.bind !== undefined && (typeof b.bind !== 'string' || (b.bind.trim() && !bindKind(next.bind, map, ts)))
          ? 'bad-bind'
          : !Number.isInteger(next.port) || next.port < 1024 || next.port > 65535 || next.port === this.opts.localPort
            ? 'bad-port'
            : undefined;
      if (invalid) {
        if (!next.enabled && cur.enabled) await this.opts.settings.setRemote({ ...cur, enabled: false });
        return { status: 400, reason: invalid };
      }
      if (!next.enabled) {
        await this.opts.settings.setRemote(next);
        return this.changed();
      }
      const kind = bindKind(next.bind, map, ts);
      if (!kind) return { status: 400, reason: 'bad-bind' as const };
      // (re)open with the new address; always restart so a changed bind/port takes effect
      await this.stop();
      const l = new RemoteListener({
        bind: next.bind,
        port: next.port,
        transport: kind,
        local: this.opts.local,
        stream: this.opts.stream,
        devices: this.devices,
        log: this.log,
        now: this.now,
        ...(this.opts.webDir ? { webDir: this.opts.webDir } : {}),
        ...(this.opts.home ? { home: this.opts.home } : {}),
      });
      try {
        await l.setup();
        const at = this.opts.listenOn?.(next.bind, next.port) ?? { host: next.bind, port: next.port };
        await l.listen(at.host, at.port);
      } catch {
        await l.close().catch(() => undefined);
        return { status: 409, reason: 'listen-failed' as const };
      }
      this.listener = l;
      this.error = undefined;
      await this.opts.settings.setRemote(next);
      this.startChecks();
      return this.changed();
    });
  }

  private async changed(): Promise<RemoteStatus> {
    const s = await this.status();
    this.opts.onStatus?.(s);
    return s;
  }

  private startChecks(): void {
    if (this.checker) return;
    this.checker = setInterval(() => void this.check(), this.opts.checkMs ?? 30_000);
    this.checker.unref();
  }

  /** S2 network change + S1 idle auto-off */
  check(): Promise<void> {
    return this.serial(async () => {
      const l = this.listener;
      if (!l) return;
      const bind = l.origin.slice('http://'.length).replace(/:\d+$/, '');
      const { map, ts } = await this.targets();
      if (bindKind(bind, map, ts) !== l.transport) {
        await this.stop();
        this.error = 'network-changed';
        this.errorAt = this.now();
        await this.changed();
        return;
      }
      if (l.clientCount > 0) l.lastActive = this.now();
      if (this.now() - l.lastActive >= REMOTE_IDLE_OFF_MS) {
        await this.stop();
        this.error = 'idle-off';
        this.errorAt = this.now();
        await this.opts.settings.setRemote({ ...(await this.opts.settings.remote()), enabled: false });
        await this.changed();
      }
    });
  }

  /** Close the listener (no settings change). Phones get 4503 and keep their tokens */
  async stop(): Promise<void> {
    if (this.checker) clearInterval(this.checker);
    this.checker = undefined;
    const l = this.listener;
    this.listener = undefined;
    this.devices.clearCode();
    if (l) {
      this.stopping++;
      let timer: NodeJS.Timeout | undefined;
      try {
        // listening stops and phones are dropped right away; only the connection drain can hang
        await Promise.race([l.close().catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, STOP_TIMEOUT_MS)))]);
      } finally {
        clearTimeout(timer);
        this.stopping--;
      }
    }
    await this.log.flush();
    await this.devices.flush();
  }

  createPairing(): RemoteResult<RemotePairing> {
    const l = this.listener;
    if (!l) return { status: 409, reason: 'not-running' };
    const { code, typedCode, expiresAt } = this.devices.createCode();
    return { code, typedCode, url: `${l.origin}/pair#c=${code}`, expiresAt };
  }

  async deviceList(): Promise<RemoteDevice[]> {
    return (await this.devices.list()).map(toDevice);
  }

  async approve(id: string): Promise<RemoteResult<RemoteDevice>> {
    const d = await this.devices.approve(id);
    return d ? toDevice(d) : { status: 404, reason: 'unknown-device' };
  }

  async rename(id: string, raw: unknown): Promise<RemoteResult<RemoteDevice>> {
    const name = parseDeviceName(raw);
    if (!name) return { status: 400, reason: 'bad-name' };
    const d = await this.devices.rename(id, name);
    return d ? toDevice(d) : { status: 404, reason: 'unknown-device' };
  }

  async revoke(id: string): Promise<boolean> {
    const ok = await this.devices.remove(id);
    this.listener?.closeDevice(id);
    return ok;
  }

  async revokeAll(): Promise<number> {
    const n = await this.devices.removeAll();
    this.listener?.closeAll(REMOTE_WS_REVOKED);
    return n;
  }

  accessLog(limit: number): Promise<RemoteAccessEntry[]> {
    return this.log.read(limit);
  }

  /** Test hook: the running listener */
  get current(): RemoteListener | undefined {
    return this.listener;
  }
}
