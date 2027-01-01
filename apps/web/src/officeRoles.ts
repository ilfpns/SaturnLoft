import { useEffect, useSyncExternalStore } from 'react';
import type { OfficeRoles, RoleDef } from '@oma/shared';
import { fetchRoles } from './api.ts';
import { useStore } from './store.ts';
import { REMOTE } from './remote/mode.ts';

/**
 * The harness roles of an office (`GET /api/offices/:id/roles`, dev3-47): one request per office, kept 30 s, shared by
 * the agent panel, planet tags, the Tasks roster and task cards. No harness (409/404) → empty.
 * qa-30 A4: asked only for a project with an agent team (a harness runtime) — a plain folder or a repository without a
 * team has no roles, and the server answers 400/409 (a console error on every agent panel, the tour's Tasks stop).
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
  // dev-92: never on the phone remote (roles aren't among the routes a phone may read: a 404 on every open)
  const team = useStore((s) => !REMOTE && hasTeam(s.runtimes, officeId));
  useEffect(() => {
    if (officeId && team) loadRoles(officeId);
  }, [officeId, team]);
  return officeId && team ? cache.get(officeId)?.data : null;
}

/** qa-30 A4: only a project with an agent team (a harness runtime, any state) has roles to ask for */
export const hasTeam = (runtimes: Readonly<Record<string, unknown>>, officeId: string | null | undefined): boolean => !!officeId && !!runtimes[officeId];

/** just the role definitions (for resolveRole) */
export const roleDefs = (r: OfficeRoles | null | undefined): RoleDef[] => (r?.roles ?? []).flatMap((x) => (x.role ? [x.role] : []));

/** tests only */
export function setRolesForTest(officeId: string, data: OfficeRoles | null): void {
  cache.set(officeId, { at: Date.now(), data });
  changed();
}
