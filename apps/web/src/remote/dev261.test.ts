import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { msg, type AgentState, type Gate, type InboxItem, type Task } from '@oma/shared';
import { RemoteHome } from './RemoteHome.tsx';
import { useStore } from '../store.ts';
import { gateRoute } from '../views/gateRoute.ts';
import { InboxRow, inboxRowTitle } from '../views/InboxRow.tsx';
import { getLang, setLang, t } from '../i18n/index.ts';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const office = { id: 'o1', name: 'shop', path: '/shop' };
const A = (id: string): AgentState => ({ id, name: id, source: 'claude-code', status: 'idle', lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office });

describe('dev2-61 N2: the phone\'s card for a task that needs me says why', () => {
  it('a test that could not run (needs-human) shows the plain reason and where to act', () => {
    const task = { id: 'g1', title: '인사 함수를 추가해 주세요', deps: [], status: 'failed', attention: 'needs-human', office: 'o1', createdAt: 1, endedAt: 2, reasonMsg: msg('task.testCantRun', { tool: 'pnpmq' }), reason: 'x' } as Task;
    const init = useStore.getInitialState() as unknown as { tasks: Task[]; agents: Record<string, AgentState> };
    const before = { tasks: init.tasks, agents: init.agents };
    init.tasks = [task];
    init.agents = { a: A('a') };
    try {
      const html = withLang('ko', () => renderToStaticMarkup(createElement(RemoteHome))).replace(/<wbr\/>/g, '');
      expect(html).toContain('rm-human');
      expect(html).toContain('테스트를 돌리지 못했어요: pnpmq를 찾지 못했어요');
      expect(html).toContain('노트북의 작업 화면에서 다시 시도하거나 작업을 빼 주세요.');
    } finally {
      init.tasks = before.tasks;
      init.agents = before.agents;
    }
  });
});

describe('dev2-61 N4: no raw "oma/integration → main"', () => {
  it('a merge into the project reads in plain words; push / PR keep their branches', () => {
    const d = { from: 'oma/integration', to: 'main', files: [], tests: [], reviews: [] } as unknown as Gate['detail'];
    expect(withLang('ko', () => gateRoute({ kind: 'merge-main', detail: d }))).toBe('합칠 작업 → 프로젝트');
    expect(withLang('en', () => gateRoute({ kind: 'merge-main', detail: d }))).toBe('Finished work → your project');
    expect(gateRoute({ kind: 'push', detail: { ...d!, to: 'origin/main' } })).toBe('oma/integration → origin/main');
    expect(gateRoute({ kind: 'merge-main' })).toBeUndefined();
  });
});

describe('dev2-61 N5 / N6: cosmetics', () => {
  it('the mobile page link and the fold are not the same words; the phone help item has no "단축키"', () => {
    expect(ko['ph.howBtn']).not.toBe(ko['ph.learn']);
    expect(en['ph.howBtn']).not.toBe(en['ph.learn']);
    expect(ko['tour.help.phone']).not.toContain('단축키');
    expect(en['tour.help.phone']).not.toMatch(/shortcuts/i);
    expect(withLang('ko', () => t('shell.helpPhone'))).toBe('도움말');
    expect(withLang('en', () => t('shell.helpPhone'))).toBe('Help');
  });

  it('a failed row says "실패했어요" once (tag), the title is the task', () => {
    const item: InboxItem = { id: 'failed:t1', kind: 'task-failed', risk: 'medium', since: 1, what: msg('inbox.failedOne', { title: '인사 함수를 추가해 주세요' }), taskIds: ['t1'] } as InboxItem;
    expect(inboxRowTitle(item)).toBe('인사 함수를 추가해 주세요');
    const html = withLang('ko', () => renderToStaticMarkup(createElement(InboxRow, { item, officeId: 'o1', now: 2 })));
    expect(html.match(/실패했어요/g)).toHaveLength(2); // the tag, and the full line in the tooltip only
    expect(html).toContain('title="인사 함수를 추가해 주세요: 실패했어요"');
    const many: InboxItem = { ...item, what: msg('inbox.failedMany', { n: 2 }) };
    expect(withLang('ko', () => inboxRowTitle(many))).toBe('작업 2개\u00a0· 같은 이유');
    expect(withLang('en', () => inboxRowTitle(many))).toBe('2 tasks\u00a0· same reason');
  });

  it('no dash in the new strings', () => {
    for (const k of ['gate.routeMerge', 'ph.howBtn', 'tour.help.phone', 'ib.failedMany'] as const) for (const lang of ['ko', 'en'] as const) expect(withLang(lang, () => t(k)), k).not.toMatch(/—| - /);
  });
});
