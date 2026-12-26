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
  it('first sight: blocked → waiting-user, working → weak thinking, idle/done → meta only', () => {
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
      ['cc:s3', 'idle', 'meta'],
      ['cc:s4', 'idle', 'meta'],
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
    // blocked가 아니었다면 상태는 건드리지 않는다
    const c = panes([claudePane('p1', 's1', 'working')]);
    expect(diffHerdrAgents(map(c), b, T).map((e) => e.mode)).toEqual(['meta']);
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
  it('herdr name wins over transcript aiTitle; weak thinking does not override tool', () => {
    const bus = new Bus({ now: () => 0 });
    const [meta] = diffHerdrAgents(new Map(), panes([claudePane('p1', 's1', 'done', 'oma-master')]), 1);
    bus.emit(meta!); // 아직 에이전트 없음 → 보류
    expect(bus.snapshot().agents).toEqual([]);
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
