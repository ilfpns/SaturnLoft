import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ChatEntry, ChatView } from '@oma/shared';
import { ChatPostError, fetchChat, fetchRoles, focusAgentPane, planPaneStart, postChat, startPane } from '../api.ts';
import { useStore } from '../store.ts';
import { waitingFor } from '../offices.ts';
import { msgText, t } from '../i18n/index.ts';
import { HarnessDialog } from '../components/HarnessDialog.tsx';
import { useNotRepo } from '../components/NotRepo.tsx';
import { GitInitMade, GitInitOffer } from '../components/GitInit.tsx';
import { relTime } from '../time.ts';
import { LucideIcon } from './icons.tsx';
import { leadRoleName } from './leadRole.ts';
import { askRework, fetchFeed, orderAt, type ProgressEvent } from './masterFlow.ts';
import { cardKind, ChatActionsContext, dotOf, EventCard, eventText, MergeAskCard, openLink, type ChatDot } from './MasterCards.tsx';
import type { Gate, Task } from '@oma/shared';
import { mergeReady } from './mergeReady.ts';

/**
 * dev-88 B3: main merges waiting with no card in this chat (a goal sent from the Tasks page, or while Master was off)
 * → a merge card at the end of the chat, so the user can merge where they are.
 * dev-94 (qa-42, qa-38 B4 again): not while the goal still has work left. The runtime holds the chat's card back until then,
 * and this fallback used to show it anyway (the card at task 1 of 3)
 */
export function orphanMerges(gates: readonly Gate[] | undefined, events: readonly ProgressEvent[], tasks: readonly Task[] = []): string[] {
  const carded = new Set(events.filter((e) => e.kind === 'merge.waiting').map((e) => (typeof e.data?.gateId === 'string' ? e.data.gateId : e.link?.id)));
  return (gates ?? []).filter((g) => g.kind === 'merge-main' && g.status === 'pending' && !carded.has(g.id) && mergeReady(g, tasks)).map((g) => g.id);
}

/** how often the panel re-reads the chat: quickly while a message waits or a reply is due, slowly otherwise */
export const CHAT_POLL_FAST_MS = 2500;
export const CHAT_POLL_SLOW_MS = 10_000;
const REPLY_DUE_MS = 30 * 60_000;

/**
 * "Master is replying" for this entry? dev-86: the server says which message it is collecting a reply for
 * (`awaiting`, null = none, also after a restart); an older server without the field → by time as before
 */
export function replying(e: ChatEntry, replied: ReadonlySet<string | undefined>, awaiting: string | null | undefined, now: number): boolean {
  if (awaiting !== undefined) return e.id === awaiting;
  return e.state === 'sent' && !replied.has(e.id) && now - (e.sentAt ?? e.at) < REPLY_DUE_MS;
}

/** a sent chat message still waiting for Master's reply (poll fast until it comes) */
export function chatPending(v: ChatView | undefined, now = Date.now()): boolean {
  if (!v) return false;
  if (v.queued > 0) return true;
  if (v.awaiting !== undefined) return !!v.awaiting;
  const replied = new Set(v.entries.filter((e) => e.from === 'master' && e.replyTo).map((e) => e.replyTo));
  return v.entries.some((e) => e.from === 'user' && e.mode === 'chat' && e.state === 'sent' && !replied.has(e.id) && now - (e.sentAt ?? e.at) < REPLY_DUE_MS);
}

/** the next step when chat can't reach Master (dev3-46): set up the harness · start Master · team roles */
export type ChatNext = 'setup' | 'start' | 'roles' | undefined;
export function chatNext(v: ChatView | undefined): ChatNext {
  const code = v?.reason?.code;
  if (code === 'chat.noHarness') return 'setup';
  if (code === 'chat.noPane') return 'start';
  if (code === 'chat.noLead') return 'roles';
  return undefined;
}

/**
 * the feed may be read once the chat view is in and the project has a team: without one there is no feed (the server
 * says 400 for a non-git folder, qa-28 N2, and 409 harness.none for a git repo, qa-29 N1)
 */
export function feedAllowed(view: ChatView | undefined): boolean {
  return !!view && view.reason?.code !== 'chat.noHarness';
}

export { leadRoleName };

/**
 * qa-28 N3: "Start Master" right here — one click starts the lead's terminal (the server still refuses on open
 * conflicts and never answers the folder-trust question). The exact commands stay under "Details" for the curious.
 */
function StartLead({ officeId, lead, onStarted }: { officeId: string; lead: string | undefined; onStarted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; warn: boolean }>();
  const [cmds, setCmds] = useState<string[]>();
  const role = async () => {
    const name = leadRoleName(lead, await fetchRoles(officeId));
    if (!name) throw new Error(msgText({ code: 'chat.noLead' }));
    return name;
  };
  const start = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      const r = await startPane(officeId, await role());
      setNote(r.state === 'trust-pending' ? { text: t('roles.trustPending'), warn: true } : { text: msgText(r.messageMsg, r.message), warn: false });
      onStarted();
    } catch (e) {
      setNote({ text: t('roles.startFailed', { error: e instanceof Error ? e.message : String(e) }), warn: true });
    } finally {
      setBusy(false);
    }
  };
  const details = (open: boolean) => {
    if (!open || cmds) return;
    role()
      .then((name) => planPaneStart(officeId, name))
      .then(
        (p) => setCmds(p.commandsMsg?.length ? p.commandsMsg.map((m) => msgText(m, '')) : p.commands),
        (e: Error) => setCmds([e.message]),
      );
  };
  return (
    <div className="mc-start">
      <button type="button" className="btn sm primary" disabled={busy} onClick={() => void start()}>
        {busy ? t('mc.starting') : t('mc.startLead')}
      </button>
      {note && (
        <p className={`mc-card-note ${note.warn ? 'warn' : ''}`} role="status">
          {note.text}
        </p>
      )}
      <details className="mc-card-dev" onToggle={(e) => details((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>{t('ph.details')}</summary>
        <pre className="mc-cmd">{cmds ? cmds.join('\n') : t('common.reading')}</pre>
      </details>
    </div>
  );
}

/**
 * Cards inside the chat (brief-34 §3-2/§3-3) from NS1a progress events: goal proposal · main merge · its result ·
 * one-time permission. NS1b cards (add role, failure with cause buttons, hold) go here later as more `type`s.
 */
export type ChatCard = { type: NonNullable<ReturnType<typeof cardKind>>; event: ProgressEvent };

/** one thing in the chat list (progress dot: done = green fill · now = green ring + soft pulse · wait = yellow · next = empty ring · fail) */
export type ChatItem =
  | { kind: 'mine'; key: string; e: ChatEntry }
  | { kind: 'reply'; key: string; e: ChatEntry }
  | { kind: 'progress'; key: string; dot: ChatDot; text: string; at: number; taskIds?: string[]; event?: ProgressEvent }
  | { kind: 'card'; key: string; card: ChatCard };

/** a progress line the Master chat shows (question lines of untracked tasks carry `inChat: false`) */
export const inChat = (e: ProgressEvent): boolean => !(e.kind === 'pane.waitingPermission' && e.data?.inChat === false);

const firstLine = (s: string) => s.split('\n')[0]!.trim();

/** chat entries and NS1a progress events in one list, by time (events by `orderAt`; a line updates in place) */
export function timeline(entries: readonly ChatEntry[], events: readonly ProgressEvent[], now = Date.now(), awaiting?: string | null): ChatItem[] {
  const timed: { at: number; i: number; item: ChatItem }[] = [];
  let i = 0;
  const base = chatItems(entries, now, awaiting);
  for (const item of base) timed.push({ at: item.kind === 'card' ? orderAt(item.card.event) : item.kind === 'progress' ? item.at : item.e.at, i: i++, item });
  // dev-88 C18: an accepted proposal already says "목표로 만들었어요: X" → its goal.created line would say it twice
  const accepted = new Set(events.filter((e) => e.kind === 'chat.proposal' && e.data?.state === 'accepted' && typeof e.data.goal === 'string').map((e) => firstLine(e.data!.goal as string)));
  for (const e of events) {
    // dev2-49: a question from a task the chat doesn't follow (API / Tasks-box goal) lives in the inbox and the panels only
    if (!inChat(e)) continue;
    if (e.kind === 'goal.created' && typeof e.data?.goal === 'string' && accepted.has(firstLine(e.data.goal))) continue;
    const kind = cardKind(e);
    const item: ChatItem = kind ? { kind: 'card', key: `ev:${e.id}`, card: { type: kind, event: e } } : { kind: 'progress', key: `ev:${e.id}`, dot: dotOf(e), text: eventText(e), at: e.at, event: e };
    timed.push({ at: orderAt(e), i: i++, item });
  }
  return timed.sort((a, b) => a.at - b.at || a.i - b.i).map((x) => x.item);
}

/** entries → what the chat shows: my bubble, Master's plain reply, and progress lines for delivery / goal steps */
export function chatItems(entries: readonly ChatEntry[], now = Date.now(), awaiting?: string | null): ChatItem[] {
  const replied = new Set(entries.filter((e) => e.from === 'master' && e.replyTo).map((e) => e.replyTo));
  const out: ChatItem[] = [];
  for (const e of entries) {
    if (e.from === 'master') {
      out.push({ kind: 'reply', key: e.id, e });
      continue;
    }
    out.push({ kind: 'mine', key: e.id, e });
    const p = (dot: ChatDot, text: string, extra: { taskIds?: string[] } = {}) => out.push({ kind: 'progress', key: `${e.id}:p`, dot, text, at: e.sentAt ?? e.at, ...extra });
    if (e.mode === 'goal') p('done', t('mc.pGoal'), e.taskIds?.length ? { taskIds: e.taskIds } : {});
    else if (e.state === 'queued') p('wait', t('mc.pQueued'));
    else if (e.state === 'held') p('wait', t('mc.pHeld', { reason: e.reasonMsg ? msgText(e.reasonMsg, '') : '' }));
    else if (e.state === 'expired' || e.state === 'failed') p('fail', e.reasonMsg ? msgText(e.reasonMsg, '') : t('mc.stFailed'));
    else if (e.check === 'mixed') p('wait', t('mc.mixed'));
    else if (e.mode === 'chat' && replying(e, replied, awaiting, now)) p('now', t('mc.pReplying'));
  }
  return out;
}

/**
 * Master chat (plan-11 D79, in the Master side panel — brief-34 §3-1): messages, then a fixed input at the bottom.
 * [chat] goes to the lead's terminal (idle → now, working → waits, asking you → not sent); [send as goal] is the goal
 * input and sits under "···" (advanced) by default. Master's replies are agent output: plain text only.
 */
export function MasterChatBox({ officeId, goalActive = false, goals = 0 }: { officeId: string; goalActive?: boolean; goals?: number }) {
  const [view, setView] = useState<ChatView>();
  const [mode, setMode] = useState<'chat' | 'goal'>('chat');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState<number[] | null>(null);
  const [setup, setSetup] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const chatFocus = useStore((s) => s.chatFocus);
  const [reload, setReload] = useState(0);
  const noHarness = view?.reason?.code === 'chat.noHarness';
  const notRepo = useNotRepo(officeId, noHarness);
  // NS1a: progress lines + cards (feed once per open, then ws `progress` updates the store).
  // qa-28 N2 / qa-29 N1: not before the chat view says where we are, and never without a team (no feed to read)
  const feedOk = feedAllowed(view);
  const events = useStore((s) => s.progress[officeId]) ?? NO_EVENTS;
  // qa-29 N2: the footer's "Waiting N" is the same number as the rail / Waiting popover (the server inbox + questions)
  const waitingN = useStore((s) => waitingFor(s.agents, s.runtimes, officeId, s.tasks, s.inbox).n);
  const gates = useStore((s) => s.gates[officeId]);
  const officeTasks = useStore((s) => s.tasks);
  const orphans = useMemo(() => orphanMerges(gates, events, officeTasks.filter((x) => x.office === officeId)), [gates, events, officeTasks, officeId]);
  useEffect(() => {
    if (!feedOk) return;
    let alive = true;
    fetchFeed(officeId).then(
      (ev) => alive && useStore.getState().setProgress(officeId, ev),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [officeId, reload, feedOk]);
  // merge card "ask for changes": the next send goes to this Task as a rework
  const [rework, setRework] = useState<{ taskIds: string[]; taskId: string } | null>(null);

  // poll while the panel is open (no request per frame): fast while something is pending
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      const v = await fetchChat(officeId).catch(() => undefined);
      if (!alive) return;
      if (v) setView(v);
      timer = setTimeout(() => void loop(), chatPending(v) ? CHAT_POLL_FAST_MS : CHAT_POLL_SLOW_MS);
    };
    void loop();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [officeId, reload]);

  // "Talk to Master" / "Hand off work": focus the input when the jump just happened
  useEffect(() => {
    if (!chatFocus || Date.now() - chatFocus > 3000) return;
    // after the panel's own open focus (ResizablePanel focuses itself once mounted)
    const id = setTimeout(() => input.current?.focus({ preventScroll: true }), 80);
    return () => clearTimeout(id);
  }, [chatFocus, view === undefined]);

  // newest at the bottom, kept in view (qa-40 m5). The whole panel scrolls (the input is sticky at its bottom), so it's the
  // panel's scroller that opens at the newest line and follows new lines and cards while the reader is at the bottom
  useEffect(() => {
    const el = list.current;
    const scroller = el?.closest<HTMLElement>('.panel-scroll');
    if (!el || !scroller) return;
    let follow = true;
    const onScroll = () => {
      follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < CHAT_FOLLOW_PX;
    };
    const toEnd = () => {
      if (follow) scroller.scrollTop = scroller.scrollHeight;
    };
    toEnd();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    // lines, cards and their late content (the feed, a merge card's files) change the list's height
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(toEnd);
    ro?.observe(el);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, []);

  const chatOff = !!view && !view.available;
  const effective = chatOff ? 'goal' : mode;
  const goalOff = view?.goalBlocked;
  const blocked = rework ? false : effective === 'goal' ? !!goalOff : chatOff;

  const send = async (confirmCommand = false) => {
    const body = text.trim();
    if (!body) return input.current?.focus();
    if (busy || blocked) return;
    setBusy(true);
    setError(undefined);
    try {
      if (rework) {
        await askRework(officeId, rework.taskId, body);
        setRework(null);
      } else await postChat(officeId, { text: body, mode: effective, ...(confirmCommand ? { confirmCommand: true } : {}) });
      setText('');
      setConfirm(null);
      setReload((n) => n + 1);
    } catch (e) {
      if (e instanceof ChatPostError && e.code === 'chat.confirmCommand' && e.lines?.length) setConfirm(e.lines);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  // brief-34 §3-1: Enter sends, Shift+Enter is a new line (not while an IME is composing)
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void send();
  };

  const next = chatNext(view);
  // qa-28 N2: a folder that can't hold a team shows only why (one line, onb-2 wording) — not "connect a team" as well
  const cantHold = chatOff && noHarness && notRepo.info;
  const status = !view || cantHold
    ? undefined
    : chatOff
      ? msgText(view.reason, '')
      : view.leadState === 'waiting'
        ? msgText({ code: 'chat.leadWaiting' })
        : view.queued > 0
          ? t('mc.queued', { n: view.queued })
          : view.leadState === 'working'
            ? t('mc.working')
            : undefined;
  const now = Date.now();
  const items = view ? timeline(view.entries.slice(-60), events, now, view.awaiting) : [];
  const actions = {
    rework: (taskIds: string[]) => {
      if (!taskIds.length) return;
      setRework({ taskIds, taskId: taskIds[0]! });
      setText(t('mc.reworkPrefix'));
      setTimeout(() => input.current?.focus(), 0);
    },
  };

  return (
    <ChatActionsContext.Provider value={actions}>
    <section className="mc" aria-label={t('mc.title')}>
      {status && (
        <p className={`mc-status ${chatOff || view?.leadState === 'waiting' ? 'warn' : ''}`} role="status">
          {status}
        </p>
      )}
      {cantHold ? (
        <>
          <p className="mc-status warn" role="status">
            {t(notRepo.info!.notRepo === 'subfolder' ? 'tg.subfolderBody' : 'tg.notRepoBody')}
          </p>
          {/* onb-3 U2: the one-click change history (D119) under the one-line state */}
          <GitInitOffer officeId={officeId} info={notRepo.info!} where="mc" />
        </>
      ) : (
        next && (
          <div className="mc-next">
            {next === 'setup' && <GitInitMade officeId={officeId} where="mc" />}
            {next === 'setup' && (
              <button type="button" className="btn sm" disabled={notRepo.loading} onClick={() => setSetup(true)}>
                {t('as.setup')}
              </button>
            )}
            {next === 'start' && <StartLead officeId={officeId} lead={view?.lead} onStarted={() => setReload((n) => n + 1)} />}
            {next === 'roles' && (
              <button type="button" className="btn sm" onClick={() => useStore.getState().openTask(officeId, undefined, 'roles')}>
                {t('mc.roles')}
              </button>
            )}
          </div>
        )
      )}
      <ol ref={list} className="mc-list" aria-live="polite">
        {/* dev3-56: the chat follows only goals made here — a goal from the Tasks page has no lines, so say where its progress is */}
        {view && items.length === 0 && !cantHold && <li className="mc-empty ez-dim">{t(goalActive ? 'mc.emptyGoal' : 'mc.empty')}</li>}
        {items.map((it) => (
          <ChatItemView key={it.key} item={it} now={now} officeId={officeId} {...(view?.lead ? { lead: view.lead } : {})} />
        ))}
        {orphans.map((id) => (
          <MergeAskCard key={`merge:${id}`} officeId={officeId} gateId={id} />
        ))}
      </ol>
      <div className="mc-foot">
        {confirm ? (
          <div className="mc-confirm" role="alertdialog" aria-label={msgText({ code: 'chat.confirmCommand' })}>
            <p>
              <b>{msgText({ code: 'chat.confirmCommand' })}</b> <span className="ez-dim">{t('mc.confirmLines', { lines: confirm.join(', ') })}</span>
            </p>
            <div className="mc-btns">
              <button type="button" className="btn sm quiet" onClick={() => setConfirm(null)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => void send(true)}>
                {t('mc.confirmSend')}
              </button>
            </div>
          </div>
        ) : null}
        {effective === 'goal' && !cantHold && (goalOff ? <p className="mc-status warn">{msgText(goalOff, '')}</p> : <p className="mc-mode-note">{chatOff ? t('mc.goalOnly') : t('mc.goalMode')}</p>)}
        {rework && (
          <div className="mc-rework">
            <span>{t('mc.reworkTo')}</span>
            {rework.taskIds.length > 1 ? (
              <select className="select mc-rework-pick" value={rework.taskId} aria-label={t('mc.reworkTo')} onChange={(e) => setRework({ ...rework, taskId: e.target.value })}>
                {rework.taskIds.map((id) => (
                  <option key={id} value={id}>
                    {taskTitle(id) ?? id}
                  </option>
                ))}
              </select>
            ) : (
              <b className="ez-ell">{taskTitle(rework.taskId) ?? t('mc.viewTask')}</b>
            )}
            <button type="button" className="link-btn" onClick={() => (setRework(null), setText(''))}>
              {t('common.cancel')}
            </button>
          </div>
        )}
        <div className="mc-inrow">
          <textarea
            ref={input}
            className="input mc-input"
            value={text}
            rows={2}
            maxLength={4096}
            disabled={blocked}
            placeholder={t(effective === 'goal' ? 'mc.phGoal' : goalActive ? 'mc.phMore' : 'mc.ph')}
            aria-label={t('mc.title')}
            onChange={(e) => {
              setText(e.target.value);
              setConfirm(null);
            }}
            onKeyDown={onKey}
          />
          <button type="button" className="mc-send" disabled={busy || blocked || !text.trim()} onClick={() => void send()} aria-label={effective === 'chat' ? t('mc.send') : t('mc.modeGoal')} title={effective === 'chat' ? t('mc.send') : t('mc.modeGoal')}>
            <LucideIcon name="arrow-up" size={16} />
          </button>
        </div>
        {error && (
          <p className="mc-err err-text" role="alert">
            {error}
          </p>
        )}
        <div className="mc-hint">
          <span className="mc-keys">{t('mc.hint')}</span>
          <span className="mc-hint-r">{t('mc.counts', { goals, n: waitingN })}</span>
          {/* plan-16 Q5: the chat / send-as-goal toggle stays an advanced item under "···" */}
          {!chatOff && (
            <details className="mc-more">
              <summary aria-label={t('mc.more')} title={t('mc.more')}>
                ···
              </summary>
              <label className="mc-more-item">
                <input type="checkbox" checked={mode === 'goal'} onChange={(e) => setMode(e.target.checked ? 'goal' : 'chat')} />
                {t('mc.modeGoal')}
              </label>
            </details>
          )}
        </div>
      </div>
      {setup && <HarnessDialog officeId={officeId} onClose={() => (setSetup(false), setReload((n) => n + 1))} />}
    </section>
    </ChatActionsContext.Provider>
  );
}

/** one item: my bubble · Master's reply (agent output — plain text only) · a progress line · (later) a card */
export function ChatItemView({ item, now, officeId, lead }: { item: ChatItem; now: number; officeId: string; lead?: string }) {
  if (item.kind === 'card') return <EventCard kind={item.card.type} officeId={officeId} e={item.card.event} now={now} />;
  // dev-86: no reply text could be read → a short note and the way to the lead's terminal
  if (item.kind === 'reply' && item.e.noteMsg)
    return (
      <li className="mc-reply mc-reply-note">
        <div className="mc-meta">
          <span className="mc-who">Master</span>
          <span className="mc-time">{relTime(item.e.at, now)}</span>
        </div>
        <p className="mc-note">{msgText(item.e.noteMsg, '')}</p>
        {lead && <OpenLeadTerminal officeId={officeId} lead={lead} />}
      </li>
    );
  if (item.kind === 'reply')
    return (
      <li className="mc-reply">
        <div className="mc-meta">
          <span className="mc-who">Master</span>
          <span className="mc-tag">{t('mc.agentOutput')}</span>
          <span className="mc-time">{relTime(item.e.at, now)}</span>
        </div>
        {/* untrusted agent output: React text only, never HTML / markdown */}
        <pre className="mc-text mc-out">{item.e.text}</pre>
      </li>
    );
  if (item.kind === 'mine')
    return (
      <li className="mc-mine">
        <p className="mc-bubble">{item.e.text}</p>
      </li>
    );
  return (
    <li className={`mc-prog ${item.dot}`}>
      <span className={`mc-dot ${item.dot}`} aria-hidden />
      <span className="mc-prog-text">{item.text}</span>
      {item.event && openLink(officeId, item.event) && (
        <button type="button" className="link-btn mc-prog-link" onClick={openLink(officeId, item.event)}>
          {t(`mc.link.${item.event.link!.kind}` as 'mc.link.task')}
        </button>
      )}
      {item.taskIds?.map((id) => (
        <button key={id} type="button" className="link-btn mc-prog-link ez-ell" onClick={() => useStore.getState().openTask(officeId, id)}>
          {taskLinkText(id, item.taskIds!.length)}
        </button>
      ))}
      <span className="mc-time">{relTime(item.at, now)}</span>
    </li>
  );
}

const NO_EVENTS: ProgressEvent[] = [];
/** this close to the bottom counts as "at the newest line" (the chat keeps following) */
const CHAT_FOLLOW_PX = 48;

/** dev-88 B14: a task link says what the task is, never its internal id ("goal-cac037") */
function taskTitle(id: string): string | undefined {
  const title = useStore.getState().tasks.find((x) => x.id === id)?.title;
  return title ? title.split('\n')[0]!.trim() || undefined : undefined;
}
export function taskLinkText(id: string, count: number): string {
  const title = count > 1 ? taskTitle(id) : undefined;
  return title ?? t('mc.viewTask');
}

/** "Open terminal" under a reply note: herdr focuses the lead's pane (a failure says so in place) */
function OpenLeadTerminal({ officeId, lead }: { officeId: string; lead: string }) {
  const [err, setErr] = useState<string>();
  return (
    <p className="mc-note-act term-act">
      <button type="button" className="btn sm" onClick={() => void focusAgentPane(officeId, lead).then(() => setErr(undefined), (e: Error) => setErr(t('auto.focusFailed', { error: e.message })))}>
        {t('auto.openPane')}
      </button>
      {err && <span className="mc-note-err">{err}</span>}
    </p>
  );
}
