import { describe, expect, it } from 'vitest';
import type { Task } from '@oma/shared';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, setLang } from '../i18n/index.ts';
import { parseHash, formatHash } from '../offices.ts';
import { planetProgress } from '../universe/model.ts';
import { HELP_SECTIONS, matchSections, sectionText } from './HelpPage.tsx';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};

describe('dev-89 (qa-38 B9): plain-language help', () => {
  it('lives at #/help', () => {
    expect(parseHash('#/help')).toEqual({ view: 'help' });
    expect(formatHash('help', null)).toBe('#/help');
  });

  it('every section has its words in both languages; Korean has no jargon and no dash joins', () => {
    const keys = HELP_SECTIONS.flatMap((s) => [`hp.${s.id}.t`, ...(s.intro ? [`hp.${s.id}.p`] : []), ...Array.from({ length: s.lines }, (_, i) => `hp.${s.id}.l${i + 1}`)]);
    for (const k of keys) {
      expect((ko as Record<string, string>)[k], k).toBeTruthy();
      expect((en as Record<string, string>)[k], k).toBeTruthy();
      expect((ko as Record<string, string>)[k], k).not.toMatch(/하네스|게이트|merge|commit|—| - /);
      expect((ko as Record<string, string>)[k], k).toMatch(/요[.?]?$|요\)?$|[가-힣]$/);
    }
  });

  it('covers what the task asks for (states, answering, 합치기, one more, mobile, problems, shortcuts)', () => {
    const all = withLang('ko', () => HELP_SECTIONS.flatMap((s) => sectionText(s.id, s.lines, s.intro)).join(' '));
    for (const w of ['Master에게 맡기기', '대화', '목표', '일하는 중', '기다리는 중', '막힘', '쉬는 중', '내가 멈췄어요', '안 돼요', '합치기', '한 명 더', '모바일 연동', 'herdr', '다른 SaturnLoft', '에이전트가 안 보여요', '단축키']) expect(all).toContain(w);
  });

  it('search keeps only the sections whose words match (any language, any case)', () => {
    withLang('ko', () => {
      expect(matchSections('')).toEqual(HELP_SECTIONS.map((s) => s.id));
      expect(matchSections('합치기 되돌리는')).toEqual(['merge']);
      expect(matchSections('herdr')).toContain('trouble');
      expect(matchSections('단축키')).toContain('keys');
      expect(matchSections('없는말xyz')).toEqual([]);
    });
    withLang('en', () => expect(matchSections('QR')).toEqual(['mobile']));
  });
});

describe('dev-89 (dev2-55 issue 1): a worker ring never counts a dropped task as finished', () => {
  const T = (id: string, status: Task['status']): Task => ({ id, title: id, deps: [], status, office: 'o1', createdAt: 1 });
  it('dropped tasks leave the ring; only dropped work → no ring', () => {
    expect(planetProgress([T('a', 'skipped')], undefined)).toBeUndefined();
    expect(planetProgress([T('a', 'done'), T('b', 'skipped'), T('c', 'queued')], undefined)).toBe(0.5);
    expect(planetProgress([T('a', 'skipped'), T('b', 'queued')], undefined)).toBe(0);
  });
});
