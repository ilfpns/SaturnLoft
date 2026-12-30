import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { msg, noTestCommand, ranTests, type Gate, type InboxItem, type Task } from '@oma/shared';
import { useStore } from '../store.ts';
import { waitingFor } from '../offices.ts';
import { MasterChatBox } from '../universe/MasterChat.tsx';
import { boardColumn, buildBoard, columnCount, goalTaskId } from './taskBoard.ts';
import { TaskBoard } from './TaskBoard.tsx';
import { InboxRow } from './InboxRow.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, msgText, setLang, t } from '../i18n/index.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const T = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status: 'queued', office: 'o1', createdAt: 1, ...over });
const gate = (tests: Gate['detail'] extends infer D ? (D extends { tests: infer X } ? X : never) : never, over: Partial<Gate> = {}): Gate =>
  ({
    id: 'merge-main-1',
    kind: 'merge-main',
    status: 'pending',
    taskIds: ['a'],
    createdAt: 1,
    summary: 's',
    detail: { from: 'oma/integration', to: 'main', commits: [], files: [{ path: 'x.md', added: 1, deleted: 0 }], tests, reviews: [] },
    ...over,
  }) as Gate;

// qa-29 shop: inbox 4 = protected-review + escalated goal + merge gate + 2 tasks failed for the same reason (one item)
const tasks = [
  T('pkg', { title: 'Bump the version', attention: 'protected-review', planGoalId: 'g1' }),
  T('hello', { status: 'failed', attention: 'needs-human', planGoalId: 'g1' }),
  T('sdk', { status: 'failed', attention: 'needs-human', planGoalId: 'g1' }),
  T('plan-g1', { kind: 'plan', status: 'done', planGoalId: 'g1', createdAt: 1 }),
  T('replan-g1', { kind: 'replan', status: 'done', planGoalId: 'g1', createdAt: 5 }),
];
const items: InboxItem[] = [
  { id: 'protected:pkg', kind: 'protected-review', risk: 'high', since: 1, what: msg('inbox.protected', { files: 'package.json', title: 'Bump the version' }), ifIgnored: msg('inbox.ignoreGoal'), taskIds: ['pkg'] },
  { id: 'escalated:g1', kind: 'goal-escalated', risk: 'high', since: 2, what: msg('inbox.escalated', { goal: 'Release prep' }), why: msg('inbox.escReplanCap'), ifIgnored: msg('inbox.ignoreGoal'), goalId: 'g1', link: { kind: 'goal', id: 'g1' } },
  { id: 'gate:merge-main-1', kind: 'merge-main', risk: 'medium', since: 3, what: msg('inbox.mergeMain', { n: 1 }), ifIgnored: msg('inbox.ignoreMerge'), link: { kind: 'gate', id: 'merge-main-1' }, taskIds: ['a'] },
  { id: 'failed:agent', kind: 'task-failed', risk: 'medium', since: 4, what: msg('inbox.failedMany', { n: 2 }), ifIgnored: msg('inbox.ignoreGoal'), count: 2, taskIds: ['hello', 'sdk'] },
];

describe('qa-29 N2: the Master footer and the Tasks approval column agree with the inbox', () => {
  afterEach(() => useStore.setState({ agents: {}, runtimes: {}, tasks: [], inbox: {} }));

  it('approval column: the protected-file task and the escalated goal are there, and it counts like the inbox (4)', () => {
    expect(boardColumn(tasks[0]!)).toBe('approval');
    expect(boardColumn(T('c', { attention: 'contract-review', status: 'pending' }))).toBe('approval');
    const board = buildBoard(tasks, [gate([{ taskId: 'a', ok: true, command: 'npm test', tail: '' }])], items);
    expect(board.columns.approval.map((x) => x.id)).toEqual(['pkg', 'hello', 'sdk']);
    expect(board.goals.map((g) => g.id)).toEqual(['escalated:g1']);
    // gate + protected + escalated goal + the two failed tasks as one item
    expect(columnCount(board, 'approval', items)).toBe(4);
    // without the items (phone / before they load) each card counts
    expect(columnCount(buildBoard(tasks, [gate([])]), 'approval')).toBe(4);
    expect(goalTaskId(tasks, 'g1')).toBe('replan-g1');
  });

  it('the board renders the escalated goal card and the count "4 tasks"', () => {
    const html = withLang('en', () => renderToStaticMarkup(createElement(TaskBoard, { tasks, gates: [gate([])], inbox: items, agents: {}, onOpen: () => undefined, onApprove: () => undefined, onReview: () => undefined })));
    expect(html).toContain('Release prep — stuck');
    expect(html).toContain('approval — 4 tasks');
  });

  it('Master footer "Waiting N" = the same number as the rail (inbox), not the queued chat messages', () => {
    useStore.setState({ inbox: { o1: { n: 4 } }, agents: {}, runtimes: {}, tasks: [] });
    expect(waitingFor({}, {}, 'o1', [], { o1: { n: 4 } }).n).toBe(4);
    // the footer line reads the same selector (SSR only sees the store's first state, so the number itself is checked live)
    expect(withLang('en', () => renderToStaticMarkup(createElement(MasterChatBox, { officeId: 'o1', goals: 1 })))).toMatch(/Goals 1\s· Waiting 0/);
  });
});

describe('qa-29 N6: no test command is not "tests 1/1 passed"', () => {
  const none = [{ taskId: 'a', ok: true, command: '', tail: '(테스트 명령 없음 — 통과로 봄)' }];
  it('ranTests / noTestCommand', () => {
    expect(ranTests(none)).toEqual([]);
    expect(noTestCommand(none)).toBe(true);
    expect(noTestCommand([])).toBe(false);
    expect(noTestCommand([...none, { taskId: 'b', ok: true, command: 'npm test', tail: '' }])).toBe(false);
  });

  it('board gate card and the Master merge card copy say "No test command" / "테스트 명령이 없어요"', () => {
    const render = () => renderToStaticMarkup(createElement(TaskBoard, { tasks: [], gates: [gate(none)], agents: {}, onApprove: () => undefined, onReview: () => undefined }));
    const enHtml = withLang('en', render);
    expect(enHtml).toContain('No test command');
    expect(enHtml).not.toContain('tests passed');
    expect(withLang('ko', render)).toContain('테스트 명령이 없어요');
    // the chat merge card shows mc.mergeNoChecks when no test ran (the server sends only tests that ran a command)
    expect(en['mc.mergeNoChecks']).toBe('No test command');
    expect(ko['mc.mergeNoChecks']).toBe('테스트 명령이 없어요');
    expect(withLang('en', () => msgText(msg('gate.summaryNoTests')))).toBe('No test command');
    expect(withLang('ko', () => msgText(msg('gate.summaryNoTests')))).toBe('테스트 명령이 없어요');
  });
});

describe('qa-29 C2: one merge wording, EN plural fixed', () => {
  it('inbox / Dashboard / popover / board ask the same question', () => {
    expect(withLang('en', () => msgText(msg('inbox.mergeMain', { n: 1 })))).toBe('Add to your project? · 1 change');
    expect(withLang('en', () => msgText(msg('inbox.mergeMain', { n: 3 })))).toBe('Add to your project? · 3 changes');
    expect(withLang('ko', () => msgText(msg('inbox.mergeMain', { n: 2 })))).toBe('프로젝트에 합칠까요? · 변경 2개');
    expect(withLang('en', () => t('dh.mergeAskN', { n: 1 }))).toBe(withLang('en', () => msgText(msg('inbox.mergeMain', { n: 1 }))));
    expect(withLang('ko', () => t('dh.mergeAskN', { n: 2 }))).toBe('프로젝트에 합칠까요? · 변경 2개');
    for (const k of ['dh.mergeAsk', 'tb.qMerge', 'mc.mergeTitle'] as const) {
      expect(en[k]).toBe('Add to your project?');
      expect(ko[k]).toBe('프로젝트에 합칠까요?');
    }
    expect(ko['dh.kMerge']).toBe('합치기 승인');
    expect(ko['dh.kMerge']).not.toContain('merge');
    const html = withLang('ko', () => renderToStaticMarkup(createElement(InboxRow, { item: items[2]!, officeId: 'o1', now: 10 })));
    expect(html).toContain('프로젝트에 합칠까요?');
    expect(html).toContain('합치기 승인');
  });
});
