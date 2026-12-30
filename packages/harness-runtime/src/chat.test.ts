import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HerdrStatus } from '@oma/harness-core';
import { CHAT_KEEP_MS, CHAT_QUEUE_MAX, CHAT_QUEUE_TTL_MS, ChatRate, chatFile, commandLines, looksMixed, MasterChat, normalizeChat, replyFromScreen, type ChatLead, type ChatPane, type ChatPaneIO } from './chat.ts';

const READY = 'Claude Code\n────────\n>\n────────\n  ? for shortcuts\n';

/** fake lead pane: status, a screen, and what was typed */
class FakePane implements ChatPane {
  status_: HerdrStatus | 'gone' = 'idle';
  screen = READY;
  sent: string[] = [];
  /** what the screen shows after a prompt (default: the text on the prompt line) */
  echo?: (text: string) => string;
  inLane = 0;
  maxLane = 0;
  async exclusive<T>(_name: string, fn: (io: ChatPaneIO) => Promise<T>): Promise<T> {
    this.inLane++;
    this.maxLane = Math.max(this.maxLane, this.inLane);
    try {
      return await fn({
        status: async () => this.status_,
        read: async () => this.screen,
        prompt: async (text) => {
          if (this.status_ === 'blocked') return { ok: false, blocked: true, message: 'agent blocked' };
          this.sent.push(text);
          this.screen = this.echo ? this.echo(text) : `${READY}> ${text}\n`;
          return { ok: true };
        },
      });
    } finally {
      this.inLane--;
    }
  }
  async status(): Promise<HerdrStatus | 'gone'> {
    return this.status_;
  }
  async read(): Promise<string> {
    return this.screen;
  }
}

let root: string;
let now = 1_000_000;
const clock = () => now;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'oma-chat-'));
  now = 1_000_000;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const make = (pane: FakePane, lead: () => Promise<ChatLead> = async () => ({ name: 'app-master', pane })) =>
  new MasterChat({ root, lead, now: clock, echoDelayMs: 0, redact: (t) => t.replace(/sk-[a-z0-9]+/g, '[redacted]') });

describe('chat text checks (D99 / D102)', () => {
  it('normalizes \\r, strips control / bidi / zero-width characters, trims', () => {
    expect(normalizeChat('  hi\r\nthere\rnow\u0007‮​  ')).toEqual({ ok: true, text: 'hi\nthere\nnow' });
    expect(normalizeChat('\t tab kept')).toEqual({ ok: true, text: 'tab kept' });
  });
  it('empty, not a string, over 4 KB, a lone digit or y/n are refused', () => {
    expect(normalizeChat('  \u0001 ').ok).toBe(false);
    expect(normalizeChat(42).ok).toBe(false);
    const big = normalizeChat('가'.repeat(1400)); // 3 bytes each → 4200 bytes
    expect(big.ok === false && big.reason.code).toBe('chat.tooLong');
    for (const one of ['1', 'y', 'N']) {
      const r = normalizeChat(one);
      expect(r.ok === false && r.reason.code).toBe('chat.bareAnswer');
    }
    expect(normalizeChat('yes').ok).toBe(true);
  });
  it('/ ! # on EVERY line (after spaces, full-width too) are command lines', () => {
    expect(commandLines('hello')).toEqual([]);
    expect(commandLines('/clear')).toEqual([1]);
    expect(commandLines('please\n  !rm -rf x\nok\n　＃note\n／help')).toEqual([2, 4, 5]);
    expect(commandLines('a # in the middle / is fine')).toEqual([]);
  });
  it('rate: 10 a minute', () => {
    const r = new ChatRate(clock);
    for (let i = 0; i < 10; i++) expect(r.take()).toBe(true);
    expect(r.take()).toBe(false);
    now += 60_000;
    expect(r.take()).toBe(true);
  });
  it('mixed-typing check and reply extraction from the screen', () => {
    expect(looksMixed(`${READY}> please check the build\n`, 'please check the build')).toBe(false);
    expect(looksMixed(`${READY}> abcplease check the build\n`, 'please check the build')).toBe(true);
    expect(looksMixed('nothing here', 'please check the build')).toBe(false);
    const screen = `old stuff\n> please check the build\n\u001b[1m⏺ The build passes.\u001b[0m\n  All 12 tests ok.\n\n────────\n>\n────────\n  ? for shortcuts\n`;
    expect(replyFromScreen(screen, 'please check the build')).toBe('The build passes.\nAll 12 tests ok.');
    // qa-28 C1: each "⏺" block loses its bullet and the two-space hang; other indents stay
    expect(replyFromScreen('> hi\n⏺ First.\n    - nested\n\n⏺ Second.\n', 'hi')).toBe('First.\n  - nested\nSecond.');
    expect(replyFromScreen('no echo', 'please check the build')).toBe('');
    // multi-line echo shown in full, or collapsed as a paste — the reply is everything after it either way
    const sent = 'add coupons?\n\n(SaturnLoft: note line one\nnote last line.)';
    expect(replyFromScreen(`> add coupons?\n\n(SaturnLoft: note line one\nnote last line.)\nSure — wrote a proposal.\n`, sent)).toBe('Sure — wrote a proposal.');
    expect(replyFromScreen(`> add coupons? [Pasted text #1 +3 lines]\nSure — wrote a proposal.\nSecond line.\n`, sent)).toBe('Sure — wrote a proposal.\nSecond line.');
  });
  it('herdr read output may be JSON — the screen text is unwrapped', async () => {
    const { screenText } = await import('./chat.ts');
    expect(screenText(JSON.stringify({ result: { text: 'a\nb' } }))).toBe('a\nb');
    expect(screenText('plain\ntext')).toBe('plain\ntext');
    expect(screenText('{not json')).toBe('{not json');
    const raw = JSON.stringify({ result: { text: `${READY}> please check the build\nAll good.\n` } });
    expect(looksMixed(screenText(raw), 'please check the build')).toBe(false);
    expect(replyFromScreen(screenText(raw), 'please check the build')).toBe('All good.');
  });
  it('history file name: role-like lead names only, inside .oma/chat', () => {
    expect(chatFile(root, 'app-master')).toBe(join(root, '.oma/chat/app-master.jsonl'));
    for (const bad of ['../x', 'a/b', 'App', '', '-x']) expect(chatFile(root, bad)).toBeUndefined();
  });
});

describe('MasterChat delivery', () => {
  it('idle → sends now; the reply is collected after the lead works and goes idle again; history 600 on disk', async () => {
    const pane = new FakePane();
    const chat = make(pane);
    const r = await chat.send('please check the build', false);
    expect(r.ok && r.entry.state).toBe('sent');
    expect(pane.sent).toEqual(['please check the build']);
    pane.status_ = 'working';
    await chat.tick();
    pane.status_ = 'idle';
    pane.screen = `> please check the build\nThe build passes. key sk-abc123\n────\n>\n────\n`;
    await chat.tick();
    const v = await chat.view();
    expect(v.entries.map((e) => `${e.from}:${e.text}`)).toEqual(['user:please check the build', 'master:The build passes. key [redacted]']);
    expect(v.entries[1]!.replyTo).toBe(v.entries[0]!.id);
    const file = join(root, '.oma/chat/app-master.jsonl');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(2);
    expect(chat.busy()).toBe(false);
  });
  it('working → queued (max 5, "N waiting"); sent one by one when idle', async () => {
    const pane = new FakePane();
    pane.status_ = 'working';
    const chat = make(pane);
    for (let i = 0; i < CHAT_QUEUE_MAX; i++) expect((await chat.send(`msg ${i}`, false)).ok).toBe(true);
    const full = await chat.send('one more', false);
    expect(full.ok === false && full.reason.code).toBe('chat.queueFull');
    expect((await chat.view()).queued).toBe(5);
    expect(pane.sent).toEqual([]);
    pane.status_ = 'idle';
    await chat.tick();
    expect(pane.sent).toEqual(['msg 0']);
    // next one waits for the reply to msg 0
    await chat.tick();
    expect(pane.sent).toEqual(['msg 0']);
    now += 9_000; // idle a while without working → collect, then send the next
    await chat.tick();
    await chat.tick();
    expect(pane.sent).toEqual(['msg 0', 'msg 1']);
  });
  it('waiting on a question (blocked, or a permission screen) → held with the reason, the queue is emptied', async () => {
    const pane = new FakePane();
    pane.status_ = 'blocked';
    const chat = make(pane);
    const r = await chat.send('do the thing', false);
    expect(r.ok && r.entry.state).toBe('held');
    expect(r.ok && r.entry.reasonMsg?.code).toBe('chat.leadWaiting');
    expect(pane.sent).toEqual([]);
    pane.status_ = 'idle';
    pane.screen = 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n';
    const r2 = await chat.send('another', false);
    expect(r2.ok && r2.entry.state).toBe('held');
    expect(pane.sent).toEqual([]);
  });
  it('queued messages expire after 10 minutes; a vanished lead drops the queue (never sent to a new session)', async () => {
    const pane = new FakePane();
    pane.status_ = 'working';
    let alive = true;
    const chat = make(pane, async () => (alive ? { name: 'app-master', pane } : { name: 'app-master', reason: { code: 'chat.noPane' } }));
    await chat.send('old one', false);
    now += CHAT_QUEUE_TTL_MS + 1;
    await chat.tick();
    expect((await chat.view()).entries[0]!.state).toBe('expired');
    await chat.send('second', false);
    alive = false;
    await chat.tick();
    const e = (await chat.view()).entries[1]!;
    expect(e.state).toBe('held');
    expect(e.reasonMsg?.code).toBe('chat.noPane');
  });
  it('/ ! # lines need confirmCommand; rate 10/min; no lead → refused with the reason', async () => {
    const pane = new FakePane();
    const chat = make(pane);
    const c = await chat.send('ok\n/clear', false);
    expect(c.ok === false && c.status === 409 && c.lines).toEqual([2]);
    expect(pane.sent).toEqual([]);
    expect((await chat.send('ok\n/clear', true)).ok).toBe(true);
    const none = make(pane, async () => ({ reason: { code: 'chat.noLead' } }));
    const n = await none.send('hi there', false);
    expect(n.ok === false && n.reason.code).toBe('chat.noLead');
    // rate: each message is delivered and answered, so only the 10/min limit stops the 11th
    const fast = new FakePane();
    const rr = make(fast);
    let refused = 0;
    for (let i = 0; i < 11; i++) {
      const s = await rr.send(`fast message ${i}`, false);
      if (!s.ok && s.reason.code === 'chat.rate') refused++;
      fast.status_ = 'working';
      await rr.tick();
      fast.status_ = 'idle';
      await rr.tick();
    }
    expect(fast.sent).toHaveLength(10);
    expect(refused).toBe(1);
  });
  it('mixed with user typing → marked "check the pane"; sends go through the pane lane one at a time', async () => {
    const pane = new FakePane();
    pane.echo = (text) => `${READY}> half-typed ${text}\n`;
    const chat = make(pane);
    const r = await chat.send('please check the build', false);
    expect(r.ok && r.entry.check).toBe('mixed');
    expect(pane.maxLane).toBe(1);
  });
  it('history: old entries (90 days) are dropped on load; goal messages keep their Task ids', async () => {
    await mkdir(join(root, '.oma/chat'), { recursive: true });
    const old = { id: 'o', at: now - CHAT_KEEP_MS - 1, from: 'user', text: 'ancient' };
    const fresh = { id: 'f', at: now - 1000, from: 'user', text: 'recent' };
    await writeFile(join(root, '.oma/chat/app-master.jsonl'), `${JSON.stringify(old)}\nnot json\n${JSON.stringify(fresh)}\n`);
    const pane = new FakePane();
    const chat = make(pane);
    expect((await chat.view()).entries.map((e) => e.id)).toEqual(['f']);
    const g = await chat.recordGoal('add coupons', ['plan-1']);
    expect(g?.mode).toBe('goal');
    expect(g?.taskIds).toEqual(['plan-1']);
  });
});

describe('one lane per pane (dispatch and chat never type at once)', () => {
  it('HerdrRunner.prompt waits for a running exclusive block on the same pane; other panes are not held', async () => {
    const { HerdrRunner } = await import('./runner.ts');
    const { HerdrDispatcher } = await import('./dispatcher.ts');
    const log: string[] = [];
    const exec = async (args: string[]) => {
      if (args[1] === 'read') return READY;
      if (args[1] === 'prompt') log.push(`prompt ${args[2]} ${args[3]}`);
      if (args[1] === 'get') return JSON.stringify({ result: { agent: { name: args[2], pane_id: 'p1', agent: 'claude', agent_status: 'idle' } } });
      return '{}';
    };
    const runner = new HerdrRunner({ dispatcher: new HerdrDispatcher({ prefix: 'app', exec }) });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const chat = runner.exclusive('app-master', async (io) => {
      log.push('chat start');
      await gate;
      await io.prompt('hello master');
      log.push('chat end');
    });
    const dispatch = runner.prompt('app-master', 'Read and do .oma/tasks/x.md');
    const other = runner.prompt('app-dev', 'Read and do .oma/tasks/y.md');
    await other;
    expect(log).toEqual(['chat start', 'prompt app-dev Read and do .oma/tasks/y.md']);
    release();
    await Promise.all([chat, dispatch]);
    expect(log).toEqual(['chat start', 'prompt app-dev Read and do .oma/tasks/y.md', 'prompt app-master hello master', 'chat end', 'prompt app-master Read and do .oma/tasks/x.md']);
    expect(await runner.chatPane().status('app-master')).toBe('idle');
  });
});

describe('NS1a turn hooks', () => {
  it('begin appends the note to what the lead gets (not to the history); done runs after the reply', async () => {
    const pane = new FakePane();
    const calls: string[] = [];
    const chat = new MasterChat({
      root,
      lead: async () => ({ name: 'app-master', pane }),
      now: clock,
      echoDelayMs: 0,
      turns: {
        begin: async (lead) => (calls.push(`begin ${lead}`), { n: 7, note: '(SaturnLoft: turn 7 — a goal proposal may go to .oma/chat/p7.json)' }),
        done: async (lead, n) => void calls.push(`done ${lead} ${n}`),
      },
    });
    const r = await chat.send('could you add coupons?', false);
    expect(r.ok && r.entry.turn).toBe(7);
    expect(pane.sent).toEqual(['could you add coupons?\n\n(SaturnLoft: turn 7 — a goal proposal may go to .oma/chat/p7.json)']);
    expect((await chat.view()).entries[0]!.text).toBe('could you add coupons?');
    pane.status_ = 'working';
    await chat.tick();
    pane.status_ = 'idle';
    pane.screen = `> could you add coupons?\n\n(SaturnLoft: turn 7 — a goal proposal may go to .oma/chat/p7.json)\nSure — I wrote a proposal.\n`;
    await chat.tick();
    expect(calls).toEqual(['begin app-master', 'done app-master 7']);
    expect((await chat.view()).entries.at(-1)!.text).toBe('Sure — I wrote a proposal.');
  });
});
