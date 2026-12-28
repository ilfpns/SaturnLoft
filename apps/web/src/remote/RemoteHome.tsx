import { useMemo, type CSSProperties } from 'react';
import type { AgentState, HarnessBudget } from '@oma/shared';
import { useStore } from '../store.ts';
import { attentionItems, type AttentionItem } from '../views/dashModel.ts';
import { WORKING_KINDS } from '../views/dashboardModel.ts';
import { StarIcon } from '../components/StarIcon.tsx';
import { Label, StatusPill } from '../components/ui.tsx';
import { useNow } from '../hooks.ts';
import { officeLabel, t } from '../i18n/index.ts';
import { durationKo } from '../time.ts';
import { ago } from './PhoneAccess.tsx';

/**
 * Phone home (remote mode, brief-21 ④ view-only): what needs you first —
 * waiting (amber, the question in mono) → approvals waiting → stuck (red) → who is working → today's cost.
 * No answer buttons in slice 1: one muted "answer on your laptop" line instead. A card opens the read-only agent sheet.
 */

export interface HomeModel {
  waiting: AttentionItem[];
  errors: AttentionItem[];
  working: AgentState[];
  /** office id → approvals waiting */
  approvals: { officeId: string; n: number }[];
  costUsd: number;
  budget?: { todayUsd: number; limitUsd: number };
}

export function homeModel(agents: Record<string, AgentState>, runtimes: Record<string, { gatesPending?: number; budget?: HarnessBudget }>): HomeModel {
  const list = Object.values(agents);
  const items = attentionItems(list);
  const budgets = Object.values(runtimes)
    .map((r) => r.budget)
    .filter((b): b is HarnessBudget & { limitUsd: number } => !!b && b.limitUsd !== null);
  return {
    waiting: items.filter((i) => i.kind === 'waiting'),
    errors: items.filter((i) => i.kind === 'error'),
    working: list.filter((a) => WORKING_KINDS.has(a.status)).sort((a, b) => a.name.localeCompare(b.name)),
    approvals: Object.entries(runtimes)
      .filter(([, r]) => (r.gatesPending ?? 0) > 0)
      .map(([officeId, r]) => ({ officeId, n: r.gatesPending! })),
    costUsd: list.reduce((n, a) => n + (a.usage?.costUsd ?? 0), 0),
    ...(budgets.length ? { budget: { todayUsd: budgets.reduce((n, b) => n + b.todayUsd, 0), limitUsd: budgets.reduce((n, b) => n + b.limitUsd, 0) } } : {}),
  };
}

const usd = (n: number) => `$${n.toFixed(2)}`;

function open(a: AgentState) {
  const s = useStore.getState();
  if (a.office) s.enterOffice(a.office.id);
  s.select(a.id);
}

export function RemoteHome() {
  const agents = useStore((s) => s.agents);
  const runtimes = useStore((s) => s.runtimes);
  const now = useNow(10_000);
  const m = useMemo(() => homeModel(agents, runtimes), [agents, runtimes]);
  const needs = m.waiting.length + m.approvals.length + m.errors.length;
  const ratio = m.budget ? m.budget.todayUsd / m.budget.limitUsd : undefined;

  return (
    <section className="view view-scroll rm-home">
      <div className="rm-col rm-col-needs">
        <Label>{t('rm.needsYou', { n: needs })}</Label>
        {needs === 0 && <p className="ez-dim rm-empty">{t('rm.nothing')}</p>}
        {m.waiting.map((it) => (
          <button key={it.agent.id} type="button" className="rm-card rm-wait" onClick={() => open(it.agent)}>
            <span className="rm-card-head">
              <StarIcon agent={it.agent} size={20} />
              <span className="rm-card-name">
                <b className="ez-ell">{it.agent.name}</b>
                <span className="ez-dim ez-ell">
                  {officeLabel(it.office)}
                  {it.since !== undefined && ` · ${ago(now - it.since)}`}
                </span>
              </span>
              <StatusPill tone="wait">{t('att.waiting')}</StatusPill>
            </span>
            <span className="mono rm-question">{it.text}</span>
            <span className="ez-dim rm-later">{t('rm.answerOnLaptop')}</span>
          </button>
        ))}
        {m.approvals.map((ap) => (
          <button key={ap.officeId} type="button" className="rm-card rm-wait" onClick={() => useStore.getState().enterOffice(ap.officeId)}>
            <span className="rm-card-head">
              <span className="rm-card-name">
                <b className="ez-ell">{t('shell.approvals', { n: ap.n })}</b>
                <span className="ez-dim ez-ell">{officeLabel({ id: ap.officeId, name: ap.officeId.split('/').pop() ?? ap.officeId })}</span>
              </span>
              <StatusPill tone="wait">{t('att.waiting')}</StatusPill>
            </span>
            <span className="ez-dim rm-later">{t('rm.answerOnLaptop')}</span>
          </button>
        ))}
        {m.errors.map((it) => (
          <button key={it.agent.id} type="button" className="rm-card rm-err" onClick={() => open(it.agent)}>
            <span className="rm-card-head">
              <StarIcon agent={it.agent} size={20} />
              <span className="rm-card-name">
                <b className="ez-ell">{it.agent.name}</b>
                <span className="ez-dim ez-ell">
                  {officeLabel(it.office)}
                  {it.since !== undefined && ` · ${t('time.ago', { d: durationKo(now - it.since) })}`}
                </span>
              </span>
              <StatusPill tone="err">{t('rm.stuck')}</StatusPill>
            </span>
            <span className="mono rm-question">{it.text}</span>
          </button>
        ))}
      </div>
      <div className="rm-col rm-col-rest">
        <Label>{t('rm.working', { n: m.working.length })}</Label>
        {m.working.length === 0 ? (
          <p className="ez-dim rm-empty">{t('rm.noneWorking')}</p>
        ) : (
          <div className="card rm-working">
            {m.working.map((a) => (
              <button key={a.id} type="button" className="rm-chip" onClick={() => open(a)}>
                <StarIcon agent={a} size={18} />
                <span className="ez-ell">{a.name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="card rm-cost">
          <div className="ez-row">
            <span className="ez-grow ez-dim">{t('rm.costToday')}</span>
            <b className="mono">{m.budget ? `${usd(m.budget.todayUsd)} / ${usd(m.budget.limitUsd)}` : usd(m.costUsd)}</b>
          </div>
          {ratio !== undefined && (
            <div className="rm-bar" role="img" aria-label={`${Math.round(ratio * 100)}%`}>
              <span className={ratio >= 1 ? 'over' : ratio >= 0.8 ? 'warn' : ''} style={{ '--w': `${Math.min(100, ratio * 100)}%` } as CSSProperties} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
