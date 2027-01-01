import { describe, expect, it } from 'vitest';
import type { AgentState, Task } from '@oma/shared';
import { alpha01, DENSE_AT, focusModel, galaxyModel, galaxySpot, GALAXY, GATE_END, planetProgress, planetRadius, stageOrbit, statusOrbit, stepDepth, systemModel, tagFade } from './model.ts';
import type { OfficeSummary } from '../offices.ts';
import { chipOf } from './chips.ts';

const office = { id: 'o1', name: 'acme', path: '/x' };
const mk = (id: string, status: AgentState['status'], extra: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'claude-code', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office, ...extra });
const rec = (...a: AgentState[]) => Object.fromEntries(a.map((x) => [x.id, x]));
const task = (id: string, assignee: string, status: Task['status'], extra: Partial<Task> = {}): Task => ({ id, title: id, deps: [], assignee, status, office: 'o1', ...extra });
const summary = (id: string, extra: Partial<OfficeSummary> = {}): OfficeSummary => ({ id, name: id, path: '', agentIds: [], total: 3, working: 1, waiting: 0, errors: 0, ...extra });

describe('galaxy', () => {
  it('places an office on the same spot every time (id hash)', () => {
    expect(galaxySpot('acme-shop')).toEqual(galaxySpot('acme-shop'));
    expect(galaxySpot('acme-shop')).not.toEqual(galaxySpot('docs-site'));
  });
  it('waiting beats stuck beats working; offices keep a minimum gap', () => {
    const g = galaxyModel([summary('a', { waiting: 2, errors: 1 }), summary('b', { errors: 1 }), summary('c'), summary('d', { working: 0 })]);
    expect(g.map((s) => s.tone)).toEqual(['wait', 'err', 'work', 'rest']);
    expect(g[0]!.summary).toMatch(/^기다리는 중/);
    expect(g[0]!.label).toContain('2');
    for (const a of g) for (const b of g) if (a !== b) expect(Math.hypot(a.x - b.x, (a.y - b.y) / GALAXY.tilt)).toBeGreaterThanOrEqual(GALAXY.minGap - 1);
  });
});

describe('system', () => {
  const agents = rec(mk('lead', 'thinking', { meta: { herdr: { name: 'x-master' } } }), mk('w', 'waiting-user'), mk('e', 'error'), mk('busy', 'tool'), mk('rest', 'idle'));
  it('lead = sun, others = planets; Tab order puts needs-you first', () => {
    const m = systemModel({ officeId: 'o1', agents, tasks: [], mainId: 'lead', gatesPending: 0, harness: false, firstSeen: ['lead', 'rest', 'busy', 'e', 'w'] });
    expect(m.sun?.id).toBe('lead');
    expect(m.planets.map((p) => p.id).sort()).toEqual(['busy', 'e', 'rest', 'w']);
    expect(m.order).toEqual(['w', 'e', 'lead', 'busy', 'rest']);
    expect(m.gate).toBeUndefined();
  });
  it('no harness: status orbits (working inside, waiting/stuck middle, resting outside); waiting planets stop', () => {
    const m = systemModel({ officeId: 'o1', agents, tasks: [], mainId: 'lead', gatesPending: 0, harness: false });
    const by = Object.fromEntries(m.planets.map((p) => [p.id, p]));
    expect([by.busy!.orbit, by.w!.orbit, by.e!.orbit, by.rest!.orbit]).toEqual([0, 1, 1, 2]);
    expect(by.w!.speed).toBe(0);
    expect(m.orbits.map((o) => o.key)).toEqual(['working', 'attention', 'resting']);
    expect(statusOrbit('done')).toBe(2);
  });
  it('harness: stage orbits + merge gate lit by pending approvals', () => {
    const tasks = [task('t1', 'busy', 'running', { phase: 'test' }), task('r', 'rest', 'running', { reviewOf: 't1' })];
    const m = systemModel({ officeId: 'o1', agents, tasks, mainId: 'lead', gatesPending: 2, harness: true });
    expect(m.orbits.map((o) => o.key)).toEqual(['build', 'test', 'review', 'merge']);
    const by = Object.fromEntries(m.planets.map((p) => [p.id, p]));
    expect(by.busy!.orbit).toBe(1);
    expect(by.rest!.orbit).toBe(2);
    expect(m.gate?.pending).toBe(2);
    expect(stageOrbit(mk('q', 'idle', { meta: { role: 'qa' } }), [])).toBe(1);
    expect(stageOrbit(mk('q', 'idle'), [])).toBe(0);
  });
  it('progress counts finished tasks and the running phase; dense mode above 30 planets', () => {
    expect(planetProgress([task('a', 'x', 'done'), task('b', 'x', 'running', { phase: 'review' })], undefined)).toBeCloseTo(0.875);
    expect(planetProgress([], undefined)).toBeUndefined();
    const many = rec(...Array.from({ length: DENSE_AT + 1 }, (_, i) => mk(`a${i}`, 'idle')));
    expect(systemModel({ officeId: 'o1', agents: many, tasks: [], mainId: undefined, gatesPending: 0, harness: false }).dense).toBe(true);
    expect(systemModel({ officeId: 'o1', agents: rec(mk('a', 'idle')), tasks: [], mainId: undefined, gatesPending: 0, harness: false, dense: true }).dense).toBe(true);
  });
  it('planet radius grows with today’s tokens, 8..11', () => {
    expect(planetRadius(0)).toBe(8);
    expect(planetRadius(1e9)).toBe(11);
    expect(planetRadius(1e4)).toBeGreaterThan(8);
  });
});

describe('close-up', () => {
  it('recent files, subtask moons (max 5) and the question', () => {
    const a = mk('w', 'waiting-user', { detail: 'Allow Bash: rm -rf?', work: { touchedFiles: [{ path: 'a.ts', count: 1, lastTs: 900 }], commits: [], prs: [] } });
    const tasks = Array.from({ length: 7 }, (_, i) => task(`t${i}`, 'w', i % 2 ? 'done' : 'running'));
    const f = focusModel(a, tasks, 1000);
    expect(f.files).toEqual([{ path: 'a.ts', ago: 100 }]);
    expect(f.moons).toHaveLength(5);
    expect(f.question).toContain('rm -rf');
  });
});

describe('links (brief-31) and chip words (brief-30 §7)', () => {
  const agents = rec(mk('lead', 'thinking'), mk('a', 'tool'), mk('b', 'idle'), mk('c', 'waiting-user', { statusSince: 1000 - 120_000 }), mk('d', 'error'));
  it('real hand-offs only: Master → worker, dependsOn owner → owner, last → merge; pulse only while the sender is busy', () => {
    const tasks = [task('t1', 'a', 'running'), task('t2', 'b', 'queued', { deps: ['t1'] }), task('t3', 'c', 'running')];
    const m = systemModel({ officeId: 'o1', agents, tasks, mainId: 'lead', gatesPending: 1, mergeTaskIds: ['t2', 't3'], harness: true, now: 1000 });
    const by = Object.fromEntries(m.links.map((l) => [l.id, l]));
    expect(Object.keys(by).sort()).toEqual(['a->b', `b->${GATE_END}`, `c->${GATE_END}`, 'lead->a', 'lead->c'].sort());
    expect(by['lead->a']!.live).toBe(true);
    expect(by['a->b']!.live).toBe(true);
    expect(by[`b->${GATE_END}`]!.live).toBe(false);
    expect(by['lead->a']!.label).toMatch(/Master.*a/);
    // qa-28 C1: the merge gate is a step, not an agent
    expect(by[`c->${GATE_END}`]!.label).toMatch(/^c(가)? (is sending work for merge approval|작업을 합치기 승인으로 보내는 중)$/);
    expect(by[`b->${GATE_END}`]!.label).toMatch(/^b(가)? (sends work for merge approval|작업을 합치기 승인으로 보내요)$/);
    // no task relation → no line (nothing invented); no gate without pending approvals
    expect(systemModel({ officeId: 'o1', agents, tasks: [], mainId: 'lead', gatesPending: 0, harness: true }).links).toEqual([]);
    expect(systemModel({ officeId: 'o1', agents, tasks, mainId: 'lead', gatesPending: 0, harness: true }).links.some((l) => l.to === GATE_END)).toBe(false);
  });
  it('tag status lines start with the chip word (UI language, dev-85), then the detail', () => {
    const tasks = [task('t1', 'a', 'running'), task('t2', 'b', 'queued', { deps: ['t1'] })];
    const m = systemModel({ officeId: 'o1', agents, tasks, mainId: 'lead', gatesPending: 0, harness: true, now: 1000 });
    const by = Object.fromEntries(m.planets.map((p) => [p.id, p]));
    expect(by.a!.sub).toMatch(/^일하는 중\u00a0· t1/);
    expect(by.b!.sub).toBe('순서 대기');
    expect(by.c!.sub).toMatch(/^기다리는 중\u00a0· 2/);
    expect(by.d!.sub).toBe('막힘');
    const free = systemModel({ officeId: 'o1', agents, tasks: [], mainId: 'lead', gatesPending: 0, harness: false });
    expect(free.planets.find((p) => p.id === 'b')!.sub).toMatch(/^쉬는 중/);
  });
  it('tags (brief-30 §40): chip key + short detail apart, Master name + goal progress, latest activity for hover', () => {
    const tasks = [task('t1', 'a', 'running', { goal: 'Ship coupons' }), task('t2', 'b', 'done', { goal: 'Ship coupons' })];
    const ag = { ...agents, a: { ...agents.a!, log: [{ agentId: 'a', source: 'claude-code' as const, ts: 2, kind: 'tool' as const, detail: 'editing coupon.ts' }] } };
    const m = systemModel({ officeId: 'o1', agents: ag, tasks, mainId: 'lead', gatesPending: 0, harness: true, now: 1000 });
    const a = m.planets.find((p) => p.id === 'a')!;
    expect(a.chip).toBe('working');
    expect(a.detail).toMatch(/^t1/);
    expect(a.latest).toBe('editing coupon.ts');
    expect(m.planets.find((p) => p.id === 'd')!.detail).toBeUndefined();
    expect(m.sun!.name).toBe('Master');
    expect(m.sun!.word).toBe('planning');
    expect(m.sun!.detail).toBe('Ship coupons');
    expect(m.sun!.progress).toMatch(/1\/2/);
  });
  it('project labels: "<most urgent status> · N agents" (singular 1 agent), no glyph', () => {
    const g = galaxyModel([summary('w', { waiting: 2, errors: 1, total: 6 }), summary('one', { total: 1 }), summary('e', { working: 0, errors: 1 }), summary('r', { working: 0 })]);
    const by = Object.fromEntries(g.map((x) => [x.id, x.summary]));
    // dev-85: KO words (this suite runs in KO)
    expect(by.w).toBe('기다리는 중\u00a0· 에이전트 6명');
    expect(by.one).toBe('일하는 중\u00a0· 에이전트 1명');
    expect(by.e).toBe('막힘\u00a0· 에이전트 3명');
    expect(by.r).toBe('쉬는 중\u00a0· 에이전트 3명');
  });
});

describe('zoom', () => {
  it('depth moves at 2.0 s galaxy ⇄ system and reverses from where it is', () => {
    expect(stepDepth(0, 1, 1)).toBeCloseTo(0.5);
    expect(stepDepth(0, 2, 2.4)).toBeCloseTo(1.5);
    const mid = stepDepth(0, 1, 0.6);
    expect(stepDepth(mid, 0, 0.2)).toBeCloseTo(mid - 0.1);
    expect(stepDepth(1, 1, 5)).toBe(1);
  });
  it('tag cross-fade and safe alpha', () => {
    expect(tagFade(0)).toEqual({ galaxy: 1, system: 0 });
    expect(tagFade(0.4)).toEqual({ galaxy: 0, system: 0 });
    expect(tagFade(1)).toEqual({ galaxy: 0, system: 1 });
    expect(alpha01(Number.NaN)).toBe(0);
    expect(alpha01(3)).toBe(1);
  });
});

describe('chipOf (qa-19 C1)', () => {
  it('thinking = planning for any agent (dashboard and universe use the same word); busy Master = planning', () => {
    // qa-38 A4 (dev2-56): a thinking worker is working; planning = Master, or the agent running the plan task
    expect(chipOf('thinking')).toBe('working');
    expect(chipOf('thinking', { lead: true })).toBe('planning');
    expect(chipOf('thinking', { planTask: true })).toBe('planning');
    expect(chipOf('tool')).toBe('working');
    expect(chipOf('writing', { lead: true })).toBe('planning');
    expect(chipOf('idle', { queued: true })).toBe('queued');
  });
});
