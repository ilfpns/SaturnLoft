import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AcceptanceList, HarnessTakeoverStatus, Gate, HarnessGoal, HarnessRuntimeState, IntegrationPreview, OfficeTasks, Task, TaskFiles } from '@oma/shared';
import { errBody, isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { CsrfGuard } from './actions.ts';

/** 오피스 하네스 런타임 (HarnessRuntimes) — 라우트가 쓰는 것만 */
export interface RuntimeSource {
  tasks(officeId: string): Promise<OfficeTasks | OmaError>;
  plan(officeId: string, goal: string): Promise<{ planner: string; tasks: Task[] } | OmaError>;
  patch(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError>;
  setPaused(officeId: string, paused: boolean): Promise<HarnessRuntimeState | OmaError>;
  /** 등급 L 계획 미리보기 승인 (plan-12 D89) */
  approveGoal?(officeId: string, goalId: string): Promise<HarnessGoal | OmaError>;
  /** 사용자가 기준 통과·취소 (plan-12 H7c — 검증자 중 사람) */
  setCriterion?(officeId: string, goalId: string, criterionId: string, passes: unknown): Promise<AcceptanceList | OmaError>;
  /** 계약 승인·거절 (H7c contract-review) */
  contractDecision?(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError>;
  protectedDecision?(officeId: string, taskId: string, body: unknown): Promise<Task | OmaError>;
  protectedDiff?(officeId: string, taskId: string): Promise<{ files: string[]; diff: string } | OmaError>;
  gateDiff?(officeId: string, gateId: string): Promise<{ files: string[]; diff: string } | OmaError>;
  restartBranch?(officeId: string, taskId: string): Promise<Task | OmaError>;
  files(officeId: string, taskId: string): Promise<TaskFiles | OmaError>;
  gates?(officeId: string): Promise<Gate[] | OmaError>;
  gateAction?(officeId: string, action: 'create' | 'approve' | 'reject', gateId: string | undefined, body: unknown): Promise<Gate | OmaError>;
  integration?(officeId: string): Promise<IntegrationPreview | OmaError>;
  discardIntegration?(officeId: string, body: unknown): Promise<IntegrationPreview | OmaError>;
  /** 하네스 이어받기 (dev-73, plan-11 D77) */
  takeoverStatus?(officeId: string): Promise<HarnessTakeoverStatus | OmaError>;
  requestTakeover?(officeId: string, body: unknown): Promise<HarnessTakeoverStatus | OmaError>;
  cancelTakeover?(officeId: string): Promise<HarnessTakeoverStatus | OmaError>;
  rejectTakeover?(officeId: string): Promise<HarnessTakeoverStatus | OmaError>;
  acceptTakeover?(officeId: string): Promise<HarnessTakeoverStatus | OmaError>;
}

const send = <T extends object>(reply: FastifyReply, r: T | OmaError) => (isOmaError(r) ? reply.code(r.status).send(errBody(r)) : r);

/**
 * GET   /api/offices/:id/tasks                    → { runtime, tasks }
 * POST  /api/offices/:id/goals { goal }           → Harness.plan() → 대기열 (CSRF)
 * POST  /api/offices/:id/goals/:goalId/approve    → 계획 미리보기 승인 → 대기열 (CSRF, 미리보기가 아니면 409)
 * PATCH /api/offices/:id/goals/:goalId/criteria/:criterionId { passes } → 사람이 기준 확인 (CSRF)
 * POST  /api/offices/:id/tasks/:taskId/contract { approve, reason? }  → 계약 승인·거절 (CSRF, contract-review가 아니면 409)
 * GET   /api/offices/:id/tasks/:taskId/protected                    → P2 보호 파일 변경 { files, diff } (D101)
 * POST  /api/offices/:id/tasks/:taskId/protected { approve }        → P2 변경 머지·거절 (CSRF, protected-review가 아니면 409; 거절 = 서버가 되돌림, D106)
 * POST  /api/offices/:id/tasks/:taskId/restart-branch               → [브랜치 버리고 처음부터 다시] (CSRF, 실패한 쓰기 Task만, D106)
 * PATCH /api/offices/:id/tasks/:taskId            → 편집·queued/skipped (CSRF, 실행 중이면 409)
 * GET   /api/offices/:id/tasks/:taskId/files      → 지시·결과 파일 (읽기 전용)
 * POST  /api/offices/:id/harness/pause|resume     (CSRF)
 * GET   /api/offices/:id/gates                    → Gate[]
 * GET   /api/offices/:id/gates/:gateId/diff       → main 합치기가 더할 줄 { files, diff } (읽기 전용, dev-88 B5)
 * POST  /api/offices/:id/gates { kind: push|pr }  → 게이트 만들기 (CSRF)
 * POST  /api/offices/:id/gates/:gateId/approve { note? } | reject { reason }  (CSRF, merge-main 승인은 main 머지)
 *       approve?soft=1 → 거절(409)도 200 { refused: { error, errorMsg? } }
 * GET   /api/offices/:id/integration              → "통합 비우기" 미리보기 (qa-23 M5)
 * POST  /api/offices/:id/integration/discard { confirm: true } → 통합 내용을 oma/parked-*로 남기고 기본 브랜치로 (CSRF)
 * GET   /api/offices/:id/harness/takeover         → 잠금을 잡은 다른 서버 · 이어받기 단계 (dev-73)
 * POST  /api/offices/:id/harness/takeover { force? } → [여기서 이어받기] (CSRF. 잠금 가드는 없음 — 남이 잡고 있을 때 쓰는 길)
 * POST  /api/offices/:id/harness/takeover/cancel   → [그대로 두기] 요청 거두기 (CSRF)
 * POST  /api/offices/:id/harness/takeover/reject   → 보유자 [거절] (CSRF)
 * POST  /api/offices/:id/harness/takeover/accept   → 보유자 [넘겨주기] — 미완료 이어받기 뒤 확인이 필요한 오피스 (CSRF, sec-29 S29-2 c)
 * 이어받기 경로는 폰 허용 목록에 없다 (로컬 화면 전용).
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

  if (rt.approveGoal)
    app.post<{ Params: { id: string; goalId: string } }>('/api/offices/:id/goals/:goalId/approve', { preHandler: guard }, async (req, reply) =>
      send(reply, await rt.approveGoal!(req.params.id, req.params.goalId)),
    );

  if (rt.setCriterion)
    app.patch<{ Params: { id: string; goalId: string; criterionId: string } }>('/api/offices/:id/goals/:goalId/criteria/:criterionId', { preHandler: guard }, async (req, reply) =>
      send(reply, await rt.setCriterion!(req.params.id, req.params.goalId, req.params.criterionId, (req.body as { passes?: unknown } | undefined)?.passes)),
    );
  if (rt.contractDecision)
    app.post<PT>('/api/offices/:id/tasks/:taskId/contract', { preHandler: guard }, async (req, reply) => send(reply, await rt.contractDecision!(req.params.id, req.params.taskId, req.body)));
  if (rt.protectedDecision && rt.protectedDiff) {
    app.get<PT>('/api/offices/:id/tasks/:taskId/protected', async (req, reply) => send(reply, await rt.protectedDiff!(req.params.id, req.params.taskId)));
    app.post<PT>('/api/offices/:id/tasks/:taskId/protected', { preHandler: guard }, async (req, reply) => send(reply, await rt.protectedDecision!(req.params.id, req.params.taskId, req.body)));
  }
  if (rt.restartBranch)
    app.post<PT>('/api/offices/:id/tasks/:taskId/restart-branch', { preHandler: guard }, async (req, reply) => send(reply, await rt.restartBranch!(req.params.id, req.params.taskId)));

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
    if (rt.gateDiff) app.get<PG>('/api/offices/:id/gates/:gateId/diff', async (req, reply) => send(reply, await rt.gateDiff!(req.params.id, req.params.gateId)));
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

  if (rt.takeoverStatus && rt.requestTakeover && rt.cancelTakeover && rt.rejectTakeover) {
    const { takeoverStatus, requestTakeover, cancelTakeover, rejectTakeover } = { takeoverStatus: rt.takeoverStatus.bind(rt), requestTakeover: rt.requestTakeover.bind(rt), cancelTakeover: rt.cancelTakeover.bind(rt), rejectTakeover: rt.rejectTakeover.bind(rt) };
    app.get<P>('/api/offices/:id/harness/takeover', async (req, reply) => send(reply, await takeoverStatus(req.params.id)));
    app.post<P>('/api/offices/:id/harness/takeover', { preHandler: guard }, async (req, reply) => send(reply, await requestTakeover(req.params.id, req.body)));
    app.post<P>('/api/offices/:id/harness/takeover/cancel', { preHandler: guard }, async (req, reply) => send(reply, await cancelTakeover(req.params.id)));
    app.post<P>('/api/offices/:id/harness/takeover/reject', { preHandler: guard }, async (req, reply) => send(reply, await rejectTakeover(req.params.id)));
    const accept = rt.acceptTakeover?.bind(rt);
    if (accept) app.post<P>('/api/offices/:id/harness/takeover/accept', { preHandler: guard }, async (req, reply) => send(reply, await accept(req.params.id)));
  }

  for (const action of ['pause', 'resume'] as const) {
    app.post<P>(`/api/offices/:id/harness/${action}`, { preHandler: guard }, async (req, reply) => send(reply, await rt.setPaused(req.params.id, action === 'pause')));
  }
}
