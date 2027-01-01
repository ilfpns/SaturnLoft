import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentState, Task } from '@oma/shared';
import { Bus, LOG_LIMIT } from './bus.ts';

function ev(partial: Partial<AgentEvent> & Pick<AgentEvent, 'kind' | 'ts'>): AgentEvent {
  return { agentId: 'a1', source: 'webhook', ...partial };
}

function clockBus() {
  let t = 0;
  const bus = new Bus({ now: () => t });
  return { bus, set: (ms: number) => (t = ms) };
}

describe('Bus.emit', () => {
  it('creates an agent on first event, defaulting name to agentId', () => {
    const bus = new Bus();
    const agent = bus.emit(ev({ kind: 'thinking', ts: 10, detail: 'hmm' }))!;
    expect(agent).toMatchObject({ id: 'a1', name: 'a1', source: 'webhook', status: 'thinking', detail: 'hmm', lastTs: 10 });
    expect(bus.snapshot().agents).toHaveLength(1);
  });

  it('uses e.name and updates status on later events', () => {
    const bus = new Bus();
    bus.emit(ev({ kind: 'online', ts: 1, name: 'Alice' }));
    const agent = bus.emit(ev({ kind: 'tool', ts: 2, detail: 'Bash: ls' }))!;
    expect(agent.name).toBe('Alice');
    expect(agent.status).toBe('tool');
    expect(agent.detail).toBe('Bash: ls');
    expect(agent.lastTs).toBe(2);
  });

  it('accumulates tokens', () => {
    const bus = new Bus();
    bus.emit(ev({ kind: 'writing', ts: 1, tokens: { in: 10, out: 5 } }));
    bus.emit(ev({ kind: 'writing', ts: 2 }));
    const agent = bus.emit(ev({ kind: 'done', ts: 3, tokens: { in: 1, out: 2 } }))!;
    expect(agent.tokens).toEqual({ in: 11, out: 7 });
  });

  it(`keeps only the last ${LOG_LIMIT} events in log`, () => {
    const bus = new Bus();
    let agent: AgentState | undefined;
    for (let i = 0; i < LOG_LIMIT + 20; i++) agent = bus.emit(ev({ kind: 'thinking', ts: i }))!;
    expect(agent!.log).toHaveLength(LOG_LIMIT);
    expect(agent!.log[0]!.ts).toBe(20);
    expect(agent!.log.at(-1)!.ts).toBe(LOG_LIMIT + 19);
  });

  it('older events update tokens/log/name but not status/detail', () => {
    const bus = new Bus();
    bus.emit(ev({ kind: 'tool', ts: 100, detail: 'Bash: ls', tokens: { in: 1, out: 1 } }));
    const agent = bus.emit(ev({ kind: 'thinking', ts: 50, detail: 'old', name: 'Titled', tokens: { in: 2, out: 3 }, meta: { a: 1 } }))!;
    expect(agent).toMatchObject({ status: 'tool', detail: 'Bash: ls', lastTs: 100, name: 'Titled', meta: { a: 1 } });
    expect(agent.tokens).toEqual({ in: 3, out: 4 });
    // log는 ts 순서로 끼워 넣는다
    expect(agent.log.map((e) => e.ts)).toEqual([50, 100]);
    // 같은 ts는 반영한다
    expect(bus.emit(ev({ kind: 'writing', ts: 100 }))!.status).toBe('writing');
  });

  it('keeps log ordered by ts when trimming', () => {
    const bus = new Bus();
    let agent: AgentState | undefined;
    for (let i = 0; i < LOG_LIMIT; i++) agent = bus.emit(ev({ kind: 'thinking', ts: 1000 + i }))!;
    agent = bus.emit(ev({ kind: 'thinking', ts: 1 }))!; // 가장 오래돼서 바로 잘려 나간다
    expect(agent.log).toHaveLength(LOG_LIMIT);
    expect(agent.log[0]!.ts).toBe(1000);
    agent = bus.emit(ev({ kind: 'thinking', ts: 1010.5 }))!;
    const ts = agent.log.map((e) => e.ts);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
  });

  it("fires 'event' and 'agent'", () => {
    const bus = new Bus();
    const seen: string[] = [];
    bus.on('event', (e) => seen.push(`event:${e.kind}`));
    bus.on('agent', (a) => seen.push(`agent:${a.status}`));
    bus.emit(ev({ kind: 'idle', ts: 1 }));
    expect(seen).toEqual(['event:idle', 'agent:idle']);
  });
});

describe('Bus.sweep', () => {
  it('moves busy agents to idle after 90s of silence', () => {
    const { bus, set } = clockBus();
    for (const [id, kind] of [['t', 'thinking'], ['o', 'tool'], ['w', 'writing'], ['u', 'waiting-user']] as const) {
      bus.emit(ev({ agentId: id, kind, ts: 0 }));
    }
    const changed: string[] = [];
    bus.on('agent', (a) => changed.push(`${a.id}:${a.status}`));

    set(89_999);
    bus.sweep();
    expect(changed).toEqual([]);

    set(90_000);
    bus.sweep();
    expect(changed).toEqual(['t:idle', 'o:idle', 'w:idle']);
    const byId = Object.fromEntries(bus.snapshot().agents.map((a) => [a.id, a.status]));
    expect(byId).toEqual({ t: 'idle', o: 'idle', w: 'idle', u: 'waiting-user' });

    // 다시 돌려도 변화 없으면 발생하지 않는다
    bus.sweep();
    expect(changed).toHaveLength(3);
  });

  it('moves any agent to offline after 30 minutes of silence, once', () => {
    const { bus, set } = clockBus();
    bus.emit(ev({ agentId: 'u', kind: 'waiting-user', ts: 0 }));
    bus.emit(ev({ agentId: 't', kind: 'thinking', ts: 0 }));
    bus.emit(ev({ agentId: 'fresh', kind: 'idle', ts: 29 * 60_000 }));
    const changed: string[] = [];
    bus.on('agent', (a) => changed.push(`${a.id}:${a.status}`));

    set(30 * 60_000);
    bus.sweep();
    expect(changed).toEqual(['u:offline', 't:offline']);
    bus.sweep();
    expect(changed).toHaveLength(2);
  });

  it('dev2-56 (qa-38 A2): an agent a live source still lists (idle herdr pane) never goes offline or gets pruned; an unlisted one does', () => {
    let t = 0;
    const listed = new Set(['pane']);
    const bus = new Bus({ now: () => t, alive: () => listed });
    bus.emit(ev({ agentId: 'pane', kind: 'idle', ts: 0 }));
    bus.emit(ev({ agentId: 'gone', kind: 'idle', ts: 0 }));
    bus.emit(ev({ agentId: 'busy', kind: 'thinking', ts: 0 }));
    listed.add('busy');
    t = 3 * 60 * 60_000;
    bus.sweep();
    bus.sweep();
    const byId = Object.fromEntries(bus.snapshot().agents.map((a) => [a.id, a.status]));
    expect(byId).toEqual({ pane: 'idle', gone: 'offline', busy: 'idle' }); // a quiet busy pane still settles to idle
    // herdr stops listing it → the usual path
    listed.delete('pane');
    t += 31 * 60_000;
    bus.sweep();
    expect(bus.snapshot().agents.find((a) => a.id === 'pane')!.status).toBe('offline');
  });

  it('a new event revives an offline agent', () => {
    const { bus, set } = clockBus();
    bus.emit(ev({ kind: 'thinking', ts: 0 }));
    set(31 * 60_000);
    bus.sweep();
    expect(bus.snapshot().agents[0]!.status).toBe('offline');
    bus.emit(ev({ kind: 'tool', ts: 31 * 60_000 }));
    bus.sweep();
    expect(bus.snapshot().agents[0]!.status).toBe('tool');
  });
});

describe('Bus modes / displayName / statusSince / remove', () => {
  it("'meta' updates name/meta only, and is applied later if the agent does not exist yet", () => {
    const bus = new Bus();
    const seen: string[] = [];
    bus.on('event', (e) => seen.push(e.kind));
    expect(bus.emit(ev({ agentId: 'x', kind: 'idle', ts: 1, mode: 'meta', meta: { displayName: 'pinned' } }))).toBeUndefined();
    expect(bus.snapshot().agents).toEqual([]);
    const a = bus.emit(ev({ agentId: 'x', kind: 'tool', ts: 2, name: 'transcript title' }))!;
    expect(a).toMatchObject({ name: 'pinned', status: 'tool' });
    bus.emit(ev({ agentId: 'x', kind: 'idle', ts: 3, mode: 'meta', meta: { extra: 1 } }));
    expect(bus.snapshot().agents[0]).toMatchObject({ status: 'tool', lastTs: 2, meta: { displayName: 'pinned', extra: 1 } });
    expect(bus.snapshot().agents[0]!.log).toHaveLength(1);
    expect(seen).toEqual(['tool']);
  });

  it("'weak' and 'meta' events never enter the log or the event stream", () => {
    const bus = new Bus();
    const seen: string[] = [];
    bus.on('event', (e) => seen.push(`${e.kind}:${e.mode ?? 'normal'}`));
    bus.emit(ev({ kind: 'idle', ts: 1, mode: 'weak' })); // 만든다
    bus.emit(ev({ kind: 'tool', ts: 2 }));
    bus.emit(ev({ kind: 'thinking', ts: 3, mode: 'weak' }));
    bus.emit(ev({ kind: 'idle', ts: 4, mode: 'meta', meta: { x: 1 } }));
    const a = bus.snapshot().agents[0]!;
    expect(a.log.map((e) => e.kind)).toEqual(['tool']);
    expect(seen).toEqual(['tool:normal']);
    expect(a).toMatchObject({ status: 'tool', lastTs: 3, meta: { x: 1 } });
  });

  it("'weak' creates or sets status, but never overrides thinking/tool/writing", () => {
    const bus = new Bus();
    expect(bus.emit(ev({ kind: 'thinking', ts: 1, mode: 'weak' }))!.status).toBe('thinking');
    bus.emit(ev({ kind: 'tool', ts: 2, detail: 'Bash' }));
    expect(bus.emit(ev({ kind: 'thinking', ts: 3, mode: 'weak' }))).toMatchObject({ status: 'tool', detail: 'Bash', lastTs: 3 });
    bus.emit(ev({ kind: 'waiting-user', ts: 4 }));
    expect(bus.emit(ev({ kind: 'thinking', ts: 5, mode: 'weak' }))!.status).toBe('thinking');
  });

  it('statusSince moves only when the status changes', () => {
    let t = 0;
    const bus = new Bus({ now: () => t });
    bus.emit(ev({ kind: 'tool', ts: 10 }));
    bus.emit(ev({ kind: 'tool', ts: 20 }));
    expect(bus.snapshot().agents[0]!.statusSince).toBe(10);
    bus.emit(ev({ kind: 'done', ts: 30 }));
    expect(bus.snapshot().agents[0]!.statusSince).toBe(30);
    t = 30 + 31 * 60_000;
    bus.sweep();
    expect(bus.snapshot().agents[0]).toMatchObject({ status: 'offline', statusSince: t });
  });

  it("remove() deletes immediately and fires 'removed'", () => {
    const bus = new Bus();
    const removed: string[] = [];
    bus.on('removed', (id) => removed.push(id));
    bus.emit(ev({ kind: 'idle', ts: 1 }));
    expect(bus.remove('a1')).toBe(true);
    expect(bus.remove('a1')).toBe(false);
    expect(removed).toEqual(['a1']);
  });
});

describe('Bus prune', () => {
  const H = 60 * 60_000;

  it("removes agents that stayed offline for 2h and fires 'removed'", () => {
    const { bus, set } = clockBus();
    bus.emit(ev({ agentId: 'gone', kind: 'offline', ts: 0 })); // SessionEnd 같은 이벤트로 offline
    bus.emit(ev({ agentId: 'quiet', kind: 'idle', ts: 0 })); // 스위퍼가 30분 뒤 offline으로
    const removed: string[] = [];
    bus.on('removed', (id) => removed.push(id));

    set(30 * 60_000);
    bus.sweep(); // quiet → offline (지금부터 2시간)
    expect(bus.snapshot().agents.find((a) => a.id === 'quiet')?.status).toBe('offline');

    set(2 * H - 1);
    bus.sweep();
    expect(removed).toEqual([]);

    set(2 * H);
    bus.sweep();
    expect(removed).toEqual(['gone']);

    set(30 * 60_000 + 2 * H);
    bus.sweep();
    expect(removed).toEqual(['gone', 'quiet']);
    expect(bus.snapshot().agents).toEqual([]);
  });

  it('an event before the deadline revives the agent and resets the clock', () => {
    const { bus, set } = clockBus();
    bus.emit(ev({ kind: 'offline', ts: 0 }));
    set(H);
    bus.emit(ev({ kind: 'thinking', ts: H }));
    bus.emit(ev({ kind: 'offline', ts: H + 1 }));
    set(2 * H + 10);
    bus.sweep();
    expect(bus.snapshot().agents).toHaveLength(1);
    set(3 * H + 1);
    bus.sweep();
    expect(bus.snapshot().agents).toHaveLength(0);
  });

  it('pruneAfterMs is configurable', () => {
    let t = 0;
    const bus = new Bus({ now: () => t, pruneAfterMs: 1000 });
    bus.emit(ev({ kind: 'offline', ts: 0 }));
    t = 1000;
    bus.sweep();
    expect(bus.snapshot().agents).toHaveLength(0);
  });

  it('done / waiting-user / error are not demoted to idle', () => {
    const { bus, set } = clockBus();
    bus.emit(ev({ agentId: 'd', kind: 'done', ts: 0 }));
    bus.emit(ev({ agentId: 'w', kind: 'waiting-user', ts: 0 }));
    bus.emit(ev({ agentId: 'e', kind: 'error', ts: 0 }));
    set(10 * 60_000);
    bus.sweep();
    expect(bus.snapshot().agents.map((a) => a.status)).toEqual(['done', 'waiting-user', 'error']);
  });
});

describe('Bus tasks', () => {
  it("setTasks / upsertTask fire 'tasks' and appear in snapshot", () => {
    const bus = new Bus();
    const fired: Task[][] = [];
    bus.on('tasks', (t) => fired.push(t));
    bus.setTasks([{ id: '1', title: 'one', deps: [], status: 'pending' }]);
    bus.upsertTask({ id: '1', title: 'one', deps: [], status: 'running', assignee: 'a1' });
    bus.upsertTask({ id: '2', title: 'two', deps: ['1'], status: 'pending' });
    expect(fired).toHaveLength(3);
    expect(bus.snapshot().tasks.map((t) => `${t.id}:${t.status}`)).toEqual(['1:running', '2:pending']);
  });
});
