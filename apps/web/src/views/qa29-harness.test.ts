import { describe, expect, it } from 'vitest';
import type { Gate, ProgressEvent, Task } from '@oma/shared';
import { doneGoals } from './goalDone.ts';
import { eventText } from '../universe/MasterCards.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, msgText, setLang } from '../i18n/index.ts';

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
const gate = (status: Gate['status']): Gate => ({ id: 'g', office: 'o1', kind: 'merge-main', taskIds: ['a'], summary: '', status, createdAt: 1 });

describe('qa-29 N7: "finished" only after the merge into the project is approved', () => {
  const batch = { id: 'g1', goal: 'Add a greet() helper' };
  const tasks = [T('a', { goalBatch: batch, status: 'done', endedAt: 5, mergedAs: 'abc' })];

  it('merged into the integration branch but not approved → waiting (its own key, opens the approval); approved → done', () => {
    expect(doneGoals(tasks, { o1: [gate('pending')] })).toEqual([{ officeId: 'o1', key: 'o1:g1:1:waiting', goal: 'Add a greet() helper', taskId: 'a', waiting: true }]);
    expect(doneGoals(tasks)).toMatchObject([{ waiting: true }]); // gates not known yet: not "done" either
    expect(doneGoals(tasks, { o1: [gate('approved')] })).toEqual([{ officeId: 'o1', key: 'o1:g1:1', goal: 'Add a greet() helper', taskId: 'a' }]);
    // no worktree / nothing merged (e.g. a non-git folder) → done right away as before
    expect(doneGoals([T('a', { goalBatch: batch, status: 'done', endedAt: 5 })])).toEqual([{ officeId: 'o1', key: 'o1:g1:1', goal: 'Add a greet() helper', taskId: 'a' }]);
    expect(withLang('ko', () => ko['gd.waiting'].replace('{goal}', 'x'))).toBe('일은 끝났고 합치기 승인을 기다려요: x');
  });

  it('the chat goal line says it waits for the approval while it does', () => {
    const e = (data: Record<string, unknown>): ProgressEvent => ({ id: 'goal:g1', kind: 'goal.done', at: 1, firstAt: 1, data });
    withLang('en', () => {
      expect(eventText(e({ criteriaPassed: 1, criteria: 1, mergeWaiting: true }))).toBe('Work finished. Waiting for your approval to add it to the project (1 of 1 checks met)');
      expect(eventText(e({ criteriaPassed: 1, criteria: 1 }))).toBe('Goal finished (1 of 1 checks met)');
    });
    withLang('ko', () => expect(eventText(e({ criteriaPassed: 1, criteria: 1, mergeWaiting: true }))).toContain('합치기 승인을 기다려요'));
  });
});

describe('qa-29 N5 / C4 / B2 copy', () => {
  it('an untracked file in the way is named in plain words (no git text)', () => {
    const m = { code: 'wt.untrackedInTheWay', params: { files: 'src/app.ts' } } as const;
    withLang('en', () => expect(msgText(m as never)).toBe("your project folder has a file with the same name that isn't recorded yet: src/app.ts — move or delete it, then approve again"));
    withLang('ko', () => expect(msgText(m as never)).toContain('src/app.ts'));
  });
  it('the D78 confirm no longer blames an agent for a change the user made', () => {
    expect(en['rc.confirm']).not.toContain('An agent may have made the change');
    expect(en['rc.confirm']).toContain("If you didn't make this change yourself");
    expect(ko['rc.confirm']).toContain('직접 바꾼 게 아니라면');
  });
  it('leftovers kept / dirty folder copy exists in both languages', () => {
    withLang('en', () => expect(msgText({ code: 'fail.kept', params: { n: 2, branch: 'oma/leftover-a' } } as never)).toContain('oma/leftover-a'));
    withLang('ko', () => expect(msgText({ code: 'fail.why.dirty', params: {} } as never)).toContain('작업 폴더'));
  });
});
