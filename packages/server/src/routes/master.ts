import type { FastifyInstance, FastifyReply } from 'fastify';
import { errBody, isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { MasterFlow } from '../harness/master/flow.ts';
import type { CsrfGuard } from './actions.ts';

const send = <T extends object>(reply: FastifyReply, r: T | OmaError | undefined) => (r === undefined ? reply.code(204).send() : isOmaError(r) ? reply.code(r.status).send(errBody(r)) : r);

/**
 * NS1a — Master 대화 카드·진행 줄 (plan-16 D108/D117/D118). 모두 로컬 전용 (폰 읽기 목록에 없음), 쓰기는 CSRF.
 * GET  /api/offices/:id/master/feed                         → { events: ProgressEvent[] } (진행 줄·카드, 시각 순; 실시간은 ws `progress`)
 * POST /api/offices/:id/master/turns { lead }               → { n, note, proposalPath } 대화 턴 준비 (dev3-46: lead에게 보낼 글 끝에 note)
 * POST /api/offices/:id/master/turns/:n/done { lead }       → 제안 카드 이벤트 (chat.proposal / chat.proposal.invalid) · 204 = 그냥 대화
 * POST /api/offices/:id/master/proposals/:pid/accept { goal?, criteria? } → 목표 만들기 (origin chat) → 갱신된 카드 이벤트
 * POST /api/offices/:id/master/proposals/:pid/dismiss       → [대화만]
 * GET  /api/offices/:id/master/merge-card/:gateId           → MergeCard (rev = 보여 준 내용의 판)
 * POST /api/offices/:id/master/merge-card/:gateId/approve { rev } → 카드의 [합치기]: 그 사이 내용이 바뀌었으면 409 master.mergeChanged
 *       (?soft=1 → 409도 200 { refused } — 게이트 승인과 같은 규칙)
 * POST /api/offices/:id/master/rework { taskId, text }      → "다시 고쳐 달라고 하기" (같은 Task에 새 지시)
 * GET  /api/offices/:id/master/permissions                  → { waits: PermissionWait[] } (권한 질문에서 멈춘 pane)
 * POST /api/offices/:id/master/permissions/:agent { action: allow|deny|choose, fingerprint, option?, text? } → 하네스 pane만, 화면을 다시 읽고 키 (1회 허용 / esc / 고른 번호)
 * POST /api/offices/:id/master/questions/:qid/answer { text } → 사용자에게 온 작업자 질문에 답 (D111, 원장 Decisions에 남는다)
 * GET  /api/offices/:id/inbox                              → OfficeInbox "지금 확인할 것" 함 + Master 머리 (D109, D115). 실시간은 ws `inbox`
 * GET  /api/inbox/count                                    → { total, offices } 레일·대시보드·폰 배지 (런타임을 새로 띄우지 않는다)
 */
export function registerMasterRoutes(app: FastifyInstance, flow: MasterFlow, guard: CsrfGuard, officeIds?: () => string[]): void {
  type P = { Params: { id: string } };
  const lead = (body: unknown) => (typeof body === 'object' && body !== null && typeof (body as { lead?: unknown }).lead === 'string' ? (body as { lead: string }).lead : '');

  app.get<P>('/api/offices/:id/inbox', async (req, reply) => send(reply, await flow.inbox(req.params.id)));
  if (officeIds) app.get('/api/inbox/count', async () => flow.inboxCounts(officeIds()));
  app.get<P>('/api/offices/:id/master/feed', async (req, reply) => send(reply, await flow.feed(req.params.id)));
  app.post<P>('/api/offices/:id/master/turns', { preHandler: guard }, async (req, reply) => send(reply, await flow.chatTurn(req.params.id, lead(req.body))));
  app.post<{ Params: { id: string; n: string } }>('/api/offices/:id/master/turns/:n/done', { preHandler: guard }, async (req, reply) =>
    send(reply, await flow.afterChatTurn(req.params.id, lead(req.body), Number(req.params.n))),
  );
  app.post<{ Params: { id: string; pid: string } }>('/api/offices/:id/master/proposals/:pid/accept', { preHandler: guard }, async (req, reply) =>
    send(reply, await flow.accept(req.params.id, req.params.pid, req.body)),
  );
  app.post<{ Params: { id: string; pid: string } }>('/api/offices/:id/master/proposals/:pid/dismiss', { preHandler: guard }, async (req, reply) =>
    send(reply, await flow.dismiss(req.params.id, req.params.pid)),
  );
  app.get<{ Params: { id: string; gateId: string } }>('/api/offices/:id/master/merge-card/:gateId', async (req, reply) => send(reply, await flow.mergeCard(req.params.id, req.params.gateId)));
  app.post<{ Params: { id: string; gateId: string }; Querystring: { soft?: string } }>('/api/offices/:id/master/merge-card/:gateId/approve', { preHandler: guard }, async (req, reply) => {
    const r = await flow.approveMerge(req.params.id, req.params.gateId, req.body);
    if (req.query.soft === '1' && isOmaError(r) && r.status === 409) return { refused: errBody(r) };
    return send(reply, r);
  });
  app.post<P>('/api/offices/:id/master/rework', { preHandler: guard }, async (req, reply) => send(reply, await flow.rework(req.params.id, req.body)));
  app.post<{ Params: { id: string; qid: string } }>('/api/offices/:id/master/questions/:qid/answer', { preHandler: guard }, async (req, reply) =>
    send(reply, await flow.answerQuestion(req.params.id, req.params.qid, req.body)),
  );
  app.get<P>('/api/offices/:id/master/permissions', async (req, reply) => send(reply, await flow.permissions(req.params.id)));
  app.post<{ Params: { id: string; agent: string } }>('/api/offices/:id/master/permissions/:agent', { preHandler: guard }, async (req, reply) =>
    send(reply, await flow.answer(req.params.id, req.params.agent, req.body)),
  );
}
