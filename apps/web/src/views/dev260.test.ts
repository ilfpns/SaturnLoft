import { describe, expect, it } from 'vitest';
import { msg, type AgentState, type Gate, type Task } from '@oma/shared';
import { buildBlocks, MERGE_ID, pendingMergeTaskIds } from './blockModel.ts';
import { agentFacts, lastResultLine } from '../agentFacts.ts';
import { factLabels } from '../components/AgentInfo.tsx';
import { statusOf } from './resultSummaryModel.ts';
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
const agent = (id: string, status: AgentState['status'] = 'idle'): AgentState => ({ id, name: id, source: 'claude-code', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [] });
const T = (id: string, assignee: string, over: Partial<Task> = {}): Task => ({ id, title: id, deps: [], assignee, status: 'done', office: 'o1', createdAt: 1, ...over });

describe('dev2-60 1: a failing test reads plainly, no exit code', () => {
  it('KO / EN; the code stays in the raw output under 자세히', () => {
    expect(withLang('ko', () => msgText(msg('task.testFailed', { code: 1 })))).toBe('테스트가 통과하지 못했어요');
    expect(withLang('en', () => msgText(msg('task.testFailed', { code: 1 })))).toBe('The tests did not pass');
    expect(withLang('ko', () => msgText(msg('task.needsHuman', { reason: msg('task.testFailed', { code: 1 }), n: 2 })))).not.toMatch(/exit/);
    expect(withLang('ko', () => t('ts.failedExit', { code: 1 }))).toContain('exit 1');
  });
});

describe('dev2-60 2: the agent sheet\'s last result in plain words', () => {
  const a = agent('w');
  const done = (summary: string, status: Task['status'] = 'done') => [T('t1', 'w', { status, summary, endedAt: 5 })];
  it('known result words map to a plain word; free text only in the tooltip', () => {
    expect(statusOf('implemented').status).toBe('done');
    expect(statusOf('fixed: login works').status).toBe('done');
    expect(lastResultLine(a, done('status: implemented\nchanged: a.ts'))).toMatchObject({ text: 'implemented', status: 'done' });
    const ko1 = withLang('ko', () => agentFacts(a, { tasks: done('status: implemented\nchanged: a.ts'), now: 10, api: false }, factLabels).find((f) => f.key === 'result'));
    expect(ko1).toMatchObject({ value: '끝냈어요', title: 'implemented', taskId: 't1' });
    const en1 = withLang('en', () => agentFacts(a, { tasks: done('status: implemented'), now: 10, api: false }, factLabels).find((f) => f.key === 'result'));
    expect(en1!.value).toBe('Done');
    // free text: the task's own outcome, the words in the tooltip
    const free = withLang('ko', () => agentFacts(a, { tasks: done('Refactored the checkout flow and split helpers'), now: 10, api: false }, factLabels).find((f) => f.key === 'result'));
    expect(free).toMatchObject({ value: '끝냈어요', title: 'Refactored the checkout flow and split helpers' });
    const failed = withLang('ko', () => agentFacts(a, { tasks: done('could not finish', 'failed'), now: 10, api: false }, factLabels).find((f) => f.key === 'result'));
    expect(failed!.value).toBe('실패했어요');
    expect(withLang('ko', () => agentFacts(a, { tasks: done('status: blocked'), now: 10, api: false }, factLabels).find((f) => f.key === 'result'))!.value).toBe('막혔어요');
  });
});

describe('dev2-60 3: EN has no "Gate" jargon', () => {
  it('tips and labels use the UI words', () => {
    const vals = Object.entries({ ...en, ...enSrv }).filter(([k]) => !k.startsWith('cf.') || k === 'cf.instr.pushFix');
    for (const [k, v] of vals) expect(v, k).not.toMatch(/\bGates?\b/);
    expect(en['tip.gate']).toBe('Merge approval: you approve the changes before they go into the project.');
    expect(ko['tip.gate']).toContain('합치기 승인');
  });
});

describe('dev2-60 4: only a worker with work waiting for the merge approval gets the merge wire', () => {
  const agents = { lead: agent('lead', 'thinking'), w1: agent('w1'), w2: agent('w2'), w3: agent('w3', 'tool') };
  // w1's work waits for the merge; w2 only has old work; w3 is still working
  const tasks = [T('a', 'w1', { mergedAs: 'abc' }), T('old', 'w2', { status: 'skipped' }), T('old2', 'w2', { status: 'failed' }), T('run', 'w3', { status: 'running' })];
  const gate: Gate = { id: 'g', office: 'o1', kind: 'merge-main', taskIds: ['a'], summary: '', status: 'pending', createdAt: 1 };
  it('from the pending gate\'s tasks; without the gate list, from done work merged into the integration branch', () => {
    expect(pendingMergeTaskIds([gate, { ...gate, id: 'g0', taskIds: ['old'], status: 'approved' }])).toEqual(['a']);
    expect(pendingMergeTaskIds(undefined)).toBeUndefined();
    const from = (ids?: string[]) => buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 1, mergeTaskIds: ids }).wires.filter((w) => w.to === MERGE_ID).map((w) => w.from);
    expect(from(['a'])).toEqual(['w1']);
    expect(from(undefined)).toEqual(['w1']);
    // no gate pending → no merge wire at all
    expect(buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 0 }).wires.some((w) => w.to === MERGE_ID)).toBe(false);
  });
});

describe('dev2-60: no dash in the new strings', () => {
  it('KO and EN', () => {
    for (const k of ['af.resDone', 'af.resFailed', 'af.resPartial', 'af.resBlocked', 'tip.gate', 'term.gateTip', 'tg.gatesTip', 'term.gate'] as const) for (const lang of ['ko', 'en'] as const) expect(withLang(lang, () => t(k)), k).not.toMatch(/—| - /);
    for (const k of ['task.testFailed', 'task.gateError', 'attn.gate-failed', 'gate.alreadyApproved'] as const) for (const lang of ['ko', 'en'] as const) expect(withLang(lang, () => msgText(msg(k, { code: 1, error: 'x' }))), k).not.toMatch(/—| - /);
  });
});
