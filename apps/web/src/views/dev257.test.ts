import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { msg, type Task } from '@oma/shared';
import { boardColumn, buildBoard, testGateFailed } from './taskBoard.ts';
import { TaskBoard } from './TaskBoard.tsx';
import { getLang, msgText, setLang } from '../i18n/index.ts';
import { en } from '../i18n/en.ts';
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
const cantRun = T('cp', { status: 'failed', attention: 'needs-human', reasonMsg: msg('task.testCantRun', { tool: 'npm' }), test: { ok: false, command: 'npm test', code: 127, tail: 'sh: npm: command not found', ms: 1, cantRun: { tool: 'npm' } } });
const testFail = T('tf', { status: 'failed', attention: 'needs-human', reasonMsg: msg('task.needsHuman', { reason: msg('task.testFailed', { code: 1 }), n: 2 }), test: { ok: false, command: 'npm test', code: 1, tail: 'FAIL', ms: 1 } });

describe('dev2-57 B1/C3: a test command that could not run says so plainly', () => {
  it('KO with the right particles, EN, and the real cause', () => {
    expect(withLang('ko', () => msgText(msg('task.testCantRun', { tool: 'npm' })))).toBe('테스트를 돌리지 못했어요: npm을 찾지 못했어요. 터미널에서 npm이 되는지 확인해 주세요');
    expect(withLang('ko', () => msgText(msg('task.testCantRun', { tool: 'yarn' })))).toBe('테스트를 돌리지 못했어요: yarn을 찾지 못했어요. 터미널에서 yarn이 되는지 확인해 주세요');
    expect(withLang('ko', () => msgText(msg('task.testCantRun', { tool: 'node' })))).toBe('테스트를 돌리지 못했어요: node를 찾지 못했어요. 터미널에서 node가 되는지 확인해 주세요');
    expect(withLang('en', () => msgText(msg('task.testCantRun', { tool: 'npm' })))).toBe("Couldn't run the tests: npm wasn't found. Check that npm works in a terminal");
    expect(withLang('ko', () => msgText(msg('task.testCantRunCmd', { command: './run-tests' })))).toBe('테스트를 돌리지 못했어요: 테스트 명령을 실행할 수 없어요 (./run-tests). 터미널에서 되는지 확인해 주세요');
  });

  it('the board card: "테스트를 돌리지 못했어요" and what to do next', () => {
    const html = withLang('ko', () => renderToStaticMarkup(createElement(TaskBoard, { tasks: [cantRun], gates: [], agents: {}, onOpen: () => undefined, onApprove: () => undefined, onReview: () => undefined })));
    expect(html).toContain('테스트를 돌리지 못했어요');
    expect(html).toContain('눌러서 이유를 보고 다시 시도하거나 작업을 빼요');
    expect(html).not.toContain('작업자가 일을 끝내지 못했어요');
  });
});

describe('dev2-57 A1: a failed test gate is not in "승인 대기"', () => {
  it('it sits with the failed work (first in "doing"); other needs-you failures keep their place', () => {
    expect(testGateFailed(cantRun)).toBe(true);
    expect(testGateFailed(testFail)).toBe(true);
    expect(boardColumn(cantRun)).toBe('doing');
    expect(boardColumn(testFail)).toBe('doing');
    expect(boardColumn(T('h', { status: 'failed', attention: 'needs-human', reasonMsg: msg('task.userDenied') }))).toBe('approval');
    expect(boardColumn(T('p', { status: 'running', attention: 'protected-review' }))).toBe('approval');
    const b = buildBoard([T('r', { status: 'running', startedAt: 5 }), testFail], []);
    expect(b.columns.doing.map((t) => t.id)).toEqual(['tf', 'r']);
    expect(b.columns.approval).toEqual([]);
  });
});

describe('dev2-57: no dash in the new strings', () => {
  it('KO and EN', () => {
    for (const k of ['tb.testCantRun', 'tb.failedNext', 'task.testCantRun', 'task.testCantRunCmd', 'esc.test-setup', 'fail.why.testSetup', 'fail.why.testSetupRetry'] as const)
      for (const v of [(en as Record<string, string>)[k], (ko as Record<string, string>)[k]].filter((x): x is string => x !== undefined)) expect(v, k).not.toMatch(/—| - /);
    for (const lang of ['ko', 'en'] as const) for (const code of ['task.testCantRun', 'task.testCantRunCmd', 'esc.test-setup', 'fail.why.testSetup', 'fail.why.testSetupRetry'] as const) expect(withLang(lang, () => msgText(msg(code, { tool: 'npm', command: 'x' })))).not.toMatch(/—| - /);
  });
});
