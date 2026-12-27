import { describe, expect, it } from 'vitest';
import type { AgentState, Task } from '@oma/shared';
import { compact, kpis, presentSources, sortForDashboard } from './dashboardModel.ts';
import { COL_W, layoutTasks, ROW_H, taskDepths } from './taskLayout.ts';
import { CLAUDE_HOOK_EVENTS, claudeHookSettings, claudeHookSnippet, hookCommand, pageServerPort, serverOrigin } from './hookSnippet.ts';

const agent = (id: string, status: AgentState['status'], lastTs = 0, extra: Partial<AgentState> = {}): AgentState => ({
  id,
  name: id,
  source: 'webhook',
  status,
  lastTs,
  tokens: { in: 0, out: 0 },
  log: [],
  ...extra,
});
const task = (id: string, deps: string[] = [], status: Task['status'] = 'pending'): Task => ({ id, title: id, deps, status });

describe('sortForDashboard', () => {
  it('waiting-user → error → working → idle → offline, recent first within a group', () => {
    const sorted = sortForDashboard([
      agent('off', 'offline', 9),
      agent('idle', 'idle', 5),
      agent('done', 'done', 6),
      agent('tool-old', 'tool', 1),
      agent('think-new', 'thinking', 8),
      agent('err', 'error', 0),
      agent('wait', 'waiting-user', 0),
    ]).map((a) => a.id);
    expect(sorted).toEqual(['wait', 'err', 'think-new', 'tool-old', 'done', 'idle', 'off']);
  });

  it('does not mutate the input', () => {
    const input = [agent('b', 'idle'), agent('a', 'error')];
    sortForDashboard(input);
    expect(input.map((a) => a.id)).toEqual(['b', 'a']);
  });
});

describe('kpis / presentSources / compact', () => {
  it('counts', () => {
    const k = kpis([
      agent('a', 'tool', 0, { tokens: { in: 10, out: 1 } }),
      agent('b', 'waiting-user', 0, { tokens: { in: 5, out: 2 } }),
      agent('c', 'offline'),
      agent('d', 'error'),
    ]);
    expect(k).toEqual({ connected: 3, working: 1, waiting: 1, errors: 1, tokensIn: 15, tokensOut: 3, costUsd: 0 });
    const withCost = kpis([agent('x', 'idle', 0, { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 0, costUsd: 1.5 } })]);
    expect(withCost.costUsd).toBe(1.5);
  });

  it('sources in fixed order', () => {
    expect(presentSources([agent('a', 'idle', 0, { source: 'codex' }), agent('b', 'idle', 0, { source: 'claude-code' }), agent('c', 'idle')])).toEqual([
      'claude-code',
      'codex',
      'webhook',
    ]);
  });

  it('compact numbers', () => {
    expect([999, 1234, 12345, 1_234_567, 402_480_000, 2_255_510_000].map(compact)).toEqual(['999', '1.23K', '12.3K', '1.23M', '402M', '2.26B']);
  });
});

describe('layoutTasks', () => {
  it('columns by longest dependency path, rows by order within a column', () => {
    const { nodes, edges } = layoutTasks([task('a'), task('b'), task('c', ['a']), task('d', ['a', 'c']), task('e', ['b'])]);
    const pos = Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y]]));
    expect(pos).toEqual({
      a: [0, 0],
      b: [0, ROW_H],
      c: [COL_W, 0],
      d: [2 * COL_W, 0], // a→c→d 가 최장
      e: [COL_W, ROW_H],
    });
    expect(edges.map((e) => e.id).sort()).toEqual(['a->c', 'a->d', 'b->e', 'c->d']);
  });

  it('ignores missing deps and self-deps', () => {
    const { nodes, edges } = layoutTasks([task('a', ['a', 'ghost']), task('b', ['a'])]);
    expect(nodes.map((n) => n.depth)).toEqual([0, 1]);
    expect(edges.map((e) => e.id)).toEqual(['a->b']);
  });

  it('terminates on cycles', () => {
    const tasks = [task('a', ['c']), task('b', ['a']), task('c', ['b']), task('d', ['c'])];
    const depths = taskDepths(tasks);
    expect(depths.size).toBe(4);
    for (const d of depths.values()) expect(Number.isFinite(d)).toBe(true);
    const { nodes } = layoutTasks(tasks);
    expect(nodes).toHaveLength(4);
    // d는 순환 안의 c보다 오른쪽
    expect(depths.get('d')!).toBeGreaterThan(depths.get('c')!);
  });

  it('handles a long chain and duplicate ids', () => {
    const chain = Array.from({ length: 500 }, (_, i) => task(`t${i}`, i ? [`t${i - 1}`] : []));
    expect(layoutTasks(chain).nodes.at(-1)!.depth).toBe(499);
    expect(layoutTasks([task('x'), task('x')]).nodes).toHaveLength(1);
  });
});

describe('claude hook snippet', () => {
  it('is valid JSON with all 8 events', () => {
    const parsed = JSON.parse(claudeHookSnippet()) as ReturnType<typeof claudeHookSettings>;
    expect(Object.keys(parsed.hooks)).toEqual([...CLAUDE_HOOK_EVENTS]);
    for (const ev of CLAUDE_HOOK_EVENTS) {
      const [entry] = parsed.hooks[ev]!;
      expect(entry!.hooks).toEqual([{ type: 'command', command: hookCommand() }]);
      expect(entry!.matcher).toBe(ev === 'PreToolUse' || ev === 'PostToolUse' ? '*' : undefined);
    }
  });

  it('command posts to the local server and never blocks Claude Code', () => {
    const cmd = hookCommand();
    expect(cmd).toContain('http://127.0.0.1:4317/api/hooks/claude');
    expect(cmd).toContain('-m 2');
    expect(cmd).toContain('--data-binary @-');
    expect(cmd.endsWith('|| true')).toBe(true);
    expect(hookCommand('http://127.0.0.1:9999')).toContain('127.0.0.1:9999/api/hooks/claude');
  });

  it('uses the port the server reports (OMA_PORT), default 4317 until known (B11)', () => {
    expect(serverOrigin(4417)).toBe('http://127.0.0.1:4417');
    expect(serverOrigin(undefined)).toBe('http://127.0.0.1:4317');
    expect(claudeHookSnippet(serverOrigin(4417))).toContain('http://127.0.0.1:4417/api/hooks/claude');
  });

  it('falls back to the page port when the server serves the page, not in Vite dev (N-6)', () => {
    expect(pageServerPort({ protocol: 'http:', port: '4417' }, false)).toBe(4417);
    expect(pageServerPort({ protocol: 'http:', port: '' }, false)).toBe(80);
    expect(pageServerPort({ protocol: 'http:', port: '5173' }, true)).toBeUndefined();
    expect(pageServerPort({ protocol: 'file:', port: '' }, false)).toBeUndefined();
  });
});
