import type { PaneStartResult } from '@oma/shared';
import { fetchRoles, startPane } from '../api.ts';

/** the lead's role file name from its herdr name (`<prefix>-<role>`), else the office's orchestrator role */
export function leadRoleName(lead: string | undefined, roles: { prefix: string; roles: { role?: { name: string; orchestrator: boolean } }[] }): string | undefined {
  if (lead && lead.startsWith(`${roles.prefix}-`)) {
    const name = lead.slice(roles.prefix.length + 1);
    if (roles.roles.some((r) => r.role?.name === name)) return name;
  }
  return roles.roles.find((r) => r.role?.orchestrator)?.role?.name;
}

/**
 * Start the project's Master pane through the normal start path (the same as the chat's "Master 시작하기", qa-28 N3):
 * the server refuses on open conflicts and never answers herdr's folder-trust question — no bypass / auto flags.
 * undefined = the team has no orchestrator role
 */
export async function startLead(officeId: string, lead?: string): Promise<PaneStartResult | undefined> {
  const name = leadRoleName(lead, await fetchRoles(officeId));
  return name ? startPane(officeId, name) : undefined;
}
