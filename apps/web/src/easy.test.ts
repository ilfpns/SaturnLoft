import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentState, ConnectionInfo, HarnessRuntimeState, SourceStatus } from '@oma/shared';
import { hooksLive, recentActivity, resumeCommand, sourceName, teamGroups } from './easy.ts';
import { attentionSummary, waitingTotal, type OfficeSummary } from './offices.ts';
import { roleLine, roleParts, roleTitle } from './views/rolesModel.ts';
import { conflictKey } from './views/ConflictsPanel.tsx';
import { apiKeysConnected, failedKeys, isConnected, missingWord } from './views/Connections.tsx';
import { setLang } from './i18n/index.ts';

const A = (id: string, extra: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'webhook', status: 'idle', lastTs: 0, tokens: { in: 0, out: 0 }, log: [], ...extra });
const E = (kind: AgentEvent['kind'], ts: number, detail?: string): AgentEvent => ({ agentId: 'a', source: 'webhook', kind, ts, ...(detail ? { detail } : {}) });

describe('resumeCommand (copy-command fallback for "answer in terminal")', () => {
  it('Claude Code / Codex main sessions only', () => {
    expect(resumeCommand(A('cc:abc-123', { source: 'claude-code' }))).toBe('claude --resume abc-123');
    expect(resumeCommand(A('codex:0199-x', { source: 'codex' }))).toBe('codex resume 0199-x');
    expect(resumeCommand(A('cc:abc', { source: 'claude-code', meta: { parent: 'cc:p' } }))).toBeUndefined();
    expect(resumeCommand(A('demo', { source: 'webhook' }))).toBeUndefined();
    expect(resumeCommand(A('cc:a;rm -rf', { source: 'claude-code' }))).toBeUndefined();
  });
});

describe('recentActivity', () => {
  it('newest first, at most n, collapses repeated lines', () => {
    const log = [E('tool', 1, 'a.ts'), E('tool', 2, 'b.ts'), E('tool', 3, 'b.ts'), E('waiting-user', 4, 'ok?')];
    expect(recentActivity(log, 3).map((e) => e.ts)).toEqual([4, 3, 1]);
    expect(recentActivity([], 3)).toEqual([]);
  });
  it('same sentence shows once even with another line in between, or a different status', () => {
    const log = [E('waiting-user', 1, 'Apply?'), E('tool', 2, 'x.sql'), E('thinking', 3, 'Apply?'), E('idle', 4), E('idle', 5)];
    expect(recentActivity(log, 3).map((e) => e.ts)).toEqual([5, 3, 2]);
  });
});

describe('teamGroups (control panel team card)', () => {
  it('groups by plain status, skips empty groups and offline', () => {
    const g = teamGroups([A('l', { status: 'thinking' }), A('w', { status: 'tool' }), A('q', { status: 'waiting-user' }), A('z'), A('off', { status: 'offline' })]);
    expect(g).toEqual([
      { key: 'work', names: ['l', 'w'] },
      { key: 'wait', names: ['q'] },
      { key: 'rest', names: ['z'] },
    ]);
  });
});

describe('hooksLive / sourceName', () => {
  it('detects Claude Code hook events', () => {
    expect(hooksLive({ a: A('a', { source: 'claude-code', meta: { hook: 'PreToolUse' } }) })).toBe(true);
    expect(hooksLive({ a: A('a', { source: 'claude-code' }), b: A('b', { meta: { hook: 'x' } }) })).toBe(false);
  });
  it('names sources for people', () => {
    expect(sourceName('claude-code')).toBe('Claude Code');
    expect(sourceName('codex')).toBe('Codex');
  });
});

describe('attentionSummary (top-bar pill)', () => {
  const o = (name: string, waiting: number, errors: number): OfficeSummary => ({ id: name, name, path: '', agentIds: [], total: 3, working: 0, waiting, errors });
  it('sums waiting + stuck across offices; 0 hides the pill', () => {
    expect(attentionSummary([o('acme', 1, 1), o('docs', 0, 0), o('wx', 1, 0)])).toEqual({ total: 3, names: 'acme · 2, wx · 1' });
    expect(attentionSummary([o('docs', 0, 0)]).total).toBe(0);
  });
});

describe('waitingTotal (rail count = popover = dashboard, qa-19 B2)', () => {
  const a = (id: string, office: string, status: string) => ({ id, office: { id: office, name: office, path: '' }, status }) as unknown as AgentState;
  const r = (officeId: string, gatesPending: number) => ({ officeId, gatesPending }) as unknown as HarnessRuntimeState;
  it('counts every waiting agent across projects plus every pending approval; failing agents are not waiting', () => {
    const agents = { a: a('a', 'acme', 'waiting-user'), b: a('b', 'blk', 'waiting-user'), c: a('c', 'blk', 'error'), d: a('d', 'perf', 'working') };
    expect(waitingTotal(agents, { acme: r('acme', 2), perf: r('perf', 0) })).toBe(4);
    expect(waitingTotal({ d: agents.d }, {})).toBe(0);
  });
});

describe('roles in plain words', () => {
  it('titles: Master / developer / git keeper / own name', () => {
    setLang('en', false);
    try {
      expect(roleTitle({ name: 'master', orchestrator: true })).toBe('Master');
      expect(roleTitle({ name: 'dev', orchestrator: false })).toBe('Developer');
      expect(roleTitle({ name: 'git', orchestrator: false })).toBe('Git keeper');
      expect(roleTitle({ name: 'qa', orchestrator: false })).toBe('qa');
      expect(roleLine({ orchestrator: false, permissions: { write: true, git: 'none' } })).toBe('Builds and checks one task at a time · can edit code · no git');
      expect(roleLine({ orchestrator: false, permissions: { write: false, git: 'write' } })).toBe('Handles branches, commits and merges · code read-only · git write');
    } finally {
      setLang('ko', false);
    }
    expect(roleLine({ orchestrator: true, permissions: { write: false, git: 'read' } })).toBe('나와 대화하고, 작업을 나누고, 결과를 검토해요 · 코드는 읽기만 해요 · git 읽기만');
    // 카드: 하는 일은 한 줄, 권한은 칩 2개
    expect(roleParts({ orchestrator: false, permissions: { write: true, git: 'none' } })).toEqual({ duty: '작업 하나를 구현하고 확인해요', perms: ['코드를 고칠 수 있어요', 'git은 안 써요'] });
  });
});

describe('conflict wording key', () => {
  it('uses the code when present, else the item', () => {
    expect(conflictKey({ code: 'U8', item: 'shared' })).toBe('U8');
    expect(conflictKey({ item: 'hooks' })).toBe('hooks');
  });
});

describe('connections grouping', () => {
  const s = (id: string, detected: boolean, running: boolean): SourceStatus => ({ id, detected, running });
  it('connected = detected and running; missing words', () => {
    expect(isConnected(s('codex', true, true))).toBe(true);
    expect(isConnected(s('codex', true, false))).toBe(false);
    setLang('en', false);
    try {
      expect(missingWord(s('codex', false, false))).toBe('Not found');
      expect(missingWord(s('ollama', false, false))).toBe('Not running');
      expect(missingWord(s('api-key', true, true))).toBe('No key');
      expect(missingWord(s('herdr', true, false))).toBe('Not running');
    } finally {
      setLang('ko', false);
    }
  });

  it('API key card: only failed keys → not "connected" (qa-8 P1-2); one failed key does not hide a healthy one (qa-10 P2-1)', () => {
    const key = (id: string, name = id): ConnectionInfo => ({ id, provider: 'openai', name, model: 'm', apiKeyMasked: 'sk-...0000' });
    const api = (id: string, status: AgentState['status'], detail?: string) => ({ [`api:${id}`]: A(`api:${id}`, { source: 'api', status, ...(detail ? { detail } : {}) }) });
    expect(apiKeysConnected([], {})).toBe(false);
    expect(apiKeysConnected([key('a')], api('a', 'idle'))).toBe(true);
    // 아직 확인 전(에이전트 없음)은 실패가 아니다
    expect(apiKeysConnected([key('a')], {})).toBe(true);
    const agents = { ...api('a', 'idle'), ...api('b', 'error', '연결 실패') };
    expect(apiKeysConnected([key('a'), key('b')], agents)).toBe(true);
    expect(apiKeysConnected([key('b')], agents)).toBe(false);
    setLang('en', false);
    try {
      // 서버의 한국어 상태 문구는 지금 언어로
      expect(failedKeys([key('a'), key('b', 'Work')], agents)).toEqual([{ id: 'b', name: 'Work', reason: 'Connection failed' }]);
    } finally {
      setLang('ko', false);
    }
  });
});
