import { useMemo, useState } from 'react';
import type { AgentSource } from '@oma/shared';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { cssColor, STATUS_COLORS } from '../office/palette.ts';
import { clock } from '../time.ts';
import { useNow } from '../hooks.ts';
import { compact, presentSources, WORKING_KINDS } from './dashboardModel.ts';
import { formatUsd, teamTotals } from '../control.ts';
import { officeOf } from '../offices.ts';
import { costTip, useSystem } from '../components/Usage.tsx';
import { attentionItems, harnessAttentionItems, matchesQuery } from './dashModel.ts';
import { AttentionStrip } from './dashboard/AttentionStrip.tsx';
import { AgentTable } from './dashboard/AgentTable.tsx';
import { Swimlanes } from './dashboard/Swimlanes.tsx';
import { detailText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';

export const SEARCH_ID = 'dash-search';

function Kpi({ label, value, sub, tone, title }: { label: string; value: string; sub?: string; tone?: 'warn' | 'err'; title?: string }) {
  return (
    <div className={`kpi2 ${tone ?? ''}`} title={title}>
      <div className="kpi2-label">{label}</div>
      <div className="kpi2-value">{value}</div>
      {sub && <div className="kpi2-sub">{sub}</div>}
    </div>
  );
}

export function Dashboard() {
  const agentsById = useStore((s) => s.agents);
  const events = useStore((s) => s.events);
  const connected = useStore((s) => s.connected);
  const loaded = useStore((s) => s.loaded);
  const setView = useStore((s) => s.setView);
  const select = useStore((s) => s.select);
  const enterOffice = useStore((s) => s.enterOffice);
  const openTask = useStore((s) => s.openTask);
  const tasks = useStore((s) => s.tasks);
  const runtimes = useStore((s) => s.runtimes);
  const conflicts = useStore((s) => s.conflicts);
  const now = useNow(5000);
  const sys = useSystem();
  const [query, setQuery] = useState('');
  const [officeFilter, setOfficeFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState<AgentSource | ''>('');
  const [logAgent, setLogAgent] = useState('');

  const all = useMemo(() => Object.values(agentsById), [agentsById]);
  const offices = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of all) m.set(officeOf(a).id, officeOf(a).name);
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [all]);
  const sources = useMemo(() => presentSources(all), [all]);
  // 오피스·출처 필터는 KPI와 표에, 검색은 표에만
  const scoped = useMemo(
    () => all.filter((a) => (!officeFilter || officeOf(a).id === officeFilter) && (!sourceFilter || a.source === sourceFilter)),
    [all, officeFilter, sourceFilter],
  );
  const rows = useMemo(() => scoped.filter((a) => matchesQuery(a, query)), [scoped, query]);
  const attention = useMemo(() => attentionItems(scoped), [scoped]);
  const harnessAttention = useMemo(() => {
    const names = new Map(offices);
    // 출처 필터는 에이전트에만 — 하네스 알림은 오피스 필터만 따른다
    return harnessAttentionItems(tasks, runtimes, (id) => names.get(id) ?? id, officeFilter ? new Set([officeFilter]) : undefined, conflicts);
  }, [tasks, runtimes, offices, officeFilter, conflicts]);
  const scopedById = useMemo(() => Object.fromEntries(scoped.map((a) => [a.id, a])), [scoped]);

  const live = scoped.filter((a) => a.status !== 'offline');
  const working = live.filter((a) => WORKING_KINDS.has(a.status)).length;
  const tokensIn = scoped.reduce((s, a) => s + a.tokens.in, 0);
  const tokensOut = scoped.reduce((s, a) => s + a.tokens.out, 0);
  const priced = scoped.filter((a) => a.usage?.costUsd !== undefined);
  const costs = teamTotals(scoped, now);
  const top = [...priced].sort((a, b) => b.usage!.costUsd! - a.usage!.costUsd!)[0];
  const waiting = attention.filter((i) => i.kind === 'waiting').length;
  const errors = attention.filter((i) => i.kind === 'error').length;
  const ctxRisk = attention.filter((i) => i.kind === 'context').length;
  const memUsed = sys ? (sys.usedMemMb ?? sys.totalMemMb - sys.freeMemMb) / sys.totalMemMb : undefined;

  const log = useMemo(() => {
    const list = events.filter((e) => scopedById[e.agentId] && (!logAgent || e.agentId === logAgent));
    return list.slice().reverse();
  }, [events, scopedById, logAgent]);

  const openInOffice = (id: string) => {
    const a = agentsById[id];
    if (a) enterOffice(officeOf(a).id);
    else setView('office');
    select(id);
  };
  const clearFilters = () => {
    setQuery('');
    setOfficeFilter('');
    setSourceFilter('');
  };
  const scopeName = officeFilter ? offices.find(([id]) => id === officeFilter)?.[1] : undefined;

  return (
    <section className="view view-scroll dash">
      <BackBar title={t('tab.dashboard')}>
        <span className="muted small">
          {t('dash.keysShortcut')} <kbd>/</kbd> {t('dash.keysSearch')}, <kbd>?</kbd> {t('dash.keysHelp')}
        </span>
      </BackBar>

      {!connected && (
        <div className="banner err" role="alert">
          {tRich('dash.disconnected')}
          {loaded && ` ${t('dash.staleValues')}`}
        </div>
      )}

      {!loaded ? (
        <div className="dash-loading" aria-busy="true">
          {t('dash.loading')}
        </div>
      ) : all.length === 0 ? (
        <div className="dash-empty">
          <h2>{t('dash.emptyTitle')}</h2>
          <p>{t('dash.emptyBody')}</p>
          <button className="btn" onClick={() => setView('connections')}>
            {t('dash.openConnections')}
          </button>
        </div>
      ) : (
        <>
          <AttentionStrip items={attention} harness={harnessAttention} now={now} onOpen={openInOffice} onOpenTask={openTask} />

          <div className="kpis2">
            <Kpi label={scopeName ? t('dash.kpiAgentsIn', { name: scopeName }) : t('dash.kpiAgents')} value={t('topbar.working', { n: working })} sub={t('dash.kpiAlive', { live: live.length, all: scoped.length })} />
            <Kpi
              label={t('cp.attention')}
              value={String(attention.length + harnessAttention.length)}
              sub={`${t('dash.kpiAttention', { waiting, errors, ctx: ctxRisk })}${harnessAttention.length ? `, ${t('dash.kpiHarness', { n: harnessAttention.length })}` : ''}`}
              {...(waiting + errors + harnessAttention.length > 0 ? { tone: 'warn' as const } : {})}
            />
            <Kpi label={t('team.tokens')} value={compact(tokensIn + tokensOut)} sub={t('dash.kpiInOut', { in: compact(tokensIn), out: compact(tokensOut) })} title={t('dash.kpiTokensTip')} />
            <Kpi
              label={t('dash.kpiCost')}
              value={priced.length > 0 ? formatUsd(costs.costToday) : '—'}
              sub={priced.length > 0 ? t('dash.kpiCostSub', { week: formatUsd(costs.costWeek), total: formatUsd(costs.costUsd) }) : t('dash.kpiNoPriced')}
              title={`${costTip()}${top ? ` ${t('dash.kpiTop', { name: top.name, usd: formatUsd(top.usage!.costUsd) })}.` : ''} ${t('dash.kpiWeek')}`}
            />
            <Kpi
              label={t('dash.kpiProcs')}
              value={sys ? `CPU ${sys.aiProcs.cpu.toFixed(0)}%` : '—'}
              sub={sys ? t('dash.kpiMem', { gb: (sys.aiProcs.rssMb / 1024).toFixed(1), pct: Math.round((memUsed ?? 0) * 100) }) : t('cp.measuring')}
              title={t('cp.aiCpuTip')}
            />
          </div>

          <div className="dash-cols">
            <section className="card dash-agents" aria-label={t('dash.kpiAgents')}>
              <div className="toolbar">
                <h2>{t('dash.kpiAgents')}</h2>
                <input
                  id={SEARCH_ID}
                  className="input search"
                  type="search"
                  placeholder={t('dash.searchPh')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label={t('dash.searchLabel')}
                />
                <select className="select" value={officeFilter} onChange={(e) => setOfficeFilter(e.target.value)} aria-label={t('tab.office')}>
                  <option value="">{t('dash.allOffices')}</option>
                  {offices.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                {sources.length > 1 && (
                  <select className="select" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value as AgentSource | '')} aria-label={t('side.source')}>
                    <option value="">{t('dash.allSources')}</option>
                    {sources.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {rows.length === 0 ? (
                <div className="dash-none">
                  {t('dash.noMatch')}{' '}
                  <button className="link-btn" onClick={clearFilters}>
                    {t('dash.clearFilters')}
                  </button>
                </div>
              ) : (
                <AgentTable agents={rows} now={now} onOpen={openInOffice} />
              )}
            </section>

            <section className="card dash-activity" aria-label={t('dash.activity')}>
              <div className="toolbar">
                <h2>{t('dash.activity30')}</h2>
              </div>
              <Swimlanes agents={scopedById} events={events} now={now} onOpen={openInOffice} />
              <details className="evlog">
                <summary>
                  {t('dash.eventLog')} <span className="muted">{t('dash.eventLogSub', { n: log.length })}</span>
                </summary>
                <select className="select" value={logAgent} onChange={(e) => setLogAgent(e.target.value)} aria-label={t('dash.logAgent')}>
                  <option value="">{t('dash.allAgents')}</option>
                  {live.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <ol className="timeline">
                  {log.map((e, i) => (
                    <li key={`${e.ts}-${e.agentId}-${i}`}>
                      <span className="tl-time">{clock(e.ts)}</span>
                      <span className="tl-name" title={e.agentId}>
                        {agentsById[e.agentId]?.name ?? e.agentId}
                      </span>
                      <span className="tl-kind">
                        <span className="dot" style={{ background: cssColor(STATUS_COLORS[e.kind]) }} />
                        {e.kind}
                      </span>
                      <span className="ellipsis" title={detailText(e.detail)}>
                        {detailText(e.detail) ?? ''}
                      </span>
                    </li>
                  ))}
                  {log.length === 0 && <li className="muted">{t('dash.noEvents')}</li>}
                </ol>
              </details>
            </section>
          </div>
        </>
      )}
    </section>
  );
}
