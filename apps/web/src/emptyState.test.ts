import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentState } from '@oma/shared';
import { stationEmpty } from './offices.ts';
import { cpuCores } from './views/dashboardModel.ts';
import { usageCells } from './components/panel/parts.tsx';
import { DisconnectedBanner, EmptyState } from './components/EmptyState.tsx';
import { NotRepoCard } from './components/NotRepo.tsx';
import { en } from './i18n/en.ts';
import { ko } from './i18n/ko.ts';
import { getLang, setLang } from './i18n/index.ts';

const NOW = 100 * 60_000;
const A = (id: string, extra: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'webhook', status: 'idle', lastTs: NOW, tokens: { in: 0, out: 0 }, log: [], ...extra });

describe('stationEmpty (welcome card)', () => {
  it('shows only when loaded, connected and no visible agent', () => {
    expect(stationEmpty({ loaded: true, connected: true, agents: {} }, NOW)).toBe(true);
    expect(stationEmpty({ loaded: true, connected: true, agents: { a: A('a') } }, NOW)).toBe(false);
  });
  it('never shows while disconnected or before the first snapshot (keeps last data instead)', () => {
    expect(stationEmpty({ loaded: true, connected: false, agents: {} }, NOW)).toBe(false);
    expect(stationEmpty({ loaded: false, connected: true, agents: {} }, NOW)).toBe(false);
  });
});

describe('cpuCores', () => {
  it('turns percent-of-one-core into cores with one decimal', () => {
    expect(cpuCores(461)).toBe('4.6');
    expect(cpuCores(35)).toBe('0.3');
    expect(cpuCores(0)).toBe('0.0');
  });
});

describe('usageCells (hide rows without data)', () => {
  it('webhook agent without usage or tokens reports nothing', () => {
    expect(usageCells(A('w'))).toEqual({ context: false, tokens: false, cost: false });
  });
  it('tokens show from the fallback counter alone', () => {
    expect(usageCells(A('w', { tokens: { in: 5, out: 1 } }))).toEqual({ context: false, tokens: true, cost: false });
  });
  it('usage without a context window hides the context cell', () => {
    const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 1 } as AgentState['usage'];
    expect(usageCells(A('c', { usage }))).toEqual({ context: false, tokens: true, cost: false });
    // dollars only for API-key agents (qa-19 B8)
    expect(usageCells(A('k', { source: 'api', usage }))).toEqual({ context: false, tokens: true, cost: true });
  });
});

describe('welcome card / disconnected banner copy', () => {
  it('renders in both languages and never mentions the dev-only command', () => {
    const before = getLang();
    try {
      for (const lang of ['en', 'ko'] as const) {
        setLang(lang, false);
        const html = renderToStaticMarkup(createElement('div', null, createElement(EmptyState), createElement(DisconnectedBanner)));
        const cat = lang === 'en' ? en : ko;
        expect(html).toContain(cat['empty.title']);
        expect(html).toContain('<code>npx saturnloft</code>');
        expect(html).toContain('href="https://github.com/');
        expect(html).not.toContain('pnpm dev');
      }
    } finally {
      setLang(before, false);
    }
  });
  it('no catalog string tells users to run pnpm dev, and "control panel" means only the main agent panel', () => {
    for (const [k, v] of Object.entries(en)) {
      expect(v.includes('pnpm dev'), k).toBe(false);
      if (/control panel/i.test(v)) expect(k).toBe('cp.label');
    }
    for (const [k, v] of Object.entries(ko)) {
      expect(v.includes('pnpm dev'), k).toBe(false);
      expect(v.includes('제어 패널'), k).toBe(false);
    }
  });
});

describe('Tasks empty state for a folder that isn\'t a git repository root (qa-25 N2, onb-3 U2)', () => {
  const render = (info: Parameters<typeof NotRepoCard>[0]['info']) => renderToStaticMarkup(createElement(NotRepoCard, { info, officeId: 'o1', onNext: () => undefined }));
  it('says so up front in EN/KO and offers "Start a change history" — no setup button, no full path, no terminal command up front', () => {
    const before = getLang();
    try {
      for (const [lang, cat] of [['en', en], ['ko', ko]] as const) {
        setLang(lang, false);
        const html = render({ root: '/Users/me/notes', notRepo: 'none' });
        expect(html).toContain(cat['tg.notRepoTitle'].replace(/'/g, '&#x27;'));
        expect(html).toContain(cat['tg.notRepoBody'].replace(/'/g, '&#x27;'));
        expect(html).toContain(`>${cat['gi.make']}</button>`);
        expect(html).not.toContain('/Users/me/notes');
        expect(html).not.toContain('<code>git init</code>');
        expect(html).not.toContain(cat['tg.setupHarness']);
      }
      setLang('ko', false);
      expect(ko['tg.notRepoBody']).toBe('이 폴더는 git 저장소가 아니에요. 에이전트 팀은 git 저장소에서만 연결할 수 있어요.');
      expect(en['tg.notRepoBody']).toBe("This folder isn't a git repository — an agent team needs one.");
    } finally {
      setLang(before, false);
    }
  });
  it('a subfolder of a repository: the reason, then the server short answer (no history button)', () => {
    const before = getLang();
    try {
      setLang('en', false);
      const html = render({ root: '/r/app/pkg', notRepo: 'subfolder', repoTop: '/r/app' });
      expect(html).toContain(en['tg.subfolderBody'].replace(/'/g, '&#x27;'));
      expect(html).not.toContain(en['gi.make']);
    } finally {
      setLang(before, false);
    }
  });
});
