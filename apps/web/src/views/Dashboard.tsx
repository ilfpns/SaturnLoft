import { useEffect, useMemo, useState } from 'react';
import type { AgentSource } from '@oma/shared';
import { useStore } from '../store.ts';
import { cssColor, STATUS_COLORS } from '../office/palette.ts';
import { clock } from '../time.ts';
import { useNow } from '../hooks.ts';
import { compact, cpuCores, presentSources, WORKING_KINDS } from './dashboardModel.ts';
import { formatUsd, teamTotals } from '../control.ts';
import { officeOf } from '../offices.ts';
import { costTip, useSystem } from '../components/Usage.tsx';
import { attentionItems, dashFilterCounts, harnessAttentionItems, matchesDashFilter, matchesQuery } from './dashModel.ts';
import { AttentionStrip } from './dashboard/AttentionStrip.tsx';
import { DashHome } from './dashboard/DashHome.tsx';
import { EnteringProvider, useEntrance } from './dashboard/entrance.tsx';
import { AgentTable } from './dashboard/AgentTable.tsx';
import { Swimlanes } from './dashboard/Swimlanes.tsx';
import { detailText, t } from '../i18n/index.ts';
import { EmptyState } from '../components/EmptyState.tsx';
import { fetchGates } from '../api.ts';
import { Popover } from '../components/Menu.tsx';
import { Label, Seg } from '../components/ui.tsx';
import { DASH_EXTRA_COLUMNS, DASH_VIEW_KEY, DEFAULT_DASH_VIEW, isDashView, toggleColumn, usePref, type DashColumn, type DashView } from '../prefs.ts';
import type { DashFilter } from '../store.ts';
import { agentKind, CONN_KINDS, matchesKind, type ConnKind, type KindFilter } from '../connectors.ts';
import { kindName } from '../components/Kind.tsx';
import { REMOTE } from '../remote/mode.ts';

export const SEARCH_ID = 'dash-search';

function Kpi({ label, value, sub, tone, title, dim }: { label: string; value: string; sub?: string; tone?: 'warn' | 'err'; title?: string; dim?: boolean }) {
  return (
    <div className={`kpi2 ${tone ?? ''}`} title={title}>
      <div className="kpi2-label">{label}</div>
      <div className={`kpi2-value ${dim ? 'dim' : ''}`}>{value}</div>
      {sub && <div className="kpi2-sub">{sub}</div>}
    </div>
  );
}

const COLUMN_KEY = { model: 'dash.colModel', context: 'team.context', tokens: 'team.tokens', cost: 'team.costToday', repo: 'table.repo' } as const satisfies Record<DashColumn, string>;

/** "보기 설정" 팝오버: KPI·활동·추가 열 (기본 모두 꺼짐, localStorage) + 오피스·출처 필터 */
function ViewSettings({
  view,
  onChange,
  offices,
  officeFilter,
  setOfficeFilter,
  sources,
  sourceFilter,
  setSourceFilter,
  kinds,
  kindFilter,
  setKindFilter,
}: {
  view: DashView;
  onChange: (v: DashView) => void;
  offices: [string, string][];
  officeFilter: string;
  setOfficeFilter: (v: string) => void;
  sources: AgentSource[];
  sourceFilter: AgentSource | '';
  setSourceFilter: (v: AgentSource | '') => void;
  kinds: ConnKind[];
  kindFilter: KindFilter;
  setKindFilter: (v: KindFilter) => void;
}) {
  const filtered = !!officeFilter || !!sourceFilter || kindFilter !== 'all';
  return (
    <Popover label={<>{t('dash.viewSettings')}{filtered && <span className="pop-badge" aria-label={t('dash.filtered')} />}</>} panelLabel={t('dash.viewSettings')}>
      <div className="vs">
        <Label>{t('dash.vsShow')}</Label>
        <label className="check">
          <input type="checkbox" checked={view.kpis} onChange={(e) => onChange({ ...view, kpis: e.target.checked })} /> {t('dash.vsKpis')}
        </label>
        <label className="check">
          <input type="checkbox" checked={view.lanes} onChange={(e) => onChange({ ...view, lanes: e.target.checked })} /> {t('dash.vsLanes')}
        </label>
        <Label>{t('dash.vsColumns')}</Label>
        {DASH_EXTRA_COLUMNS.map((c) => (
          <label key={c} className="check">
            <input type="checkbox" checked={view.columns.includes(c)} onChange={() => onChange(toggleColumn(view, c))} /> {t(COLUMN_KEY[c])}
          </label>
        ))}
        <Label>{t('dash.vsFilter')}</Label>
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
        {kinds.length > 1 && (
          <select className="select" value={kindFilter} onChange={(e) => setKindFilter(e.target.value as KindFilter)} aria-label={t('kind.filter')}>
            <option value="all">
              {t('kind.filter')}: {t('kind.all')}
            </option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {kindName(k)}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="link-btn vs-reset" onClick={() => onChange(DEFAULT_DASH_VIEW)}>
          {t('dash.vsReset')}
        </button>
      </div>
    </Popover>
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
  const gates = useStore((s) => s.gates);
  const apply = useStore((s) => s.apply);
  const now = useNow(5000);
  const sys = useSystem();
  const [query, setQuery] = useState('');
  const [officeFilter, setOfficeFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState<AgentSource | ''>('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [logAgent, setLogAgent] = useState('');
  const [view, setViewPref] = usePref<DashView>(DASH_VIEW_KEY, DEFAULT_DASH_VIEW, isDashView);
  const filter = useStore((s) => s.dashFilter);
  // universe mode: ring gauges · needs-you rows · star-system cards (brief-25 addendum 2). Classic view keeps the KPI cards
  const classic = useStore((s) => s.classicView);

  const setFilter = useStore((s) => s.setDashFilter);

  const all = useMemo(() => Object.values(agentsById), [agentsById]);
  const offices = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of all) m.set(officeOf(a).id, officeOf(a).name);
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [all]);
  const sources = useMemo(() => presentSources(all), [all]);
  const kinds = useMemo(() => {
    const present = new Set(all.map((a) => agentKind(a)));
    return CONN_KINDS.filter((k) => present.has(k));
  }, [all]);
  // 오피스·출처 필터는 KPI와 표에, 검색은 표에만
  const scoped = useMemo(
    () => all.filter((a) => (!officeFilter || officeOf(a).id === officeFilter) && (!sourceFilter || a.source === sourceFilter) && matchesKind(kindFilter, agentKind(a))),
    [all, officeFilter, sourceFilter, kindFilter],
  );
  const searched = useMemo(() => scoped.filter((a) => matchesQuery(a, query)), [scoped, query]);
  const counts = useMemo(() => dashFilterCounts(searched), [searched]);
  const rows = useMemo(() => searched.filter((a) => matchesDashFilter(a, filter)), [searched, filter]);
  const attention = useMemo(() => attentionItems(scoped), [scoped]);
  const harnessAttention = useMemo(() => {
    const names = new Map(offices);
    // 출처 필터는 에이전트에만 — 하네스 알림은 오피스 필터만 따른다
    return harnessAttentionItems(tasks, runtimes, (id) => names.get(id) ?? id, officeFilter ? new Set([officeFilter]) : undefined, conflicts, gates);
  }, [tasks, runtimes, offices, officeFilter, conflicts, gates]);
  // "확인 필요" 승인 카드의 질문 문구용: 승인 대기 게이트가 있는 오피스의 게이트 목록 (이후는 WS 'gates'로 갱신)
  const pendingKey = Object.values(runtimes)
    .filter((r) => r.gatesPending)
    .map((r) => `${r.officeId}:${r.gatesPending}`)
    .join(',');
  useEffect(() => {
    if (!pendingKey) return;
    let alive = true;
    for (const part of pendingKey.split(',')) {
      const officeId = part.slice(0, part.lastIndexOf(':'));
      fetchGates(officeId)
        .then((r) => alive && apply({ type: 'gates', officeId, gates: r.gates }))
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [pendingKey, apply]);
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
    setKindFilter('all');
    setFilter('all');
  };
  // brief-30 §22: entrance each time the Dashboard is entered (this view mounts)
  const entrance = useEntrance();
  const scopeName = officeFilter ? offices.find(([id]) => id === officeFilter)?.[1] : undefined;

  // universe mode: dashboard v3, rebuilt from scratch (brief-27 §3-7). Classic view keeps the table dashboard below
  if (!classic)
    return (
      // tabIndex: the scroll area is reachable by keyboard even with its scrollbar hidden (brief-30 §21)
      <section className={`view view-scroll dash dash-v3 ${entrance.entering ? (entrance.reduced ? 'dh-in-rm' : 'dh-in') : ''}`} tabIndex={0} aria-label={t('tab.dashboard')}>
        {/* brief-30 §12: DASHBOARD in the logo style; screen readers hear the UI-language name */}
        <h1 className="view-title wm-title" aria-label={t('tab.dashboard')}>
          <span aria-hidden>{t('wm.dashboard')}</span>
        </h1>
        {!loaded ? (
          <div className="dash-loading" aria-busy="true">
            {t('dash.loading')}
          </div>
        ) : all.length === 0 ? (
          connected && <EmptyState />
        ) : (
          <EnteringProvider value={entrance.entering && !entrance.reduced}>
            <DashHome />
          </EnteringProvider>
        )}
      </section>
    );
  return (
    <section className="view view-scroll dash">
      <header className="dash-head">
        <h1 className="view-title">{t('tab.dashboard')}</h1>
        {loaded && all.length > 0 && <span className="dash-sum">{t('dash.summary', { n: live.length, working, tokens: compact(tokensIn + tokensOut) })}</span>}
        <span className="dash-head-gap" />
        <input
          id={SEARCH_ID}
          className="input search dash-search"
          type="search"
          placeholder={t('dash.searchPh')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t('dash.searchLabel')}
          aria-keyshortcuts="/"
          title={`${t('dash.keysShortcut')} / ${t('dash.keysSearch')}, ? ${t('dash.keysHelp')}`}
        />
        <ViewSettings
          view={view}
          onChange={setViewPref}
          offices={offices}
          officeFilter={officeFilter}
          setOfficeFilter={setOfficeFilter}
          sources={sources}
          sourceFilter={sourceFilter}
          setSourceFilter={setSourceFilter}
          kinds={kinds}
          kindFilter={kindFilter}
          setKindFilter={setKindFilter}
        />
      </header>

      {!loaded ? (
        <div className="dash-loading" aria-busy="true">
          {t('dash.loading')}
        </div>
      ) : all.length === 0 ? (
        connected && <EmptyState />
      ) : (
        <>
          <AttentionStrip items={attention} harness={harnessAttention} now={now} onOpen={openInOffice} onOpenTask={openTask} />

          {view.kpis && (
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
                value={priced.length > 0 ? formatUsd(costs.costToday) : t('common.na')}
                {...(priced.length > 0 ? {} : { dim: true })}
                sub={priced.length > 0 ? t('dash.kpiCostSub', { week: formatUsd(costs.costWeek), total: formatUsd(costs.costUsd) }) : t('dash.kpiNoPriced')}
                title={`${costTip()}${top ? ` ${t('dash.kpiTop', { name: top.name, usd: formatUsd(top.usage!.costUsd) })}.` : ''} ${t('dash.kpiWeek')}`}
              />
              {!REMOTE && (
                <Kpi
                  label={t('dash.kpiProcs')}
                  value={sys ? t('dash.cpuCores', { n: cpuCores(sys.aiProcs.cpu) }) : '—'}
                  sub={sys ? t('dash.cpuSub', { pct: Math.round(sys.aiProcs.cpu), gb: (sys.aiProcs.rssMb / 1024).toFixed(1) }) : t('cp.measuring')}
                  title={t('cp.aiCpuTip')}
                />
              )}
            </div>
          )}

          <Seg<DashFilter>
            label={t('dash.filterLabel')}
            value={filter}
            onChange={setFilter}
            className="dash-seg"
            items={[
              { value: 'all', label: t('dash.fAll'), count: counts.all },
              { value: 'attention', label: t('dash.fAttention'), count: counts.attention },
              { value: 'working', label: t('dash.fWorking'), count: counts.working },
              { value: 'resting', label: t('dash.fResting'), count: counts.resting },
            ]}
          />

          <section className="dash-agents" aria-label={t('dash.kpiAgents')}>
            {rows.length === 0 ? (
              <div className="dash-none">
                {t('dash.noMatch')}{' '}
                <button className="link-btn" onClick={clearFilters}>
                  {t('dash.clearFilters')}
                </button>
              </div>
            ) : (
              <AgentTable agents={rows} now={now} onOpen={openInOffice} columns={view.columns} />
            )}
          </section>

          {view.lanes && (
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
          )}
        </>
      )}
    </section>
  );
}
