import { describe, expect, it } from 'vitest';
import { LOUNGE_OFFICE, type AgentState } from '@oma/shared';
import { agentCwd, createGitRootLookup, officeFor, officeId, runGit } from './office.ts';
import { Bus } from './bus.ts';
import { parseMeminfo, parseVmStat } from './system.ts';

const A = (id: string, meta?: Record<string, unknown>) => ({ id, ...(meta ? { meta } : {}) });
const gitRoots: Record<string, string> = {
  '/w/oma': '/w/oma',
  '/w/oma/apps/web': '/w/oma',
  '/w/oma/packages/server': '/w/oma',
  '/w/cuda/src': '/w/cuda',
};
const git = (cwd: string) => gitRoots[cwd];
const none = () => undefined;

describe('officeFor', () => {
  it('cwds inside the same git repo share one office (named after the repo folder)', () => {
    const a = officeFor(A('a', { cwd: '/w/oma/apps/web' }), none, git);
    const b = officeFor(A('b', { cwd: '/w/oma/packages/server' }), none, git);
    expect(a).toEqual({ id: officeId('/w/oma'), name: 'oma', path: '/w/oma' });
    expect(b).toEqual(a);
    expect(officeFor(A('c', { cwd: '/w/cuda/src' }), none, git).name).toBe('cuda');
  });

  it('non-git folder → the folder itself; herdr cwd is used when meta.cwd is missing', () => {
    expect(officeFor(A('a', { cwd: '/tmp/scratch' }), none, git)).toEqual({ id: officeId('/tmp/scratch'), name: 'scratch', path: '/tmp/scratch' });
    expect(agentCwd(A('h', { herdr: { cwd: '/w/oma/apps/web' } }))).toBe('/w/oma/apps/web');
    expect(officeFor(A('h', { herdr: { cwd: '/w/oma/apps/web' } }), none, git).name).toBe('oma');
  });

  it('subagents follow the parent office', () => {
    const parent = A('cc:p', { cwd: '/w/cuda/src' });
    const child = A('cc:p:s', { parent: 'cc:p', cwd: '/w/oma' }); // 자기 cwd보다 부모 우선
    expect(officeFor(child, (id) => (id === 'cc:p' ? parent : undefined), git).name).toBe('cuda');
    // 부모를 모르면 자기 정보로
    expect(officeFor(child, none, git).name).toBe('oma');
  });

  it('no cwd → meta.office if given, else the lounge', () => {
    expect(officeFor(A('api:1'), none, git)).toEqual(LOUNGE_OFFICE);
    expect(officeFor(A('bot', { office: 'Research' }), none, git)).toEqual({ id: officeId('name:Research'), name: 'Research', path: '' });
  });

  it('git root lookup is cached per path', () => {
    let calls = 0;
    const lookup = createGitRootLookup((cwd) => {
      calls++;
      return cwd === '/r/sub' ? '/r' : undefined;
    });
    expect([lookup('/r/sub'), lookup('/r/sub'), lookup('/nope'), lookup('/nope')]).toEqual(['/r', '/r', undefined, undefined]);
    expect(calls).toBe(2);
  });

  it('real git: this repo subfolder resolves to the repo root', () => {
    // dev-93: the real git call, with room for a busy machine (the 1 s limit is for the live bus, tested below)
    const lookup = createGitRootLookup((cwd) => runGit(cwd, 30_000));
    const root = lookup(process.cwd());
    expect(root && process.cwd().startsWith(root)).toBe(true);
    expect(lookup('/definitely/not/a/dir')).toBeUndefined();
  });

  it('dev-93: a git that timed out is asked again; a real answer is kept', () => {
    const answers: (string | undefined | null)[] = [null, '/w/oma', '/w/other'];
    let calls = 0;
    const lookup = createGitRootLookup(() => answers[calls++]);
    expect(lookup('/w/oma/src')).toBeUndefined();
    expect(lookup('/w/oma/src')).toBe('/w/oma');
    expect(lookup('/w/oma/src')).toBe('/w/oma');
    expect(calls).toBe(2);
    // a 1 ms limit can't finish: that is "don't know" (null), not "not a repo"
    expect(runGit(process.cwd(), 1)).toBeNull();
  });
});

describe('Bus offices', () => {
  const bus = () => new Bus({ office: (a, lookup) => officeFor(a, lookup, git) });

  it('assigns offices on events and webhook meta.office', () => {
    const b = bus();
    b.emit({ agentId: 'x', source: 'claude-code', kind: 'idle', ts: 1, meta: { cwd: '/w/oma/apps/web' } });
    b.emit({ agentId: 'w', source: 'webhook', kind: 'idle', ts: 1, meta: { office: 'Research' } });
    b.emit({ agentId: 'api:1', source: 'api', kind: 'idle', ts: 1 });
    expect(b.snapshot().agents.map((a: AgentState) => a.office?.name)).toEqual(['oma', 'Research', '공용 라운지']);
  });

  it('subagent created before its parent moves into the parent office once the parent appears', () => {
    const b = bus();
    const moved: string[] = [];
    b.emit({ agentId: 'cc:p:s', source: 'claude-code', kind: 'tool', ts: 1, meta: { parent: 'cc:p' } });
    expect(b.snapshot().agents[0]!.office).toEqual(LOUNGE_OFFICE);
    b.on('agent', (a) => moved.push(`${a.id}@${a.office?.name}`));
    b.emit({ agentId: 'cc:p', source: 'claude-code', kind: 'idle', ts: 2, meta: { cwd: '/w/cuda/src' } });
    expect(b.snapshot().agents.find((a) => a.id === 'cc:p:s')!.office!.name).toBe('cuda');
    expect(moved).toContain('cc:p:s@cuda');
  });
});

describe('memory parsers', () => {
  it('vm_stat: active + wired + compressor pages × page size', () => {
    const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     3710.
Pages active:                                 203600.
Pages inactive:                               202102.
Pages speculative:                               589.
Pages wired down:                             218128.
Pages occupied by compressor:                 100000.
`;
    expect(parseVmStat(text)).toBe(Math.round(((203600 + 218128 + 100000) * 16384) / 1048576));
    expect(parseVmStat('garbage')).toBeUndefined();
  });

  it('meminfo: MemTotal - MemAvailable', () => {
    expect(parseMeminfo('MemTotal:       16384000 kB\nMemFree:         100000 kB\nMemAvailable:    8192000 kB\n')).toBe(8000);
    expect(parseMeminfo('MemTotal: 1 kB')).toBeUndefined();
  });
});

describe('stable office cwd', () => {
  it('firstCwd reads the first cwd in the head of a transcript (with escapes)', async () => {
    const { firstCwd } = await import('./adapters/claudeCode.ts');
    expect(firstCwd('{"type":"mode"}\n{"cwd":"/w/lance","x":1}\n{"cwd":"/w/lance/core"}')).toBe('/w/lance');
    expect(firstCwd('{"cwd":"/w/a \\"q\\""}')).toBe('/w/a "q"');
    expect(firstCwd('{"type":"mode"}')).toBeUndefined();
  });

  it('adapter keeps the session start folder even after the agent cd-s into a nested repo', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { ClaudeCodeAdapter } = await import('./adapters/claudeCode.ts');
    const root = await mkdtemp(join(tmpdir(), 'oma-cwd-'));
    await mkdir(join(root, 'p'));
    const ts = new Date().toISOString();
    const line = (cwd: string, text: string) => JSON.stringify({ type: 'user', uuid: text, timestamp: ts, cwd, message: { content: text } });
    await writeFile(join(root, 'p', 's.jsonl'), [line('/w/lance', 'a'), line('/w/lance/core', 'b'), line('/w/lance/sdk', 'c')].join('\n') + '\n');
    const metas: unknown[] = [];
    const adapter = new ClaudeCodeAdapter({ root, usePolling: true });
    await adapter.start((e) => metas.push(e.meta?.cwd));
    await adapter.stop();
    await rm(root, { recursive: true, force: true });
    expect(metas.length).toBeGreaterThan(0);
    expect(new Set(metas)).toEqual(new Set(['/w/lance']));
  });

  it('herdr keeps its pane cwd under meta.herdr (transcript start folder decides the office)', async () => {
    const { diffHerdrAgents, parseHerdrList } = await import('./adapters/herdr.ts');
    const panes = parseHerdrList({ result: { agents: [{ agent: 'claude', agent_session: { value: 's' }, agent_status: 'idle', pane_id: 'p', cwd: '/w/lance' }] } })!;
    const [e] = diffHerdrAgents(new Map(), panes, 1);
    expect(e!.meta!.cwd).toBeUndefined();
    expect((e!.meta!.herdr as { cwd: string }).cwd).toBe('/w/lance');
    // 트랜스크립트가 없을 때는 herdr cwd로 오피스가 정해진다
    expect(officeFor({ id: 'cc:s', meta: e!.meta! }, none, git).path).toBe('/w/lance');
  });
});
