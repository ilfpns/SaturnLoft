import { describe, expect, it } from 'vitest';
import type { AutoStartAgent, AutoStartStatus, Task } from '@oma/shared';
import { barAgents, focusTarget, inProgress, offeredOnce, shouldOffer, waitsForAgent } from './autoStartModel.ts';

const agent = (state: AutoStartAgent['state'], at = 0): AutoStartAgent => ({ role: 'dev', agent: `app-dev-${state}`, kind: 'claude', state, at });
const status = (over: Partial<AutoStartStatus> = {}): AutoStartStatus => ({ herdr: true, enabled: false, maxPanes: 4, needed: ['dev'], agents: [], ...over });
const task = (over: Partial<Task>): Task => ({ id: 't', title: 'T', deps: [], status: 'queued', ...over });

describe('auto-start model (D49)', () => {
  it('offers the confirm dialog only with herdr, not yet consented, a needed role and nothing starting', () => {
    expect(shouldOffer(status())).toBe(true);
    expect(shouldOffer(status({ enabled: true }))).toBe(false);
    expect(shouldOffer(status({ herdr: false }))).toBe(false);
    expect(shouldOffer(status({ needed: [] }))).toBe(false);
    expect(shouldOffer(status({ agents: [agent('handshake')] }))).toBe(false);
    expect(shouldOffer(null)).toBe(false);
  });
  it('in progress / bar rows: connected and failed only for a minute', () => {
    const s = status({ agents: [agent('starting'), agent('trust-pending'), agent('handshake'), agent('connected', 1000), agent('failed', 1000)] });
    expect(inProgress(s).map((a) => a.state)).toEqual(['starting', 'trust-pending', 'handshake']);
    expect(barAgents(s, 30_000)).toHaveLength(5);
    expect(barAgents(s, 120_000).map((a) => a.state)).toEqual(['starting', 'trust-pending', 'handshake']);
  });
  it('tasks waiting for an agent', () => {
    expect(waitsForAgent([task({ attention: 'no-agent-for-role' })])).toBe(true);
    expect(waitsForAgent([task({ attention: 'agent-blocked', reasonMsg: { code: 'auto.trustWait', params: { agent: 'app-dev' } } })])).toBe(true);
    expect(waitsForAgent([task({ status: 'running', attention: 'no-agent-for-role' })])).toBe(false);
    expect(waitsForAgent([task({})])).toBe(false);
  });
  it('"Open pane" target: trust wait (auto-start) or an agent waiting on approval', () => {
    expect(focusTarget(task({ attention: 'agent-blocked', reasonMsg: { code: 'auto.trustWait', params: { agent: 'app-dev' } } }))).toBe('app-dev');
    expect(focusTarget(task({ status: 'running', attention: 'approval-waiting', assigneeName: 'app-git' }))).toBe('app-git');
    expect(focusTarget(task({ attention: 'agent-blocked', reasonMsg: { code: 'task.agentBlocked', params: { name: 'app-dev' } } }))).toBe('app-dev');
    expect(focusTarget(task({ attention: 'agent-blocked', reasonMsg: { code: 'auto.confirmWait', params: { agent: 'app-cx' } } }))).toBe('app-cx');
    expect(focusTarget(task({ attention: 'no-agent-for-role' }))).toBeUndefined();
  });
  it('auto-opens once per office per session', () => {
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(offeredOnce('o1', storage)).toBe(false);
    expect(offeredOnce('o1', storage)).toBe(true);
    expect(offeredOnce('o2', storage)).toBe(false);
  });
});
