import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FailureInfo } from '@oma/shared';

const calls: { url: string; init: { method: string; body?: unknown } }[] = [];
let answer: unknown = {};
vi.mock('../api.ts', async (orig) => ({
  ...(await orig<typeof import('../api.ts')>()),
  guardedFetch: async (url: string, init: { method: string; body?: unknown }) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  },
}));

const { getLang, setLang } = await import('../i18n/index.ts');
const { approveMergeCard } = await import('./masterFlow.ts');
const { cardKind, EventCard, eventText } = await import('./MasterCards.tsx');
const { shownGoalCards } = await import('../views/GoalDone.tsx');
type ProgressEvent = import('./masterFlow.ts').ProgressEvent;

const before = getLang();
afterEach(() => {
  setLang(before, false);
  calls.length = 0;
  answer = {};
});

describe('qa-30 A1: the chat merge card approves only what it showed', () => {
  it('sends the shown rev to the card route (soft)', async () => {
    answer = { id: 'merge-main-1', status: 'approved' };
    await approveMergeCard('o1', 'merge-main-1', 'abc123');
    expect(calls).toEqual([{ url: '/api/offices/o1/master/merge-card/merge-main-1/approve?soft=1', init: { method: 'POST', body: { rev: 'abc123' } } }]);
  });
  it('a changed gate comes back refused → the button shows "please check it again" (no merge)', async () => {
    setLang('ko', false);
    answer = { refused: { error: 'changed', errorMsg: { code: 'master.mergeChanged' } } };
    await expect(approveMergeCard('o1', 'merge-main-1', 'old')).rejects.toMatchObject({ message: '바뀐 내용이 있어요 — 다시 확인해 주세요', status: 409 });
    setLang('en', false);
    await expect(approveMergeCard('o1', 'merge-main-1', 'old')).rejects.toThrow('Something changed — please check it again');
  });
});

describe('qa-30 A2: a failed planner task shows in the chat', () => {
  const ev = (data: Record<string, unknown>): ProgressEvent => ({ id: 'task:plan-g-1', kind: 'task.failed', at: 1, firstAt: 1, taskId: 'plan-g-1', data });
  const failure: FailureInfo = {
    cause: 'agent',
    reason: { code: 'fail.reason.agent' },
    tried: { attempts: 2 },
    nothingMerged: true,
    projectUnchanged: true,
    guarantee: { code: 'fail.nothingMerged' },
    actions: [
      { id: 'retry', label: { code: 'fail.btnRetry' }, why: { code: 'fail.why.agent' }, method: 'PATCH', url: '/api/offices/o1/tasks/plan-g-1', body: { status: 'queued' } },
      { id: 'stop', label: { code: 'fail.btnStop' }, method: 'PATCH', url: '/api/offices/o1/tasks/plan-g-1', body: { status: 'skipped' } },
    ],
  };
  it('line text says the plan could not be made (EN / KO)', () => {
    setLang('en', false);
    expect(eventText(ev({ title: 'Greet helper', plan: 'plan' }))).toBe("Couldn't make a plan — Greet helper");
    expect(eventText(ev({ title: 'Greet helper' }))).toBe('Stuck — Greet helper');
    setLang('ko', false);
    expect(eventText(ev({ title: 'Greet helper', plan: 'replan' }))).toBe('계획을 세우지 못했어요 — Greet helper');
  });
  it('with failure data it is the S5 card, titled as a plan failure', () => {
    setLang('en', false);
    const e = ev({ title: 'Greet helper', plan: 'plan', failure });
    expect(cardKind(e)).toBe('failure');
    const out = renderToStaticMarkup(createElement(EventCard, { kind: 'failure', officeId: 'o1', e, now: 5 }));
    expect(out).toContain('Couldn&#x27;t make a plan — Greet helper');
    expect(out).toContain('Try again');
    expect(out).toContain('Nothing has been added yet');
  });
});

describe('qa-30 A3: the goal note stays off the merge card it points to', () => {
  const cards = [
    { officeId: 'o1', key: 'o1:g:waiting', goal: 'Greet', taskId: 't1', waiting: true },
    { officeId: 'o1', key: 'o1:g2', goal: 'Docs', taskId: 't2' },
    { officeId: 'o2', key: 'o2:g:waiting', goal: 'Other', taskId: 't3', waiting: true },
  ];
  it('hides "waiting for approval" while that project’s Master panel is open; other notes stay', () => {
    expect(shownGoalCards(cards, null).map((c) => c.key)).toEqual(['o1:g:waiting', 'o1:g2', 'o2:g:waiting']);
    expect(shownGoalCards(cards, 'o1').map((c) => c.key)).toEqual(['o1:g2', 'o2:g:waiting']);
  });
});
