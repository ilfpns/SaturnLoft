import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ProgressEvent } from '@oma/shared';
import { proposalRel } from '@oma/harness-core';
import { HerdrCallError, type HerdrExec } from '@oma/harness-runtime';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { GitRunner } from '../git/exec.ts';
import { OmaService } from '../harness/oma/service.ts';
import { REMOTE_READ_ROUTES } from '../remote/listener.ts';

// 임시 git 저장소 + 가짜 herdr (사용자 저장소·pane은 건드리지 않는다)
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const TOKEN = 'test-token';
const ORIGIN = 'http://127.0.0.1:5173';
const OFFICE = 'o-demo';
const H = { origin: ORIGIN, 'x-oma-session': TOKEN };

let app: FastifyInstance | undefined;
let dir: string;
let root: string;
const herdr: HerdrExec = async (args) => {
  const [, cmd, name] = args;
  const agents = ['hdemo-master', 'hdemo-worker'].map((n) => ({ name: n, pane_id: `p-${n}`, agent: 'claude', agent_status: 'idle', agent_session: { value: `s-${n}` } }));
  if (cmd === 'list') return JSON.stringify({ result: { agents } });
  const agent = agents.find((a) => a.name === name);
  if (!agent) throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
  if (cmd === 'get') return JSON.stringify({ result: { agent } });
  if (cmd === 'read') return 'idle\n? for shortcuts';
  return '{}';
};

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-master-api-')));
  root = join(dir, 'demo');
  await mkdir(root);
  sh(root, 'init', '-b', 'main');
  const service = new OmaService({ runner: new GitRunner(), offices: () => [{ id: OFFICE, name: 'demo', path: root }] });
  const built = await buildApp({
    connections: new ConnectionStore(join(dir, 'c.json')),
    harnessOffices: service,
    herdr,
    runtimeOptions: { scanMs: 0, runtime: { tickMs: 0, watch: false } },
    conflictOptions: { home: join(dir, 'home'), intervalMs: 0 },
    // 역할 지문·role-guard는 임시 홈에 (사용자 홈 아님)
    harnessHome: join(dir, 'oma-home'),
    actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) },
  });
  app = built.app;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

const init = async () => {
  const res = await app!.inject({
    method: 'POST',
    url: `/api/offices/${OFFICE}/harness/init`,
    headers: H,
    payload: { prefix: 'hdemo', testCommand: '', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, roleSet: 'empty', addExclude: false },
  });
  expect(res.statusCode).toBe(200);
  await mkdir(join(root, '.oma', 'roles'), { recursive: true });
  await writeFile(join(root, '.oma', 'roles', 'worker.md'), '---\nname: worker\nkind: claude\npermissions:\n  write: true\n  git: none\nlang: en\n---\nDo the task.\n');
};

describe('Master NS1a API', () => {
  it('inbox: no-harness head before init; empty after init (lead off); counts for the badge', async () => {
    expect((await app!.inject(`/api/offices/${OFFICE}/inbox`)).json()).toEqual({ officeId: OFFICE, items: [], count: 0, head: { chip: 'idle', phase: 'no-harness', next: 'setup' } });
    expect((await app!.inject('/api/inbox/count')).json()).toMatchObject({ total: 0 }); // 오피스 목록은 버스의 에이전트에서 (이 테스트에는 없음)
    await init();
    const ib = (await app!.inject(`/api/offices/${OFFICE}/inbox`)).json() as { items: unknown[]; head: { phase: string } };
    expect(ib.items).toEqual([]);
    expect(ib.head.phase).toBe('lead-off'); // 이 오피스에는 lead 역할이 없다
  });

  it('local only: not on the phone read list; writes need CSRF; 409 before init', async () => {
    expect(REMOTE_READ_ROUTES.some((r) => r.includes('/master') || r === '/api/offices/:id/inbox')).toBe(false);
    expect((await app!.inject(`/api/offices/${OFFICE}/master/feed`)).statusCode).toBe(409);
    for (const url of ['turns', 'turns/1/done', 'proposals/x:1/accept', 'proposals/x:1/dismiss', 'rework', 'permissions/hdemo-worker', 'questions/t:1:0/answer', 'merge-card/g1/approve'])
      expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/${url}`, payload: {} })).statusCode, url).toBe(403);
  });

  it('turn → proposal card → accept → task + goal line in the feed; plain turn 204; errors', async () => {
    await init();
    const turn = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/turns`, headers: H, payload: { lead: 'hdemo-master' } });
    expect(turn.statusCode).toBe(200);
    const { n, note } = turn.json() as { n: number; note: string };
    expect(n).toBe(1);
    expect(note).toContain(proposalRel('hdemo-master', 1));
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/turns`, headers: H, payload: { lead: 'evil-master' } })).statusCode).toBe(400);
    // 그냥 대화
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/turns/1/done`, headers: H, payload: { lead: 'hdemo-master' } })).statusCode).toBe(204);
    await writeFile(join(root, proposalRel('hdemo-master', 1)), JSON.stringify({ goal: 'README에 사용법 한 줄 추가', roles: ['worker'] }));
    const card = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/turns/1/done`, headers: H, payload: { lead: 'hdemo-master' } });
    expect(card.json()).toMatchObject({ id: 'proposal:hdemo-master:1', kind: 'chat.proposal', data: { state: 'open', roles: ['worker'] } });
    const acc = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/proposals/hdemo-master:1/accept`, headers: H, payload: { criteria: ['README mentions usage'] } });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({ data: { state: 'accepted', criteria: ['README mentions usage'] } });
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/proposals/hdemo-master:1/dismiss`, headers: H })).statusCode).toBe(409);
    const feed = (await app!.inject(`/api/offices/${OFFICE}/master/feed`)).json() as { events: ProgressEvent[] };
    expect(feed.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['chat.proposal', 'goal.created']));
    const tasks = (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as { tasks: { goal?: string }[] };
    expect(tasks.tasks.some((t) => t.goal?.startsWith('README에 사용법 한 줄 추가'))).toBe(true);
    // 합치기 카드·다시 고치기·권한 질문
    expect((await app!.inject(`/api/offices/${OFFICE}/master/merge-card/nope`)).statusCode).toBe(404);
    // qa-30 A1: the card's [합치기] route (CSRF; unknown gate 404)
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/merge-card/nope/approve?soft=1`, headers: H, payload: { rev: 'x' } })).statusCode).toBe(404);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/rework`, headers: H, payload: {} })).statusCode).toBe(400);
    expect((await app!.inject(`/api/offices/${OFFICE}/master/permissions`)).json()).toEqual({ waits: [] });
    const ans = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/permissions/hdemo-worker`, headers: H, payload: { action: 'allow', fingerprint: 'x' } });
    expect(ans.statusCode).toBe(409);
    expect(ans.json()).toMatchObject({ errorMsg: { code: 'perm.gone' } });
    // dev2-48: a pane that isn't one of this office's roles → 403 for every action (no screen read, no key); a bad action 400
    for (const action of ['allow', 'deny', 'choose']) {
      const r = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/permissions/hdemo-stranger`, headers: H, payload: { action, fingerprint: 'x', option: 1 } });
      expect([r.statusCode, (r.json() as { errorMsg?: { code: string } }).errorMsg?.code], action).toEqual([403, 'perm.notOwned']);
    }
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/permissions/hdemo-worker`, headers: H, payload: { action: 'always', fingerprint: 'x' } })).statusCode).toBe(400);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/questions/t:1:0/answer`, headers: H, payload: { text: 'x' } })).statusCode).toBe(404);
  });

  it('NS1b: a proposal with a new role → card role block → accept writes the role file (trusted, not held as changed outside) and creates the task', async () => {
    await init();
    const turn = (await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/turns`, headers: H, payload: { lead: 'hdemo-master' } })).json() as { n: number };
    await writeFile(join(root, proposalRel('hdemo-master', turn.n)), JSON.stringify({ goal: '온보딩 페이지 만들기', newRoles: [{ name: 'onboarding', base: 'frontend', description: '온보딩 화면', paths: ['apps/web/src/onboarding/**'] }] }));
    const card = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/turns/${turn.n}/done`, headers: H, payload: { lead: 'hdemo-master' } });
    expect(card.json()).toMatchObject({ kind: 'chat.proposal', data: { newRoles: [{ name: 'onboarding', agent: 'hdemo-onboarding', base: 'frontend', write: true }] } });
    // 편집이 base 범위를 넘으면 400
    const bad = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/proposals/hdemo-master:${turn.n}/accept`, headers: H, payload: { newRoles: [{ name: 'onboarding', base: 'frontend', description: 'x', paths: ['.github/**'] }] } });
    expect(bad.statusCode).toBe(400);
    const acc = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/proposals/hdemo-master:${turn.n}/accept`, headers: H, payload: {} });
    expect(acc.statusCode).toBe(200);
    expect(await readFile(join(root, '.oma', 'roles', 'onboarding.md'), 'utf8')).toContain('base: frontend');
    const roles = (await app!.inject(`/api/offices/${OFFICE}/roles`)).json() as { roles: { role?: { name: string } }[] };
    expect(roles.roles.map((r) => r.role?.name)).toContain('onboarding');
    // 앱이 쓴 역할 → 역할 지문에 기록 (밖에서 바뀐 것 목록에 없음)
    const changes = (await app!.inject(`/api/offices/${OFFICE}/role-changes`)).json() as { role: string }[];
    expect(changes.map((c) => c.role)).not.toContain('onboarding');
    const feed = (await app!.inject(`/api/offices/${OFFICE}/master/feed`)).json() as { events: ProgressEvent[] };
    expect(feed.events.map((e) => `${e.id}=${e.kind}`)).toEqual(expect.arrayContaining(['agent:hdemo-onboarding=agent.created', 'pane:hdemo-onboarding=pane.started']));
    const tasks = (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as { tasks: { role?: string; goal?: string }[] };
    expect(tasks.tasks.find((t) => t.goal?.startsWith('온보딩 페이지 만들기'))?.role).toBe('onboarding');
  });
});
