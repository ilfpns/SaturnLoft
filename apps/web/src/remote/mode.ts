import { create } from 'zustand';
import { REMOTE_WS_PENDING, REMOTE_WS_REVOKED, REMOTE_WS_UNAUTHORIZED, type RemoteErrorReason } from '@oma/shared';

/**
 * Phone access (B40 slice 1, view only). The phone opens the app from the remote listener (bind:port, a LAN or Tailscale IPv4);
 * the laptop always uses 127.0.0.1. So "remote mode" = the page host isn't loopback. Remote mode only takes things away
 * (controls hidden, the server refuses writes anyway), so detecting it from the host is safe.
 */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isRemoteHost(hostname: string): boolean {
  return hostname !== '' && !LOOPBACK.has(hostname.toLowerCase());
}

/** 100.64.0.0/10 — the server only offers a 100.x bind when it is the Tailscale interface (sec-15 M1) */
export function isTailscaleIp(host: string): boolean {
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

export const REMOTE: boolean = typeof location !== 'undefined' && isRemoteHost(location.hostname);
export const remoteTransport = (): 'tailscale' | 'lan' => (typeof location !== 'undefined' && isTailscaleIp(location.hostname) ? 'tailscale' : 'lan');

/**
 * Views this device may open: the phone has no settings (phone), connections or task graph (goal box, gates, roles = controls);
 * the laptop has no phone home.
 */
export function allowedView<V extends string>(view: V, remote: boolean): V | 'home' | 'office' {
  if (remote) return view === 'phone' || view === 'connections' || view === 'graph' ? 'home' : view;
  return view === 'home' ? 'office' : view;
}

/** /pair on the remote listener (the pairing page, before there is a token) */
export const isPairPath = (pathname: string): boolean => pathname.replace(/\/+$/, '') === '/pair';

// ─── token (memory + localStorage, sec-15 S3) ───────────────

export const TOKEN_KEY = 'oma.remoteToken';
let memToken: string | null | undefined;

export function getToken(): string | null {
  if (memToken !== undefined) return memToken;
  try {
    memToken = localStorage.getItem(TOKEN_KEY);
  } catch {
    memToken = null;
  }
  return memToken;
}

/** false = the browser can't keep it (private mode, storage blocked) */
export function setToken(token: string): boolean {
  memToken = token;
  try {
    localStorage.setItem(TOKEN_KEY, token);
    return localStorage.getItem(TOKEN_KEY) === token;
  } catch {
    return false;
  }
}

export function clearToken(): void {
  memToken = null;
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // nothing stored
  }
}

/** Can this browser keep the token? (checked before pairing so the phone doesn't burn a one-time code) */
export function storageWorks(): boolean {
  try {
    const k = 'oma.storageCheck';
    localStorage.setItem(k, '1');
    const ok = localStorage.getItem(k) === '1';
    localStorage.removeItem(k);
    return ok;
  } catch {
    return false;
  }
}

// ─── remote session state ────────────────────────────────────

/** ok = paired + approved · unpaired = no token · pending = not approved yet · revoked = 401/4401/4410 (token wiped) */
export type RemotePhase = 'ok' | 'unpaired' | 'pending' | 'revoked';

/**
 * WS 4503 = phone access turned off on the laptop (kill switch, idle-off, network change). Not a revocation: the token
 * stays valid and the phone keeps retrying (b40-api v3, sec-16 S16-4). Mirrors `REMOTE_WS_OFF` from dev-59 —
 * switch to the shared constant once it is in `@oma/shared`.
 */
export const REMOTE_WS_OFF = 4503;

interface RemoteSession {
  phase: RemotePhase;
  /** last time the WS was open (the "showing 18:40" line while unreachable) */
  syncedAt: number | null;
  /** the last close was 4503 (phone access off on the laptop) — cleared when data arrives again */
  off: boolean;
  setPhase: (p: RemotePhase) => void;
  setOff: (off: boolean) => void;
  markSynced: () => void;
}

export const useRemoteSession = create<RemoteSession>((set) => ({
  phase: REMOTE && !getToken() ? 'unpaired' : 'ok',
  syncedAt: null,
  off: false,
  setPhase: (phase) => set({ phase }),
  setOff: (off) => set({ off }),
  // data arrived → approved (a pending phone that got approved while waiting)
  markSynced: () => set((s) => ({ syncedAt: Date.now(), off: false, phase: s.phase === 'pending' ? 'ok' : s.phase })),
}));

/** The laptop said this phone is no longer allowed → forget the token */
export function revoked(): void {
  clearToken();
  useRemoteSession.getState().setPhase('revoked');
}

/**
 * WS close code → what the phone shows (undefined = ordinary disconnect, retry with backoff).
 * 4401/4410 (revoked, denied, revoke-all) → wipe the token, "pair again" (b40-api v3, sec-15 S3).
 * 4503 (listener off) is not here on purpose: keep the token and retry (see `REMOTE_WS_OFF`).
 */
export function phaseForClose(code: number): RemotePhase | undefined {
  if (code === REMOTE_WS_UNAUTHORIZED || code === REMOTE_WS_REVOKED) return 'revoked';
  if (code === REMOTE_WS_PENDING) return 'pending';
  return undefined;
}

/** Same-origin `/api/...` request? (only those get the bearer token) */
export function isApiRequest(url: string, origin: string): boolean {
  try {
    const u = new URL(url, origin);
    return u.origin === origin && u.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

/**
 * Remote mode: every same-origin /api request carries `Authorization: Bearer`. A 401 means revoked/expired → wipe the token.
 * One wrapper instead of touching every call site (the app's fetches are relative /api URLs).
 */
export function installRemoteFetch(): void {
  const base = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!isApiRequest(url, location.origin)) return base(input, init);
    const token = getToken();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (token) headers.set('authorization', `Bearer ${token}`);
    const res = await base(input, { ...init, headers, credentials: 'omit' });
    // /api/remote/me 401 = denied (the pair page handles it itself)
    if (res.status === 401 && !url.includes('/api/remote/')) revoked();
    return res;
  };
}

// ─── server error reasons → words ────────────────────────────

export const REASON_KEYS = {
  'bad-bind': 'ph.err.badBind',
  'bad-port': 'ph.err.badPort',
  'listen-failed': 'ph.err.listenFailed',
  'not-running': 'ph.err.notRunning',
  'unknown-device': 'ph.err.unknownDevice',
  'bad-name': 'ph.err.badName',
  'bad-code': 'pair.expired',
  'code-used': 'pair.expired',
  'paused-after-restart': 'ph.paused',
  'idle-off': 'ph.idleOff',
  'network-changed': 'ph.networkChanged',
  'rate-limited': 'pair.rateLimited',
  unauthorized: 'pair.denied',
  pending: 'pair.waiting',
  'bad-host': 'ph.err.generic',
  'bad-origin': 'ph.err.generic',
  'method-not-allowed': 'ph.err.generic',
  'not-found': 'ph.err.generic',
  'bad-path': 'ph.err.generic',
  'too-large': 'ph.err.generic',
} as const satisfies Record<RemoteErrorReason, string>;

/** Phone name: printable, trimmed, ≤ 32 characters (server also strips control/bidi characters, sec-15 M8) */
export const NAME_MAX = 32;
export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '').trim().slice(0, NAME_MAX);
}

/** First guess for the phone name from the user agent */
export function defaultPhoneName(ua: string): string {
  if (/iPad/.test(ua)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  return 'Phone';
}

export const isIos = (ua: string): boolean => /iPhone|iPad|iPod/.test(ua);
