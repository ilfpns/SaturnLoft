import type { FastifyInstance } from 'fastify';
import type { ChatView } from '@oma/shared';
import { errBody, isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { ChatPost } from '../harness/chat/service.ts';
import type { CsrfGuard } from './actions.ts';

export interface ChatSource {
  view(officeId: string): Promise<ChatView>;
  post(officeId: string, body: unknown): Promise<ChatPost | OmaError>;
}

/**
 * Master chat (plan-11 D79) — laptop UI only: not registered on the phone listener (its golden route list), writes are
 * CSRF-guarded (and refused while another SaturnLoft holds the office, like the other `.oma/` writers).
 * GET  /api/offices/:id/chat                                → ChatView (lead, availability, queue, history)
 * POST /api/offices/:id/chat { text, mode, confirmCommand } → chat: to the lead pane · goal: the goal input (origin chat)
 *   { needConfirm, lines } (200, nothing sent) when a line starts with / ! # and confirmCommand isn't true — the UI asks once more
 */
export function registerChatRoutes(app: FastifyInstance, chat: ChatSource, guard: CsrfGuard): void {
  type P = { Params: { id: string } };
  app.get<P>('/api/offices/:id/chat', async (req) => chat.view(req.params.id));
  app.post<P>('/api/offices/:id/chat', { preHandler: guard }, async (req, reply) => {
    const r = await chat.post(req.params.id, req.body);
    if (isOmaError(r)) return reply.code(r.status).send(errBody(r));
    return r;
  });
}
