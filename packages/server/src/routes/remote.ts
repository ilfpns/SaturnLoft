import type { FastifyInstance, FastifyReply } from 'fastify';
import { isRemoteError, type RemoteManager, type RemoteResult } from '../remote/manager.ts';
import type { CsrfGuard } from './actions.ts';

/**
 * Phone access settings (127.0.0.1 only — none of these exist on the remote listener). Contract: .herdr/tasks/b40-api.md
 * GET /api/remote · PUT /api/remote · GET /api/remote/interfaces · POST /api/remote/pairing
 * GET /api/remote/devices · POST /api/remote/devices/:id/approve · PATCH/DELETE /api/remote/devices/:id
 * POST /api/remote/revoke-all · GET /api/remote/log?limit=
 * Mutations go through the CSRF/Origin guard. Errors: { error, reason }.
 */
export function registerRemoteRoutes(app: FastifyInstance, remote: RemoteManager, guard: CsrfGuard): void {
  const g = { preHandler: guard };
  const send = <T extends object>(reply: FastifyReply, r: RemoteResult<T>) =>
    isRemoteError(r) ? reply.code(r.status).send({ error: r.reason, reason: r.reason }) : r;
  type P = { Params: { id: string } };

  app.get('/api/remote', async () => remote.status());
  app.put('/api/remote', g, async (req, reply) => send(reply, await remote.update(req.body)));
  app.get('/api/remote/interfaces', async () => ({ interfaces: await remote.interfaces() }));
  app.post('/api/remote/pairing', g, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return send(reply, remote.createPairing());
  });
  app.get('/api/remote/devices', async () => ({ devices: await remote.deviceList() }));
  app.post<P>('/api/remote/devices/:id/approve', g, async (req, reply) => {
    const r = await remote.approve(req.params.id);
    return isRemoteError(r) ? send(reply, r) : { device: r };
  });
  app.patch<P>('/api/remote/devices/:id', g, async (req, reply) => {
    const r = await remote.rename(req.params.id, (req.body as { name?: unknown } | undefined)?.name);
    return isRemoteError(r) ? send(reply, r) : { device: r };
  });
  app.delete<P>('/api/remote/devices/:id', g, async (req, reply) =>
    (await remote.revoke(req.params.id)) ? { ok: true } : reply.code(404).send({ error: 'unknown-device', reason: 'unknown-device' }),
  );
  app.post('/api/remote/revoke-all', g, async () => ({ ok: true, revoked: await remote.revokeAll() }));
  app.get<{ Querystring: { limit?: string } }>('/api/remote/log', async (req) => {
    const n = Number(req.query.limit ?? 200);
    const limit = Number.isInteger(n) && n > 0 ? Math.min(n, 1000) : 200;
    return { entries: await remote.accessLog(limit) };
  });
}
