import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { RemoteInterface, RemoteInterfaceGroup, RemoteTransport } from '@oma/shared';

/**
 * Allowed bind targets for the phone listener: an IPv4 of this machine that is either
 * private LAN (RFC1918: 10/8, 172.16/12, 192.168/16) or in 100.64.0.0/10.
 * Never 0.0.0.0, loopback, link-local or a public address.
 * 100.64/10 is also carrier-grade NAT (hotspots, some ISPs) and some VPNs use it on macOS utun*, so it counts as Tailscale
 * only on a Tailscale-style interface (macOS utun*, Linux tailscale*) AND when `tailscale ip -4` lists the address
 * (sec-15 M1, sec-16 S16-5); anywhere else it is plain LAN (an unconfirmed utun = "VPN / other").
 * Only physical Wi-Fi/Ethernet ports (and Tailscale) are 'primary'; bridges, VM/container nets and other tunnels are
 * 'other' (macOS bridge100 = VM/Internet Sharing at 192.168.64.1 — a phone can't reach it).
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

/**
 * Wi-Fi/Ethernet port names: macOS en<N>, Linux eth<N> / en[pso]… / enx… (predictable names) / wl… (wlan0, wlp2s0).
 * Everything else (bridge*, vmnet*, vboxnet*, docker*, br-*, veth*, virbr*, utun* tun* wg* ppp* VPNs, awdl*, llw*, ap*, …) is 'other'.
 */
export function isPhysicalIface(name: string): boolean {
  return /^en(\d+|[opsx]\w+)$/.test(name) || /^eth\d+$/.test(name) || /^wl\w+$/.test(name);
}

export function ifaceGroup(name: string, kind: RemoteTransport): RemoteInterfaceGroup {
  return kind === 'tailscale' || isPhysicalIface(name) ? 'primary' : 'other';
}

const RANK = (i: RemoteInterface) => (i.kind === 'tailscale' ? 0 : i.group === 'primary' ? 1 : 2);

/** 100.64/10 addresses on Tailscale-style interfaces: the only ones worth asking `tailscale ip -4` about */
export function tailscaleCandidateIps(ifaces: InterfaceMap = networkInterfaces()): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(ifaces))
    for (const i of list ?? []) if (!i.internal && i.family === 'IPv4' && isTailscaleIface(name) && isCgnatIp(i.address)) out.push(i.address);
  return out;
}

/**
 * Allowed bind targets present on this machine right now: Tailscale, then Wi-Fi/Ethernet (en0 before en1), then other.
 * `tailscale` = addresses confirmed by `tailscale ip -4` (empty = none confirmed).
 */
export function remoteInterfaces(ifaces: InterfaceMap = networkInterfaces(), tailscale: ReadonlySet<string> = new Set()): RemoteInterface[] {
  const out: RemoteInterface[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const i of list ?? []) {
      if (i.internal || i.family !== 'IPv4') continue;
      let kind: RemoteTransport;
      if (isCgnatIp(i.address)) kind = isTailscaleIface(name) && tailscale.has(i.address) ? 'tailscale' : 'lan';
      else if (isLanIp(i.address)) kind = 'lan';
      else continue;
      out.push({ name, address: i.address, kind, group: ifaceGroup(name, kind) });
    }
  }
  return out.sort((a, b) => RANK(a) - RANK(b) || a.name.localeCompare(b.name, 'en', { numeric: true }));
}

/** bind must be one of remoteInterfaces() (so 0.0.0.0, loopback and foreign addresses are refused). undefined = not allowed */
export function bindKind(bind: string, ifaces?: InterfaceMap, tailscale?: ReadonlySet<string>): RemoteTransport | undefined {
  return remoteInterfaces(ifaces, tailscale).find((i) => i.address === bind)?.kind;
}
