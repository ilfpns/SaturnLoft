import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentKind } from '@oma/shared';
import { AgentPill, Label, More, Notice, readMore, Seg, StatusDot, StatusPill, TONE_GLYPH, toneOf, writeMore } from './components/ui.tsx';
import { useStore } from './store.ts';
import { en } from './i18n/en.ts';
import { ko } from './i18n/ko.ts';
import { setLang } from './i18n/index.ts';

/** node 환경용 작은 localStorage */
function fakeStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('toneOf (agent status → screen tone)', () => {
  it('maps every agent kind to one of six tones', () => {
    const want: Record<AgentKind, string> = {
      tool: 'work',
      writing: 'work',
      thinking: 'think',
      'waiting-user': 'wait',
      error: 'err',
      idle: 'rest',
      online: 'rest',
      offline: 'rest',
      done: 'done',
    };
    for (const [k, tone] of Object.entries(want)) expect(toneOf(k as AgentKind), k).toBe(tone);
  });
});

describe('StatusPill / StatusDot (colour + glyph + word)', () => {
  it('pill always carries the glyph tile and the word', () => {
    const out = html(createElement(StatusPill, { tone: 'wait', children: 'Waiting' }));
    expect(out).toContain('class="st st-wait"');
    expect(out).toContain(`<svg class="glyph g-${TONE_GLYPH.wait}"`);
    expect(out).toContain('Waiting');
    expect(out).toContain('--c:var(--st-wait)');
  });
  it('agent pill uses the plain-language word (terms table)', () => {
    setLang('en', false);
    try {
      expect(html(createElement(AgentPill, { status: 'tool' }))).toContain('>working<');
      expect(html(createElement(AgentPill, { status: 'error' }))).toContain('>failing<');
      expect(html(createElement(AgentPill, { status: 'idle' }))).toContain('>sleeping<');
    } finally {
      setLang('ko', false);
    }
    // brief-30 §7: the chip word is English in every language; screen readers get the UI language
    expect(html(createElement(AgentPill, { status: 'error' }))).toContain('aria-label="막힘"');
    expect(html(createElement(AgentPill, { status: 'done' }))).toContain('done</span>');
    expect(html(createElement(AgentPill, { status: 'waiting-user' }))).toContain('aria-label="응답 대기"');
  });
  it('a dot without a neighbouring word gets an accessible label', () => {
    expect(html(createElement(StatusDot, { tone: 'err' }))).toContain('aria-hidden="true"');
    const labelled = html(createElement(StatusDot, { tone: 'err', label: 'Stuck' }));
    expect(labelled).toContain('aria-label="Stuck"');
    expect(labelled).toContain('role="img"');
  });
});

describe('Notice', () => {
  it('renders title, optional sub line and one action', () => {
    const out = html(createElement(Notice, { tone: 'err', title: 'Got stuck', sub: '3 tests failed', action: createElement('button', { className: 'btn sm' }, 'View') }));
    expect(out).toContain('class="notice"');
    expect(out).toContain('notice-sub');
    expect(out).toContain('class="btn sm"');
  });
  it('omits an empty sub line (no "—" rows)', () => {
    expect(html(createElement(Notice, { tone: 'wait', title: 'x', sub: '' }))).not.toContain('notice-sub');
  });
});

describe('More (details, remembered per screen)', () => {
  const g = globalThis as { localStorage?: Storage };
  let saved: Storage | undefined;
  beforeEach(() => {
    saved = g.localStorage;
    g.localStorage = fakeStorage();
  });
  afterEach(() => {
    g.localStorage = saved;
  });

  it('reads and writes oma.more.<screen>', () => {
    expect(readMore('agent')).toBe(false);
    writeMore('agent', true);
    expect(g.localStorage!.getItem('oma.more.agent')).toBe('1');
    expect(readMore('agent')).toBe(true);
    expect(readMore('control')).toBe(false);
    writeMore('agent', false);
    expect(readMore('agent')).toBe(false);
  });
  it('closed: summary only (body not rendered); open: body rendered', () => {
    const closed = html(createElement(More, { screen: 'x', title: 'More — usage', children: createElement('p', null, 'BODY') }));
    expect(closed).toContain('<details class="more"');
    expect(closed).toContain('More — usage');
    expect(closed).not.toContain('BODY');
    writeMore('x', true);
    const open = html(createElement(More, { screen: 'x', title: 'More', end: true, children: createElement('p', null, 'BODY') }));
    expect(open).toContain('open=""');
    expect(open).toContain('more-end');
    expect(open).toContain('BODY');
  });
});

describe('Seg (single choice, keyboard)', () => {
  it('is a radio group with one checked, tabbable item and counts', () => {
    const out = html(
      createElement(Seg<'all' | 'attention'>, {
        label: 'Filter',
        value: 'attention',
        onChange: () => {},
        items: [
          { value: 'all', label: 'All', count: 10 },
          { value: 'attention', label: 'Needs you', count: 2 },
        ],
      }),
    );
    expect(out).toContain('role="radiogroup"');
    expect(out).toContain('aria-label="Filter"');
    expect(out.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(out.match(/tabindex="0"/g)).toHaveLength(1);
    expect(out).toContain('Needs you<span class="segc-n"> 2</span>');
  });
});

describe('Label', () => {
  it('renders the small uppercase label class', () => {
    expect(html(createElement(Label, { children: 'Recent activity' }))).toBe('<p class="lbl">Recent activity</p>');
  });
});

describe('terms table (brief-10 §3-15)', () => {
  it('uses the plain words in both languages', () => {
    expect([en['tab.graph'], ko['tab.graph']]).toEqual(['Tasks', '작업']);
    expect([en['st.tool'], ko['st.tool']]).toEqual(['working', 'working']);
    expect([en['status.errorShort'], ko['status.errorShort']]).toEqual(['failing', 'failing']);
    expect([en['st.idle'], ko['st.idle']]).toEqual(['sleeping', 'sleeping']);
    expect([en['st.done'], ko['st.done']]).toEqual(['done', 'done']);
    expect([en['att.context'], ko['att.context']]).toEqual(['Long conversation', '대화가 길어요']);
    expect([en['gate.title'], ko['gate.title']]).toEqual(['Approvals', '승인']);
    expect([en['src.stopped'], ko['src.stopped']]).toEqual(['Not running', '꺼져 있어요']);
  });
});

describe('dashboard filter (top-bar attention pill)', () => {
  it('openAttention switches to the dashboard with the attention filter', () => {
    useStore.setState({ view: 'office', dashFilter: 'all' });
    useStore.getState().openAttention();
    expect(useStore.getState().view).toBe('dashboard');
    expect(useStore.getState().dashFilter).toBe('attention');
    useStore.getState().setDashFilter('working');
    expect(useStore.getState().dashFilter).toBe('working');
  });
});
