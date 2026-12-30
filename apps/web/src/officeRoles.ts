import { useEffect, useSyncExternalStore } from 'react';
import type { OfficeRoles, RoleDef } from '@oma/shared';
import { fetchRoles } from './api.ts';

/**
 * The harness roles of an office (`GET /api/offices/:id/roles`, dev3-47): one request per office, kept 30 s, shared by
 * the agent panel, planet tags, the Tasks roster and task cards. No harness (409/404) → empty.
 */
const TTL_MS = 30_000;
const cache = new Map<string, { at: number; data: OfficeRoles | null }>();
const pending = new Set<string>();
const subs = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  for (const l of subs) l();
};
const subscribe = (l: () => void) => {
  subs.add(l);
  return () => void subs.delete(l);
};

export function loadRoles(officeId: string, force = false): void {
  const have = cache.get(officeId);
  if (pending.has(officeId) || (!force && have && Date.now() - have.at < TTL_MS)) return;
  pending.add(officeId);
  fetchRoles(officeId)
    .then(
      (data) => cache.set(officeId, { at: Date.now(), data }),
      () => cache.set(officeId, { at: Date.now(), data: null }),
    )
    .finally(() => {
      pending.delete(officeId);
      changed();
    });
}

/** roles + prefix + live panes per role (undefined until loaded, null = no harness) */
export function useOfficeRoles(officeId: string | null | undefined): OfficeRoles | null | undefined {
  useSyncExternalStore(subscribe, () => version, () => version);
  useEffect(() => {
    if (officeId) loadRoles(officeId);
  }, [officeId]);
  return officeId ? cache.get(officeId)?.data : null;
}

/** just the role definitions (for resolveRole) */
export const roleDefs = (r: OfficeRoles | null | undefined): RoleDef[] => (r?.roles ?? []).flatMap((x) => (x.role ? [x.role] : []));

/** tests only */
export function setRolesForTest(officeId: string, data: OfficeRoles | null): void {
  cache.set(officeId, { at: Date.now(), data });
  changed();
}
