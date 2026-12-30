import type { FastifyInstance, FastifyReply } from 'fastify';
import type { HarnessInitResult, HarnessStatus, PrefixCheck } from '@oma/shared';
import { errBody, isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { CsrfGuard } from './actions.ts';
import type { RuntimeInfoSource } from '../harness/runtime/runtimes.ts';

/** 오피스 하네스 (`.oma/`) 서비스 (OmaService) */
export interface HarnessSource {
  status(officeId: string): Promise<HarnessStatus | OmaError>;
  /** GET /harness: status, but "not a git repository root" is 200 with `notRepo` (qa-25 N2). Default: status */
  view?(officeId: string): Promise<HarnessStatus | OmaError>;
  init(officeId: string, body: unknown): Promise<HarnessInitResult | OmaError>;
  prefixCheck(officeId: string, prefix: string): Promise<PrefixCheck | OmaError>;
  /** 런타임용 (OmaService). 없으면 오피스 하네스 런타임을 띄우지 않는다 */
  runtimeInfo?: RuntimeInfoSource;
  /** `.oma/`가 커밋돼 있나 (도는 런타임을 멈추는 점검 — M8) */
  committed?: (root: string) => Promise<boolean>;
}

const send = <T extends object>(reply: FastifyReply, r: T | OmaError) => (isOmaError(r) ? reply.code(r.status).send(errBody(r)) : r);

/**
 * GET  /api/offices/:id/harness → 상태 (설정·역할·잠금·exclude)
 * POST /api/offices/:id/harness/init → `.oma/` 생성 (CSRF 검사)
 * GET  /api/offices/:id/harness/prefix-check?prefix=
 * git 저장소가 아닌 오피스(라운지 등)는 400. 단 GET /harness는 저장소 맨 위가 아닌 폴더를 200 + `notRepo`로 (qa-25 N2)
 */
export function registerHarnessRoutes(app: FastifyInstance, harness: HarnessSource, guard: CsrfGuard): void {
  app.get<{ Params: { id: string } }>('/api/offices/:id/harness', async (req, reply) => send(reply, await (harness.view ? harness.view(req.params.id) : harness.status(req.params.id))));

  app.post<{ Params: { id: string } }>('/api/offices/:id/harness/init', { preHandler: guard }, async (req, reply) =>
    send(reply, await harness.init(req.params.id, req.body)),
  );

  app.get<{ Params: { id: string }; Querystring: { prefix?: string } }>('/api/offices/:id/harness/prefix-check', async (req, reply) => {
    const prefix = req.query.prefix;
    if (typeof prefix !== 'string') return reply.code(400).send({ error: 'prefix required' });
    return send(reply, await harness.prefixCheck(req.params.id, prefix));
  });
}
