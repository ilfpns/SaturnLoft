import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HerdrStatus } from '@oma/harness-core';
import { chatFile, MasterChat, replyFromScreen, type ChatPane, type ChatPaneIO } from './chat.ts';
import { claudeProjectDir, claudeTranscriptReply, replyFromTranscript, type ChatPaneInfo } from './chatTranscript.ts';

/**
 * dev-86: a finished lead turn always yields a Master entry (live on toy: Claude shows the sent text as
 * "[Pasted text #1 +N lines]", the reply was never found and the chat said "Master is replying" forever).
 * Fixture screens and transcripts only; no real pane is read or written.
 */

const READY = 'Claude Code\n────────\n❯ \n────────\n  ? for shortcuts\n';
/** the bottom of a screen after a reply: just the input box */
const BOX = '────────\n❯ \n────────\n  ? for shortcuts\n';
const NOTE = '(SaturnLoft: if this message asks for work in this repository, reply briefly AND write the proposal file.\nOtherwise just answer.)';
const USER = '지금 개발 상황 알려줘';

/** fake lead pane: the screen is a whole scrollback, `read(n)` returns its last n lines */
class FakePane implements ChatPane {
  status_: HerdrStatus | 'gone' = 'idle';
  scroll = READY;
  sent: string[] = [];
  reads: number[] = [];
  paneInfo: ChatPaneInfo | undefined;
  /** what the screen shows right after a prompt */
  afterPrompt = (_text: string) => `${READY}❯ [Pasted text #1 +3 lines]\n`;
  private tail(n: number): string {
    this.reads.push(n);
    return this.scroll.split('\n').slice(-n).join('\n');
  }
  async exclusive<T>(_name: string, fn: (io: ChatPaneIO) => Promise<T>): Promise<T> {
    return fn({
      status: async () => this.status_,
      read: async (n) => this.tail(n),
      prompt: async (text) => {
        this.sent.push(text);
        this.scroll = this.afterPrompt(text);
        return { ok: true };
      },
    });
  }
  async status(): Promise<HerdrStatus | 'gone'> {
    return this.status_;
  }
  async read(_name: string, n: number): Promise<string> {
    return this.tail(n);
  }
  async info(): Promise<ChatPaneInfo | undefined> {
    return this.paneInfo;
  }
}

let root: string;
let now = 1_000_000;
const clock = () => now;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'oma-dev86-'));
  now = 1_000_000;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const turns = { begin: async () => ({ n: 1, note: NOTE }), done: async () => undefined };
const make = (pane: FakePane, extra: Partial<ConstructorParameters<typeof MasterChat>[0]> = {}) =>
  new MasterChat({ root, lead: async () => ({ name: 'toy-master', pane }), now: clock, echoDelayMs: 0, turns, ...extra });

/** send, let the lead work and go idle, collect */
async function roundTrip(chat: MasterChat, pane: FakePane, screenAfter: (sent: string) => string) {
  const r = await chat.send(USER, false);
  if (!r.ok) throw new Error('not sent');
  pane.status_ = 'working';
  now += 3000;
  await chat.tick();
  expect((await chat.view()).awaiting).toBe(r.entry.id);
  pane.scroll = screenAfter(pane.sent[0]!);
  pane.status_ = 'idle';
  now += 3000;
  await chat.tick();
  return r.entry.id;
}

const replyLines = (n: number) => Array.from({ length: n }, (_, i) => `  줄 ${i + 1}: 진행 상황`).join('\n');

describe('dev-86: the reply is found on the screen when Claude collapses the paste', () => {
  it('the echo is only "❯ [Pasted text #1 +N lines]" → the reply after it (the last such echo)', () => {
    const sent = `${USER}\n\n${NOTE}`;
    const screen = `❯ [Pasted text #1 +2 lines]\n⏺ 옛 답\n\n❯ [Pasted text #2 +3 lines]\n\n⏺ 현재 개발 상황입니다.\n  기준은 main이에요.\n\n${BOX}`;
    expect(replyFromScreen(screen, sent)).toBe('현재 개발 상황입니다.\n기준은 main이에요.');
    // a one-line message is never matched by a paste echo (it would be another turn)
    expect(replyFromScreen(screen, USER)).toBe('');
  });

  it('live shape: sent with the turn note, collapsed echo, reply → one Master entry, not "replying" any more', async () => {
    const pane = new FakePane();
    const chat = make(pane);
    const id = await roundTrip(chat, pane, () => `${READY}❯ [Pasted text #1 +3 lines]\n\n⏺ 현재 개발 상황입니다. 기준은 main이고\n  작업 트리에 커밋 안 된 변경은 없습니다.\n\n${BOX}`);
    const v = await chat.view();
    expect(v.awaiting).toBeNull();
    expect(v.entries.at(-1)).toMatchObject({ from: 'master', replyTo: id, text: '현재 개발 상황입니다. 기준은 main이고\n작업 트리에 커밋 안 된 변경은 없습니다.' });
  });

  it('a long reply scrolled the echo out of the first read → a longer read finds it', async () => {
    const pane = new FakePane();
    const chat = make(pane);
    const id = await roundTrip(chat, pane, () => `old stuff\n❯ [Pasted text #1 +3 lines]\n⏺ 시작\n${replyLines(400)}\n${BOX}`);
    const last = (await chat.view()).entries.at(-1)!;
    expect(pane.reads).toContain(1000);
    expect(last).toMatchObject({ from: 'master', replyTo: id });
    expect(last.text.startsWith('시작\n줄 1: 진행 상황')).toBe(true);
    expect(last.text).toContain('줄 400: 진행 상황');
  });

  it('nothing readable → a short note (open the terminal), the chat never hangs on "replying"', async () => {
    const pane = new FakePane();
    const chat = make(pane);
    const id = await roundTrip(chat, pane, () => `${READY}`);
    const v = await chat.view();
    expect(v.awaiting).toBeNull();
    expect(v.entries.at(-1)).toMatchObject({ from: 'master', text: '', replyTo: id, noteMsg: { code: 'chat.noReply' } });
  });

  it('no reply in 30 minutes, or the lead pane is gone → a note too', async () => {
    const pane = new FakePane();
    const chat = make(pane);
    await chat.send(USER, false);
    pane.status_ = 'idle';
    now += 31 * 60_000;
    // idle but never saw it working and the screen has nothing: past the wait → timeout note
    await chat.tick();
    expect((await chat.view()).entries.at(-1)!.noteMsg?.code).toBe('chat.replyTimeout');

    const pane2 = new FakePane();
    await rm(join(root, '.oma'), { recursive: true, force: true });
    const chat2 = new MasterChat({ root, lead: async () => ({ name: 'toy-master2', pane: pane2 }), now: clock, echoDelayMs: 0 });
    await chat2.send(USER, false);
    pane2.status_ = 'gone';
    await chat2.tick();
    const v2 = await chat2.view();
    expect(v2.awaiting).toBeNull();
    expect(v2.entries.at(-1)!.noteMsg?.code).toBe('chat.replyGone');
  });
});

/** Claude Code transcript lines */
const ts = (ms: number) => new Date(ms).toISOString();
const userLine = (text: string, at: number, extra: object = {}) => JSON.stringify({ type: 'user', timestamp: ts(at), message: { role: 'user', content: text }, ...extra });
const asst = (content: unknown[], at: number, extra: object = {}) => JSON.stringify({ type: 'assistant', timestamp: ts(at), message: { role: 'assistant', content }, ...extra });
const toolResult = (at: number) => JSON.stringify({ type: 'user', timestamp: ts(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'log' }] } });

describe('dev-86: the reply from the lead\'s own Claude transcript', () => {
  const T0 = Date.parse('2026-12-31T09:38:13Z');
  const sent = `${USER}\n\n${NOTE}`;
  const jsonl = [
    userLine('earlier question', T0 - 600_000),
    asst([{ type: 'text', text: 'earlier answer' }], T0 - 590_000),
    userLine(`\n\n<pasted_content id="5727">\n${sent}\n</pasted_content>`, T0 + 500),
    asst([{ type: 'thinking', thinking: '…' }], T0 + 1000),
    asst([{ type: 'text', text: '확인해 볼게요.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {} }], T0 + 2000),
    toolResult(T0 + 3000),
    asst([{ type: 'text', text: 'side work' }], T0 + 3500, { isSidechain: true }),
    asst([{ type: 'text', text: '현재 개발 상황입니다.\n- 최근 커밋 12/29' }], T0 + 9000),
    asst([{ type: 'text', text: '다음은 QA예요.' }], T0 + 9500),
    JSON.stringify({ type: 'system', timestamp: ts(T0 + 9600) }),
  ].join('\n');

  it('the text after the last tool call of our turn (sidechains and thinking skipped)', () => {
    expect(replyFromTranscript(jsonl, sent, T0)).toBe('현재 개발 상황입니다.\n- 최근 커밋 12/29\n\n다음은 QA예요.');
    // a turn older than what we sent (minus a minute) is not ours
    expect(replyFromTranscript(jsonl, sent, T0 + 10 * 60_000)).toBeUndefined();
    expect(replyFromTranscript(jsonl, 'never sent this', T0)).toBeUndefined();
    // a cut first line (tail read) is skipped
    expect(replyFromTranscript(`{"type":"assi\n${jsonl}`, sent, T0)).toContain('다음은 QA예요.');
  });

  it('found by the session id under the cwd folder; a newer session file in the same folder is tried too', async () => {
    const projects = join(root, 'projects');
    const cwd = '/Users/me/Develops/Orca_projects/toy';
    expect(claudeProjectDir(cwd)).toBe('-Users-me-Develops-Orca-projects-toy');
    const dir = join(projects, claudeProjectDir(cwd));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '7ebaf66d-facb-4b21-becf-7a4799ae1c40.jsonl'), jsonl);
    const info = { agent: 'claude', sessionId: '7ebaf66d-facb-4b21-becf-7a4799ae1c40', cwd };
    expect(await claudeTranscriptReply(projects, info, sent, T0)).toContain('현재 개발 상황입니다.');
    // the session id lags (resumed / cleared): the newest file written since we sent
    await writeFile(join(dir, 'aaaaaaaa-0000-0000-0000-000000000000.jsonl'), 'x');
    await utimes(join(dir, 'aaaaaaaa-0000-0000-0000-000000000000.jsonl'), T0 / 1000, T0 / 1000);
    expect(await claudeTranscriptReply(projects, { ...info, sessionId: 'aaaaaaaa-0000-0000-0000-000000000000' }, sent, T0)).toContain('다음은 QA예요.');
    // unknown cwd: looked up by session file name
    expect(await claudeTranscriptReply(projects, { agent: 'claude', sessionId: info.sessionId }, sent, T0)).toContain('다음은 QA예요.');
    // not Claude, or a bad session id → nothing read
    expect(await claudeTranscriptReply(projects, { ...info, agent: 'codex' }, sent, T0)).toBeUndefined();
    expect(await claudeTranscriptReply(projects, { agent: 'claude', sessionId: '../../etc/passwd' }, sent, 0)).toBeUndefined();
  });

  it('MasterChat reads the transcript first (the screen lost the echo entirely)', async () => {
    const pane = new FakePane();
    pane.paneInfo = { agent: 'claude', sessionId: 's1', cwd: '/x' };
    let asked: { info: ChatPaneInfo; sent: string } | undefined;
    const chat = make(pane, {
      transcript: async (info, s) => {
        asked = { info, sent: s };
        return '기록에서 읽은 답';
      },
    });
    const id = await roundTrip(chat, pane, () => `${replyLines(50)}\n${READY}`);
    expect(asked?.info.sessionId).toBe('s1');
    expect(asked?.sent.startsWith(`${USER}\n\n(SaturnLoft:`)).toBe(true);
    expect((await chat.view()).entries.at(-1)).toMatchObject({ from: 'master', text: '기록에서 읽은 답', replyTo: id });
  });
});

describe('dev-86: after a restart the unanswered message is collected again (no endless "replying")', () => {
  it('a sent message without a reply is awaited again and gets its reply; an old one is not', async () => {
    const file = chatFile(root, 'toy-master')!;
    await mkdir(join(file, '..'), { recursive: true });
    const sentAt = now - 20_000;
    await writeFile(file, JSON.stringify({ id: 'u1', at: sentAt - 1000, from: 'user', mode: 'chat', text: USER, state: 'sent', sentAt, turn: 1 }) + '\n');
    const pane = new FakePane();
    pane.scroll = `❯ [Pasted text #1 +3 lines]\n⏺ 다시 읽은 답\n${BOX}`;
    const chat = make(pane);
    expect((await chat.view()).awaiting).toBe('u1');
    expect(chat.busy()).toBe(true);
    await chat.tick();
    const v = await chat.view();
    expect(v.awaiting).toBeNull();
    // the record has only the user's text: its first line, or the paste echo, finds the turn
    expect(v.entries.at(-1)).toMatchObject({ from: 'master', replyTo: 'u1', text: '다시 읽은 답' });

    // older than the reply wait → not resumed (the UI shows no "replying" either)
    await writeFile(file, JSON.stringify({ id: 'u2', at: 1, from: 'user', mode: 'chat', text: USER, state: 'sent', sentAt: now - 31 * 60_000 }) + '\n');
    const chat2 = make(new FakePane());
    expect((await chat2.view()).awaiting).toBeNull();
  });
});
