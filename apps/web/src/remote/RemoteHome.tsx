import { useMemo, useState, type CSSProperties } from 'react';
import type { AgentState, HarnessBudget, Task } from '@oma/shared';
import { useStore } from '../store.ts';
import { needsHuman, waitingFor, type InboxCountLike } from '../offices.ts';
import { attentionItems, type AttentionItem } from '../views/dashModel.ts';
import { WORKING_KINDS } from '../views/dashboardModel.ts';
import { moneyUsage, officeHasApi, paysPerToken } from '../control.ts';
import { StarIcon } from '../components/StarIcon.tsx';
import { Label } from '../components/ui.tsx';
import { Icon } from '../components/shell/icons.tsx';
import { STATUS_LABELS } from '../office/palette.ts';
import { useDisconnected, useNow } from '../hooks.ts';
import { detailText, msgText, officeLabel, t } from '../i18n/index.ts';
import { ago } from './PhoneAccess.tsx';
import { AddHomeHint, AddHomeNote, AV_CROP, AV_CROP_SM, UnreachableCard, useAddHomeOnce } from './RemoteChrome.tsx';
import { breakable } from '../components/breakable.tsx';

/**
 * Phone home (remote mode, brief-21 ④ → brief-22 ③): what needs you first —
 * waiting (amber, the question in mono) → approvals waiting → stuck (red) → who is working (a list) → today's cost.
 * No answer buttons in slice 1: the "view only, answer on your laptop" note shows once at the top, not per card.
 * A card opens the read-only agent sheet. While the laptop is unreachable the card ⑥ sits on top and the rest greys out.
 */

export interface HomeModel {
  waiting: AttentionItem[];
  /** the "Waiting Agents" title count — the laptop rail/popover/dashboard number (waiting agents + pending approvals; stuck agents not counted, qa-20 N2) */
  waitingN: number;
  errors: AttentionItem[];
  working: AgentState[];
  /** harness tasks that need a person (qa-27 B1) */
  humans: Task[];
  /** office id → approvals waiting; name = the project name (from its agents), never the raw office id (qa-19 C7) */
  approvals: { officeId: string; name: string; n: number }[];
  /**
   * dev-92: failed tasks behind a project's inbox count (the phone may read tasks): each one with its reason, so the
   * phone says what failed instead of "1 more to check". Newest first, at most as many as the count left over
   */
  failed: Task[];
  /** qa-28 M2: what a project's inbox holds beyond the approvals, needs-a-human and failed rows (escalated goals…) — one row each */
  more: { officeId: string; name: string; n: number }[];
  costUsd: number;
  /** any API-key agent — the only dollars (dev3-39); none = no Cost card */
  api: boolean;
  budget?: { todayUsd: number; limitUsd: number };
}

export function homeModel(
  agents: Record<string, AgentState>,
  runtimes: Record<string, { gatesPending?: number; budget?: HarnessBudget }>,
  tasks: readonly Task[] = [],
  inbox: Readonly<Record<string, InboxCountLike>> = {},
): HomeModel {
  const list = Object.values(agents);
  const items = attentionItems(list);
  const w = waitingFor(agents, runtimes, undefined, tasks, inbox);
  const asked = new Set(w.questions.map((a) => a.id));
  const name = (officeId: string) => list.find((a) => a.office?.id === officeId)?.office?.name ?? officeId;
  const humans = needsHuman(tasks);
  const approvals = Object.entries(runtimes)
    .filter(([, r]) => (r.gatesPending ?? 0) > 0)
    .map(([officeId, r]) => ({ officeId, name: name(officeId), n: r.gatesPending! }));
  // the inbox count beyond approvals and needs-a-human rows, per project
  const rest = w.inbox.map(({ officeId, n }) => ({
    officeId,
    name: name(officeId),
    n: n - (approvals.find((a) => a.officeId === officeId)?.n ?? 0) - humans.filter((x) => x.office === officeId).length,
  }));
  // dev-92: name the failed tasks in that rest (newest first), the count keeps only what is left
  const failed = rest.flatMap((x) =>
    x.n > 0
      ? tasks
          .filter((t) => t.office === x.officeId && t.status === 'failed' && t.attention !== 'needs-human')
          .sort((a, b) => (b.endedAt ?? b.createdAt ?? 0) - (a.endedAt ?? a.createdAt ?? 0))
          .slice(0, x.n)
      : [],
  );
  // budgets of projects with an API-key agent only (the budget counts API-key spend only, dev3-39)
  const budgets = Object.entries(runtimes)
    .filter(([officeId]) => officeHasApi(agents, officeId))
    .map(([, r]) => r.budget)
    .filter((b): b is HarnessBudget & { limitUsd: number } => !!b && b.limitUsd !== null);
  return {
    // a harness pane at a permission prompt is counted in its project's inbox, not as a waiting agent (same as the laptop)
    waiting: items.filter((i) => i.kind === 'waiting' && asked.has(i.agent.id)),
    waitingN: w.n,
    humans,
    errors: items.filter((i) => i.kind === 'error'),
    working: list.filter((a) => WORKING_KINDS.has(a.status)).sort((a, b) => a.name.localeCompare(b.name)),
    approvals,
    // the phone gets the inbox count, not its list: the part the approval / needs-a-human rows don't already show
    failed,
    more: rest.map((x) => ({ ...x, n: x.n - failed.filter((t) => t.office === x.officeId).length })).filter((x) => x.n > 0),
    // dollars only from API-key agents (qa-19 B8)
    costUsd: list.reduce((n, a) => n + (moneyUsage(a)?.costUsd ?? 0), 0),
    api: list.some(paysPerToken),
    ...(budgets.length ? { budget: { todayUsd: budgets.reduce((n, b) => n + b.todayUsd, 0), limitUsd: budgets.reduce((n, b) => n + b.limitUsd, 0) } } : {}),
  };
}

const usd = (n: number) => `$${n.toFixed(2)}`;

function open(a: AgentState) {
  const s = useStore.getState();
  if (a.office) s.enterOffice(a.office.id);
  s.select(a.id);
}

/** Status tag: glyph tile + word (never colour alone) */
function Tag({ tone, glyph, children }: { tone: 'wait' | 'err'; glyph: string; children: string }) {
  return (
    <span className={`rm-tag ${tone}`}>
      <i aria-hidden>{glyph}</i>
      {children}
    </span>
  );
}

export function RemoteHome() {
  const agents = useStore((s) => s.agents);
  const runtimes = useStore((s) => s.runtimes);
  const now = useNow(10_000);
  const stale = useDisconnected();
  const tasks = useStore((s) => s.tasks);
  // qa-27 U12: once after pairing, a note at the end of the list — not a sheet over the agents
  const [addHomeNote, setAddHomeNote] = useAddHomeOnce();
  const [sheet, setSheet] = useState(false);
  const inbox = useStore((s) => s.inbox);
  const m = useMemo(() => homeModel(agents, runtimes, tasks, inbox), [agents, runtimes, tasks, inbox]);
  const needs = m.waiting.length + m.approvals.length + m.humans.length + m.failed.length + m.more.length + m.errors.length;
  const projectName = (officeId: string) => Object.values(agents).find((a) => a.office?.id === officeId)?.office?.name ?? officeId;
  const ratio = m.budget ? m.budget.todayUsd / m.budget.limitUsd : undefined;
  const meta = (it: AttentionItem) => [it.since !== undefined ? ago(now - it.since) : undefined, officeLabel(it.office)].filter(Boolean).join(' · ');

  return (
    <section className={`view view-scroll rm-home ${stale ? 'stale' : ''}`}>
      {stale && (
        <div className="rm-home-alert">
          <UnreachableCard />
        </div>
      )}
      <div className="rm-col rm-col-needs">
        {stale ? (
          <Label>{t('rm.lastSeen')}</Label>
        ) : (
          <p className="rm-note">
            <span className="rm-note-i" aria-hidden>
              i
            </span>
            {t('rm.viewOnlyNote')}
          </p>
        )}
        <Label>{t('rm.needsYou', { n: m.waitingN })}</Label>
        {needs === 0 && <p className="rm-meta rm-empty">{t('rm.nothing')}</p>}
        {m.waiting.map((it) => (
          <button key={it.agent.id} type="button" className="rm-card rm-wait" onClick={() => open(it.agent)}>
            <span className="rm-card-head">
              <span className="rm-av wait">
                <StarIcon agent={it.agent} crop={AV_CROP} />
              </span>
              <span className="rm-grow">
                <span className="rm-name">{it.agent.name}</span>
                <span className="rm-meta rm-ell">{meta(it)}</span>
              </span>
              <Tag tone="wait" glyph="?">
                {t('status.waitingShort')}
              </Tag>
            </span>
            <span className="mono rm-question">{breakable(it.text)}</span>
          </button>
        ))}
        {m.approvals.map((ap) => (
          <button key={ap.officeId} type="button" className="rm-card rm-wait" onClick={() => useStore.getState().enterOffice(ap.officeId)}>
            <span className="rm-card-head">
              <span className="rm-av wait">
                <Icon name="graph" size={22} />
              </span>
              <span className="rm-grow">
                <span className="rm-name">{t('rm.approvalsName', { n: ap.n })}</span>
                <span className="rm-meta rm-ell">{officeLabel({ id: ap.officeId, name: ap.name })}</span>
              </span>
              <Tag tone="wait" glyph="?">
                {t('rm.approval')}
              </Tag>
            </span>
            {/* dev-92: the merge itself happens on the laptop (the phone can't see the diff) */}
            <span className="rm-meta">{t('rm.mergeHint')}</span>
          </button>
        ))}
        {/* qa-27 B1: a harness task that stopped for a person (view-only here: it opens the project) */}
        {/* qa-42 N2: it says why (the same plain reason the laptop shows) and where to act, like a failed card */}
        {m.humans.map((x) => (
          <button key={`${x.office}:${x.id}`} type="button" className="rm-card rm-err rm-human" onClick={() => x.office && useStore.getState().enterOffice(x.office)}>
            <span className="rm-card-head">
              <span className="rm-av err">
                <Icon name="graph" size={22} />
              </span>
              <span className="rm-grow">
                <span className="rm-name rm-ell">{x.title}</span>
                <span className="rm-meta rm-ell">{[x.endedAt !== undefined ? ago(now - x.endedAt) : undefined, officeLabel({ id: x.office!, name: projectName(x.office!) })].filter(Boolean).join(' · ')}</span>
              </span>
              <Tag tone="err" glyph="!">
                {t('ta.needsHuman')}
              </Tag>
            </span>
            {(x.reasonMsg || x.reason) && <span className="rm-question">{breakable(msgText(x.reasonMsg, x.reason))}</span>}
            <span className="rm-meta">{t('rm.failedHint')}</span>
          </button>
        ))}
        {/* dev-92: a failed task with its reason; retry or drop it happens on the laptop (view only here: it opens the project) */}
        {m.failed.map((x) => {
          const why = msgText(x.reasonMsg, x.reason);
          return (
            <button key={`${x.office}:${x.id}`} type="button" className="rm-card rm-err rm-failed" onClick={() => x.office && useStore.getState().enterOffice(x.office)}>
              <span className="rm-card-head">
                <span className="rm-av err">
                  <Icon name="graph" size={22} />
                </span>
                <span className="rm-grow">
                  <span className="rm-name rm-ell">{x.title}</span>
                  <span className="rm-meta rm-ell">{[x.endedAt !== undefined ? ago(now - x.endedAt) : undefined, officeLabel({ id: x.office!, name: projectName(x.office!) })].filter(Boolean).join(' · ')}</span>
                </span>
                <Tag tone="err" glyph="!">
                  {t('rm.failedTag')}
                </Tag>
              </span>
              {why && <span className="rm-question">{breakable(why)}</span>}
              <span className="rm-meta">{t('rm.failedHint')}</span>
            </button>
          );
        })}
        {/* qa-28 M2: the rest of a project's inbox (failed work, escalated goals…) — the phone has the count only */}
        {m.more.map((x) => (
          <button key={`more:${x.officeId}`} type="button" className="rm-card rm-err rm-more" onClick={() => useStore.getState().enterOffice(x.officeId)}>
            <span className="rm-card-head">
              <span className="rm-av err">
                <Icon name="graph" size={22} />
              </span>
              <span className="rm-grow">
                <span className="rm-name rm-ell">{t(m.approvals.some((a) => a.officeId === x.officeId) || m.humans.some((h) => h.office === x.officeId) || m.failed.some((f) => f.office === x.officeId) ? 'rm.inboxMore' : 'rm.inboxName', { n: x.n })}</span>
                <span className="rm-meta rm-ell">{officeLabel({ id: x.officeId, name: x.name })}</span>
              </span>
              <Tag tone="err" glyph="!">
                {t('rm.checkTag')}
              </Tag>
            </span>
          </button>
        ))}
        {m.errors.map((it) => (
          <button key={it.agent.id} type="button" className="rm-card rm-err" onClick={() => open(it.agent)}>
            <span className="rm-card-head">
              <span className="rm-av err">
                <StarIcon agent={it.agent} crop={AV_CROP} />
              </span>
              <span className="rm-grow">
                <span className="rm-name">{it.agent.name}</span>
                <span className="rm-meta rm-ell">{meta(it)}</span>
              </span>
              <Tag tone="err" glyph="!">
                {t('rm.stuck')}
              </Tag>
            </span>
            <span className="mono rm-question">{breakable(it.text)}</span>
          </button>
        ))}
      </div>
      <div className="rm-col rm-col-rest">
        {addHomeNote && !sheet && <AddHomeNote onShow={() => setSheet(true)} onClose={() => setAddHomeNote(false)} />}
        {sheet && <AddHomeHint onClose={() => (setSheet(false), setAddHomeNote(false))} />}
        <Label>{t('rm.working', { n: m.working.length })}</Label>
        {m.working.length === 0 ? (
          <p className="rm-meta rm-empty">{t('rm.noneWorking')}</p>
        ) : (
          <ul className="rm-list rm-working">
            {m.working.map((a) => (
              <li key={a.id}>
                <button type="button" className="rm-row rm-row-agent" onClick={() => open(a)}>
                  <span className="rm-av sm">
                    <StarIcon agent={a} crop={AV_CROP_SM} />
                  </span>
                  <span className="rm-name rm-grow">{a.name}</span>
                  <span className="rm-meta rm-now">{detailText(a.detail) ?? STATUS_LABELS[a.status]}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {m.api && (
          <div className="card rm-cost">
            <div className="rm-row-line">
              <span className="rm-grow rm-meta">{t('rm.costToday')}</span>
              <b className="mono rm-cost-n">{m.budget ? `${usd(m.budget.todayUsd)} / ${usd(m.budget.limitUsd)}` : usd(m.costUsd)}</b>
            </div>
            {ratio !== undefined && (
              <div className="rm-bar" role="img" aria-label={`${Math.round(ratio * 100)}%`}>
                <span className={ratio >= 1 ? 'over' : ratio >= 0.8 ? 'warn' : ''} style={{ '--w': `${Math.min(100, ratio * 100)}%` } as CSSProperties} />
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
