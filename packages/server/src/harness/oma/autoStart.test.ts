import { describe, expect, it } from 'vitest';
import { resultFormatText, type RoleDef } from '@oma/shared';
import { presetRoles } from '@oma/harness-core';
import { HerdrCallError, renderInstruction, type HerdrExec } from '@oma/harness-runtime';
import { AutoStarter, handshakeText, placesFor, type AutoStartRuntimeView } from './autoStart.ts';
import { PaneStarter } from './paneStart.ts';

const ROOT = '/work/app';
const roles = () => presetRoles({ user: 'ko', worker: 'en' }); // master(lead) · dev · git

/** 상태가 있는 가짜 herdr: argv를 기록하고 탭·pane·에이전트를 흉내 낸다 (실제 herdr는 부르지 않는다) */
function fakeHerdr(o: { trust?: string[]; live?: string[]; hang?: string[]; fail?: string[]; down?: { on: boolean } } = {}) {
  const calls: string[][] = [];
  /** `agent read` 화면 (없으면 입력 대기 화면) */
  const screens = new Map<string, string>();
  const tabs: { tab_id: string; label: string; workspace_id: string }[] = [];
  const panes: { pane_id: string; tab_id: string }[] = [];
  const agents = new Map<string, { pane_id: string; status: string }>((o.live ?? []).map((n, i) => [n, { pane_id: `w1:p${90 + i}`, status: 'idle' }]));
  let n = 20;
  const exec: HerdrExec = async (args, _ms, signal) => {
    calls.push(args);
    const [a, b] = args;
    if (o.down?.on) throw new HerdrCallError('{"error":{"code":"server_not_running","message":"no herdr server is running"}}', 'server_not_running');
    if (a === 'pane' && b === 'close') return '{"result":{}}';
    if (a === 'tab' && b === 'list') return JSON.stringify({ result: { tabs } });
    if (a === 'pane' && b === 'list') return JSON.stringify({ result: { panes } });
    if (a === 'tab' && b === 'create') {
      tabs.push({ tab_id: 'w1:t9', label: args[3]!, workspace_id: 'w1' });
      const id = `w1:p${n++}`;
      panes.push({ pane_id: id, tab_id: 'w1:t9' });
      return JSON.stringify({ result: { tab: { tab_id: 'w1:t9' }, root_pane: { pane_id: id } } });
    }
    if (a === 'pane' && b === 'split') {
      const id = `w1:p${n++}`;
      panes.push({ pane_id: id, tab_id: 'w1:t9' });
      return JSON.stringify({ result: { pane: { pane_id: id } } });
    }
    if (a === 'agent' && b === 'list') return JSON.stringify({ result: { agents: [...agents].map(([name, x]) => ({ name, pane_id: x.pane_id, agent: 'claude', agent_status: x.status })) } });
    if (a === 'agent' && b === 'get') {
      const x = agents.get(args[2]!);
      if (x) return JSON.stringify({ result: { agent: { name: args[2], pane_id: x.pane_id, agent_status: x.status } } });
      throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
    }
    if (a === 'agent' && b === 'start') {
      const name = args[2]!;
      const pane = args[args.indexOf('--pane') + 1]!;
      if (o.hang?.includes(name))
        return new Promise<string>((_, reject) => signal?.addEventListener('abort', () => reject(new HerdrCallError('cancelled', 'aborted'))));
      if (o.fail?.includes(name)) throw new HerdrCallError('{"error":{"code":"agent_start_failed","message":"failed to start claude: command exited with status 127"}}', 'agent_start_failed');
      if (o.trust?.includes(name)) {
        agents.set(name, { pane_id: pane, status: 'blocked' });
        throw new HerdrCallError('{"error":{"code":"agent_not_ready"}}', 'agent_not_ready');
      }
      agents.set(name, { pane_id: pane, status: 'idle' });
      return '{"result":{}}';
    }
    if (a === 'agent' && b === 'prompt') {
      if (agents.get(args[2]!)?.status === 'blocked') throw new HerdrCallError('{"error":{"code":"agent_blocked"}}', 'agent_blocked');
      return '{"result":{}}';
    }
    if (a === 'agent' && b === 'focus') return '{"result":{}}';
    if (a === 'agent' && b === 'read') return screens.get(args[2]!) ?? '╭──╮\n│ > │\n╰──╯\n  ? for shortcuts\n';
    throw new Error(`unexpected herdr ${args.join(' ')}`);
  };
  return { exec, calls, agents, screens };
}

function setup(over: { trust?: string[]; live?: string[]; hang?: string[]; fail?: string[]; down?: { on: boolean }; enabled?: boolean; view?: Partial<AutoStartRuntimeView>; maxPanes?: number; roles?: RoleDef[]; lang?: 'en' | 'ko' } = {}) {
  const h = fakeHerdr(over);
  let now = 1_000;
  const store = new Map<string, boolean>(over.enabled ? [[ROOT, true]] : []);
  const changes: string[] = [];
  const auto = new AutoStarter({
    exec: h.exec,
    starter: new PaneStarter({ exec: h.exec }),
    info: async () => ({ root: ROOT, prefix: 'app', roles: over.roles ?? roles() }),
    settings: { get: async (r) => store.get(r) === true, set: async (r, on) => void store.set(r, on) },
    runtime: () => ({ needed: ['master', 'dev', 'git'], budgetStop: false, limitedKinds: new Set(), ...over.view }),
    onChange: (id) => changes.push(id),
    pollMs: 0,
    settleMs: 5_000,
    retryMs: 0,
    now: () => now,
    ...(over.maxPanes ? { maxPanes: over.maxPanes } : {}),
    ...(over.lang ? { summaryLang: async () => over.lang! } : {}),
  });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  return { h, auto, store, changes, settle, tick: (ms: number) => (now += ms) };
}

const isKeys = (c: string[]) => c.includes('send-keys') || c.includes('send-text') || (c[0] === 'pane' && c[1] === 'run');

describe('auto-start plan', () => {
  it('places: new tab first (lead, left), then right column, then stacked below', () => {
    expect(placesFor(undefined, 3)).toEqual(['tab', 'right', 'below']);
    expect(placesFor(1, 2)).toEqual(['right', 'below']);
    expect(placesFor(3, 1)).toEqual(['below']);
  });
  it('lists every missing role (lead first) with kind, command and normal permission mode — runs nothing', async () => {
    const { h, auto } = setup();
    const plan = await auto.plan('o1');
    expect(plan).toMatchObject({ tab: { label: 'app', exists: false }, cwd: ROOT, deferred: [], maxPanes: 4, blockers: [] });
    if ('error' in plan) throw new Error('plan failed');
    expect(plan.items.map((i) => [i.agent, i.kind, i.place, i.permissionMode, i.orchestrator])).toEqual([
      ['app-master', 'claude', 'tab', 'default', true],
      ['app-dev', 'claude', 'right', 'default', false],
      ['app-git', 'claude', 'below', 'default', false],
    ]);
    for (const i of plan.items) {
      expect(i.command).toContain('--permission-mode default');
      expect(i.command).not.toMatch(/auto|bypass|dangerously/);
    }
    expect(h.calls.some((c) => c[1] === 'create' || c[1] === 'split' || c[1] === 'start' || c[1] === 'prompt')).toBe(false);
  });
  it('max panes per action; rate-limited kinds and live agents are left out; budget stop blocks', async () => {
    const capped = await setup({ maxPanes: 2 }).auto.plan('o1');
    expect(capped).toMatchObject({ items: [{ agent: 'app-master' }, { agent: 'app-dev' }], deferred: ['git'] });
    const live = await setup({ live: ['app-master'] }).auto.plan('o1');
    expect(live).toMatchObject({ items: [{ agent: 'app-dev' }, { agent: 'app-git' }] });
    const cx = roles().map((r) => (r.name === 'git' ? { ...r, kind: 'codex' as const } : r));
    expect(await setup({ roles: cx, view: { limitedKinds: new Set(['codex']) } }).auto.plan('o1')).toMatchObject({ deferred: ['git'] });
    const broke = setup({ view: { budgetStop: true } });
    expect(await broke.auto.plan('o1')).toMatchObject({ blockersMsg: [{ code: 'auto.budgetStop' }] });
    expect(await broke.auto.start('o1', {})).toMatchObject({ status: 409 });
    expect(broke.h.calls.some((c) => c[1] === 'start')).toBe(false);
  });
});

describe('auto-start run + handshake', () => {
  it('confirm (always) → tab + right column, handshake each agent, connected after it reads the message', async () => {
    const { h, auto, store, settle, tick, changes } = setup();
    const r = await auto.start('o1', { always: true });
    expect(r).toMatchObject({ herdr: true, enabled: true });
    expect(store.get(ROOT)).toBe(true);
    await settle();
    // 레이아웃: 탭 생성 → 오른쪽 → 아래
    expect(h.calls.filter((c) => c[1] === 'create' || c[1] === 'split').map((c) => (c[1] === 'create' ? 'create' : c[c.indexOf('--direction') + 1]))).toEqual(['create', 'right', 'down']);
    const starts = h.calls.filter((c) => c[0] === 'agent' && c[1] === 'start');
    expect(starts.map((c) => c[2])).toEqual(['app-master', 'app-dev', 'app-git']);
    for (const c of starts) expect(c.slice(c.indexOf('--') + 1)).toContain('default');
    for (const c of starts) expect(c.join(' ')).not.toMatch(/--permission-mode auto|bypass|dangerously/);
    const prompts = h.calls.filter((c) => c[1] === 'prompt');
    expect(prompts.map((c) => c[2])).toEqual(['app-master', 'app-dev', 'app-git']);
    expect(prompts[1]![3]).toBe(handshakeText({ agent: 'app-dev', role: roles()[1]!, root: ROOT }));
    expect(h.calls.some(isKeys)).toBe(false);

    const port = auto.port('o1', 'app');
    // 연결 전: 배정하지 않는다
    expect(port.pending('app-dev')).toMatchObject({ attention: 'no-agent-for-role', reason: { code: 'auto.handshake' } });
    // 메시지를 읽고(working) 다시 쉬면 연결됨
    h.agents.get('app-dev')!.status = 'working';
    await auto.poll();
    h.agents.get('app-dev')!.status = 'idle';
    await auto.poll();
    expect(port.pending('app-dev')).toBeUndefined();
    // working을 못 봤어도 settleMs가 지나 idle이면 연결됨
    expect(port.pending('app-git')).toBeDefined();
    tick(6_000);
    await auto.poll();
    expect(port.pending('app-git')).toBeUndefined();
    const st = await auto.status('o1');
    expect('agents' in st && st.agents.map((a) => [a.agent, a.state])).toEqual([
      ['app-master', 'connected'],
      ['app-dev', 'connected'],
      ['app-git', 'connected'],
    ]);
    expect(changes.length).toBeGreaterThan(0);
  });

  it('trust prompt → waits for the user (never sends keys), handshakes once the pane is ready', async () => {
    const { h, auto, settle } = setup({ trust: ['app-dev'] });
    await auto.start('o1', {});
    await settle();
    const port = auto.port('o1', 'app');
    expect(port.pending('app-dev')).toEqual({ attention: 'agent-blocked', reason: { code: 'auto.trustWait', params: { agent: 'app-dev' } } });
    expect(h.calls.filter((c) => c[1] === 'prompt').map((c) => c[2])).toEqual(['app-master', 'app-git']);
    await auto.poll(); // 아직 신뢰 화면
    expect(h.calls.filter((c) => c[1] === 'prompt' && c[2] === 'app-dev')).toHaveLength(0);
    h.agents.get('app-dev')!.status = 'idle'; // 사용자가 승인
    await auto.poll();
    expect(h.calls.filter((c) => c[1] === 'prompt' && c[2] === 'app-dev')).toHaveLength(1);
    expect(port.pending('app-dev')).toMatchObject({ reason: { code: 'auto.handshake' } });
    expect(h.calls.some(isKeys)).toBe(false);
  });

  it('a trust-pending agent whose pane was closed is forgotten after the grace period (qa-10 P2-7)', async () => {
    const { h, auto, settle, tick } = setup({ trust: ['app-dev'] });
    await auto.start('o1', {});
    await settle();
    const port = auto.port('o1', 'app');
    expect(port.pending('app-dev')).toMatchObject({ attention: 'agent-blocked' });
    h.agents.delete('app-dev'); // user closed the pane
    await auto.poll();
    expect(port.pending('app-dev')).toMatchObject({ attention: 'agent-blocked' }); // herdr list may lag: not yet
    tick(2_000);
    await auto.poll();
    expect(port.pending('app-dev')).toBeDefined();
    tick(4_000);
    await auto.poll();
    expect(port.pending('app-dev')).toBeUndefined();
    const st = await auto.status('o1');
    expect('agents' in st && st.agents.map((a) => a.agent)).not.toContain('app-dev');
    expect(st).toMatchObject({ needed: ['dev'] }); // back to "no agent for role" → the bar offers Start again
    expect(h.calls.some(isKeys)).toBe(false);
  });

  it('a pane that briefly drops out of the list is kept', async () => {
    const { h, auto, settle, tick } = setup({ trust: ['app-dev'] });
    await auto.start('o1', {});
    await settle();
    const saved = h.agents.get('app-dev')!;
    h.agents.delete('app-dev');
    await auto.poll();
    h.agents.set('app-dev', saved);
    tick(3_000);
    await auto.poll();
    h.agents.delete('app-dev');
    tick(3_000);
    await auto.poll(); // missing again, but the clock restarted
    expect(auto.port('o1', 'app').pending('app-dev')).toMatchObject({ attention: 'agent-blocked' });
  });

  it('codex never gets the handshake on its own — only after the user clicks "Agent is ready" (sec-10 S10-2)', async () => {
    const cx = roles().map((r) => (r.name === 'dev' ? { ...r, kind: 'codex' as const } : r));
    const { h, auto, settle } = setup({ roles: cx });
    await auto.start('o1', {});
    await settle();
    const port = auto.port('o1', 'app');
    // herdr가 idle로 보고해도 (신뢰 화면을 idle로 잘못 볼 수 있다) 보내지 않는다
    expect(h.agents.get('app-dev')!.status).toBe('idle');
    expect(port.pending('app-dev')).toEqual({ attention: 'agent-blocked', reason: { code: 'auto.confirmWait', params: { agent: 'app-dev' } } });
    for (let i = 0; i < 3; i++) await auto.poll();
    expect(h.calls.filter((c) => c[1] === 'prompt').map((c) => c[2])).toEqual(['app-master', 'app-git']);
    const st = await auto.status('o1');
    expect('agents' in st && st.agents.find((a) => a.agent === 'app-dev')).toMatchObject({ state: 'trust-pending', confirm: true });
    // 잘못된 대상 → 거절, 보내지 않음
    expect(await auto.ready('o1', { agent: 'other-dev' })).toMatchObject({ status: 400 });
    expect(await auto.ready('o1', { agent: 'app-git' })).toMatchObject({ status: 409, errorMsg: { code: 'auto.notWaiting' } });
    // 아직 신뢰 화면(blocked)에서 눌렀다 → 다시 클릭을 기다린다 (poll이 저절로 보내지 않는다)
    h.agents.get('app-dev')!.status = 'blocked';
    expect(await auto.ready('o1', { agent: 'app-dev' })).toMatchObject({ agents: expect.arrayContaining([expect.objectContaining({ agent: 'app-dev', state: 'trust-pending', confirm: true })]) });
    h.agents.get('app-dev')!.status = 'idle';
    await auto.poll();
    expect(h.calls.filter((c) => c[1] === 'prompt' && c[2] === 'app-dev')).toHaveLength(1); // the rejected (blocked) attempt only
    // 사용자가 승인하고 "에이전트 준비됨"
    const r = await auto.ready('o1', { agent: 'app-dev' });
    expect('agents' in r && r.agents.find((a) => a.agent === 'app-dev')).toMatchObject({ state: 'handshake' });
    expect('agents' in r && r.agents.find((a) => a.agent === 'app-dev')?.confirm).toBeUndefined();
    expect(h.calls.filter((c) => c[1] === 'prompt' && c[2] === 'app-dev')).toHaveLength(2);
    expect(await auto.ready('o1', { agent: 'app-dev' })).toMatchObject({ status: 409 });
    expect(h.calls.some(isKeys)).toBe(false);
  });

  it('qa-23 M1: a login / first-run / trust screen that herdr calls idle never gets keys; the handshake waits for the ready prompt', async () => {
    const { h, auto, settle, tick } = setup({ roles: roles().slice(0, 2) });
    const login = ' Claude Code can be used with your Claude subscription\n Select login method:\n ❯ 1. Claude account with subscription\n   2. Anthropic Console account\n';
    h.screens.set('app-master', login);
    h.screens.set('app-dev', ' Browser didn\'t open? Use the url below to sign in\nhttps://claude.com/cai/oauth/authorize?code=true\n Paste code here if prompted >');
    await auto.start('o1', {});
    await settle();
    for (let i = 0; i < 3; i++) await auto.poll();
    expect(h.calls.filter((c) => c[1] === 'prompt')).toEqual([]); // herdr says idle, the screen says login
    const st = await auto.status('o1');
    if (!('agents' in st)) throw new Error('status failed');
    expect(st.agents.map((a) => [a.agent, a.state, a.need, a.messageMsg?.code])).toEqual([
      ['app-master', 'trust-pending', 'login', 'auto.needsTerminal'],
      ['app-dev', 'trust-pending', 'login', 'auto.needsTerminal'],
    ]);
    expect(auto.port('o1', 'app').pending('app-dev')).toMatchObject({ attention: 'agent-blocked' });
    // a click doesn't override the screen
    // (not a confirm row → 409 notWaiting; the screen check is what keeps it safe)
    expect(await auto.ready('o1', { agent: 'app-master' })).toMatchObject({ status: 409 });
    // the user logs in: the old menu is still in the scrollback, the ready prompt comes after it → send
    h.screens.set('app-master', `${login}\n✻ Welcome to Claude Code!\n  /help for help\n╭──╮\n│ > │\n╰──╯\n  ? for shortcuts`);
    await auto.poll();
    expect(h.calls.filter((c) => c[1] === 'prompt').map((c) => c[2])).toEqual(['app-master']);
    // an unknown screen (still drawing): no keys for readyWaitMs, then the user must click "Agent is ready"
    h.screens.set('app-dev', 'loading…');
    await auto.poll();
    expect(auto.port('o1', 'app').pending('app-dev')).toMatchObject({ reason: { code: 'auto.checkingScreen' } });
    tick(25_000);
    await auto.poll();
    expect(auto.port('o1', 'app').pending('app-dev')).toMatchObject({ reason: { code: 'auto.confirmWait' } });
    expect(h.calls.filter((c) => c[1] === 'prompt' && c[2] === 'app-dev')).toEqual([]);
    // clicked while a trust prompt is on screen → refused, nothing typed
    h.screens.set('app-dev', ' Do you trust the files in this folder?\n ❯ 1. Yes, proceed\n   2. No, exit');
    expect(await auto.ready('o1', { agent: 'app-dev' })).toMatchObject({ status: 409, errorMsg: { code: 'auto.stillNeedsUser' } });
    expect(h.calls.filter((c) => c[1] === 'prompt' && c[2] === 'app-dev')).toEqual([]);
    expect(h.calls.some(isKeys)).toBe(false);
  });

  it('qa-23 N4: only the roles queued tasks need are planned (a single dev task does not start the whole team)', async () => {
    const one = setup({ view: { needed: ['dev'] } });
    expect(await one.auto.plan('o1')).toMatchObject({ items: [{ agent: 'app-dev' }], deferred: [] });
    // nothing queued (manual "Start team agents") → every missing role
    expect(await setup({ view: { needed: [] } }).auto.plan('o1')).toMatchObject({ items: [{ agent: 'app-master' }, { agent: 'app-dev' }, { agent: 'app-git' }] });
  });

  it('qa-23 N1/N2: a failed role stays as a failed row with a plain reason; Retry starts only that role', async () => {
    const { h, auto, settle } = setup({ fail: ['app-git'] });
    await auto.start('o1', {});
    await settle();
    const st = await auto.status('o1');
    if (!('agents' in st)) throw new Error('status failed');
    const git = st.agents.find((a) => a.agent === 'app-git')!;
    expect(git).toMatchObject({ state: 'failed', messageMsg: { code: 'auto.failed', params: { error: { code: 'pane.startFailed', params: { error: { code: 'herdr.toolMissing' } } } } } });
    expect(h.calls.filter((c) => c[0] === 'pane' && c[1] === 'close')).toHaveLength(1); // its empty pane was closed
    h.agents.delete('app-git');
    const again = await auto.start('o1', { roles: ['git'] });
    expect(again).toMatchObject({ starting: true });
    await settle();
    expect(h.calls.filter((c) => c[1] === 'start').map((c) => c[2])).toEqual(['app-master', 'app-dev', 'app-git', 'app-git']);
  });

  it('qa-23 N3: a hung agent start can be cancelled; the rest are not started and the project is free again', async () => {
    const { h, auto, settle } = setup({ hang: ['app-master'] });
    await auto.start('o1', {});
    await settle();
    expect(await auto.status('o1')).toMatchObject({ starting: true });
    expect(await auto.start('o1', {})).toMatchObject({ status: 409, errorMsg: { code: 'auto.busy' } });
    expect(await auto.cancel('o1')).toMatchObject({ agents: expect.any(Array) });
    await settle();
    const st = await auto.status('o1');
    if (!('agents' in st)) throw new Error('status failed');
    expect(st.starting).toBeUndefined();
    expect(st.agents.map((a) => [a.agent, a.state])).toEqual([
      ['app-master', 'failed'],
      ['app-dev', 'failed'],
      ['app-git', 'failed'],
    ]);
    expect(h.calls.filter((c) => c[1] === 'start').map((c) => c[2])).toEqual(['app-master']);
    expect(await auto.cancel('o1')).toMatchObject({ status: 409 });
  });

  it('qa-23 M2: herdr stopped → status says so (no "Start" offer, no stale "connected"), start/plan answer in plain words', async () => {
    const down = { on: true };
    const { auto } = setup({ down });
    expect(await auto.status('o1')).toMatchObject({ herdr: true, herdrDown: 'not-running', needed: [] });
    const plan = await auto.plan('o1');
    expect(plan).toMatchObject({ status: 502, errorMsg: { code: 'role.herdrReadFailed', params: { error: { code: 'herdr.notRunning' } } } });
    expect('error' in plan && plan.error).not.toContain('{');
  });

  it('codex started by hand from the roles tab (adopt) also waits for the click; claude adopt keeps the auto handshake', async () => {
    const { h, auto, settle } = setup();
    const cx = { ...roles()[1]!, kind: 'codex' as const };
    auto.adopt('o1', 'app', cx, ROOT, { agent: 'app-dev', paneId: 'w1:p5', state: 'ready', message: '' });
    auto.adopt('o1', 'app', roles()[2]!, ROOT, { agent: 'app-git', paneId: 'w1:p6', state: 'ready', message: '' });
    await settle();
    expect(h.calls.filter((c) => c[1] === 'prompt').map((c) => c[2])).toEqual(['app-git']);
    expect(auto.port('o1', 'app').pending('app-dev')).toMatchObject({ reason: { code: 'auto.confirmWait' } });
  });

  it('runtime port: off → nothing starts; consented office → missing role starts the team automatically', async () => {
    const off = setup();
    expect(off.auto.port('o1', 'app').missing(roles()[1]!)).toBeUndefined();
    await off.settle();
    expect(off.h.calls.some((c) => c[1] === 'create' || c[1] === 'start')).toBe(false);

    const on = setup({ enabled: true });
    expect(on.auto.port('o1', 'app').missing(roles()[1]!)).toBeUndefined();
    await on.settle();
    expect(on.h.calls.filter((c) => c[1] === 'start').map((c) => c[2])).toEqual(['app-master', 'app-dev', 'app-git']);
    expect(on.auto.port('o1', 'app').missing(roles()[1]!)).toMatchObject({ reason: { code: 'auto.handshake' } });
  });

  it('second confirm while starting → 409; nothing missing → 409', async () => {
    const { auto, settle } = setup();
    const first = auto.start('o1', {});
    expect(await auto.start('o1', {})).toMatchObject({ status: 409 });
    await first;
    await settle();
    expect(await auto.start('o1', {})).toMatchObject({ status: 409, errorMsg: { code: 'auto.nothing' } });
  });
});

describe('handshake text + focus', () => {
  it('built from the role file: who, role file path, tasks dir, two-layer result, done line — no role body', () => {
    const dev = { ...roles()[1]!, body: 'internal notes sk-ant-secret-123' };
    const t = handshakeText({ agent: 'app-dev', role: dev, root: ROOT });
    expect(t).toContain('app-dev');
    expect(t).toContain(`${ROOT}/.oma/roles/dev.md`);
    expect(t).toContain('.oma/tasks/app-dev--<N>-result.md');
    expect(t).toContain('.oma/tasks/app-dev--<N>-detail.md');
    // 지시 파일(renderInstruction)과 같은 형식 문단 (D45)
    expect(t).toContain(resultFormatText('.oma/tasks/app-dev--<N>-result.md', 'dev'));
    const inst = renderInstruction({ task: { id: 't', title: 'T', deps: [], status: 'queued' }, role: dev, agentName: 'app-dev', workdir: ROOT, resultPath: '.oma/tasks/app-dev--4-result.md' });
    expect(inst).toContain(resultFormatText('.oma/tasks/app-dev--4-result.md', 'dev'));
    expect(t).toContain('"dev done"');
    expect(t).toContain("SaturnLoft's harness");
    expect(t).not.toContain('sk-ant');
    expect(t).not.toMatch(/\n/);
  });
  it('summary language: KO app → summary values in Korean, keys and done line unchanged (dev-70)', () => {
    const dev = roles()[1]!;
    const en = handshakeText({ agent: 'app-dev', role: dev, root: ROOT });
    expect(en).toBe(handshakeText({ agent: 'app-dev', role: dev, root: ROOT, lang: 'en' }));
    expect(en).toContain('Write the summary values in English');
    const ko = handshakeText({ agent: 'app-dev', role: dev, root: ROOT, lang: 'ko' });
    expect(ko).toContain(resultFormatText('.oma/tasks/app-dev--<N>-result.md', 'dev', 'ko'));
    expect(ko).toContain('Write the summary values in Korean');
    expect(ko).toContain('status: changed: verify: risks: needs-decision: blocking: detail:');
    expect(ko).toContain('"dev done"');
    expect(ko).not.toMatch(/\n/);
  });
  it('the handshake uses the app language at send time', async () => {
    const { h, auto, settle } = setup({ lang: 'ko' });
    await auto.start('o1', { always: true });
    await settle();
    const prompts = h.calls.filter((c) => c[1] === 'prompt');
    expect(prompts[1]![3]).toBe(handshakeText({ agent: 'app-dev', role: roles()[1]!, root: ROOT, lang: 'ko' }));
  });
  it('focus only this office agents; herdr agent focus, no keys', async () => {
    const { h, auto } = setup();
    expect(await auto.focus('o1', { agent: 'other-dev' })).toMatchObject({ status: 400 });
    expect(await auto.focus('o1', { agent: 'app-dev; rm -rf /' })).toMatchObject({ status: 400 });
    expect(h.calls).toHaveLength(0);
    expect(await auto.focus('o1', { agent: 'app-dev' })).toEqual({ ok: true });
    expect(h.calls).toEqual([['agent', 'focus', 'app-dev']]);
  });
  it('setting toggles per repo root', async () => {
    const { auto, store } = setup();
    expect(await auto.setEnabled('o1', { enabled: 'yes' })).toMatchObject({ status: 400 });
    expect(await auto.setEnabled('o1', { enabled: true })).toMatchObject({ enabled: true });
    expect(store.get(ROOT)).toBe(true);
    expect(await auto.setEnabled('o1', { enabled: false })).toMatchObject({ enabled: false });
  });
});

describe('D78 reconnect without asking (dev-79)', () => {
  const git = { git: async (a: string[]) => (a[0] === 'rev-list' ? 'c0ffee\n' : a[0] === 'rev-parse' ? '/work/app/.git\n' : '') } as unknown as import('../../git/exec.ts').GitRunner;
  async function withTeam(o: { trust?: string[]; roles?: RoleDef[]; held?: string[] } = {}) {
    const { TeamTrust } = await import('./teamTrust.ts');
    const h = fakeHerdr(o);
    const records = new Map<string, import('@oma/shared').TeamRecord | true>();
    const team = new TeamTrust({ store: { get: async (r) => records.get(r), set: async (r, rec) => void (rec ? records.set(r, rec) : records.delete(r)) }, runner: git });
    let rs = o.roles ?? roles();
    const reconnected: string[] = [];
    const auto = new AutoStarter({
      exec: h.exec,
      starter: new PaneStarter({ exec: h.exec }),
      info: async () => ({ root: ROOT, prefix: 'app', roles: rs }),
      settings: { get: async () => false, set: async () => undefined },
      team: { check: (i) => team.check(i), approve: (i) => team.approve(i), forget: (r) => team.forget(r) },
      onReconnect: (id) => reconnected.push(id),
      ...(o.held ? { roleHeld: async (_root: string, role: string) => o.held!.includes(role) } : {}),
      runtime: () => ({ needed: [], budgetStop: false, limitedKinds: new Set() }),
      pollMs: 0,
      settleMs: 5_000,
      retryMs: 60_000,
    });
    const settle = async () => {
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
    };
    return { h, auto, team, records, reconnected, settle, setRoles: (x: RoleDef[]) => (rs = x) };
  }

  it('no approval yet: a restart starts nothing (the consent dialog stays the way in)', async () => {
    const { h, auto, reconnected } = await withTeam();
    expect(await auto.reconnect('o1')).toBe(false);
    expect(h.calls.some((c) => c[1] === 'start')).toBe(false);
    expect(reconnected).toEqual([]);
    expect(await auto.status('o1')).toMatchObject({ enabled: false, team: { state: 'none' } });
  });

  it('approved team + restart → missing agents start by themselves, the web is told; no dialog', async () => {
    const { h, auto, team, reconnected, settle } = await withTeam();
    await team.approve({ root: ROOT, prefix: 'app', roles: roles() });
    expect(await auto.reconnect('o1')).toBe(true);
    await settle();
    expect(h.calls.filter((c) => c[0] === 'agent' && c[1] === 'start').map((c) => c[2])).toEqual(['app-master', 'app-dev', 'app-git']);
    expect(reconnected).toEqual(['o1']);
    expect(await auto.status('o1')).toMatchObject({ enabled: true, team: { state: 'ok' } });
  });

  it('the team got more power since → nothing starts; status lists only the change; [reconnect as it is] approves and starts', async () => {
    const { h, auto, team, settle, setRoles } = await withTeam();
    await team.approve({ root: ROOT, prefix: 'app', roles: roles() });
    setRoles(roles().map((r) => (r.name === 'dev' ? { ...r, permissions: { ...r.permissions, git: 'write' as const } } : r)));
    expect(await auto.reconnect('o1')).toBe(false);
    expect(h.calls.some((c) => c[1] === 'start')).toBe(false);
    expect(await auto.status('o1')).toMatchObject({ enabled: false, team: { state: 'changed', changes: [{ role: 'dev', field: 'git', from: 'none', to: 'write', weaker: true }] } });
    expect(await auto.approveTeam('o1')).toMatchObject({ team: { state: 'ok' } });
    await settle();
    expect(h.calls.filter((c) => c[0] === 'agent' && c[1] === 'start').length).toBe(3);
  });

  it('sec-33 S33-1: a role whose file changed outside the app (role-trust hold) is not started without the user', async () => {
    const { h, auto, team, settle } = await withTeam({ held: ['dev'] });
    await team.approve({ root: ROOT, prefix: 'app', roles: roles() });
    expect(await auto.reconnect('o1')).toBe(true);
    await settle();
    expect(h.calls.filter((c) => c[0] === 'agent' && c[1] === 'start').map((c) => c[2])).toEqual(['app-master', 'app-git']);
  });

  it('a reconnected pane at its folder-trust screen is never answered for the user', async () => {
    const { h, auto, team, settle } = await withTeam({ trust: ['app-dev'] });
    await team.approve({ root: ROOT, prefix: 'app', roles: roles() });
    h.screens.set('app-dev', 'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit\n');
    expect(await auto.reconnect('o1')).toBe(true);
    await settle();
    expect(h.calls.some((c) => c[1] === 'prompt' && c[2] === 'app-dev')).toBe(false);
    expect(h.calls.some(isKeys)).toBe(false);
    expect((await auto.status('o1')) as { agents: { agent: string; state: string }[] }).toMatchObject({ agents: expect.arrayContaining([expect.objectContaining({ agent: 'app-dev', state: 'trust-pending' })]) });
  });
});
