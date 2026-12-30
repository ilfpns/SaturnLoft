import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getLang, setLang } from '../i18n/index.ts';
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
  it('in progress / bar rows: connected only for a minute, failed until retried (qa-23 N2)', () => {
    const s = status({ agents: [agent('starting'), agent('trust-pending'), agent('handshake'), agent('connected', 1000), agent('failed', 1000)] });
    expect(inProgress(s).map((a) => a.state)).toEqual(['starting', 'trust-pending', 'handshake']);
    expect(barAgents(s, 30_000)).toHaveLength(5);
    expect(barAgents(s, 120_000).map((a) => a.state)).toEqual(['starting', 'trust-pending', 'handshake', 'failed']);
  });
  it('no offer while herdr is down or agents are starting (qa-23 M2/N3)', () => {
    expect(shouldOffer(status({ needed: ['dev'] }))).toBe(true);
    expect(shouldOffer(status({ needed: ['dev'], herdrDown: 'not-running' }))).toBe(false);
    expect(shouldOffer(status({ needed: ['dev'], starting: true }))).toBe(false);
    expect(shouldOffer(status({ needed: ['dev'], agents: [agent('failed')] }))).toBe(false); // the failed row's Retry instead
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

describe('qa-23 M6: Universe hand-off offer', () => {
  it('picks the open project when it has a waiting task, else the oldest; counts its waiting tasks', async () => {
    const { waitingOfficeOf } = await import('./HandoffOffer.tsx');
    const w = (office: string, createdAt: number, over: Partial<Task> = {}) => task({ id: `${office}-${createdAt}`, office, createdAt, attention: 'no-agent-for-role', ...over });
    const list = [w('b', 5), w('a', 1), w('b', 6), w('c', 0, { status: 'running' })];
    expect(waitingOfficeOf(list)).toEqual({ officeId: 'a', n: 1 });
    expect(waitingOfficeOf(list, 'b')).toEqual({ officeId: 'b', n: 2 });
    expect(waitingOfficeOf([w('a', 1, { attention: 'needs-human' })])).toBeUndefined();
  });
});

describe('qa-24 N3: hand-off offer dismissal', () => {
  it('the dismissal key is the project\'s waiting task set; a new waiting task brings the card back', async () => {
    const { offerKey, offerHidden, hideOffer } = await import('./HandoffOffer.tsx');
    const w = (id: string, office: string, over: Partial<Task> = {}) => task({ id, office, attention: 'no-agent-for-role', ...over });
    const list = [w('t2', 'a'), w('t1', 'a'), w('t3', 'b'), w('t4', 'a', { status: 'running' }), w('t5', 'a', { attention: 'needs-human' })];
    expect(offerKey(list, 'a')).toBe('t1,t2');
    expect(offerKey(list, 'b')).toBe('t3');
    const m = new Map<string, string>();
    const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(offerHidden('a', 't1,t2', kv)).toBe(false);
    hideOffer('a', 't1,t2', kv);
    expect(offerHidden('a', 't1,t2', kv)).toBe(true);
    expect(offerHidden('b', 't3', kv)).toBe(false); // per project
    expect(offerHidden('a', 't1,t2,t6', kv)).toBe(false); // a new waiting task
    expect(offerHidden('a', 'x', undefined)).toBe(false);
  });
});

describe('qa-24 C1/C2: start copy', () => {
  let prev = getLang();
  beforeEach(() => {
    prev = getLang();
    setLang('en', false);
  });
  afterEach(() => setLang(prev, false));
  it('a login / first-run screen reads "needs you in its terminal", not an approval', async () => {
    const { attentionLabel } = await import('./TaskSide.tsx');
    expect(attentionLabel('agent-blocked', undefined, 'auto.needsTerminal')).toBe('Needs you in its terminal');
    expect(attentionLabel('agent-blocked', undefined, 'task.agentBlocked')).toBe('Agent awaiting approval');
    expect(attentionLabel('agent-blocked', undefined)).toBe('Agent awaiting approval');
  });
  it('the start dialog names the left pane only when it matches the plan', async () => {
    const { layoutText } = await import('./AutoStart.tsx');
    const item = (agent: string, orchestrator = false) => ({ role: agent, agent, kind: 'claude' as const, orchestrator, place: 'tab' as const, command: '' });
    const plan = (items: ReturnType<typeof item>[], exists = false) => ({ tab: { label: 'app', exists }, cwd: '/r', items });
    expect(layoutText(plan([item('app-dev')]))).toBe('Creates the herdr tab "app" in /r with one terminal.');
    expect(layoutText(plan([item('app-master', true), item('app-dev')]))).toContain('the Master on the left');
    expect(layoutText(plan([item('app-dev'), item('app-git')]))).toBe('Creates the herdr tab "app" in /r: app-dev on the left, the other roles stacked on the right.');
    expect(layoutText(plan([item('app-dev')], true))).toContain('Adds terminals');
  });
});

describe('qa-24 N2: "/" shortcut', () => {
  it('listed only where the dashboard search exists (classic)', async () => {
    const { shortcuts } = await import('../components/ShortcutHelp.tsx');
    expect(shortcuts(true).map(([k]) => k.join(' '))).toContain('/');
    expect(shortcuts(false).map(([k]) => k.join(' '))).not.toContain('/');
  });
});
