import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dayKey, type AgentEvent } from '@oma/shared';
import { GeminiCliAdapter, GeminiUsageState, geminiText, parseGeminiLine } from './geminiCli.ts';

// 합성 픽스처: chatRecordingTypes.ts의 MessageRecord / PartialMetadataRecord 모양 (실제 데이터 아님)
const TS = '2026-12-24T02:08:43.879Z';
const T = Date.parse(TS);
const SID = '3f2a9c1e-0000-4000-8000-00000000ge01';
const meta = { sessionId: SID, projectHash: 'a'.repeat(64), startTime: TS, lastUpdated: TS, kind: 'main' };
const msg = (id: string, type: string, extra: Record<string, unknown> = {}) => ({ id, timestamp: TS, type, content: '', ...extra });
const call = (status: string, name = 'run_shell_command') => ({ id: `c-${status}`, name, args: {}, status, timestamp: TS });
const jl = (...objs: unknown[]) => objs.map((o) => JSON.stringify(o)).join('\n') + '\n';

describe('parseGeminiLine', () => {
  it.each<[string, unknown, Partial<AgentEvent> | null]>([
    ['user → thinking', msg('u1', 'user', { content: [{ text: 'fix it' }] }), { kind: 'thinking' }],
    ['gemini text, no tool calls → done (plain detail)', msg('g1', 'gemini', { content: '**All set.**\n- 2 files' }), { kind: 'done', detail: 'All set. 2 files' }],
    ['gemini only thoughts → thinking', msg('g2', 'gemini', { thoughts: [{ subject: 's', description: 'd', timestamp: TS }] }), { kind: 'thinking' }],
    ['scheduled tool call → tool', msg('g3', 'gemini', { toolCalls: [call('scheduled', 'read_file')] }), { kind: 'tool', detail: 'read_file' }],
    ['executing tool call → tool', msg('g3', 'gemini', { toolCalls: [call('success'), call('executing')] }), { kind: 'tool', detail: 'run_shell_command' }],
    ['all tool calls finished → thinking', msg('g3', 'gemini', { toolCalls: [call('success'), call('error'), call('cancelled')] }), { kind: 'thinking' }],
    ['awaiting_approval → waiting-user', msg('g3', 'gemini', { toolCalls: [call('awaiting_approval')] }), { kind: 'waiting-user' }],
    ['error → error', msg('e1', 'error', { content: 'Quota exceeded' }), { kind: 'error', detail: 'Quota exceeded' }],
    ['info → null', msg('i1', 'info', { content: 'Request cancelled.' }), null],
    ['metadata line → null', meta, null],
    ['$set → null', { $set: { lastUpdated: TS } }, null],
    ['$patch → null', { $patch: { id: 'g3', toolCalls: [] } }, null],
    ['$rewindTo → null', { $rewindTo: 'u1' }, null],
  ])('%s', (_label, obj, expected) => {
    const got = parseGeminiLine(obj, 1);
    if (expected === null) expect(got).toBeNull();
    else expect(got).toMatchObject({ ts: T, ...expected });
  });

  it('geminiText reads string / Part / Part[] and skips thought parts', () => {
    expect(geminiText('hi')).toBe('hi');
    expect(geminiText({ text: 'a' })).toBe('a');
    expect(geminiText([{ text: 'a' }, { thought: true, text: 'secret' }, { functionCall: {} }, 'b'])).toBe('a b');
  });
});

describe('GeminiUsageState', () => {
  it('sums tokens per message id, replacing re-appended messages', () => {
    const u = new GeminiUsageState();
    const tokens = { input: 100, output: 20, cached: 60, thoughts: 5, tool: 3, total: 128 };
    u.add(meta);
    u.add(msg('u1', 'user'));
    u.add(msg('g1', 'gemini', { model: 'gemini-2.5-pro', tokens }));
    u.add(msg('g1', 'gemini', { model: 'gemini-2.5-pro', tokens, toolCalls: [call('success')] })); // 같은 id 다시
    u.add(msg('g2', 'gemini', { tokens: { input: 150, output: 10, cached: 100, total: 160 } }));
    expect(u.snapshot(T)).toEqual({
      input: 40 + 3 + 50,
      cacheRead: 160,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      output: 25 + 10,
      turns: 1,
      model: 'gemini-2.5-pro',
      contextTokens: 150,
      firstTs: T,
      daily: { [dayKey(T)]: { input: 93, cacheRead: 160, cacheWrite5m: 0, cacheWrite1h: 0, output: 35 } },
    });
  });
});

describe('GeminiCliAdapter (fixture dir)', () => {
  let home: string | undefined;
  let adapter: GeminiCliAdapter | undefined;
  afterEach(async () => {
    await adapter?.stop();
    if (home) await rm(home, { recursive: true, force: true });
    adapter = undefined;
    home = undefined;
  });

  it.runIf(process.platform !== 'win32')('a named pipe as .project_root or session file does not hang start() (sec-10 S10-1)', async () => {
    const { execFileSync } = await import('node:child_process');
    home = await mkdtemp(join(tmpdir(), 'oma-gemini-'));
    const slug = join(home, 'tmp', 'my-repo');
    await mkdir(join(slug, 'chats'), { recursive: true });
    execFileSync('mkfifo', [join(slug, '.project_root')]);
    execFileSync('mkfifo', [join(slug, 'chats', 'session-2026-12-24T02-00-aaaaaaaa.jsonl')]);
    await writeFile(join(slug, 'chats', 'session-2026-12-24T02-08-3f2a9c1e.jsonl'), jl(meta, msg('u1', 'user')));
    const events: AgentEvent[] = [];
    adapter = new GeminiCliAdapter({ home, usePolling: true, now: () => T + 60_000 });
    await adapter.start((e) => events.push(e));
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'thinking')).toBe(true));
    expect(events.every((e) => e.meta?.cwd === undefined)).toBe(true);
  }, 5_000);

  it('is not detected until ~/.gemini/tmp exists', async () => {
    home = await mkdtemp(join(tmpdir(), 'oma-gemini-'));
    adapter = new GeminiCliAdapter({ home });
    expect(await adapter.detect()).toBe(false);
    await mkdir(join(home, 'tmp'));
    expect(await adapter.detect()).toBe(true);
    expect(adapter.sourceInfo()).toEqual({ beta: true });
  });

  it('reads chats/session-*.jsonl as gemini-cli agents, cwd from .project_root', async () => {
    home = await mkdtemp(join(tmpdir(), 'oma-gemini-'));
    const slug = join(home, 'tmp', 'my-repo');
    await mkdir(join(slug, 'chats', SID), { recursive: true });
    await writeFile(join(slug, '.project_root'), '/Users/me/my-repo');
    const file = join(slug, 'chats', 'session-2026-12-24T02-08-3f2a9c1e.jsonl');
    await writeFile(
      file,
      jl(
        meta,
        msg('u1', 'user', { content: [{ text: 'add tests' }] }),
        msg('g1', 'gemini', { model: 'gemini-2.5-pro', toolCalls: [call('scheduled', 'read_file')] }),
        { $set: { lastUpdated: TS } },
        msg('g1', 'gemini', { model: 'gemini-2.5-pro', toolCalls: [call('success', 'read_file')], tokens: { input: 100, output: 20, cached: 60, total: 120 } }),
      ),
    );
    // 하위 에이전트 기록과 다른 폴더는 읽지 않는다
    await writeFile(join(slug, 'chats', SID, 'sub-1.jsonl'), jl(msg('s1', 'user')));
    await mkdir(join(slug, 'checkpoints'));
    await writeFile(join(slug, 'checkpoints', 'session-x.jsonl'), jl(msg('s2', 'user')));

    const events: AgentEvent[] = [];
    adapter = new GeminiCliAdapter({ home, usePolling: true, now: () => T + 60_000 });
    expect(await adapter.detect()).toBe(true);
    await adapter.start((e) => events.push(e));

    expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual([`gemini:${SID}:thinking`, `gemini:${SID}:tool`, `gemini:${SID}:thinking`]);
    expect(events[1]).toMatchObject({ source: 'gemini-cli', name: 'my-repo', detail: 'read_file', meta: { cwd: '/Users/me/my-repo', transcript: file, beta: true } });
    expect(events[2]!.usage).toMatchObject({ input: 40, cacheRead: 60, output: 20, turns: 1, model: 'gemini-2.5-pro' });

    await appendFile(file, jl(msg('g2', 'gemini', { content: 'Tests added.' })));
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'done', detail: 'Tests added.' }));
  });

  it('falls back to projects.json, then to the file name without metadata', async () => {
    home = await mkdtemp(join(tmpdir(), 'oma-gemini-'));
    const chats = join(home, 'tmp', 'other-1', 'chats');
    await mkdir(chats, { recursive: true });
    await writeFile(join(home, 'projects.json'), JSON.stringify({ projects: { '/Users/me/other': 'other-1' } }));
    await writeFile(join(chats, 'session-2026-12-24T02-08-abcd1234.jsonl'), jl(msg('u1', 'user')));
    const events: AgentEvent[] = [];
    adapter = new GeminiCliAdapter({ home, usePolling: true, now: () => T + 60_000 });
    await adapter.start((e) => events.push(e));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ agentId: 'gemini:session-2026-12-24T02-08-abcd1234', name: 'other', meta: { cwd: '/Users/me/other' } });
  });

  it('legacy hash slug without a project root → no cwd (lounge)', async () => {
    home = await mkdtemp(join(tmpdir(), 'oma-gemini-'));
    const chats = join(home, 'tmp', 'f'.repeat(64), 'chats');
    await mkdir(chats, { recursive: true });
    await writeFile(join(chats, 'session-2026-12-24T02-08-3f2a9c1e.jsonl'), jl(meta, msg('u1', 'user')));
    const events: AgentEvent[] = [];
    adapter = new GeminiCliAdapter({ home, usePolling: true, now: () => T + 60_000 });
    await adapter.start((e) => events.push(e));
    expect(events).toHaveLength(1);
    expect(events[0]!.name).toBeUndefined();
    expect(events[0]!.meta).toEqual({ transcript: expect.any(String), beta: true });
  });

  it('skips sessions whose replayed events are all older than 30 minutes', async () => {
    home = await mkdtemp(join(tmpdir(), 'oma-gemini-'));
    const chats = join(home, 'tmp', 'p', 'chats');
    await mkdir(chats, { recursive: true });
    await writeFile(join(chats, 'session-old.jsonl'), jl(meta, msg('u1', 'user')));
    const events: AgentEvent[] = [];
    adapter = new GeminiCliAdapter({ home, usePolling: true, now: () => T + 31 * 60_000 });
    await adapter.start((e) => events.push(e));
    expect(events).toEqual([]);
  });
});
