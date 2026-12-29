import type { HarnessBudget } from '@oma/shared';
import { formatUsd } from '../control.ts';
import { t } from '../i18n/index.ts';
import type { GoalPanel } from './taskGoal.ts';
import { Ticks } from './dashboard/Ticks.tsx';

/**
 * Tasks page goal panel v2 (brief-27 §3-6): current goal · "the lead split it into N" · cost (today / max) top right ·
 * a big average-progress number with "done X of N · Y in progress" · a 40-cell monochrome bar.
 * Status colours stay on the stage cards below.
 */
export function TaskGoalPanel({ goal, lead, budget }: { goal: GoalPanel; lead?: string; budget?: HarnessBudget }) {
  const pct = Math.round(goal.progress * 100);
  return (
    <section className="tgp" aria-label={t('tgp.label')}>
      <header className="tgp-top">
        <div className="ez-grow">
          <div className="tgp-k">{t('tgp.current')}</div>
          <h2 className="tgp-title">{goal.title}</h2>
          <div className="tgp-sub">{t('tgp.split', { lead: lead ?? t('u.lead'), n: goal.total })}</div>
        </div>
        {budget && budget.limitUsd !== null && <div className="tgp-cost">{t('tgp.cost', { usd: formatUsd(budget.todayUsd), max: formatUsd(budget.limitUsd) })}</div>}
      </header>
      <div className="tgp-mid">
        <span className="tgp-pct">{pct}%</span>
        <span className="tgp-count">{t('tgp.count', { done: goal.done, n: goal.total, running: goal.running })}</span>
      </div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('tgp.label')}>
        <Ticks n={80} ratio={goal.progress} height={34} />
      </div>
    </section>
  );
}
