import type { FastifyInstance, FastifyReply } from 'fastify';
import { isGitInitError, type GitInitError, type GitInitService } from '../git/gitInit.ts';
import type { CsrfGuard } from './actions.ts';

const send = <T extends object>(reply: FastifyReply, r: T | GitInitError) =>
  isGitInitError(r) ? reply.code(r.status).send({ error: r.error, ...(r.refused ? { refused: r.refused } : {}) }) : r;

/**
 * "바뀐 내용 기록 만들기" (D119)
 * GET  /api/offices/:id/git-init → the confirm card's data, or why it's refused
 * POST /api/offices/:id/git-init → git init + first commit (CSRF: web app origin + session token; local listener only —
 *      the phone listener answers GET only)
 * POST /api/offices/:id/git-init/undo → remove it again while that first commit is the only one
 */
export function registerGitInitRoutes(app: FastifyInstance, service: Pick<GitInitService, 'preview' | 'create' | 'undo'>, guard: CsrfGuard): void {
  app.get<{ Params: { id: string } }>('/api/offices/:id/git-init', async (req, reply) => send(reply, await service.preview(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/offices/:id/git-init', { preHandler: guard }, async (req, reply) => send(reply, await service.create(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/offices/:id/git-init/undo', { preHandler: guard }, async (req, reply) => send(reply, await service.undo(req.params.id)));
}
