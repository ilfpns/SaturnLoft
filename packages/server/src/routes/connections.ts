import type { FastifyInstance } from 'fastify';
import { isMsg, koText, type AgentEvent } from '@oma/shared';
import { parseConnectionInput, toInfo, type ConnectionStore } from '../connections.ts';
import { apiAgentId, type ApiKeyAdapter } from '../adapters/apiKey.ts';
import type { CsrfGuard } from './actions.ts';

/** GET/POST /api/connections, POST /api/connections/:id/check, DELETE /api/connections/:id — 응답에 키 원문을 넣지 않는다 */
export function registerConnectionRoutes(
  app: FastifyInstance,
  store: ConnectionStore,
  apiKey: ApiKeyAdapter,
  emit: (e: AgentEvent) => void,
  remove: (agentId: string) => void,
  /** POST/DELETE store keys and trigger outbound requests (custom base URL) → CSRF guard */
  guard?: CsrfGuard,
): void {
  const guarded = guard ? { preHandler: guard } : {};
  app.get('/api/connections', async () => (await store.list()).map(toInfo));

  app.post('/api/connections', guarded, async (req, reply) => {
    const input = parseConnectionInput(req.body);
    if (isMsg(input)) return reply.code(400).send({ error: koText(input), errorMsg: input });
    const conn = await store.add(input);
    // 저장 직후 연결 확인 → api:<id> 캐릭터 (idle 또는 error)
    const ping = await apiKey.check(conn, emit);
    return reply.code(201).send({ connection: toInfo(conn), ping });
  });

  // 연결 다시 확인 (실패한 키의 "다시 시도") → api:<id> 캐릭터 상태도 갱신
  app.post<{ Params: { id: string } }>('/api/connections/:id/check', guarded, async (req, reply) => {
    const conn = await store.get(req.params.id);
    if (!conn) return reply.code(404).send({ error: 'not found' });
    return { ping: await apiKey.check(conn, emit) };
  });

  app.delete<{ Params: { id: string } }>('/api/connections/:id', guarded, async (req, reply) => {
    const ok = await store.remove(req.params.id);
    if (!ok) return reply.code(404).send({ error: 'not found' });
    remove(apiAgentId({ id: req.params.id }));
    return { ok: true };
  });
}
