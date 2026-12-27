import type { FastifyReply, FastifyRequest } from 'fastify';
import type { TeamAccess } from '@oma/shared';

/** What a team route needs: `full` = changes, `read` = viewing (also allowed when the license is read-only) */
export type TeamMode = 'full' | 'read';

export interface TeamAccessSource {
  teamAccess(): Promise<TeamAccess>;
}

/**
 * preHandler for future ee/ routes. Team features off (no license service) → 404, as if the route didn't exist.
 * Personal routes must never use this.
 */
export function requireTeam(license: TeamAccessSource | undefined, mode: TeamMode) {
  return async (_req: FastifyRequest, reply: FastifyReply) => {
    if (!license) return reply.code(404).send({ error: 'not found' });
    const access = await license.teamAccess();
    if (access === 'full' || (mode === 'read' && access === 'read-only')) return;
    return reply.code(403).send({ error: access === 'none' ? 'team license required' : 'team license is read-only', teamAccess: access });
  };
}
