import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { msg, type ChatEntry, type ChatLeadState, type Msg } from '@oma/shared';
import type { HerdrStatus } from '@oma/harness-core';
import type { PromptResult } from './dispatcher.ts';
import { judgeScreen, SCREEN_LINES } from './screen.ts';
import type { ChatPaneInfo } from './chatTranscript.ts';

/**
 * Master 대화 (plan-11 D79 · plan-13 §5.4 D99 · plan-14 D102): 사용자가 쓴 글을 lead(orchestrator) herdr pane에 보낸다.
 * - idle/done → 바로 보냄, working → 줄 세움(5개, 10분), 질문·신뢰·권한 대기 → 보내지 않음(보류, 줄 비움)
 * - 보내기는 같은 pane의 하네스 지시 전송과 한 줄로(ChatPane.exclusive), 잠금 안에서 상태·화면을 다시 본다
 * - 보낸 직후 화면을 읽어 사용자 입력과 섞였는지 본다, lead가 다시 idle이 되면 답을 모은다
 *   (dev-86: lead의 Claude 기록 → 화면 → 그래도 없으면 "터미널에서 봐 주세요" 메모. 답하는 중에 멈춰 있지 않는다)
 * - 기록 `.oma/chat/<lead>.jsonl` (600, 90일)
 */

export const CHAT_MAX_BYTES = 4096;
export const CHAT_QUEUE_MAX = 5;
export const CHAT_RATE_PER_MIN = 10;
export const CHAT_QUEUE_TTL_MS = 10 * 60_000;
export const CHAT_KEEP_MS = 90 * 24 * 60 * 60_000;
/** 답을 기다리는 최대 시간 (넘으면 그만 기다린다) */
export const CHAT_REPLY_WAIT_MS = 30 * 60_000;
/** 보낸 뒤 working을 못 봤어도 이만큼 지나 idle이면 답을 모은다 */
export const CHAT_REPLY_SETTLE_MS = 8_000;
/** 기록에 남기는 항목 수 (파일·화면) */
export const CHAT_KEEP_ENTRIES = 500;
const REPLY_LINES = 200;
/** dev-86: the echo of what we sent may have scrolled out of the first read → one longer read */
const REPLY_LINES_LONG = 1000;
const REPLY_MAX_BYTES = 16 * 1024;
export const CHAT_DIR = '.oma/chat';
const LEAD_NAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// ─── 글 검사 (순수 함수) ─────────────────────────────────────

/** C0(줄바꿈 \n·탭 제외)·DEL·C1·bidi·폭 없는 문자 */
// eslint-disable-next-line no-control-regex
const STRIP_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;

export type ChatTextCheck = { ok: true; text: string } | { ok: false; reason: Msg };

/** \r\n·\r → \n, 제어·bidi·폭 없는 문자 제거, 앞뒤 공백 제거, 4 KB 상한, 숫자·y/n 한 글자 거절 */
export function normalizeChat(raw: unknown): ChatTextCheck {
  if (typeof raw !== 'string') return { ok: false, reason: msg('chat.empty') };
  const text = raw.replace(/\r\n?/g, '\n').replace(STRIP_RE, '').trim();
  if (!text) return { ok: false, reason: msg('chat.empty') };
  if (Buffer.byteLength(text, 'utf8') > CHAT_MAX_BYTES) return { ok: false, reason: msg('chat.tooLong') };
  // 메뉴·y/n 질문에 답이 될 수 있는 한 글자는 pane에서 직접 (plan-13 §5.4)
  if (/^[0-9yYnN]$/.test(text)) return { ok: false, reason: msg('chat.bareAnswer') };
  return { ok: true, text };
}

/** 명령으로 실행되는 줄 (D102: 모든 줄, 앞 공백·전각 공백 무시, 전각 ／！＃ 포함) → 줄 번호(1부터) */
export function commandLines(text: string): number[] {
  const out: number[] = [];
  text.split('\n').forEach((line, i) => {
    if (/^[\s　]*[/!#／！＃]/.test(line)) out.push(i + 1);
  });
  return out;
}

/** 분당 횟수 제한 (보낸 시각 목록) */
export class ChatRate {
  private readonly hits: number[] = [];
  constructor(
    private readonly now: () => number = Date.now,
    private readonly perMin = CHAT_RATE_PER_MIN,
  ) {}
  /** 하나 더 보내도 되면 기록하고 true */
  take(): boolean {
    const t = this.now();
    while (this.hits.length && t - this.hits[0]! >= 60_000) this.hits.shift();
    if (this.hits.length >= this.perMin) return false;
    this.hits.push(t);
    return true;
  }
}

/** 터미널 글에서 ANSI 이스케이프·제어 문자 제거 */
export function stripTerminal(text: string): string {
  return (
    text
      // OSC … BEL/ST, CSI, 기타 ESC 시퀀스
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b[@-_]/g, '')
      .replace(/\r/g, '')
      .replace(STRIP_RE, '')
  );
}

/** `herdr agent read` 출력: JSON(`{"result":{"text":…}}`)이면 그 글, 아니면 그대로 (버전마다 다를 수 있어 둘 다) */
export function screenText(raw: string): string {
  const s = raw.trim();
  if (!s.startsWith('{')) return raw;
  try {
    const j = JSON.parse(s) as { result?: { text?: unknown } };
    return typeof j.result?.text === 'string' ? j.result.text : raw;
  } catch {
    return raw;
  }
}

/** 입력 상자·안내 줄 (답에서 뺀다) */
const CHROME_LINE: readonly RegExp[] = [/^[\s─━═╭╮╰╯│┃|]*$/, /^\s*[❯>›]\s*$/, /\? for shortcuts/i, /shift\+tab to cycle/i, /\bcontext left\b/i, /⏎ send/i, /ctrl\s*\+\s*j newline/i, /\b(accept edits|plan mode|bypass permissions|auto mode) on\b/i, /esc to interrupt/i];

const marker = (text: string): string => text.split('\n')[0]!.trim().slice(0, 40);

/** 화면에서 보낸 글이 나온 마지막 줄 번호 (없으면 -1) */
function lastLineWith(lines: readonly string[], mark: string): number {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.includes(mark)) return i;
  return -1;
}

/**
 * 보낸 직후 화면: 보낸 글 줄 앞에 입력 표시(❯ > ›) 말고 다른 글이 붙어 있으면 사용자가 치던 것과 섞였다고 본다.
 * 글을 못 찾으면(줄바꿈·그리는 중) 판단하지 않는다
 */
export function looksMixed(screen: string, sent: string): boolean {
  const mark = marker(sent);
  if (mark.length < 3) return false;
  const lines = stripTerminal(screen).split('\n');
  const i = lastLineWith(lines, mark);
  if (i < 0) return false;
  const before = lines[i]!.slice(0, lines[i]!.indexOf(mark)).replace(/^[\s│┃|]*/, '').replace(/^[❯>›]\s*/, '').trim();
  return before.length > 0;
}

const PASTE_ECHO = /\[Pasted text #\d+[^\]]*\]/i;

/** 답: 화면에서 보낸 글 다음 줄부터 (입력 상자·안내 줄 빼고), 16 KB 상한. 못 찾으면 '' */
export function replyFromScreen(screen: string, sent: string, opts: { pasted?: boolean } = {}): string {
  const mark = marker(sent);
  const lines = stripTerminal(screen).split('\n');
  let i = mark ? lastLineWith(lines, mark) : -1;
  // dev-86: Claude shows a multi-line paste only as "❯ [Pasted text #1 +N lines]" (the first line never appears),
  // so the last such echo line is where our turn starts
  if (i < 0 && (opts.pasted || sent.includes('\n'))) for (let k = lines.length - 1; k >= 0 && i < 0; k--) if (PASTE_ECHO.test(lines[k]!)) i = k;
  if (i < 0) return '';
  // where the echo of what we sent ends: the line with the end of its last line (a long paste may be shown collapsed as
  // "[Pasted text #1 +5 lines]", so never skip a fixed count — that could eat the reply)
  const sentLines = sent.split('\n');
  const tail = sentLines[sentLines.length - 1]!.trim().slice(-30);
  let start = i + 1;
  if (sentLines.length > 1 && tail.length >= 3) {
    for (let k = i + 1; k < Math.min(lines.length, i + sentLines.length + 3); k++)
      if (lines[k]!.includes(tail)) {
        start = k + 1;
        break;
      }
  }
  const body = lines
    .slice(start)
    .filter((l) => !/^\s*\[Pasted text[^\]]*\]\s*$/i.test(l))
    .filter((l) => !CHROME_LINE.some((re) => re.test(l)))
    .map((l) => l.replace(/\s+$/, ''));
  // qa-28 C1: Claude draws its reply as "⏺ text" with the next lines indented two spaces — keep only the text
  for (let k = 0; k < body.length; k++) {
    const m = /^\s*[⏺●]\s?/.exec(body[k]!);
    if (!m) continue;
    body[k] = body[k]!.slice(m[0].length);
    for (let j = k + 1; j < body.length && /^ {2}/.test(body[j]!) && !/^\s*[⏺●]/.test(body[j]!); j++) body[j] = body[j]!.slice(2);
  }
  while (body.length && !body[0]!.trim()) body.shift();
  while (body.length && !body[body.length - 1]!.trim()) body.pop();
  return cap(body.join('\n'));
}

/** reply size cap (16 KB, cut on a character) */
function cap(out: string): string {
  if (Buffer.byteLength(out, 'utf8') <= REPLY_MAX_BYTES) return out;
  return Buffer.from(out, 'utf8').subarray(0, REPLY_MAX_BYTES).toString('utf8').replace(/�+$/, '') + '\n…';
}

// ─── 기록 파일 ────────────────────────────────────────────

/** `.oma/chat/<lead>.jsonl` — lead 이름 검사 + 폴더 안 경로 확인. 이상하면 undefined */
export function chatFile(root: string, lead: string): string | undefined {
  if (!LEAD_NAME_RE.test(lead) || lead.length > 80) return undefined;
  const dir = resolve(root, CHAT_DIR);
  const file = resolve(dir, `${lead}.jsonl`);
  const rel = relative(dir, file);
  return rel && !rel.startsWith('..') && !rel.includes(sep) ? file : undefined;
}

const isEntry = (v: unknown): v is ChatEntry => {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Partial<ChatEntry>;
  return typeof e.id === 'string' && typeof e.at === 'number' && (e.from === 'user' || e.from === 'master') && typeof e.text === 'string';
};

export async function loadChat(file: string, now: number): Promise<ChatEntry[]> {
  const raw = await readFile(file, 'utf8').catch(() => '');
  const out: ChatEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as unknown;
      if (isEntry(e) && now - e.at <= CHAT_KEEP_MS) out.push(e);
    } catch {
      // 깨진 줄은 건너뛴다
    }
  }
  return out.slice(-CHAT_KEEP_ENTRIES);
}

async function saveChat(file: string, entries: readonly ChatEntry[]): Promise<void> {
  await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''), { mode: 0o600 });
  await rename(tmp, file);
}

// ─── 대화 ────────────────────────────────────────────────

/** 잠금 안에서 쓰는 pane 조작 (HerdrRunner.exclusive) */
export interface ChatPaneIO {
  status(): Promise<HerdrStatus | 'gone'>;
  read(lines: number): Promise<string>;
  /** 화면 검사 없이 바로 보낸다 (검사는 MasterChat이 잠금 안에서 한다) */
  prompt(text: string): Promise<PromptResult>;
}

export interface ChatPane {
  /** 같은 pane의 지시 전송과 겹치지 않게 한 줄로 */
  exclusive<T>(name: string, fn: (io: ChatPaneIO) => Promise<T>): Promise<T>;
  status(name: string): Promise<HerdrStatus | 'gone'>;
  read(name: string, lines: number): Promise<string>;
  /** dev-86: agent kind · session id · cwd (to find the lead's own transcript). Optional */
  info?(name: string): Promise<ChatPaneInfo | undefined>;
}

/** 지금 대화할 수 있는 lead (없으면 reason) */
export type ChatLead = { name: string; pane: ChatPane } | { name?: string; reason: Msg };

/**
 * NS1a turn hooks (plan-16 D117, dev2-38 "API notes for dev-3"): before a chat line goes to the lead, `begin` gives a
 * turn number and a short note appended to the text (where the lead may write a goal proposal); after the reply is
 * collected, `done` lets the server turn that proposal into a card. Without hooks the chat works the same, no cards.
 */
export interface ChatTurns {
  begin(lead: string): Promise<{ n: number; note: string } | undefined>;
  done(lead: string, n: number): Promise<void>;
}

export interface MasterChatOptions {
  root: string;
  lead: () => Promise<ChatLead>;
  now?: () => number;
  /** 답·글 가리기 (서버 redact) */
  redact?: (text: string) => string;
  onChange?: () => void;
  log?: (message: string, extra?: Record<string, unknown>) => void;
  /** 보낸 뒤 화면을 읽기 전 잠깐 (테스트는 0) */
  echoDelayMs?: number;
  turns?: ChatTurns;
  /** dev-86: the reply from the lead's own transcript (read-only), tried before the screen. undefined = not found */
  transcript?: (info: ChatPaneInfo, sent: string, sentAt: number) => Promise<string | undefined>;
}

export type ChatSendResult = { ok: true; entry: ChatEntry } | { ok: false; status: number; reason: Msg; lines?: number[] };

interface Awaiting {
  entryId: string;
  text: string;
  turn?: number;
  sentAt: number;
  sawWorking: boolean;
  /** resumed from the record: the text is the user's part only, but the lead got it with the turn note (a paste) */
  pasted?: boolean;
}

export class MasterChat {
  private entries: ChatEntry[] = [];
  private loadedFor: string | undefined;
  private readonly rate: ChatRate;
  private readonly now: () => number;
  private awaiting: Awaiting | undefined;
  private leadState: ChatLeadState = 'unknown';
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: MasterChatOptions) {
    this.now = opts.now ?? Date.now;
    this.rate = new ChatRate(this.now);
  }

  /** 기다리는 글이나 답이 있으면 true (서버가 주기적으로 tick) */
  busy(): boolean {
    return !!this.awaiting || this.entries.some((e) => e.state === 'queued');
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** lead가 바뀌면 그 lead의 기록 파일을 읽는다 */
  private async ensure(lead: string | undefined): Promise<string | undefined> {
    const file = lead ? chatFile(this.opts.root, lead) : undefined;
    if (file && this.loadedFor !== file) {
      this.entries = await loadChat(file, this.now());
      this.loadedFor = file;
      this.awaiting = this.resume();
    }
    return file;
  }

  /**
   * dev-86: after a restart (or a lead switch) the last sent message that has no reply yet is collected again, so it
   * gets its reply or the "see the terminal" note instead of waiting forever. The record holds the redacted text; its
   * first line is enough to find the turn.
   */
  private resume(): Awaiting | undefined {
    const replied = new Set(this.entries.filter((e) => e.from === 'master' && e.replyTo).map((e) => e.replyTo));
    const last = [...this.entries].reverse().find((e) => e.from === 'user' && e.mode === 'chat' && e.state === 'sent');
    if (!last || replied.has(last.id)) return undefined;
    const sentAt = last.sentAt ?? last.at;
    if (this.now() - sentAt > CHAT_REPLY_WAIT_MS) return undefined;
    return { entryId: last.id, text: last.text, sentAt, sawWorking: false, ...(last.turn !== undefined ? { turn: last.turn, pasted: true } : {}) };
  }

  private async persist(): Promise<void> {
    if (!this.loadedFor) return;
    this.entries = this.entries.filter((e) => this.now() - e.at <= CHAT_KEEP_MS).slice(-CHAT_KEEP_ENTRIES);
    await saveChat(this.loadedFor, this.entries).catch((e: Error) => this.opts.log?.('chat history write failed', { err: e.message }));
    this.opts.onChange?.();
  }

  private redact(text: string): string {
    return this.opts.redact ? this.opts.redact(text) : text;
  }

  /** 화면에 그릴 상태 */
  async view(): Promise<{ lead?: string; available: boolean; reason?: Msg; leadState: ChatLeadState; queued: number; awaiting: string | null; entries: ChatEntry[] }> {
    const lead = await this.opts.lead();
    await this.ensure(lead.name);
    const queued = this.entries.filter((e) => e.state === 'queued').length;
    // dev-86: the UI shows "Master is replying" only for this entry (null = the server is not collecting a reply)
    const awaiting = this.awaiting?.entryId ?? null;
    if ('reason' in lead) return { ...(lead.name ? { lead: lead.name } : {}), available: false, reason: lead.reason, leadState: 'gone', queued, awaiting, entries: [...this.entries] };
    // nothing pending → no tick refreshes it: read the lead state now (one `agent get`)
    if (!this.busy()) this.leadState = stateOf(await lead.pane.status(lead.name).catch(() => 'unknown' as const));
    return { lead: lead.name, available: true, leadState: this.leadState, queued, awaiting, entries: [...this.entries] };
  }

  /** 목표로 보낸 글 (Task 링크와 함께 기록만) */
  async recordGoal(text: string, taskIds: string[]): Promise<ChatEntry | undefined> {
    return this.serial(async () => {
      const lead = await this.opts.lead();
      if (!(await this.ensure(lead.name))) return undefined;
      const entry: ChatEntry = { id: randomUUID(), at: this.now(), from: 'user', mode: 'goal', text: this.redact(text), state: 'sent', taskIds };
      this.entries.push(entry);
      await this.persist();
      return entry;
    });
  }

  /** [대화] 보내기. confirmCommand: `/ ! #` 줄이 있을 때 사용자가 한 번 더 확인했다 (서버가 강제) */
  send(raw: unknown, confirmCommand: boolean): Promise<ChatSendResult> {
    return this.serial(async () => {
      const c = normalizeChat(raw);
      if (!c.ok) return { ok: false, status: 400, reason: c.reason };
      const lines = commandLines(c.text);
      if (lines.length && !confirmCommand) return { ok: false, status: 409, reason: msg('chat.confirmCommand'), lines };
      const lead = await this.opts.lead();
      if ('reason' in lead) return { ok: false, status: 409, reason: lead.reason };
      if (!(await this.ensure(lead.name))) return { ok: false, status: 409, reason: msg('chat.noLead') };
      if (this.entries.filter((e) => e.state === 'queued').length >= CHAT_QUEUE_MAX) return { ok: false, status: 429, reason: msg('chat.queueFull') };
      if (!this.rate.take()) return { ok: false, status: 429, reason: msg('chat.rate') };
      // 원문은 pane으로 가고, 기록에는 가린 글을 남긴다
      const entry: ChatEntry = { id: randomUUID(), at: this.now(), from: 'user', mode: 'chat', text: this.redact(c.text), state: 'queued' };
      this.entries.push(entry);
      this.outbox.set(entry.id, c.text);
      await this.pump(lead);
      await this.persist();
      return { ok: true, entry: { ...this.entries.find((e) => e.id === entry.id)! } };
    });
  }

  /** 보낼 원문 (기록엔 가린 글) */
  private readonly outbox = new Map<string, string>();

  /** 주기 점검: 답 모으기 → 다음 글 보내기 → 만료 */
  tick(): Promise<void> {
    return this.serial(async () => {
      const lead = await this.opts.lead();
      await this.ensure(lead.name);
      const before = JSON.stringify([this.entries, this.leadState]);
      if ('reason' in lead) {
        // lead가 없어졌다(재시작·정지·이어받기): 기다리던 글은 새 세션에 몰래 보내지 않는다
        this.dropQueued(lead.reason);
        if (this.awaiting) this.note(this.awaiting, msg('chat.replyGone'));
        this.awaiting = undefined;
        this.leadState = 'gone';
      } else {
        await this.collect(lead);
        await this.pump(lead);
      }
      if (JSON.stringify([this.entries, this.leadState]) !== before) await this.persist();
    });
  }

  private dropQueued(reason: Msg, state: ChatEntry['state'] = 'held'): void {
    for (const e of this.entries)
      if (e.state === 'queued') {
        e.state = state;
        e.reasonMsg = reason;
        this.outbox.delete(e.id);
      }
  }

  /** 답 모으기: 보낸 뒤 lead가 일을 하고(또는 잠시 지나) 다시 idle이면 lead의 기록 → 화면에서. 못 찾으면 메모를 남긴다 */
  private async collect(lead: { name: string; pane: ChatPane }): Promise<void> {
    const a = this.awaiting;
    if (!a) return;
    const st = await lead.pane.status(lead.name).catch(() => 'unknown' as const);
    this.leadState = stateOf(st);
    if (st === 'gone') {
      this.awaiting = undefined;
      this.note(a, msg('chat.replyGone'));
      return;
    }
    if (st === 'working') {
      a.sawWorking = true;
      return;
    }
    if (st === 'blocked') return;
    if (this.now() - a.sentAt > CHAT_REPLY_WAIT_MS) {
      this.awaiting = undefined;
      this.note(a, msg('chat.replyTimeout'));
      return;
    }
    if (!a.sawWorking && this.now() - a.sentAt < CHAT_REPLY_SETTLE_MS) return;
    const text = this.redact(cap(await this.findReply(lead, a)));
    this.awaiting = undefined;
    // NS1a: the lead may have written a goal proposal for this turn → the server makes the card
    if (a.turn !== undefined) await this.opts.turns?.done(lead.name, a.turn).catch((e: Error) => this.opts.log?.('chat turn done failed', { err: e.message }));
    if (!text.trim()) {
      // dev-86: never leave the chat on "Master is replying": say where the answer is
      this.opts.log?.('chat reply not found', { lead: lead.name, entry: a.entryId });
      return this.note(a, msg('chat.noReply'));
    }
    this.entries.push({ id: randomUUID(), at: this.now(), from: 'master', text, replyTo: a.entryId });
  }

  /** the lead's own transcript first, then the screen (and a longer screen read when the echo scrolled away) */
  private async findReply(lead: { name: string; pane: ChatPane }, a: Awaiting): Promise<string> {
    if (this.opts.transcript && lead.pane.info) {
      const info = await lead.pane.info(lead.name).catch(() => undefined);
      const t = info ? await this.opts.transcript(info, a.text, a.sentAt).catch(() => undefined) : undefined;
      if (t?.trim()) return t;
    }
    for (const n of [REPLY_LINES, REPLY_LINES_LONG]) {
      const t = replyFromScreen(screenText(await lead.pane.read(lead.name, n).catch(() => '')), a.text, { pasted: !!a.pasted });
      if (t.trim()) return t;
    }
    return '';
  }

  /** a short Master line instead of a reply (with "open terminal" in the UI) */
  private note(a: Awaiting, why: Msg): void {
    this.entries.push({ id: randomUUID(), at: this.now(), from: 'master', text: '', noteMsg: why, replyTo: a.entryId });
  }

  /** 맨 앞 글 하나를 보낸다 (답을 기다리는 중이면 기다림) */
  private async pump(lead: { name: string; pane: ChatPane }): Promise<void> {
    for (const e of this.entries)
      if (e.state === 'queued' && this.now() - e.at > CHAT_QUEUE_TTL_MS) {
        e.state = 'expired';
        e.reasonMsg = msg('chat.expired');
        this.outbox.delete(e.id);
      }
    if (this.awaiting) return;
    const next = this.entries.find((e) => e.state === 'queued');
    if (!next) {
      const st = await lead.pane.status(lead.name).catch(() => 'unknown' as const);
      this.leadState = stateOf(st);
      return;
    }
    const text = this.outbox.get(next.id);
    if (text === undefined) {
      // 서버가 다시 시작돼 원문이 없다 (기록엔 가린 글뿐) — 가린 글을 보내지 않는다
      next.state = 'failed';
      next.reasonMsg = msg('chat.lost');
      return;
    }
    await lead.pane
      .exclusive(lead.name, async (io) => {
        // 잠금 안에서 다시 본다 (D99): 상태 → 화면
        const st = await io.status();
        this.leadState = stateOf(st);
        if (st === 'gone') return this.dropQueued(msg('chat.noPane'), 'failed');
        if (st === 'blocked') return this.dropQueued(msg('chat.leadWaiting'));
        if (st === 'working') return; // 줄에서 기다린다
        const screen = judgeScreen(screenText(await io.read(SCREEN_LINES).catch(() => '')));
        if (screen.state === 'needs-user') {
          this.leadState = 'waiting';
          return this.dropQueued(msg('chat.leadWaiting'));
        }
        if (screen.state === 'unknown') return; // 그리는 중·모르는 화면 → 다음 점검에
        // NS1a turn: the user's text, a blank line, then the server's short note (no / ! # at a line start)
        const turn = this.opts.turns ? await this.opts.turns.begin(lead.name).catch(() => undefined) : undefined;
        const out = turn ? `${text}\n\n${turn.note}` : text;
        const r = await io.prompt(out);
        if (!r.ok) {
          if (r.blocked) {
            this.leadState = 'waiting';
            return this.dropQueued(msg('chat.leadWaiting'));
          }
          next.state = 'failed';
          next.reasonMsg = msg('chat.failed', { error: r.message.slice(0, 160) });
          this.outbox.delete(next.id);
          return;
        }
        next.state = 'sent';
        next.sentAt = this.now();
        if (turn) next.turn = turn.n;
        this.outbox.delete(next.id);
        this.awaiting = { entryId: next.id, text: out, sentAt: this.now(), sawWorking: false, ...(turn ? { turn: turn.n } : {}) };
        this.leadState = 'working';
        // 보낸 직후 화면: 사용자가 치던 글과 섞였는지
        if (this.opts.echoDelayMs !== 0) await new Promise((res) => setTimeout(res, this.opts.echoDelayMs ?? 600));
        const after = screenText(await io.read(40).catch(() => ''));
        if (looksMixed(after, out)) next.check = 'mixed';
        this.opts.log?.('chat sent to lead', { lead: lead.name, entry: next.id, mixed: next.check === 'mixed' });
      })
      .catch((e: Error) => {
        next.state = 'failed';
        next.reasonMsg = msg('chat.failed', { error: e.message.slice(0, 160) });
        this.outbox.delete(next.id);
      });
  }
}

function stateOf(st: HerdrStatus | 'gone'): ChatLeadState {
  return st === 'idle' || st === 'done' ? 'idle' : st === 'working' ? 'working' : st === 'blocked' ? 'waiting' : st === 'gone' ? 'gone' : 'unknown';
}
