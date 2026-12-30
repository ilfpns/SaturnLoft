import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { HarnessTakeoverStatus, OfficeTasks } from '@oma/shared';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { GitRunner } from '../git/exec.ts';
import { OmaService } from '../harness/oma/service.ts';
import { HerdrCallError, takeoverPath, TAKEOVER_TTL_MS, type HerdrExec, type LockEnv } from '@oma/harness-runtime';
import type { HarnessRuntimes } from '../harness/runtime/runtimes.ts';

// dev-73 (plan-11 D77): two SaturnLoft servers in one process on one temp repo. Server B gets its own instanceId so the
// lock tells them apart (same pid). Fixtures only.
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const TOKEN = 'test-token';
const ORIGIN = 'http://127.0.0.1:5173';
const OFFICE = 'o-demo';
const H = { origin: ORIGIN, 'x-oma-session': TOKEN };

let dir: string;
let root: string;
let workerStatus = 'idle';
const prompts: string[][] = [];
const herdr: HerdrExec = async (args) => {
  const [, cmd, name] = args;
  const agent = { name: 'hdemo-worker', pane_id: 'p1', agent: 'claude', agent_status: workerStatus, agent_session: { value: 'sess1' } };
  if (cmd === 'list') return JSON.stringify({ result: { agents: [agent] } });
  if (cmd === 'read') return '──────\n❯ \n──────\n  ? for shortcuts\n';
  if (name !== 'hdemo-worker') throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
  if (cmd === 'get') return JSON.stringify({ result: { agent } });
  if (cmd === 'prompt') {
    prompts.push(args);
    workerStatus = 'working';
    return '{}';
  }
  return '';
};

interface Side {
  app: FastifyInstance;
  runtimes: HarnessRuntimes;
  clock: { t: number };
  screens: { n: number };
}
const sides: Side[] = [];
const B_ID = 'b'.repeat(32);

async function side(lockEnv?: LockEnv): Promise<Side> {
  const clock = { t: Date.now() };
  const screens = { n: 0 };
  const service = new OmaService({ runner: new GitRunner(), offices: () => [{ id: OFFICE, name: 'demo', path: root }], ...(lockEnv ? { lockEnv } : {}) });
  const built = await buildApp({
    connections: new ConnectionStore(join(dir, `c-${sides.length}.json`)),
    harnessOffices: service,
    herdr,
    runtimeOptions: {
      scanMs: 0,
      runtime: { tickMs: 0, watch: false, now: () => clock.t },
      screens: () => screens.n,
      takeoverPollMs: 0,
      takeoverDrainMs: 200,
      ...(lockEnv ? { lockEnv } : {}),
    },
    conflictOptions: { home: join(dir, `home-${sides.length}`), intervalMs: 0 },
    actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) },
  });
  const s = { app: built.app, runtimes: built.runtimes, clock, screens };
  sides.push(s);
  return s;
}

beforeEach(async () => {
  prompts.length = 0;
  workerStatus = 'idle';
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-takeover-api-')));
  root = join(dir, 'demo');
  await mkdir(root);
  sh(root, 'init', '-b', 'main');
});
afterEach(async () => {
  for (const s of sides.splice(0)) await s.app.close();
  await rm(dir, { recursive: true, force: true });
});

/** A sets up the harness (as a user would once), gets a goal running on the worker pane */
async function holderWithRunningTask(): Promise<{ a: Side; taskId: string }> {
  const a = await side();
  const res = await a.app.inject({
    method: 'POST',
    url: `/api/offices/${OFFICE}/harness/init`,
    headers: H,
    payload: { prefix: 'hdemo', testCommand: '', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, roleSet: 'empty', addExclude: false },
  });
  expect(res.statusCode).toBe(200);
  await mkdir(join(root, '.oma', 'roles'), { recursive: true });
  await writeFile(join(root, '.oma', 'roles', 'worker.md'), '---\nname: worker\nkind: claude\npermissions:\n  write: true\n  git: none\nlang: en\n---\nDo exactly the task file; write the result file.\n');
  await a.runtimes.restart(OFFICE);
  const goal = await a.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/goals`, headers: H, payload: { goal: 'Add a total() function' } });
  expect(goal.statusCode).toBe(200);
  await a.runtimes.running(OFFICE)!.tick();
  const t = a.runtimes.running(OFFICE)!.tasks()[0]!;
  expect(t.status).toBe('running');
  return { a, taskId: t.id };
}

const status = async (s: Side) => (await s.app.inject(`/api/offices/${OFFICE}/harness/takeover`)).json() as HarnessTakeoverStatus;
const ask = (s: Side, payload: object = {}) => s.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover`, headers: H, payload });

describe('harness takeover (dev-73)', () => {
  it('accept: B asks → A (no screen open) hands over at once → B takes the lock and resumes state.json; no wizard, no re-dispatch', async () => {
    const { a, taskId } = await holderWithRunningTask();
    const b = await side({ instanceId: B_ID });
    // B sees a live holder: tasks 409, banner info
    expect((await b.app.inject(`/api/offices/${OFFICE}/tasks`)).json().errorMsg?.code).toBe('lock.heldBy');
    const st = await status(b);
    expect(st).toMatchObject({ mine: false, heldBy: { pid: process.pid, stale: false, sameMachine: true } });
    expect(st.heldBy!.lastBeatMs).toBeGreaterThanOrEqual(0);
    expect(st.heldBy!.oldVersion).toBeUndefined();
    // CSRF + local only
    expect((await b.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover`, payload: {} })).statusCode).toBe(403);
    const r = await ask(b);
    expect(r.statusCode).toBe(200);
    expect(r.json().takeover.outgoing).toMatchObject({ phase: 'waiting' });
    expect(b.runtimes.peek(OFFICE)).toMatchObject({ state: 'locked', takeover: { outgoing: { phase: 'waiting' } } });
    // A sees it on its next check; no screen → hands over right away
    const sent = prompts.length;
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.running(OFFICE)).toBeUndefined();
    expect(a.runtimes.peek(OFFICE)).toMatchObject({ state: 'locked', takeover: { moved: { host: expect.any(String) } } });
    expect(JSON.parse(await readFile(takeoverPath(root), 'utf8'))).toMatchObject({ ack: expect.any(String) });
    // A won't grab it back meanwhile
    expect((await a.app.inject(`/api/offices/${OFFICE}/tasks`)).json().errorMsg?.code).toBe('takeover.moved');
    // B sees the ack → lock → runtime from state.json
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.running(OFFICE)).toBeDefined();
    expect(b.runtimes.peek(OFFICE)).toMatchObject({ state: 'running', takeover: { outgoing: { phase: 'done' } } });
    const tasks = (await b.app.inject(`/api/offices/${OFFICE}/tasks`)).json() as OfficeTasks;
    expect(tasks.tasks.map((t) => [t.id, t.status])).toEqual([[taskId, 'running']]);
    expect(JSON.parse(await readFile(join(root, '.oma', 'lock'), 'utf8'))).toMatchObject({ instanceId: B_ID });
    await expect(readFile(takeoverPath(root))).rejects.toThrow();
    // the running task is not sent again (its result file is watched)
    await b.runtimes.running(OFFICE)!.tick();
    expect(prompts.length).toBe(sent);
    // harness info on B: already set up → no wizard
    expect((await b.app.inject(`/api/offices/${OFFICE}/harness`)).json()).toMatchObject({ initialized: true });
    // A notices the new holder
    await a.runtimes.scan();
    expect(a.runtimes.peek(OFFICE)).toMatchObject({ state: 'locked', lockedBy: { instanceId: B_ID }, takeover: { moved: {} } });
    expect(a.runtimes.running(OFFICE)).toBeUndefined();
  });

  it('reject: A has a screen open → 10 s notice; [Reject] → B sees rejected; A keeps running', async () => {
    const { a } = await holderWithRunningTask();
    a.screens.n = 1;
    const b = await side({ instanceId: B_ID });
    expect((await ask(b)).statusCode).toBe(200);
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.peek(OFFICE)).toMatchObject({ state: 'running', takeover: { incoming: { handAt: expect.any(Number) } } });
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.peek(OFFICE)?.takeover?.outgoing).toMatchObject({ phase: 'waiting', handAt: expect.any(Number) });
    expect((await a.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover/reject` })).statusCode).toBe(403);
    expect((await a.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover/reject`, headers: H })).statusCode).toBe(200);
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.peek(OFFICE)?.takeover?.outgoing).toMatchObject({ phase: 'rejected' });
    expect(a.runtimes.running(OFFICE)).toBeDefined();
    expect(a.runtimes.peek(OFFICE)?.takeover).toBeUndefined();
    // nothing left to reject
    expect((await a.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover/reject`, headers: H })).json().errorMsg?.code).toBe('takeover.noRequest');
  });

  it('after the notice A hands over by itself; [Keep it] (cancel) withdraws a pending request', async () => {
    const { a } = await holderWithRunningTask();
    a.screens.n = 1;
    const b = await side({ instanceId: B_ID });
    await ask(b);
    expect((await b.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover/cancel`, headers: H })).statusCode).toBe(200);
    await expect(readFile(takeoverPath(root))).rejects.toThrow();
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.peek(OFFICE)?.takeover).toBeUndefined();
    await ask(b);
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.running(OFFICE)).toBeDefined();
    a.clock.t += 10_001;
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.running(OFFICE)).toBeUndefined();
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.running(OFFICE)).toBeDefined();
  });

  it('S29-2 a: a holder that answers (seenAt) but never hands over → no-answer after 60 s, force refused', async () => {
    const { a } = await holderWithRunningTask();
    a.screens.n = 1;
    const b = await side({ instanceId: B_ID });
    await ask(b);
    await a.runtimes.checkTakeovers(); // writes seenAt (liveness), then waits 10 s for [Reject]
    await a.runtimes.rejectTakeover(OFFICE).catch(() => undefined);
    // a fresh request A sees but that never completes: simulate A answering and then going quiet
    await b.runtimes.cancelTakeover(OFFICE);
    await ask(b);
    await a.runtimes.checkTakeovers();
    b.clock.t += 16_000;
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.peek(OFFICE)?.takeover?.outgoing).toMatchObject({ phase: 'waiting' }); // seen → alive, no liveness failure
    b.clock.t += TAKEOVER_TTL_MS;
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.peek(OFFICE)?.takeover?.outgoing).toMatchObject({ phase: 'no-answer' });
    expect(b.runtimes.peek(OFFICE)?.takeover?.outgoing?.canForce).toBeUndefined();
    const force = await ask(b, { force: true });
    expect([force.statusCode, force.json().errorMsg?.code]).toEqual([409, 'takeover.notStale']);
    expect(a.runtimes.running(OFFICE)).toBeDefined();
  });

  it('S29-2 a: no seenAt within 15 s although the pid looks alive → canForce; force (after confirm) takes the lock; the old holder stops at its next heartbeat', async () => {
    const { a } = await holderWithRunningTask();
    const b = await side({ instanceId: B_ID });
    await ask(b);
    // A never checks (a forged lock or a stuck server): no seenAt
    b.clock.t += 14_000;
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.peek(OFFICE)?.takeover?.outgoing).toMatchObject({ phase: 'waiting' });
    // without a liveness failure, force is refused
    b.clock.t += 2_000;
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.peek(OFFICE)?.takeover?.outgoing).toMatchObject({ phase: 'no-answer', canForce: true });
    await expect(readFile(takeoverPath(root))).rejects.toThrow(); // request withdrawn
    expect((await status(b)).heldBy).toMatchObject({ stale: false }); // the pid still looks alive
    const r = await ask(b, { force: true });
    expect(r.statusCode).toBe(200);
    expect(b.runtimes.running(OFFICE)).toBeDefined();
    expect(JSON.parse(await readFile(join(root, '.oma', 'lock'), 'utf8'))).toMatchObject({ instanceId: B_ID });
    // the real old holder notices and stops (never two runners)
    await a.runtimes.heartbeat();
    expect(a.runtimes.running(OFFICE)).toBeUndefined();
    // a later force without a fresh liveness failure is refused again
    expect((await ask(a, { force: true })).json().errorMsg?.code).toBe('takeover.notStale');
  });

  it('S29-1: a heartbeat racing the hand-over never recreates the released lock', async () => {
    const { a } = await holderWithRunningTask();
    const b = await side({ instanceId: B_ID });
    await ask(b);
    // not awaited in between: the heartbeat is queued behind the hand-over on the same chain
    const p1 = a.runtimes.checkTakeovers();
    const p2 = a.runtimes.heartbeat();
    const p3 = a.runtimes.heartbeat();
    await Promise.all([p1, p2, p3]);
    expect(a.runtimes.running(OFFICE)).toBeUndefined();
    await expect(readFile(join(root, '.oma', 'lock'))).rejects.toThrow(); // released, not rewritten as A's
    await b.runtimes.pollTakeover(OFFICE);
    expect(b.runtimes.running(OFFICE)).toBeDefined();
    expect(JSON.parse(await readFile(join(root, '.oma', 'lock'), 'utf8'))).toMatchObject({ instanceId: B_ID });
  });

  it('S29-2 b: a lock that claims to be the requester but never beats is not "taken" → after 60 s it counts as incomplete', async () => {
    const { a } = await holderWithRunningTask();
    const b = await side({ instanceId: B_ID });
    await ask(b);
    await a.runtimes.checkTakeovers();
    // a forger writes a lock with B's instanceId (B itself never takes it) and never updates heartbeatAt
    // same machine, a live pid → not stale; its heartbeatAt never moves
    const forged = { harness: 'oh-my-agents', v: 2, pid: process.pid, host: hostname(), startedAt: new Date().toISOString(), instanceId: B_ID, heartbeatAt: new Date().toISOString() };
    await writeFile(join(root, '.oma', 'lock'), JSON.stringify(forged));
    await a.runtimes.scan();
    await a.runtimes.scan();
    expect(a.runtimes.peek(OFFICE)).toMatchObject({ state: 'locked', lockedBy: { instanceId: B_ID } });
    // the forged lock is removed later: A takes the office back — as an incomplete takeover (it was never "taken")
    await rm(join(root, '.oma', 'lock'));
    a.clock.t += TAKEOVER_TTL_MS + 1;
    expect((await a.app.inject(`/api/offices/${OFFICE}/tasks`)).statusCode).toBe(200);
    expect(a.runtimes.peek(OFFICE)).toMatchObject({ state: 'running', takeover: { incomplete: {} } });
  });

  it('S29-2 b: a real new holder whose heartbeat advances is "taken" (no incomplete later)', async () => {
    const { a } = await holderWithRunningTask();
    const b = await side({ instanceId: B_ID });
    await ask(b);
    await a.runtimes.checkTakeovers();
    await b.runtimes.pollTakeover(OFFICE);
    await a.runtimes.scan(); // first look at B's lock
    b.clock.t += 5_000;
    await new Promise((r) => setTimeout(r, 5));
    await b.runtimes.heartbeat(); // B beats
    await a.runtimes.scan(); // heartbeatAt moved → taken
    await b.app.close();
    sides.splice(sides.indexOf(b), 1); // B quits and releases
    a.clock.t += TAKEOVER_TTL_MS + 1;
    expect((await a.app.inject(`/api/offices/${OFFICE}/tasks`)).statusCode).toBe(200);
    expect(a.runtimes.peek(OFFICE)?.takeover?.incomplete).toBeUndefined();
  });

  it('stale holder: [Take over] just reclaims (dead pid)', async () => {
    const { a } = await holderWithRunningTask();
    // A "dies" without releasing: rewrite its lock to a dead pid on this machine
    const lock = JSON.parse(await readFile(join(root, '.oma', 'lock'), 'utf8'));
    await writeFile(join(root, '.oma', 'lock'), JSON.stringify({ ...lock, pid: 2 ** 22 + 12345, instanceId: 'd'.repeat(32) }));
    const b = await side({ instanceId: B_ID });
    expect((await status(b)).heldBy).toMatchObject({ stale: true });
    const r = await ask(b, { force: true });
    expect(r.statusCode).toBe(200);
    expect(b.runtimes.running(OFFICE)).toBeDefined();
  });

  it('incomplete: A handed over but B never took the lock → after 60 s A takes it back and remembers (from then on only [Hand over] on a screen)', async () => {
    const { a } = await holderWithRunningTask();
    const b = await side({ instanceId: B_ID });
    await ask(b);
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.running(OFFICE)).toBeUndefined();
    await b.app.close();
    sides.splice(sides.indexOf(b), 1);
    a.clock.t += TAKEOVER_TTL_MS + 1;
    // the 5 s office scan does this for offices with agents; here the office has none, so ask for it directly
    expect((await a.app.inject(`/api/offices/${OFFICE}/tasks`)).statusCode).toBe(200);
    expect(a.runtimes.running(OFFICE)).toBeDefined();
    expect(a.runtimes.peek(OFFICE)).toMatchObject({ state: 'running', takeover: { incomplete: { at: expect.any(Number) } } });
    // S29-2 c: remembered in the user config (not memory)
    expect(JSON.parse(await readFile(join(dir, 'c-0.json'), 'utf8')).takeoverConfirm).toEqual({ [root]: true });
    // next request: never handed over by itself, even with no screen open and long after
    const c = await side({ instanceId: 'c'.repeat(32) });
    c.clock.t = a.clock.t;
    await ask(c);
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.peek(OFFICE)?.takeover?.incoming).toMatchObject({ needsConfirm: true });
    a.clock.t += 30_000;
    await a.runtimes.checkTakeovers();
    expect(a.runtimes.running(OFFICE)).toBeDefined();
    // the requester sees it's alive and waiting for a person there
    c.clock.t = a.clock.t;
    await c.runtimes.pollTakeover(OFFICE);
    expect(c.runtimes.peek(OFFICE)?.takeover?.outgoing).toMatchObject({ phase: 'waiting', awaitingConfirm: true });
    // [Hand over] on A's screen (CSRF) → hand-over
    expect((await a.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover/accept` })).statusCode).toBe(403);
    expect((await a.app.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/takeover/accept`, headers: H })).statusCode).toBe(200);
    expect(a.runtimes.running(OFFICE)).toBeUndefined();
    await c.runtimes.pollTakeover(OFFICE);
    expect(c.runtimes.running(OFFICE)).toBeDefined();
  });
});
