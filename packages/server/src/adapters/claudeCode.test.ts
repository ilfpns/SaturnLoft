import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '@oma/shared';
import { ClaudeCodeAdapter, classifyClaudePath, parseClaudeLine } from './claudeCode.ts';

const TS = '2026-12-26T19:39:22.279Z';
const T = Date.parse(TS);
const usage = { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 };

function assistant(content: unknown[], extra: Record<string, unknown> = {}) {
  return { type: 'assistant', timestamp: TS, message: { id: 'msg_1', content, stop_reason: 'tool_use', usage, ...extra } };
}
function user(content: unknown) {
  return { type: 'user', timestamp: TS, message: { role: 'user', content } };
}

describe('parseClaudeLine', () => {
  it.each<[string, unknown, Partial<AgentEvent> | null]>([
    ['assistant tool_use Bash → tool, command', assistant([{ type: 'tool_use', name: 'Bash', input: { command: 'pnpm   test\n--run' } }]), { kind: 'tool', detail: 'Bash: pnpm test --run' }],
    ['assistant tool_use Read → file name', assistant([{ type: 'tool_use', name: 'Read', input: { file_path: '/a/b/bus.ts' } }]), { kind: 'tool', detail: 'Read: bus.ts' }],
    ['assistant tool_use Edit → file name', assistant([{ type: 'tool_use', name: 'Edit', input: { file_path: '/x/y.md', old_string: 'a' } }]), { kind: 'tool', detail: 'Edit: y.md' }],
    ['assistant tool_use Write → file name', assistant([{ type: 'tool_use', name: 'Write', input: { file_path: '/x/z.json', content: '{}' } }]), { kind: 'tool', detail: 'Write: z.json' }],
    ['assistant tool_use other → first string field', assistant([{ type: 'tool_use', name: 'Grep', input: { pattern: 'foo.*bar', path: '/src' } }]), { kind: 'tool', detail: 'Grep: foo.*bar' }],
    ['assistant tool_use without string input → name only', assistant([{ type: 'tool_use', name: 'TodoWrite', input: { todos: [] } }]), { kind: 'tool', detail: 'TodoWrite' }],
    ['assistant thinking → thinking', assistant([{ type: 'thinking', thinking: '...' }]), { kind: 'thinking' }],
    ['assistant text + end_turn → done', assistant([{ type: 'text', text: '다 했습니다.\n확인해 주세요.' }], { stop_reason: 'end_turn' }), { kind: 'done', detail: '다 했습니다. 확인해 주세요.' }],
    ['end_turn detail drops markdown', assistant([{ type: 'text', text: '## 결과\n**네, 끝났습니다.** `pnpm test` 통과\n```ts\nconst a = 1\n```' }], { stop_reason: 'end_turn' }), { kind: 'done', detail: '결과 네, 끝났습니다. pnpm test 통과 const a = 1' }],
    ['assistant text otherwise → writing', assistant([{ type: 'text', text: '보겠습니다' }]), { kind: 'writing' }],
    ['assistant text + tool_use → tool', assistant([{ type: 'text', text: 'x' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }]), { kind: 'tool', detail: 'Bash: ls' }],
    ['user string → thinking', user('이거 해줘'), { kind: 'thinking', detail: '사용자 요청 처리 중' }],
    ['user text block → thinking', user([{ type: 'text', text: '이거 해줘' }]), { kind: 'thinking', detail: '사용자 요청 처리 중' }],
    ['user tool_result → thinking', user([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]), { kind: 'thinking' }],
    ['user tool_result is_error → error', user([{ type: 'tool_result', tool_use_id: 't', content: 'boom', is_error: true }]), { kind: 'error', detail: '도구 오류' }],
    ['ai-title → null', { type: 'ai-title', aiTitle: 'x' }, null],
    ['mode → null', { type: 'mode', mode: 'auto' }, null],
    ['attachment → null', { type: 'attachment', attachment: {}, timestamp: TS }, null],
    ['api-request-blob → null', { type: 'api-request-blob', message: { content: [{ type: 'thinking' }] } }, null],
    ['last-prompt → null', { type: 'last-prompt', lastPrompt: 'x' }, null],
    ['not an object → null', 'hello', null],
  ])('%s', (_label, line, expected) => {
    const got = parseClaudeLine(line, 1);
    if (expected === null) expect(got).toBeNull();
    else expect(got).toMatchObject({ ts: T, ...expected });
  });

  it('long end_turn text is cut to 80 chars', () => {
    const got = parseClaudeLine(assistant([{ type: 'text', text: 'a'.repeat(200) }], { stop_reason: 'end_turn' }));
    expect(got?.detail).toHaveLength(80);
  });

  it('usage → tokens (input + cache_read + cache_creation, output)', () => {
    expect(parseClaudeLine(assistant([{ type: 'thinking' }]))?.tokens).toEqual({ in: 1102, out: 50 });
    expect(parseClaudeLine(user('hi'))?.tokens).toBeUndefined();
  });

  it('timestamp missing → now', () => {
    expect(parseClaudeLine({ type: 'user', message: { content: 'x' } }, 42)?.ts).toBe(42);
  });
});

describe('classifyClaudePath', () => {
  it.each([
    ['proj/abc.jsonl', { sessionId: 'abc' }],
    ['proj/abc/subagents/agent-a1.jsonl', { sessionId: 'abc', subagentId: 'a1' }],
    ['proj/abc/subagents/agent-a1.meta.json', null],
    ['proj/abc/tool-results/x.jsonl', null],
    ['abc.jsonl', null],
  ])('%s', (rel, expected) => expect(classifyClaudePath(rel)).toEqual(expected));
});

describe('ClaudeCodeAdapter (fixture dir)', () => {
  let root: string | undefined;
  let adapter: ClaudeCodeAdapter | undefined;
  afterEach(async () => {
    await adapter?.stop();
    if (root) await rm(root, { recursive: true, force: true });
    adapter = undefined;
    root = undefined;
  });

  const jl = (...objs: unknown[]) => objs.map((o) => JSON.stringify(o)).join('\n') + '\n';

  it('maps main sessions and subagents to agents', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-cc-'));
    const proj = join(root, '-Users-me-Oh-my-Agents');
    await mkdir(join(proj, 'sess1', 'subagents'), { recursive: true });
    await mkdir(join(proj, 'sess1', 'tool-results'), { recursive: true });
    const cwd = '/Users/me/Oh-my-Agents';
    await writeFile(
      join(proj, 'sess1.jsonl'),
      jl(
        { ...user('시작'), cwd, sessionId: 'sess1' },
        { ...assistant([{ type: 'thinking' }]), cwd },
        { ...assistant([{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }]), cwd }, // 같은 msg_1: 토큰 중복 X
      ),
    );
    await writeFile(
      join(proj, 'sess1', 'subagents', 'agent-ab12.jsonl'),
      jl({ ...user('폴더 구조를 조사하고 요약해 줘. 파일마다 역할을 자세하게 부탁해'), agentId: 'ab12', isSidechain: true, cwd }),
    );
    await writeFile(join(proj, 'sess1', 'tool-results', 'x.jsonl'), jl(user('무시')));

    const events: AgentEvent[] = [];
    adapter = new ClaudeCodeAdapter({ root, usePolling: true, now: () => T + 60_000 });
    expect(await adapter.detect()).toBe(true);
    await adapter.start((e) => events.push(e));

    const main = events.filter((e) => e.agentId === 'cc:sess1');
    expect(main.map((e) => e.kind)).toEqual(['thinking', 'thinking', 'tool']);
    expect(main.every((e) => e.name === 'Oh-my-Agents' && e.source === 'claude-code')).toBe(true);
    // 같은 msg_1이 두 줄 → 한 번만. 세션 누적 usage 스냅샷이 이벤트에 실린다
    expect(main.at(-1)!.usage).toMatchObject({ input: 2, cacheRead: 1000, cacheWrite5m: 100, cacheWrite1h: 0, output: 50, turns: 1 });
    expect(main.every((e) => e.tokens === undefined)).toBe(true);

    const sub = events.filter((e) => e.agentId === 'cc:sess1:ab12');
    expect(sub).toHaveLength(1);
    expect(sub[0]).toMatchObject({ name: '폴더 구조를 조사하고 요약해 줘. 파일마다 역할을 자…', meta: { parent: 'cc:sess1' } });
    expect(sub[0]!.name).toHaveLength(30);
    expect(events).toHaveLength(4); // tool-results 아래는 무시

    // ai-title이 나오면 이후 이름은 제목
    await appendFile(
      join(proj, 'sess1.jsonl'),
      jl({ type: 'ai-title', aiTitle: '버스 구현', sessionId: 'sess1' }, { ...assistant([{ type: 'text', text: '끝' }], { id: 'msg_2', stop_reason: 'end_turn' }), cwd }),
    );
    await vi.waitFor(() => expect(events).toHaveLength(5));
    expect(events[4]).toMatchObject({ agentId: 'cc:sess1', kind: 'done', name: '버스 구현' });
    expect(events[4]!.usage).toMatchObject({ input: 4, output: 100, cacheRead: 2000, contextTokens: 1102 });
  });

  it('does not revive an old session whose file was only touched by metadata lines', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-cc-'));
    const proj = join(root, '-Users-me-Lepus');
    await mkdir(proj, { recursive: true });
    const file = join(proj, 'old.jsonl');
    // 마지막 실제 이벤트는 15일 전, 그 뒤로 timestamp 없는 메타 줄만 붙음 (mtime은 지금)
    const oldTs = new Date(T - 15 * 86400_000).toISOString();
    await writeFile(file, jl({ ...assistant([{ type: 'text', text: '끝' }], { stop_reason: 'end_turn' }), timestamp: oldTs }, { type: 'permission-mode', permissionMode: 'auto' }, { type: 'atis-latch' }));
    const events: AgentEvent[] = [];
    let now = T;
    adapter = new ClaudeCodeAdapter({ root, usePolling: true, now: () => now });
    await adapter.start((e) => events.push(e));
    expect(events).toEqual([]);
    // 새 줄이 붙으면 그때 생긴다
    now = T + 1000;
    await appendFile(file, jl({ ...user('다시 시작'), timestamp: new Date(now).toISOString() }));
    await vi.waitFor(() => expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual(['cc:old:thinking']));
  });

  it('meta carries permissionMode and the last human prompt (conflict scanner)', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-cc-'));
    const proj = join(root, '-Users-me-app');
    await mkdir(proj, { recursive: true });
    const cwd = '/Users/me/app';
    await writeFile(
      join(proj, 'pm.jsonl'),
      jl(
        { type: 'permission-mode', permissionMode: 'plan' },
        { ...user('Read and do .oma/tasks/app-dev--1.md'), cwd },
        { ...user('<command-name>/clear</command-name>'), cwd },
        { ...assistant([{ type: 'text', text: 'ok' }], { stop_reason: 'end_turn' }), cwd, gitBranch: 'oma/app-dev-1' },
      ),
    );
    const events: AgentEvent[] = [];
    adapter = new ClaudeCodeAdapter({ root, usePolling: true, now: () => T + 60_000 });
    await adapter.start((e) => events.push(e));
    // dev3-47: the session's git branch rides along for the agent panel
    expect(events.at(-1)!.meta).toMatchObject({ permissionMode: 'plan', gitBranch: 'oma/app-dev-1', lastPrompt: { text: 'Read and do .oma/tasks/app-dev--1.md', ts: T } });
  });

  it('a session that ended (/exit, /clear → cost-state line) replays as offline, and only new lines revive it', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-cc-'));
    const proj = join(root, '-Users-me-Oh-my-Agents');
    await mkdir(proj, { recursive: true });
    const file = join(proj, 'gone.jsonl');
    const cwd = '/Users/me/Oh-my-Agents';
    await writeFile(
      file,
      jl({ ...user('커밋해 줘'), cwd }, { ...assistant([{ type: 'text', text: '커밋했습니다' }], { stop_reason: 'end_turn' }), cwd }, { type: 'stop_hook_summary', timestamp: TS }, { type: 'cost-state', totalCostUSD: 1 }, { type: 'last-prompt' }),
    );
    const events: AgentEvent[] = [];
    let now = T + 8 * 60_000; // 8분 뒤 서버 재시작
    adapter = new ClaudeCodeAdapter({ root, usePolling: true, now: () => now });
    await adapter.start((e) => events.push(e));
    expect(events.map((e) => e.kind)).toEqual(['thinking', 'done', 'offline']);
    // 오래 전에 끝난 세션이 방금 나간 것처럼 보이지 않게: 마지막 활동 바로 뒤
    expect(events[2]).toMatchObject({ agentId: 'cc:gone', ts: T + 1, name: 'Oh-my-Agents', detail: '세션 종료' });

    // --resume: 새 줄이 붙으면 다시 산다
    now += 1000;
    await appendFile(file, jl({ ...user('다시'), timestamp: new Date(now).toISOString(), cwd }));
    await vi.waitFor(() => expect(events.map((e) => e.kind)).toEqual(['thinking', 'done', 'offline', 'thinking']));
    // 실시간으로 끝나면 지금 시각으로 offline
    now += 1000;
    await appendFile(file, jl({ type: 'cost-state', totalCostUSD: 2 }));
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'offline', ts: now }));
  });

  it('a session herdr reported as ended is not revived by replay, only by newly appended lines', async () => {
    root = await mkdtemp(join(tmpdir(), 'oma-cc-'));
    const proj = join(root, '-Users-me-Oh-my-Agents');
    await mkdir(proj, { recursive: true });
    const file = join(proj, 'old.jsonl');
    await writeFile(file, jl(user('일해'), assistant([{ type: 'text', text: '끝' }], { stop_reason: 'end_turn' })));
    const events: AgentEvent[] = [];
    let now = T + 60_000;
    adapter = new ClaudeCodeAdapter({ root, usePolling: true, now: () => now });
    adapter.endSession('old');
    adapter.endSession('../bad'); // 이상한 id는 무시
    await adapter.start((e) => events.push(e));
    expect(events).toEqual([]);
    now += 1000;
    await appendFile(file, jl({ ...user('다시'), timestamp: new Date(now).toISOString() }));
    await vi.waitFor(() => expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual(['cc:old:thinking']));
  });

  it('detect() is false when the directory is missing', async () => {
    expect(await new ClaudeCodeAdapter({ root: join(tmpdir(), 'oma-nope-' + Date.now()) }).detect()).toBe(false);
  });
});
