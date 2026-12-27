import type { FastifyInstance } from 'fastify';
import type { LicenseService } from '../license/service.ts';
import type { CsrfGuard } from './actions.ts';

/**
 * Team license (registered only when ee is on):
 * GET /api/license → status (masked key) · POST /api/license { key } · DELETE /api/license.
 * Mutations go through the CSRF/Origin guard. The key is never echoed back.
 */
export function registerLicenseRoutes(app: FastifyInstance, license: LicenseService, guard?: CsrfGuard): void {
  const guarded = guard ? { preHandler: guard } : {};
  app.get('/api/license', async () => license.status());

  app.post<{ Body: { key?: unknown } }>('/api/license', guarded, async (req, reply) => {
    const key = req.body?.key;
    if (typeof key !== 'string' || !key.trim() || key.length > 512) return reply.code(400).send({ error: 'key is required', reason: 'empty' });
    const r = await license.enter(key);
    if (r.ok) return r.status;
    // provider unreachable: can't validate a new key offline
    return reply.code(r.reason === 'unreachable' ? 503 : 400).send({ error: `license ${r.reason}`, reason: r.reason, status: r.status });
  });

  app.delete('/api/license', guarded, async () => license.remove());
}
