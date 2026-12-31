import { describe, expect, it } from 'vitest';
import { ADAPTER_DETAIL, msg, type AgentEvent, type AgentState, type Task } from '@oma/shared';
import { doneGoals, stoppedByUser } from './goalDone.ts';
import { dotOf, eventText } from '../universe/MasterCards.tsx';
import type { ProgressEvent } from '../universe/masterFlow.ts';
import { latestLine, officeActivity } from '../activity.ts';
import { getLang, msgText, setLang, t } from '../i18n/index.ts';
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
const batch = { id: 'plan-g', goal: 'Deploy the docs' };

describe('dev2-54 O1: a goal the user stopped (dropped its last task)', () => {
  const stopped = [T('plan-g', { goalBatch: batch, kind: 'plan', status: 'done' }), T('a', { goalBatch: batch, status: 'done', endedAt: 5 }), T('b', { goalBatch: batch, status: 'skipped', endedAt: 9, reasonMsg: msg('task.goalStopped') })];

  it('the goal note says "내가 멈췄어요" / "Stopped by you", not "done"', () => {
    expect(stoppedByUser(stopped.slice(1))).toBe(true);
    expect(doneGoals(stopped)).toEqual([{ officeId: 'o1', key: 'o1:plan-g:2:stopped', goal: 'Deploy the docs', taskId: 'b', stopped: true }]);
    expect(withLang('ko', () => t('gd.stopped', { goal: 'Deploy the docs' }))).toBe('내가 멈췄어요: Deploy the docs');
    expect(withLang('en', () => t('gd.stopped', { goal: 'Deploy the docs' }))).toBe('Stopped by you: Deploy the docs');
    expect(withLang('ko', () => t('mp.pillStopped'))).toBe('내가 멈췄어요');
  });

  it('a plain skip (not the stop) or a re-queued task is not "stopped"', () => {
    const plain = stopped.map((x) => (x.id === 'b' ? { ...x, reasonMsg: msg('task.skippedByUser') } : x));
    expect(stoppedByUser(plain.slice(1))).toBe(false);
    expect(doneGoals(plain)[0]!.stopped).toBeUndefined();
    const back = stopped.map((x) => (x.id === 'b' ? { ...x, status: 'queued' as const } : x));
    expect(stoppedByUser(back.slice(1))).toBe(false);
  });

  it('the Master chat line: a short note, neutral dot, KO and EN, no dash', () => {
    const e: ProgressEvent = { id: 'goal:g', kind: 'goal.stopped', at: 1, firstAt: 1, goalId: 'g', data: { done: 0, total: 1 } };
    expect(withLang('ko', () => eventText(e))).toBe('내가 멈췄어요. 마지막 작업을 뺐어요 (끝낸 작업 0/1)');
    expect(withLang('en', () => eventText(e))).toBe('Stopped by you. You dropped the last task (tasks done 0/1)');
    expect(dotOf(e)).toBe('next');
    expect(withLang('ko', () => msgText(msg('task.goalStopped')))).toBe('내가 마지막 작업을 빼서 목표를 멈췄어요');
    expect(withLang('en', () => msgText(msg('task.goalStopped')))).toBe('You dropped the last task, so the goal stopped');
  });

  it('no "—" or " - " in the new strings', () => {
    for (const k of ['ev.goalStopped', 'gd.stopped', 'mp.pillStopped', 'task.goalStopped', 'ad.herdrBlocked'] as const)
      for (const v of [(en as Record<string, string>)[k], (ko as Record<string, string>)[k]].filter((x): x is string => x !== undefined)) expect(v).not.toMatch(/—| - /);
    for (const lang of ['ko', 'en'] as const) expect(withLang(lang, () => msgText(msg('task.goalStopped')))).not.toMatch(/—| - /);
  });
});

describe('dev2-54 O2: the activity bar after a refusal', () => {
  const NOW = 1_000_000;
  const office = { id: 'o1', name: 'gamma', path: '/gamma' };
  const ev = (kind: AgentEvent['kind'], ts: number, detail?: string): AgentEvent => ({ agentId: 'g', source: 'claude-code', kind, ts, ...(detail ? { detail } : {}) });
  const agent = (status: AgentState['status'], log: AgentEvent[], statusSince = NOW): AgentState => ({ id: 'g', name: 'gamma-dev', source: 'claude-code', status, statusSince, lastTs: NOW, tokens: { in: 0, out: 0 }, log, office });
  const log = [ev('idle', NOW - 540_000), ev('waiting-user', NOW - 240_000, ADAPTER_DETAIL.herdrBlocked)];

  it('a stale "waiting" line gives way to what the agent does now', () => {
    const agents = { g: agent('idle', log, NOW - 200_000) };
    const line = withLang('ko', () => latestLine(officeActivity(agents, []), agents))!;
    expect(line).toMatchObject({ name: 'gamma-dev', ts: NOW - 200_000, tone: 'rest', text: '쉬는 중' });
  });

  it('still waiting → the waiting line stays, worded once (no "herdr:" prefix, so no double colon)', () => {
    const agents = { g: agent('waiting-user', log) };
    const line = withLang('ko', () => latestLine(officeActivity(agents, []), agents))!;
    expect(line.text).toBe('터미널에서 승인이나 답을 기다려요');
    expect(`gamma-dev: ${line.text}`.split(':').length).toBe(2);
    expect(withLang('en', () => latestLine(officeActivity(agents, []), agents))!.text).toBe('Waiting for approval or an answer in the terminal');
  });
});
