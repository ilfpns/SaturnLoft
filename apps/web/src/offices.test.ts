import { describe, expect, it } from 'vitest';
import type { AgentOffice, AgentState } from '@oma/shared';
import { agentsInOffice, buildOffices, waitingFor, waitingTotal, formatHash, neighborOffice, otherOfficeAlerts, parseHash, pickStartOffice, staleOfficeFallback } from './offices.ts';
import { clampPanelWidth, defaultPanelWidth, PANEL_MIN } from './panel.ts';

const OMA: AgentOffice = { id: 'o-oma', name: 'Oh-my-Agents', path: '/w/oma' };
const CUDA: AgentOffice = { id: 'o-cuda', name: 'CUDA&ROS2', path: '/w/cuda' };
const LANCE: AgentOffice = { id: 'o-lance', name: 'Lance', path: '/w/lance' };
const NOW = 100 * 60_000;
const A = (id: string, office: AgentOffice | undefined, extra: Partial<AgentState> = {}): AgentState => ({
  id,
  name: id,
  source: 'claude-code',
  status: 'idle',
  lastTs: NOW,
  tokens: { in: 0, out: 0 },
  log: [],
  ...(office ? { office } : {}),
  ...extra,
});
const rec = (...l: AgentState[]) => Object.fromEntries(l.map((a) => [a.id, a]));

describe('buildOffices', () => {
  const agents = rec(
    A('master', OMA, { meta: { herdr: { name: 'oma-master' } } }),
    A('dev', OMA, { status: 'tool' }),
    A('git', OMA),
    A('cuda', CUDA, { status: 'done' }),
    A('s1', LANCE, { status: 'thinking' }),
    A('s2', LANCE, { status: 'waiting-user' }),
    A('api', undefined),
    A('old', CUDA, { status: 'offline', statusSince: 0 }), // 오래된 offline은 세지 않음
    A('gone', { id: 'o-gone', name: 'gone', path: '' }, { status: 'offline', statusSince: 0 }),
  );

  it('groups by office, counts, picks a main per office, attention first', () => {
    const offices = buildOffices(agents, NOW);
    expect(offices.map((o) => [o.name, o.total, o.working, o.waiting, o.mainId ?? '-'])).toEqual([
      ['Lance', 2, 1, 1, '-'], // 대기가 있어 맨 앞
      ['Oh-my-Agents', 3, 1, 0, 'master'],
      ['CUDA&ROS2', 1, 0, 0, '-'],
      ['공용 라운지', 1, 0, 0, '-'],
    ]);
    expect(Object.keys(agentsInOffice(agents, 'o-cuda')).sort()).toEqual(['cuda', 'old']);
  });

  it('stale office id → busiest office, or the lobby when there are none (B5)', () => {
    const offices = buildOffices(agents, NOW);
    expect(staleOfficeFallback(offices, 'o-cuda')).toBeUndefined();
    expect(staleOfficeFallback(offices, null)).toBeUndefined();
    expect(staleOfficeFallback(offices, 'o-doesnotexist')).toEqual({ officeId: 'o-oma' });
    expect(staleOfficeFallback(offices, 'o-gone')).toEqual({ officeId: 'o-oma' }); // 마지막 에이전트가 오래전에 떠남
    expect(staleOfficeFallback([], 'o-x')).toEqual({ view: 'lobby' });
  });

  it('start office: last seen if it still exists, else most working', () => {
    const offices = buildOffices(agents, NOW);
    expect(pickStartOffice(offices, 'o-cuda')).toBe('o-cuda');
    expect(pickStartOffice(offices, 'o-gone')).toBe('o-oma'); // 일하는 수 동률(1)이면 인원이 많은 쪽
    expect(pickStartOffice([], null)).toBeUndefined();
  });

  it('prev/next cycles; alerts list other offices with waiting/error', () => {
    const offices = buildOffices(agents, NOW);
    expect(neighborOffice(offices, 'o-lance', 1)).toBe('o-oma');
    expect(neighborOffice(offices, 'o-lance', -1)).toBe('lounge');
    expect(neighborOffice(offices, 'nope', 1)).toBe('o-lance');
    expect(otherOfficeAlerts(offices, 'o-oma').map((o) => o.name)).toEqual(['Lance']);
    expect(otherOfficeAlerts(offices, 'o-lance')).toEqual([]);
  });
});

describe('hash routes', () => {
  it('parses and formats', () => {
    expect(parseHash('#/office/o-abc')).toEqual({ view: 'office', officeId: 'o-abc' });
    expect(parseHash('#/lobby')).toEqual({ view: 'lobby' });
    expect(parseHash('#/dashboard')).toEqual({ view: 'dashboard' });
    expect(parseHash('')).toBeUndefined();
    expect(parseHash('#/weird')).toBeUndefined();
    expect(formatHash('office', 'o-abc')).toBe('#/office/o-abc');
    expect(formatHash('office', null)).toBe('#/office');
    expect(formatHash('graph', 'o-abc')).toBe('#/graph');
    expect(parseHash(formatHash('office', '공용 라운지'))).toEqual({ view: 'office', officeId: '공용 라운지' });
  });
});

describe('clampPanelWidth', () => {
  it('min 320, max 75% of the viewport', () => {
    expect(clampPanelWidth(100, 1440)).toBe(PANEL_MIN);
    expect(clampPanelWidth(500, 1440)).toBe(500);
    expect(clampPanelWidth(5000, 1440)).toBe(1080);
    expect(clampPanelWidth(NaN, 1440)).toBe(PANEL_MIN);
    // 아주 좁은 화면: 320보다 좁으면 화면 폭까지
    expect(clampPanelWidth(400, 300)).toBe(300);
    expect(defaultPanelWidth('side', 1440)).toBe(400);
    expect(defaultPanelWidth('control', 1440)).toBe(400);
    expect(defaultPanelWidth('control', 1280)).toBe(400);
    expect(defaultPanelWidth('control', 1000)).toBe(340);
    expect(defaultPanelWidth('side', 1024)).toBe(340);
    // 에이전트·관제 패널은 560까지, 저장소 패널은 화면 75%까지
    expect(clampPanelWidth(5000, 1440, 'control')).toBe(560);
    expect(clampPanelWidth(5000, 1440, 'side')).toBe(560);
    expect(clampPanelWidth(5000, 1440, 'repo')).toBe(1080);
    expect(clampPanelWidth(400, 300, 'side')).toBe(300);
    expect(defaultPanelWidth('repo', 1440)).toBe(440);
  });
});

describe('qa-24 N5: one waiting definition', () => {
  it('questions + merge approvals, never failing agents; scoped to one project or all', () => {
    const agents = {
      w1: A('w1', OMA, { status: 'waiting-user', statusSince: 20 }),
      w0: A('w0', OMA, { status: 'waiting-user', statusSince: 10 }),
      e1: A('e1', OMA, { status: 'error' }),
      w2: A('w2', CUDA, { status: 'waiting-user' }),
      e2: A('e2', CUDA, { status: 'error' }),
      i1: A('i1', LANCE),
    };
    const runtimes = { [OMA.id]: { gatesPending: 2 }, [LANCE.id]: { gatesPending: 0 } };
    const all = waitingFor(agents, runtimes);
    expect(all.questions.map((a) => a.id)).toEqual(['w0', 'w1', 'w2']); // oldest first (w2 has no statusSince → lastTs)
    expect(all.n).toBe(5);
    expect(waitingTotal(agents, runtimes)).toBe(5);
    const oma = waitingFor(agents, runtimes, OMA.id);
    expect(oma.questions.map((a) => a.id)).toEqual(['w0', 'w1']);
    expect(oma.approvals).toEqual([{ officeId: OMA.id, n: 2 }]);
    expect(oma.n).toBe(4);
    expect(waitingFor(agents, runtimes, CUDA.id).n).toBe(1);
    expect(waitingFor(agents, runtimes, LANCE.id).n).toBe(0);
  });
});
