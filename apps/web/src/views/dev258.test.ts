import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { msg, SRV_KO, type Task } from '@oma/shared';
import { taskTimeline, testCantRun } from './taskBoard.ts';
import { TaskBoard } from './TaskBoard.tsx';
import { failedStepWord, TaskSide } from './TaskSide.tsx';
import { goalPanel } from './taskGoal.ts';
import { TaskGoalPanel } from './TaskGoalPanel.tsx';
import { HELP_SECTIONS, matchSections, sectionText } from './HelpPage.tsx';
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
const cantRun = T('cp', {
  status: 'failed',
  attention: 'needs-human',
  branch: 'oma/cp',
  reasonMsg: msg('task.testCantRun', { tool: 'npm' }),
  test: { ok: false, command: 'npm test', code: 127, tail: 'sh: npm: command not found', ms: 1, cantRun: { tool: 'npm' } },
});
const side = (task: Task) => renderToStaticMarkup(createElement(TaskSide, { officeId: 'o1', task, tasks: [task], onClose: () => undefined, onFiles: () => undefined, onToast: () => undefined }));

describe('dev2-58 m1: one name for dropping a task ("작업 빼기" / "Drop task")', () => {
  it('every drop button and line uses it (panel, chat card, inbox, denied card, conflict action)', () => {
    for (const k of ['ts.skip', 'dn.skip'] as const) {
      expect(withLang('ko', () => t(k)), k).toBe('작업 빼기');
      expect(withLang('en', () => t(k)), k).toBe('Drop task');
    }
    for (const k of ['inbox.btnSkipTask', 'fail.btnStop'] as const) {
      expect(withLang('ko', () => msgText(msg(k))), k).toBe('작업 빼기');
      expect(withLang('en', () => msgText(msg(k))), k).toBe('Drop task');
    }
    const all = [...Object.values(ko), ...Object.values(en), ...Object.values(SRV_KO), ...Object.values(enSrv)].join('\n');
    expect(withLang('ko', () => msgText(msg('task.skippedByUser')))).toBe('내가 작업을 뺐어요');
    expect(withLang('ko', () => msgText(msg('cf.shared.skipAction')))).toBe('기다리는 작업 빼기');
    expect(ko['ts.skipped']).toBe('뺀 작업');
    expect(all).not.toMatch(/건너뛰었어요|건너뛴 작업|작업 건너뛰기|건너뛰어 주세요/);
  });

  it('the failure panel shows [다시 시도] and [작업 빼기] as buttons (not under 자세히), matching the card hint', () => {
    const html = withLang('ko', () => side(cantRun));
    const btns = html.slice(html.indexOf('class="ts-btns"'), html.indexOf('</div>', html.indexOf('class="ts-btns"')));
    expect(btns).toContain('>다시 시도<');
    expect(btns).toContain('>작업 빼기<');
    expect(html.match(/>작업 빼기</g)).toHaveLength(1);
    expect(html).not.toContain('건너뛰기');
  });
});

describe('dev2-58 m2: a test that never ran is never "검사(테스트) 실패"', () => {
  it('the step, the panel title and the board card say "테스트를 돌리지 못했어요"; the advice is whole', () => {
    expect(testCantRun(cantRun)).toBe(true);
    const step = taskTimeline(cantRun).find((s) => s.state === 'failed')!;
    expect(step).toMatchObject({ id: 'test', cantRun: true });
    expect(withLang('ko', () => failedStepWord(step))).toBe('테스트를 돌리지 못했어요');
    expect(withLang('en', () => failedStepWord(step))).toBe("Couldn't run the tests");
    // a real failing test still reads as a failed check
    const failing = T('tf', { status: 'failed', branch: 'oma/tf', attention: 'needs-human', test: { ok: false, command: 'npm test', code: 1, tail: 'FAIL', ms: 1 } });
    expect(withLang('ko', () => failedStepWord(taskTimeline(failing).find((s) => s.state === 'failed')!))).toBe('검사(테스트) 실패');

    const html = withLang('ko', () => side(cantRun));
    expect(html).not.toContain('검사(테스트) 실패');
    expect(html).toContain('class="notice notice-wrap"');
    expect(html).toContain('<b>테스트를 돌리지 못했어요</b>');
    expect(html).toContain('npm을 찾지 못했어요. 터미널에서 npm이 되는지 확인해 주세요 · npm test');
    const board = withLang('ko', () => renderToStaticMarkup(createElement(TaskBoard, { tasks: [cantRun], gates: [], agents: {}, onOpen: () => undefined, onApprove: () => undefined, onReview: () => undefined })));
    expect(board).not.toContain('검사(테스트) 실패');
    expect(board).toContain('테스트를 돌리지 못했어요');
    expect(withLang('en', () => side(cantRun))).toContain("npm wasn&#x27;t found. Check that npm works in a terminal");
  });
});

describe('dev2-58 m6: help', () => {
  it('"테스트를 돌리지 못했어요" is under 문제가 생겼을 때; EN "merge" finds the merge section; ? is the shortcut list', () => {
    withLang('ko', () => {
      expect(matchSections('테스트')).toEqual(['trouble']);
      expect(matchSections('npm')).toEqual(['trouble']);
      expect(sectionText('trouble', 6, false).join(' ')).toContain('작업 빼기');
      expect(sectionText('trouble', 6, false).join(' ')).toContain('설정의 "문제가 있나요?"에서');
    });
    withLang('en', () => {
      expect(matchSections('merge')).toContain('merge');
      expect(matchSections('tests')).toContain('trouble');
    });
    expect(ko['keys.help']).toBe('단축키 보기');
    expect(HELP_SECTIONS.find((s) => s.id === 'trouble')!.lines).toBe(6);
  });
});

describe('dev2-58 m8: a plan that fails its checks reads in plain words', () => {
  it('KO and EN, no raw codes; old tasks read the plain line', () => {
    const r = msg('task.planInvalidWhy', { what: msg('plan.issueMore', { what: msg('plan.issue.tier-mismatch'), n: 2 }) });
    expect(withLang('ko', () => msgText(r))).toBe('고친 계획도 검사를 통과하지 못했어요: 계획의 크기 등급이 목표의 완료 기준과 달라요 (그 밖에 2개). 내가 판단해야 해요');
    expect(withLang('en', () => msgText(r))).toBe("The fixed plan still didn't pass the checks: the plan's size doesn't match the goal's done list (and 2 more). It needs you to decide");
    const old = msg('task.planInvalid', { codes: 'tier-mismatch', first: 'tier: tier M differs from the acceptance list (S)' });
    for (const lang of ['ko', 'en'] as const) expect(withLang(lang, () => msgText(old))).not.toMatch(/tier|mismatch|acceptance/);
    // every code has plain words in both languages
    const codes = Object.keys(enSrv).filter((k) => k.startsWith('plan.issue.'));
    expect(Object.keys(SRV_KO).filter((k) => k.startsWith('plan.issue.'))).toEqual(codes);
    expect(codes).toHaveLength(27);
    for (const k of codes) for (const lang of ['ko', 'en'] as const) expect(withLang(lang, () => msgText(msg(k as 'plan.issue.json'))), k).not.toMatch(/—| - |[a-z]+-[a-z]+/);
  });

  it('the goal header no longer says "planning" after the plan failed', () => {
    const batch = { id: 'plan-1', goal: 'Tidy checkout', title: 'Tidy checkout' };
    const plan = T('plan-1', { kind: 'plan', status: 'failed', attention: 'plan-invalid', goalBatch: batch, reasonMsg: msg('task.planInvalidWhy', { what: msg('plan.issue.tier-mismatch') }) });
    const g = goalPanel([plan])!;
    expect(g.planning).toBeUndefined();
    expect(g.planFailed).toBe(true);
    const html = withLang('ko', () => renderToStaticMarkup(createElement(TaskGoalPanel, { goal: g, lead: 'ext-master' })));
    expect(html).toContain('ext-master가 계획을 세우지 못했어요. 작업을 눌러 이유를 봐 주세요');
    expect(html).not.toContain('계획하는 중이에요');
    // still planning while a plan task runs
    expect(goalPanel([{ ...plan, status: 'running', attention: undefined }])!.planning).toBe(true);
  });
});

describe('dev2-58: no dash in the new strings', () => {
  it('KO and EN', () => {
    const keys = ['ts.skip', 'ts.skipTip', 'ts.skipped', 'ts.skippedToast', 'ts.skippedNoEdit', 'dn.skip', 'inbox.btnSkipTask', 'fail.btnStop', 'task.skippedByUser', 'task.mergeConflict', 'edit.skipped', 'cf.shared.fixSkip', 'cf.shared.skipAction', 'cf.res.skipped', 'task.testCantRunWhy', 'task.testCantRunCmdWhy', 'hp.trouble.l5', 'hp.trouble.l6', 'hp.merge.t', 'hp.merge.p', 'hp.merge.l2', 'keys.help', 'task.planRepair', 'task.planInvalid', 'task.planRepairWhy', 'task.planInvalidWhy', 'plan.issueMore', 'tgp.planFailed'];
    for (const k of keys)
      for (const lang of ['ko', 'en'] as const) {
        const v = (lang === 'ko' ? (ko as Record<string, string>)[k] ?? (SRV_KO as Record<string, string>)[k] : (en as Record<string, string>)[k] ?? (enSrv as Record<string, string>)[k])!;
        expect(v, `${lang} ${k}`).toBeTruthy();
        expect(v, `${lang} ${k}`).not.toMatch(/—| - /);
      }
  });
});
