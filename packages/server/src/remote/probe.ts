import { execFile } from 'node:child_process';

/**
 * Optional OS probes for the network picker (local UI only). Fixed argv, no shell, short timeout; any failure = unknown.
 * - `tailscale ip -4` confirms which 100.64/10 addresses are really Tailscale (sec-16 S16-5).
 * - macOS Wi-Fi network name (SSID) for the "이 맥의 와이파이" label (dev-58 item 6). Recent macOS hides it without
 *   location permission ("<redacted>" / "not associated") → null.
 */

/** stdout, or undefined when the program is missing, fails or times out */
export type Exec = (file: string, args: string[], timeoutMs: number) => Promise<string | undefined>;

export const execProbe: Exec = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    try {
      execFile(file, args, { timeout: timeoutMs, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout) => resolve(err ? undefined : stdout));
    } catch {
      resolve(undefined);
    }
  });

const PROBE_MS = 1500;

/** Where the Tailscale CLI lives: PATH, Homebrew, and the macOS app bundle (the App Store/standalone app has no PATH entry) */
export function tailscaleCandidates(platform: NodeJS.Platform = process.platform): string[] {
  const out = ['tailscale'];
  if (platform === 'darwin') out.push('/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale');
  return out;
}

/** `tailscale ip -4` output → IPv4 lines */
export function parseTailscaleIps(out: string): string[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^\d{1,3}(\.\d{1,3}){3}$/.test(l));
}

/** This machine's Tailscale IPv4 addresses, or undefined when the CLI isn't there / not logged in / timed out */
export async function tailscaleIps(exec: Exec = execProbe, platform: NodeJS.Platform = process.platform): Promise<string[] | undefined> {
  for (const file of tailscaleCandidates(platform)) {
    const out = await exec(file, ['ip', '-4'], PROBE_MS);
    if (out === undefined) continue;
    const ips = parseTailscaleIps(out);
    if (ips.length) return ips;
  }
  return undefined;
}

/** SSID from `networksetup -getairportnetwork` ("Current Wi-Fi Network: X") or `ipconfig getsummary` ("  SSID : X"); null when hidden */
export function parseSsid(out: string): string | null {
  const m = /^Current (?:Wi-Fi|AirPort) Network: (.+)$/m.exec(out) ?? /^\s*SSID : (.+)$/m.exec(out);
  const v = m?.[1]?.trim();
  return v && v !== '<redacted>' ? v : null;
}

/** Wi-Fi network name of a macOS port (en<N>), else null. Never throws */
export async function wifiSsid(iface: string, exec: Exec = execProbe, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform !== 'darwin' || !/^en\d+$/.test(iface)) return null;
  const a = await exec('/usr/sbin/networksetup', ['-getairportnetwork', iface], PROBE_MS);
  const ssid = a === undefined ? null : parseSsid(a);
  if (ssid) return ssid;
  const b = await exec('/usr/sbin/ipconfig', ['getsummary', iface], PROBE_MS);
  return b === undefined ? null : parseSsid(b);
}
