import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { HarnessStatus, OfficeTasks, Task } from '@oma/shared';
import { buildApp } from '../app.ts';
import type { Bus } from '../bus.ts';
import { ConnectionStore } from '../connections.ts';
import { GitRunner } from '../git/exec.ts';
import { OmaService } from '../harness/oma/service.ts';
import { HerdrCallError, type HerdrExec } from '@oma/harness-runtime';
import type { HarnessRuntimes } from '../harness/runtime/runtimes.ts';

// 임시 git 저장소 + 가짜 herdr. 사용자 저장소·herdr는 건드리지 않는다.
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const TOKEN = 'test-token';
const ORIGIN = 'http://127.0.0.1:5173';
const OFFICE = 'o-demo';
const H = { origin: ORIGIN, 'x-oma-session': TOKEN };

let app: FastifyInstance | undefined;
let runtimes: HarnessRuntimes;
let bus: Bus;
let dir: string;
let root: string;
const prompts: string[][] = [];
let workerStatus = 'idle';

const herdr: HerdrExec = async (args) => {
  const [, cmd, name] = args;
  if (cmd === 'list') return JSON.stringify({ result: { agents: [{ name: 'hdemo-worker', pane_id: 'p1', agent: 'claude', agent_status: workerStatus, agent_session: { value: 'sess1' } }] } });
  if (name !== 'hdemo-worker') throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
  const agent = { name, pane_id: 'p1', agent: 'claude', agent_status: workerStatus, agent_session: { value: 'sess1' } };
  if (cmd === 'get') return JSON.stringify({ result: { agent } });
  if (cmd === 'prompt') {
    prompts.push(args);
    workerStatus = 'working';
    return '{}';
  }
  return '';
};

beforeEach(async () => {
  prompts.length = 0;
  workerStatus = 'idle';
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-rt-api-')));
  root = join(dir, 'demo');
  await mkdir(root);
  sh(root, 'init', '-b', 'main');
  const service = new OmaService({ runner: new GitRunner(), offices: () => [{ id: OFFICE, name: 'demo', path: root }, { id: 'lounge', name: '라운지', path: '' }] });
  const built = await buildApp({
    connections: new ConnectionStore(join(dir, 'c.json')),
    harnessOffices: service,
    herdr,
    runtimeOptions: { scanMs: 0, runtime: { tickMs: 0, watch: false } },
    // 충돌 점검: 사용자 홈 대신 빈 임시 폴더
    conflictOptions: { home: join(dir, 'home'), intervalMs: 0 },
    actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) },
  });
  app = built.app;
  runtimes = built.runtimes;
  bus = built.bus;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

const initEmpty = async () => {
  const res = await app!.inject({
    method: 'POST',
    url: `/api/offices/${OFFICE}/harness/init`,
    headers: H,
    payload: { prefix: 'hdemo', testCommand: '', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, roleSet: 'empty', addExclude: false },
  });
  expect(res.statusCode).toBe(200);
  await mkdir(join(root, '.oma', 'roles'), { recursive: true });
  await writeFile(join(root, '.oma', 'roles', 'worker.md'), '---\nname: worker\nkind: claude\npermissions:\n  write: true\n  git: none\nlang: en\n---\nDo exactly the task file; write the result file.\n');
};

describe('office harness runtime API', () => {
  it('409 before init, 404 unknown office, 400 lounge', async () => {
    expect((await app!.inject(`/api/offices/${OFFICE}/tasks`)).statusCode).toBe(409);
    // goal before init: coded harness.none (the UI renders it as the "set up a harness" card), no task made
    const goal = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: 'x' } });
    expect(goal.statusCode).toBe(409);
    expect(goal.json()).toMatchObject({ errorMsg: { code: 'harness.none' } });
    expect((await app!.inject('/api/offices/nope/tasks')).statusCode).toBe(404);
    expect((await app!.inject('/api/offices/lounge/tasks')).statusCode).toBe(400);
  });

  it('goal → queued → running on hdemo-worker → done; patch, pause/resume, files; CSRF', async () => {
    await initEmpty();
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, payload: { goal: 'x' } })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: {} })).statusCode).toBe(400);
    // 계획 미리보기 승인 (plan-12 D89): CSRF, 없는 목표 404
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals/g-nope00/approve` })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals/g-nope00/approve`, headers: H })).statusCode).toBe(404);
    expect((await app!.inject({ method: 'PATCH', url: `/api/offices/${OFFICE}/goals/g-nope00/criteria/c1`, payload: { passes: true } })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'PATCH', url: `/api/offices/${OFFICE}/goals/g-nope00/criteria/c1`, headers: H, payload: { passes: true } })).statusCode).toBe(404);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/tasks/nope/contract`, payload: { approve: true } })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/tasks/nope/contract`, headers: H, payload: { approve: true } })).statusCode).toBe(404);
    // P2 보호 파일 확인 (D101): CSRF, 없는 Task 404
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/tasks/nope/protected`, payload: { approve: true } })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/tasks/nope/protected`, headers: H, payload: { approve: true } })).statusCode).toBe(404);
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks/nope/protected` })).statusCode).toBe(404);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/tasks/nope/restart-branch` })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/tasks/nope/restart-branch`, headers: H })).statusCode).toBe(404);
    // 리더 pane이 없으면 나누지 않고 한 작업 (그렇다고 알림)
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` })).json().goals).toEqual([]);

    // 일시정지 상태로 넣으면 queued에 머문다
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/pause`, headers: H })).json()).toMatchObject({ state: 'paused', prefix: 'hdemo', planner: 'lead' });
    const posted = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: 'Create hello.txt' } });
    expect(posted.statusCode).toBe(200);
    const { tasks } = posted.json() as { planner: string; tasks: Task[] };
    expect(tasks).toHaveLength(1);
    const id = tasks[0]!.id;
    expect(tasks[0]).toMatchObject({ status: 'queued', role: 'worker', office: OFFICE });

    const patched = await app!.inject({ method: 'PATCH', url: `/api/offices/${OFFICE}/tasks/${id}`, headers: H, payload: { doneCriteria: 'hello.txt contains hi' } });
    expect(patched.json()).toMatchObject({ doneCriteria: 'hello.txt contains hi' });
    expect((await app!.inject({ method: 'PATCH', url: `/api/offices/${OFFICE}/tasks/${id}`, payload: { title: 'y' } })).statusCode).toBe(403);

    await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/resume`, headers: H });
    const rt = await runtimes.get(OFFICE);
    if ('error' in rt) throw new Error(rt.error);
    await rt.tick();
    let list = (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as OfficeTasks;
    expect(list.runtime.state).toBe('running');
    expect(list.tasks[0]).toMatchObject({ status: 'running', assigneeName: 'hdemo-worker', assignee: 'cc:sess1' });
    expect(prompts).toEqual([['agent', 'prompt', 'hdemo-worker', 'Read and do .oma/tasks/hdemo-worker--1.md']]);
    expect((await app!.inject({ method: 'PATCH', url: `/api/offices/${OFFICE}/tasks/${id}`, headers: H, payload: { title: 'y' } })).statusCode).toBe(409);

    await writeFile(join(root, '.oma/tasks/hdemo-worker--1-result.md'), '# Summary\nhi\nworker done\n');
    await rt.checkResult('.oma/tasks/hdemo-worker--1-result.md');
    list = (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as OfficeTasks;
    expect(list.tasks[0]).toMatchObject({ status: 'done', summary: '# Summary\nhi' });

    const files = (await app!.inject(`/api/offices/${OFFICE}/tasks/${id}/files`)).json();
    expect(files.instruction.path).toBe('.oma/tasks/hdemo-worker--1.md');
    expect(files.instruction.text).toContain('hello.txt contains hi');
    expect(files.result).toEqual({ path: '.oma/tasks/hdemo-worker--1-result.md', text: '# Summary\nhi\nworker done\n' });
    expect(files.detail).toBeUndefined();
    // 2층 결과: 자세히 파일이 있으면 같이 (dev-70 — 요약의 "자세히" 링크)
    await writeFile(join(root, '.oma/tasks/hdemo-worker--1-detail.md'), 'long log\n');
    expect((await app!.inject(`/api/offices/${OFFICE}/tasks/${id}/files`)).json().detail).toEqual({ path: '.oma/tasks/hdemo-worker--1-detail.md', text: 'long log\n' });
    expect((await app!.inject(`/api/offices/${OFFICE}/tasks/zzz/files`)).statusCode).toBe(404);
  });

  it('harness status carries budget and rate limits (transcript meta.rateLimit → kind cooldown)', async () => {
    await initEmpty();
    const rt = await runtimes.get(OFFICE);
    if ('error' in rt) throw new Error(rt.error);
    let st = (await app!.inject(`/api/offices/${OFFICE}/harness`)).json() as HarnessStatus;
    expect(st.budget).toEqual({ todayUsd: 0, limitUsd: null, state: 'none' });
    expect(st.limits).toEqual([]);
    const until = Date.now() + 600_000;
    bus.emit({ agentId: 'cc:x', source: 'claude-code', kind: 'error', ts: Date.now(), meta: { rateLimit: { until, reason: "You've hit your limit" } } });
    st = (await app!.inject(`/api/offices/${OFFICE}/harness`)).json() as HarnessStatus;
    expect(st.limits).toEqual([{ kind: 'claude', until, reason: "You've hit your limit" }]);
    expect((await app!.inject(`/api/offices/${OFFICE}/tasks`)).json().runtime.limits).toHaveLength(1);
  });
});

describe('gate routes (H4)', () => {
  it('GET list, create push gate (CSRF), reject needs a reason, approve records', async () => {
    sh(root, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init');
    await initEmpty();
    const list = await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/gates` });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({ gates: [] });
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` })).json<OfficeTasks>().runtime).toMatchObject({ worktrees: true, gatesPending: 0 });

    const noCsrf = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates`, payload: { kind: 'push' } });
    expect(noCsrf.statusCode).toBe(403);
    const created = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates`, headers: H, payload: { kind: 'push' } });
    expect(created.statusCode).toBe(200);
    const gate = created.json<{ id: string; kind: string; status: string }>();
    expect(gate).toMatchObject({ kind: 'push', status: 'pending' });
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates`, headers: H, payload: { kind: 'merge-main' } })).statusCode).toBe(400);

    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates/${gate.id}/reject`, payload: { reason: 'x' } })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates/${gate.id}/reject`, headers: H, payload: {} })).statusCode).toBe(400);
    const ok = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates/${gate.id}/approve`, headers: H, payload: { note: 'pushed' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'approved', reason: 'pushed' });
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates/nope/approve`, headers: H, payload: {} })).statusCode).toBe(404);
    // 이미 정한 게이트(409): 그냥은 409, ?soft=1은 200 { refused } (qa-11 P2-D, 콘솔 오류 없이)
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates/${gate.id}/approve`, headers: H, payload: {} })).statusCode).toBe(409);
    const soft = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates/${gate.id}/approve?soft=1`, headers: H, payload: {} });
    expect(soft.statusCode).toBe(200);
    expect(soft.json<{ refused: { error: string; errorMsg?: { code: string } } }>().refused.errorMsg?.code).toBe('gate.alreadyApproved');
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/gates/nope/approve?soft=1`, headers: H, payload: {} })).statusCode).toBe(404);
  });
});

describe('office lock (D21)', () => {
  it('another live SaturnLoft server holds .oma/lock → runtime refuses (409); free again → runs and takes the lock', async () => {
    const { hostname } = await import('node:os');
    await mkdir(join(root, '.oma'), { recursive: true });
    const lock = join(root, '.oma', 'lock');
    await writeFile(lock, JSON.stringify({ harness: 'oh-my-agents', pid: process.ppid, startedAt: '', host: hostname() }));
    await initEmpty();
    const res = await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain(`pid ${process.ppid}`);
    await rm(lock);
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` })).statusCode).toBe(200);
    const { readFile } = await import('node:fs/promises');
    expect(JSON.parse(await readFile(lock, 'utf8'))).toMatchObject({ pid: process.pid });
  });
});

describe('qa-23 M4: a non-holder never starts panes or rewrites .oma while another live server holds the lock', () => {
  it('autostart, role start, init force and role edits → 409 lock.heldBy; nothing reaches herdr', async () => {
    const { hostname } = await import('node:os');
    const { readFile } = await import('node:fs/promises');
    await initEmpty();
    const lock = join(root, '.oma', 'lock');
    await rm(lock, { force: true });
    await writeFile(lock, JSON.stringify({ harness: 'oh-my-agents', pid: process.ppid, startedAt: '', host: hostname() }));
    const config = await readFile(join(root, '.oma', 'config.json'), 'utf8');
    const calls = [
      { method: 'POST' as const, url: `/api/offices/${OFFICE}/autostart`, payload: {} },
      { method: 'GET' as const, url: `/api/offices/${OFFICE}/autostart/plan` },
      { method: 'POST' as const, url: `/api/offices/${OFFICE}/autostart/ready`, payload: { agent: 'hdemo-worker' } },
      { method: 'POST' as const, url: `/api/offices/${OFFICE}/roles/worker/start`, payload: {} },
      { method: 'POST' as const, url: `/api/offices/${OFFICE}/roles/worker/start/preview`, payload: {} },
      { method: 'DELETE' as const, url: `/api/offices/${OFFICE}/roles/worker` },
      { method: 'POST' as const, url: `/api/offices/${OFFICE}/harness/init`, payload: { force: true, prefix: 'other', testCommand: '', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, roleSet: 'empty', addExclude: false } },
    ];
    for (const c of calls) {
      const res = await app!.inject({ ...c, headers: H });
      expect([c.url, res.statusCode, res.json().errorMsg?.code]).toEqual([c.url, 409, 'lock.heldBy']);
    }
    expect(await readFile(join(root, '.oma', 'config.json'), 'utf8')).toBe(config);
    expect(prompts).toEqual([]);
  });

  it('M3: the holder refreshes heartbeatAt; if another server took the lock, this runtime stops and shows locked', async () => {
    const { hostname } = await import('node:os');
    const { readFile } = await import('node:fs/promises');
    await initEmpty();
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` })).statusCode).toBe(200);
    const lock = join(root, '.oma', 'lock');
    expect(JSON.parse(await readFile(lock, 'utf8'))).toMatchObject({ v: 2, pid: process.pid, heartbeatAt: expect.any(String) });
    await runtimes.heartbeat();
    expect(runtimes.peek(OFFICE)).toMatchObject({ state: 'running' });
    await writeFile(lock, JSON.stringify({ harness: 'oh-my-agents', pid: process.ppid, startedAt: '', host: hostname() }));
    await runtimes.heartbeat();
    expect(runtimes.peek(OFFICE)).toMatchObject({ state: 'locked', lockedBy: { pid: process.ppid } });
    expect(runtimes.running(OFFICE)).toBeUndefined();
  });
});

describe('qa-23 M8: committed .oma', () => {
  it('committing .oma while running stops the runtime at the next check; status says committed (not "no harness")', async () => {
    await initEmpty();
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` })).statusCode).toBe(200);
    expect(runtimes.running(OFFICE)).toBeDefined();
    sh(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-f', '.oma/config.json');
    sh(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'oops');
    await runtimes.checkCommitted();
    expect(runtimes.running(OFFICE)).toBeUndefined();
    const tasks = await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` });
    expect([tasks.statusCode, tasks.json().errorMsg?.code]).toEqual([409, 'oma.committed']);
    const st = (await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/harness` })).json() as HarnessStatus;
    expect(st).toMatchObject({ initialized: true, committed: true });
  });
});

describe('qa-2 fixes', () => {
  it('B2: a locked office shows up as state locked (snapshot + peek) and the locked server never writes state.json', async () => {
    const { hostname } = await import('node:os');
    const { readFile, access } = await import('node:fs/promises');
    await mkdir(join(root, '.oma'), { recursive: true });
    const lock = join(root, '.oma', 'lock');
    await writeFile(lock, JSON.stringify({ harness: 'oh-my-agents', pid: process.ppid, startedAt: '', host: hostname() }));
    await initEmpty();
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` })).statusCode).toBe(409);
    expect(runtimes.snapshot().runtimes).toEqual([{ officeId: OFFICE, state: 'locked', prefix: 'hdemo', planner: 'lead', lockedBy: { harness: 'oh-my-agents', pid: process.ppid, startedAt: '', host: hostname() } }]);
    expect(runtimes.peek(OFFICE)).toMatchObject({ state: 'locked' });
    // 목표를 보내도 이 서버는 받지 않는다 (상대 서버의 state.json을 덮지 않게)
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: 'x' } })).statusCode).toBe(409);
    await expect(access(join(root, '.oma', 'tasks', 'state.json'))).rejects.toThrow();
    expect(prompts).toEqual([]);
    // 잡은 서버가 사라짐 → 이 서버가 맡는다 (locked 상태는 사라진다)
    await rm(lock);
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/tasks` })).statusCode).toBe(200);
    expect(runtimes.snapshot().runtimes).toEqual([expect.objectContaining({ officeId: OFFICE, state: 'running' })]);
    expect(JSON.parse(await readFile(lock, 'utf8'))).toMatchObject({ pid: process.pid });
  });

  it('B3: role-validation errors hold dispatch (role-error); warnings do not', async () => {
    await initEmpty();
    const roles = join(root, '.oma', 'roles');
    // 같은 name 두 파일 (error) + orchestrator 두 개 (error)
    await writeFile(join(roles, 'worker-copy.md'), '---\nname: worker\nkind: claude\npermissions:\n  write: true\n  git: none\nlang: en\n---\ncopy\n');
    await writeFile(join(roles, 'boss.md'), '---\nname: boss\nkind: claude\norchestrator: true\npermissions:\n  write: false\n  git: read\nlang: en\n---\nb\n');
    await writeFile(join(roles, 'boss2.md'), '---\nname: boss2\nkind: claude\norchestrator: true\npermissions:\n  write: false\n  git: read\nlang: en\n---\nb\n');
    const posted = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: 'do it' } });
    expect(posted.statusCode).toBe(200);
    const id = (posted.json() as { tasks: Task[] }).tasks[0]!.id;
    const rt = await runtimes.get(OFFICE);
    if ('error' in rt) throw new Error(rt.error);
    await rt.tick();
    const t = rt.tasks().find((x) => x.id === id)!;
    expect(t).toMatchObject({ status: 'queued', attention: 'role-error' });
    expect(t.reason).toContain("역할 이름 'worker'이 2개 파일에 있어요");
    expect(t.reason).toContain('orchestrator: true 역할이 2개예요');
    expect(rt.runtimeState().roleErrors).toHaveLength(2);
    expect(prompts).toEqual([]);
    // 고치면 (경고만 남음: 이름-파일 불일치) 배정
    await rm(join(roles, 'worker-copy.md'));
    await rm(join(roles, 'boss2.md'));
    await writeFile(join(roles, 'reviewer.md'), '---\nname: review\nkind: claude\npermissions:\n  write: false\n  git: read\nlang: en\n---\nr\n');
    await rt.tick();
    expect(rt.runtimeState().roleErrors).toBeUndefined();
    expect(rt.tasks().find((x) => x.id === id)).toMatchObject({ status: 'running' });
    expect(prompts).toHaveLength(1);
  });
});

describe('conflicts API', () => {
  it('list · scan · action (CSRF), 409 before init, WS-free', async () => {
    expect((await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/conflicts` })).statusCode).toBe(409);
    await initEmpty();
    // 프로젝트 지시문 "commit directly" ↔ worker(git: none) → U2
    await writeFile(join(root, 'CLAUDE.md'), '- Always commit directly after each change.\n');
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/conflicts/scan` })).statusCode).toBe(403);
    const scan = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/conflicts/scan`, headers: H });
    expect(scan.statusCode).toBe(200);
    const body = scan.json() as { conflicts: { id: string; code?: string; key: string; actions: { id: string }[] }[]; scannedAt: number };
    const u2 = body.conflicts.find((c) => c.code === 'U2')!;
    expect(u2.key).toBe('instructions:프로젝트 CLAUDE.md:commit-direct:worker');
    expect(typeof body.scannedAt).toBe('number');
    const list = await app!.inject({ method: 'GET', url: `/api/offices/${OFFICE}/conflicts` });
    expect((list.json() as { conflicts: unknown[] }).conflicts).toHaveLength(body.conflicts.length);
    expect((await app!.inject({ method: 'POST', url: `/api/conflicts/${u2.id}/actions/grant-git:worker` })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/conflicts/nope/actions/accept`, headers: H })).statusCode).toBe(404);
    const act = await app!.inject({ method: 'POST', url: `/api/conflicts/${u2.id}/actions/${encodeURIComponent('grant-git:worker')}`, headers: H });
    expect(act.statusCode).toBe(200);
    expect((act.json() as { conflict: { resolvedAt?: number } }).conflict.resolvedAt).toBeTypeOf('number');
  });

  it('sec-26 S26-1: a non-holder cannot run conflict actions (they rewrite .oma/roles) while another live server holds the lock', async () => {
    const { hostname } = await import('node:os');
    const { readFile } = await import('node:fs/promises');
    await initEmpty();
    await writeFile(join(root, 'CLAUDE.md'), '- Always commit directly after each change.\n');
    const scan = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/conflicts/scan`, headers: H });
    const u2 = (scan.json() as { conflicts: { id: string; code?: string }[] }).conflicts.find((c) => c.code === 'U2')!;
    const lock = join(root, '.oma', 'lock');
    await rm(lock, { force: true });
    await writeFile(lock, JSON.stringify({ harness: 'oh-my-agents', pid: process.ppid, startedAt: '', host: hostname() }));
    const roleFile = join(root, '.oma', 'roles', 'worker.md');
    const before = await readFile(roleFile, 'utf8');
    // CSRF still comes first
    expect((await app!.inject({ method: 'POST', url: `/api/conflicts/${u2.id}/actions/grant-git:worker` })).statusCode).toBe(403);
    const res = await app!.inject({ method: 'POST', url: `/api/conflicts/${u2.id}/actions/${encodeURIComponent('grant-git:worker')}`, headers: H });
    expect([res.statusCode, res.json().errorMsg?.code]).toEqual([409, 'lock.heldBy']);
    expect(await readFile(roleFile, 'utf8')).toBe(before);
    // unknown conflict ids keep the route's own 404
    expect((await app!.inject({ method: 'POST', url: `/api/conflicts/nope/actions/accept`, headers: H })).statusCode).toBe(404);
  });
});
