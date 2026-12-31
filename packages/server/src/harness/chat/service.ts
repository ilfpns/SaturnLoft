import { isOmaError, omaError, type OmaError } from '@oma/harness-core';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeTranscriptReply, MasterChat, normalizeChat, type ChatLead, type ChatTurns } from '@oma/harness-runtime';
import { msg, type ChatEntry, type ChatView, type HarnessLock, type Msg, type Task } from '@oma/shared';
import { redactSecrets } from '../../redact.ts';

/** what the chat needs from the runtimes (HarnessRuntimes) — kept narrow so runtimes.ts barely changes */
export interface ChatRuntimes {
  running(officeId: string): ChatRuntime | undefined;
  heldElsewhere(officeId: string): Promise<HarnessLock | undefined>;
  plan(officeId: string, goal: string, opts?: { origin?: 'chat' }): Promise<{ planner: string; tasks: Task[] } | OmaError>;
}

/** the parts of a HarnessRuntime the chat reads */
export interface ChatRuntime {
  readonly root: string;
  runtimeState(): { budget?: { state: string } };
  chatTarget(): Promise<{ lead: { name: string; runner?: string } | undefined; herdr: { chatPane(): import('@oma/harness-runtime').ChatPane } | undefined; prefix: string; planner: string }>;
}

export interface ChatServiceOptions {
  runtimes: ChatRuntimes;
  now?: () => number;
  /** how often busy chats are checked (0 = never — tests call tick()) */
  tickMs?: number;
  echoDelayMs?: number;
  log?: (message: string, extra?: Record<string, unknown>) => void;
  /**
   * NS1a turn hooks per office (dev2-38 API notes). Wire to MasterFlow when wt/ns1 merges:
   * `turns: (id) => ({ begin: (lead) => flow.chatTurn(id, lead).then((r) => (isOmaError(r) ? undefined : r)), done: (lead, n) => flow.afterChatTurn(id, lead, n).then(() => undefined) })`
   */
  turns?: (officeId: string) => ChatTurns | undefined;
  /**
   * dev-86: Claude Code's transcript folder (read-only), where the lead's reply is read first. Default
   * `~/.claude/projects`; null = screen only (tests)
   */
  claudeProjects?: string | null;
}

/** sent / recorded — or not sent yet because a line runs as a command and the user hasn't confirmed (plan-13 D99) */
export type ChatPost = { entry: ChatEntry; tasks?: Task[] } | { needConfirm: true; lines: number[]; reasonMsg: Msg };

/**
 * Master chat (plan-11 D79, placed in the Master side panel): one MasterChat per office, created on first use.
 * Local UI only — the routes are CSRF-guarded and not on the phone listener.
 */
export class ChatService {
  private readonly chats = new Map<string, { root: string; chat: MasterChat }>();
  private timer: NodeJS.Timeout | undefined;

  private readonly projects: string | undefined;

  constructor(private readonly opts: ChatServiceOptions) {
    this.projects = opts.claudeProjects === null ? undefined : (opts.claudeProjects ?? join(homedir(), '.claude', 'projects'));
  }

  start(): void {
    const ms = this.opts.tickMs ?? 2000;
    if (ms <= 0 || this.timer) return;
    this.timer = setInterval(() => void this.tick(), ms);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** busy chats: collect replies, send the next queued message */
  async tick(): Promise<void> {
    for (const { chat } of this.chats.values()) if (chat.busy()) await chat.tick().catch((e: Error) => this.opts.log?.('chat tick failed', { err: e.message }));
  }

  /** who to talk to (or why not) */
  private async lead(officeId: string): Promise<ChatLead> {
    const rt = this.opts.runtimes.running(officeId);
    if (!rt) return { reason: (await this.opts.runtimes.heldElsewhere(officeId)) ? msg('chat.locked') : msg('chat.noHarness') };
    const t = await rt.chatTarget();
    if (!t.lead) return { reason: msg('chat.noLead') };
    const name = `${t.prefix}-${t.lead.name}`;
    if (t.lead.runner === 'headless' || t.lead.runner === 'mcp') return { name, reason: msg('chat.headless') };
    if (!t.herdr) return { name, reason: msg('chat.noHerdr') };
    const pane = t.herdr.chatPane();
    const st = await pane.status(name).catch(() => 'gone' as const);
    if (st === 'gone') return { name, reason: msg('chat.noPane') };
    return { name, pane };
  }

  private chat(officeId: string): MasterChat | undefined {
    const rt = this.opts.runtimes.running(officeId);
    const have = this.chats.get(officeId);
    if (have && (!rt || have.root === rt.root)) return have.chat;
    if (!rt) return undefined;
    const chat = new MasterChat({
      root: rt.root,
      lead: () => this.lead(officeId),
      redact: redactSecrets,
      ...(this.opts.now ? { now: this.opts.now } : {}),
      ...(this.opts.echoDelayMs !== undefined ? { echoDelayMs: this.opts.echoDelayMs } : {}),
      ...(this.opts.log ? { log: this.opts.log } : {}),
      ...(this.opts.turns?.(officeId) ? { turns: this.opts.turns(officeId)! } : {}),
      ...(this.projects ? { transcript: (info, sent, sentAt) => claudeTranscriptReply(this.projects!, info, sent, sentAt) } : {}),
    });
    this.chats.set(officeId, { root: rt.root, chat });
    return chat;
  }

  private goalBlocked(officeId: string): Msg | undefined {
    const rt = this.opts.runtimes.running(officeId);
    if (!rt) return msg('chat.noHarness');
    return rt.runtimeState().budget?.state === 'stop' ? msg('chat.budgetStop') : undefined;
  }

  async view(officeId: string): Promise<ChatView> {
    const chat = this.chat(officeId);
    const goalBlocked = this.goalBlocked(officeId);
    if (!chat) {
      const lead = await this.lead(officeId);
      return { available: false, ...('reason' in lead ? { reason: lead.reason } : {}), leadState: 'gone', queued: 0, awaiting: null, ...(goalBlocked ? { goalBlocked } : {}), entries: [] };
    }
    const v = await chat.view();
    return { ...v, ...(goalBlocked ? { goalBlocked } : {}) };
  }

  /** POST body { text, mode: 'chat' | 'goal', confirmCommand? } */
  async post(officeId: string, body: unknown): Promise<ChatPost | OmaError> {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { text?: unknown; mode?: unknown; confirmCommand?: unknown };
    const mode = b.mode === 'goal' ? 'goal' : b.mode === undefined || b.mode === 'chat' ? 'chat' : undefined;
    if (!mode) return omaError(400, msg('chat.empty'));
    const chat = this.chat(officeId);
    if (mode === 'goal') {
      const blocked = this.goalBlocked(officeId);
      if (blocked) return omaError(409, blocked);
      const c = normalizeChat(b.text);
      if (!c.ok) return omaError(400, c.reason);
      const r = await this.opts.runtimes.plan(officeId, c.text, { origin: 'chat' });
      if (isOmaError(r)) return r;
      const entry = await chat?.recordGoal(c.text, r.tasks.map((t) => t.id));
      return { entry: entry ?? { id: 'goal', at: Date.now(), from: 'user', mode: 'goal', text: redactSecrets(c.text), state: 'sent', taskIds: r.tasks.map((t) => t.id) }, tasks: r.tasks };
    }
    if (!chat) {
      const lead = await this.lead(officeId);
      return omaError(409, 'reason' in lead ? lead.reason : msg('chat.noHarness'));
    }
    const r = await chat.send(b.text, b.confirmCommand === true);
    // not an error: nothing was sent, the UI asks once more and posts again with confirmCommand
    if (!r.ok && r.lines?.length) return { needConfirm: true, lines: r.lines, reasonMsg: r.reason };
    if (!r.ok) return omaError(r.status, r.reason);
    return { entry: r.entry };
  }
}
