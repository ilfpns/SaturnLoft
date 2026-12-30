import { useMemo } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { formatUsd, officeHasApi } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';
import { goalPanel } from '../views/taskGoal.ts';
import { blockGoal, currentBatch } from '../views/blockModel.ts';
import { ResizablePanel } from '../components/ResizablePanel.tsx';
import { REMOTE } from '../remote/mode.ts';
import { Ticks } from '../views/dashboard/Ticks.tsx';
import { toneOf } from '../components/ui.tsx';
import { officeOf } from '../offices.ts';
import { LucideIcon, StatusTile } from './icons.tsx';
import { chipOf, chipWord } from './chips.ts';
import { tokensToday, TONE_HEX } from './model.ts';

/**
 * Main goal panel (brief-30 §25-4 / §28-3): what opens when you click the sun (Master) in the Project view.
 * Master + project · status, MAIN GOAL, the average progress, a 40-cell bar, then the work handed to the worker
 * agents (row → zoom into that planet) and "View tasks". Tokens, not dollars (subscription CLIs don't pay per
 * token); the harness API cost / limit shows only when an API-key agent works on the goal.
 */
export function MasterPanel({ agentId }: { agentId: string }) {
  const agents = useStore((s) => s.agents);
  const tasks = useStore((s) => s.tasks);
  const runtimes = useStore((s) => s.runtimes);
  const gatesAll = useStore((s) => s.gates);
  const select = useStore((s) => s.select);
  const master = agents[agentId];
  const officeId = master ? officeOf(master).id : undefined;
  const mine = useMemo(() => tasks.filter((x) => x.office === officeId), [tasks, officeId]);
  if (!master || !officeId) return null;
  const goal = goalPanel(mine, { gates: gatesAll[officeId], gatesPending: runtimes[officeId]?.gatesPending });
  const title = blockGoal(mine)?.title;
  // qa-26 M1: a lead-planned goal is its goalBatch (each task's own goal is its objective)
  const batch = currentBatch(mine.filter((x) => !x.reviewOf));
  const onGoal = batch ? batch.work : mine.filter((x) => !x.reviewOf && (!title || (x.goal ?? x.title) === title));
  const workers = [...new Set(onGoal.map((x) => x.assignee).filter((id): id is string => !!id && id !== agentId && !!agents[id]))];
  const now = Date.now();
  const tokens = workers.reduce((n, id) => n + tokensToday(agents[id]!, now), tokensToday(master, now));
  // the budget counts API-key spend only (dev3-39): its line shows only when this project has an API-key agent
  const api = officeHasApi(agents, officeId);
  const budget = runtimes[officeId]?.budget;
  const chip = chipOf(master.status, { lead: true });
  const rows = workers.map((id) => {
    const a = agents[id]!;
    const task = onGoal.filter((x) => x.assignee === id).sort((x, y) => Number(y.status === 'running') - Number(x.status === 'running'))[0];
    return { id, name: a.name, tone: toneOf(a.status), task: task?.title, word: chipWord(chipOf(a.status, { queued: !!task && task.status !== 'running' && task.status !== 'done' })) };
  });
  const pending = runtimes[officeId]?.gatesPending ?? 0;
  const pct = goal ? Math.round(goal.progress * 100) : undefined;

  return (
    <ResizablePanel kind="control" className="side ez-panel mp" label={t('mp.label')}>
      <header className="ez-head">
        <StatusTile tone="think" className="mp-tile" />
        <div className="ez-grow">
          <h2 className="ez-name">{t('u.lead')}</h2>
          <div className="ez-dim">
            {officeOf(master).name}
            {' · '}
            {chipWord(chip)}
          </div>
        </div>
        <button type="button" className="icon-btn u-x" onClick={() => select(null)} aria-label={t('rp.closePanel')} title={t('rp.closeEsc')}>
          <LucideIcon name="x" size={16} />
        </button>
      </header>
      <div className="mp-body">
        <div className="mp-k">{t('mp.mainGoal')}</div>
        <p className="mp-goal">{title ?? t('mp.noGoal')}</p>
        {goal && pct !== undefined && (
          <>
            <div className="mp-mid">
              <span className="mp-pct">{pct}%</span>
              <span className="ez-dim">{t('tgp.count', { done: goal.done, n: goal.total, running: goal.running })}</span>
            </div>
            <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('mp.mainGoal')}>
              <Ticks n={40} ratio={goal.progress} height={26} />
            </div>
          </>
        )}
        <p className="ez-dim mp-use">
          {t('mp.tokens', { n: compact(tokens) })}
          {api && budget && budget.limitUsd !== null && (
            <>
              {' · '}
              {t('mp.apiCost', { usd: formatUsd(budget.todayUsd), max: formatUsd(budget.limitUsd) })}
            </>
          )}
        </p>
        {(rows.length > 0 || pending > 0) && (
          <>
            <div className="mp-k mp-k2">{t('mp.handed')}</div>
            <ul className="mp-rows">
              {rows.map((r) => (
                <li key={r.id}>
                  <button type="button" className="mp-row" onClick={() => select(r.id)}>
                    <StatusTile tone={r.tone} />
                    <b className="ez-ell">{r.name}</b>
                    <span className="ez-ell ez-dim">{r.task ?? '—'}</span>
                    <span className="mp-word" style={{ color: r.tone === 'rest' || r.tone === 'done' ? undefined : TONE_HEX[r.tone] }}>
                      {r.word}
                    </span>
                  </button>
                </li>
              ))}
              {pending > 0 && (
                <li>
                  <button type="button" className="mp-row" onClick={() => useStore.getState().openTask(officeId, undefined, 'gates')}>
                    <StatusTile tone="wait" />
                    <b>merge</b>
                    <span className="ez-ell ez-dim">{t('u.gateWaiting', { n: pending })}</span>
                    <span className="mp-word" style={{ color: TONE_HEX.wait }}>
                      {chipWord('approval')}
                    </span>
                  </button>
                </li>
              )}
            </ul>
          </>
        )}
        {!REMOTE && (
          <button type="button" className="btn mp-tasks" onClick={() => useStore.getState().openTask(officeId)}>
            {t('dh.viewTasks')} ›
          </button>
        )}
      </div>
    </ResizablePanel>
  );
}
