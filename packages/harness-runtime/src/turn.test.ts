import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentState } from '@oma/shared';
import { elapsedKo, midTurn, turnState, TURN_RECENT_MS } from './turn.ts';

// 트랜스크립트(ClaudeCodeAdapter)와 함께 도는 B1 시나리오는 server/src/harness/runtime/turn.test.ts에 남는다

const S = 1000;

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
