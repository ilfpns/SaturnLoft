import type { AgentState, RoleDef, Task } from '@oma/shared';

/**
 * Which role an agent plays (dev3-47): the harness role first, then hints, else none.
 * 1. harness — its herdr name is `<prefix>-<role>` (or `-<n>`), or the harness gave it a Task with that role
 * 2. agentDef — `meta.agentDef` (a Claude `--agent <def>`, when a source reports it; Claude transcripts don't today)
 * 3. name — the herdr name's last part (`oma-dev` → `dev`), shown as inferred
 * 4. none
 */
export type AgentRole =
  | { source: 'harness'; name: string; role: RoleDef; lead: boolean }
  | { source: 'agentDef' | 'name'; name: string; inferred: true }
  | { source: 'none' };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** the herdr agent name (pane name) of an agent, if it runs in herdr */
export function herdrName(a: AgentState): string | undefined {
  const h = a.meta?.herdr;
  return (typeof h === 'object' && h !== null ? str((h as { name?: unknown }).name) : undefined) ?? undefined;
}

export function resolveRole(a: AgentState, ctx: { prefix?: string; roles?: readonly RoleDef[]; tasks?: readonly Task[] } = {}): AgentRole {
  const roles = ctx.roles ?? [];
  const name = herdrName(a) ?? a.name;
  if (ctx.prefix && roles.length) {
    for (const r of roles) {
      const base = `${ctx.prefix}-${r.name}`;
      if (name === base || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`).test(name)) return { source: 'harness', name: r.name, role: r, lead: r.orchestrator };
    }
  }
  // the harness handed it a Task with a role it knows
  const task = (ctx.tasks ?? []).filter((t) => t.assignee === a.id && t.role).sort((x, y) => (y.startedAt ?? 0) - (x.startedAt ?? 0))[0];
  const byTask = task ? roles.find((r) => r.name === task.role) : undefined;
  if (byTask) return { source: 'harness', name: byTask.name, role: byTask, lead: byTask.orchestrator };
  const def = str(a.meta?.agentDef);
  if (def) return { source: 'agentDef', name: def, inferred: true };
  const h = herdrName(a);
  const m = h ? /^[a-z0-9]+(?:-[a-z0-9]+)*-([a-z][a-z0-9]*)(?:-\d+)?$/.exec(h) : null;
  if (m) return { source: 'name', name: m[1]!, inferred: true };
  return { source: 'none' };
}

/** "write: src/**, docs/**" · "read-only" · "+ git commit" — permissions in one line */
export function permissionLine(r: RoleDef, t: (k: 'ar.readOnly' | 'ar.writeAll' | 'ar.writePaths' | 'ar.git', p?: Record<string, string>) => string): string {
  const parts: string[] = [];
  if (!r.permissions.write) parts.push(t('ar.readOnly'));
  else parts.push(r.permissions.paths.length ? t('ar.writePaths', { paths: r.permissions.paths.slice(0, 3).join(', ') + (r.permissions.paths.length > 3 ? '…' : '') }) : t('ar.writeAll'));
  if (r.permissions.git && r.permissions.git !== 'none') parts.push(t('ar.git', { git: r.permissions.git }));
  return parts.join(' · ');
}

/** a short role word for a planet tag / card next to the agent name — only when it adds something (`oma-dev` + `dev` adds nothing) */
export function roleSuffix(displayName: string, r: AgentRole): string | undefined {
  if (r.source === 'none') return undefined;
  if (displayName === r.name || displayName.endsWith(`-${r.name}`) || new RegExp(`-${r.name}-\\d+$`).test(displayName)) return undefined;
  return r.name;
}

/** the role word to show after a name (task cards, graph nodes): only when the name doesn't already say it */
export function roleWord(name: string | undefined, role: string | undefined): string | undefined {
  if (!role || !name) return undefined;
  return name === role || name.endsWith(`-${role}`) || new RegExp(`-${role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`).test(name) ? undefined : role;
}
