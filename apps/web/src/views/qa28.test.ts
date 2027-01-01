import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ADAPTER_DETAIL, goalTitle, msg, type AgentState, type InboxItem, type Task } from '@oma/shared';
import { waitingFor, waitingTotal } from '../offices.ts';
import { reduceMessage, type Data } from '../store.ts';
import { oldestWaitingOffice } from '../universe/WaitingPop.tsx';
import { homeModel as phoneModel } from '../remote/RemoteHome.tsx';
import { InboxRow, inboxEntries } from './InboxRow.tsx';
import { currentBatch, blockGoal } from './blockModel.ts';
import { goalPanel } from './taskGoal.ts';
import { doneGoals } from './goalDone.ts';
import { localizeTask } from './taskTitle.ts';
import { taskTimeline } from './taskBoard.ts';
import { failedStepWord } from './TaskSide.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { detailText, getLang, setLang, type Key } from '../i18n/index.ts';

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
const CHAT_GOAL = 'Add a greet() helper\n\nAcceptance criteria the user confirmed in chat:\n- src/app.ts exports greet(name)\n- npm test passes';

describe('qa-28 M2: every waiting count follows the server inbox', () => {
  // shop (o1): inbox 4 = escalated goal + 2 failed (owns, P2 reverted) + merge; plus a herdr pane at a permission prompt
  const agents = { q: A('q', 'waiting-user', 'o2'), 'shop-dev': A('shop-dev', 'waiting-user'), w: A('w', 'tool') };
  const runtimes = { o1: { gatesPending: 1 }, o2: { gatesPending: 2 } };
  const tasks = [T('own', { status: 'failed', attention: 'gate-failed' }), T('pay', { office: 'o2', status: 'failed', attention: 'needs-human' })];

  it('a project with a known inbox counts its items (not only approvals / needs-a-human), others keep the client tally', () => {
    // before the inbox is known: the old tally — o1: 1 approval + the waiting pane; o2: 2 approvals + needs-human + question
    expect(waitingTotal(agents, runtimes, tasks)).toBe(1 + 1 + 2 + 1 + 1);
    const inbox = { o1: { n: 4, asking: ['shop-dev'] } };
    const w = waitingFor(agents, runtimes, undefined, tasks, inbox);
    // o1 = 4 from the inbox (the asking pane is one of them, not counted again); o2 = question + 2 approvals + needs-human
    expect(w.n).toBe(4 + 1 + 2 + 1);
    expect(w.questions.map((a) => a.id)).toEqual(['q']);
    expect(w.approvals).toEqual([{ officeId: 'o2', n: 2 }]);
    expect(w.humans.map((x) => x.id)).toEqual(['pay']);
    expect(w.inbox).toEqual([{ officeId: 'o1', n: 4 }]);
    // one project only (phone sheet / classic project)
    expect(waitingFor(agents, runtimes, 'o1', tasks, inbox).n).toBe(4);
    // the same number everywhere: rail, popover, Dashboard and the phone home
    expect(waitingTotal(agents, runtimes, tasks, inbox)).toBe(w.n);
    expect(phoneModel(agents, runtimes, tasks, inbox).waitingN).toBe(w.n);
  });

  it('store: /api/inbox/count + ws `inbox` set the counts; a stopped runtime drops its count', () => {
    const empty: Data = { agents: {}, tasks: [], events: [], firstSeen: [], repos: {}, runtimes: {}, gates: {}, conflicts: {}, projects: [], inbox: {} };
    const head = { chip: 'blocked', phase: 'waiting', next: 'open-inbox' } as const;
    const d1 = { ...empty, ...reduceMessage(empty, { type: 'inbox', officeId: 'o1', count: 4, head, asking: ['shop-dev'] }) };
    expect(d1.inbox).toEqual({ o1: { n: 4, asking: ['shop-dev'] } });
    const d2 = { ...d1, ...reduceMessage(d1, { type: 'inbox', officeId: 'o1', count: 3, head }) };
    expect(d2.inbox).toEqual({ o1: { n: 3 } });
    const d3 = { ...d2, ...reduceMessage(d2, { type: 'harness-runtime', officeId: 'o1', runtime: { officeId: 'o1', state: 'stopped', prefix: 'x', planner: 'noop' } }) };
    expect(d3.inbox).toEqual({});
  });

  it('the list is made of the same items: each item when loaded, else one count row; Space zooms into a project with items', () => {
    const item: InboxItem = { id: 'escalated:g1', kind: 'goal-escalated', risk: 'high', since: 1, what: msg('inbox.escalated', { goal: 'Add a greet() helper' }), ifIgnored: msg('inbox.ignoreGoal'), link: { kind: 'goal', id: 'g1' } };
    const list = [{ officeId: 'o1', n: 2 }, { officeId: 'o3', n: 1 }];
    expect(inboxEntries(list, { o1: [item, { ...item, id: 'failed:permission', kind: 'task-failed' }] }).map((e) => e.key)).toEqual(['o1:escalated:g1', 'o1:failed:permission', 'o3:count']);
    const html = withLang('en', () => renderToStaticMarkup(createElement(InboxRow, { item, officeId: 'o1', project: 'shop', now: 61_000 })));
    expect(html).toContain('Add a greet() helper — stuck');
    expect(html).toContain('Stuck');
    expect(html).toContain('shop');
    expect(withLang('ko', () => renderToStaticMarkup(createElement(InboxRow, { item, officeId: 'o1', now: 61_000 })))).toContain('막혔어요');
    expect(oldestWaitingOffice({}, {}, { o1: { n: 0 }, o3: { n: 2 } })).toBe('o3');
  });

  it('phone: the part of the inbox the approval / needs-a-human rows do not show gets its own row', () => {
    const m = phoneModel({}, { o1: { gatesPending: 1 } }, [T('h', { status: 'failed', attention: 'needs-human' })], { o1: { n: 4 } });
    expect(m.waitingN).toBe(4);
    expect(m.more).toEqual([{ officeId: 'o1', name: 'o1', n: 2 }]);
    expect(en['rm.inboxMore']).toBeTruthy();
    expect(ko['rm.inboxName']).toBe('확인할 것 {n}개');
  });
});

describe('qa-28 N1: a chat goal shows its first line, never the acceptance criteria', () => {
  it('goalTitle = the first non-empty line', () => {
    expect(goalTitle(CHAT_GOAL)).toBe('Add a greet() helper');
    expect(goalTitle('\n  spaced   out  \nmore')).toBe('spaced out');
  });

  it('goal panel, Master tag (blockGoal), goal-done card use the display title — also for tasks stored without one', () => {
    const legacy = { id: 'plan-g1', goal: CHAT_GOAL };
    const tasks = [T('plan-g1', { kind: 'plan', status: 'done', goal: CHAT_GOAL, goalBatch: legacy }), T('a', { status: 'done', goal: 'Write greet()', goalBatch: legacy, endedAt: 9 })];
    expect(currentBatch(tasks)?.goal).toBe('Add a greet() helper');
    expect(blockGoal(tasks)?.title).toBe('Add a greet() helper');
    expect(goalPanel(tasks)?.title).toBe('Add a greet() helper');
    expect(doneGoals(tasks)[0]?.goal).toBe('Add a greet() helper');
    // the server's stored title wins
    const titled = tasks.map((x) => ({ ...x, goalBatch: { ...legacy, title: 'Greet helper' } }));
    expect(currentBatch(titled)?.goal).toBe('Greet helper');
  });

  it('a plan / replan title stored by an older build is rebuilt from the first line (in the app language)', () => {
    const old = T('plan-g1', { kind: 'plan', goal: CHAT_GOAL, title: `Plan: ${CHAT_GOAL.replace(/\s+/g, ' ')}`.slice(0, 120) });
    expect(withLang('en', () => localizeTask(old).title)).toBe('Plan: Add a greet() helper');
    expect(withLang('ko', () => localizeTask({ ...old, kind: 'replan', title: '다시 계획: Add a greet() helper Acceptance criteria…' }).title)).toBe('다시 계획: Add a greet() helper');
    // a user's task keeps its own title
    const mine = T('u', { title: 'Plan: my words', goal: 'x\ny' });
    expect(localizeTask(mine)).toBe(mine);
  });
});

describe('qa-28 N4: an owns violation is its own status, not "merge failed"', () => {
  it('stopped outside its area (KO/EN); a real merge conflict still reads merge failed', () => {
    const owns = T('o', { status: 'failed', attention: 'gate-failed', branch: 'oma/o', test: { ok: true, command: 't', code: 0, tail: '', ms: 1 }, reasonMsg: { code: 'task.ownsViolation', params: { files: 'docs/x.md' } } });
    const st = taskTimeline(owns).find((s) => s.state === 'failed')!;
    expect(st.outside).toBe(true);
    expect(withLang('en', () => failedStepWord(st))).toBe('Stopped: changed files outside its area');
    expect(withLang('ko', () => failedStepWord(st))).toBe('맡은 영역 밖 파일을 바꿔서 멈췄어요');
    expect(withLang('en', () => failedStepWord(st))).not.toBe(en['tb.stMergeFail']);
    const conflict = T('c', { status: 'failed', attention: 'merge-conflict', branch: 'oma/c' });
    expect(withLang('en', () => failedStepWord(taskTimeline(conflict).find((s) => s.state === 'failed')!))).toBe('Merge failed');
  });
});

describe('qa-28 N5: adapter status words follow the UI language', () => {
  it('the herdr "waiting on approval/question" detail reads English in the EN UI, Korean in KO', () => {
    expect(withLang('en', () => detailText(ADAPTER_DETAIL.herdrBlocked))).toBe(en['ad.herdrBlocked']);
    expect(withLang('ko', () => detailText(ADAPTER_DETAIL.herdrBlocked))).toBe(ko['ad.herdrBlocked']);
    expect(withLang('en', () => detailText(ADAPTER_DETAIL.noModels))).toBe('No models loaded');
    // free text passes through
    expect(detailText('npm test')).toBe('npm test');
  });

  it('every adapter wire code has a UI string in both languages', () => {
    for (const k of Object.keys(ADAPTER_DETAIL)) {
      expect(en[`ad.${k}` as Key], k).toBeTruthy();
      expect(ko[`ad.${k}` as Key], k).toBeTruthy();
    }
  });
});
