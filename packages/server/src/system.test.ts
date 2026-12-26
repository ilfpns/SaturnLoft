import { describe, expect, it } from 'vitest';
import type { AgentResources } from '@oma/shared';
import { aiProcSummary, groupUsage, isAiProcess, parsePs, parseProcessInfo, ResourceMonitor } from './system.ts';
import type { HerdrPane } from './adapters/herdr.ts';
import { buildApp } from './app.ts';

const PS = `
  100     1   100   0.0  10240 /bin/zsh
  200   100   200  12.5 512000 claude
  201   200   200   3.0  81920 node
  300   100   300   1.0 204800 /Applications/Claude.app/Contents/MacOS/Claude
  301   300   300   0.5 102400 /Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper
  400     1   400  50.0 1048576 /usr/local/bin/ollama
  500   400   400  25.0 524288 ollama runner
  600     1   600   2.0  20480 /opt/homebrew/bin/codex
`;

describe('ps parsing and AI process totals', () => {
  it('parses rows, including commands with spaces', () => {
    const rows = parsePs(PS);
    expect(rows).toHaveLength(8);
    expect(rows[4]).toMatchObject({ pid: 301, ppid: 300, comm: '/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper' });
  });

  it('counts CLI agents (claude/codex/ollama) and their descendants, not the desktop app', () => {
    expect(isAiProcess('claude')).toBe(true);
    expect(isAiProcess('/Applications/Claude.app/Contents/MacOS/Claude')).toBe(false);
    expect(isAiProcess('/x/claude.exe')).toBe(true);
    expect(aiProcSummary(parsePs(PS))).toEqual({ count: 3, cpu: 92.5, rssMb: Math.round((512000 + 81920 + 1048576 + 524288 + 20480) / 1024) });
  });

  it('sums a process group (agent + its MCP servers/tools)', () => {
    expect(groupUsage(parsePs(PS), 200)).toEqual({ cpu: 15.5, rssMb: 580, count: 2 });
    expect(groupUsage(parsePs(PS), 999).count).toBe(0);
  });

  it('reads herdr pane process-info', () => {
    const json = { result: { process_info: { foreground_process_group_id: 200, foreground_processes: [{ name: 'node', pid: 201 }, { name: 'claude.exe', pid: 200 }] } } };
    expect(parseProcessInfo(json)).toEqual({ pgid: 200, pid: 200 });
    expect(parseProcessInfo({})).toBeUndefined();
  });
});

describe('ResourceMonitor', () => {
  it('matches herdr panes to process groups and attaches resources; machine totals via system()', async () => {
    const calls: string[] = [];
    const exec = async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'ps') return PS;
      return JSON.stringify({ result: { process_info: { foreground_process_group_id: 200, foreground_processes: [{ name: 'claude', pid: 200 }] } } });
    };
    const got = new Map<string, AgentResources | undefined>();
    const pane = { paneId: 'wC:p1', agentId: 'cc:abc' } as HerdrPane;
    const mon = new ResourceMonitor({ setResources: (id, r) => got.set(id, r), panes: () => [pane], herdrBin: 'herdr', exec, now: () => 7 });
    await mon.sample();
    await mon.sample(); // pane 정보는 캐시 (process-info는 한 번)
    expect(got.get('cc:abc')).toEqual({ cpu: 15.5, rssMb: 580, ts: 7, pid: 200 });
    expect(calls.filter((c) => c.startsWith('herdr'))).toEqual(['herdr pane process-info --pane wC:p1']);
    expect(mon.system().aiProcs.count).toBe(3);
  });

  it('failures are silent', async () => {
    const mon = new ResourceMonitor({ setResources: () => {}, exec: async () => { throw new Error('no ps'); } });
    await mon.sample();
    expect(mon.system().aiProcs).toEqual({ count: 0, cpu: 0, rssMb: 0 });
  });

  it('GET /api/system', async () => {
    const { app } = await buildApp();
    const body = (await app.inject('/api/system')).json() as { aiProcs: unknown; totalMemMb: number; loadavg: number[] };
    expect(body.aiProcs).toEqual({ count: 0, cpu: 0, rssMb: 0 });
    expect(body.totalMemMb).toBeGreaterThan(0);
    expect(body.loadavg).toHaveLength(3);
    await app.close();
  });
});
