import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { RemoteInterface, RemoteTransport } from '@oma/shared';

/**
 * Allowed bind targets for the phone listener: an IPv4 of this machine that is either
 * private LAN (RFC1918: 10/8, 172.16/12, 192.168/16) or in 100.64.0.0/10.
 * Never 0.0.0.0, loopback, link-local or a public address.
 * 100.64/10 is also carrier-grade NAT (hotspots, some ISPs), so it counts as Tailscale only on a Tailscale
 * interface (macOS utun*, Linux tailscale*); anywhere else it is plain LAN (sec-15 M1).
 */

export type InterfaceMap = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** Strict dotted-quad → 4 octets, else undefined (no leading zeros, no shorthand) */
export function parseIpv4(ip: string): [number, number, number, number] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return undefined;
  const o = m.slice(1).map((x) => (x.length > 1 && x.startsWith('0') ? NaN : Number(x)));
  return o.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? (o as [number, number, number, number]) : undefined;
}

/** 100.64.0.0/10 (Tailscale or carrier-grade NAT) */
export function isCgnatIp(ip: string): boolean {
  const o = parseIpv4(ip);
  return !!o && o[0] === 100 && o[1] >= 64 && o[1] <= 127;
}

/** Interface names Tailscale uses (macOS utun<N>, Linux tailscale0) */
export function isTailscaleIface(name: string): boolean {
  return /^utun\d+$/.test(name) || /^tailscale\d*$/.test(name);
}

export function isLanIp(ip: string): boolean {
  const o = parseIpv4(ip);
  if (!o) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

/** Allowed bind targets present on this machine right now (Tailscale first) */
export function remoteInterfaces(ifaces: InterfaceMap = networkInterfaces()): RemoteInterface[] {
  const out: RemoteInterface[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const i of list ?? []) {
      if (i.internal || i.family !== 'IPv4') continue;
      if (isCgnatIp(i.address)) out.push({ name, address: i.address, kind: isTailscaleIface(name) ? 'tailscale' : 'lan' });
      else if (isLanIp(i.address)) out.push({ name, address: i.address, kind: 'lan' });
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'tailscale' ? -1 : 1));
}

/** bind must be one of remoteInterfaces() (so 0.0.0.0, loopback and foreign addresses are refused). undefined = not allowed */
export function bindKind(bind: string, ifaces?: InterfaceMap): RemoteTransport | undefined {
  return remoteInterfaces(ifaces).find((i) => i.address === bind)?.kind;
}
