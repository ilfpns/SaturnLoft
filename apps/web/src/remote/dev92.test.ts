import { describe, expect, it } from 'vitest';
import { msg, type AgentState, type Task } from '@oma/shared';
import { homeModel } from './RemoteHome.tsx';
import { helpSections, matchSections, HELP_SECTIONS } from '../views/HelpPage.tsx';
import { ko } from '../i18n/ko.ts';
import { en } from '../i18n/en.ts';

const office = { id: 'o1', name: 'shop', path: '/shop' };
const A = (id: string, over: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'claude-code', status: 'idle', lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office, ...over });
const T = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status: 'done', office: 'o1', createdAt: 1, ...over });

describe('dev-92: the phone home names a failed task instead of "1 more to check"', () => {
  const agents = { a: A('a') };
  const failed = T('d3', { title: '오류 문구 다듬기', status: 'failed', endedAt: 9, reasonMsg: msg('task.testFailed', { code: 1 }) });
  it('a failed task behind the inbox count gets its own card; only what is left stays a count', () => {
    const m = homeModel(agents, { o1: { gatesPending: 1 } }, [T('d1'), failed], { o1: { n: 2 } });
    expect(m.failed.map((x) => x.id)).toEqual(['d3']);
    expect(m.more).toEqual([]);
    const two = homeModel(agents, { o1: { gatesPending: 0 } }, [failed], { o1: { n: 2 } });
    expect(two.failed).toHaveLength(1);
    expect(two.more).toEqual([{ officeId: 'o1', name: 'shop', n: 1 }]);
  });
  it('never more cards than the count, newest first; a needs-a-human task keeps its own row', () => {
    const older = T('d0', { status: 'failed', endedAt: 2 });
    const human = T('h', { status: 'failed', attention: 'needs-human', endedAt: 5 });
    const m = homeModel(agents, {}, [older, failed, human], { o1: { n: 2 } });
    expect(m.humans.map((x) => x.id)).toEqual(['h']);
    expect(m.failed.map((x) => x.id)).toEqual(['d3']);
    // no inbox count (the laptop cleared it) → no failed card either
    expect(homeModel(agents, {}, [failed], {}).failed).toEqual([]);
  });
});

describe('dev-92: help on the phone', () => {
  it('the phone leaves out the shortcut list (no keyboard); the laptop keeps every section', () => {
    expect(helpSections(true).map((s) => s.id)).not.toContain('keys');
    expect(helpSections(false)).toEqual(HELP_SECTIONS);
    expect(matchSections('', false, true)).not.toContain('keys');
  });
});

describe('dev-92: phone copy', () => {
  const keys = ['hp.phoneNote', 'ez.askPhone', 'ez.answerOnLaptop', 'rm.failedTag', 'rm.failedHint', 'rm.mergeHint', 'rm.viewOnlyNote', 'pair.step1', 'pair.step2', 'pair.step3', 'ph.paused', 'ph.l1', 'ph.ex.off', 'pair.iosFirst', 'ph.codeUsed', 'ph.headOnTitle', 'ph.headPausedTitle', 'ph.otherNote', 'ph.otherDesc', 'ph.ex.encWifi'] as const;
  it('both languages, no dash joins, no "모바일 탭"', () => {
    for (const k of keys) {
      expect(ko[k], k).toBeTruthy();
      expect(en[k], k).toBeTruthy();
      for (const v of [ko[k], en[k]]) expect(v, k).not.toMatch(/—| - /);
    }
    expect(Object.values(ko).join('\n')).not.toContain('모바일 탭');
    expect(Object.values(en).join('\n')).not.toContain('Mobile tab');
  });
});
