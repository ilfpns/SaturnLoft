import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { REMOTE_IDLE_OFF_MS, type RemoteAccessEntry, type RemoteDevice, type RemoteErrorReason, type RemoteInterface, type RemotePairing, type RemoteSettings, type RemoteStatus } from '@oma/shared';
import { AccessLog } from './accessLog.ts';
import { DeviceStore, parseDeviceName, toDevice } from './devices.ts';
import { RemoteListener, type EventStream } from './listener.ts';
import { bindKind, remoteInterfaces, type InterfaceMap } from './net.ts';

/**
 * Phone access lifecycle (local UI only; routes in routes/remote.ts).
 * - Settings live in config.json `remote`; devices in devices.json; access log in remote-access.log (same folder).
 * - Enabling validates bind (LAN/Tailscale IPv4 of this machine) and port, then opens the second listener.
 *   Disabling = kill switch: listener closed and every remote socket dropped at once.
 * - After a server restart the listener is NOT reopened even if saved as on (sec-15 S1): status says
 *   'paused-after-restart' until the user turns it on again.
 * - Every 30 s: the bind address must still exist with the same kind (S2), and the listener turns itself off
 *   after 12 h without an authenticated remote request (S1).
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
}

export type RemoteResult<T> = T | { status: number; reason: RemoteErrorReason };
export const isRemoteError = (r: unknown): r is { status: number; reason: RemoteErrorReason } =>
  typeof r === 'object' && r !== null && 'reason' in r && 'status' in r && typeof (r as { status: unknown }).status === 'number' && !('settings' in r);

export class RemoteManager {
  readonly devices: DeviceStore;
  readonly log: AccessLog;
  private listener: RemoteListener | undefined;
  private error: RemoteErrorReason | undefined;
  private checker: NodeJS.Timeout | undefined;
  private busy: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly opts: RemoteManagerOptions) {
    this.now = opts.now ?? Date.now;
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
    const error = this.error ?? (settings.enabled ? 'paused-after-restart' : undefined);
    return { settings, running: false, ...(error ? { error } : {}) };
  }

  interfaces(): RemoteInterface[] {
    return remoteInterfaces(this.ifaces());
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
      const invalid: RemoteErrorReason | undefined =
        b.bind !== undefined && (typeof b.bind !== 'string' || (b.bind.trim() && !bindKind(next.bind, this.ifaces())))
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
      const kind = bindKind(next.bind, this.ifaces());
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
      if (bindKind(bind, this.ifaces()) !== l.transport) {
        await this.stop();
        this.error = 'network-changed';
        await this.changed();
        return;
      }
      if (l.clientCount > 0) l.lastActive = this.now();
      if (this.now() - l.lastActive >= REMOTE_IDLE_OFF_MS) {
        await this.stop();
        this.error = 'idle-off';
        await this.opts.settings.setRemote({ ...(await this.opts.settings.remote()), enabled: false });
        await this.changed();
      }
    });
  }

  /** Close the listener (no settings change) */
  async stop(): Promise<void> {
    if (this.checker) clearInterval(this.checker);
    this.checker = undefined;
    const l = this.listener;
    this.listener = undefined;
    this.devices.clearCode();
    await l?.close();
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
    this.listener?.closeAll();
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
