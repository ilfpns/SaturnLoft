import type { RemoteAccessEntry, RemoteDevice, RemoteErrorReason, RemoteInterface, RemoteMe, RemotePairResult, RemotePairing, RemoteSettings, RemoteStatus } from '@oma/shared';
import { guardedFetch } from '../api.ts';
import { t } from '../i18n/index.ts';
import { REASON_KEYS } from './mode.ts';

/** Phone access routes (contract: .herdr/tasks/b40-api.md). Local ones run on 127.0.0.1 with the CSRF session header. */

export class RemoteApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason?: RemoteErrorReason,
  ) {
    super(reason && reason in REASON_KEYS ? t(REASON_KEYS[reason]) : t('ph.err.generic'));
  }
}

async function read<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { reason?: RemoteErrorReason };
  if (!res.ok) throw new RemoteApiError(res.status, body.reason);
  return body;
}

const get = async <T>(url: string): Promise<T> => read<T>(await fetch(url, { cache: 'no-store' }));
const send = async <T>(url: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown): Promise<T> => read<T>(await guardedFetch(url, { method, ...(body !== undefined ? { body } : {}) }));

// ─── laptop (local listener) ─────────────────────────────────

export const fetchRemoteStatus = () => get<RemoteStatus>('/api/remote');
export const putRemote = (patch: Partial<RemoteSettings>) => send<RemoteStatus>('/api/remote', 'PUT', patch);
export const fetchInterfaces = () => get<{ interfaces: RemoteInterface[] }>('/api/remote/interfaces').then((r) => r.interfaces);
export const createPairing = () => send<RemotePairing>('/api/remote/pairing', 'POST');
export const fetchDevices = () => get<{ devices: RemoteDevice[] }>('/api/remote/devices').then((r) => r.devices);
export const approveDevice = (id: string) => send<{ device: RemoteDevice }>(`/api/remote/devices/${encodeURIComponent(id)}/approve`, 'POST');
/** Deny (pending) or revoke (approved) — same route */
export const removeDevice = (id: string) => send<{ ok: true }>(`/api/remote/devices/${encodeURIComponent(id)}`, 'DELETE');
export const revokeAll = () => send<{ ok: true; revoked: number }>('/api/remote/revoke-all', 'POST');
export const fetchAccessLog = (limit: number) => get<{ entries: RemoteAccessEntry[] }>(`/api/remote/log?limit=${limit}`).then((r) => r.entries);

// ─── phone (remote listener) ─────────────────────────────────

/** POST /api/remote/pair — no token yet, no CSRF (no cookies on the remote listener) */
export async function pairPhone(code: string, deviceName: string): Promise<RemotePairResult> {
  const res = await fetch('/api/remote/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, deviceName }), credentials: 'omit', cache: 'no-store' });
  return read<RemotePairResult>(res);
}

/** GET /api/remote/me with the new token (pending allowed). 401 = denied or expired */
export async function fetchMe(token: string): Promise<RemoteMe> {
  const res = await fetch('/api/remote/me', { headers: { authorization: `Bearer ${token}` }, credentials: 'omit', cache: 'no-store' });
  return read<RemoteMe>(res);
}
