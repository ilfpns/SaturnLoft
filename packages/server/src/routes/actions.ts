import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { CommitDraft, GitActionPreview, GitActionResult, GitActionsInfo } from '@oma/shared';
import { isActionError, type ActionError } from '../git/actions.ts';
import { errBody } from '../harness/oma/service.ts';

/** 저장소 조작 서비스 (GitActions) */
export interface ActionSource {
  preview(officeId: string, body: unknown): Promise<GitActionPreview | ActionError>;
  execute(officeId: string, body: unknown): Promise<GitActionResult | ActionError>;
  draft(officeId: string): Promise<CommitDraft | ActionError>;
  /** 모르는 저장소면 404 */
  info(officeId: string): Promise<GitActionsInfo | ActionError>;
  setAutoFetch(officeId: string, on: boolean): boolean;
}

export const SESSION_HEADER = 'x-oma-session';

/**
 * 웹 앱 주소 (vite). OMA_WEB_ORIGIN=쉼표 목록으로 더할 수 있다.
 * selfPort: 서버가 웹 빌드를 직접 내보낼 때(CLI) 그 실제 포트의 주소만 허용한다 — vite 기본 포트(5173)는 넣지 않는다.
 * (CLI 사용자에게 5173은 남의 개발 서버일 수 있다: 그 페이지가 /ws로 에이전트 로그를 읽으면 안 된다)
 */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env, selfPort?: number): Set<string> {
  const hosts = ['127.0.0.1', 'localhost'];
  const set = new Set(hosts.map((h) => `http://${h}:${selfPort ?? 5173}`));
  for (const o of (env.OMA_WEB_ORIGIN ?? '').split(',')) if (o.trim()) set.add(o.trim().replace(/\/$/, ''));
  return set;
}

export interface ActionRouteOptions {
  /** 프로세스마다 새로 만드는 세션 토큰 (테스트에서 고정) */
  sessionToken?: string;
  origins?: Set<string>;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * GET /api/session → { token }
 * GET /api/repos/:officeId/actions → 최근 기록·자동 fetch·git 에이전트
 * POST /api/repos/:officeId/actions/preview · /actions · /actions/draft · /actions/auto-fetch
 * POST은 모두 CSRF 검사: Origin이 웹 앱 주소이고 세션 토큰 헤더가 맞아야 한다.
 */
/** POST 공통 CSRF 검사 (preHandler): Origin이 웹 앱 주소이고 세션 토큰 헤더가 맞아야 한다 */
export type CsrfGuard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export function csrfGuard(token: string, origins: Set<string>): CsrfGuard {
  return async (req, reply) => {
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !origins.has(origin)) return reply.code(403).send({ error: 'origin not allowed' });
    const h = req.headers[SESSION_HEADER];
    if (typeof h !== 'string' || !same(h, token)) return reply.code(403).send({ error: 'bad session token' });
  };
}

export function registerActionRoutes(app: FastifyInstance, actions: ActionSource, opts: ActionRouteOptions = {}): { token: string; guard: CsrfGuard } {
  const token = opts.sessionToken ?? randomBytes(24).toString('base64url');
  const guard = csrfGuard(token, opts.origins ?? allowedOrigins());

  const send = <T extends object>(reply: FastifyReply, r: T | ActionError) => (isActionError(r) ? reply.code(r.status).send(errBody(r)) : r);

  app.get('/api/session', async () => ({ token }));

  app.get<{ Params: { officeId: string } }>('/api/repos/:officeId/actions', async (req, reply) => send(reply, await actions.info(req.params.officeId)));

  app.post<{ Params: { officeId: string } }>('/api/repos/:officeId/actions/preview', { preHandler: guard }, async (req, reply) =>
    send(reply, await actions.preview(req.params.officeId, req.body)),
  );

  app.post<{ Params: { officeId: string } }>('/api/repos/:officeId/actions', { preHandler: guard }, async (req, reply) =>
    send(reply, await actions.execute(req.params.officeId, req.body)),
  );

  app.post<{ Params: { officeId: string } }>('/api/repos/:officeId/actions/draft', { preHandler: guard }, async (req, reply) =>
    send(reply, await actions.draft(req.params.officeId)),
  );

  app.post<{ Params: { officeId: string }; Body: { on?: unknown } }>('/api/repos/:officeId/actions/auto-fetch', { preHandler: guard }, async (req, reply) => {
    const on = req.body?.on;
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on must be boolean' });
    return actions.setAutoFetch(req.params.officeId, on) ? { autoFetch: on } : reply.code(404).send({ error: 'unknown repo' });
  });

  return { token, guard };
}
