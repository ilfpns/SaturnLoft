import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentState, ChatView } from '@oma/shared';
import { getLang, setLang } from '../i18n/index.ts';
import { newAgents, type ProgressEvent } from './masterFlow.ts';
import { cardKind, EventCard, eventText, pathWords } from './MasterCards.tsx';
import { feedAllowed, leadRoleName } from './MasterChat.tsx';
import { systemModel } from './model.ts';

const ev = (id: string, kind: ProgressEvent['kind'], data: Record<string, unknown> = {}, extra: Partial<ProgressEvent> = {}): ProgressEvent => ({ id, kind, at: 1, firstAt: 1, data, ...extra });
const html = (e: ProgressEvent) => renderToStaticMarkup(createElement(EventCard, { kind: cardKind(e)!, officeId: 'o1', e, now: 100 }));
const before = getLang();
afterEach(() => setLang(before, false));

const guide = { name: 'guide-writer', agent: 'shop-guide-writer', base: 'docs', description: 'Writes the user guide', paths: ['docs/guide/**'], kind: 'claude', write: true, git: 'none' };
const proposal = (extra: Record<string, unknown> = {}) =>
  ev('proposal:shop-master:2', 'chat.proposal', { proposalId: 'shop-master:2', goal: 'Write a user guide for checkout', criteria: ['covers coupons'], roles: [], newRoles: [guide], state: 'open', ...extra });

describe('qa-28 M1: a proposal that adds an agent says so before you accept', () => {
  it('EN: lists the role (name, what it may change in plain words, base, runner) and the button says an agent is added', () => {
    setLang('en', false);
    const out = html(proposal());
    expect(out).toContain('This needs 1 new agent');
    expect(out).toContain('guide-writer');
    expect(out).toContain('Writes the user guide');
    expect(out).toContain('Can change: the docs/guide folder');
    expect(out).toContain('Based on the docs role');
    expect(out).toContain('Runs on Claude Code');
    expect(out).toContain('Add the agent and make the goal');
    expect(out).toContain('Give it to the current team');
    expect(out).not.toContain('>Make the goal<');
  });
  it('KO: same block in 해요체; read-only roles say so; no role block → plain "목표 만들기"', () => {
    setLang('ko', false);
    const out = html(proposal({ newRoles: [{ ...guide, name: 'reviewer2', write: false, paths: [] }] }));
    expect(out).toContain('새 에이전트 1명이 필요해요');
    expect(out).toContain('파일은 읽기만 해요');
    expect(out).toContain('에이전트 1명 추가하고 목표 만들기');
    expect(out).not.toContain('항상 내가 승인해요');
    const plain = html(proposal({ newRoles: undefined }));
    expect(plain).toContain('목표 만들기');
    expect(plain).not.toContain('추가하고 목표');
    expect(plain).not.toContain('mc-roles');
  });
  it('partial: the roles already made are not listed again, and accepting carries on', () => {
    setLang('en', false);
    const out = html(proposal({ state: 'partial', createdRoles: ['guide-writer'] }));
    expect(out).not.toContain('mc-roles');
    expect(out).toContain('Make the goal');
    expect(out).not.toContain('Give it to the current team');
  });
  it('paths in plain words', () => {
    setLang('en', false);
    expect(pathWords(['docs/guide/**', '!docs/guide/secret/**', 'README.md'])).toBe('the docs/guide folder, README.md');
    expect(pathWords(['**'])).toBe('the whole project');
    expect(pathWords(['src/**/*.ts'])).toBe('src/**/*.ts');
  });
  it('new agents keep a green border until their first task ends (agent.created data.new)', () => {
    const fresh = newAgents([ev('agent:shop-guide-writer', 'agent.created', { new: true }, { agent: 'shop-guide-writer' }), ev('agent:shop-old', 'agent.created', { new: false }, { agent: 'shop-old' })]);
    expect([...fresh]).toEqual(['shop-guide-writer']);
    const mk = (id: string): AgentState => ({ id, name: id, source: 'claude-code', status: 'idle', lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office: { id: 'o1', name: 'shop', path: '/w/shop' } });
    setLang('en', false);
    const m = systemModel({ officeId: 'o1', agents: { 'shop-guide-writer': mk('shop-guide-writer'), 'shop-old': mk('shop-old') }, tasks: [], mainId: undefined, gatesPending: 0, harness: true, isNew: (a) => fresh.has(a.name) });
    const by = Object.fromEntries(m.planets.map((p) => [p.id, p]));
    expect(by['shop-guide-writer']!.fresh).toBe(true);
    expect(by['shop-guide-writer']!.label).toContain('newly added');
    expect(by['shop-old']!.fresh).toBeUndefined();
  });
});

describe('qa-28 N2 / N3: Master panel on a folder without a team, Start Master', () => {
  const view = (code?: string): ChatView => ({ available: false, ...(code ? { reason: { code } as ChatView['reason'] } : {}), leadState: 'gone', queued: 0, entries: [] });
  it('the feed is read only once we know the folder can hold a team', () => {
    expect(feedAllowed(undefined, { loading: false })).toBe(false);
    expect(feedAllowed(view('chat.noPane'), { loading: false })).toBe(true);
    expect(feedAllowed(view('chat.noHarness'), { loading: true })).toBe(false);
    expect(feedAllowed(view('chat.noHarness'), { loading: false, info: { notRepo: 'not-repo' } })).toBe(false);
    expect(feedAllowed(view('chat.noHarness'), { loading: false })).toBe(true);
  });
  it('the lead role from its herdr name (prefix-safe), else the orchestrator role', () => {
    const roles = { prefix: 'my-shop', roles: [{ role: { name: 'master', orchestrator: true } }, { role: { name: 'dev', orchestrator: false } }] };
    expect(leadRoleName('my-shop-master', roles)).toBe('master');
    expect(leadRoleName('other-dev', roles)).toBe('master');
    expect(leadRoleName(undefined, { prefix: 'x', roles: [] })).toBeUndefined();
  });
});

describe('qa-28 C1', () => {
  it('EN plural for the plan line', () => {
    setLang('en', false);
    expect(eventText(ev('plan:g', 'plan.ready', { tasks: 1 }))).toBe('Split into 1 task');
    expect(eventText(ev('plan:g', 'plan.ready', { tasks: 3 }))).toBe('Split into 3 tasks');
  });
});
