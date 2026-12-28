import type { FastifyInstance } from 'fastify';
import type { Task, TaskStatus } from '@oma/shared';
import type { Bus } from '../bus.ts';
import type { Harness, HarnessContext } from '../harness/types.ts';
import type { CsrfGuard } from './actions.ts';
import { msg } from '@oma/shared';
import { errBody, omaError } from '../harness/oma/service.ts';
import { noopHarness } from '@oma/harness-runtime';

const STATUSES: readonly TaskStatus[] = ['pending', 'running', 'done', 'failed'];

/** 외부 입력 → Task. deps 기본 [], status 기본 pending. 잘못되면 오류 문장. */
export function parseTask(raw: unknown): Task | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'task must be an object';
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return 'id is required';
  if (typeof r.title !== 'string' || !r.title) return 'title is required';
  if (r.deps !== undefined && !(Array.isArray(r.deps) && r.deps.every((d) => typeof d === 'string'))) return 'deps must be string[]';
  if (r.status !== undefined && !STATUSES.includes(r.status as TaskStatus)) return `status must be ${STATUSES.join(' | ')}`;
  if (r.assignee !== undefined && typeof r.assignee !== 'string') return 'assignee must be a string';
  if (r.detail !== undefined && typeof r.detail !== 'string') return 'detail must be a string';
  const t: Task = { id: r.id, title: r.title, deps: (r.deps as string[] | undefined) ?? [], status: (r.status as TaskStatus | undefined) ?? 'pending' };
  if (r.assignee) t.assignee = r.assignee as string;
  if (r.detail) t.detail = r.detail as string;
  return t;
}

/**
 * POST /api/goals, GET/PUT/DELETE /api/tasks
 * POST /api/goals needs a loaded harness (OMA_HARNESS); with the default noop it answers 409 `harness.none` and creates nothing.
 * PUT stays token-free (external harness scripts); UI-only mutations (goals = LLM spend, DELETE) need the CSRF guard.
 */
export function registerTaskRoutes(app: FastifyInstance, bus: Bus, harness: Harness, ctx: HarnessContext, guard?: CsrfGuard): void {
  const guarded = guard ? { preHandler: guard } : {};
  app.post('/api/goals', guarded, async (req, reply) => {
    const body = req.body as { goal?: unknown } | undefined;
    const goal = typeof body?.goal === 'string' ? body.goal.trim() : '';
    if (!goal) return reply.code(400).send({ error: 'goal is required' });
    // No harness loaded (noop): don't make a task nobody picks up — the UI shows the "set up a harness" card
    if (harness.id === noopHarness.id) return reply.code(409).send(errBody(omaError(409, msg('harness.none'))));
    let tasks: Task[];
    try {
      tasks = await harness.plan(goal, ctx);
    } catch (err) {
      req.log.error({ err, harness: harness.id }, 'harness.plan failed');
      return reply.code(500).send(errBody(omaError(500, msg('harness.planFailed'))));
    }
    if (harness.assign) {
      const agents = ctx.agents();
      tasks = tasks.map((t) => {
        if (t.assignee) return t;
        const who = harness.assign!(t, agents);
        return who ? { ...t, assignee: who } : t;
      });
    }
    bus.setTasks(tasks);
    return { harness: harness.id, tasks };
  });

  app.get('/api/tasks', async () => bus.snapshot().tasks);

  app.put('/api/tasks', async (req, reply) => {
    const items = Array.isArray(req.body) ? req.body : [req.body];
    if (items.length === 0) return reply.code(400).send({ error: 'no tasks' });
    const tasks: Task[] = [];
    for (const [i, raw] of items.entries()) {
      const t = parseTask(raw);
      if (typeof t === 'string') return reply.code(400).send({ error: Array.isArray(req.body) ? `[${i}] ${t}` : t });
      tasks.push(t);
    }
    for (const t of tasks) bus.upsertTask(t);
    return { accepted: tasks.length };
  });

  app.delete('/api/tasks', guarded, async () => {
    bus.setTasks([]);
    return { ok: true };
  });
}
