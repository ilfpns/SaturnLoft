import { describe, expect, it } from 'vitest';
import { ADAPTER_DETAIL, SRV_KO, type AgentState } from '@oma/shared';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, setLang, t } from '../i18n/index.ts';
import { chipWord, type ChipKey } from '../universe/chips.ts';
import { homeModel, localWeek0 } from './dashboard/homeModel.ts';
import { OLD_WAIT_DAYS, splitOld } from './dashboard/expand.ts';
import { GOAL_NOTE_MS, liftOver, noteFits } from './GoalDone.tsx';
import type { OfficeSummary } from '../offices.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const HANGUL = /[가-힣]/;

/**
 * Strings another developer is editing right now (dev3-56 Master panel `mp.*`). They keep their dash until that task lands;
 * everything else in the KO catalogs is dash-free (dev2-51: the permission / question strings are done)
 */
// dev-88: nothing is skipped any more (the mp.* keys are dash-free too)
const SKIPPED = (_k: string) => false;

describe('dev-85 item 8: no dash phrasing in the KO UI strings', () => {
  it('ko.ts and the server KO catalog have no "—" (or a spaced " - " joiner between words)', () => {
    const bad = (cat: Record<string, string>) => Object.entries(cat).filter(([k, v]) => !SKIPPED(k) && (v.includes('—') || /[가-힣)] - [가-힣({]/.test(v))).map(([k]) => k);
    expect(bad(ko as Record<string, string>)).toEqual([]);
    expect(bad(SRV_KO as Record<string, string>)).toEqual([]);
  });
});

describe('dev-85 items 1/9: state words are Korean on KO screens, English stays', () => {
  const keys: ChipKey[] = ['working', 'planning', 'waiting', 'approval', 'failing', 'sleeping', 'queued', 'done'];
  it('chip words, header counters, panel / board / roster words', () => {
    expect(withLang('ko', () => keys.map(chipWord))).toEqual(['일하는 중', '계획 중', '기다리는 중', '승인 대기', '막힘', '쉬는 중', '순서 대기', '끝']);
    expect(withLang('en', () => keys.map(chipWord))).toEqual(['working', 'planning', 'waiting', 'approval', 'failing', 'sleeping', 'queued', 'done']);
    expect(withLang('ko', () => [t('topbar.working', { n: 0 }), t('topbar.waiting', { n: 0 }), t('topbar.errors', { n: 0 })])).toEqual(['일하는 중 0', '기다리는 중 0', '막힘 0']);
    for (const k of ['st.idle', 'st.thinking', 'st.tool', 'st.done', 'pane.idle', 'tb.stWorking', 'ez.grpRest', 'u.oResting', 'dash.fResting', 'blk.leadWorking'] as const) expect(ko[k], k).toMatch(HANGUL);
    expect(withLang('ko', () => t('dh.sleepFold', { word: chipWord('sleeping'), n: 21 }).replace(/\u00a0/g, ' '))).toBe('쉬는 중 21 · 펼치기');
    expect(SRV_KO['task.agentBusyWorking']).toBe('{name}: 일하는 중');
  });
  it('item 2: Dashboard titles are Korean in KO', () => {
    expect([ko['dh.cost'], ko['dh.done'], ko['dh.token'], ko['dh.projects'], ko['dh.todayDid']]).toEqual(['비용', '한 일', '토큰', '프로젝트', '오늘 한 일']);
    expect([en['dh.cost'], en['dh.done'], en['dh.token'], en['dh.projects'], en['dh.todayDid']]).toEqual(['Cost', 'Did', 'Token', 'Projects', 'Today Did']);
  });
});

const office = { id: 'o2', name: 'site', path: '/s' };
const NOW = new Date(2026, 11, 31, 10, 0, 0).getTime(); // Thursday
const mk = (id: string, status: AgentState['status'], extra: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'claude-code', status, lastTs: NOW, tokens: { in: 0, out: 0 }, log: [], office, ...extra });
const sum: OfficeSummary = { ...office, agentIds: ['dev'], total: 1, working: 1, waiting: 0, errors: 0 };

describe('dev-85 item 3: the Done card says the comparison in words and knows the week', () => {
  it('KO / EN sentences', () => {
    expect(withLang('ko', () => t('dh.dItemDown', { n: 213 }))).toBe('어제보다 213개 적어요');
    expect(withLang('ko', () => t('dh.dTaskUp', { n: 2 }))).toBe('어제보다 2개 많아요');
    expect(withLang('en', () => t('dh.dItemDown', { n: 213 }))).toBe('213 fewer than yesterday');
  });
  it('this week and the daily average count commits too (today included); unknown week stays unknown', () => {
    const repo = { commits: [] } as never;
    const base = { agents: { dev: mk('dev', 'tool') }, tasks: [], runtimes: {}, offices: [sum], now: NOW, repos: { o2: repo } };
    const m = homeModel({ ...base, commitCounts: { o2: { today: 37, yesterday: 250, week: 400 } } });
    expect(m.done).toMatchObject({ kind: 'commits', today: 37, yesterday: 250, week: 400 });
    // Mon..Thu = 4 days
    expect(m.done.avg).toBe(100);
    expect(homeModel({ ...base, commitCounts: { o2: { today: 37, yesterday: 250 } } }).done.week).toBeUndefined();
    expect(new Date(localWeek0(NOW)).getDay()).toBe(1);
    expect(localWeek0(NOW)).toBe(new Date(2026, 11, 28).getTime());
  });
});

describe('dev-85 item 4: Today Did lists only what you did', () => {
  it('a bare adapter notice ("herdr: waiting for approval or an answer") is not listed; a real question is', () => {
    const agents = {
      h: mk('h', 'idle', { log: [{ agentId: 'h', source: 'claude-code', kind: 'waiting-user', detail: ADAPTER_DETAIL.herdrBlocked, ts: NOW - 60_000 }] }),
      q: mk('q', 'idle', { log: [{ agentId: 'q', source: 'claude-code', kind: 'waiting-user', detail: 'Allow Bash: pnpm add dayjs?', ts: NOW - 120_000 }] }),
      e: mk('e', 'idle', { log: [{ agentId: 'e', source: 'claude-code', kind: 'waiting-user', ts: NOW - 30_000 }] }),
    };
    const m = homeModel({ agents, tasks: [], runtimes: {}, offices: [sum], now: NOW });
    expect(m.waiting.did).toEqual([{ ts: NOW - 120_000, kind: 'accept', text: 'q: Bash: pnpm add dayjs?' }]);
  });
});

describe('dev-85 item 5: old waiting items fold, never vanish', () => {
  it(`older than ${OLD_WAIT_DAYS} days → old; no time → fresh`, () => {
    const day = 86_400_000;
    const { fresh, old } = splitOld([{ id: 'a', since: NOW - day }, { id: 'b', since: NOW - 10 * day }, { id: 'c' }, { id: 'd', since: NOW - 3 * day + 1000 }], NOW);
    expect(fresh.map((x) => x.id)).toEqual(['a', 'c', 'd']);
    expect(old.map((x) => x.id)).toEqual(['b']);
    expect(withLang('ko', () => t('dh.oldN', { n: 1, d: OLD_WAIT_DAYS }))).toBe('오래된 질문 1개 (3일 넘음)');
    expect(withLang('en', () => t('dh.oldN', { n: 2, d: OLD_WAIT_DAYS }))).toBe('2 older questions (over 3 days)');
  });
});

describe('dev-85 item 7: the goal note hides by itself and stays off an open panel', () => {
  it('10 s; left of a side panel; waits while a phone sheet covers the screen', () => {
    expect(GOAL_NOTE_MS).toBe(10_000);
    expect(noteFits(0, 390, true)).toBe(true);
    expect(noteFits(430, 1440)).toBe(true);
    expect(noteFits(430, 700)).toBe(false);
    expect(noteFits(340, 390, true)).toBe(false);
    expect(withLang('ko', () => t('gd.done', { goal: '설정 화면 정리' }))).toBe('목표를 마쳤어요: 설정 화면 정리');
  });
});

describe('qa-35 C3: the goal-done note clears the zoom dial', () => {
  it('raised just above the dial when they overlap (1024 with a side panel); untouched otherwise', () => {
    const dial = { left: 232, right: 568, top: 775, bottom: 833 };
    expect(liftOver({ left: 248, right: 668, top: 770, bottom: 824 }, dial)).toBe(57); // 824 - 775 + 8
    expect(liftOver({ left: 604, right: 1024, top: 770, bottom: 824 }, dial)).toBe(0); // 1440: right of the dial
    expect(liftOver({ left: 248, right: 668, top: 700, bottom: 760 }, dial)).toBe(0); // already above
    expect(liftOver({ left: 248, right: 668, top: 770, bottom: 824 }, undefined)).toBe(0); // no dial (Tasks, Dashboard)
  });
});
