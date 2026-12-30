import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DASH_N, expandSlice, foldSleeping, loadExpanded, saveExpanded, SLEEP_FOLD } from './expand.ts';
import { MoreRow } from './ExpandList.tsx';
import { ko } from '../../i18n/ko.ts';
import { getLang, setLang } from '../../i18n/index.ts';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('brief-30 §45 ② dashboard lists: first N + "+N more" (dev-80)', () => {
  it('N per list: agents 6 · waiting 5 · activity 8; folding 3+ sleeping', () => {
    expect(DASH_N).toEqual({ agents: 6, waiting: 5, activity: 8 });
    expect(SLEEP_FOLD).toBe(3);
  });
  it('shows the first N and counts the rest; expanded or short lists show everything', () => {
    expect(expandSlice(range(9), 6, false)).toEqual({ shown: [0, 1, 2, 3, 4, 5], rest: 3 });
    expect(expandSlice(range(9), 6, true)).toEqual({ shown: range(9), rest: 0 });
    expect(expandSlice(range(6), 6, false)).toEqual({ shown: range(6), rest: 0 });
    expect(expandSlice([], 5, false)).toEqual({ shown: [], rest: 0 });
  });
  it('sleeping agents fold into one line from 3 on, unless opened', () => {
    const rows = ['w1', 's1', 's2', 'w2', 's3'];
    const sleeping = (r: string) => r.startsWith('s');
    expect(foldSleeping(rows, sleeping, false)).toEqual({ rows: ['w1', 'w2'], folded: 3 });
    expect(foldSleeping(rows, sleeping, true)).toEqual({ rows, folded: 0 });
    expect(foldSleeping(['w1', 's1', 's2'], sleeping, false)).toEqual({ rows: ['w1', 's1', 's2'], folded: 0 });
  });
  it('the expanded state is kept on this device per list', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    expect(loadExpanded('waiting', store)).toBe(false);
    saveExpanded('waiting', true, store);
    expect(m.get('u.dash.expand.waiting')).toBe('1');
    expect(loadExpanded('waiting', store)).toBe(true);
    saveExpanded('waiting', false, store);
    expect(loadExpanded('waiting', store)).toBe(false);
  });
  it('the "+N more" row is a keyboard button with aria-expanded and aria-controls; nothing when there is nothing more', () => {
    const before = getLang();
    try {
      setLang('ko', false);
      const html = renderToStaticMarkup(createElement(MoreRow, { rest: 4, open: false, onToggle: () => undefined, controls: 'dh-now-list' }));
      expect(html).toContain('<button type="button" class="dh-more" aria-expanded="false" aria-controls="dh-now-list">');
      expect(html).toContain('+4개 더 보기');
      expect(renderToStaticMarkup(createElement(MoreRow, { rest: 0, open: true, onToggle: () => undefined, controls: 'x' }))).toContain(ko['dh.less']);
      expect(renderToStaticMarkup(createElement(MoreRow, { rest: 0, open: false, onToggle: () => undefined, controls: 'x' }))).toBe('');
    } finally {
      setLang(before, false);
    }
  });
});
