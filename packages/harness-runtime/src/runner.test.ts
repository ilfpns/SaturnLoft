import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { msg, type RoleDef, type RunnerPref } from '@oma/shared';
import type { HarnessContext } from '@oma/harness-core';
import { HerdrCallError, HerdrDispatcher, type HerdrExec } from './dispatcher.ts';
import { noopHarness } from './noop.ts';
import { chooseRunner, HerdrRunner, pickRunner, UnavailableRunner, type Runner, type RunnerChoiceInput } from './runner.ts';
import { HarnessRuntime, type HarnessRuntimeOptions } from './runtime.ts';

const role = (name: string, over: Partial<RoleDef> = {}): RoleDef => ({
  name,
  kind: 'claude',
  orchestrator: false,
  permissions: { write: true, git: 'none', paths: [] },
  context: { clearAt: 50, keepForFollowUp: true },
  lang: 'en',
  extra: {},
  body: '',
  ...over,
});

/** 쓸 수 있는 가짜 러너 (선택만 본다) */
const ready = (id: 'headless' | 'mcp'): Runner => ({
  id,
  availability: () => ({ ok: true }),
  start: async () => ({ ok: true }),
  status: async () => undefined,
  cancel: async () => false,
});

describe('chooseRunner (D51 matrix)', () => {
  const avail = (mcp: boolean, herdr: boolean, headless: boolean): Omit<RunnerChoiceInput, 'role' | 'office'> => ({ mcp, herdr, headless });

  it('auto: connected MCP session > herdr > headless, else headless (unavailable)', () => {
    const cases: [[boolean, boolean, boolean], string][] = [
      [[true, true, true], 'mcp'],
      [[true, false, false], 'mcp'],
      [[false, true, true], 'herdr'],
      [[false, true, false], 'herdr'],
      [[false, false, true], 'headless'],
      [[false, false, false], 'headless!'],
    ];
    for (const [[m, h, hl], want] of cases) {
      const c = chooseRunner(avail(m, h, hl));
      expect(c.ok ? c.runner : `${c.runner}!`, JSON.stringify([m, h, hl])).toBe(want);
      expect(c.pref).toBe('auto');
    }
    expect(chooseRunner(avail(false, true, false))).toMatchObject({ ok: true, why: 'auto-herdr' });
    expect(chooseRunner(avail(true, true, true))).toMatchObject({ ok: true, why: 'auto-mcp' });
  });

  it('explicit runner wins over availability of others; unavailable stays unavailable', () => {
    for (const pref of ['herdr', 'headless', 'mcp'] as const) {
      expect(chooseRunner({ role: pref, ...avail(true, true, true) })).toEqual({ ok: true, runner: pref, pref, why: 'explicit' });
      expect(chooseRunner({ role: pref, ...avail(false, false, false) })).toEqual({ ok: false, runner: pref, pref });
    }
    // headless만 골랐는데 herdr만 있음 → herdr로 바꾸지 않는다
    expect(chooseRunner({ role: 'headless', ...avail(false, true, false) })).toEqual({ ok: false, runner: 'headless', pref: 'headless' });
  });

  it('role value > office default > auto', () => {
    expect(chooseRunner({ office: 'mcp', ...avail(true, true, true) })).toMatchObject({ runner: 'mcp', why: 'explicit' });
    expect(chooseRunner({ role: 'herdr', office: 'mcp', ...avail(true, true, true) })).toMatchObject({ runner: 'herdr', why: 'explicit' });
    expect(chooseRunner({ role: 'auto', office: 'mcp', ...avail(false, true, true) })).toMatchObject({ runner: 'herdr', why: 'auto-herdr' });
  });

  it('pickRunner reads availability from the office runners', () => {
    const herdr = new HerdrRunner({ dispatcher: new HerdrDispatcher({ prefix: 'p', exec: async () => '{}' }) });
    const stubs = { headless: new UnavailableRunner('headless'), mcp: new UnavailableRunner('mcp') };
    expect(pickRunner({ herdr, ...stubs }, role('dev'))).toMatchObject({ ok: true, runner: 'herdr' });
    expect(pickRunner(stubs, role('dev'))).toEqual({ ok: false, runner: 'headless', pref: 'auto' });
    expect(pickRunner({ herdr, ...stubs }, role('dev', { runner: 'headless' }))).toMatchObject({ ok: false, runner: 'headless' });
    expect(pickRunner({ herdr, headless: ready('headless'), mcp: ready('mcp') }, role('dev'))).toMatchObject({ ok: true, runner: 'mcp' });
    expect(pickRunner({ herdr, headless: ready('headless'), mcp: stubs.mcp }, role('dev'), 'headless')).toMatchObject({ ok: true, runner: 'headless' });
  });

  it('stub runners report "not available yet"', async () => {
    const r = new UnavailableRunner('headless');
    expect(r.availability()).toEqual({ ok: false, reason: msg('task.runnerUnavailable', { runner: 'headless' }) });
    expect(await r.start()).toMatchObject({ ok: false, blocked: false });
    expect(await r.status()).toBeUndefined();
    expect(await r.cancel()).toBe(false);
  });
});

/** 가짜 herdr: prompt를 기록한다 */
function fakeHerdr() {
  const agents = new Map<string, 'idle' | 'working'>();
  const calls: string[][] = [];
  const info = (name: string, status: string) => ({ name, pane_id: `p-${name}`, agent: 'claude', agent_status: status, agent_session: { value: `s-${name}` }, cwd: '/repo' });
  const exec: HerdrExec = async (args) => {
    calls.push(args);
    const [, cmd, name] = args;
    if (cmd === 'list') return JSON.stringify({ result: { agents: [...agents].map(([n, s]) => info(n, s)) } });
    const s = name ? agents.get(name) : undefined;
    if (!s) throw new HerdrCallError(JSON.stringify({ error: { code: 'agent_not_found' } }), 'agent_not_found');
    if (cmd === 'get') return JSON.stringify({ result: { agent: info(name!, s) } });
    if (cmd === 'prompt') {
      agents.set(name!, 'working');
      return '{}';
    }
    return '{}';
  };
  return { agents, calls, exec, prompts: () => calls.filter((c) => c[1] === 'prompt').map((c) => `${c[2]} ${c[3]}`) };
}

const ctx = (): HarnessContext => ({ bus: { on: () => () => {} }, agents: () => [], llm: {} });

describe('HarnessRuntime runners', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-runner-'));
    await mkdir(join(root, '.oma', 'tasks'), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const make = (over: Partial<HarnessRuntimeOptions> & { runner?: RunnerPref } = {}) => {
    const { runner, ...rest } = over;
    return new HarnessRuntime({
      officeId: 'o',
      root,
      prefix: 'rp',
      roles: async () => [role('worker', runner ? { runner } : {})],
      dispatcher: undefined,
      planner: noopHarness,
      ctx: ctx(),
      now: () => 1_000,
      tickMs: 0,
      watch: false,
      ...rest,
    });
  };

  it('HerdrRunner via runners = legacy dispatcher path (same prompt, same result handling)', async () => {
    const out: string[][] = [];
    for (const via of ['dispatcher', 'runner'] as const) {
      const h = fakeHerdr();
      h.agents.set('rp-worker', 'idle');
      const dispatcher = new HerdrDispatcher({ prefix: 'rp', exec: h.exec });
      const rt = make(via === 'dispatcher' ? { dispatcher } : { runners: { herdr: new HerdrRunner({ dispatcher }) } });
      await rt.start();
      await rt.plan('Create hello.txt');
      await rt.tick();
      const t = rt.tasks()[0]!;
      expect(t).toMatchObject({ status: 'running', runner: 'herdr', assigneeName: 'rp-worker', resultPath: '.oma/tasks/rp-worker--1-result.md' });
      await writeFile(join(root, t.resultPath!), '# Summary\nok\nworker done\n');
      expect(await rt.checkResult(t.resultPath!)).toBe(true);
      expect(rt.tasks()[0]).toMatchObject({ status: 'done', summary: '# Summary\nok' });
      expect(rt.runtimeState().herdrMissing).toBeUndefined();
      out.push(h.prompts());
      await rt.stop();
      await rm(join(root, '.oma'), { recursive: true, force: true });
      await mkdir(join(root, '.oma', 'tasks'), { recursive: true });
    }
    expect(out[0]).toEqual(['rp-worker Read and do .oma/tasks/rp-worker--1.md']);
    expect(out[1]).toEqual(out[0]);
  });

  it('qa-28 N1: the noop planner titles its one task with the goal\'s first line; the full text stays in goal', async () => {
    const rt = make();
    await rt.start();
    const chat = 'Add a greet() helper\n\nAcceptance criteria the user confirmed in chat:\n- npm test passes';
    await rt.plan(chat);
    expect(rt.tasks()[0]).toMatchObject({ title: 'Add a greet() helper', goal: chat, goalBatch: { goal: chat, title: 'Add a greet() helper' } });
    await rt.stop();
  });

  it('HerdrRunner keeps D49: missing role → auto-start note, pending agent → not dispatched', async () => {
    const h = fakeHerdr();
    const missing: string[] = [];
    let pending = true;
    const dispatcher = new HerdrDispatcher({ prefix: 'rp', exec: h.exec });
    const autoStart = {
      missing: (r: RoleDef) => (missing.push(r.name), { attention: 'no-agent-for-role' as const, reason: msg('auto.starting', { agent: `rp-${r.name}` }) }),
      pending: () => (pending ? { attention: 'no-agent-for-role' as const, reason: msg('auto.handshake', { agent: 'rp-worker' }) } : undefined),
    };
    const rt = make({ runners: { herdr: new HerdrRunner({ dispatcher, autoStart }) } });
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    expect(new Set(missing)).toEqual(new Set(['worker'])); // plan()도 tick을 돈다
    expect(rt.tasks()[0]).toMatchObject({ status: 'queued', attention: 'no-agent-for-role' });
    h.agents.set('rp-worker', 'idle'); // 떴지만 핸드셰이크 전
    await rt.tick();
    expect(h.prompts()).toEqual([]);
    pending = false;
    await rt.tick();
    expect(h.prompts()).toEqual(['rp-worker Read and do .oma/tasks/rp-worker--1.md']);
    await rt.stop();
  });

  it('explicit headless/mcp role → runner-unavailable even with herdr; auto without herdr → herdr-missing', async () => {
    for (const r of ['headless', 'mcp'] as const) {
      const h = fakeHerdr();
      h.agents.set('rp-worker', 'idle');
      const rt = make({ runner: r, dispatcher: new HerdrDispatcher({ prefix: 'rp', exec: h.exec }) });
      await rt.start();
      await rt.plan('g');
      await rt.tick();
      expect(rt.tasks()[0]).toMatchObject({ status: 'queued', attention: 'runner-unavailable', reasonMsg: { code: 'task.runnerUnavailable', params: { runner: r } } });
      expect(h.prompts()).toEqual([]);
      await rt.stop();
      await rm(join(root, '.oma', 'tasks', 'state.json'), { force: true });
    }
    for (const r of ['auto', 'herdr'] as const) {
      const rt = make({ runner: r });
      await rt.start();
      await rt.plan('g');
      await rt.tick();
      expect(rt.tasks().at(-1)).toMatchObject({ status: 'queued', attention: 'herdr-missing' });
      await rt.stop();
    }
  });

  it('role runner changed back to auto → the wait note clears and herdr takes it', async () => {
    const h = fakeHerdr();
    h.agents.set('rp-worker', 'idle');
    let pref: RunnerPref = 'headless';
    const rt = make({ dispatcher: new HerdrDispatcher({ prefix: 'rp', exec: h.exec }), roles: async () => [role('worker', { runner: pref })] });
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    expect(rt.tasks()[0]!.attention).toBe('runner-unavailable');
    pref = 'auto';
    await rt.tick();
    expect(rt.tasks()[0]).toMatchObject({ status: 'running', runner: 'herdr' });
    expect(rt.tasks()[0]!.attention).toBeUndefined();
    expect(await readFile(join(root, '.oma/tasks/rp-worker--1.md'), 'utf8')).toContain('rp-worker');
    await rt.stop();
  });
});
