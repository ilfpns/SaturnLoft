import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ChatView } from '@oma/shared';
import { buildApp } from '../app.ts';
import { ConnectionStore } from '../connections.ts';
import { GitRunner } from '../git/exec.ts';
import { OmaService } from '../harness/oma/service.ts';
import { HerdrCallError, type HerdrExec } from '@oma/harness-runtime';

// Master chat (plan-11 D79) end to end over the routes, with a fake herdr. Temp repo + temp dirs only.
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const TOKEN = 'test-token';
const ORIGIN = 'http://127.0.0.1:5173';
const OFFICE = 'o-chat';
const H = { origin: ORIGIN, 'x-oma-session': TOKEN };
const READY = 'Claude Code\n────────\n>\n────────\n  ? for shortcuts\n';

let app: FastifyInstance | undefined;
let chatTick: () => Promise<void>;
let dir: string;
let root: string;
let leadStatus = 'idle';
let leadExists = true;
let screen = READY;
const prompts: string[] = [];

const herdr: HerdrExec = async (args) => {
  const [, cmd, name] = args;
  const agent = () => ({ name: 'hc-master', pane_id: 'p1', agent: 'claude', agent_status: leadStatus });
  if (cmd === 'list') return JSON.stringify({ result: { agents: leadExists ? [agent()] : [] } });
  if (name !== 'hc-master' || !leadExists) throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
  if (cmd === 'get') return JSON.stringify({ result: { agent: agent() } });
  if (cmd === 'read') return screen;
  if (cmd === 'prompt') {
    prompts.push(args[3]!);
    screen = `${READY}> ${args[3]}\n`;
    return '{}';
  }
  return '';
};

const role = (name: string, orchestrator: boolean, extra = '') =>
  `---\nname: ${name}\nkind: claude\norchestrator: ${orchestrator}\npermissions:\n  write: ${!orchestrator}\n  git: none\nlang: en\n${extra}---\nBody.\n`;

beforeEach(async () => {
  prompts.length = 0;
  leadStatus = 'idle';
  leadExists = true;
  screen = READY;
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-chat-api-')));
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
    actionRoutes: { sessionToken: TOKEN, origins: new Set([ORIGIN]) },
    chatOptions: { tickMs: 0, echoDelayMs: 0 },
  });
  app = built.app;
  chatTick = () => built.chat.tick();
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

const init = async (lead = role('master', true)) => {
  const res = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/harness/init`, headers: H, payload: { prefix: 'hc', testCommand: '', dailyBudgetUsd: null, lang: { user: 'en', worker: 'en' }, roleSet: 'empty', addExclude: false } });
  expect(res.statusCode).toBe(200);
  await mkdir(join(root, '.oma', 'roles'), { recursive: true });
  await writeFile(join(root, '.oma', 'roles', 'master.md'), lead);
  await writeFile(join(root, '.oma', 'roles', 'dev.md'), role('dev', false));
  // the runtime is up (chat uses the running one)
  expect((await app!.inject(`/api/offices/${OFFICE}/tasks`)).statusCode).toBe(200);
};
const view = async () => (await app!.inject(`/api/offices/${OFFICE}/chat`)).json() as ChatView;
const post = (payload: object, headers: Record<string, string> = H) => app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/chat`, headers, payload });

describe('Master chat routes', () => {
  it('no harness → not available with the reason; writes need the CSRF token', async () => {
    const v = await view();
    expect(v).toMatchObject({ available: false, reason: { code: 'chat.noHarness' }, goalBlocked: { code: 'chat.noHarness' } });
    expect((await post({ text: 'hi there' }, {})).statusCode).toBe(403);
    expect((await post({ text: 'hi there' }, { origin: 'http://evil.example', 'x-oma-session': TOKEN })).statusCode).toBe(403);
    const r = await post({ text: 'hi there' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ errorMsg: { code: 'chat.noHarness' } });
  });

  it('idle → sent to the lead pane; reply shown after it works; working → queued; waiting → held', async () => {
    await init();
    expect(await view()).toMatchObject({ available: true, lead: 'hc-master' });
    const sent = await post({ text: 'how is it going?' });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().entry).toMatchObject({ state: 'sent', mode: 'chat' });
    // NS1a: the lead gets the user text, a blank line, then the turn note (where a goal proposal may go)
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.startsWith('how is it going?\n\n(SaturnLoft: ')).toBe(true);
    // the lead works, answers, goes idle → the reply is collected
    leadStatus = 'working';
    await chatTick();
    leadStatus = 'idle';
    screen = `> ${prompts[0]}\nAll good — 2 tasks left.\n────────\n>\n────────\n`;
    await chatTick();
    let v = await view();
    expect(v.entries.map((e) => `${e.from}:${e.text}`)).toEqual(['user:how is it going?', 'master:All good — 2 tasks left.']);
    // working → queued, "N waiting"
    leadStatus = 'working';
    const q = await post({ text: 'next question please' });
    expect(q.json().entry.state).toBe('queued');
    v = await view();
    expect(v.queued).toBe(1);
    expect(prompts).toHaveLength(1);
    // the lead stops to ask the user something → held, never typed into the question
    leadStatus = 'blocked';
    await chatTick();
    v = await view();
    expect(v.entries.at(-1)).toMatchObject({ state: 'held', reasonMsg: { code: 'chat.leadWaiting' } });
    expect(prompts).toHaveLength(1);
    // history on disk, 600
    const file = join(root, '.oma/chat/hc-master.jsonl');
    expect((await readFile(file, 'utf8')).split('\n').filter(Boolean)).toHaveLength(3);
  });

  it('/ ! # on any line → needConfirm + lines (nothing sent) until confirmCommand; empty / lone y → 400', async () => {
    await init();
    const r = await post({ text: 'please\n/compact' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ needConfirm: true, reasonMsg: { code: 'chat.confirmCommand' }, lines: [2] });
    expect(prompts).toEqual([]);
    expect((await post({ text: 'please\n/compact', confirmCommand: true })).statusCode).toBe(200);
    expect(prompts[0]!.startsWith('please\n/compact\n\n(SaturnLoft: ')).toBe(true);
    expect((await post({ text: '   ' })).statusCode).toBe(400);
    expect((await post({ text: 'y' })).json()).toMatchObject({ errorMsg: { code: 'chat.bareAnswer' } });
  });

  it('lead pane missing → chat off with the reason, goal still works (origin chat, linked Task)', async () => {
    await init();
    leadExists = false;
    const v = await view();
    expect(v).toMatchObject({ available: false, reason: { code: 'chat.noPane' } });
    expect((await post({ text: 'hello' })).json()).toMatchObject({ errorMsg: { code: 'chat.noPane' } });
    const g = await post({ text: 'Add a README section', mode: 'goal' });
    expect(g.statusCode).toBe(200);
    const body = g.json() as { entry: { taskIds: string[]; mode: string }; tasks: { id: string; origin?: string }[] };
    expect(body.entry.mode).toBe('goal');
    expect(body.tasks.length).toBeGreaterThan(0);
    expect(body.tasks.every((t) => t.origin === 'chat')).toBe(true);
    expect(body.entry.taskIds).toEqual(body.tasks.map((t) => t.id));
  });

  it('NS1a: a chat turn whose lead wrote a proposal becomes a card in the feed; [make the goal] plans it (origin chat)', async () => {
    await init();
    expect((await post({ text: 'could you add coupons to checkout?' })).statusCode).toBe(200);
    const note = prompts[0]!;
    const path = /write (\S+-proposal\.json) as JSON/.exec(note)?.[1];
    expect(path).toBeTruthy();
    await writeFile(path!, JSON.stringify({ goal: 'Add a coupon field to checkout', criteria: ['the total drops with a valid coupon'], roles: ['dev'] }));
    leadStatus = 'working';
    await chatTick();
    leadStatus = 'idle';
    screen = `> ${note}\nSure — I wrote a proposal.\n`;
    await chatTick();
    const feed = (await app!.inject(`/api/offices/${OFFICE}/master/feed`)).json() as { events: { id: string; kind: string; data?: { proposalId?: string; state?: string } }[] };
    const card = feed.events.find((e) => e.kind === 'chat.proposal');
    expect(card?.data).toMatchObject({ proposalId: 'hc-master:1', state: 'open' });
    const acc = await app!.inject({ method: 'POST', url: `/api/offices/${OFFICE}/master/proposals/hc-master:1/accept`, headers: H, payload: {} });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({ kind: 'chat.proposal', data: { state: 'accepted' } });
    const tasks = (await app!.inject(`/api/offices/${OFFICE}/tasks`)).json() as { tasks: { origin?: string }[] };
    expect(tasks.tasks.some((t) => t.origin === 'chat')).toBe(true);
    // the reply itself is in the chat history, without the note
    const v = await view();
    expect(v.entries.map((e) => e.text)).toEqual(['could you add coupons to checkout?', 'Sure — I wrote a proposal.']);
  });

  it('headless lead → chat off, only [send as goal]', async () => {
    await init(role('master', true, 'runner: headless\n'));
    expect(await view()).toMatchObject({ available: false, reason: { code: 'chat.headless' } });
  });
});
