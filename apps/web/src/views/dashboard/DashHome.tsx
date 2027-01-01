import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useStore } from '../../store.ts';
import { buildOffices, officeOf, waitingFor } from '../../offices.ts';
import { useInboxItems } from '../../inbox.ts';
import { InboxCountRow, InboxRow, inboxEntries } from '../InboxRow.tsx';
import { HumanItem } from '../../universe/WaitingPop.tsx';
import { ProjectHeldBanner } from '../Takeover.tsx';
import { useNow } from '../../hooks.ts';
import { formatUsd } from '../../control.ts';
import { compact } from '../dashboardModel.ts';
import { relTime } from '../../time.ts';
import { resumeCommand } from '../../easy.ts';
import { getLang, locale, t } from '../../i18n/index.ts';
import { CopyButton } from '../../components/CopyButton.tsx';
import { REMOTE } from '../../remote/mode.ts';
import { chipOf, chipWord } from '../../universe/chips.ts';
import { TONE_HEX } from '../../universe/model.ts';
import { StatusTile } from '../../universe/icons.tsx';
import type { Tone } from '../../components/ui.tsx';
import { gateRoute } from '../gateRoute.ts';
import { ACCEPT_RE, homeModel, localDay0, localWeek0, type DidKind } from './homeModel.ts';
import { fetchCommitCounts, fetchGates } from '../../api.ts';
import { noTestCommand, ranTests, type Gate } from '@oma/shared';
import { LucideIcon } from '../../universe/icons.tsx';
import { Ticks } from './Ticks.tsx';
import { DASH_N, expandSlice, foldSleeping, OLD_WAIT_DAYS, splitOld, SLEEP_FOLD } from './expand.ts';
import { MoreRow, useExpanded } from './ExpandList.tsx';
import { Count } from './entrance.tsx';
import { CardMin, ResizeRow } from './ResizeRow.tsx';
import { useStepFlip } from './flip.ts';
import { breakable } from '../../components/breakable.tsx';

/**
 * Dashboard v3 (brief-27 §3-7): rebuilt from scratch, one question per card. Each card = name → big number + one plain line → one picture
 * (the same monochrome cell bars as the Tasks goal panel; status colour only in tiles and the small per-agent cells).
 * Order on narrow screens: waiting for you → now → cost → done → tokens → projects.
 */


const Tile = ({ tone }: { tone: Tone }) => <StatusTile tone={tone} />;

/** HH:MM */
const hm = (ts: number) => {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const openAgent = (id: string) => {
  const s = useStore.getState();
  const a = s.agents[id];
  if (a) s.enterOffice(officeOf(a).id);
  s.select(id);
};


const DID: Record<DidKind, 'dh.didAccept' | 'dh.didReply' | 'dh.didMerge' | 'dh.didReject'> = { accept: 'dh.didAccept', reply: 'dh.didReply', merge: 'dh.didMerge', reject: 'dh.didReject' };

/** merge approval details as a list (brief-30 §16): branch line, then files / tests / review — failures in the error colour */
function GateList({ gate }: { gate: Gate }) {
  const d = gate.detail;
  if (!d) return <div className="dh-cmd">{gate.summary}</div>;
  const failed = d.tests.filter((x) => !x.ok).length;
  const blocking = d.reviews.reduce((n, r) => n + (r.blocking ?? 0), 0);
  const unreviewed = d.reviews.length === 0 || d.reviews.some((r) => r.blocking === null);
  return (
    <div className="dh-gate">
      <div className={`dh-gate-br breakable${gate.kind === 'merge-main' ? '' : ' mono'}`} title={`${d.from} → ${d.to}`}>
        {breakable(gateRoute(gate)!)}
      </div>
      <ul className="dh-gate-list">
        <li>{t('dh.gFiles', { n: d.files.length })}</li>
        {ranTests(d.tests).length > 0 && <li className={failed ? 'bad' : ''}>{failed ? t('dh.gTestsFail', { n: failed }) : t('dh.gTestsOk')}</li>}
        {noTestCommand(d.tests) && <li>{t('tb.noTestCmd')}</li>}
        <li className={blocking ? 'bad' : ''}>{blocking ? t('dh.gReviewBlock', { n: blocking }) : unreviewed ? t('dh.gReviewNone') : t('dh.gReviewOk')}</li>
      </ul>
    </div>
  );
}

/** brief-30 §17: up = red ↑, down = grey ↓; sits on the big number's baseline; the sentence is the tooltip + aria-label */
/** colour by meaning, not direction (qa-19 C3): good = green, bad = red, neutral = grey; the arrow keeps the direction */
function Delta({ up, value, text, mood }: { up: boolean; value: string; text: string; mood: 'good' | 'bad' | 'neutral' }) {
  return (
    <span className={`dh-delta ${up ? 'up' : 'down'} ${mood}`} tabIndex={0} aria-label={text} data-tip={text}>
      <LucideIcon name={up ? 'arrow-up' : 'arrow-down'} size={13} />
      {value}
    </span>
  );
}

/** name · bar (relative to the first) · value; top rows + "N more" */
function BarRows({ rows, fmt, rest }: { rows: { name: string; v: number }[]; fmt: (v: number) => string; rest: number }) {
  if (!rows.length) return null;
  const top = Math.max(...rows.map((r) => r.v), 1e-9);
  return (
    <div className="dh-bars">
      {rows.map((r, i) => (
        <div key={r.name} className="dh-bar-row">
          <span className="ez-ell">{r.name}</span>
          <span className="dh-bar" aria-hidden>
            {/* app-6: length as a scale (compositor-only easing; a width transition re-laid out the page on every update) */}
            <i className={i === 0 ? 'top' : ''} style={{ '--v': Math.max(0.02, r.v / top) } as CSSProperties} />
          </span>
          <span className="dh-bar-v">{fmt(r.v)}</span>
        </div>
      ))}
      {rest > 0 && <div className="dh-bar-rest">{t('dh.restN', { n: rest })}</div>}
    </div>
  );
}

/** this week Mon..Sun on a shared baseline: count above each bar, weekday below; today light, days to come dimmed */
function WeekBars({ days }: { days: { key: string; ts: number; n?: number; today: boolean }[] }) {
  const max = Math.max(1, ...days.map((d) => d.n ?? 0));
  const wd = (ts: number) => new Date(ts).toLocaleDateString(locale(), { weekday: 'short' });
  return (
    <div className="dh-weekbox">
      <div className="dh-k">{t('dh.fWeek')}</div>
      <div className="dh-week" role="img" aria-label={days.filter((d) => d.n !== undefined).map((d) => `${wd(d.ts)} ${d.n}`).join(', ')}>
        {days.map((d) => (
          <div key={d.key} className={`dh-week-col ${d.today ? 'today' : ''} ${d.n === undefined ? 'future' : ''}`}>
            {d.n !== undefined && <span className="dh-week-n">{d.n}</span>}
            {d.n !== undefined && <i style={{ height: `${Math.max(d.n ? 3 : 0, (d.n / max) * 70)}px` }} />}
            <span className="dh-week-d">{wd(d.ts)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** period totals pinned to the card bottom; a value the server can't give = "—" */
function Foot({ items }: { items: [string, string | undefined][] }) {
  return (
    <dl className="cft">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v !== undefined ? <Count text={v} /> : '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DashHome() {
  const agents = useStore((s) => s.agents);
  const tasks = useStore((s) => s.tasks);
  const runtimes = useStore((s) => s.runtimes);
  const inbox = useStore((s) => s.inbox);
  const inboxItems = useInboxItems();
  const pinned = useStore((s) => s.mainPinned);
  const now = useNow(15_000);
  const kept = useStore((s) => s.projects);
  const offices = useMemo(() => buildOffices(agents, now, pinned, kept), [agents, now, pinned, kept]);
  const repos = useStore((s) => s.repos);
  // projects without a harness: today / yesterday commit counts from git (read-only), refreshed each minute
  const [counts, setCounts] = useState<Record<string, { today?: number; yesterday?: number; week?: number }>>({});
  const commitOffices = offices.filter((o) => !runtimes[o.id] && repos[o.id]).map((o) => o.id).join('\n');
  useEffect(() => {
    // phone: /api/repos/:id/commit-counts is not on the remote allowlist (sec-22 S22-1)
    if (!commitOffices || REMOTE) return;
    let alive = true;
    const load = () => {
      const day0 = localDay0(Date.now());
      const week0 = localWeek0(Date.now());
      for (const id of commitOffices.split('\n'))
        fetchCommitCounts(id, day0, week0).then(
          (c) => alive && setCounts((prev) => ({ ...prev, [id]: c })),
          () => alive && setCounts((prev) => ({ ...prev, [id]: {} })),
        );
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [commitOffices]);
  // Done count-up waits for git's commit counts (qa-19 C2); the phone never asks for them
  const countsReady = REMOTE || !commitOffices || commitOffices.split('\n').every((id) => counts[id] !== undefined);
  // harness projects: the gate list (pending details + decided today), reloaded when a pending count changes and each minute
  const [gates, setGates] = useState<Record<string, readonly Gate[]>>({});
  // projects another SaturnLoft runs have no gates here (their GET is a 409 — qa-27 B3: an expected state, not an error)
  const gateKey = Object.values(runtimes)
    .filter((r) => r.state !== 'locked')
    .map((r) => `${r.officeId}:${r.gatesPending ?? 0}`)
    .join('\n');
  useEffect(() => {
    if (!gateKey || REMOTE) return;
    let alive = true;
    const load = () => {
      for (const id of gateKey.split('\n').map((x) => x.slice(0, x.lastIndexOf(':'))))
        fetchGates(id).then(
          (r) => alive && setGates((prev) => ({ ...prev, [id]: r.gates })),
          () => undefined,
        );
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [gateKey]);
  const root = useRef<HTMLDivElement>(null);
  useStepFlip(root);
  // brief-30 §45 ②: lists show the first N and expand in place (state kept on this device)
  const [nowOpen, setNowOpen] = useExpanded('now');
  const [sleepOpen, setSleepOpen] = useExpanded('sleeping');
  const [waitOpen, setWaitOpen] = useExpanded('waiting');
  const [oldOpen, setOldOpen] = useExpanded('waitingOld');
  const [doneOpen, setDoneOpen] = useExpanded('activity');
  const m = useMemo(() => homeModel({ agents, tasks, runtimes, offices, now, repos, commitCounts: counts, gates }), [agents, tasks, runtimes, offices, now, repos, counts, gates]);
  const s = useStore.getState;
  const tokPct = m.tokens.yesterday ? Math.round(((m.tokens.today - m.tokens.yesterday) / m.tokens.yesterday) * 100) : undefined;
  // same number as the rail count and the Waiting popover (qa-19 B2); qa-28 M2: each project's server inbox
  const w = waitingFor(agents, runtimes, undefined, tasks, inbox);
  const waitingN = w.n;
  const asked = new Set(w.questions.map((a) => a.id));
  const fallback = new Set(w.approvals.map((a) => a.officeId));
  const gateRow = ({ officeId, name, gate }: (typeof m.waiting.gates)[number]) => (
    <div key={gate.id} className="dh-item" title={name}>
      <div className="dh-item-h">
        <Tile tone="wait" />
        {/* qa-29 C2: the same question as the inbox / popover / board */}
        <b className="ez-ell">{gate.kind === 'merge-main' ? (gate.taskIds.length ? t('dh.mergeAskN', { n: gate.taskIds.length }) : t('dh.mergeAsk')) : gate.kind === 'pr' ? 'PR' : 'push'}</b>
        <span className="dh-warn">{gate.kind === 'merge-main' ? t('dh.kMerge') : t('dh.kGate', { kind: gate.kind === 'pr' ? 'PR' : 'push' })}</span>
        <span className="dh-time">{relTime(gate.createdAt, now)}</span>
      </div>
      <GateList gate={gate} />
      {!REMOTE && (
        <div className="dh-btns">
          <button type="button" className="btn" onClick={() => s().openTask(officeId, undefined, 'gates')}>
            {t('dh.changes')}
          </button>
          <button type="button" className="btn primary" onClick={() => s().openTask(officeId, undefined, 'gates')}>
            {t('att.viewGates')}
          </button>
        </div>
      )}
    </div>
  );
  const approvalRow = (ap: (typeof m.waiting.approvals)[number]) => (
    <div key={ap.officeId} className="dh-item">
      <div className="dh-item-h">
        <Tile tone="wait" />
        <b className="ez-ell">{t('dh.mergeAsk')}</b>
        <span className="dh-warn">{t('dh.kMerge')}</span>
        {ap.n > 1 && <span className="dh-time">{t('dh.approvalN', { n: ap.n })}</span>}
      </div>
      <div className="mono dh-cmd breakable">{breakable(ap.name)}</div>
      {!REMOTE && (
        <div className="dh-btns">
          <button type="button" className="btn" onClick={() => s().openTask(ap.officeId, undefined, 'gates')}>
            {t('dh.changes')}
          </button>
          <button type="button" className="btn primary" onClick={() => s().openTask(ap.officeId, undefined, 'gates')}>
            {t('att.viewGates')}
          </button>
        </div>
      )}
    </div>
  );
  const projectName = (id: string) => offices.find((o) => o.id === id)?.name;

  // §45 ②: questions, then merges/approvals, then the rest of each project's inbox — one list, first DASH_N.waiting shown.
  // dev-85: each entry keeps its age; anything older than OLD_WAIT_DAYS folds under "old questions n" (never dropped)
  const waitEntries: { node: ReactNode; since?: number }[] = [
    ...m.waiting.questions.filter((q) => asked.has(q.agent.id)).map((q) => {
            const cmd = !REMOTE ? resumeCommand(q.agent) : undefined;
            return { since: q.since, node: (
              <div key={q.agent.id} className="dh-item">
                <div className="dh-item-h">
                  <Tile tone="wait" />
                  <b className="ez-ell">{q.agent.name}</b>
                  {/* brief-30 §15: the kind of request, the time in its own small pill */}
                  <span className="dh-warn">{t(ACCEPT_RE.test(q.text) ? 'dh.kAccept' : 'dh.kReply')}</span>
                  <span className="dh-time">{relTime(q.since, now)}</span>
                </div>
                <div className="mono dh-cmd breakable">{breakable(q.text)}</div>
                <div className="dh-btns">
                  <button type="button" className="btn" onClick={() => openAgent(q.agent.id)}>
                    {t('dov.open')}
                  </button>
                  {cmd && <CopyButton text={cmd} className="btn primary" label={t('ez.answerCopy')} />}
                </div>
              </div>
            ) };
          }),
    // projects whose inbox isn't known yet: the client tally (approvals with their gate details, needs-a-human tasks)
    ...m.waiting.gates.filter((g) => fallback.has(g.officeId)).map((g) => ({ since: g.gate.createdAt, node: gateRow(g) })),
    ...m.waiting.approvals.filter((ap) => fallback.has(ap.officeId) && !m.waiting.gates.some((g) => g.officeId === ap.officeId)).map((ap) => ({ node: approvalRow(ap) })),
    ...w.humans.map((x) => ({ since: x.endedAt, node: <HumanItem key={`${x.office}:${x.id}`} task={x} now={now} /> })),
    // the server inbox: a merge approval keeps its gate details (files, tests); everything else is an inbox row
    ...inboxEntries(w.inbox, inboxItems).map((e) => {
      if (!('item' in e)) return { node: <InboxCountRow key={e.key} officeId={e.officeId} n={e.n} project={projectName(e.officeId)} /> };
      const gate = e.item.link?.kind === 'gate' ? m.waiting.gates.find((g) => g.officeId === e.officeId && g.gate.id === e.item.link!.id) : undefined;
      return { since: e.item.since, node: gate ? gateRow(gate) : <InboxRow key={e.key} item={e.item} officeId={e.officeId} project={projectName(e.officeId)} now={now} /> };
    }),
  ];
  const waitSplit = splitOld(waitEntries, now);
  const waitSlice = expandSlice(waitSplit.fresh.map((x) => x.node), DASH_N.waiting, waitOpen);
  const sleepCount = m.now.rows.filter((r) => chipOf(agents[r.id]!.status, { lead: r.lead }) === 'sleeping').length;
  const sleepFold = foldSleeping(m.now.rows, (r) => chipOf(agents[r.id]!.status, { lead: r.lead }) === 'sleeping', sleepOpen);
  const nowSlice = expandSlice(sleepFold.rows, DASH_N.agents, nowOpen);
  const nowShown = nowSlice.shown;
  const doneSlice = expandSlice(m.done.recent, DASH_N.activity, doneOpen);
  return (
    <div className="dh" ref={root}>
      {/* qa-27 U4: projects another SaturnLoft runs (their tasks and approvals aren't here) */}
      {!REMOTE &&
        Object.values(runtimes)
          .filter((r) => r.state === 'locked')
          .map((r) => <ProjectHeldBanner key={r.officeId} officeId={r.officeId} project={offices.find((o) => o.id === r.officeId)?.name} className="dh-held" />)}
      <div className="dh-grid">
        {/* brief-30 §20-2: rows of cards; neighbours trade width through the gutters (≥ 1100 px) */}
        <ResizeRow storageKey="dash.top" minKey="dash.min.top" mins={[440, 300]} defaults={[2, 1]} className="dh-rrow-top">
        <section className="dh-card dh-now" data-scroll aria-labelledby="dh-now" style={{ '--c': 0 } as CSSProperties}>
          <header>
            <h2 id="dh-now">{t('dh.now')}</h2>
            <CardMin title={t('dh.now')} />
          </header>
          {/* brief-30 §13: "5 Agents" / "5명" (dev-85: the UI language), no sub-line, no hint — rows still open the universe */}
          <div className="dh-big">
            <b>
              {/* dev-85: KO counts like "3명" (no gap); EN "3 Agents" */}
              <Count text={String(m.now.working)} />
              {getLang() === 'ko' ? '' : ' '}
              {/* dev-88 B7: the card lists every agent, so the number says what it counts ("0명 일하는 중 · 전체 4명") */}
              <small>{t('dh.nowWorkingOf', { n: m.now.working, total: m.now.total })}</small>
            </b>
          </div>
          <ul className="dh-rows" id="dh-now-list">
            {nowShown.map((r) => (
              <li key={r.id}>
                <button type="button" className="dh-row" onClick={() => openAgent(r.id)}>
                  <Tile tone={r.lead && r.tone === 'work' ? 'think' : r.tone} />
                  <b className="ez-ell">{r.name}</b>
                  <span className="dh-proj ez-ell">{r.project}</span>
                  <span className="dh-task ez-ell">{r.lead ? t('u.lead') : (r.task ?? '—')}</span>
                  <Ticks n={24} ratio={r.progress} height={14} radius={1} color={TONE_HEX[r.tone]} className="dh-mini" />
                  <span className="dh-word" style={{ color: r.tone === 'rest' || r.tone === 'done' ? undefined : TONE_HEX[r.tone] }}>
                    {chipWord(chipOf(agents[r.id]!.status, { lead: r.lead }))}
                  </span>
                </button>
              </li>
            ))}
            {/* §45: 3+ sleeping agents fold into one line */}
            {sleepFold.folded > 0 && (
              <li>
                <button type="button" className="dh-row dh-fold" aria-expanded={false} aria-controls="dh-now-list" onClick={() => setSleepOpen(true)}>
                  <Tile tone="rest" />
                  <b className="ez-ell">{t('dh.sleepFold', { word: chipWord('sleeping'), n: sleepFold.folded })}</b>
                </button>
              </li>
            )}
          </ul>
          <MoreRow rest={nowSlice.rest} open={nowOpen} onToggle={() => setNowOpen(!nowOpen)} controls="dh-now-list" />
          {sleepOpen && sleepCount >= SLEEP_FOLD && <MoreRow rest={0} open onToggle={() => setSleepOpen(false)} controls="dh-now-list" label={t('dh.sleepLess', { word: chipWord('sleeping') })} />}
        </section>

        <section className="dh-card dh-wait" data-scroll aria-labelledby="dh-wait" style={{ '--c': 1 } as CSSProperties}>
          <header>
            <h2 id="dh-wait">{t('dov.needsTitle')}</h2>
            {/* brief-30 §14: English title, bare count; screen readers get the sentence */}
            <span className="dh-aside" aria-label={t('u.waitAria', { n: waitingN })}>
              {waitingN}
            </span>
            <CardMin title={t('dov.needsTitle')} />
          </header>
          {waitingN === 0 && <p className="dh-empty">{t('u.nothing')}</p>}
          <div id="dh-wait-list" className="dh-wait-list">
            {waitSlice.shown}
          </div>
          <MoreRow rest={waitSlice.rest} open={waitOpen} onToggle={() => setWaitOpen(!waitOpen)} controls="dh-wait-list" />
          {/* dev-85: questions older than OLD_WAIT_DAYS days wait folded here (still counted above) */}
          {waitSplit.old.length > 0 && (
            <div className="dh-old">
              <button type="button" className="link-btn dh-old-btn" aria-expanded={oldOpen} aria-controls="dh-wait-old" onClick={() => setOldOpen(!oldOpen)}>
                {oldOpen ? t('dh.oldLess') : t('dh.oldN', { n: waitSplit.old.length, d: OLD_WAIT_DAYS })}
              </button>
              {oldOpen && (
                <div id="dh-wait-old" className="dh-wait-list">
                  {waitSplit.old.map((x) => x.node)}
                </div>
              )}
            </div>
          )}
          {m.waiting.did.length > 0 && (
            <div className="dh-answered">
              {/* brief-30 §16: "Today Did" — short action noun + detail ("수락 · pnpm add dayjs") */}
              <div className="dh-k dh-wm">{t('dh.todayDid')}</div>
              {m.waiting.did.map((x) => (
                <div key={`${x.kind}${x.ts}${x.text}`} className="dh-line">
                  <span className="mono">{hm(x.ts)}</span>
                  <span className="ez-grow ez-ell">
                    <b className="dh-did">{t(DID[x.kind])}</b>
                    {'\u00a0· '}
                    {x.text}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        </ResizeRow>

        <ResizeRow storageKey="dash.mid" minKey="dash.min.mid" mins={[260, 260, 260]} defaults={[1, 1, 1]} className="dh-rrow-mid">
        <section className="dh-card dh-cost" data-scroll aria-labelledby="dh-cost" style={{ '--c': 2 } as CSSProperties}>
          <header>
            <h2 id="dh-cost">{t('dh.cost')}</h2>
            <CardMin title={t('dh.cost')} />
          </header>
          {/* brief-30 §34-1: no budget sentence / bar; money from API-key agents only; none connected = empty state */}
          {m.cost.apiKeys === 0 ? (
            <div className="dh-noapi">
              <LucideIcon name="key-round" size={22} />
              <p>{t('dh.noApi')}</p>
              {!REMOTE && (
                <button type="button" className="btn" onClick={() => s().setView('connections')}>
                  {t('dh.connectApi')}
                </button>
              )}
            </div>
          ) : (
            <div className="dh-big">
              <b>{m.cost.today !== undefined ? <Count text={formatUsd(m.cost.today)} /> : t('common.na')}</b>
              <span>{t('dh.apiKeys', { n: m.cost.apiKeys })}</span>
            </div>
          )}
          {m.cost.apiKeys > 0 && (
            <>
              <BarRows rows={m.cost.agents.map((x) => ({ name: x.name, v: x.usd }))} fmt={formatUsd} rest={m.cost.rest} />
              <Foot
                items={[
                  [t('dh.fYesterday'), m.cost.yesterday !== undefined ? formatUsd(m.cost.yesterday) : undefined],
                  [t('dh.fWeek'), m.cost.week !== undefined ? formatUsd(m.cost.week) : undefined],
                  [t('dh.fMonth'), m.cost.month !== undefined ? formatUsd(m.cost.month) : undefined],
                ]}
              />
            </>
          )}
        </section>

        <section className="dh-card dh-done" data-scroll aria-labelledby="dh-done" style={{ '--c': 3 } as CSSProperties}>
          <header>
            <h2 id="dh-done">{m.done.kind === 'commits' ? t('dh.commitsToday') : t('dh.done')}</h2>
            <button
              type="button"
              className="link-btn dh-aside"
              onClick={() => {
                // Activity, filtered to finished events
                const st = s();
                st.setLogGroup('done');
                st.setOfficeMode('log');
                const id = st.officeId ?? offices[0]?.id;
                if (id) st.enterOffice(id);
              }}
            >
              {t('dh.all')} ›
            </button>
            <CardMin title={m.done.kind === 'commits' ? t('dh.commitsToday') : t('dh.done')} />
          </header>
          <div className="dh-big">
            <b>
              {/* qa-19 C2: no half-known label ("2 tasks" → "7 done") while git's counts load — a dash, then the count-up */}
              {countsReady ? (
                <Count text={t(m.done.kind === 'commits' ? 'dh.commitsN' : m.done.kind === 'mixed' ? 'dh.doneN' : 'dh.tasks', { n: m.done.today })} />
              ) : (
                <span className="dh-pending" aria-busy="true">
                  —
                </span>
              )}
            </b>
            {/* no comparison when yesterday can't be known — never a guessed number; dev-85: said in words, not an arrow */}
            {countsReady && m.done.yesterday !== undefined && m.done.today !== m.done.yesterday && (
              <span className={`dh-vs ${m.done.today > m.done.yesterday ? 'good' : ''}`}>
                {t(`${m.done.kind === 'tasks' ? 'dh.dTask' : 'dh.dItem'}${m.done.today > m.done.yesterday ? 'Up' : 'Down'}` as 'dh.dTaskUp', { n: Math.abs(m.done.today - m.done.yesterday) })}
              </span>
            )}
          </div>
          <div id="dh-done-list" className="dh-done-list">
          {doneSlice.shown.map((x) => (
            <div key={x.ts + x.title} className="dh-line">
              <span className="mono">{hm(x.ts)}</span>
              <span className="dh-ico" aria-label={x.kind === 'task' ? t('dh.kindTask') : t('dh.kindCommit')} style={{ color: x.kind === 'task' ? TONE_HEX.work : '#9aa1b4' }}>
                <LucideIcon name={x.kind === 'task' ? 'check' : 'git-commit'} size={14} />
              </span>
              <span className="ez-grow ez-ell">{x.title}</span>
              {x.who && <span className="dh-proj">{x.who}</span>}
            </div>
          ))}
          </div>
          <MoreRow rest={doneSlice.rest} open={doneOpen} onToggle={() => setDoneOpen(!doneOpen)} controls="dh-done-list" />
          {m.done.days && <WeekBars days={m.done.days} />}
          <Foot
            items={[
              [t('dh.fYesterday'), m.done.yesterday !== undefined ? String(m.done.yesterday) : undefined],
              [t('dh.fWeek'), m.done.week !== undefined ? String(m.done.week) : undefined],
              [t('dh.fAvg'), m.done.avg !== undefined ? (Math.round(m.done.avg * 10) / 10).toLocaleString(locale()) : undefined],
            ]}
          />
        </section>

        <section className="dh-card dh-tokens" data-scroll aria-labelledby="dh-tokens" style={{ '--c': 4 } as CSSProperties}>
          <header>
            <h2 id="dh-tokens">
              <abbr className="dh-tip" title={t('dh.tokensTip')}>
                {t('dh.token')}
              </abbr>
            </h2>
            <span className="dh-aside">{t('dh.io', { i: compact(m.tokens.input), o: compact(m.tokens.output) })}</span>
            <CardMin title={t('dh.token')} />
          </header>
          <div className="dh-big">
            <b>
              <Count text={compact(m.tokens.today)} />
            </b>
            {tokPct !== undefined && tokPct !== 0 && <Delta up={tokPct > 0} mood={tokPct > 0 ? 'bad' : 'neutral'} value={`${Math.abs(tokPct)}%`} text={t(tokPct > 0 ? 'dh.dTokUp' : 'dh.dTokDown', { pct: Math.abs(tokPct) })} />}
          </div>
          <div className="dh-hours" role="img" aria-label={t('dh.byHour')}>
            {m.tokens.hours.map((v, h) => {
              const max = Math.max(1, ...m.tokens.hours);
              // app-6: height as a scale; the current hour grows with every event and a height transition re-laid out the page
              return <i key={h} className={h === m.tokens.hour ? 'now' : ''} style={{ '--v': Math.max(2, (v / max) * 72) / 72 } as CSSProperties} />;
            })}
          </div>
          <div className="dh-axis mono" aria-hidden>
            {[0, 6, 12, 18, 24].map((h) => (
              <span key={h}>{h}</span>
            ))}
          </div>
          <BarRows rows={m.tokens.tools.map((x) => ({ name: x.name, v: x.n }))} fmt={compact} rest={0} />
          <Foot
            items={[
              [t('dh.fYesterday'), m.tokens.yesterday !== undefined ? compact(m.tokens.yesterday) : undefined],
              [t('dh.fWeek'), m.tokens.week !== undefined ? compact(m.tokens.week) : undefined],
              m.tokens.cache !== undefined ? [t('dh.fCache'), `${Math.round(m.tokens.cache * 100)}%`] : [t('dh.fMonth'), m.tokens.month !== undefined ? compact(m.tokens.month) : undefined],
            ]}
          />
        </section>

        </ResizeRow>

        <section className="dh-card dh-projects" aria-labelledby="dh-projects" style={{ '--c': 5 } as CSSProperties}>
          <header>
            <h2 id="dh-projects">{t('dh.projects')}</h2>
            <span className="dh-aside">{t('hx.projects', { n: m.projects.length })}</span>
          </header>
          <ul className="dh-proj-rows">
            {m.projects.map((p) => (
              <li key={p.id} className="dh-project">
                <button type="button" className="dh-project-main" onClick={() => s().enterOffice(p.id)}>
                  <b className="ez-ell">{p.name}</b>
                  <span className="dh-proj ez-ell">{[p.goal, t('u.gAgents', { n: p.total })].filter(Boolean).join('\u00a0· ')}</span>
                </button>
                <span className="dh-pct">{p.stopped ? t('goal.stopped') : p.progress !== undefined ? <Count text={`${Math.round(p.progress * 100)}%`} /> : '—'}</span>
                <Ticks n={60} ratio={p.progress} height={22} />
                {!REMOTE && (
                  <button type="button" className="link-btn dh-tasks-link" onClick={() => s().openTask(p.id)}>
                    {t('dh.viewTasks')} ›
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
