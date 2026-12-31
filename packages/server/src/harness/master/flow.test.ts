import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessConfig, MergeCard, MergeDoneData, PermissionWait, ProgressEvent, ProposalCard, RoleDef, Task } from '@oma/shared';
import { parseRole, proposalRel } from '@oma/harness-core';
import { HarnessRuntime, HerdrCallError, HerdrDispatcher, PROGRESS_FILE, type GuardPolicy, type HerdrExec } from '@oma/harness-runtime';
import { CLAUDE_BASH_2026_12, CLAUDE_CHOICE } from '../../../../harness-runtime/src/permission.fixtures.ts';
import { Bus } from '../../bus.ts';
import type { LlmClient } from '../../adapters/apiKey.ts';
import { GitRunner } from '../../git/exec.ts';
import type { Harness, HarnessContext } from '../index.ts';
import { isOmaError } from '../oma/service.ts';
import { MasterFlow } from './flow.ts';

/**
 * NS1a 완료 시나리오 (brief-34 §6, 가짜 herdr + 진짜 git 임시 저장소):
 * "README에 사용법 한 줄 추가해줘" → 제안 카드 → [목표 만들기] → 진행 줄(권한 질문 카드 포함) → 합치기 카드 → 합치기 → 결과 요약
 */

const sh = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await sh('git', args, { cwd })).stdout;

const role = (name: string, over: Partial<RoleDef> = {}): RoleDef => ({
  name,
  kind: 'claude',
  orchestrator: false,
  permissions: { write: true, git: 'none', paths: [] },
  context: { clearAt: 100, keepForFollowUp: true },
  lang: 'en',
  extra: {},
  body: '',
  ...over,
});
const ROLES = [role('master', { orchestrator: true, permissions: { write: false, git: 'read', paths: [] } }), role('dev')];

/** Claude 권한 질문 화면 */
const permScreen = (cmd: string) =>
  ['⏺ Running the tests', '╭────────────────────╮', '│ Bash command       │', '│                    │', `│   ${cmd}`, '│   Run tests        │', '│                    │', '│ Do you want to proceed? │', '│ ❯ 1. Yes           │', "│   2. Yes, and don't ask again for npm test commands │", '│   3. No, and tell Claude what to do differently (esc) │', '╰────────────────────╯'].join('\n');

function fakeHerdr(names: string[]) {
  const status = new Map<string, 'idle' | 'working' | 'blocked'>(names.map((n) => [n, 'idle']));
  const screens = new Map<string, string>();
  const keys: string[][] = [];
  /** called after each send-keys (a test can change the screen the key leads to) */
  const hooks: { afterKey?: (agent: string, key: string) => void } = {};
  const exec: HerdrExec = async (args) => {
    const [, cmd, name] = args;
    if (args[0] === 'pane' && cmd === 'send-text') {
      keys.push(['pane', ...args.slice(2)]);
      return '{}';
    }
    const info = (n: string) => ({ name: n, pane_id: `p-${n}`, agent: 'claude', agent_status: status.get(n), agent_session: { value: `s-${n}` } });
    if (cmd === 'list') return JSON.stringify({ result: { agents: [...status.keys()].map(info) } });
    if (!name || !status.has(name)) throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
    if (cmd === 'prompt') {
      if (args[3] !== '/clear') status.set(name, 'working');
      return '{}';
    }
    if (cmd === 'read') return screens.get(name) ?? 'working…';
    if (cmd === 'send-keys') {
      keys.push(args.slice(2));
      hooks.afterKey?.(name, args[3]!);
      return '{}';
    }
    if (cmd === 'wait' || cmd === 'get') return '{}';
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  return { exec, status, screens, keys, hooks };
}

let base: string;
let root: string;
beforeEach(async () => {
  flows.length = 0;
  base = await realpath(await mkdtemp(join(tmpdir(), 'oma-ns1-')));
  root = join(base, 'repo');
  await mkdir(root);
  await git(root, 'init', '-q', '-b', 'main');
  await git(root, 'config', 'user.email', 'ns1@example.com');
  await git(root, 'config', 'user.name', 'NS1 Test');
  await git(root, 'config', 'commit.gpgsign', 'false');
  await writeFile(join(root, 'README.md'), '# Demo\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  await writeFile(join(root, '.git', 'info', 'exclude'), '.oma/\n');
  await mkdir(join(root, '.oma', 'tasks'), { recursive: true });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** dev2-51: wait for a condition (event-driven by polling, bounded) — never a fixed 1 s, so load can't flip the result */
async function until(cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('until: condition not met');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** 이 테스트에서 만든 MasterFlow (drain이 모두 기다린다) */
const flows: MasterFlow[] = [];
const keep = (f: MasterFlow) => (flows.push(f), f);

describe('NS1a Master flow (fake herdr, real git)', () => {
  const config: HarnessConfig = { prefix: 'ns', testCommand: 'npm test', dailyBudgetUsd: null, lang: { user: 'ko', worker: 'en' }, hooksConsent: false, createdAt: '', version: 1 };
  const ctx = (): HarnessContext => ({ bus: new Bus(), agents: () => [], llm: {} as LlmClient });
  /** 리더 계획 없이 목표 = Task 하나 (기존 역할 dev) */
  const planner: Harness = { id: 'fake', plan: async (goal) => [{ id: 'readme', title: 'README usage line', goal, deps: [], status: 'queued', role: 'dev' } as Task] };

  function setup(permRecheckMs = 0, freeTextAnswers = false) {
    const h = fakeHerdr(['ns-master', 'ns-dev']);
    const events: ProgressEvent[] = [];
    const policies: { agent: string; policy: GuardPolicy }[] = [];
    let flow!: MasterFlow;
    const rt: HarnessRuntime = new HarnessRuntime({
      officeId: 'o',
      root,
      prefix: 'ns',
      roles: async () => ROLES,
      config: async () => config,
      dispatcher: new HerdrDispatcher({ prefix: 'ns', exec: h.exec }),
      planner,
      ctx: ctx(),
      git: new GitRunner(),
      runTest: async () => ({ ok: true, command: 'npm test', code: 0, tail: '3 passed', ms: 1 }),
      tickMs: 0,
      watch: false,
      onTask: (t) => void flow.onTask('o', t, rt),
      onGates: (g) => void flow.onGates('o', g, rt),
    });
    flow = new MasterFlow({
      office: async () => ({ root, prefix: 'ns', roles: async () => ROLES }),
      runtime: async () => rt,
      git: new GitRunner(),
      herdr: h.exec,
      guard: { write: async (_root, agent, policy) => void policies.push({ agent, policy }) },
      broadcast: (_o, e) => events.push(e),
      permRecheckMs,
      freeTextAnswers,
    });
    keep(flow);
    return { h, rt, flow, events, policies };
  }
  /** 비동기 알림(onTask/onGates → flow)이 끝날 때까지 */
  /**
   * 비동기 알림(onTask/onGates → flow)이 끝날 때까지 — 타이머가 아니라 런타임 게이트 단계와 MasterFlow의 처리 중인 일이 모두 끝날 때까지
   * (flow 처리가 새 tick·게이트를 부를 수 있어서 둘 다 조용해질 때까지 반복)
   */
  const drain = async (rt: HarnessRuntime) => {
    for (let i = 0; i < 50; i++) {
      await rt.settle();
      await Promise.all(flows.map((f) => f.idle()));
      await new Promise((r) => setImmediate(r));
      if (!(rt as unknown as { pipelineRuns: Set<unknown> }).pipelineRuns.size && !(rt as unknown as { ticking?: unknown }).ticking && flows.every((f) => !(f as unknown as { inflight: Set<unknown> }).inflight.size)) return;
    }
  };

  it('README one-liner: card → accept → progress lines incl. permission card → merge card → merge → summary', async () => {
    const { h, rt, flow, events, policies } = setup();
    await rt.start();

    // ① 대화 턴: lead 정책 outputs = 이 턴의 제안 파일 하나, lead 글에 붙일 안내
    const turn = await flow.chatTurn('o', 'ns-master');
    if (isOmaError(turn)) throw new Error('turn');
    expect(turn.n).toBe(1);
    expect(turn.note).toContain(join(root, proposalRel('ns-master', 1)));
    expect(policies.at(-1)).toMatchObject({ agent: 'ns-master', policy: { readOnly: true, outputs: [join(root, proposalRel('ns-master', 1))], taskId: 'chat-1' } });
    // lead가 제안 파일을 씀 (신뢰하지 않는 입력)
    await writeFile(join(root, proposalRel('ns-master', 1)), JSON.stringify({ goal: 'README에 사용법 한 줄 추가', criteria: ['README has a "Usage" line'], roles: ['dev'], tierHint: 'XS' }));
    const card = await flow.afterChatTurn('o', 'ns-master', 1);
    expect(card).toMatchObject({ id: 'proposal:ns-master:1', kind: 'chat.proposal', data: { proposalId: 'ns-master:1', goal: 'README에 사용법 한 줄 추가', roles: ['dev'], tierHint: 'XS', state: 'open' } });
    // 그냥 대화 턴 = 카드 없음
    expect(await flow.afterChatTurn('o', 'ns-master', 2)).toBeUndefined();

    // ② [목표 만들기]
    const acc = await flow.accept('o', 'ns-master:1', {});
    expect(acc).toMatchObject({ data: { state: 'accepted', taskIds: ['readme'] } });
    expect(await flow.accept('o', 'ns-master:1', {})).toMatchObject({ status: 409 });
    expect(rt.tasks()[0]!.goal).toContain('Acceptance criteria the user confirmed in chat:\n- README has a "Usage" line');
    // qa-28 N1: the criteria stay in the instruction (goal) only — the title and the batch title are the first line
    expect(rt.tasks()[0]!.title).not.toContain('Acceptance criteria');
    expect(rt.tasks()[0]!.goalBatch).toMatchObject({ title: 'README에 사용법 한 줄 추가' });
    await rt.tick();
    await drain(rt);
    const line = () => events.filter((e) => e.id === 'task:readme').at(-1)!;
    expect(line()).toMatchObject({ kind: 'task.working', agent: 'ns-dev', data: { step: 'work' } });

    // ③ 권한 질문: pane이 막힘 → 질문 줄 → 이번 한 번 허용 (화면 다시 읽고 키 하나)
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', permScreen('npm test'));
    await rt.tick();
    await drain(rt);
    const perm = events.filter((e) => e.id === 'perm:ns-dev').at(-1)!;
    expect(perm).toMatchObject({ kind: 'pane.waitingPermission', agent: 'ns-dev', role: 'dev', taskId: 'readme', data: { tool: 'Bash', writes: false, oneTimeAllowed: true, inChat: true, state: 'waiting' } });
    const list = await flow.permissions('o');
    expect(list).toMatchObject({ waits: [{ agent: 'ns-dev', tool: 'Bash', oneTimeAllowed: true }] });
    const fp = (perm.data as unknown as PermissionWait).fingerprint;
    expect(await flow.answer('o', 'ns-dev', { action: 'allow', fingerprint: 'stale' })).toMatchObject({ status: 409 });
    expect(await flow.answer('o', 'other-dev', { action: 'allow', fingerprint: fp })).toMatchObject({ status: 400 });
    // 함: 권한 질문이 "지금 확인할 것"에 (진행 줄과 같은 id)
    const ibPerm = await flow.inbox('o');
    if (isOmaError(ibPerm)) throw new Error('inbox');
    expect(ibPerm.items.map((i) => i.id)).toEqual(['perm:ns-dev']);
    expect(ibPerm.items[0]).toMatchObject({ kind: 'permission', feedId: 'perm:ns-dev', primary: { body: { action: 'allow', fingerprint: fp } } });
    expect(ibPerm.head).toMatchObject({ phase: 'waiting', chip: 'waiting', next: 'open-inbox' });
    // qa-28 M2: the badge count names the asking pane, so the web doesn't count that agent again as "waiting"
    const counter = keep(new MasterFlow({ office: async () => ({ root, prefix: 'ns', roles: async () => ROLES }), runtime: async () => rt, peekRuntime: () => rt, broadcast: () => undefined }));
    expect(await counter.inboxCounts(['o'])).toEqual({ total: 1, offices: { o: 1 }, asking: { o: ['ns-dev'] } });
    expect(await flow.answer('o', 'ns-dev', { action: 'allow', fingerprint: fp })).toMatchObject({ answered: 'allowed' });
    expect(h.keys).toEqual([['ns-dev', '1']]);
    expect(events.filter((e) => e.id === 'perm:ns-dev').at(-1)!.data).toMatchObject({ state: 'allowed' });
    h.screens.delete('ns-dev');
    h.status.set('ns-dev', 'working');
    await rt.tick();

    // ④ 일을 끝냄 → 테스트 → (리뷰 역할 없음) → 통합 → main 합치기 승인 대기
    const task = rt.tasks().find((t) => t.id === 'readme')!;
    await writeFile(join(task.worktree!, 'README.md'), '# Demo\n\nUsage: `npx demo`\n');
    await writeFile(join(task.worktree!, 'USAGE.md'), 'run it\n');
    h.status.set('ns-dev', 'idle');
    await writeFile(join(root, task.resultPath!), 'status: done\nchanged: README.md usage line, USAGE.md\nverify: npm test 3 passed\ndev done\n');
    await rt.checkResult(task.resultPath!);
    await drain(rt);
    await rt.tick();
    await drain(rt);
    const kinds = events.filter((e) => e.id === 'task:readme').map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['task.working', 'task.done']));
    expect(line()).toMatchObject({ kind: 'task.done', data: { firstForAgent: true, merged: true } });
    const gate = rt.gates().find((g) => g.kind === 'merge-main' && g.status === 'pending')!;
    expect(gate).toBeTruthy();
    const waiting = events.filter((e) => e.id === `merge:${gate.id}`).at(-1)!;
    expect(waiting).toMatchObject({ kind: 'merge.waiting', link: { kind: 'gate', id: gate.id } });
    expect((waiting.data!.files as MergeDoneData['files']).sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'README.md', status: 'M' },
      { path: 'USAGE.md', status: 'A' },
    ]);

    // 함: main 합치기 승인 (권한 질문은 답해서 사라짐) + 개수 알림
    const ibMerge = await flow.inbox('o');
    if (isOmaError(ibMerge)) throw new Error('inbox');
    expect(ibMerge.items.map((i) => i.id)).toEqual([`gate:${gate.id}`]);
    expect(ibMerge.items[0]).toMatchObject({ kind: 'merge-main', primary: { url: `/api/offices/o/gates/${gate.id}/approve` }, feedId: `merge:${gate.id}` });
    const pushed: [number, string][] = [];
    const watcher = new MasterFlow({ office: async () => ({ root, prefix: 'ns', roles: async () => ROLES }), runtime: async () => rt, peekRuntime: () => rt, broadcast: () => undefined, onInbox: (_o, count, head) => pushed.push([count, head.phase]) });
    await watcher.onGates('o', rt.gates(), rt);
    await watcher.idle();
    expect(pushed.at(-1)).toEqual([1, 'waiting']);
    expect(await watcher.inboxCounts(['o'])).toEqual({ total: 1, offices: { o: 1 } });

    // ⑤ 합치기 카드 (D108: main은 항상 묻는다)
    const mc = (await flow.mergeCard('o', gate.id)) as MergeCard;
    expect(mc).toMatchObject({ gateId: gate.id, status: 'pending', by: ['ns-dev'], files: { total: 2, added: 1, changed: 1, deleted: 0 }, tests: [{ taskId: 'readme', ok: true }], revertible: true, taskIds: ['readme'] });
    expect(await flow.mergeCard('o', 'nope')).toMatchObject({ status: 404 });
    // qa-30 A1: [합치기] is bound to what the card showed — the integration branch moves (another task's commit) → 409, nothing merged
    expect(mc.rev).toMatch(/^[0-9a-f]{16}$/);
    const head = (await git(root, 'rev-parse', 'oma/integration')).trim();
    const tree = (await git(root, 'rev-parse', `${head}^{tree}`)).trim();
    const extra = (await git(root, 'commit-tree', tree, '-p', head, '-m', 'another task')).trim();
    await git(root, 'update-ref', 'refs/heads/oma/integration', extra);
    const moved = (await flow.mergeCard('o', gate.id)) as MergeCard;
    expect(moved.rev).not.toBe(mc.rev);
    expect(await flow.approveMerge('o', gate.id, { rev: mc.rev })).toMatchObject({ status: 409, errorMsg: { code: 'master.mergeChanged' } });
    expect(await flow.approveMerge('o', gate.id, {})).toMatchObject({ status: 409, errorMsg: { code: 'master.mergeChanged' } });
    expect(rt.gates().find((g) => g.id === gate.id)!.status).toBe('pending');
    expect(await git(root, 'show', 'main:README.md')).not.toContain('Usage:');
    await git(root, 'update-ref', 'refs/heads/oma/integration', head);
    expect(((await flow.mergeCard('o', gate.id)) as MergeCard).rev).toBe(mc.rev);
    // [합치기] with the shown rev = the gate approval
    expect(await flow.approveMerge('o', gate.id, { rev: mc.rev })).toMatchObject({ status: 'approved' });
    expect(await flow.approveMerge('o', gate.id, { rev: mc.rev })).toMatchObject({ status: 409 });
    await drain(rt);
    const done = events.filter((e) => e.id === `merge:${gate.id}`).at(-1)!;
    expect(done.kind).toBe('merge.done');
    const data = done.data as unknown as MergeDoneData;
    expect(data.files.map((f) => f.path).sort()).toEqual(['README.md', 'USAGE.md']);
    expect(data.summaries).toEqual([{ taskId: 'readme', title: 'README usage line', text: expect.stringContaining('changed: README.md usage line') }]);
    expect(await git(root, 'show', 'main:README.md')).toContain('Usage:');

    // 줄은 기록된다 (다시 읽어도 같은 마지막 상태)
    const fresh = new MasterFlow({ office: async () => ({ root, prefix: 'ns', roles: async () => ROLES }), runtime: async () => rt, broadcast: () => undefined });
    const feed = await fresh.feed('o');
    if (isOmaError(feed)) throw new Error('feed');
    expect(feed.events.map((e) => `${e.id}=${e.kind}`)).toEqual(['proposal:ns-master:1=chat.proposal', 'goal:readme=goal.created', 'task:readme=task.done', 'perm:ns-dev=pane.waitingPermission', `merge:${gate.id}=merge.done`]);
    expect((await readFile(join(root, PROGRESS_FILE), 'utf8')).split('\n').length).toBeGreaterThan(5);

    // "다시 고쳐 달라고 하기" → 같은 Task에 새 지시 (사용자 글은 울타리 안)
    expect(await flow.rework('o', { taskId: 'readme', text: '' })).toMatchObject({ status: 400 });
    const re = await flow.rework('o', { taskId: 'readme', text: '설명을 한국어로도 써 줘' });
    expect(re).toMatchObject({ status: 'queued', pin: 'ns-dev', lastFailure: expect.stringContaining('설명을 한국어로도 써 줘') });
    await rt.tick();
    const again = rt.tasks().find((t) => t.id === 'readme')!;
    expect(await readFile(join(root, again.instructionPath!), 'utf8')).toContain('The user reviewed the result and asked for changes');
    await rt.stop();
  });

  it('dev2-48: a non-chat task on the current Claude layout → card + inbox with the parsed question; allow sends exactly 1; a follow-up choice shows by itself and sends its number', async () => {
    const { h, rt, flow, events } = setup(15, true);
    await rt.start();
    await rt.plan('API goal (not from the chat)');
    await rt.tick();
    await drain(rt);
    expect(rt.tasks()[0]).toMatchObject({ status: 'running', assigneeName: 'ns-dev' });
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', CLAUDE_BASH_2026_12);
    await rt.tick();
    await drain(rt);
    const perm = () => events.filter((e) => e.id === 'perm:ns-dev').at(-1)!;
    expect(perm()).toMatchObject({
      taskId: 'readme',
      data: {
        state: 'waiting',
        kind: 'permission',
        tool: 'Bash',
        question: 'Do you want to proceed?',
        description: 'Inspect worktree state and search for related code',
        notes: ['Brace expansion'],
        options: [
          { n: 1, label: 'Yes' },
          { n: 3, label: 'No' },
        ],
        oneTimeAllowed: true,
      },
    });
    expect(JSON.stringify(perm().data)).not.toMatch(/auto mode|Tip:/); // hidden option and the tip never leave the server
    expect(perm().data).toMatchObject({ inChat: false }); // dev2-49: not a chat goal → inbox and panels only, not the Master chat
    const ib = await flow.inbox('o');
    if (isOmaError(ib)) throw new Error('inbox');
    expect(ib.items.find((i) => i.id === 'perm:ns-dev')).toMatchObject({ kind: 'permission', perm: { question: 'Do you want to proceed?', notes: ['Brace expansion'] }, primary: { body: { action: 'allow' } } });
    const fp = (perm().data as unknown as PermissionWait).fingerprint;
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: fp, option: 2 })).toMatchObject({ status: 400 }); // not a choice; option 2 is never sent
    expect(await flow.answer('o', 'ns-dev', { action: 'allow', fingerprint: fp })).toMatchObject({ answered: 'allowed' });
    expect(h.keys).toEqual([['ns-dev', '1']]);
    // a follow-up choice on the same blocked pane (no task change) → the watcher shows it
    h.screens.set('ns-dev', CLAUDE_CHOICE);
    await until(() => perm().data?.kind === 'choice');
    expect(perm()).toMatchObject({ data: { state: 'waiting', kind: 'choice', question: 'Which database should the cache use?', header: '☐ Database', freeText: true, options: [{ n: 1, label: 'SQLite' }, { n: 2, label: 'Postgres' }, { n: 3, label: 'Type something.', text: true }] } });
    expect(JSON.stringify(perm().data)).not.toContain('p-ns-dev'); // the pane id stays on the server
    const cfp = (perm().data as unknown as PermissionWait).fingerprint;
    expect(await flow.answer('o', 'ns-dev', { action: 'allow', fingerprint: cfp })).toMatchObject({ status: 400, errorMsg: { code: 'perm.choiceNeedsOption' } }); // qa-35 C5
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: cfp, option: 9 })).toMatchObject({ status: 400, errorMsg: { code: 'perm.badOption' } });
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: cfp, option: 3 })).toMatchObject({ status: 400, errorMsg: { code: 'perm.needText' } });
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: 'old', option: 2 })).toMatchObject({ status: 409, errorMsg: { code: 'perm.changed' } });
    expect(h.keys).toEqual([['ns-dev', '1']]);
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: cfp, option: 2 })).toMatchObject({ answered: 'answered' });
    expect(h.keys).toEqual([['ns-dev', '1'], ['ns-dev', '2']]);
    expect(perm().data).toMatchObject({ state: 'answered' });
    // free text: the number, then the text into that pane, then Enter (control characters and newlines flattened)
    h.screens.set('ns-dev', CLAUDE_CHOICE.replace('SQLite', 'Redis'));
    await until(() => perm().data?.state === 'waiting' && (perm().data as unknown as PermissionWait).fingerprint !== cfp);
    const tfp = (perm().data as unknown as PermissionWait).fingerprint;
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: tfp, option: 3, text: 'Use the\nshared\u001b[31m one' })).toMatchObject({ answered: 'answered' });
    expect(h.keys.slice(2)).toEqual([['ns-dev', '3'], ['pane', 'p-ns-dev', 'Use the shared [31m one'], ['ns-dev', 'enter']]);
    // sec-36 S36-3: a Claude prompt prefix is never typed; and if the number key leaves the main prompt on screen, no text goes
    h.screens.set('ns-dev', CLAUDE_CHOICE.replace('SQLite', 'MySQL'));
    await until(() => perm().data?.state === 'waiting' && (perm().data as unknown as PermissionWait).fingerprint !== tfp);
    const pfp = (perm().data as unknown as PermissionWait).fingerprint;
    for (const text of ['!rm -rf ~', '/model opus', '# note', '&bg'])
      expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: pfp, option: 3, text }), text).toMatchObject({ status: 400, errorMsg: { code: 'perm.textPrefix' } });
    expect(h.keys).toHaveLength(5);
    h.hooks.afterKey = (agent) => h.screens.set(agent, 'done\n────────\n❯ \n────────\n  ? for shortcuts');
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: pfp, option: 3, text: 'plain answer' })).toMatchObject({ status: 409, errorMsg: { code: 'perm.textNotOpen' } });
    expect(h.keys.slice(5)).toEqual([['ns-dev', '3']]); // the number only — the text and Enter were not sent
    h.hooks.afterKey = undefined;
    // the screen moves on (here: back at the main prompt after the refused typed answer) → the card closes
    h.screens.set('ns-dev', 'working…');
    h.status.set('ns-dev', 'working');
    await until(() => perm().data?.state !== 'waiting');
    expect(perm().data).toMatchObject({ state: 'gone' });
    flow.stop();
    await rt.stop();
  });

  it('dev2-49: typed answers are off by default — the choice has no freeText and a "Type something" answer is refused, no key sent', async () => {
    const { h, rt, flow, events } = setup(15);
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    await drain(rt);
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', CLAUDE_CHOICE);
    await rt.tick();
    await drain(rt);
    const perm = events.filter((e) => e.id === 'perm:ns-dev').at(-1)!;
    expect(perm.data).toMatchObject({ kind: 'choice', state: 'waiting' });
    expect(perm.data!.freeText).toBeUndefined();
    const fp = (perm.data as unknown as PermissionWait).fingerprint;
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: fp, option: 3, text: 'mine' })).toMatchObject({ status: 409, errorMsg: { code: 'perm.noText' } });
    expect(h.keys).toEqual([]);
    expect(await flow.answer('o', 'ns-dev', { action: 'choose', fingerprint: fp, option: 1 })).toMatchObject({ answered: 'answered' });
    expect(h.keys).toEqual([['ns-dev', '1']]);
    flow.stop();
    await rt.stop();
  });

  it('dev2-52 (qa-35 N1): [안 돼요] sends esc and holds the task as "내가 거절함" — no re-dispatch, no replan; rework sends the note; skip drops it', async () => {
    const { h, rt, flow } = setup();
    await rt.start();
    await rt.plan('API goal');
    await rt.tick();
    await drain(rt);
    const prompts = () => h.keys.length; // keys = send-keys only; dispatches are counted through the task below
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', permScreen('npm run deploy'));
    await rt.tick();
    await drain(rt);
    const w = (await flow.permissions('o')) as { waits: PermissionWait[] };
    const fp = w.waits.find((x) => x.agent === 'ns-dev')!.fingerprint;
    const r = await flow.answer('o', 'ns-dev', { action: 'deny', fingerprint: fp });
    expect(r).toMatchObject({ answered: 'denied', heldTaskId: 'readme' });
    expect(h.keys).toEqual([['ns-dev', 'esc']]);
    const task = () => rt.tasks().find((t) => t.id === 'readme')!;
    expect(task()).toMatchObject({ status: 'failed', attention: 'needs-human', deniedCommand: 'npm run deploy', userRejects: 1, reasonMsg: { code: 'task.userDenied', params: { command: 'npm run deploy' } } });
    const attempts = task().attempts;
    // the pane goes idle after esc; ticks, a late result file and time passing don't send it again or count it as a failure
    h.screens.set('ns-dev', 'Interrupted · What should Claude do instead?\n────────\n❯ \n────────\n  ? for shortcuts');
    h.status.set('ns-dev', 'idle');
    await writeFile(join(root, task().resultPath!), '# Summary\nstopped\ndev failed\n');
    await rt.checkResult(task().resultPath!);
    for (let i = 0; i < 3; i++) await rt.tick();
    await drain(rt);
    expect(task()).toMatchObject({ status: 'failed', reasonMsg: { code: 'task.userDenied' }, attempts });
    expect(h.status.get('ns-dev')).toBe('idle'); // nothing was prompted
    expect(rt.tasks().some((t) => t.kind === 'replan')).toBe(false);
    expect(prompts()).toBe(1);
    // the inbox has its own row with the command (not a worker failure)
    const ib = await flow.inbox('o');
    if (isOmaError(ib)) throw new Error('inbox');
    expect(ib.items.find((i) => i.id === 'denied:readme')).toMatchObject({ kind: 'user-denied', denied: { taskId: 'readme', command: 'npm run deploy', agent: 'ns-dev' }, secondary: { body: { status: 'skipped' } } });
    expect(ib.items.some((i) => i.kind === 'task-failed')).toBe(false);
    // [다른 방법으로 해 보라고 하기] → the existing rework with the note: back in the queue on the same pane, the note in the next instruction
    const note = '이 명령은 하지 말고 다른 방법으로 해 주세요: npm run deploy';
    expect(await flow.rework('o', { taskId: 'readme', text: note })).toMatchObject({ status: 'queued', pin: 'ns-dev' });
    expect(task().deniedCommand).toBeUndefined();
    expect(task().lastFailure).toContain(note);
    await rt.tick();
    await drain(rt);
    expect(task()).toMatchObject({ status: 'running', assigneeName: 'ns-dev' });
    expect(await readFile(join(root, task().instructionPath!), 'utf8')).toContain(note);
    // a second "no" → held again; [작업 빼기] → skipped
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', permScreen('npm run deploy -- --force'));
    await rt.tick();
    await drain(rt);
    const fp2 = ((await flow.permissions('o')) as { waits: PermissionWait[] }).waits.find((x) => x.agent === 'ns-dev')!.fingerprint;
    expect(await flow.answer('o', 'ns-dev', { action: 'deny', fingerprint: fp2 })).toMatchObject({ heldTaskId: 'readme' });
    expect(task()).toMatchObject({ status: 'failed', userRejects: 2 });
    expect(await rt.patch('readme', { status: 'skipped' })).toMatchObject({ status: 'skipped' });
    await rt.tick();
    expect(task().status).toBe('skipped');
    await rt.stop();
  });

  it('dev2-53: single-task chat goal — [Don\'t] in the chat card holds the task, the chat keeps its failure line for the denied card, nothing re-sends it', async () => {
    const { h, rt, flow, events } = setup();
    await rt.start();
    const turn = await flow.chatTurn('o', 'ns-master');
    if (isOmaError(turn)) throw new Error('turn');
    await writeFile(join(root, proposalRel('ns-master', turn.n)), JSON.stringify({ goal: 'Deploy the docs', criteria: ['Docs are live'], roles: ['dev'], tierHint: 'XS' }));
    await flow.afterChatTurn('o', 'ns-master', turn.n);
    expect(await flow.accept('o', `ns-master:${turn.n}`, {})).toMatchObject({ data: { state: 'accepted' } });
    await rt.tick();
    await drain(rt);
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', permScreen('npm run deploy'));
    await rt.tick();
    await drain(rt);
    const perm = events.filter((e) => e.id === 'perm:ns-dev').at(-1)!;
    expect(perm.data).toMatchObject({ state: 'waiting', inChat: true });
    expect(await flow.answer('o', 'ns-dev', { action: 'deny', fingerprint: (perm.data as unknown as PermissionWait).fingerprint })).toMatchObject({ heldTaskId: 'readme' });
    h.status.set('ns-dev', 'idle');
    for (let i = 0; i < 4; i++) await rt.tick();
    await drain(rt);
    const line = events.filter((e) => e.id === 'task:readme').at(-1)!;
    expect(line).toMatchObject({ kind: 'task.failed', taskId: 'readme' }); // the web shows this line as the denied card (isDenied on the task)
    expect(rt.tasks().find((t) => t.id === 'readme')).toMatchObject({ status: 'failed', reasonMsg: { code: 'task.userDenied' }, attempts: 1 });
    expect(h.keys).toEqual([['ns-dev', 'esc']]);
    await rt.stop();
  });

  it('dev2-54: single-task chat goal — dropping the refused task stops the goal; the chat gets a short "stopped" note, no merge card, no stuck line', async () => {
    // a planned goal (the lead planner's), seeded like the D111 test
    const goalId = 'g-stop';
    await writeFile(join(root, '.oma', 'tasks', 'state.json'), JSON.stringify({ version: 1, paused: false, counters: {}, tasks: [], goals: [{ goalId, goal: 'Deploy the docs', planTaskId: 'plan-x', state: 'running', rev: 1, replans: 0, createdAt: 0 }] }));
    const { h, rt, flow, events } = setup();
    (rt as unknown as { opts: { planner: Harness } }).opts.planner = { id: 'fake', plan: async (goal) => [{ id: 'readme', title: 'README usage line', goal, deps: [], status: 'queued', role: 'dev', planGoalId: goalId } as Task] };
    await rt.start();
    const turn = await flow.chatTurn('o', 'ns-master');
    if (isOmaError(turn)) throw new Error('turn');
    await writeFile(join(root, proposalRel('ns-master', turn.n)), JSON.stringify({ goal: 'Deploy the docs', criteria: ['Docs are live'], roles: ['dev'], tierHint: 'XS' }));
    await flow.afterChatTurn('o', 'ns-master', turn.n);
    await flow.accept('o', `ns-master:${turn.n}`, {});
    await rt.tick();
    await drain(rt);
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', permScreen('npm run deploy'));
    await rt.tick();
    await drain(rt);
    const perm = events.filter((e) => e.id === 'perm:ns-dev').at(-1)!;
    await flow.answer('o', 'ns-dev', { action: 'deny', fingerprint: (perm.data as unknown as PermissionWait).fingerprint });
    h.status.set('ns-dev', 'idle');
    await rt.tick();
    await drain(rt);
    expect(await rt.patch('readme', { status: 'skipped' })).toMatchObject({ status: 'skipped', reasonMsg: { code: 'task.goalStopped' } });
    for (let i = 0; i < 4; i++) await rt.tick();
    await drain(rt);
    expect(rt.goals().find((g) => g.goalId === goalId)).toMatchObject({ state: 'stopped', replans: 0 });
    expect(events.filter((e) => e.id === `goal:${goalId}`).at(-1)).toMatchObject({ kind: 'goal.stopped', data: { done: 0, total: 1 } });
    expect(events.some((e) => e.kind === 'goal.escalated' || e.kind === 'goal.done' || e.kind === 'merge.waiting' || e.kind === 'replan.done')).toBe(false);
    expect(rt.tasks().some((t) => t.kind === 'replan')).toBe(false);
    expect(h.keys).toEqual([['ns-dev', 'esc']]);
    await rt.stop();
  });

  it('dev2-52: "답하지 않고 닫기 (Esc)" on a choice keeps today\'s behaviour (esc only, the task is not held)', async () => {
    const { h, rt, flow } = setup();
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    await drain(rt);
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', CLAUDE_CHOICE);
    await rt.tick();
    await drain(rt);
    const fp = ((await flow.permissions('o')) as { waits: PermissionWait[] }).waits.find((x) => x.agent === 'ns-dev')!.fingerprint;
    const r = await flow.answer('o', 'ns-dev', { action: 'deny', fingerprint: fp });
    expect(r).toMatchObject({ answered: 'denied' });
    expect((r as { heldTaskId?: string }).heldTaskId).toBeUndefined();
    expect(rt.tasks().find((t) => t.id === 'readme')!.status).toBe('running');
    await rt.stop();
  });

  it('dev2-48: the card follows the screen — answered in the terminal → gone; a different question → refreshed', async () => {
    const { h, rt, flow, events } = setup(15);
    await rt.start();
    await rt.plan('g');
    await rt.tick();
    await drain(rt);
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', permScreen('npm test'));
    await rt.tick();
    await drain(rt);
    const perm = () => events.filter((e) => e.id === 'perm:ns-dev').at(-1)!;
    const first = (perm().data as unknown as PermissionWait).fingerprint;
    h.screens.set('ns-dev', permScreen('npm run lint'));
    await until(() => (perm().data as unknown as PermissionWait).fingerprint !== first);
    expect(perm().data).toMatchObject({ state: 'waiting', command: 'npm run lint' });
    h.screens.set('ns-dev', 'all done\n? for shortcuts');
    await until(() => perm().data?.state !== 'waiting');
    expect(perm().data).toMatchObject({ state: 'gone' });
    expect(h.keys).toEqual([]);
    flow.stop();
    await rt.stop();
  });

  it('permission refusals: read-only Bash and P1 paths get no one-time allow; deny sends esc; invalid proposals become a line', async () => {
    const { h, rt, flow, events, policies } = setup();
    const policiesOf = () => policies;
    await rt.start();
    h.status.set('ns-master', 'blocked');
    h.screens.set('ns-master', permScreen('npm test'));
    h.status.set('ns-dev', 'blocked');
    h.screens.set('ns-dev', permScreen('echo x >> .git/hooks/pre-commit'));
    const list = await flow.permissions('o');
    if (isOmaError(list)) throw new Error('list');
    const by = Object.fromEntries(list.waits.map((w) => [w.agent, w]));
    expect(by['ns-master']).toMatchObject({ oneTimeAllowed: false, refusal: { code: 'perm.readOnlyBash' } });
    expect(by['ns-dev']).toMatchObject({ oneTimeAllowed: false, writes: true, refusal: { code: 'perm.protected' } });
    expect(await flow.answer('o', 'ns-dev', { action: 'allow', fingerprint: by['ns-dev']!.fingerprint })).toMatchObject({ status: 403 });
    expect(await flow.answer('o', 'ns-dev', { action: 'deny', fingerprint: by['ns-dev']!.fingerprint })).toMatchObject({ answered: 'denied' });
    expect(await flow.answer('o', 'ns-dev', { action: 'maybe', fingerprint: 'x' })).toMatchObject({ status: 400 });
    expect(h.keys).toEqual([['ns-dev', 'esc']]);
    // sec-30 S30-2 → dev2-48: a pane that isn't one of this office's roles isn't listed, read or answered (no key, not even esc)
    h.status.set('ns-ghost', 'blocked');
    h.screens.set('ns-ghost', permScreen('npm test'));
    expect((await flow.permissions('o') as { waits: { agent: string }[] }).waits.map((w) => w.agent)).not.toContain('ns-ghost');
    for (const action of ['allow', 'deny', 'choose'])
      expect(await flow.answer('o', 'ns-ghost', { action, fingerprint: 'x', option: 1 })).toMatchObject({ status: 403, errorMsg: { code: 'perm.notOwned' } });
    expect(h.keys).toEqual([['ns-dev', 'esc']]);
    // 질문이 사라짐 → 409
    h.screens.set('ns-dev', 'all done\n? for shortcuts');
    expect(await flow.answer('o', 'ns-dev', { action: 'allow', fingerprint: by['ns-dev']!.fingerprint })).toMatchObject({ status: 409 });

    // 틀린 제안 → 카드 없이 이유 한 줄
    const turn = await flow.chatTurn('o', 'ns-master');
    if (isOmaError(turn)) throw new Error('turn');
    await writeFile(join(root, proposalRel('ns-master', turn.n)), JSON.stringify({ goal: 'x', roles: ['ghost'] }));
    expect(await flow.afterChatTurn('o', 'ns-master', turn.n)).toMatchObject({ kind: 'chat.proposal.invalid', data: { reason: 'role ghost is not in this project' } });
    expect(await flow.chatTurn('o', 'other-master')).toMatchObject({ status: 400 });
    // sec-30 S30-4: lead names become file names → no path characters
    for (const bad of ['ns-../../x', 'ns-a/b', 'ns-A', 'ns-x\u0000'])
      expect([bad, await flow.chatTurn('o', bad)]).toMatchObject([bad, { status: 400 }]);
    expect(await flow.afterChatTurn('o', 'ns-../../x', 1)).toMatchObject({ status: 400 });
    // sec-30 S30-3: a chat turn is read-only even for a write role (here ns-dev), with only this turn's proposal as output
    const wt = await flow.chatTurn('o', 'ns-dev');
    if (isOmaError(wt)) throw new Error('turn');
    expect(policiesOf().at(-1)).toMatchObject({ agent: 'ns-dev', policy: { readOnly: true, owns: [], paths: [], outputs: [join(root, proposalRel('ns-dev', wt.n))] } });
    // [대화만]
    const t2 = await flow.chatTurn('o', 'ns-master');
    if (isOmaError(t2)) throw new Error('turn');
    expect(t2.n).toBe(turn.n + 1);
    await writeFile(join(root, proposalRel('ns-master', t2.n)), JSON.stringify({ goal: 'y' }));
    await flow.afterChatTurn('o', 'ns-master', t2.n);
    expect(await flow.dismiss('o', `ns-master:${t2.n}`)).toMatchObject({ data: { state: 'dismissed' } });
    expect(await flow.accept('o', `ns-master:${t2.n}`, {})).toMatchObject({ status: 409 });
    expect(await flow.accept('o', 'ns-master:99', {})).toMatchObject({ status: 404 });
    // 고친 값도 다시 검사
    const t3 = await flow.chatTurn('o', 'ns-master');
    if (isOmaError(t3)) throw new Error('turn');
    await writeFile(join(root, proposalRel('ns-master', t3.n)), JSON.stringify({ goal: 'z' }));
    await flow.afterChatTurn('o', 'ns-master', t3.n);
    expect(await flow.accept('o', `ns-master:${t3.n}`, { goal: 'x'.repeat(300) })).toMatchObject({ status: 400 });
    expect((events.find((e) => e.id === `proposal:ns-master:${t3.n}`)!.data as unknown as ProposalCard).state).toBe('open');
    await rt.stop();
  });

  it('D111: worker questions go to Master first (question file → answer → ledger); criteria/permissions/cost/protected and ASK USER go to the user', async () => {
    // 계획된 목표 (원장 Decisions가 있는) — 상태 파일에 미리
    const goalId = 'g-q11';
    await writeFile(join(root, '.oma', 'tasks', 'state.json'), JSON.stringify({ version: 1, paused: false, counters: {}, tasks: [], goals: [{ goalId, goal: 'g', planTaskId: 'plan-x', state: 'running', rev: 1, replans: 0, createdAt: 0 }] }));
    await mkdir(join(root, '.oma', 'ledger'), { recursive: true });
    await writeFile(join(root, '.oma', 'ledger', `${goalId}.md`), '# Ledger\n\n## Decisions\n\n## Facts\n');
    const { h, rt, flow, events, policies } = setup();
    (rt as unknown as { opts: { planner: Harness } }).opts.planner = { id: 'fake', plan: async (goal) => [{ id: 'q', title: 'Usage docs', goal, deps: [], status: 'queued', role: 'dev', planGoalId: goalId } as Task] };
    await rt.start();
    await rt.plan('docs');
    await rt.tick();
    h.screens.set('ns-master', 'idle\n? for shortcuts');
    const t = rt.tasks().find((x) => x.id === 'q')!;
    await writeFile(join(t.worktree!, 'docs.txt'), 'usage\n');
    h.status.set('ns-dev', 'idle');
    await writeFile(
      join(root, t.resultPath!),
      ['status: done', 'changed: docs.txt', 'needs-decision: Should the usage line go above or below the install section?', 'needs-decision: Can I add lodash to package.json?', 'needs-decision: Tabs or spaces in docs?', 'dev done', ''].join('\n'),
    );
    await rt.checkResult(t.resultPath!);
    await drain(rt);
    await rt.tick();
    await drain(rt);
    const q = (i: number) => events.filter((e) => e.id === `question:q:1:${i}`).at(-1)!;
    // 사용자에게: 보호 파일
    expect(q(1)).toMatchObject({ kind: 'question.asked', data: { to: 'user', topic: 'protected', state: 'open', text: 'Can I add lodash to package.json?' } });
    // Master에게: 한 번에 하나, 질문 파일 + lead 정책 outputs = 답 파일 하나
    expect(q(0)).toMatchObject({ kind: 'question.asked', data: { to: 'master', state: 'asked', n: 1 } });
    expect(q(2).data).toMatchObject({ to: 'master', state: 'queued' });
    const qFile = await readFile(join(root, '.oma', 'tasks', 'ns-master--q-1.md'), 'utf8');
    expect(qFile).toContain('Should the usage line go above or below the install section?');
    expect(qFile).toContain('quoted worker text');
    expect(policies.at(-1)).toMatchObject({ agent: 'ns-master', policy: { taskId: 'q-1', readOnly: true, paths: [], owns: [], outputs: [join(root, '.oma', 'tasks', 'ns-master--q-1-answer.md')] } });
    // Master가 답함 → 답 줄 + 원장 Decisions, 다음 질문을 보낸다
    await writeFile(join(root, '.oma', 'tasks', 'ns-master--q-1-answer.md'), 'Below the install section.\n');
    await flow.onTask('o', rt.tasks().find((x) => x.id === 'q')!, rt);
    expect(q(0)).toMatchObject({ kind: 'question.answered', data: { by: 'master', answer: 'Below the install section.', state: 'answered' } });
    expect(await readFile(join(root, '.oma', 'ledger', `${goalId}.md`), 'utf8')).toContain('q asked: Should the usage line go above or below the install section? → Master: Below the install section. (by: master)');
    await flow.onTask('o', rt.tasks().find((x) => x.id === 'q')!, rt);
    expect(q(2).data).toMatchObject({ state: 'asked', n: 2 });
    // Master가 넘김 → 사용자에게
    await writeFile(join(root, '.oma', 'tasks', 'ns-master--q-2-answer.md'), 'ASK USER\nstyle is the user call\n');
    await flow.onTask('o', rt.tasks().find((x) => x.id === 'q')!, rt);
    expect(q(2).data).toMatchObject({ to: 'user', topic: 'master-deferred', state: 'open' });
    // 사용자가 답함 (Master 질문·빈 답·두 번 → 409/400)
    expect(await flow.answerQuestion('o', 'q:1:0', { text: 'x' })).toMatchObject({ status: 409 });
    expect(await flow.answerQuestion('o', 'q:1:1', { text: '  ' })).toMatchObject({ status: 400 });
    expect(await flow.answerQuestion('o', 'q:9:9', { text: 'x' })).toMatchObject({ status: 404 });
    expect(await flow.answerQuestion('o', 'q:1:1', { text: 'No new dependencies, please.' })).toMatchObject({ kind: 'question.answered', data: { by: 'user', answer: 'No new dependencies, please.' } });
    expect(await flow.answerQuestion('o', 'q:1:1', { text: 'again' })).toMatchObject({ status: 409 });
    expect(await readFile(join(root, '.oma', 'ledger', `${goalId}.md`), 'utf8')).toContain('→ user: No new dependencies, please. (by: user)');
    await rt.stop();
  });

  it('D111: no lead pane → Master questions go to the user', async () => {
    const { rt, flow, events } = setup();
    const noLead = new MasterFlow({ office: async () => ({ root, prefix: 'ns', roles: async () => [role('dev')] }), runtime: async () => rt, broadcast: (_o, e) => events.push(e) });
    (rt as unknown as { opts: { planner: Harness } }).opts.planner = { id: 'fake', plan: async (goal) => [{ id: 'z', title: 'Z', goal, deps: [], status: 'queued', role: 'dev' } as Task] };
    void flow;
    await rt.start();
    await rt.plan('z');
    await noLead.onTask('o', { id: 'z', title: 'Z', deps: [], status: 'done', summary: 'needs-decision: Which heading level?\ndev done', attempts: 1 }, rt);
    expect(events.filter((e) => e.id === 'question:z:1:0').at(-1)).toMatchObject({ data: { to: 'user', topic: 'master-unavailable', state: 'open' } });
    await rt.stop();
  });

  describe('NS1b: new roles from the proposal (D116)', () => {
    /** 오피스 역할 (만든 역할이 바로 보이게 바뀌는 목록) + 역할 파일 쓰기·pane 띄우기 */
    function setupRoles(opts: { budgetStop?: boolean; takeover?: boolean; failCreate?: Set<string>; failStart?: Set<string> } = {}) {
      let plans = 0;
      const startCalls: string[] = [];
      const approvals: string[] = [];
      const h = fakeHerdr(['ns-master', 'ns-dev']);
      const events: ProgressEvent[] = [];
      const office: RoleDef[] = [...ROLES];
      const made: { name: string; text: string }[] = [];
      let flow!: MasterFlow;
      const rt: HarnessRuntime = new HarnessRuntime({
        officeId: 'o',
        root,
        prefix: 'ns',
        roles: async () => office,
        config: async () => config,
        dispatcher: new HerdrDispatcher({ prefix: 'ns', exec: h.exec }),
        planner: { id: 'fake', plan: async (goal) => (plans++, [{ id: `onb${plans > 1 ? plans : ''}`, title: 'Onboarding page', goal, deps: [], status: 'queued', role: 'dev' } as Task]) },
        ctx: ctx(),
        git: new GitRunner(),
        runTest: async () => ({ ok: true, command: 'npm test', code: 0, tail: 'ok', ms: 1 }),
        tickMs: 0,
        watch: false,
        onTask: (t) => void flow.onTask('o', t, rt),
        onGates: (g) => void flow.onGates('o', g, rt),
      });
      if (opts.budgetStop) (rt as unknown as { runtimeState(): unknown }).runtimeState = () => ({ officeId: 'o', state: 'running', prefix: 'ns', planner: 'fake', budget: { todayUsd: 5, limitUsd: 5, state: 'stop' } });
      flow = new MasterFlow({
        office: async () => ({ root, prefix: 'ns', roles: async () => office, lang: 'en' }),
        runtime: async () => rt,
        herdr: h.exec,
        broadcast: (_o, e) => events.push(e),
        takeoverBusy: () => !!opts.takeover,
        roles: {
          create: async (_o, name, text) => {
            if (opts.failCreate?.delete(name)) return { error: 'disk full', status: 500 };
            if (office.some((r) => r.name === name)) return { error: 'exists', status: 409 };
            await mkdir(join(root, '.oma', 'roles'), { recursive: true });
            await writeFile(join(root, '.oma', 'roles', `${name}.md`), text, { flag: 'wx' });
            const { role } = parseRole(text, { file: `${name}.md` });
            office.push(role!);
            made.push({ name, text });
            return { file: `.oma/roles/${name}.md` };
          },
          start: async (_o, name) => {
            startCalls.push(name);
            if (opts.failStart?.delete(name)) return { error: 'herdr down', status: 503 };
            h.status.set(`ns-${name}`, 'idle');
            return { agent: `ns-${name}`, paneId: `p-ns-${name}`, state: 'ready', message: 'started' };
          },
          approve: async (_o, names) => void approvals.push(`${names.join(',')}@${startCalls.length}`),
        },
      });
      keep(flow);
      return { h, rt, flow, events, office, made, plans: () => plans, startCalls, approvals };
    }
    const propose = async (flow: MasterFlow, newRoles: unknown[]) => {
      const turn = await flow.chatTurn('o', 'ns-master');
      if (isOmaError(turn)) throw new Error('turn');
      await writeFile(join(root, proposalRel('ns-master', turn.n)), JSON.stringify({ goal: '온보딩 페이지 만들기', criteria: ['첫 화면에 온보딩 3단계가 보인다'], newRoles }));
      return { n: turn.n, card: await flow.afterChatTurn('o', 'ns-master', turn.n) };
    };
    const onboarding = { name: 'onboarding', base: 'frontend', description: '온보딩 화면을 만들어요', paths: ['apps/web/src/onboarding/**'] };

    it('"온보딩 에이전트 추가해서 온보딩 페이지 제작해줘" → card with a role block → accept → role file (trusted) + pane + events → task dispatched to it', async () => {
      const { h, rt, flow, events, made, approvals } = setupRoles();
      await rt.start();
      const { n, card } = await propose(flow, [onboarding]);
      expect(card).toMatchObject({
        kind: 'chat.proposal',
        data: { state: 'open', newRoles: [{ name: 'onboarding', agent: 'ns-onboarding', base: 'frontend', description: '온보딩 화면을 만들어요', paths: ['apps/web/src/onboarding/**'], kind: 'claude', write: true, git: 'none' }] },
      });
      const acc = await flow.accept('o', `ns-master:${n}`, {});
      expect(acc).toMatchObject({ data: { state: 'accepted', taskIds: ['onb'], newRoles: [{ name: 'onboarding' }] } });
      // 역할 파일: 카탈로그 frontend 기반, 고칠 곳만 좁힘
      expect(made.map((m) => m.name)).toEqual(['onboarding']);
      // dev2-44 B4: the accept approves just this role in the D78 team record, before its pane starts
      expect(approvals).toEqual(['onboarding@0']);
      const file = await readFile(join(root, '.oma', 'roles', 'onboarding.md'), 'utf8');
      expect(file).toContain('base: frontend');
      expect(file).toContain('apps/web/src/onboarding/**');
      // 줄: 에이전트 만듦(새 행성 데이터) → 터미널 창 → 목표
      const order = events.map((e) => `${e.id}=${e.kind}`);
      expect(order.indexOf('agent:ns-onboarding=agent.created')).toBeLessThan(order.indexOf('pane:ns-onboarding=pane.started'));
      expect(order.indexOf('pane:ns-onboarding=pane.started')).toBeLessThan(order.indexOf('goal:onb=goal.created'));
      const agentLine = events.find((e) => e.id === 'agent:ns-onboarding')!;
      expect(agentLine.data).toMatchObject({ agent: 'ns-onboarding', role: 'onboarding', base: 'frontend', kind: 'claude', new: true, colorSeed: expect.any(Number) });
      expect((agentLine.data!.colorSeed as number) >= 0 && (agentLine.data!.colorSeed as number) < 360).toBe(true);
      expect(events.find((e) => e.id === 'pane:ns-onboarding')!.data).toMatchObject({ state: 'ready', paneId: 'p-ns-onboarding' });
      // 리더 계획 없음 → Task 하나를 새 쓰기 역할에
      await rt.tick();
      await drain(rt);
      const t = rt.tasks().find((x) => x.id === 'onb')!;
      expect(t).toMatchObject({ role: 'onboarding', status: 'running', assigneeName: 'ns-onboarding' });
      // 첫 Task가 끝나면 새 표시(초록 테두리)를 끈다
      await mkdir(join(t.worktree!, 'apps', 'web', 'src', 'onboarding'), { recursive: true });
      await writeFile(join(t.worktree!, 'apps', 'web', 'src', 'onboarding', 'Step.tsx'), 'export const Step = 1;\n');
      h.status.set('ns-onboarding', 'idle');
      await writeFile(join(root, t.resultPath!), 'status: done\nchanged: Step.tsx\nonboarding done\n');
      await rt.checkResult(t.resultPath!);
      await drain(rt);
      await rt.tick();
      await drain(rt);
      expect(events.filter((e) => e.id === 'agent:ns-onboarding').at(-1)!.data).toMatchObject({ new: false });
      await rt.stop();
    });

    it('"고칠 곳 바꾸기" edits are re-validated; [지금 팀에게 맡기기] (newRoles: []) makes no role', async () => {
      const { rt, flow, made } = setupRoles();
      await rt.start();
      const a = await propose(flow, [onboarding]);
      expect(await flow.accept('o', `ns-master:${a.n}`, { newRoles: [{ ...onboarding, paths: ['packages/api/**'] }] })).toMatchObject({ status: 400 });
      expect(await flow.accept('o', `ns-master:${a.n}`, { newRoles: [{ ...onboarding, name: 'dev' }] })).toMatchObject({ status: 400 });
      expect(await flow.accept('o', `ns-master:${a.n}`, { newRoles: [{ ...onboarding, base: 'planner', runner: 'codex', paths: [] }] })).toMatchObject({ status: 400 });
      expect(made).toEqual([]);
      const ok = await flow.accept('o', `ns-master:${a.n}`, { newRoles: [{ ...onboarding, name: 'welcome', description: '환영 화면', paths: ['apps/web/src/welcome/**'], runner: 'codex' }] });
      expect(ok).toMatchObject({ data: { state: 'accepted', newRoles: [{ name: 'welcome', agent: 'ns-welcome', kind: 'codex', paths: ['apps/web/src/welcome/**'] }] } });
      expect(made.map((m) => m.name)).toEqual(['welcome']);
      const b = await propose(flow, [{ ...onboarding, name: 'tour' }]);
      expect(await flow.accept('o', `ns-master:${b.n}`, { newRoles: [] })).toMatchObject({ data: { state: 'accepted' } });
      expect(made.map((m) => m.name)).toEqual(['welcome']);
      await rt.stop();
    });

    it('refuses new roles while a takeover is in progress, write roles when the budget is used up, more than 2 roles, and existing names', async () => {
      const busy = setupRoles({ takeover: true });
      await busy.rt.start();
      const a = await propose(busy.flow, [onboarding]);
      expect(await busy.flow.accept('o', `ns-master:${a.n}`, {})).toMatchObject({ status: 409, errorMsg: { code: 'master.takeoverBusy' } });
      expect(busy.made).toEqual([]);
      await busy.rt.stop();
      const broke = setupRoles({ budgetStop: true });
      await broke.rt.start();
      const b = await propose(broke.flow, [onboarding]);
      expect(await broke.flow.accept('o', `ns-master:${b.n}`, {})).toMatchObject({ status: 409, errorMsg: { code: 'master.budgetStop' } });
      // 읽기 전용 역할은 예산과 상관없다
      expect(await broke.flow.accept('o', `ns-master:${b.n}`, { newRoles: [{ name: 'sec2', base: 'security', description: '인증 점검' }] })).toMatchObject({ data: { state: 'accepted' } });
      expect(broke.made.map((m) => m.name)).toEqual(['sec2']);
      // 카드 단계에서: 3개, 이미 있는 이름 → 카드 없이 이유
      const c = await propose(broke.flow, [onboarding, { ...onboarding, name: 'b' }, { ...onboarding, name: 'c' }]);
      expect(c.card).toMatchObject({ kind: 'chat.proposal.invalid' });
      const d = await propose(broke.flow, [{ ...onboarding, name: 'sec2' }]);
      expect(d.card).toMatchObject({ kind: 'chat.proposal.invalid', data: { reason: 'role sec2 already exists' } });
      await broke.rt.stop();
    });

    it('sec-31 S31-3: a partial failure keeps the card (partial, createdRoles) and a retry resumes without "already exists"', async () => {
      const { rt, flow, made, plans, startCalls } = setupRoles({ failCreate: new Set(['tour']) });
      await rt.start();
      const { n } = await propose(flow, [onboarding, { ...onboarding, name: 'tour', description: '둘러보기', paths: ['apps/web/src/tour/**'] }]);
      expect(await flow.accept('o', `ns-master:${n}`, {})).toMatchObject({ status: 500 });
      const feed = await flow.feed('o');
      if (isOmaError(feed)) throw new Error('feed');
      expect(feed.events.find((e) => e.id === `proposal:ns-master:${n}`)!.data).toMatchObject({ state: 'partial', createdRoles: ['onboarding'] });
      expect(plans()).toBe(0);
      // 다시 수락: onboarding은 다시 쓰지 않고(pane도 이미 떠 있음), tour만 만들고 계획
      const again = await flow.accept('o', `ns-master:${n}`, {});
      expect(again).toMatchObject({ data: { state: 'accepted', createdRoles: ['onboarding', 'tour'] } });
      expect(made.map((m) => m.name)).toEqual(['onboarding', 'tour']);
      expect(startCalls).toEqual(['onboarding', 'tour']);
      expect(plans()).toBe(1);
      await rt.stop();
    });

    it('sec-31 S31-3: a failed pane start on a partial card is retried on the next accept', async () => {
      const { rt, flow, startCalls } = setupRoles({ failCreate: new Set(['tour']), failStart: new Set(['onboarding']) });
      await rt.start();
      const { n } = await propose(flow, [onboarding, { ...onboarding, name: 'tour', description: '둘러보기', paths: ['apps/web/src/tour/**'] }]);
      expect(await flow.accept('o', `ns-master:${n}`, {})).toMatchObject({ status: 500 });
      expect(await flow.accept('o', `ns-master:${n}`, {})).toMatchObject({ data: { state: 'accepted' } });
      expect(startCalls).toEqual(['onboarding', 'onboarding', 'tour']);
      await rt.stop();
    });

    it('sec-31 S31-4: two accepts at the same time plan the goal once (the other gets master.proposalBusy)', async () => {
      const { rt, flow, plans } = setupRoles();
      await rt.start();
      const { n } = await propose(flow, []);
      const [a, b] = await Promise.all([flow.accept('o', `ns-master:${n}`, {}), flow.accept('o', `ns-master:${n}`, {})]);
      const results = [a, b].map((r) => ('status' in r ? r.status : (r as { data?: { state?: string } }).data?.state));
      expect(results.sort()).toEqual([409, 'accepted'].sort());
      expect([a, b].some((r) => 'errorMsg' in r && (r as { errorMsg?: { code: string } }).errorMsg?.code === 'master.proposalBusy')).toBe(true);
      expect(plans()).toBe(1);
      expect(await flow.dismiss('o', `ns-master:${n}`)).toMatchObject({ status: 409 });
      await rt.stop();
    });
  });
});
