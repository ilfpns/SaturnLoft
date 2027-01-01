import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentState } from '@oma/shared';
import { EVENT_LIMIT, reduceMessage, useStore, type Data } from './store.ts';
import type { ServerMessage } from '@oma/shared';
import { backoffDelay, retryDelay } from './ws.ts';
import { durationKo, relTime } from './time.ts';
import { herdrLine } from './meta.ts';

const agent = (id: string, status: AgentState['status'] = 'idle'): AgentState => ({
  id,
  name: id,
  source: 'webhook',
  status,
  lastTs: 0,
  tokens: { in: 0, out: 0 },
  log: [],
});
const empty: Data = { agents: {}, tasks: [], events: [], firstSeen: [], repos: {}, runtimes: {}, gates: {}, conflicts: {}, projects: [], inbox: {} };
const apply = (d: Data, ...msgs: Parameters<typeof reduceMessage>[1][]) => msgs.reduce<Data>((s, m) => ({ ...s, ...reduceMessage(s, m) }), d);

describe('reduceMessage', () => {
  it('snapshot replaces agents and keeps the known order on reconnect', () => {
    let d = apply(empty, { type: 'snapshot', agents: [agent('a'), agent('b')], tasks: [] });
    expect(d.firstSeen).toEqual(['a', 'b']);
    d = apply(d, { type: 'snapshot', agents: [agent('c'), agent('b')], tasks: [] });
    expect(Object.keys(d.agents).sort()).toEqual(['b', 'c']);
    expect(d.firstSeen).toEqual(['b', 'c']);
  });

  it('agent updates one agent and appends new ones to firstSeen', () => {
    let d = apply(empty, { type: 'agent', agent: agent('a') }, { type: 'agent', agent: agent('b') });
    d = apply(d, { type: 'agent', agent: agent('a', 'tool') });
    expect(d.firstSeen).toEqual(['a', 'b']);
    expect(d.agents.a!.status).toBe('tool');
  });

  it(`keeps only the last ${EVENT_LIMIT} events`, () => {
    let d = empty;
    for (let i = 0; i < EVENT_LIMIT + 5; i++) {
      const e: AgentEvent = { agentId: 'a', source: 'webhook', kind: 'idle', ts: i };
      d = apply(d, { type: 'event', event: e });
    }
    expect(d.events).toHaveLength(EVENT_LIMIT);
    expect(d.events[0]!.ts).toBe(5);
  });

  it('agent-removed drops the agent and its order slot', () => {
    let d = apply(empty, { type: 'snapshot', agents: [agent('a'), agent('b')], tasks: [] });
    d = apply(d, { type: 'agent-removed', id: 'a' });
    expect(Object.keys(d.agents)).toEqual(['b']);
    expect(d.firstSeen).toEqual(['b']);
    expect(apply(d, { type: 'agent-removed', id: 'zzz' })).toEqual(d);
  });

  it('tasks replaces tasks', () => {
    const d = apply(empty, { type: 'tasks', tasks: [{ id: 't', title: 'T', deps: [], status: 'pending' }] });
    expect(d.tasks).toHaveLength(1);
  });
});

describe('retryDelay (app-7)', () => {
  it('backs off normally, and only slowly while the desktop app says its server is down', () => {
    expect([0, 1, 2].map((a) => retryDelay(a, false))).toEqual([1000, 2000, 4000]);
    expect([0, 1, 2].map((a) => retryDelay(a, true))).toEqual([10000, 10000, 10000]);
  });
});

describe('backoffDelay', () => {
  it('1s → 2s → 4s → 8s → capped at 10s', () => {
    expect([0, 1, 2, 3, 4, 10].map(backoffDelay)).toEqual([1000, 2000, 4000, 8000, 10000, 10000]);
  });
});

describe('relTime', () => {
  it('formats relative times', () => {
    expect(relTime(0, 2000)).toBe('방금');
    expect(relTime(0, 12_000)).toBe('12초 전');
    expect(relTime(0, 3 * 60_000)).toBe('3분 전');
    expect(relTime(0, 2 * 3600_000)).toBe('2시간 전');
    expect(relTime(0, 3 * 86400_000)).toBe('3일 전');
  });
});

describe('herdrLine', () => {
  it('formats herdr meta', () => {
    expect(herdrLine({ name: 'oma-dev', pane_id: 'wC:p2', workspace_id: 'wC' })).toBe('oma-dev · wC:p2');
    expect(herdrLine({ pane_id: 'wB:p1' })).toBe('wB:p1');
    expect(herdrLine(undefined)).toBeUndefined();
    expect(herdrLine({})).toBeUndefined();
  });
});

describe('durationKo', () => {
  it('formats elapsed time in Korean', () => {
    expect([45_000, 12 * 60_000, 83 * 60_000, 120 * 60_000, 3 * 86400_000].map(durationKo)).toEqual(['45초', '12분', '1시간 23분', '2시간', '3일']);
  });
});

describe('reduceMessage: office harness tasks', () => {
  const ext = { id: 'e1', title: 'external', deps: [], status: 'pending' as const };
  const t1 = { id: 't1', title: 'one', deps: [], status: 'queued' as const, office: 'o-a' };
  it('task upserts per office; tasks replaces only external ones; runtime state', () => {
    let d = apply(empty, { type: 'snapshot', agents: [], tasks: [ext, t1], runtimes: [{ officeId: 'o-a', state: 'running', prefix: 'a', planner: 'noop' }] });
    expect(d.runtimes['o-a']!.state).toBe('running');
    d = apply(d, { type: 'task', officeId: 'o-a', task: { ...t1, status: 'running' } }, { type: 'task', officeId: 'o-b', task: { ...t1, office: 'o-b' } });
    expect(d.tasks.map((t) => `${t.office ?? '-'}:${t.id}:${t.status}`)).toEqual(['-:e1:pending', 'o-a:t1:running', 'o-b:t1:queued']);
    d = apply(d, { type: 'tasks', tasks: [] });
    expect(d.tasks.map((t) => t.office)).toEqual(['o-a', 'o-b']);
    d = apply(d, { type: 'harness-runtime', officeId: 'o-a', runtime: { officeId: 'o-a', state: 'paused', prefix: 'a', planner: 'noop' } });
    expect(d.runtimes['o-a']!.state).toBe('paused');
  });

  it('qa-2 B4: an older rev (late PATCH response) does not overwrite a newer WS update', () => {
    let d = apply(empty, { type: 'snapshot', agents: [], tasks: [] });
    // WS: queued(rev 5) → failed(rev 6), then the PATCH response (rev 5) lands last
    d = apply(d, { type: 'task', officeId: 'o-a', task: { ...t1, rev: 5 } }, { type: 'task', officeId: 'o-a', task: { ...t1, status: 'failed', attention: 'needs-human', rev: 6 } });
    d = apply(d, { type: 'task', officeId: 'o-a', task: { ...t1, rev: 5 } });
    expect(d.tasks[0]).toMatchObject({ status: 'failed', attention: 'needs-human', rev: 6 });
    // same rev or newer applies; tasks without rev (external/older server) always apply
    d = apply(d, { type: 'task', officeId: 'o-a', task: { ...t1, status: 'running', rev: 7 } });
    expect(d.tasks[0]!.status).toBe('running');
    d = apply(d, { type: 'task', officeId: 'o-a', task: { ...t1, status: 'done' } });
    expect(d.tasks[0]!.status).toBe('done');
  });
});

describe('unknown server messages (B1)', () => {
  it('reduceMessage ignores an unknown type instead of returning undefined', () => {
    const d = apply(empty, { type: 'snapshot', agents: [agent('a')], tasks: [] });
    const unknown = { type: 'from-the-future', x: 1 } as unknown as ServerMessage;
    expect(reduceMessage(d, unknown)).toEqual({});
  });

  it('store.apply keeps the state on unknown or malformed messages', () => {
    const { apply: applyMsg } = useStore.getState();
    applyMsg({ type: 'snapshot', agents: [agent('a')], tasks: [] });
    applyMsg({ type: 'from-the-future' } as unknown as ServerMessage);
    applyMsg(null as unknown as ServerMessage);
    applyMsg(42 as unknown as ServerMessage);
    const s = useStore.getState();
    expect(s.view).toBe('office');
    expect(Object.keys(s.agents)).toEqual(['a']);
    expect(s.loaded).toBe(true);
  });

  it('flags a new server version only when a later snapshot differs from the first one', () => {
    const { apply: applyMsg } = useStore.getState();
    useStore.setState({ serverVersion: null, newVersion: false });
    applyMsg({ type: 'snapshot', agents: [], tasks: [], version: '0.0.0+aaa1111' });
    applyMsg({ type: 'snapshot', agents: [], tasks: [], version: '0.0.0+aaa1111' });
    expect(useStore.getState().newVersion).toBe(false);
    applyMsg({ type: 'snapshot', agents: [], tasks: [] }); // 버전 없는 옛 서버는 판단하지 않음
    expect(useStore.getState().newVersion).toBe(false);
    applyMsg({ type: 'snapshot', agents: [], tasks: [], version: '0.0.0+bbb2222' });
    expect(useStore.getState()).toMatchObject({ newVersion: true, serverVersion: '0.0.0+aaa1111' });
  });

  it('synced turns on with the snapshot of a live connection and off on disconnect (qa-8 P1-1)', () => {
    const { apply: applyMsg, setConnected } = useStore.getState();
    setConnected(false);
    expect(useStore.getState().synced).toBe(false);
    setConnected(true);
    expect(useStore.getState().synced).toBe(false); // 스냅샷 전
    const seq = useStore.getState().snapshotSeq;
    applyMsg({ type: 'snapshot', agents: [], tasks: [] });
    expect(useStore.getState()).toMatchObject({ synced: true, snapshotSeq: seq + 1 });
    setConnected(false);
    expect(useStore.getState().synced).toBe(false);
  });
});
