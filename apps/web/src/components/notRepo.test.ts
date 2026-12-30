import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HarnessStatus } from '@oma/shared';

const fetchHarness = vi.fn<(id: string) => Promise<Partial<HarnessStatus>>>();
vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), fetchHarness: (id: string) => fetchHarness(id) }));

const { cachedNotRepo, loadNotRepo, noteHarnessStatus, notRepoOf, resetNotRepoCache } = await import('./NotRepo.tsx');
const { Step2Todo } = await import('../universe/GettingStarted.tsx');
const { getLang, setLang } = await import('../i18n/index.ts');
const { en } = await import('../i18n/en.ts');
const { ko } = await import('../i18n/ko.ts');

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetNotRepoCache();
  fetchHarness.mockReset();
});

describe('dev3-45: not-repo answer shared by Assign / Getting started / wizard', () => {
  it('notRepoOf keeps only what the message needs', () => {
    expect(notRepoOf({ root: '/n', notRepo: 'none' })).toEqual({ root: '/n', notRepo: 'none' });
    expect(notRepoOf({ root: '/r/a', notRepo: 'subfolder', repoTop: '/r' })).toEqual({ root: '/r/a', notRepo: 'subfolder', repoTop: '/r' });
    expect(notRepoOf({ root: '/r' })).toBeUndefined();
  });
  it('one request per office, cached; "Check again" asks again; the wizard / Tasks answer fills the cache', async () => {
    fetchHarness.mockResolvedValue({ root: '/n', notRepo: 'none' });
    loadNotRepo('o1');
    loadNotRepo('o1'); // in flight → no second request
    await flush();
    loadNotRepo('o1'); // cached → none
    expect(fetchHarness).toHaveBeenCalledTimes(1);
    expect(cachedNotRepo('o1')).toEqual({ root: '/n', notRepo: 'none' });
    fetchHarness.mockResolvedValue({ root: '/n' });
    loadNotRepo('o1', true);
    await flush();
    expect(fetchHarness).toHaveBeenCalledTimes(2);
    expect(cachedNotRepo('o1')).toBeNull();
    noteHarnessStatus('o2', { root: '/x', notRepo: 'none' });
    loadNotRepo('o2');
    expect(fetchHarness).toHaveBeenCalledTimes(2);
  });
});

describe('dev3-45: Getting started step 2 for a non-repo folder', () => {
  let before = getLang();
  beforeEach(() => {
    before = getLang();
  });
  afterEach(() => setLang(before, false));
  const html = (info: Parameters<typeof Step2Todo>[0]['info']) =>
    renderToStaticMarkup(createElement(Step2Todo, { info, checking: false, onRecheck: () => undefined, disabled: false, onTurnOn: () => undefined }));

  it('shows the short reason, the git init hint and Check again instead of "Turn on" (EN/KO)', () => {
    for (const [lang, cat] of [['en', en], ['ko', ko]] as const) {
      setLang(lang, false);
      const out = html({ root: '/n', notRepo: 'none' });
      expect(out).toContain(cat['gs.s2notRepo'].replace(/'/g, '&#x27;'));
      expect(out).toContain('<code>git init</code>');
      expect(out).toContain(cat['hd.recheck']);
      expect(out).not.toContain(cat['gs.s2do']);
    }
    expect(ko['gs.s2notRepo']).toBe('git 저장소가 아니라 연결할 수 없어요');
    expect(en['gs.s2notRepo']).toBe("Not a git repository — can't connect a team");
    for (const k of ['gs.s2notRepo', 'gs.s2subfolder'] as const) expect(ko[k]).not.toMatch(/이\(가\)|을\(를\)|은\(는\)/);
  });
  it('a repository folder keeps the Turn on button', () => {
    setLang('en', false);
    const out = html(undefined);
    expect(out).toContain(`>${en['gs.s2do']}</button>`);
    expect(out).not.toContain('git init');
  });
  it('a subfolder points at the top folder', () => {
    setLang('en', false);
    const out = html({ root: '/r/a', notRepo: 'subfolder', repoTop: '/r' });
    expect(out).toContain(en['gs.s2subfolder'].replace(/'/g, '&#x27;'));
    expect(out).toContain('<code>/r</code>');
  });
});
