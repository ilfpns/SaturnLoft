import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@oma/shared';
import { BLOCKED_DETAIL, diffHerdrAgents, HerdrAdapter, parseHerdrList, type HerdrPane } from './herdr.ts';
import { Bus } from '../bus.ts';

const raw = (agents: Record<string, unknown>[]) => ({ id: 'cli:agent:list', result: { agents } });
const claudePane = (pane: string, session: string, status: string, name?: string) => ({
  agent: 'claude',
  agent_session: { agent: 'claude', kind: 'id', source: 'herdr:claude', value: session },
  agent_status: status,
  cwd: '/Users/me/Oh-my-Agents',
  pane_id: pane,
  workspace_id: 'wC',
  tab_id: 'wC:t1',
  terminal_title_stripped: 'some title',
  ...(name ? { name } : {}),
});
const panes = (list: Record<string, unknown>[]) => parseHerdrList(raw(list))!;
const map = (list: HerdrPane[]) => new Map(list.map((p) => [p.paneId, p]));
const T = 1000;

describe('parseHerdrList', () => {
  it('maps claude/codex sessions to the same agentIds as the transcript adapters', () => {
    const p = panes([
      claudePane('wC:p1', 'abc', 'working', 'oma-master'),
      { agent: 'codex', agent_session: { value: 'xyz' }, agent_status: 'idle', pane_id: 'w1:p2' },
      { agent: 'claude', agent_status: 'idle', pane_id: 'wB:p1' }, // 세션 id 없음
      { agent: 'pi', agent_status: 'weird', pane_id: 'w9:p9' },
    ]);
    expect(p.map((x) => [x.agentId, x.source, x.status])).toEqual([
      ['cc:abc', 'claude-code', 'working'],
      ['codex:xyz', 'codex', 'idle'],
      ['herdr:wB:p1', 'claude-code', 'idle'],
      ['herdr:w9:p9', 'webhook', 'unknown'],
    ]);
    expect(p[0]).toMatchObject({ name: 'oma-master', workspaceId: 'wC', tabId: 'wC:t1' });
  });

  it('returns null for unexpected shapes', () => {
    expect(parseHerdrList({})).toBeNull();
    expect(parseHerdrList({ result: { agents: 'x' } })).toBeNull();
  });
});

describe('diffHerdrAgents', () => {
  it('first sight: blocked → waiting-user, working → weak thinking, idle/done → weak idle (always a character)', () => {
    const next = panes([
      claudePane('p1', 's1', 'blocked', 'oma-dev'),
      claudePane('p2', 's2', 'working', 'oma-git'),
      claudePane('p3', 's3', 'done', 'oma-master'),
      claudePane('p4', 's4', 'idle'),
    ]);
    const evs = diffHerdrAgents(new Map(), next, T);
    expect(evs.map((e) => [e.agentId, e.kind, e.mode ?? 'normal'])).toEqual([
      ['cc:s1', 'waiting-user', 'normal'],
      ['cc:s2', 'thinking', 'weak'],
      ['cc:s3', 'idle', 'weak'],
      ['cc:s4', 'idle', 'weak'],
    ]);
    expect(evs[0]).toMatchObject({ detail: BLOCKED_DETAIL, name: 'oma-dev', source: 'claude-code', ts: T });
    expect(evs[0]!.meta).toMatchObject({ displayName: 'oma-dev', herdr: { name: 'oma-dev', pane_id: 'p1', workspace_id: 'wC', tab_id: 'wC:t1' } });
    // 이름 없는 pane은 displayName을 정하지 않는다 (트랜스크립트 이름 유지)
    expect(evs[3]!.meta!.displayName).toBeUndefined();
  });

  it('emits only for panes whose status changed', () => {
    const a = panes([claudePane('p1', 's1', 'working', 'x'), claudePane('p2', 's2', 'idle', 'y')]);
    const b = panes([claudePane('p1', 's1', 'working', 'x'), claudePane('p2', 's2', 'blocked', 'y')]);
    expect(diffHerdrAgents(map(a), a, T)).toEqual([]);
    expect(diffHerdrAgents(map(a), b, T).map((e) => `${e.agentId}:${e.kind}`)).toEqual(['cc:s2:waiting-user']);
  });

  it('releases waiting-user to idle when blocked ends with idle/done', () => {
    const a = panes([claudePane('p1', 's1', 'blocked')]);
    const b = panes([claudePane('p1', 's1', 'done')]);
    expect(diffHerdrAgents(map(a), b, T).map((e) => [e.kind, e.mode ?? 'normal'])).toEqual([['idle', 'normal']]);
    // blocked가 아니었다면 약한 idle (트랜스크립트가 보낸 일하는 상태는 덮지 않음)
    const c = panes([claudePane('p1', 's1', 'working')]);
    expect(diffHerdrAgents(map(c), b, T).map((e) => e.mode)).toEqual(['weak']);
  });

  it('dev2-54 (qa-37 O2): blocked → working (answered, then the next job within one poll) releases waiting-user with a normal thinking', () => {
    const a = panes([claudePane('p1', 's1', 'blocked')]);
    const b = panes([claudePane('p1', 's1', 'working')]);
    expect(diffHerdrAgents(map(a), b, T).map((e) => [e.kind, e.mode ?? 'normal'])).toEqual([['thinking', 'normal']]);
    // idle → working stays weak (a transcript's tool / writing state isn't overwritten)
    const c = panes([claudePane('p1', 's1', 'idle')]);
    expect(diffHerdrAgents(map(c), b, T).map((e) => [e.kind, e.mode ?? 'normal'])).toEqual([['thinking', 'weak']]);
  });

  it('pane gone → offline; new session in the same pane → old offline + new', () => {
    const a = panes([claudePane('p1', 's1', 'working'), claudePane('p2', 's2', 'idle')]);
    const b = panes([claudePane('p1', 's9', 'working')]);
    expect(diffHerdrAgents(map(a), b, T).map((e) => `${e.agentId}:${e.kind}`)).toEqual(['cc:s1:offline', 'cc:s9:thinking', 'cc:s2:offline']);
  });

  it('renaming a pane re-sends name/meta', () => {
    const a = panes([claudePane('p1', 's1', 'idle', 'old')]);
    const b = panes([claudePane('p1', 's1', 'idle', 'new')]);
    const evs = diffHerdrAgents(map(a), b, T);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ mode: 'meta', name: 'new' });
  });
});

describe('herdr events on the Bus', () => {
  it('idle pane creates a character; herdr name wins over aiTitle; weak events do not override tool', () => {
    const bus = new Bus({ now: () => 0 });
    const [idle] = diffHerdrAgents(new Map(), panes([claudePane('p1', 's1', 'done', 'oma-master')]), 1);
    bus.emit(idle!); // 트랜스크립트가 없어도 캐릭터가 생긴다
    expect(bus.snapshot().agents[0]).toMatchObject({ id: 'cc:s1', name: 'oma-master', status: 'idle' });
    bus.emit({ agentId: 'cc:s1', source: 'claude-code', kind: 'tool', detail: 'Bash: ls', name: '긴 aiTitle', ts: 2 });
    expect(bus.snapshot().agents[0]).toMatchObject({ name: 'oma-master', status: 'tool', meta: { herdr: { pane_id: 'p1' } } });
    const [weak] = diffHerdrAgents(new Map(), panes([claudePane('p1', 's1', 'working', 'oma-master')]), 3);
    bus.emit(weak!);
    expect(bus.snapshot().agents[0]).toMatchObject({ status: 'tool', detail: 'Bash: ls', lastTs: 3 });
    bus.emit({ agentId: 'cc:s1', source: 'claude-code', kind: 'done', name: '또 다른 제목', ts: 4 });
    bus.emit({ ...weak!, ts: 5 });
    expect(bus.snapshot().agents[0]).toMatchObject({ name: 'oma-master', status: 'thinking' });
  });
});

describe('HerdrAdapter', () => {
  it('asks the transcript adapters for new sessions (onSession)', async () => {
    const asked: string[] = [];
    let out = raw([claudePane('p1', 's1', 'idle'), { agent: 'codex', agent_session: { value: 'cx' }, agent_status: 'idle', pane_id: 'p2' }]);
    const adapter = new HerdrAdapter({ run: async () => out, onSession: (a, id) => void asked.push(`${a}:${id}`) });
    await adapter.poll(() => {});
    await adapter.poll(() => {}); // 같은 세션은 다시 묻지 않는다
    out = raw([claudePane('p1', 's2', 'idle')]);
    await adapter.poll(() => {});
    expect(asked).toEqual(['claude:s1', 'codex:cx', 'claude:s2']);
    expect(adapter.currentPanes().map((p) => p.agentId)).toEqual(['cc:s2']);
  });

  it('tells the transcript adapters when a pane session ends (session replaced or pane gone) and the old one goes offline', async () => {
    const ended: string[] = [];
    let out = raw([claudePane('p1', 's1', 'idle', 'oma-dev'), claudePane('p2', 'g1', 'idle', 'oma-git')]);
    const adapter = new HerdrAdapter({ run: async () => out, now: () => T, onSessionEnd: (a, id) => void ended.push(`${a}:${id}`) });
    const bus = new Bus({ now: () => T });
    await adapter.poll((e) => bus.emit(e));
    // dev: /exit 후 같은 pane에서 새 세션, git: pane을 닫음
    out = raw([claudePane('p1', 's2', 'idle', 'oma-dev')]);
    await adapter.poll((e) => bus.emit({ ...e, ts: T + 1 }));
    expect(ended).toEqual(['claude:s1', 'claude:g1']);
    const status = (id: string) => bus.snapshot().agents.find((a) => a.id === id)?.status;
    expect([status('cc:s1'), status('cc:g1'), status('cc:s2')]).toEqual(['offline', 'offline', 'idle']);
    // 옛 세션의 트랜스크립트 재생(옛 시각)은 offline을 덮지 않는다
    bus.emit({ agentId: 'cc:s1', source: 'claude-code', kind: 'done', ts: T - 5000 });
    expect(status('cc:s1')).toBe('offline');
    await adapter.poll(() => {});
    expect(ended).toHaveLength(2); // 한 번만
  });

  it('polls through the runner, emits diffs, ignores failures', async () => {
    let calls = 0;
    const outputs: unknown[] = [raw([claudePane('p1', 's1', 'working', 'a')]), new Error('herdr down'), raw([claudePane('p1', 's1', 'blocked', 'a')])];
    const adapter = new HerdrAdapter({
      run: async () => {
        const o = outputs[calls++];
        if (o instanceof Error) throw o;
        return o;
      },
      now: () => T,
    });
    const events: AgentEvent[] = [];
    await adapter.poll((e) => events.push(e));
    await adapter.poll((e) => events.push(e)); // 실패: 조용히 무시
    await adapter.poll((e) => events.push(e));
    expect(events.map((e) => e.kind)).toEqual(['thinking', 'waiting-user']);
    expect(adapter.sourceInfo()).toEqual({ panes: 1 });
  });

  it('detect() is false when herdr is missing or fails', async () => {
    expect(await new HerdrAdapter({ run: async () => { throw new Error('ENOENT'); } }).detect()).toBe(false);
    expect(await new HerdrAdapter({ run: async () => ({}) }).detect()).toBe(false);
    expect(await new HerdrAdapter({ run: async () => raw([]) }).detect()).toBe(true);
  });
});
