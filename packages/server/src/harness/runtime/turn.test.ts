import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentState, HarnessConfig, RoleDef } from '@oma/shared';
import { Bus } from '../../bus.ts';
import { ClaudeCodeAdapter, parseClaudeLine, trackBackground } from '../../adapters/claudeCode.ts';
import type { LlmClient } from '../../adapters/apiKey.ts';
import { noopHarness } from '../index.ts';
import { HerdrCallError, HerdrDispatcher, type HerdrExec } from './dispatcher.ts';
import { HarnessRuntime } from './runtime.ts';
import { elapsedKo, midTurn, turnState, TURN_RECENT_MS } from './turn.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'claude-background.jsonl');
/** 픽스처 첫 줄(지시 prompt)보다 1초 앞 = 배정 시각 */
const T0 = Date.parse('2026-12-26T23:49:36.000Z');
const S = 1000;

const role = (name: string): RoleDef => ({
  name,
  kind: 'claude',
  orchestrator: false,
  permissions: { write: true, git: 'none', paths: [] },
  context: { clearAt: 50, keepForFollowUp: true },
  lang: 'en',
  extra: {},
  body: '',
});

const ev = (kind: AgentEvent['kind'], ts: number, meta: Record<string, unknown> = { transcript: '/t.jsonl' }): AgentEvent => ({ agentId: 'cc:s1', source: 'claude-code', kind, ts, meta });
const agent = (log: AgentEvent[], meta: Record<string, unknown> = {}): AgentState => ({ id: 'cc:s1', name: 'w', source: 'claude-code', status: 'idle', lastTs: 0, tokens: { in: 0, out: 0 }, log, meta });

describe('turnState', () => {
  it('reads the last transcript event and pending background work', () => {
    expect(turnState(undefined)).toEqual({ kind: 'unknown' });
    // herdr 이벤트(transcript 없음)만 있으면 모른다
    expect(turnState(agent([ev('idle', 5, { herdr: {} })]))).toEqual({ kind: 'unknown' });
    expect(turnState(agent([ev('tool', 1), ev('done', 2), ev('idle', 9, { herdr: {} })]))).toEqual({ kind: 'ended', at: 2 });
    expect(turnState(agent([ev('done', 1), ev('tool', 2)]))).toEqual({ kind: 'in-turn', at: 2 });
    expect(turnState(agent([ev('done', 2)], { background: ['b1'] }))).toEqual({ kind: 'background', at: 2, ids: ['b1'] });
    expect(turnState(agent([ev('done', 2)], { background: [] }))).toMatchObject({ kind: 'ended' });
    // 세션이 끝났으면 백그라운드 작업도 끝난 것
    expect(turnState(agent([ev('offline', 3)], { background: ['b1'] }))).toMatchObject({ kind: 'ended' });
  });

  it('midTurn only for a recent in-turn transcript', () => {
    const a = agent([ev('tool', 1_000)]);
    expect(midTurn(a, 1_000 + 5 * S)).toBe(true);
    expect(midTurn(a, 1_000 + TURN_RECENT_MS)).toBe(false);
    expect(midTurn(agent([ev('done', 1_000)]), 2_000)).toBe(false);
    expect(midTurn(agent([ev('done', 1_000)], { background: ['x'] }), 2_000)).toBe(false); // 백그라운드는 배정을 막지 않는다
  });

  it('elapsedKo: seconds under a minute', () => {
    expect(elapsedKo(40 * S)).toBe('40초');
    expect(elapsedKo(59_999)).toBe('59초');
    expect(elapsedKo(60 * S)).toBe('1분');
    expect(elapsedKo(185 * S)).toBe('3분');
  });
});

describe('claude transcript: background tasks', () => {
  it('tracks run_in_background starts and task-notification ends', async () => {
    const lines = (await readFile(FIXTURE, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    const pending = new Set<string>();
    const seen = lines.map((l) => (trackBackground(l, pending), [...pending]));
    expect(seen).toEqual([[], [], ['b3dt2a79o'], ['b3dt2a79o'], [], []]);
    expect(lines.map((l) => parseClaudeLine(l)?.kind)).toEqual(['thinking', 'tool', 'thinking', 'done', 'thinking', 'done']);
    // toolUseResult가 있는 보통 도구 결과(cat 출력)의 문구로는 시작으로 보지 않는다
    const cat = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'Command running in background with ID: zzz.' }] }, toolUseResult: { stdout: '' } };
    expect(trackBackground(cat, pending)).toBe(false);
    // toolUseResult가 없는 예전 형식은 본문으로
    expect(trackBackground({ ...cat, toolUseResult: undefined }, pending)).toBe(true);
    expect([...pending]).toEqual(['zzz']);
  });

  it('a user interruption ends the turn', () => {
    expect(parseClaudeLine({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })).toMatchObject({ kind: 'idle', detail: '사용자가 중단함' });
    expect(parseClaudeLine({ type: 'user', message: { content: '[Request interrupted by user for tool use]' } })).toMatchObject({ kind: 'idle' });
  });
});

/** 가짜 herdr: hdemo-worker 하나 (claude, 세션 s1 → agentId cc:s1) */
function fakeHerdr() {
  const state = { status: 'idle' as 'idle' | 'working' };
  const calls: string[][] = [];
  const info = () => ({ name: 'hdemo-worker', pane_id: 'p1', agent: 'claude', agent_status: state.status, agent_session: { value: 's1' }, cwd: '/repo' });
  const exec: HerdrExec = async (args) => {
    calls.push(args);
    const [, cmd, name] = args;
    if (cmd === 'list') return JSON.stringify({ result: { agents: [info()] } });
    if (name !== 'hdemo-worker') throw new HerdrCallError(JSON.stringify({ error: { code: 'agent_not_found', message: 'nope' } }), 'agent_not_found');
    if (cmd === 'get') return JSON.stringify({ result: { agent: info() } });
    if (cmd === 'prompt') {
      state.status = 'working';
      return '{}';
    }
    if (cmd === 'read') return 'screen';
    if (cmd === 'wait') return '{}';
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  return { state, calls, exec, prompts: () => calls.filter((c) => c[1] === 'prompt').map((c) => c[3]) };
}

describe('B1: idle while a background shell runs is not "no result"', () => {
  let root: string;
  let projects: string;
  let adapter: ClaudeCodeAdapter | undefined;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-turn-'));
    projects = await mkdtemp(join(tmpdir(), 'oma-turn-cc-'));
    await mkdir(join(root, '.oma', 'tasks'), { recursive: true });
    await mkdir(join(projects, '-repo'), { recursive: true });
  });
  afterEach(async () => {
    await adapter?.stop();
    adapter = undefined;
    await rm(root, { recursive: true, force: true });
    await rm(projects, { recursive: true, force: true });
  });

  it('keeps waiting (stall warning only) until the background task completes and the turn ends, then 60 s grace', async () => {
    let clock = T0;
    const bus = new Bus();
    const h = fakeHerdr();
    const cfg = { prefix: 'hdemo', stall: { workingSilentMin: 0.5, blockedMin: 3 } } as unknown as HarnessConfig;
    const rt = new HarnessRuntime({
      officeId: 'o',
      root,
      prefix: 'hdemo',
      roles: async () => [role('worker')],
      config: async () => cfg,
      dispatcher: new HerdrDispatcher({ prefix: 'hdemo', exec: h.exec }),
      planner: noopHarness,
      ctx: { bus, agents: () => bus.snapshot().agents, llm: {} as LlmClient },
      now: () => clock,
      tickMs: 0,
      watch: false,
      noResultMs: 60_000,
    });
    await rt.start();
    await rt.plan('Run sleep 80 then write the result');
    await rt.tick();
    expect(rt.tasks()[0]).toMatchObject({ status: 'running', assignee: 'cc:s1', instructionPath: '.oma/tasks/hdemo-worker--1.md' });

    // 담당 트랜스크립트: 백그라운드로 sleep을 띄우고 턴을 끝냄 (herdr는 idle)
    const lines = (await readFile(FIXTURE, 'utf8')).trim().split('\n');
    const file = join(projects, '-repo', 's1.jsonl');
    await writeFile(file, `${lines.slice(0, 4).join('\n')}\n`);
    adapter = new ClaudeCodeAdapter({ root: projects, usePolling: true, now: () => clock });
    await adapter.start((e) => bus.emit(e));
    await vi.waitFor(() => expect(bus.snapshot().agents.find((a) => a.id === 'cc:s1')?.meta?.background).toEqual(['b3dt2a79o']));
    h.state.status = 'idle';

    for (const at of [10, 40]) {
      clock = T0 + at * S;
      await rt.tick();
    }
    // 마지막 이벤트(end_turn, +5초)부터 35초 조용 → 멈춤 경고 (초 단위)
    expect(rt.tasks()[0]).toMatchObject({ status: 'running', attention: 'stalled', reason: 'hdemo-worker: 35초 동안 이벤트 없음 (idle, 백그라운드 작업 1개 대기)' });
    for (const at of [70, 80]) {
      clock = T0 + at * S;
      await rt.tick();
    }
    // 예전에는 여기서(idle 60초) 결과 없음 → 같은 담당에게 다시 prompt
    expect(rt.tasks()[0]).toMatchObject({ status: 'running', attempts: 1, reason: 'hdemo-worker: 1분 동안 이벤트 없음 (idle, 백그라운드 작업 1개 대기)' });
    expect(h.prompts()).toHaveLength(1);
    expect(h.calls.some((c) => c[1] === 'read')).toBe(false);

    // 완료 알림 → 담당이 턴을 끝냄 (+90초). 결과 파일은 쓰지 않음
    clock = T0 + 91 * S;
    await appendFile(file, `${lines.slice(4).join('\n')}\n`);
    await vi.waitFor(() => expect(bus.snapshot().agents.find((a) => a.id === 'cc:s1')?.meta?.background).toEqual([]));
    await rt.tick(); // 턴 끝 + idle → 멈춤 경고 지움, 결과 대기 시작
    expect(rt.tasks()[0]!.attention).toBeUndefined();
    clock = T0 + 150 * S;
    await rt.tick();
    expect(rt.tasks()[0]).toMatchObject({ status: 'running', attempts: 1 });
    clock = T0 + 152 * S; // 턴 끝(+90)·idle 확인(+91)에서 60초
    await rt.tick();
    expect(rt.tasks()[0]).toMatchObject({ status: 'running', attempts: 2, failedOn: ['hdemo-worker'], instructionPath: '.oma/tasks/hdemo-worker--2.md' });
    expect(h.prompts()).toHaveLength(2);
    await rt.stop();
  });

  it('never prompts an agent whose transcript is mid-turn even if herdr says idle', async () => {
    const clock = T0;
    const bus = new Bus();
    bus.emit({ ...ev('tool', T0 - 5 * S), detail: 'Bash' });
    const h = fakeHerdr();
    const rt = new HarnessRuntime({
      officeId: 'o',
      root,
      prefix: 'hdemo',
      roles: async () => [role('worker')],
      dispatcher: new HerdrDispatcher({ prefix: 'hdemo', exec: h.exec }),
      planner: noopHarness,
      ctx: { bus, agents: () => bus.snapshot().agents, llm: {} as LlmClient },
      now: () => clock,
      tickMs: 0,
      watch: false,
    });
    await rt.start();
    await rt.plan('x');
    await rt.tick();
    expect(rt.tasks()[0]).toMatchObject({ status: 'queued', attention: 'agent-busy' });
    expect(h.prompts()).toHaveLength(0);
    bus.emit(ev('done', T0 - S));
    await rt.tick();
    expect(rt.tasks()[0]).toMatchObject({ status: 'running' });
    await rt.stop();
  });
});
