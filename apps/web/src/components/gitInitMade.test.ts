import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitInitResult, HarnessStatus } from '@oma/shared';

// qa-29 B5: "Start a change history" in one surface updates every surface without a reload
const fetchHarness = vi.fn<(id: string) => Promise<Partial<HarnessStatus>>>();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), fetchHarness: (id: string) => fetchHarness(id) }));

const { cachedNotRepo, loadNotRepo, resetNotRepoCache } = await import('./NotRepo.tsx');
const { GitInitMade, noteGitInitMade, noteGitInitUndone, resetGitInitMade } = await import('./GitInit.tsx');
const { Step2Todo } = await import('../universe/GettingStarted.tsx');
const { getLang, setLang } = await import('../i18n/index.ts');
const { ko } = await import('../i18n/ko.ts');
const { en } = await import('../i18n/en.ts');

const flush = () => new Promise((r) => setTimeout(r, 0));
const R: GitInitResult = { ok: true, commit: 'c0ffee', files: 2, excludedCount: 1, undoable: true };
const before = getLang();

beforeEach(() => {
  resetNotRepoCache();
  resetGitInitMade();
  fetchHarness.mockReset();
  setLang('ko', false);
});
afterEach(() => setLang(before, false));

const step2 = () => {
  const info = cachedNotRepo('o1') ?? undefined;
  return renderToStaticMarkup(createElement(Step2Todo, { info, officeId: 'o1', disabled: false, onTurnOn: () => undefined }));
};

describe('qa-29 B5: a change history made anywhere updates every surface', () => {
  it('success re-reads the shared not-repo answer at once: Getting set up drops the offer and shows the next step', async () => {
    fetchHarness.mockResolvedValue({ root: '/n', notRepo: 'none' });
    loadNotRepo('o1');
    await flush();
    expect(step2()).toContain(ko['gi.make']); // the offer
    expect(step2()).toContain(ko['gs.s2notRepo']);

    fetchHarness.mockResolvedValue({ root: '/n' }); // the server now sees a repository
    noteGitInitMade('o1', R, 'mc'); // made from the Master panel
    await flush();
    expect(fetchHarness).toHaveBeenCalledTimes(2); // forced, not served from the cache
    expect(cachedNotRepo('o1')).toBeNull();
    const html = step2();
    expect(html).not.toContain(ko['gi.make']); // no second offer
    expect(html).not.toContain(ko['gs.s2notRepo']); // no stale "not a git repository"
    expect(html).toContain('바뀐 내용 기록을 만들었어요');
    expect(html).toContain(ko['gi.doneNext']);
    expect(html).toContain(ko['gi.undo']);
    expect(html).toContain(ko['gs.s2do']); // "에이전트 팀 연결하기"
  });

  it('undo puts the offer back everywhere; nothing is shown for a folder where no history was made here', async () => {
    fetchHarness.mockResolvedValue({ root: '/n' });
    noteGitInitMade('o1', R);
    await flush();
    expect(renderToStaticMarkup(createElement(GitInitMade, { officeId: 'o2' }))).toBe('');
    fetchHarness.mockResolvedValue({ root: '/n', notRepo: 'none' });
    noteGitInitUndone('o1');
    await flush();
    expect(cachedNotRepo('o1')).toEqual({ root: '/n', notRepo: 'none' });
    expect(renderToStaticMarkup(createElement(GitInitMade, { officeId: 'o1' }))).toBe('');
    const html = step2();
    expect(html).toContain(ko['gi.undone']); // the offer says the history was removed
    expect(html).toContain(ko['gi.make']);
  });

  it('no undo link once the history is no longer ours alone; copy in both languages', async () => {
    fetchHarness.mockResolvedValue({ root: '/n' });
    noteGitInitMade('o1', { ...R, undoable: false });
    await flush();
    expect(renderToStaticMarkup(createElement(GitInitMade, { officeId: 'o1' }))).not.toContain(ko['gi.undo']);
    expect(en['gi.doneNext']).toBeTruthy();
    expect(ko['gi.doneNext']).not.toMatch(/이\(가\)|을\(를\)|merge|push/);
  });
});
