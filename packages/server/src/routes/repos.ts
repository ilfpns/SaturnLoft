import type { FastifyInstance } from 'fastify';
import type { RepoCommitDetail, RepoDiff, RepoState } from '@oma/shared';
import { errBody } from '../harness/oma/service.ts';

/** 저장소 정보 제공자 (RepoWatcher). 읽기만 한다 */
export interface RepoSource {
  list(): RepoState[];
  get(officeId: string): RepoState | undefined;
  diff(officeId: string, path: string, group?: string): Promise<RepoDiff | { error: string; status: number }>;
  commit(officeId: string, sha: string): Promise<RepoCommitDetail | { error: string; status: number }>;
  /** today / yesterday commit counts (missing = git couldn't tell) */
  /** look at a folder again now (it just became a repository, D119) */
  recheck?(officeId: string): void;
  commitCounts?(officeId: string, day0: number, week0?: number): Promise<{ today?: number; yesterday?: number; week?: number } | { error: string; status: number }>;
}

const isError = (v: object): v is { error: string; status: number } => 'error' in v && 'status' in v;

/**
 * GET /api/repos, /api/repos/:officeId, /api/repos/:officeId/diff?path=&group=, /api/repos/:officeId/commits/:sha
 * diff의 path는 현재 변경 목록에 있는 것만, sha는 16진수만 받는다 (사용자 입력을 git 인자로 그대로 넘기지 않는다).
 */
export function registerRepoRoutes(app: FastifyInstance, repos: RepoSource): void {
  app.get('/api/repos', async () => repos.list());

  app.get<{ Params: { officeId: string } }>('/api/repos/:officeId', async (req, reply) => {
    const r = repos.get(req.params.officeId);
    return r ?? reply.code(404).send({ error: 'unknown repo' });
  });

  app.get<{ Params: { officeId: string }; Querystring: { path?: string; group?: string } }>('/api/repos/:officeId/diff', async (req, reply) => {
    const { path, group } = req.query;
    if (typeof path !== 'string' || !path) return reply.code(400).send({ error: 'path required' });
    if (group !== undefined && !['staged', 'unstaged', 'untracked', 'conflict'].includes(group)) return reply.code(400).send({ error: 'bad group' });
    const r = await repos.diff(req.params.officeId, path, group);
    return isError(r) ? reply.code(r.status).send(errBody(r)) : r;
  });

  // GET /api/repos/:officeId/commit-counts?day0=<local midnight, epoch ms>[&week0=<this week's Monday midnight>] → { today?, yesterday?, week? } (read-only)
  app.get<{ Params: { officeId: string }; Querystring: { day0?: string; week0?: string } }>('/api/repos/:officeId/commit-counts', async (req, reply) => {
    const day0 = Number(req.query.day0);
    const now = Date.now();
    if (!Number.isInteger(day0) || day0 <= 0 || day0 > now || now - day0 > 2 * 86_400_000) return reply.code(400).send({ error: 'bad day0' });
    // dev-85: the week (Monday..now) so the Done card's "this week" / "daily average" count commits too
    const week0 = req.query.week0 === undefined ? undefined : Number(req.query.week0);
    if (week0 !== undefined && (!Number.isInteger(week0) || week0 > day0 || day0 - week0 > 7 * 86_400_000)) return reply.code(400).send({ error: 'bad week0' });
    if (!repos.commitCounts) return reply.code(404).send({ error: 'unknown repo' });
    const r = await repos.commitCounts(req.params.officeId, day0, week0);
    return isError(r) ? reply.code(r.status).send(errBody(r)) : r;
  });

  app.get<{ Params: { officeId: string; sha: string } }>('/api/repos/:officeId/commits/:sha', async (req, reply) => {
    const r = await repos.commit(req.params.officeId, req.params.sha);
    return isError(r) ? reply.code(r.status).send(errBody(r)) : r;
  });
}
