import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentState, Task } from '@oma/shared';
import { needsHuman, projectStatusLine, waitingFor, waitingTotal } from '../offices.ts';
import { goalPanel } from './taskGoal.ts';
import { doneGoals } from './goalDone.ts';
import { holderWhere } from './Takeover.tsx';
import { harnessTaskRef } from '../meta.ts';
import { AddHomeNote } from '../remote/RemoteChrome.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, setLang } from '../i18n/index.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const A = (id: string, status: AgentState['status'], office = 'o1'): AgentState => ({ id, name: id, source: 'webhook', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office: { id: office, name: office, path: `/${office}` } });
const T = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status: 'queued', office: 'o1', createdAt: 1, ...over });

describe('qa-27 B1/U7: needs-a-human tasks count as waiting (rail, Dashboard, popover, phone)', () => {
  const agents = { q: A('q', 'waiting-user'), e: A('e', 'error') };
  const runtimes = { o1: { gatesPending: 1 } };
  const tasks = [T('pay', { status: 'failed', attention: 'needs-human', title: 'Upgrade the payment SDK', endedAt: 5 }), T('x', { status: 'failed', attention: 'gate-failed' }), T('ext', { office: undefined, status: 'failed', attention: 'needs-human' })];
  it('one number: questions + approvals + needs-a-human harness tasks (failing agents and other failures are not "waiting")', () => {
    expect(needsHuman(tasks).map((x) => x.id)).toEqual(['pay']);
    expect(waitingTotal(agents, runtimes, tasks)).toBe(3);
    expect(waitingTotal(agents, runtimes)).toBe(2);
    expect(waitingFor(agents, runtimes, 'o2', tasks).n).toBe(0);
    expect(waitingFor(agents, runtimes, 'o1', tasks).humans.map((x) => x.title)).toEqual(['Upgrade the payment SDK']);
  });
});

describe('qa-27 B2: "Master split it" only when a Master planned', () => {
  const batch = { id: 'g1', goal: 'Summarize the meeting notes' };
  it('a goal handed over as it is (no plan task) is not "split by the Master"', () => {
    expect(goalPanel([T('g1', { goalBatch: batch, status: 'running' })])).toMatchObject({ split: false, total: 1 });
    expect(goalPanel([T('g1', { goalBatch: batch, kind: 'plan', status: 'done' }), T('a', { goalBatch: batch }), T('b', { goalBatch: batch })])).toMatchObject({ split: true, total: 2 });
    expect(ko['tgp.direct']).toContain('맡겼어요');
  });
});

describe('qa-27 U5: goal finished → one card per goal', () => {
  it('done when all counted tasks finished; opens the last one that ended', () => {
    const batch = { id: 'g1', goal: 'Write the onboarding page' };
    const running = [T('g1', { goalBatch: batch, kind: 'plan', status: 'done' }), T('a', { goalBatch: batch, status: 'done', endedAt: 9 }), T('b', { goalBatch: batch, status: 'running' })];
    expect(doneGoals(running)).toEqual([]);
    const done = running.map((x) => (x.id === 'b' ? { ...x, status: 'done' as const, endedAt: 12 } : x));
    expect(doneGoals(done)).toEqual([{ officeId: 'o1', key: 'o1:g1:2', goal: 'Write the onboarding page', taskId: 'b' }]);
    expect(withLang('ko', () => ko['gd.done'].replace('{goal}', 'x'))).toBe('목표를 마쳤어요: x');
  });
});

describe('qa-27 U4: where the other SaturnLoft runs', () => {
  it('this machine → "this Mac · port N" (or this computer); another machine → its host name', () => {
    const lockedBy = { harness: 'oh-my-agents' as const, pid: 1, host: 'mac-b', startedAt: '', port: 4427 };
    const ua = globalThis.navigator?.userAgent ?? '';
    const mac = /Mac/i.test(ua);
    expect(withLang('ko', () => holderWhere({ host: 'mac-b', pid: 1, sameMachine: true, stale: false, port: 4427 }, lockedBy)).replace(/\u00a0/g, ' ')).toBe(mac ? '이 맥 · 포트 4427' : '이 컴퓨터 · 포트 4427');
    expect(withLang('en', () => holderWhere({ host: 'other-box', pid: 1, sameMachine: false, stale: false }, lockedBy))).toBe('other-box');
    expect(withLang('en', () => holderWhere(undefined, lockedBy))).toBe('mac-b');
    expect(ko['tk.projectHeld']).toBe('다른 SaturnLoft({where})가 이 프로젝트를 맡고 있어요');
  });
});

describe('qa-27 U6/U12/U13/U14', () => {
  it('U6: the agent panel task line knows which task to open', () => {
    expect(harnessTaskRef({ officeId: 'o1', taskId: 't1', title: 'x' })).toEqual({ officeId: 'o1', taskId: 't1' });
    expect(harnessTaskRef({ title: 'x' })).toBeUndefined();
    expect(harnessTaskRef(null)).toBeUndefined();
  });
  it('U12: the add-to-home note is a plain note with "Show how" and "Later" (no sheet over the list)', () => {
    const html = withLang('ko', () => renderToStaticMarkup(createElement(AddHomeNote, { onShow: () => undefined, onClose: () => undefined })));
    expect(html).toContain('role="note"');
    expect(html).toContain(ko['rm.addHomeHow']);
    expect(html).not.toContain('aria-modal');
  });
  it('U13: KO headings are Korean; status chips are Korean too (dev-85)', () => {
    expect([ko['dov.needsTitle'], ko['dh.now'], ko['tb.todo'], ko['tb.doing'], ko['tb.approval'], ko['tb.done']]).toEqual(['기다리는 에이전트', '일하는 에이전트', '대기', '하는 중', '승인 대기', '끝']);
    expect(ko['rm.needsYou']).toContain('기다리는 에이전트');
    expect([ko['chip.waiting'], ko['chip.sleeping'], ko['chip.done']]).toEqual(['기다리는 중', '쉬는 중', '끝']);
    expect([en['chip.waiting'], en['chip.sleeping'], en['chip.done']]).toEqual(['waiting', 'sleeping', 'done']);
  });
  it('U14: a project whose agents all finished reads "done", not "sleeping"', () => {
    expect(withLang('en', () => projectStatusLine({ total: 1, working: 0, waiting: 0, errors: 0, done: 1 }))).toContain('done');
    expect(withLang('en', () => projectStatusLine({ total: 2, working: 0, waiting: 0, errors: 0, done: 1 }))).toContain('sleeping');
  });
});
