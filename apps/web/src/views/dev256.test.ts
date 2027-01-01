import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentState, HarnessRuntimeState, InboxItem, Task, TeamRoleSummary } from '@oma/shared';
import { buildOffices, staleOfficeFallback } from '../offices.ts';
import { reduceMessage, type Data } from '../store.ts';
import { systemModel } from '../universe/model.ts';
import { chipOf } from '../universe/chips.ts';
import { roleLines, TeamApprovalCard } from '../universe/TeamApproval.tsx';
import { cardKind, dotOf, eventText } from '../universe/MasterCards.tsx';
import type { ProgressEvent } from '../universe/masterFlow.ts';
import { InboxRow } from './InboxRow.tsx';
import { teamOn } from '../universe/GettingStarted.tsx';
import { firstRunSteps } from '../components/FirstRun.tsx';
import { leadStartText } from '../components/HarnessDialog.tsx';
import { getLang, setLang } from '../i18n/index.ts';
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
const office = { id: 'o1', name: 'shop', path: '/code/shop' };
const agent = (id: string, status: AgentState['status'], over: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'claude-code', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office, ...over });
const empty: Data = { agents: {}, tasks: [], events: [], firstSeen: [], repos: {}, runtimes: {}, gates: {}, conflicts: {}, projects: [], inbox: {} };

describe('dev2-56 A1: a kept project (team or goal history) stays listed with no live agent', () => {
  it('buildOffices lists it (0 agents), so its URL is never "not found"; live agents still count', () => {
    const kept = [office, { id: 'o2', name: 'beta', path: '/code/beta' }];
    const list = buildOffices({}, 10, null, kept);
    expect(list.map((o) => [o.id, o.total])).toEqual([
      ['o2', 0],
      ['o1', 0],
    ]);
    expect(staleOfficeFallback(list, 'o1')).toBeUndefined();
    expect(staleOfficeFallback(buildOffices({}, 10, null, []), 'o1')).toEqual({ view: 'lobby' });
    const live = buildOffices({ a: agent('a', 'tool') }, 10, null, kept);
    expect(live.find((o) => o.id === 'o1')).toMatchObject({ total: 1, working: 1 });
  });

  it('the store takes the list from the snapshot and from "projects" updates', () => {
    const d = { ...empty, ...reduceMessage(empty, { type: 'snapshot', agents: [], tasks: [], projects: [office] }) };
    expect(d.projects).toEqual([office]);
    expect(reduceMessage(d, { type: 'projects', projects: [] }).projects).toEqual([]);
    expect(reduceMessage(empty, { type: 'snapshot', agents: [], tasks: [] }).projects).toEqual([]);
  });
});

describe('dev2-56 A4: a working worker is "working"; planning is Master or the plan task', () => {
  it('chips and the project view', () => {
    expect(chipOf('thinking')).toBe('working');
    expect(chipOf('tool', { lead: true })).toBe('planning');
    const agents = { lead: agent('lead', 'thinking', { name: 'shop-master' }), w: agent('w', 'thinking', { name: 'shop-dev' }), p: agent('p', 'thinking', { name: 'shop-planner' }) };
    const tasks: Task[] = [
      { id: 't1', title: 'Fix login', deps: [], status: 'running', assignee: 'w', office: 'o1' },
      { id: 'plan-1', title: 'Plan: g', deps: [], status: 'running', assignee: 'p', office: 'o1', kind: 'plan' },
    ];
    const m = systemModel({ officeId: 'o1', agents, tasks, mainId: 'lead', gatesPending: 0, harness: true });
    expect(m.planets.find((x) => x.id === 'w')!.chip).toBe('working');
    expect(m.planets.find((x) => x.id === 'p')!.chip).toBe('planning');
    expect(m.sun!.word).toBe('planning');
  });
});

const roles: TeamRoleSummary[] = [
  { name: 'master', kind: 'claude', runner: 'auto', model: '', orchestrator: true, write: false, git: 'read', paths: [], permissionMode: 'default' },
  { name: 'dev', kind: 'claude', runner: 'auto', model: '', orchestrator: false, write: true, git: 'none', paths: ['src/**'], permissionMode: 'default' },
  { name: 'git', kind: 'claude', runner: 'auto', model: '', orchestrator: false, write: true, git: 'write', paths: [], permissionMode: 'default' },
];

describe('dev2-56 B1: a team made outside the app asks once before any work goes out', () => {
  it('the card lists each role and what it may do; git write stands out; [맡기기] and [취소]', () => {
    const html = withLang('ko', () => renderToStaticMarkup(createElement(TeamApprovalCard, { officeId: 'o1', prefix: 'ext', roles })));
    expect(html).toContain('이 팀에 일을 맡길까요?');
    for (const n of ['ext-master', 'ext-dev', 'ext-git']) expect(html).toContain(n);
    expect(html).toContain('class="warn-text">git에 기록을 남기고 브랜치를 바꿀 수 있어요 (git 쓰기)');
    expect(html).toContain('>맡기기<');
    expect(html).toContain('>취소<');
    expect(withLang('en', () => roleLines(roles[2]!))).toEqual([{ text: 'Can change any file in the project' }, { text: 'Can commit and change branches in git (git write)', warn: true }]);
    expect(withLang('ko', () => roleLines(roles[0]!)).map((l) => l.text)).toEqual(['Master: 일을 나눠 맡겨요', '파일은 읽기만 해요. 아무것도 고치지 않아요', 'git 기록은 읽기만 해요']);
  });

  it('the Master chat line becomes the card while waiting; after the OK one plain line', () => {
    const e = (state: string): ProgressEvent => ({ id: 'team:approval', kind: 'team.approval', at: 1, firstAt: 1, data: { state, prefix: 'ext', roles } });
    expect(cardKind(e('waiting'))).toBe('team');
    expect(cardKind(e('approved'))).toBeUndefined();
    expect(dotOf(e('waiting'))).toBe('wait');
    expect(withLang('ko', () => eventText(e('approved')))).toBe('팀을 승인했어요. 이제 일을 보내요');
  });

  it('the inbox row shows the same card', () => {
    const item: InboxItem = { id: 'team-approval', kind: 'team-approval', risk: 'high', since: 1, what: { code: 'inbox.teamApproval' }, why: { code: 'inbox.teamApprovalWhy' }, ifIgnored: { code: 'inbox.ignoreGoal' }, taskIds: ['t1'], team: { prefix: 'ext', roles } };
    const html = withLang('ko', () => renderToStaticMarkup(createElement(InboxRow, { item, officeId: 'o1', now: 2 })));
    expect(html).toContain('팀 승인');
    expect(html).toContain('ext-git');
    expect(html).toContain('>맡기기<');
  });

  it('the first-run checklist is not "team connected" until the OK', () => {
    const rt = (over: Partial<HarnessRuntimeState> = {}): HarnessRuntimeState => ({ officeId: 'o1', state: 'running', prefix: 'ext', planner: 'lead', ...over });
    expect(teamOn({ o1: rt({ teamApproval: true }) }, 'o1')).toBe(false);
    expect(teamOn({ o1: rt() }, 'o1')).toBe(true);
    expect(firstRunSteps({ agents: {}, tasks: [], runtimes: { o1: rt({ teamApproval: true }) } }, 'o1').harness).toBe(false);
    expect(firstRunSteps({ agents: {}, tasks: [], runtimes: { o1: rt() } }, 'o1').harness).toBe(true);
  });
});

describe('dev2-56 B2: the wizard\'s last step starts Master', () => {
  it('its status line', () => {
    expect(withLang('ko', () => leadStartText('starting'))).toEqual({ text: 'Master 시작하는 중…', warn: false });
    expect(withLang('ko', () => leadStartText('started'))!.text).toBe('Master를 시작했어요. 이제 대화할 수 있어요');
    expect(withLang('ko', () => leadStartText('trust'))).toMatchObject({ warn: true });
    expect(withLang('en', () => leadStartText({ failed: 'herdr is not running' }))).toEqual({ text: "Couldn't start Master: herdr is not running. You can start it again in the chat tab", warn: true });
    expect(leadStartText(undefined)).toBeUndefined();
  });
});

describe('dev2-56: no dash in the new strings', () => {
  const keys = ['proj.forget', 'proj.forgot', 'hx.leadStarted', 'hx.leadFailed', 'gs.s2approve', 'ta.teamApproval', 'ib.k.team', 'ev.teamWaiting', 'ev.teamApproved', 'ta2.title', 'ta2.why', 'ta2.lead', 'ta2.writesAll', 'ta2.gitWrite', 'ta2.gitRead', 'ta2.entrust', 'ta2.later', 'ta2.again', 'ta2.approved', 'task.teamApproval', 'inbox.teamApproval', 'inbox.teamApprovalWhy', 'inbox.btnEntrust', 'attn.team-approval'] as const;
  it('KO and EN', () => {
    for (const k of keys)
      for (const v of [(en as Record<string, string>)[k], (ko as Record<string, string>)[k]].filter((x): x is string => x !== undefined)) expect(v, k).not.toMatch(/—| - /);
  });
});
