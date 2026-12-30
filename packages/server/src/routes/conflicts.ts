import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Conflict, OfficeConflicts } from '@oma/shared';
import { errBody, isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { CsrfGuard } from './actions.ts';

/** 충돌 점검 (ConflictScanner) — 라우트가 쓰는 것만 */
export interface ConflictSource {
  list(officeId: string): Promise<OfficeConflicts | OmaError>;
  scan(officeId: string): Promise<Conflict[] | OmaError>;
  action(conflictId: string, actionId: string): Promise<{ conflict: Conflict; conflicts: Conflict[] } | OmaError>;
}

const send = <T extends object>(reply: FastifyReply, r: T | OmaError) => (isOmaError(r) ? reply.code(r.status).send(errBody(r)) : r);

/**
 * GET  /api/offices/:id/conflicts              → { conflicts, scannedAt }
 * POST /api/offices/:id/conflicts/scan         → 지금 다시 검사 (CSRF)
 * POST /api/conflicts/:id/actions/:action      → 해결 조치 (CSRF, 앱 권한 안의 것만; actionGuard = CSRF + lock holder check, sec-26)
 * 초기화 전 오피스는 409.
 */
export function registerConflictRoutes(app: FastifyInstance, src: ConflictSource, guard: CsrfGuard, actionGuard: CsrfGuard = guard): void {
  type P = { Params: { id: string } };
  app.get<P>('/api/offices/:id/conflicts', async (req, reply) => send(reply, await src.list(req.params.id)));
  app.post<P>('/api/offices/:id/conflicts/scan', { preHandler: guard }, async (req, reply) => {
    const r = await src.scan(req.params.id);
    if (isOmaError(r)) return reply.code(r.status).send(errBody(r));
    return src.list(req.params.id);
  });
  app.post<{ Params: { id: string; action: string } }>('/api/conflicts/:id/actions/:action', { preHandler: actionGuard }, async (req, reply) =>
    send(reply, await src.action(req.params.id, req.params.action)),
  );
}
