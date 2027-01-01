import { describe, expect, it } from 'vitest';
import { msg, type Task } from '@oma/shared';
import { teamActivity } from './taskBoard.ts';
import { attentionLabel } from './TaskSide.tsx';
import { getLang, msgText, setLang, t } from '../i18n/index.ts';
import { en, enSrv } from '../i18n/en.ts';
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
const T = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], status: 'queued', office: 'o1', createdAt: 1, ...over });

describe('dev2-59 1: the Tasks header pill says what is true', () => {
  it('working only while a task moves; failed / held work with nothing moving needs you; else idle', () => {
    expect(teamActivity([T('r', { status: 'running' }), T('f', { status: 'failed' })])).toBe('working');
    expect(teamActivity([T('q')])).toBe('working');
    // qa-40 m2: only a failed card in 하는 중, every agent idle
    expect(teamActivity([T('d', { status: 'done' }), T('f', { status: 'failed', attention: 'needs-human' })])).toBe('needsYou');
    // a task waiting behind the failed one isn't moving
    expect(teamActivity([T('f', { status: 'failed' }), T('p', { status: 'pending', deps: ['f'] })])).toBe('needsYou');
    // held on the user: a question, a team approval, a protected-file review
    expect(teamActivity([T('b', { status: 'running', attention: 'agent-blocked' })])).toBe('needsYou');
    expect(teamActivity([T('a', { attention: 'team-approval' })])).toBe('needsYou');
    expect(teamActivity([T('d', { status: 'done' })], 1)).toBe('needsYou');
    expect(teamActivity([T('d', { status: 'done' }), T('s', { status: 'skipped' })])).toBe('idle');
    expect(teamActivity([])).toBe('idle');
  });

  it('its words (KO / EN)', () => {
    expect(withLang('ko', () => [t('tb.teamNeedsYou'), t('tb.teamIdle')])).toEqual(['확인할 작업이 있어요', '팀이 쉬는 중']);
    expect(withLang('en', () => [t('tb.teamNeedsYou'), t('tb.teamIdle')])).toEqual(['Work needs your check', 'Team is idle']);
  });
});

describe('dev2-59 2: one word for retry', () => {
  it('"다시 시도" / "Try again" on the chat failure card, the inbox and the panel', () => {
    for (const k of ['fail.btnRetry', 'inbox.btnRetry'] as const) {
      expect(withLang('ko', () => msgText(msg(k))), k).toBe('다시 시도');
      expect(withLang('en', () => msgText(msg(k))), k).toBe('Try again');
    }
    expect(withLang('ko', () => t('common.retry'))).toBe('다시 시도');
    expect(withLang('en', () => t('common.retry'))).toBe('Try again');
    expect([...Object.values(ko), ...Object.values(en), ...Object.values(enSrv)].join('\n')).not.toContain('다시 해 보기');
  });
});

describe('dev2-59 3: a failed plan task is titled plainly', () => {
  it('"계획을 세우지 못했어요", no "검사 실패"', () => {
    expect(withLang('ko', () => attentionLabel('plan-invalid', undefined))).toBe('계획을 세우지 못했어요');
    expect(withLang('en', () => attentionLabel('plan-invalid', undefined))).toBe("Couldn't make a plan");
  });
});

describe('dev2-59: no dash in the new strings', () => {
  it('KO and EN', () => {
    for (const k of ['tb.teamNeedsYou', 'tb.teamIdle', 'ta.planInvalid'] as const) for (const lang of ['ko', 'en'] as const) expect(withLang(lang, () => t(k)), k).not.toMatch(/—| - /);
  });
});
