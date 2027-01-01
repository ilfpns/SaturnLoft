import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AutoStartPlan, AutoStartStatus, OfficeRoles, PaneStartPlan, PaneStartResult, RoleDraft, RolePreview, RoleScaleAsk, SkillStatus } from '@oma/shared';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { GitRunner } from '../git/exec.ts';
import { parseRole } from '@oma/harness-core';
import { OmaService } from '../harness/oma/service.ts';
import { HerdrCallError, type HerdrExec } from '@oma/harness-runtime';

// 임시 git 저장소 + 가짜 herdr + 임시 홈. 사용자 저장소·herdr·홈은 건드리지 않는다.
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const TOKEN = 'test-token';
const ORIGIN = 'http://127.0.0.1:5173';
const OFFICE = 'o-demo';
const H = { origin: ORIGIN, 'x-oma-session': TOKEN };

let app: FastifyInstance | undefined;
let dir: string;
let root: string;
let home: string;
const calls: string[][] = [];
let startError: string | undefined;
/** herdr agents this fake reports (dev2-46 scale tests; empty elsewhere). `agent start` adds one */
const liveAgents = new Map<string, 'idle' | 'working'>();

const herdr: HerdrExec = async (args) => {
  calls.push(args);
  const [a, b] = args;
  if (a === 'agent' && b === 'list')
    return JSON.stringify({ result: { agents: [...liveAgents].map(([name, st]) => ({ name, pane_id: `p-${name}`, agent: 'claude', agent_status: st })) } });
  if (a === 'agent' && b === 'get') {
    if (liveAgents.has(args[2]!)) return '{}';
    throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
  }
  if (a === 'pane' && b === 'close') {
    for (const k of liveAgents.keys()) if (`p-${k}` === args[2]) liveAgents.delete(k);
    return '{}';
  }
  if (a === 'tab' && b === 'list') return JSON.stringify({ result: { tabs: [] } });
  if (a === 'tab' && b === 'create') return JSON.stringify({ result: { root_pane: { pane_id: 'w9:p1' } } });
  if (a === 'agent' && b === 'start') {
    if (startError) throw new HerdrCallError(`{"error":{"code":"${startError}"}}`, startError);
    if (liveAgents.size) liveAgents.set(args[2]!, 'idle');
    return '{}';
  }
  return '{}';
};

beforeEach(async () => {
  calls.length = 0;
  startError = undefined;
  liveAgents.clear();
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-roles-api-')));
  root = join(dir, 'demo');
  home = join(dir, 'home');
  await mkdir(root);
  await mkdir(home);
  sh(root, 'init', '-b', 'main');
  const service = new OmaService({ runner: new GitRunner(), offices: () => [{ id: OFFICE, name: 'demo', path: root }] });
  const built = await buildApp({
    connections: new ConnectionStore(join(dir, 'c.json')),
    harnessOffices: service,
    herdr,
    herdrPanes: () => [{ name: 'rdemo-dev', paneId: 'w9:p3', cwd: root, agent: 'claude', status: 'idle' }],
    runtimeOptions: { scanMs: 0, runtime: { tickMs: 0, watch: false } },
    conflictOptions: { home, intervalMs: 0 },
    skillOptions: { home },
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
    payload: { prefix: 'rdemo', testCommand: '', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, roleSet: 'preset', addExclude: false },
  });
  expect(res.statusCode).toBe(200);
};

const reviewer: RoleDraft = {
  name: 'reviewer',
  kind: 'claude',
  orchestrator: false,
  permissions: { write: false, git: 'read', paths: [] },
  context: { clearAt: 50, keepForFollowUp: false },
  lang: 'en',
  body: '# 책임\nPR diff를 읽고 보고한다.\n',
};

describe('roles API', () => {
  it('409 before init; list shows roles with linked panes after', async () => {
    expect((await app!.inject({ url: `/api/offices/${OFFICE}/roles` })).statusCode).toBe(409);
    await init();
    const r = (await app!.inject({ url: `/api/offices/${OFFICE}/roles` })).json<OfficeRoles>();
    expect(r.prefix).toBe('rdemo');
    expect(r.herdr).toBe(true);
    expect(r.roles.map((x) => x.role?.name)).toEqual(['dev', 'git', 'master']);
    expect(r.roles.find((x) => x.role?.name === 'dev')!.panes).toEqual([{ name: 'rdemo-dev', paneId: 'w9:p3', status: 'idle', agent: 'claude' }]);
    expect(r.roles.find((x) => x.role?.name === 'git')!.panes).toEqual([]);
  });

  it('preview → create → edit → delete; writes only .oma/roles/', async () => {
    await init();
    // CSRF
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles`, payload: reviewer })).statusCode).toBe(403);
    const pv = (await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles/preview`, headers: H, payload: reviewer })).json<RolePreview>();
    expect(pv).toMatchObject({ ok: true, file: '.oma/roles/reviewer.md', exists: false });
    await expect(stat(join(root, '.oma', 'roles', 'reviewer.md'))).rejects.toThrow(); // 미리보기는 쓰지 않는다

    const created = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles`, headers: H, payload: reviewer });
    expect(created.statusCode).toBe(200);
    const text = await readFile(join(root, '.oma', 'roles', 'reviewer.md'), 'utf8');
    expect(text).toBe(pv.text);
    expect(parseRole(text).role).toMatchObject({ name: 'reviewer', permissions: { git: 'read' } });
    // 같은 이름 다시 → 400 (이미 있음)
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles`, headers: H, payload: reviewer })).statusCode).toBe(400);

    const put = await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/roles/reviewer`, headers: H, payload: { ...reviewer, permissions: { write: false, git: 'write', paths: [] } } });
    expect(put.statusCode).toBe(200);
    expect(put.json<RolePreview>().overlaps[0]!.message).toContain('git: write 역할이 여럿');
    expect(parseRole(await readFile(join(root, '.oma', 'roles', 'reviewer.md'), 'utf8')).role!.permissions.git).toBe('write');
    expect((await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/roles/nope`, headers: H, payload: reviewer })).statusCode).toBe(404);
    // 이름 바꾸기 거절
    expect((await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/roles/reviewer`, headers: H, payload: { ...reviewer, name: 'other' } })).statusCode).toBe(400);
    // 두 번째 orchestrator 거절
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles`, headers: H, payload: { ...reviewer, name: 'boss', orchestrator: true } })).statusCode).toBe(400);

    const del = await app!.inject({ method: 'DELETE', url: `/api/offices/${OFFICE}/roles/reviewer`, headers: H });
    expect(del.json()).toEqual({ removed: '.oma/roles/reviewer.md' });
    await expect(stat(join(root, '.oma', 'roles', 'reviewer.md'))).rejects.toThrow();
    expect((await app!.inject({ method: 'DELETE', url: `/api/offices/${OFFICE}/roles/reviewer`, headers: H })).statusCode).toBe(404);
    expect((await app!.inject({ method: 'DELETE', url: `/api/offices/${OFFICE}/roles/..%2Fconfig`, headers: H })).statusCode).toBe(404);
  });

  it('start: preview shows the exact commands, start creates the tab and handles the trust prompt', async () => {
    await init();
    const plan = (await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles/git/start/preview`, headers: H })).json<PaneStartPlan>();
    expect(plan.commands).toEqual([
      `herdr tab create --label rdemo --cwd ${root} --no-focus`,
      "herdr agent start rdemo-git --kind claude --pane <새 터미널 창> --timeout 60000 -- --append-system-prompt 'Follow .oma/roles/git.md' --permission-mode default --disallowedTools Edit,Write,NotebookEdit,MultiEdit",
    ]);
    expect(calls.some((c) => c[1] === 'create' || c[1] === 'start')).toBe(false); // 미리보기는 실행하지 않는다
    startError = 'agent_not_ready';
    const r = (await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles/git/start`, headers: H })).json<PaneStartResult>();
    expect(r).toMatchObject({ agent: 'rdemo-git', paneId: 'w9:p1', state: 'trust-pending' });
    expect(calls.some((c) => c.includes('send-keys') || c.includes('send-text'))).toBe(false);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles/nope/start`, headers: H })).statusCode).toBe(404);
  });

  it('skill: status + confirm-only install into the (temp) home', async () => {
    const s = (await app!.inject({ url: '/api/skills/oma-agent' })).json<SkillStatus>();
    expect(s.state).toBe('missing');
    expect((await app!.inject({ method: 'POST', url: '/api/skills/oma-agent/install', headers: H, payload: {} })).statusCode).toBe(400);
    expect((await app!.inject({ method: 'POST', url: '/api/skills/oma-agent/install', payload: { confirm: true } })).statusCode).toBe(403);
    const ok = await app!.inject({ method: 'POST', url: '/api/skills/oma-agent/install', headers: H, payload: { confirm: true } });
    expect(ok.json<SkillStatus>().state).toBe('installed');
    expect(await readFile(join(home, '.claude', 'skills', 'oma-agent', 'SKILL.md'), 'utf8')).toBe(s.source);
  });
});

describe('autostart API (D49)', () => {
  it('status/plan read-only; writes need CSRF; setting is stored in the app config keyed by repo root (not in .oma/)', async () => {
    await init();
    const st = (await app!.inject({ url: `/api/offices/${OFFICE}/autostart` })).json<AutoStartStatus>();
    // D78 (dev-79): finishing the wizard approves this team → consent on, team ok
    expect(st).toMatchObject({ herdr: true, enabled: true, maxPanes: 4, needed: [], agents: [], team: { state: 'ok' } });
    // turning it off forgets the approval
    expect((await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { enabled: false } })).json<AutoStartStatus>()).toMatchObject({ enabled: false, team: { state: 'none' } });
    const plan = (await app!.inject({ url: `/api/offices/${OFFICE}/autostart/plan` })).json<AutoStartPlan>();
    expect(plan.items.map((i) => [i.agent, i.place, i.permissionMode])).toEqual([
      ['rdemo-master', 'tab', 'default'],
      ['rdemo-dev', 'right', 'default'],
      ['rdemo-git', 'below', 'default'],
    ]);
    expect(calls.some((c) => c[1] === 'create' || c[1] === 'start' || c[1] === 'prompt')).toBe(false);
    for (const [method, url, payload] of [
      ['PUT', `/api/offices/${OFFICE}/autostart`, { enabled: true }],
      ['POST', `/api/offices/${OFFICE}/autostart`, { always: true }],
      ['POST', `/api/offices/${OFFICE}/autostart/focus`, { agent: 'rdemo-dev' }],
      ['POST', `/api/offices/${OFFICE}/autostart/ready`, { agent: 'rdemo-dev' }],
    ] as const) {
      expect((await app!.inject({ method, url, payload })).statusCode).toBe(403);
    }
    expect(calls.some((c) => c[1] === 'focus' || c[1] === 'start')).toBe(false);
    const on = (await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { enabled: true } })).json<AutoStartStatus>();
    expect(on.enabled).toBe(true);
    // the approval is a team record (repo identity + role fingerprint), still keyed by repo root in the user config
    expect(JSON.parse(await readFile(join(dir, 'c.json'), 'utf8')).autoStart).toEqual({ [root]: expect.objectContaining({ v: 1, prefix: 'rdemo', fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) }) });
    expect(await readFile(join(root, '.oma', 'config.json'), 'utf8')).not.toContain('autoStart');
    const foreign = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart/focus`, headers: H, payload: { agent: 'oma-dev' } });
    expect(foreign.statusCode).toBe(400);
    expect(calls.some((c) => c[1] === 'focus')).toBe(false);
    // 준비 확인을 기다리는 담당이 없으면 보내지 않는다
    const notWaiting = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart/ready`, headers: H, payload: { agent: 'rdemo-dev' } });
    expect(notWaiting.statusCode).toBe(409);
    expect(calls.some((c) => c[1] === 'prompt')).toBe(false);
  });
});

describe('D78 reconnect after a restart (dev-79)', () => {
  const restart = async () => {
    await app!.close();
    const service = new OmaService({ runner: new GitRunner(), offices: () => [{ id: OFFICE, name: 'demo', path: root }] });
    app = (
      await buildApp({
        connections: new ConnectionStore(join(dir, 'c.json')),
        harnessOffices: service,
        herdr,
        runtimeOptions: { scanMs: 0, runtime: { tickMs: 0, watch: false } },
        conflictOptions: { home, intervalMs: 0 },
        skillOptions: { home },
        actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) },
      })
    ).app;
  };
  const starts = () => calls.filter((c) => c[0] === 'agent' && c[1] === 'start').map((c) => c[2]);
  const waitStarts = async (n: number) => {
    for (let i = 0; i < 500 && starts().length < n; i++) await new Promise((r) => setTimeout(r, 10)); // up to 5 s: identity + conflict scan can be slow under load (sec-33)
  };

  it('wizard done = approved; right after it nothing starts by itself; after a restart the team reconnects with no dialog and the web is told', async () => {
    await init();
    expect((await app!.inject(`/api/offices/${OFFICE}/tasks`)).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(starts()).toEqual([]); // the setup itself isn't a "reconnect"
    await restart();
    calls.length = 0;
    expect((await app!.inject(`/api/offices/${OFFICE}/tasks`)).statusCode).toBe(200); // the runtime starts (as on any server start)
    await waitStarts(1);
    expect(starts()[0]).toBe('rdemo-master'); // lead first (the rest follow one by one after each handshake)
    const t = (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as { runtime: { reconnectedAt?: number } };
    expect(t.runtime.reconnectedAt).toEqual(expect.any(Number));
    expect((await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>()).toMatchObject({ enabled: true, team: { state: 'ok' } });
  });

  // dev3-52 (qa-31 #8): a role the user adds in the Team roles editor is approved right away; one dropped on disk still asks
  const dev2: RoleDraft = { ...reviewer, name: 'dev2', permissions: { write: true, git: 'none', paths: [] }, body: '# 책임\n두 번째 개발자.\n' };
  const taskFor = async (role: string) => {
    const posted = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: `Work for ${role}` } });
    const id = (posted.json() as { tasks: { id: string }[] }).tasks[0]!.id;
    expect((await app!.inject({ method: 'PATCH', url: `/api/offices/${OFFICE}/tasks/${id}`, headers: H, payload: { role } })).statusCode).toBe(200);
    return id;
  };
  const taskOf = async (id: string) => ((await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as { tasks: { id: string; attention?: string; reasonMsg?: { code: string } }[] }).tasks.find((t) => t.id === id)!;
  const tick = async (until: () => Promise<boolean>) => {
    for (let i = 0; i < 300 && !(await until()); i++) {
      await app!.inject(`/api/offices/${OFFICE}/tasks`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };

  it('dev3-52: a role added in the Team roles editor joins the approved team → auto-start starts it with no approval', async () => {
    await init();
    await restart();
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles`, headers: H, payload: dev2 })).statusCode).toBe(200);
    const st = (await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>();
    expect(st).toMatchObject({ enabled: true, team: { state: 'ok' } });
    calls.length = 0;
    const id = await taskFor('dev2');
    await tick(async () => starts().includes('rdemo-dev2'));
    expect(starts()).toContain('rdemo-dev2');
    expect((await taskOf(id)).reasonMsg?.code).not.toBe('task.roleNeedsApproval');
    // removing it in the editor drops it from the record (no stale "changed" left behind)
    expect((await app!.inject({ method: 'DELETE', url: `/api/offices/${OFFICE}/roles/dev2`, headers: H })).statusCode).toBe(200);
    expect((await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>()).toMatchObject({ enabled: true, team: { state: 'ok' } });
  });

  it('dev3-52: a role file dropped on disk (not through the editor) still asks, and its task says the team change needs approval', async () => {
    await init();
    await restart();
    const { writeFile } = await import('node:fs/promises');
    const text = (await readFile(join(root, '.oma', 'roles', 'dev.md'), 'utf8')).replace(/^name: dev$/m, 'name: dev3');
    await writeFile(join(root, '.oma', 'roles', 'dev3.md'), text);
    const st = (await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>();
    expect(st).toMatchObject({ enabled: false, team: { state: 'changed', changes: [{ role: 'dev3', kind: 'added', weaker: true }] } });
    calls.length = 0;
    const id = await taskFor('dev3');
    await tick(async () => (await taskOf(id)).reasonMsg?.code === 'task.roleNeedsApproval');
    expect(await taskOf(id)).toMatchObject({ attention: 'no-agent-for-role', reasonMsg: { code: 'task.roleNeedsApproval', params: { role: 'dev3', name: 'rdemo-dev3' } } });
    expect(starts()).not.toContain('rdemo-dev3');
  });

  it('a role that got more power while closed → no reconnect, only that change is shown; the body-only edit alone would not ask', async () => {
    await init();
    const { writeFile } = await import('node:fs/promises');
    const dev = join(root, '.oma', 'roles', 'dev.md');
    await writeFile(dev, (await readFile(dev, 'utf8')).replace('git: none', 'git: write'));
    await restart();
    calls.length = 0;
    await app!.inject(`/api/offices/${OFFICE}/tasks`);
    await new Promise((r) => setTimeout(r, 80));
    expect(starts()).toEqual([]);
    const st = (await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>();
    expect(st).toMatchObject({ enabled: false, team: { state: 'changed', changes: [{ role: 'dev', field: 'git', from: 'none', to: 'write', weaker: true }] } });
    // approve once (CSRF) → reconnects
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart/approve-team` })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart/approve-team`, headers: H })).json<AutoStartStatus>()).toMatchObject({ team: { state: 'ok' } });
    await waitStarts(1);
    expect(starts()[0]).toBe('rdemo-master');
  });
});

describe('"한 명 더" — one more pane of an approved write role (dev2-46)', () => {
  const scale = (role: string, headers: Record<string, string> | null = H, method: 'POST' | 'DELETE' = 'POST') =>
    app!.inject({ method, url: `/api/offices/${OFFICE}/roles/${role}/scale`, ...(headers ? { headers } : {}) });
  /** worktree mode needs a commit (otherwise the runtime is serial and one more pane wouldn't help) */
  const commit = () => sh(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-q', '-m', 'init');
  const starts = () => calls.filter((c) => c[0] === 'agent' && c[1] === 'start');
  const code = (r: { json: () => unknown }) => (r.json() as { errorMsg?: { code: string } }).errorMsg?.code;

  it('CSRF, lead / read-only refused, base first, then -2 and -3 through the normal start path; the team record stays as approved', async () => {
    commit();
    await init();
    const record = () => readFile(join(dir, 'c.json'), 'utf8').then((t) => JSON.parse(t).autoStart[root]);
    const before = await record();
    expect((await scale('dev', null)).statusCode).toBe(403);
    expect((await scale('dev', { origin: 'http://evil.example', 'x-oma-session': TOKEN })).statusCode).toBe(403);
    expect((await scale('master')).statusCode).toBe(400); // lead stays one
    expect((await scale('git')).statusCode).toBe(400); // read-only
    expect((await scale('nope')).statusCode).toBe(404);
    const noBase = await scale('dev');
    expect(noBase.statusCode).toBe(409);
    expect(code(noBase)).toBe('scale.baseFirst');
    expect(starts()).toEqual([]);

    liveAgents.set('rdemo-master', 'idle').set('rdemo-dev', 'working');
    const two = await scale('dev');
    expect(two.statusCode).toBe(200);
    expect(two.json<PaneStartResult>()).toMatchObject({ agent: 'rdemo-dev-2', state: 'ready' });
    const argv = starts()[0]!;
    expect(argv.slice(0, 3)).toEqual(['agent', 'start', 'rdemo-dev-2']);
    expect(argv).toEqual(expect.arrayContaining(['--permission-mode', 'default', '--append-system-prompt', 'Follow .oma/roles/dev.md']));
    expect(argv.join(' ')).not.toMatch(/bypass|dangerously|--permission-mode auto/);
    // the same "agent added" line + green "new" border as other new agents (until its first task ends)
    for (let i = 0; i < 100; i++) {
      const feed = (await app!.inject(`/api/offices/${OFFICE}/master/feed`)).json<{ events: { kind: string; agent?: string; data?: { new?: boolean } }[] }>();
      if (feed.events.some((e) => e.kind === 'agent.created' && e.agent === 'rdemo-dev-2' && e.data?.new === true)) break;
      if (i === 99) expect(feed.events).toContainEqual(expect.objectContaining({ kind: 'agent.created', agent: 'rdemo-dev-2' }));
      await new Promise((r) => setTimeout(r, 20));
    }
    expect((await scale('dev')).json<PaneStartResult>().agent).toBe('rdemo-dev-3');
    // the project is at 4 panes (AUTO_START_MAX_PANES)
    const full = await scale('dev');
    expect([full.statusCode, code(full)]).toEqual([409, 'scale.officeFull']);
    // without the Master pane the role itself is at its max (3)
    liveAgents.delete('rdemo-master');
    const max = await scale('dev');
    expect([max.statusCode, code(max)]).toEqual([409, 'scale.roleMax']);
    expect(starts().map((c) => c[2])).toEqual(['rdemo-dev-2', 'rdemo-dev-3']);
    // more panes of an approved role don't change the team or ask again
    expect((await app!.inject({ url: `/api/offices/${OFFICE}/autostart` })).json<AutoStartStatus>()).toMatchObject({ team: { state: 'ok' } });
    const after = await record();
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(after.roles).toEqual(before.roles);
  });

  it('dev3-52: a role added in the editor is approved → "one more" once its main pane is up (a clear 409 while auto-start brings it up)', async () => {
    commit();
    await init();
    liveAgents.set('rdemo-master', 'idle').set('rdemo-dev', 'idle');
    // room for one more pane (4 per project): the git role goes in the editor (an editor removal keeps the team approved)
    expect((await app!.inject({ method: 'DELETE', url: `/api/offices/${OFFICE}/roles/git`, headers: H })).statusCode).toBe(200);
    const writer: RoleDraft = { ...reviewer, name: 'writer', permissions: { write: true, git: 'none', paths: ['docs/**'] }, body: '# 책임\n문서를 쓴다.\n' };
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles`, headers: H, payload: writer })).statusCode).toBe(200);
    expect((await app!.inject({ url: `/api/offices/${OFFICE}/autostart` })).json<AutoStartStatus>()).toMatchObject({ team: { state: 'ok' } });
    // the editor's add joins the approved team, so auto-start starts its main pane by itself; until that is up, scale says why
    const seen = new Set<string>();
    let r = await scale('writer');
    for (let i = 0; i < 250 && r.statusCode !== 200; i++) {
      expect([r.statusCode, code(r)]).toEqual([409, expect.stringMatching(/^(auto\.busy|scale\.baseFirst)$/)]);
      seen.add(code(r)!);
      await new Promise((res) => setTimeout(res, 20));
      r = await scale('writer');
    }
    expect(r.statusCode).toBe(200);
    expect(r.json<PaneStartResult>().agent).toBe('rdemo-writer-2');
    expect(starts().map((c) => c[2])).toEqual(expect.arrayContaining(['rdemo-writer', 'rdemo-writer-2']));
    expect(starts().map((c) => c[2]).indexOf('rdemo-writer')).toBeLessThan(starts().map((c) => c[2]).indexOf('rdemo-writer-2'));
  }, 15_000); // dev3-57: its poll can take the whole default 5 s when every suite runs at once

  it('a role file dropped on disk (not through the editor) or no approval at all → 403, nothing started', async () => {
    commit();
    await init();
    liveAgents.set('rdemo-dev', 'idle').set('rdemo-writer', 'idle');
    const { writeFile } = await import('node:fs/promises');
    const text = (await readFile(join(root, '.oma', 'roles', 'dev.md'), 'utf8')).replace(/^name: dev$/m, 'name: writer');
    await writeFile(join(root, '.oma', 'roles', 'writer.md'), text);
    const r = await scale('writer');
    expect([r.statusCode, r.json().ask]).toEqual([200, 'scale.notApproved']);
    // turning auto-start off forgets the approval → no extra panes either
    await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { enabled: false } });
    expect((await scale('dev')).json().ask).toBe('scale.notApproved');
    expect(starts()).toEqual([]);
  });

  it('DELETE closes an idle extra pane only — never the main pane, never a working one', async () => {
    await init();
    liveAgents.set('rdemo-dev', 'idle');
    const none = await scale('dev', H, 'DELETE');
    expect([none.statusCode, code(none)]).toEqual([409, 'scale.noneIdle']);
    liveAgents.set('rdemo-dev-2', 'idle').set('rdemo-dev-3', 'working');
    expect((await scale('dev', null, 'DELETE')).statusCode).toBe(403);
    expect((await scale('master', H, 'DELETE')).statusCode).toBe(400);
    const r = await scale('dev', H, 'DELETE');
    expect(r.json()).toEqual({ stopped: 'rdemo-dev-2' });
    expect(calls.filter((c) => c[0] === 'pane' && c[1] === 'close')).toEqual([['pane', 'close', 'p-rdemo-dev-2']]);
    expect((await scale('dev', H, 'DELETE')).statusCode).toBe(409); // -3 is working, the main pane stays
    expect([...liveAgents.keys()]).toEqual(['rdemo-dev', 'rdemo-dev-3']);
  });

  it('worktree mode off (no commit) → 409 with the plain reason; more panes would still run one at a time', async () => {
    await init();
    liveAgents.set('rdemo-dev', 'idle');
    expect((await app!.inject(`/api/offices/${OFFICE}/tasks`)).json()).toMatchObject({ runtime: { state: 'running' } });
    const r = await scale('dev');
    expect([r.statusCode, code(r)]).toEqual([409, 'scale.serial']);
    expect(starts()).toEqual([]);
  });
});

describe('dev3-57: "한 명 더" just works — the first time asks in place, [띄우기] OKs that role only', () => {
  const scale = (role: string, payload?: object, method: 'POST' | 'DELETE' = 'POST', q = '') =>
    app!.inject({ method, url: `/api/offices/${OFFICE}/roles/${role}/scale${q}`, headers: H, ...(payload ? { payload } : {}) });
  const commit = () => sh(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-q', '-m', 'init');
  const starts = () => calls.filter((c) => c[0] === 'agent' && c[1] === 'start').map((c) => c[2]);
  const code = (r: { json: () => unknown }) => (r.json() as { errorMsg?: { code: string } }).errorMsg?.code;
  const cfg = async () => JSON.parse(await readFile(join(dir, 'c.json'), 'utf8')) as { autoStart?: Record<string, unknown>; scaleApproved?: Record<string, { roles: { name: string }[] }> };
  /** a team the app never approved (made by the user's own lead, like the toy project): auto-start off, no team record */
  const unapproved = async () => {
    commit();
    await init();
    await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { enabled: false } });
    expect((await cfg()).autoStart?.[root]).toBeUndefined();
  };

  it('not OK\'d yet → a 200 question, not a 403 (qa-40 c1, no start); approve → <prefix>-<role>-2 with the normal start path; next one -3 with no question; the team stays unapproved', async () => {
    await unapproved();
    liveAgents.set('rdemo-dev', 'idle');
    const ask = await scale('dev');
    expect([ask.statusCode, ask.json().ask]).toEqual([200, 'scale.notApproved']);
    expect((ask.json() as RoleScaleAsk).messageMsg.params?.agent).toBe('rdemo-dev');
    expect(ask.json()).not.toHaveProperty('agent');
    expect(starts()).toEqual([]);
    // approve only counts with CSRF
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles/dev/scale`, payload: { approve: true } })).statusCode).toBe(403);
    const two = await scale('dev', { approve: true });
    expect(two.statusCode).toBe(200);
    expect(two.json<PaneStartResult>().agent).toBe('rdemo-dev-2');
    const argv = calls.find((c) => c[0] === 'agent' && c[1] === 'start')!;
    expect(argv).toEqual(expect.arrayContaining(['--permission-mode', 'default']));
    expect(argv.join(' ')).not.toMatch(/bypass|dangerously|--permission-mode auto/);
    // the OK is for that role only, kept apart: no team record (auto-start stays off), the team is still "none"
    expect((await cfg()).scaleApproved?.[root]?.roles.map((r) => r.name)).toEqual(['dev']);
    expect((await cfg()).autoStart?.[root]).toBeUndefined();
    expect((await app!.inject({ url: `/api/offices/${OFFICE}/autostart` })).json<AutoStartStatus>()).toMatchObject({ enabled: false, team: { state: 'none' } });
    const three = await scale('dev');
    expect([three.statusCode, three.json<PaneStartResult>().agent]).toEqual([200, 'rdemo-dev-3']);
    expect(starts()).toEqual(['rdemo-dev-2', 'rdemo-dev-3']);
    // [닫기] on one added row closes exactly that one
    const closed = await scale('dev', undefined, 'DELETE', '?agent=rdemo-dev-2');
    expect(closed.json()).toEqual({ stopped: 'rdemo-dev-2' });
    expect([...liveAgents.keys()].sort()).toEqual(['rdemo-dev', 'rdemo-dev-3']);
    const base = await scale('dev', undefined, 'DELETE', '?agent=rdemo-dev');
    expect([base.statusCode, code(base)]).toEqual([409, 'scale.noneIdle']);
  });

  it('names never collide with live herdr agents (a taken -2 → -3); a role that got more power since the OK asks again', async () => {
    await unapproved();
    liveAgents.set('rdemo-dev', 'idle').set('rdemo-dev-2', 'working');
    const r = await scale('dev', { approve: true });
    expect([r.statusCode, r.json<PaneStartResult>().agent]).toEqual([200, 'rdemo-dev-3']);
    expect(starts()).toEqual(['rdemo-dev-3']);
    liveAgents.delete('rdemo-dev-3');
    const { writeFile } = await import('node:fs/promises');
    const file = join(root, '.oma', 'roles', 'dev.md');
    await writeFile(file, (await readFile(file, 'utf8')).replace(/^(\s*git:\s*)\S+$/m, '$1write'));
    const again = await scale('dev');
    expect([again.statusCode, again.json().ask]).toEqual([200, 'scale.notApproved']);
    expect(starts()).toEqual(['rdemo-dev-3']);
  });

  it('a broken role file is still refused, even with approve; nothing is started or recorded', async () => {
    await unapproved();
    liveAgents.set('rdemo-writer', 'idle');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(root, '.oma', 'roles', 'writer.md'), '---\nname: writer\nkind: nope\npermissions: [\n---\nbroken\n');
    const r = await scale('writer', { approve: true });
    expect([r.statusCode, code(r)]).toEqual([404, 'role.missingOrBroken']);
    expect(starts()).toEqual([]);
    expect((await cfg()).scaleApproved?.[root]).toBeUndefined();
  });
});

describe('dev3-54 (qa-33): a pending team change holds every start path; a deleted role\'s panes', () => {
  const code = (r: { json: () => unknown }) => (r.json() as { errorMsg?: { code: string } }).errorMsg?.code;
  const startsOf = () => calls.filter((c) => c[0] === 'agent' && c[1] === 'start').map((c) => c[2]);
  const commit = () => sh(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-q', '-m', 'init');
  const widenDev = async () => {
    const roles = (await app!.inject(`/api/offices/${OFFICE}/roles`)).json<OfficeRoles>();
    const dev = roles.roles.find((r) => r.role?.name === 'dev')!.role!;
    const put = await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/roles/dev`, headers: H, payload: { ...dev, permissions: { ...dev.permissions, git: 'write' } } });
    expect(put.statusCode).toBe(200);
    expect((await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>()).toMatchObject({ team: { state: 'changed', changes: [{ role: 'dev', field: 'git', weaker: true }] } });
  };

  it('B1: the dialog plan lists what is newly allowed; start / always / roles/:name/start / turning it on are refused until approveTeam', async () => {
    await init();
    await widenDev();
    const plan = (await app!.inject(`/api/offices/${OFFICE}/autostart/plan`)).json<AutoStartPlan>();
    expect(plan.items.map((i) => i.role)).toContain('dev');
    expect(plan.teamPending).toMatchObject({ roles: ['dev'], team: { state: 'changed', changes: [{ role: 'dev', field: 'git', from: 'none', to: 'write', weaker: true }] } });
    // the dialog's [Open the agent windows] without approving → 409, nothing starts, nothing approved
    const r1 = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { always: false } });
    expect([r1.statusCode, code(r1)]).toEqual([409, 'auto.teamPending']);
    // "always" would approve the team silently → refused too, even for a role that didn't change
    const r2 = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { always: true, roles: ['master'] } });
    expect([r2.statusCode, code(r2)]).toEqual([409, 'auto.teamPending']);
    // Team roles "Start" and turning auto-start on
    const r3 = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles/dev/start`, headers: H });
    expect([r3.statusCode, code(r3)]).toEqual([409, 'auto.teamPending']);
    const r4 = await app!.inject({ method: 'PUT', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { enabled: true } });
    expect([r4.statusCode, code(r4)]).toEqual([409, 'auto.teamPending']);
    expect(startsOf()).toEqual([]);
    expect((await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>()).toMatchObject({ team: { state: 'changed' } });
    // a role that didn't change may still start once (no approval implied)
    const r5 = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { roles: ['master'] } });
    expect(r5.statusCode).toBe(200);
    for (let i = 0; i < 200 && !startsOf().includes('rdemo-master'); i++) await new Promise((r) => setTimeout(r, 10));
    expect(startsOf()).toEqual(['rdemo-master']);
    expect((await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>()).toMatchObject({ team: { state: 'changed' } });
  });

  it('B1: approving in the dialog (approveTeam) records the change, then the widened role starts', async () => {
    await init();
    await widenDev();
    const r = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/autostart`, headers: H, payload: { always: false, roles: ['dev'], approveTeam: true } });
    expect(r.statusCode).toBe(200);
    expect((await app!.inject(`/api/offices/${OFFICE}/autostart`)).json<AutoStartStatus>()).toMatchObject({ team: { state: 'ok' } });
    for (let i = 0; i < 200 && !startsOf().includes('rdemo-dev'); i++) await new Promise((res) => setTimeout(res, 10));
    expect(startsOf()).toContain('rdemo-dev');
    expect(((await app!.inject(`/api/offices/${OFFICE}/autostart/plan`)).json<AutoStartPlan>()).teamPending).toBeUndefined();
  });

  it('N2: deleting a role closes its idle panes, keeps a busy one listed ("role deleted"), closable once idle; current roles are not "retired"', async () => {
    commit();
    await init();
    liveAgents.set('rdemo-master', 'idle').set('rdemo-dev', 'idle').set('rdemo-git', 'idle');
    const writer: RoleDraft = { ...reviewer, name: 'writer', permissions: { write: true, git: 'none', paths: ['docs/**'] }, body: '# 책임\n문서를 쓴다.\n' };
    expect((await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/roles`, headers: H, payload: writer })).statusCode).toBe(200);
    liveAgents.set('rdemo-writer', 'idle').set('rdemo-writer-2', 'working');
    calls.length = 0;
    expect((await app!.inject({ method: 'DELETE', url: `/api/offices/${OFFICE}/roles/writer`, headers: H })).statusCode).toBe(200);
    expect(calls.filter((c) => c[0] === 'pane' && c[1] === 'close')).toEqual([['pane', 'close', 'p-rdemo-writer']]);
    const list = (await app!.inject(`/api/offices/${OFFICE}/roles`)).json<OfficeRoles>();
    expect(list.retired).toEqual([{ role: 'writer', pane: { name: 'rdemo-writer-2', status: 'working', paneId: 'p-rdemo-writer-2' } }]);
    const close = (agent: string, headers: Record<string, string> | null = H) => app!.inject({ method: 'DELETE', url: `/api/offices/${OFFICE}/autostart/retired/${agent}`, ...(headers ? { headers } : {}) });
    expect((await close('rdemo-writer-2', null)).statusCode).toBe(403);
    const busy = await close('rdemo-writer-2');
    expect([busy.statusCode, code(busy)]).toEqual([409, 'auto.retiredBusy']);
    const notMine = await close('rdemo-dev');
    expect([notMine.statusCode, code(notMine)]).toEqual([404, 'auto.notRetired']);
    liveAgents.set('rdemo-writer-2', 'idle');
    expect((await close('rdemo-writer-2')).json()).toEqual({ stopped: 'rdemo-writer-2' });
    expect([...liveAgents.keys()].sort()).toEqual(['rdemo-dev', 'rdemo-git', 'rdemo-master']);
    expect((await app!.inject(`/api/offices/${OFFICE}/roles`)).json<OfficeRoles>().retired).toBeUndefined();
  });
});

describe('dev2-56 (qa-38 B1): a team made outside the app, never OK\'d', () => {
  it('gets no work until [맡기기]: the task waits, the inbox and the Master chat ask once (each role and what it may do), the OK sends it', async () => {
    await app!.close();
    const store = new ConnectionStore(join(dir, 'c.json'));
    const service = new OmaService({ runner: new GitRunner(), offices: () => [{ id: OFFICE, name: 'demo', path: root }] });
    const built = await buildApp({
      connections: store,
      harnessOffices: service,
      herdr,
      harnessHome: join(dir, 'ohome'),
      runtimeOptions: { scanMs: 0, runtime: { tickMs: 0, watch: false } },
      conflictOptions: { home, intervalMs: 0 },
      skillOptions: { home },
      actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) },
    });
    app = built.app;
    await init();
    // the same role files, but nobody approved this team here (as if written by hand outside the app)
    await store.setTeamRecord(root, undefined);
    await new Promise((r) => setTimeout(r, 2100)); // the hold is read at most every 2 s
    const posted = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: 'Fix the login redirect' } });
    const id = (posted.json() as { tasks: { id: string }[] }).tasks[0]!.id;
    type Tasks = { tasks: { id: string; status: string; attention?: string }[]; runtime: { teamApproval?: boolean } };
    const tasks = async () => {
      await built.runtimes.running(OFFICE)?.tick(); // no tick timer in this test
      return (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as Tasks;
    };
    let t = await tasks();
    for (let i = 0; i < 50 && t.tasks.find((x) => x.id === id)?.attention !== 'team-approval'; i++) t = await tasks();
    expect(t.tasks.find((x) => x.id === id)).toMatchObject({ status: 'queued', attention: 'team-approval' });
    expect(t.runtime.teamApproval).toBe(true);
    expect(calls.some((c) => c[0] === 'agent' && (c[1] === 'prompt' || c[1] === 'start'))).toBe(false); // nothing sent, nothing started
    const inbox = (await app!.inject(`/api/offices/${OFFICE}/inbox`)).json() as { items: { kind: string; team?: { prefix?: string; roles: { name: string; git: string; write: boolean; orchestrator: boolean }[] }; primary?: { url: string } }[] };
    const card = inbox.items.find((x) => x.kind === 'team-approval')!;
    expect(card.team).toMatchObject({ prefix: 'rdemo' });
    expect(card.team!.roles[0]).toMatchObject({ name: 'master', orchestrator: true }); // the lead first
    expect(card.team!.roles.find((r) => r.name === 'git')).toMatchObject({ git: 'write' });
    expect(card.primary!.url).toBe(`/api/offices/${OFFICE}/autostart/approve-team`);
    type Feed = { events: { id: string; kind: string; data?: { state?: string; roles?: { name: string }[] } }[] };
    const line = async (state: string) => {
      for (let i = 0; i < 100; i++) {
        const e = ((await app!.inject(`/api/offices/${OFFICE}/master/feed`)).json() as Feed).events.find((x) => x.id === 'team:approval');
        if (e?.data?.state === state) return e;
        await new Promise((r) => setTimeout(r, 30));
      }
      return undefined;
    };
    const chat = await line('waiting');
    expect(chat).toMatchObject({ kind: 'team.approval', data: { state: 'waiting' } });
    expect(chat!.data!.roles!.map((r) => r.name)).toEqual(['master', 'dev', 'git']);
    // [맡기기]: CSRF-guarded; the same D78 record the wizard writes
    expect((await app!.inject({ method: 'POST', url: card.primary!.url, payload: {} })).statusCode).toBe(403);
    expect((await app!.inject({ method: 'POST', url: card.primary!.url, headers: H, payload: {} })).statusCode).toBe(200);
    expect(await store.teamRecord(root)).toMatchObject({ prefix: 'rdemo' });
    t = await tasks();
    for (let i = 0; i < 50 && t.tasks.find((x) => x.id === id)?.attention === 'team-approval'; i++) t = await tasks();
    expect(t.tasks.find((x) => x.id === id)?.attention).not.toBe('team-approval');
    expect(t.runtime.teamApproval).toBeUndefined();
    expect(((await app!.inject(`/api/offices/${OFFICE}/inbox`)).json() as { items: { kind: string }[] }).items.some((x) => x.kind === 'team-approval')).toBe(false);
    expect((await line('approved'))?.data?.state).toBe('approved');
  }, 20_000);

  it('a team the wizard made is approved: no hold, no card', async () => {
    await app!.close();
    const store = new ConnectionStore(join(dir, 'c.json'));
    const service = new OmaService({ runner: new GitRunner(), offices: () => [{ id: OFFICE, name: 'demo', path: root }] });
    app = (await buildApp({ connections: store, harnessOffices: service, herdr, harnessHome: join(dir, 'ohome'), runtimeOptions: { scanMs: 0, runtime: { tickMs: 0, watch: false } }, conflictOptions: { home, intervalMs: 0 }, skillOptions: { home }, actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) } })).app;
    await init();
    await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: 'Fix it' } });
    for (let i = 0; i < 5; i++) await app!.inject(`/api/offices/${OFFICE}/tasks`);
    const t = (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as { tasks: { attention?: string }[]; runtime: { teamApproval?: boolean } };
    expect(t.tasks.some((x) => x.attention === 'team-approval')).toBe(false);
    expect(t.runtime.teamApproval).toBeUndefined();
  });
});
