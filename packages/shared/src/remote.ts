/**
 * Phone access (B40 slice 1, view-only). Off by default; the 127.0.0.1 listener is unchanged.
 * Contract: .herdr/tasks/b40-api.md. Local routes: /api/remote/* on 127.0.0.1 (CSRF on mutations).
 * Remote listener (bind:port): bearer-token GET allowlist + /ws (token in the first message).
 */

export const REMOTE_DEFAULT_PORT = 4318;
/** Pairing code lifetime */
export const REMOTE_PAIR_TTL_MS = 120_000;
/**
 * Typed pairing code (for the iOS home-screen app, which can't open the QR link itself): 8 chars from 30
 * unambiguous symbols (no 0/O, 1/I/L, U) ≈ 39 bits. Same pairing as the QR code (presenting either burns both).
 */
export const REMOTE_TYPED_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REMOTE_TYPED_CODE_LEN = 8;
/** User input → canonical typed code ("abcd-2345" → "ABCD2345"), or null when it can't be one */
export function normalizeTypedCode(raw: string): string | null {
  const c = raw.replace(/[\s-]/g, '').toUpperCase();
  if (c.length !== REMOTE_TYPED_CODE_LEN) return null;
  for (const ch of c) if (!REMOTE_TYPED_CODE_ALPHABET.includes(ch)) return null;
  return c;
}
/** Device token idle expiry (since last use) */
export const REMOTE_IDLE_MS = 30 * 86_400_000;
/** Device token absolute expiry (since pairing) */
export const REMOTE_MAX_AGE_MS = 90 * 86_400_000;
/** A pending device not approved within this time is deleted (sec-15 M4) */
export const REMOTE_PENDING_MS = 10 * 60_000;
/** The listener turns itself off after this long without an authenticated remote request (sec-15 S1) */
export const REMOTE_IDLE_OFF_MS = 12 * 3_600_000;

/**
 * WS close codes on the remote listener.
 * 4401/4410 = the token is no longer valid (wipe it, pair again). 4503 = phone access was turned off on the laptop
 * (kill switch, 12 h idle-off, network change): the token stays valid — keep it and reconnect with backoff (sec-16 S16-4).
 */
export const REMOTE_WS_UNAUTHORIZED = 4401;
export const REMOTE_WS_PENDING = 4403;
/** Revoked / denied / revoke-all */
export const REMOTE_WS_REVOKED = 4410;
/** Listener off (kill switch, idle-off, network-changed) — NOT a revocation */
export const REMOTE_WS_OFF = 4503;

/** `remote` in ~/.oh-my-agents/config.json */
export interface RemoteSettings {
  enabled: boolean;
  /** LAN (RFC1918) or Tailscale (100.64.0.0/10) IPv4 of this machine; '' = not chosen */
  bind: string;
  port: number;
}

export type RemoteErrorReason =
  | 'bad-bind'
  | 'bad-port'
  | 'listen-failed'
  | 'not-running'
  /** Saved as on, but not reopened after a server restart until the user confirms (S1) */
  | 'paused-after-restart'
  /** Turned off: 12 h without an authenticated remote request (S1) */
  | 'idle-off'
  /** Closed: the bind address vanished or changed kind (S2) */
  | 'network-changed'
  | 'unknown-device'
  | 'bad-name'
  | 'bad-code'
  /** The code was already presented once (burned on first use, M3) */
  | 'code-used'
  | 'rate-limited'
  | 'unauthorized'
  | 'pending'
  | 'bad-host'
  | 'bad-origin'
  | 'method-not-allowed'
  | 'not-found'
  /** Percent-encoded path on the phone listener (never sent by the app; refused before auth, qa-16 B1) */
  | 'bad-path'
  /** Request body over the 1 KB phone-listener limit */
  | 'too-large';

/** GET/PUT /api/remote */
export interface RemoteStatus {
  settings: RemoteSettings;
  running: boolean;
  /** http://bind:port while running */
  url?: string;
  /** Kind of the bind address while running (lan = plain HTTP, readable on that Wi-Fi) */
  transport?: RemoteTransport;
  /** Why it isn't running although enabled (e.g. the address is gone after a restart) */
  error?: RemoteErrorReason;
  /** When the server paused it by itself (paused-after-restart = server start, idle-off, network-changed): the laptop toast shows once per reason + time */
  pausedAt?: number;
}

/** tailscale = WireGuard-encrypted tailnet interface; lan = plain HTTP on the local network (incl. CGNAT 100.64/10 not on a Tailscale interface) */
export type RemoteTransport = 'tailscale' | 'lan';

/** GET /api/remote/interfaces — only allowed bind targets */
export interface RemoteInterface {
  name: string;
  address: string;
  kind: RemoteTransport;
  /**
   * primary = Tailscale or a Wi-Fi/Ethernet port (en*, eth*, wl*): offered and preselected.
   * other = virtual/bridge/VPN-like (bridge*, vmnet*, vboxnet*, docker*, utun* without Tailscale, awdl*, llw*, ap*, …):
   * still allowed, but folded under "Other networks" — a phone usually can't reach them (e.g. macOS bridge100 = VM/Internet Sharing).
   * A utun/100.64 address that `tailscale ip -4` doesn't confirm is another VPN → kind 'lan', group 'other' (sec-16 S16-5).
   */
  group: RemoteInterfaceGroup;
  /** Wi-Fi network name of this port when the OS tells us (macOS only; often hidden by the OS). Local UI only, never sent to phones */
  ssid?: string;
}

export type RemoteInterfaceGroup = 'primary' | 'other';

/** POST /api/remote/pairing */
export interface RemotePairing {
  code: string;
  /** Same pairing as a short code to type on /pair (REMOTE_TYPED_CODE_LEN chars, shown as "ABCD-2345") */
  typedCode: string;
  /** http://bind:port/pair#c=<code> (fragment: never sent to the server or logged) */
  url: string;
  expiresAt: number;
}

export type RemoteRole = 'view';
export type RemoteDeviceStatus = 'pending' | 'approved';

/** A paired phone (the token hash never leaves the server) */
export interface RemoteDevice {
  id: string;
  name: string;
  role: RemoteRole;
  status: RemoteDeviceStatus;
  createdAt: number;
  lastSeen: number;
  /** pending: createdAt + 10 min; approved: min(lastSeen + 30 d, createdAt + 90 d) */
  expiresAt: number;
  /** 6-digit confirmation code from sha256(token): the phone shows the same digits while waiting (M3) */
  sas: string;
  /** Requester IP at pairing */
  ip: string;
  /** User-agent summary at pairing, e.g. "iPhone · Safari" */
  agent: string;
  /** Listener kind it paired over */
  transport: RemoteTransport;
}

/** Remote listener access log line (no bodies, no tokens) */
export interface RemoteAccessEntry {
  ts: number;
  /** '-' = unauthenticated */
  deviceId: string;
  ip: string;
  method: string;
  /** Route pattern (e.g. /api/offices/:id/tasks), never the raw URL or query */
  route: string;
  status: number;
}

/** POST /api/remote/pair (remote listener) → token is returned once */
export interface RemotePairResult {
  token: string;
  /** device.sas — show it on the waiting screen */
  device: RemoteDevice;
}

/** GET /api/remote/me (remote listener, pending allowed) */
export interface RemoteMe {
  device: RemoteDevice;
}

/** First message on the remote /ws */
export type RemoteClientMessage = { type: 'auth'; token: string };
