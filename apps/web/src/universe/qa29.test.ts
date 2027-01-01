import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentState, ChatEntry, FailureInfo } from '@oma/shared';
import { getLang, setLang } from '../i18n/index.ts';
import { byOrder, failureActionUrlOk, runFailureAction, upsertEvent, type ProgressEvent } from './masterFlow.ts';
import { cardKind, EventCard, failSettled, failureOf, triedText } from './MasterCards.tsx';
import { timeline } from './MasterChat.tsx';
import { panelChip, panelLead } from './MasterPanel.tsx';

const ev = (id: string, kind: ProgressEvent['kind'], data: Record<string, unknown> = {}, extra: Partial<ProgressEvent> = {}): ProgressEvent => ({ id, kind, at: 1, firstAt: 1, data, ...extra });
const html = (e: ProgressEvent) => renderToStaticMarkup(createElement(EventCard, { kind: cardKind(e)!, officeId: 'o1', e, now: 100 }));
const before = getLang();
afterEach(() => setLang(before, false));

const url = '/api/offices/o1/tasks/t1';
const failure = (over: Partial<FailureInfo> = {}): FailureInfo => ({
  cause: 'test',
  reason: { code: 'fail.reason.test', params: { command: 'npm test' } },
  detail: 'npm test exited 1: expected 3 got 2',
  tried: { attempts: 2, replans: 1 },
  nothingMerged: true,
  projectUnchanged: true,
  guarantee: { code: 'fail.nothingMerged' },
  actions: [
    { id: 'retry', label: { code: 'fail.btnRetry' }, why: { code: 'fail.why.test' }, method: 'PATCH', url, body: { status: 'queued' } },
    { id: 'stop', label: { code: 'fail.btnStop' }, method: 'PATCH', url, body: { status: 'skipped' } },
  ],
  ...over,
});
const failed = (f?: FailureInfo) => ev('task:t1', 'task.failed', { title: 'Add greet() helper\nAcceptance criteria …', cause: 'test', tried: 2, ...(f ? { failure: f } : {}) }, { taskId: 't1', agent: 'shop-dev', link: { kind: 'task', id: 't1' } });

describe('qa-29 B1: the S5 failure card in the Master chat', () => {
  it('EN: plain reason, yellow guarantee, what Master tried, actions in order (first = pick with its why), detail under Details', () => {
    setLang('en', false);
    const e = failed(failure());
    expect(cardKind(e)).toBe('failure');
    const out = html(e);
    expect(out).toContain('Stuck — Add greet() helper');
    expect(out).not.toContain('Acceptance criteria');
    expect(out).toContain('The tests did not pass');
    expect(out).toMatch(/mc-card-note warn mc-guarantee">Nothing has been added yet\. Your project is unchanged/);
    expect(out).toContain('Tried 2 times and re-planned the goal 1 time');
    expect(out.indexOf('Try again')).toBeLessThan(out.indexOf('>Drop task<'));
    expect(out).toMatch(/btn sm primary"[^>]*>Try again</);
    expect(out).toContain('Master&#x27;s pick: Sends the failing test output back so it can fix it');
    expect(out).toContain('Details (for developers)');
    expect(out).toContain('npm test exited 1');
  });
  it('KO: same card; no guarantee line when the server sent none; budget opens a screen (no API call)', () => {
    setLang('ko', false);
    const out = html(
      failed(
        failure({
          cause: 'budget',
          reason: { code: 'fail.reason.budget' },
          guarantee: undefined,
          tried: { attempts: 1 },
          actions: [
            { id: 'open-budget', label: { code: 'fail.btnBudget' }, why: { code: 'fail.why.budget' }, open: { kind: 'budget' } },
            { id: 'stop', label: { code: 'fail.btnStop' }, method: 'PATCH', url, body: { status: 'skipped' } },
          ],
        }),
      ),
    );
    expect(out).toContain('막혔어요: Add greet() helper');
    expect(out).toContain('오늘 예산이나 사용 한도에 닿았어요');
    expect(out).not.toContain('mc-guarantee');
    expect(out).toContain('1번 해 봤어요');
    expect(out).toMatch(/btn sm primary"[^>]*>한도 보기</);
    expect(out).toContain('Master 추천: 한도를 올리거나 내일까지 기다려야 다시 할 수 있어요');
    expect(out).toContain('작업 빼기');
  });
  it('settles once the task moved on: Stop (skipped — the server writes no new line) folds it; a retry says so', () => {
    expect(failSettled(undefined)).toBeUndefined();
    expect(failSettled('failed')).toBeUndefined();
    expect(failSettled('skipped')).toBe('mc.failStopped');
    expect(failSettled('queued')).toBe('mc.failRetrying');
    expect(failSettled('running')).toBe('mc.failRetrying');
  });
  it('a failed line without failure data stays a plain line; malformed data is ignored', () => {
    expect(cardKind(failed())).toBeUndefined();
    expect(failureOf(failed({ actions: 'x' } as unknown as FailureInfo))).toBeUndefined();
  });
  it('tried text: 0 attempts reads as 1; no replans → attempts only', () => {
    setLang('en', false);
    expect(triedText(failure({ tried: { attempts: 0 } }))).toBe('Tried 1 time');
    expect(triedText(failure({ tried: { attempts: 3, replans: 0 } }))).toBe('Tried 3 times');
  });
  it('actions only call this project’s own API', async () => {
    await expect(runFailureAction('o1', { method: 'PATCH', url: '/api/offices/o2/tasks/t1' })).rejects.toThrow('bad action');
    await expect(runFailureAction('o1', { method: 'PATCH', url: 'https://example.com/api/offices/o1/x' })).rejects.toThrow('bad action');
    await expect(runFailureAction('o1', { url })).rejects.toThrow('bad action');
  });
});

describe('qa-29 B3: a repeat permission prompt shows at the bottom', () => {
  const entry = (id: string, at: number, text: string): ChatEntry => ({ id, at, from: 'user', text });
  const perm = (at: number, state = 'waiting') => ev('perm:shop-dev', 'pane.waitingPermission', { agent: 'shop-dev', tool: 'Bash', command: 'npm test', writes: false, oneTimeAllowed: true, fingerprint: `f${at}`, state }, { agent: 'shop-dev', firstAt: 100, at });
  it('the second prompt (same line id, old firstAt) sits after the newer user message', () => {
    const items = timeline([entry('u1', 150, 'add greet()')], [ev('goal:g', 'goal.created', { goal: 'greet' }, { firstAt: 160, at: 160 }), perm(300)], 400);
    expect(items.map((x) => x.key)).toEqual(['u1', 'ev:goal:g', 'ev:perm:shop-dev']);
  });
  it('the store keeps the same order (feed and ws updates)', () => {
    let list = [perm(100), ev('goal:g', 'goal.created', {}, { firstAt: 160, at: 160 })].sort(byOrder);
    expect(list.map((x) => x.id)).toEqual(['perm:shop-dev', 'goal:g']);
    list = upsertEvent(list, perm(300));
    expect(list.map((x) => x.id)).toEqual(['goal:g', 'perm:shop-dev']);
    // other lines still keep their first place when they update
    list = upsertEvent(list, ev('goal:g', 'goal.done', {}, { firstAt: 160, at: 500 }));
    expect(list.map((x) => x.id)).toEqual(['goal:g', 'perm:shop-dev']);
  });
});

describe('qa-29 N3: the permission card shows what the agent wants to do', () => {
  const perm = (extra: Record<string, unknown> = {}) => ev('perm:shop-dev', 'pane.waitingPermission', { agent: 'shop-dev', tool: 'Bash', command: 'npm test', writes: false, oneTimeAllowed: true, fingerprint: 'f', state: 'waiting', ...extra });
  it('EN / KO: the description, tagged as agent text, above the command box', () => {
    setLang('en', false);
    const out = html(perm({ description: 'Run the project tests' }));
    expect(out).toContain('What it wants to do');
    expect(out).toContain('agent output');
    expect(out.indexOf('Run the project tests')).toBeLessThan(out.indexOf('<pre class="mc-cmd">npm test</pre>'));
    setLang('ko', false);
    const ko = html(perm({ description: 'Run the project tests' }));
    expect(ko).toContain('무엇을 하려는지');
    expect(ko).toContain('에이전트 출력');
  });
  it('no description → no block', () => {
    setLang('en', false);
    expect(html(perm())).not.toContain('mc-perm-what');
  });
});

describe('qa-29 C3: the Master header chip follows the center planet', () => {
  const mk = (id: string, status: AgentState['status'], name = id): AgentState => ({ id, name, source: 'claude-code', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office: { id: 'o1', name: 'shop', path: '/w/shop' }, meta: { herdr: { name } } } as AgentState);
  it('the synthetic Master picks up the lead started afterwards; no lead → sleeping (never "offline")', () => {
    const agents = { 'shop-master': mk('shop-master', 'idle'), 'shop-dev': mk('shop-dev', 'tool') };
    const lead = panelLead('master:o1', agents, 'o1', null);
    expect(lead?.id).toBe('shop-master');
    expect(panelChip(lead, true)).toBe('sleeping');
    expect(panelChip(panelLead('master:o1', {}, 'o1', null), true)).toBe('sleeping');
    expect(panelChip(mk('shop-master', 'tool'), true)).toBe('planning');
    expect(panelLead('shop-dev', agents, 'o1', null)?.id).toBe('shop-dev');
  });
});

describe('sec-35 S35-2: failure-card action URLs', () => {
  it('only the two shapes the server builds; no dot segments (.., %2e%2e, any case), query, hash, other office or extra path', async () => {
    expect(failureActionUrlOk('o1', 'PATCH', '/api/offices/o1/tasks/t-1')).toBe(true);
    expect(failureActionUrlOk('o1', 'POST', '/api/offices/o1/tasks/t-1/restart-branch')).toBe(true);
    for (const [m, u] of [
      ['PATCH', '/api/offices/o1/../../api/settings'],
      ['PATCH', '/api/offices/o1/tasks/../../x'],
      ['PATCH', '/api/offices/o1/tasks/%2e%2e/%2e%2e/x'],
      ['PATCH', '/api/offices/o1/tasks/%2E%2E'],
      ['PATCH', '/api/offices/o1/tasks/.%2e'],
      ['PATCH', '/api/offices/o1/tasks/.'],
      ['POST', '/api/offices/o1/tasks/%2e%2E/restart-branch'],
      ['PATCH', '/api/offices/o1/tasks/t?x=1'],
      ['PATCH', '/api/offices/o1/tasks/t#x'],
      ['PATCH', '/api/offices/o1/tasks/t\\..\\x'],
      ['PATCH', '/api/offices/o2/tasks/t'],
      ['PATCH', '//evil/api/offices/o1/tasks/t'],
      ['PATCH', 'http://evil/api/offices/o1/tasks/t'],
      ['POST', '/api/offices/o1/tasks/t'],
      ['PATCH', '/api/offices/o1/tasks/t/restart-branch'],
      ['POST', '/api/offices/o1/tasks/t/restart-branch/x'],
      ['PATCH', '/api/offices/o1/tasks/'],
      ['DELETE', '/api/offices/o1/tasks/t'],
    ] as const)
      expect(failureActionUrlOk('o1', m, u), `${m} ${u}`).toBe(false);
    // runFailureAction refuses before any request
    await expect(runFailureAction('o1', { method: 'PATCH', url: '/api/offices/o1/tasks/%2e%2e/%2e%2e/settings' })).rejects.toThrow('bad action');
  });
});
