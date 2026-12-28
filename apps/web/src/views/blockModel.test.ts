import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from '../i18n/index.ts';
import type { AgentKind, AgentState, Task } from '@oma/shared';
import { BLOCK_COL_W, BLOCK_MAX_ROWS, BLOCK_STAR_EYES, BLOCK_STAR_ROWS, BLOCK_SUB_W, blockGoal, blockLineWord, buildBlocks, ellipsize, fitTask, TASK_MIN_CHARS, MERGE_ID, TREE, TREE_ROW_MIN_W, treeGroups, treeLayout, treeLinks, WIRE_IDLE, wirePath, wireStyle, WIRE_LABEL_MAX, type Box } from './blockModel.ts';
import { filterActivity, officeActivity } from '../activity.ts';
import { officeInitials } from '../components/shell/OfficePicker.tsx';
import { starPoints, STAR_COUNT } from '../components/shell/Starfield.tsx';

const agent = (id: string, status: AgentKind, extra: Partial<AgentState> = {}): AgentState => ({ id, name: id, source: 'webhook', status, lastTs: 1000, tokens: { in: 0, out: 0 }, log: [], ...extra });
const task = (id: string, assignee: string, status: Task['status'], deps: string[] = [], extra: Partial<Task> = {}): Task => ({ id, title: `T ${id}`, deps, assignee, status, office: 'o', ...extra });

const team = () => ({
  lead: agent('lead', 'thinking'),
  api: agent('api', 'tool'),
  ui: agent('ui', 'writing'),
  db: agent('db', 'waiting-user'),
  test: agent('test', 'error'),
  rev: agent('rev', 'idle'),
});

describe('buildBlocks', () => {
  afterEach(() => setLang('ko', false));

  it('blocks carry the connector kind; the tool name is only in the tooltip, not the sub line (brief-13 fix §2)', () => {
    const agents = { lead: agent('lead', 'thinking', { source: 'claude-code' }), api: agent('api', 'tool', { source: 'api', meta: { local: true } }) };
    const g = buildBlocks({ agents, tasks: [task('a', 'api', 'running')], mainId: 'lead', gatesPending: 0 });
    const by = Object.fromEntries(g.blocks.map((b) => [b.id, b]));
    expect(by.lead!.connKind).toBe('cli');
    expect(by.lead!.sub).not.toContain('Claude Code');
    expect(by.lead!.tip.startsWith('Claude Code · ')).toBe(true);
    expect(by.api!.connKind).toBe('local');
    expect(by.api!.sub).toContain('T a');
  });

  it('sub line = "<task> · <status word>", status word alone without a task, task kept whole (CSS truncates only the task)', () => {
    setLang('en', false);
    const long = 'Run the whole checkout regression suite';
    const agents = { ...team(), idle: agent('idle', 'idle') };
    const tasks = [task('a', 'api', 'running', [], { title: 'Apply coupon' }), task('b', 'ui', 'running', [], { title: long }), task('c', 'db', 'running', [], { title: 'Orders migration' }), task('t', 'test', 'running', ['a'], { title: 'Checks' }), task('r', 'rev', 'queued', ['t'], { title: 'Review' })];
    const g = buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 0 });
    const by = Object.fromEntries(g.blocks.map((b) => [b.id, b]));
    expect(by.lead!.sub).toBe('Leader · Splitting work');
    expect(by.api!.sub).toBe('Apply coupon · Working');
    expect(by.ui!.task).toBe(long);
    expect(by.ui!.word).toBe('Writing');
    expect(by.db!.sub).toBe('Orders migration · Waiting for me');
    expect(by.test!.sub).toBe('Checks · Stuck');
    expect(by.rev!.sub).toBe('Review · Idle');
    expect(by.idle!.task).toBeUndefined();
    expect(by.idle!.sub).toBe('Resting');
    for (const b of g.blocks) expect(b.sub).not.toContain('Webhook');
    setLang('ko', false);
    const ko = Object.fromEntries(buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 0 }).blocks.map((b) => [b.id, b.sub]));
    expect(ko.lead).toBe('리더 · 일 나누는 중');
    expect(ko.api).toBe('Apply coupon · 작업 중');
    expect(ko.db).toBe('Orders migration · 내 답 기다림');
    expect(ko.test).toBe('Checks · 막힘');
    expect(ko.rev).toBe('Review · 대기');
  });

  it('line word rules: busy lead splits work, a resting member with a queued task waits', () => {
    setLang('en', false);
    expect(blockLineWord('thinking', { lead: true })).toBe('Splitting work');
    expect(blockLineWord('idle', { lead: true })).toBe('Resting');
    expect(blockLineWord('idle', { queued: true })).toBe('Idle');
    expect(blockLineWord('tool', { queued: true })).toBe('Working');
    expect(blockLineWord('error')).toBe('Stuck');
  });

  it('lead → direct tasks with labels, deps hand off between members, depth columns', () => {
    const agents = team();
    const tasks = [task('a', 'api', 'running'), task('b', 'ui', 'running'), task('c', 'db', 'queued'), task('t', 'test', 'running', ['a', 'b', 'c']), task('r', 'rev', 'queued', ['t'])];
    const g = buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 0 });
    const ids = g.wires.map((w) => w.id).sort();
    expect(ids).toEqual(['api->test', 'db->test', 'lead->api', 'lead->db', 'lead->ui', 'test->rev', 'ui->test'].sort());
    const depth = Object.fromEntries(g.blocks.map((b) => [b.id, b.depth]));
    expect(depth).toEqual({ lead: 0, api: 1, ui: 1, db: 1, test: 2, rev: 3 });
    expect(g.blocks.find((b) => b.id === 'test')!.x).toBe(2 * BLOCK_COL_W);
    // 리더 선에만 작업 이름
    expect(g.wires.find((w) => w.id === 'lead->api')!.label).toBe('T a');
    expect(g.wires.find((w) => w.id === 'api->test')!.label).toBeUndefined();
    expect(g.blocks.find((b) => b.id === 'lead')!.lead).toBe(true);
  });

  it('wire colour follows the source block (brief-13 fix §1): live → source colour dashed, stuck source → red solid, into stuck → arrowhead only', () => {
    const agents = team();
    const tasks = [task('a', 'api', 'running'), task('b', 'ui', 'running'), task('c', 'db', 'running'), task('t', 'test', 'running', ['a', 'b', 'c']), task('r', 'rev', 'queued', ['t'])];
    const g = buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 1 });
    const w = Object.fromEntries(g.wires.map((x) => [x.id, x]));
    const st = (id: string) => wireStyle(w[id]!);
    expect(w['lead->api']).toMatchObject({ live: true, blocked: false, toErr: false, tone: 'think' });
    expect(st('lead->api')).toEqual({ color: 'var(--st-think)', dashed: true, arrow: 'var(--st-think)' });
    // into the stuck test-runner: keeps the source colour and stays dashed, only the arrowhead is red
    expect(w['api->test']).toMatchObject({ live: true, blocked: false, toErr: true });
    expect(st('api->test')).toEqual({ color: 'var(--st-work)', dashed: true, arrow: 'var(--st-err)' });
    expect(st('ui->test')).toEqual({ color: 'var(--st-work)', dashed: true, arrow: 'var(--st-err)' });
    expect(st('db->test')).toEqual({ color: 'var(--st-wait)', dashed: true, arrow: 'var(--st-err)' });
    // out of the stuck block: red solid
    expect(w['test->rev']).toMatchObject({ live: false, blocked: true, tone: 'err' });
    expect(st('test->rev')).toEqual({ color: 'var(--st-err)', dashed: false, arrow: 'var(--st-err)' });
    // resting source: grey solid
    expect(st(`rev->${MERGE_ID}`)).toEqual({ color: WIRE_IDLE, dashed: false, arrow: WIRE_IDLE });
  });

  it('block star: 11×10 pixel star, symmetric, eyes on filled cells', () => {
    expect(BLOCK_STAR_ROWS).toHaveLength(10);
    const filled = (x: number, y: number) => BLOCK_STAR_ROWS[y]!.some(([a, b]) => x >= a && x <= b);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 11; x++) expect(filled(x, y)).toBe(filled(10 - x, y));
    expect(BLOCK_STAR_EYES).toHaveLength(2);
    for (const [x, y] of BLOCK_STAR_EYES) expect(filled(x, y)).toBe(true);
  });

  it('merge block after sinks when gates are pending; offline agents are not drawn', () => {
    const agents = { ...team(), gone: agent('gone', 'offline') };
    const tasks = [task('a', 'api', 'running'), task('t', 'test', 'done', ['a'])];
    const g = buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 2 });
    expect(g.blocks.some((b) => b.id === 'gone')).toBe(false);
    const merge = g.blocks.find((b) => b.id === MERGE_ID)!;
    expect(merge.kind).toBe('merge');
    expect(merge.depth).toBe(Math.max(...g.blocks.filter((b) => b.kind === 'agent').map((b) => b.depth)) + 1);
    expect(g.wires.filter((w) => w.to === MERGE_ID).map((w) => w.from)).toEqual(['test']);
  });

  it('members without wires sit next to the lead; cycles terminate', () => {
    const agents = team();
    const tasks = [task('x', 'api', 'running', ['y']), task('y', 'ui', 'running', ['x'])];
    const g = buildBlocks({ agents, tasks, mainId: 'lead', gatesPending: 0 });
    expect(g.blocks.find((b) => b.id === 'rev')!.depth).toBe(1);
    expect(g.blocks.length).toBe(6);
  });

  it('status words and aria text', () => {
    const g = buildBlocks({ agents: team(), tasks: [], mainId: undefined, gatesPending: 0 });
    expect(g.blocks.find((b) => b.id === 'db')!.word).toMatch(/me|내 답/);
    expect(g.wires).toEqual([]);
    expect(g.goal).toBeUndefined();
  });
});

describe('block layout', () => {
  it('wraps a tall column into sub-columns and shifts later columns', () => {
    const agents: Record<string, AgentState> = { lead: agent('lead', 'thinking') };
    for (let i = 0; i < 14; i++) agents[`m${i}`] = agent(`m${i}`, 'idle');
    const g = buildBlocks({ agents, tasks: [], mainId: 'lead', gatesPending: 1 });
    const members = g.blocks.filter((b) => b.depth === 1);
    expect(new Set(members.map((b) => b.x)).size).toBe(Math.ceil(14 / BLOCK_MAX_ROWS));
    expect(Math.max(...members.map((b) => b.y))).toBeLessThan(BLOCK_MAX_ROWS * 160);
    const merge = g.blocks.find((b) => b.id === MERGE_ID)!;
    expect(merge.x).toBe(BLOCK_COL_W + 2 * BLOCK_SUB_W + BLOCK_COL_W);
    expect(g.width).toBe(merge.x + 96);
  });
});

describe('block helpers', () => {
  it('goal chip prefers the newest task with a goal, ignores review tasks', () => {
    const tasks = [task('a', 'x', 'done', [], { goal: 'Coupons', createdAt: 1 }), task('b', 'x', 'running', [], { createdAt: 2 }), task('rv', 'x', 'queued', [], { reviewOf: 'a', createdAt: 3 })];
    expect(blockGoal(tasks)).toEqual({ title: 'Coupons', done: 1, total: 1 });
  });
  it('goal progress counts only the goal\'s tasks, not every task in the office (qa-11 P2-C)', () => {
    const tasks = [
      task('a', 'x', 'done', [], { goal: 'Coupons', createdAt: 1 }),
      task('b', 'x', 'running', ['a'], { goal: 'Coupons', createdAt: 2 }),
      task('c', 'x', 'done', [], { goal: 'Old goal', createdAt: 0 }),
      task('d', 'x', 'queued', [], { createdAt: 3 }),
    ];
    expect(blockGoal(tasks)).toEqual({ title: 'Coupons', done: 1, total: 2 });
    // 목표 문장이 없으면 가장 최근 작업과 의존으로 이어진 묶음
    const plain = [task('p', 'x', 'done', [], { createdAt: 1 }), task('q', 'x', 'queued', ['p'], { createdAt: 5 }), task('z', 'x', 'done', [], { createdAt: 2 })];
    expect(blockGoal(plain)).toEqual({ title: 'T q', done: 1, total: 2 });
  });
  it('ellipsize to the wire label max', () => {
    expect(ellipsize('x'.repeat(30))).toHaveLength(WIRE_LABEL_MAX);
    expect(ellipsize('short')).toBe('short');
  });
  it('wire path runs from the right port to the left port', () => {
    const p = wirePath({ x: 0, y: 0 }, { x: 260, y: 160 });
    expect(p.d.startsWith('M102 48 C')).toBe(true);
    expect(p.end).toEqual({ x: 252, y: 208 });
  });
  it('tree groups exclude main and offline', () => {
    const g = treeGroups({ ...team(), gone: agent('gone', 'offline') }, 'lead');
    expect(g.map((x) => x.agents.map((a) => a.id).sort())).toEqual([['db', 'test'], ['api', 'ui'], ['rev']]);
  });
});

describe('activity', () => {
  it('merges agent logs and events newest first without duplicates; skips meta events', () => {
    const a = agent('a', 'tool', { log: [{ agentId: 'a', source: 'webhook', kind: 'tool', detail: 'edit', ts: 10 }] });
    const rows = officeActivity({ a }, [
      { agentId: 'a', source: 'webhook', kind: 'tool', detail: 'edit', ts: 10 },
      { agentId: 'a', source: 'webhook', kind: 'waiting-user', detail: 'ok?', ts: 20 },
      { agentId: 'a', source: 'webhook', kind: 'idle', ts: 30, mode: 'meta' },
      { agentId: 'other', source: 'webhook', kind: 'tool', ts: 40 },
    ]);
    expect(rows.map((r) => [r.ts, r.text])).toEqual([
      [20, 'ok?'],
      [10, 'edit'],
    ]);
    expect(filterActivity(rows, null, 'attention').map((r) => r.ts)).toEqual([20]);
    expect(filterActivity(rows, 'a', 'working').map((r) => r.ts)).toEqual([10]);
  });
});

describe('shell helpers', () => {
  it('office initials', () => {
    expect(officeInitials('acme-shop')).toBe('AS');
    expect(officeInitials('notes')).toBe('NO');
  });
  it('stars are deterministic for a size', () => {
    const a = starPoints(1440, 900);
    expect(a).toHaveLength(STAR_COUNT);
    expect(starPoints(1440, 900)).toEqual(a);
    expect(a.every((p) => p.x >= 0 && p.x <= 1440 && p.y >= 0 && p.y <= 900)).toBe(true);
  });
});

describe('tree layout (no-harness office, brief-13 §3-5)', () => {
  it('row: three groups side by side, group width clamped 240..330', () => {
    expect(treeLayout(1300, false)).toEqual({ mode: 'row', width: 330 * 3 + 90, groupW: 330 });
    const mid = treeLayout(900, false);
    expect(mid.mode).toBe('row');
    expect(mid.groupW).toBe(270);
    expect(mid.width).toBeLessThanOrEqual(900);
    expect(treeLayout(500, false).groupW).toBe(TREE.groupMin);
  });

  it('stack (narrow): full available width, never narrower than the root card', () => {
    expect(treeLayout(350, true)).toEqual({ mode: 'stack', width: 350, groupW: 350 - TREE.indent });
    expect(treeLayout(100, true).width).toBe(TREE.rootW);
    expect(treeLayout(0, false).width).toBeGreaterThan(0);
  });

  it('wide screen but the narrowest row would not fit at the zoom floor → stack (qa-11 P2-A, 768 + rail)', () => {
    expect(treeLayout(440, false, 0.8).mode).toBe('stack');
    expect(treeLayout(440, false, 0.8).width).toBe(440);
    expect(treeLayout(Math.ceil(TREE_ROW_MIN_W * 0.8), false, 0.8).mode).toBe('row');
    // 아직 못 잰 폭(0)은 minScale 0 → row 유지
    expect(treeLayout(0, false, 0).mode).toBe('row');
  });

  const root: Box = { x: 420, y: 0, w: TREE.rootW, h: TREE.rootH };
  const row: Box[] = [0, 375, 750].map((x) => ({ x, y: 136, w: 330, h: 200 }));
  const segs = (d: string) => d.split('M').filter(Boolean).map((s) => s.trim());

  it('row links: root bottom-center → mid bar → each group top-center', () => {
    const d = treeLinks(root, row, 'row');
    const [trunk, bar, ...drops] = segs(d);
    expect(trunk).toBe('540 72 V104');
    expect(bar).toBe('165 104 H915');
    expect(drops).toEqual(['165 104 V136', '540 104 V136', '915 104 V136']);
  });

  it('stack links: root → left trunk → branch into each group header', () => {
    const stack: Box[] = [0, 1, 2].map((i) => ({ x: TREE.indent, y: 108 + i * 220, w: 326, h: 200 }));
    const d = treeLinks({ x: 55, y: 0, w: TREE.rootW, h: TREE.rootH }, stack, 'stack');
    const [trunk, ...branches] = segs(d);
    expect(trunk).toBe(`175 72 V90 H${TREE.trunkX} V${548 + TREE.branchY}`);
    expect(branches).toEqual(stack.map((g) => `${TREE.trunkX} ${g.y + TREE.branchY} H${TREE.indent}`));
  });

  it('no root (webhook-only office) or no groups → no lines', () => {
    expect(treeLinks(undefined, row, 'row')).toBe('');
    expect(treeLinks(root, [], 'row')).toBe('');
  });
});

describe('fitTask (block sub-line task, tight ellipsis)', () => {
  // 글자당 7px, "…"도 7px
  const w = (s: string) => Array.from(s).length * 7;
  it('keeps text that fits', () => {
    expect(fitTask('Add cart', 56, w)).toBe('Add cart');
  });
  it('cuts to the longest prefix + ellipsis that fits, no trailing space before the ellipsis', () => {
    const out = fitTask('Add cart total', 70, w);
    expect(w(out)).toBeLessThanOrEqual(70);
    expect(out).toBe('Add cart…');
    expect(fitTask('Add cart total', 63, w)).toBe('Add cart…'); // "Add cart" + … = 9 → 63
    expect(fitTask('Add cart total', 56, w)).toBe('Add car…');
  });
  it('keeps at least the minimum characters while min + ellipsis fits', () => {
    expect(fitTask('Refactor the checkout', 49, w)).toBe(`${'Refactor the checkout'.slice(0, TASK_MIN_CHARS)}…`);
  });
  it('goes below the minimum when even min + ellipsis does not fit (qa-13 B2: never overflow the line)', () => {
    // 줄 128px − "· Waiting for me" 같은 긴 상태 단어 → 작업 몫 30px
    const out = fitTask('Refactor the checkout', 30, w);
    expect(out).toBe('Ref…');
    expect(w(out)).toBeLessThanOrEqual(30);
    expect(fitTask('Refactor the checkout', 14, w)).toBe('R…');
  });
  it('only the ellipsis is left when not even one character fits', () => {
    expect(fitTask('Refactor the checkout', 10, w)).toBe('…');
    expect(fitTask('Fix', 7, w)).toBe('…');
    expect(w(fitTask('Fix', 7, w))).toBeLessThanOrEqual(7);
  });
  it('short text that fits is left alone', () => {
    expect(fitTask('Fix', 21, w)).toBe('Fix');
  });
  it('result never exceeds the width when anything fits at all', () => {
    const text = 'Refactor the checkout cart totals module';
    for (let max = 7; max <= 300; max++) expect(w(fitTask(text, max, w))).toBeLessThanOrEqual(max);
  });
  it('counts code points, not UTF-16 units', () => {
    expect(fitTask('🚀🚀🚀🚀🚀🚀🚀🚀', 49, w)).toBe('🚀🚀🚀🚀🚀🚀…');
  });
});
