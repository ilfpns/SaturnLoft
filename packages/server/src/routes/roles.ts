import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AutoStartPlan, AutoStartStatus, OfficeRoles, PaneStartPlan, PaneStartResult, RolePreview, RoleScaleAsk, RoleScaleDown, SkillStatus } from '@oma/shared';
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

/** 빠진 역할 자동 시작 (AutoStarter) */
export interface AutoStartSource {
  status(officeId: string): Promise<AutoStartStatus | OmaError>;
  plan(officeId: string): Promise<AutoStartPlan | OmaError>;
  start(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError>;
  setEnabled(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError>;
  focus(officeId: string, body: unknown): Promise<{ ok: true } | OmaError>;
  ready(officeId: string, body: unknown): Promise<AutoStartStatus | OmaError>;
  cancel(officeId: string): Promise<AutoStartStatus | OmaError>;
  /** D78: approve the team as it is now (after it changed) and reconnect */
  approveTeam?(officeId: string): Promise<AutoStartStatus | OmaError>;
  /** dev2-46 "한 명 더": one more pane of an approved write role / close an idle extra one */
  scale?(officeId: string, role: string, opts?: { approve?: boolean }): Promise<PaneStartResult | RoleScaleAsk | OmaError>;
  scaleDown?(officeId: string, role: string, opts?: { agent?: string }): Promise<RoleScaleDown | OmaError>;
  /** dev3-54: close an idle pane of a deleted role */
  closeRetired?(officeId: string, agent: string): Promise<RoleScaleDown | OmaError>;
}

/**
 * GET  /api/offices/:id/autostart                 → 설정·대기 중 역할·띄운 담당 상태
 * GET  /api/offices/:id/autostart/plan            → 만들 탭·pane·명령·승인 모드 (실행하지 않음)
 * POST /api/offices/:id/autostart { always? }     → 확인 창 동의 → 띄우기 (always = 이 오피스는 다음부터 묻지 않음)
 * PUT  /api/offices/:id/autostart { enabled }     → "빠진 에이전트 자동 시작" 켜기/끄기
 * POST /api/offices/:id/autostart/focus { agent } → herdr에서 그 pane으로 (키는 보내지 않음)
 * POST /api/offices/:id/autostart/ready { agent } → "에이전트 준비됨" (codex confirm 대기) → 핸드셰이크
 * POST /api/offices/:id/autostart/cancel          → 띄우기 취소 (멈춘 herdr agent start를 끊는다, N3)
 * POST /api/offices/:id/autostart/approve-team    → D78: 바뀐 팀을 지금 모습으로 승인하고 다시 연결 (dev-79)
 * POST   /api/offices/:id/roles/:name/scale       → "한 명 더": 쓰기 역할의 pane `<prefix>-<role>-N` (dev2-46). 사용자 OK 전이면
 *                                                    200 { ask: scale.notApproved | scale.roleChanged } → 웹이 묻고 { approve: true } (dev3-57, qa-40 c1)
 * DELETE /api/offices/:id/roles/:name/scale       → 쉬는 추가 pane 하나 닫기 (기본·일하는 pane은 아님)
 * DELETE /api/offices/:id/autostart/retired/:agent → 지운 역할의 쉬는 pane 닫기 (dev3-54, 일하는 중이면 409)
 * 쓰는 요청은 모두 CSRF 검사. 로컬 서버에만 있다 (원격 리스너는 바꾸는 요청을 받지 않는다).
 */
export function registerAutoStartRoutes(app: FastifyInstance, auto: AutoStartSource, guard: CsrfGuard): void {
  type P = { Params: { id: string } };
  app.get<P>('/api/offices/:id/autostart', async (req, reply) => send(reply, await auto.status(req.params.id)));
  app.get<P>('/api/offices/:id/autostart/plan', async (req, reply) => send(reply, await auto.plan(req.params.id)));
  app.post<P>('/api/offices/:id/autostart', { preHandler: guard }, async (req, reply) => send(reply, await auto.start(req.params.id, req.body)));
  app.put<P>('/api/offices/:id/autostart', { preHandler: guard }, async (req, reply) => send(reply, await auto.setEnabled(req.params.id, req.body)));
  app.post<P>('/api/offices/:id/autostart/focus', { preHandler: guard }, async (req, reply) => send(reply, await auto.focus(req.params.id, req.body)));
  app.post<P>('/api/offices/:id/autostart/ready', { preHandler: guard }, async (req, reply) => send(reply, await auto.ready(req.params.id, req.body)));
  app.post<P>('/api/offices/:id/autostart/cancel', { preHandler: guard }, async (req, reply) => send(reply, await auto.cancel(req.params.id)));
  const approve = auto.approveTeam?.bind(auto);
  if (approve) app.post<P>('/api/offices/:id/autostart/approve-team', { preHandler: guard }, async (req, reply) => send(reply, await approve(req.params.id)));
  type PN = { Params: { id: string; name: string } };
  const scale = auto.scale?.bind(auto);
  const scaleDown = auto.scaleDown?.bind(auto);
  if (scale) app.post<PN>('/api/offices/:id/roles/:name/scale', { preHandler: guard }, async (req, reply) => {
      // dev3-57: { approve: true } = the user pressed [띄우기] on "한 명 더 띄울까요?" (OKs this role only)
      const body = req.body as { approve?: unknown } | undefined;
      return send(reply, await scale(req.params.id, req.params.name, { approve: body?.approve === true }));
    });
  if (scaleDown) app.delete<PN>('/api/offices/:id/roles/:name/scale', { preHandler: guard }, async (req, reply) => {
      const agent = (req.query as { agent?: unknown } | undefined)?.agent;
      return send(reply, await scaleDown(req.params.id, req.params.name, typeof agent === 'string' && agent ? { agent: agent.slice(0, 120) } : {}));
    });
  const closeRetired = auto.closeRetired?.bind(auto);
  if (closeRetired)
    app.delete<{ Params: { id: string; agent: string } }>('/api/offices/:id/autostart/retired/:agent', { preHandler: guard }, async (req, reply) => send(reply, await closeRetired(req.params.id, req.params.agent)));
}
