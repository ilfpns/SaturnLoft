import type { FastifyInstance, FastifyReply } from 'fastify';
import type { OfficeRoles, PaneStartPlan, PaneStartResult, RolePreview, SkillStatus } from '@oma/shared';
import { errBody, isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { CsrfGuard } from './actions.ts';

/** 하네스 "역할" 탭 (RoleService) + `/oma-agent` 스킬 설치 */
export interface RoleSource {
  list(officeId: string): Promise<OfficeRoles | OmaError>;
  preview(officeId: string, body: unknown, editing?: string): Promise<RolePreview | OmaError>;
  save(officeId: string, body: unknown, editing?: string): Promise<RolePreview | OmaError>;
  remove(officeId: string, name: string): Promise<{ removed: string } | OmaError>;
  startPlan(officeId: string, name: string): Promise<PaneStartPlan | OmaError>;
  start(officeId: string, name: string): Promise<PaneStartResult | OmaError>;
}

export interface SkillSource {
  status(): Promise<SkillStatus>;
  install(body: unknown): Promise<SkillStatus | OmaError>;
}

const send = <T extends object>(reply: FastifyReply, r: T | OmaError) => (isOmaError(r) ? reply.code(r.status).send(errBody(r)) : r);

/**
 * GET    /api/offices/:id/roles                       → 역할 목록 + 연결된 pane
 * POST   /api/offices/:id/roles/preview               → 폼 미리보기 (쓰지 않음, ?editing=<name>)
 * POST   /api/offices/:id/roles                       → 새 역할 (`.oma/roles/<name>.md`, 있으면 거절)
 * PUT    /api/offices/:id/roles/:name                 → 편집 (이름은 못 바꿈)
 * DELETE /api/offices/:id/roles/:name
 * POST   /api/offices/:id/roles/:name/start/preview   → 실행할 herdr 명령 + 막는 충돌
 * POST   /api/offices/:id/roles/:name/start           → pane 띄우기
 * GET    /api/skills/oma-agent                        → 설치 상태
 * POST   /api/skills/oma-agent/install {confirm:true} → `~/.claude/skills/oma-agent/` (덮어쓰지 않음)
 * 쓰는 요청은 모두 CSRF 검사.
 */
export function registerRoleRoutes(app: FastifyInstance, roles: RoleSource, skill: SkillSource, guard: CsrfGuard): void {
  type P = { Params: { id: string } };
  type PN = { Params: { id: string; name: string } };
  app.get<P>('/api/offices/:id/roles', async (req, reply) => send(reply, await roles.list(req.params.id)));
  app.post<P & { Querystring: { editing?: string } }>('/api/offices/:id/roles/preview', { preHandler: guard }, async (req, reply) =>
    send(reply, await roles.preview(req.params.id, req.body, req.query.editing || undefined)),
  );
  app.post<P>('/api/offices/:id/roles', { preHandler: guard }, async (req, reply) => send(reply, await roles.save(req.params.id, req.body)));
  app.put<PN>('/api/offices/:id/roles/:name', { preHandler: guard }, async (req, reply) => send(reply, await roles.save(req.params.id, req.body, req.params.name)));
  app.delete<PN>('/api/offices/:id/roles/:name', { preHandler: guard }, async (req, reply) => send(reply, await roles.remove(req.params.id, req.params.name)));
  app.post<PN>('/api/offices/:id/roles/:name/start/preview', { preHandler: guard }, async (req, reply) => send(reply, await roles.startPlan(req.params.id, req.params.name)));
  app.post<PN>('/api/offices/:id/roles/:name/start', { preHandler: guard }, async (req, reply) => send(reply, await roles.start(req.params.id, req.params.name)));

  app.get('/api/skills/oma-agent', async () => skill.status());
  app.post('/api/skills/oma-agent/install', { preHandler: guard }, async (req, reply) => send(reply, await skill.install(req.body)));
}
