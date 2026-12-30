import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Gate, HarnessRuntimeState, IntegrationPreview, OfficeTasks, Task, TaskFiles } from '@oma/shared';
import { errBody, isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { CsrfGuard } from './actions.ts';

/** 오피스 하네스 런타임 (HarnessRuntimes) — 라우트가 쓰는 것만 */
export interface RuntimeSource {
  tasks(officeId: string): Promise<OfficeTasks | OmaError>;
  plan(officeId: string, goal: string): Promise<{ planner: string; tasks: Task[] } | OmaError>;
  patch(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError>;
  setPaused(officeId: string, paused: boolean): Promise<HarnessRuntimeState | OmaError>;
  files(officeId: string, taskId: string): Promise<TaskFiles | OmaError>;
  gates?(officeId: string): Promise<Gate[] | OmaError>;
  gateAction?(officeId: string, action: 'create' | 'approve' | 'reject', gateId: string | undefined, body: unknown): Promise<Gate | OmaError>;
  integration?(officeId: string): Promise<IntegrationPreview | OmaError>;
  discardIntegration?(officeId: string, body: unknown): Promise<IntegrationPreview | OmaError>;
}

const send = <T extends object>(reply: FastifyReply, r: T | OmaError) => (isOmaError(r) ? reply.code(r.status).send(errBody(r)) : r);

/**
 * GET   /api/offices/:id/tasks                    → { runtime, tasks }
 * POST  /api/offices/:id/goals { goal }           → Harness.plan() → 대기열 (CSRF)
 * PATCH /api/offices/:id/tasks/:taskId            → 편집·queued/skipped (CSRF, 실행 중이면 409)
 * GET   /api/offices/:id/tasks/:taskId/files      → 지시·결과 파일 (읽기 전용)
 * POST  /api/offices/:id/harness/pause|resume     (CSRF)
 * GET   /api/offices/:id/gates                    → Gate[]
 * POST  /api/offices/:id/gates { kind: push|pr }  → 게이트 만들기 (CSRF)
 * POST  /api/offices/:id/gates/:gateId/approve { note? } | reject { reason }  (CSRF, merge-main 승인은 main 머지)
 *       approve?soft=1 → 거절(409)도 200 { refused: { error, errorMsg? } }
 * GET   /api/offices/:id/integration              → "통합 비우기" 미리보기 (qa-23 M5)
 * POST  /api/offices/:id/integration/discard { confirm: true } → 통합 내용을 oma/parked-*로 남기고 기본 브랜치로 (CSRF)
 * 초기화 전 오피스는 409.
 */
export function registerRuntimeRoutes(app: FastifyInstance, rt: RuntimeSource, guard: CsrfGuard): void {
  type P = { Params: { id: string } };
  type PT = { Params: { id: string; taskId: string } };
  app.get<P>('/api/offices/:id/tasks', async (req, reply) => send(reply, await rt.tasks(req.params.id)));

  app.post<P>('/api/offices/:id/goals', { preHandler: guard }, async (req, reply) => {
    const body = req.body as { goal?: unknown } | undefined;
    const goal = typeof body?.goal === 'string' ? body.goal.trim() : '';
    if (!goal) return reply.code(400).send({ error: 'goal is required' });
    return send(reply, await rt.plan(req.params.id, goal));
  });

  app.patch<PT>('/api/offices/:id/tasks/:taskId', { preHandler: guard }, async (req, reply) => send(reply, await rt.patch(req.params.id, req.params.taskId, req.body)));

  app.get<PT>('/api/offices/:id/tasks/:taskId/files', async (req, reply) => send(reply, await rt.files(req.params.id, req.params.taskId)));

  type PG = { Params: { id: string; gateId: string } };
  const gates = rt.gates?.bind(rt);
  const gateAction = rt.gateAction?.bind(rt);
  if (gates && gateAction) {
    app.get<P>('/api/offices/:id/gates', async (req, reply) => {
      const r = await gates(req.params.id);
      return isOmaError(r) ? reply.code(r.status).send(errBody(r)) : { gates: r };
    });
    app.post<P>('/api/offices/:id/gates', { preHandler: guard }, async (req, reply) => send(reply, await gateAction(req.params.id, 'create', undefined, req.body)));
    for (const action of ['approve', 'reject'] as const) {
      app.post<PG & { Querystring: { soft?: string } }>(`/api/offices/:id/gates/:gateId/${action}`, { preHandler: guard }, async (req, reply) => {
        const r = await gateAction(req.params.id, action, req.params.gateId, req.body);
        // 화면의 승인(?soft=1): 거절된 main 머지(409)는 200 { refused } — 브라우저 콘솔에 "Failed to load resource 409"를 남기지 않고 사유를 보여 준다 (qa-11 P2-D)
        if (action === 'approve' && req.query.soft === '1' && isOmaError(r) && r.status === 409) return { refused: errBody(r) };
        return send(reply, r);
      });
    }
  }

  const integration = rt.integration?.bind(rt);
  const discard = rt.discardIntegration?.bind(rt);
  if (integration && discard) {
    app.get<P>('/api/offices/:id/integration', async (req, reply) => send(reply, await integration(req.params.id)));
    app.post<P>('/api/offices/:id/integration/discard', { preHandler: guard }, async (req, reply) => send(reply, await discard(req.params.id, req.body)));
  }

  for (const action of ['pause', 'resume'] as const) {
    app.post<P>(`/api/offices/:id/harness/${action}`, { preHandler: guard }, async (req, reply) => send(reply, await rt.setPaused(req.params.id, action === 'pause')));
  }
}
