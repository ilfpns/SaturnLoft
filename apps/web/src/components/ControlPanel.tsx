import { Fragment, useEffect, useMemo, useState } from 'react';
import { costToday, type AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { useNow } from '../hooks.ts';
import { herdrLine } from '../meta.ts';
import { alertsFor, formatDuration, formatUsd, teamRows, teamTotals } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';
import { agentsInOffice } from '../offices.ts';
import { hiddenColumns, teamLayout, type TeamCol } from '../panelLayout.ts';
import { ContextGauge, costTip, useSystem } from './Usage.tsx';
import { ResizablePanel, usePanelMode } from './ResizablePanel.tsx';
import { WorkSection } from './WorkSection.tsx';
import { ContextMeter, CostStat, KV, PanelHeader, RecentLog, ResourceStat, Section, StatusBadge, TokenStack } from './panel/parts.tsx';
import { locale, t } from '../i18n/index.ts';

const COL_KEY = { name: 'team.name', status: 'team.status', model: 'team.model', context: 'team.context', tokens: 'team.tokens', cost: 'team.costToday', resources: 'team.resources' } as const satisfies Record<TeamCol, string>;
const colLabel = (c: TeamCol) => t(COL_KEY[c]);
const NUM_COLS: ReadonlySet<TeamCol> = new Set(['tokens', 'cost']);

const shortModel = (m: string | undefined) => (m ? m.replace(/^claude-/, '').replace(/-\d{8}$/, '') : '—');
const resText = (a: AgentState) => (a.resources ? `${a.resources.cpu.toFixed(1)}% · ${a.resources.rssMb}MB` : '—');

/** 팀 비용 칸: 오늘 비용, 툴팁에 누적 */
function TodayCost({ a, now }: { a: AgentState; now: number }) {
  const total = a.usage?.costUsd;
  return <span title={total === undefined ? t('cost.unpricedModel') : t('cost.todayTotal', { total: formatUsd(total) })}>{formatUsd(costToday(a.usage, now))}</span>;
}

function cell(a: AgentState, c: TeamCol, isMain: boolean, depth: number, now: number) {
  switch (c) {
    case 'name':
      return (
        <span className={`tm-name d${depth}`}>
          {depth > 0 && <span className="tm-branch" aria-hidden>└</span>}
          {isMain && <span aria-label={t('team.main')}>♛ </span>}
          {a.name}
        </span>
      );
    case 'status':
      return <StatusBadge status={a.status} size="sm" />;
    case 'model':
      return shortModel(a.usage?.model);
    case 'context':
      return <ContextGauge usage={a.usage} compactView />;
    case 'tokens':
      return compact(a.tokens.in + a.tokens.out);
    case 'cost':
      return <TodayCost a={a} now={now} />;
    case 'resources':
      return resText(a);
  }
}

/** 팀 목록: 좁으면 카드, 보통이면 핵심 열 + 행 펼치기, 넓으면 전체 열 */
function Team({ rows, mainId, now, onOpen }: { rows: { agent: AgentState; depth: 0 | 1 }[]; mainId: string; now: number; onOpen: (id: string) => void }) {
  const mode = usePanelMode();
  const layout = teamLayout(mode);
  const hidden = hiddenColumns(layout);
  const [open, setOpen] = useState<Set<string>>(new Set());

  if (layout.layout === 'cards') {
    return (
      <ul className="tcards">
        {rows.map(({ agent: a, depth }) => (
          <li key={a.id} className={`tcard ${a.id === mainId ? 'is-main' : ''} d${depth}`}>
            <button className="tcard-btn" onClick={() => a.id !== mainId && onOpen(a.id)} disabled={a.id === mainId}>
              <div className="tcard-top">
                <span className="tcard-name">
                  {depth > 0 && '└ '}
                  {a.id === mainId && '♛ '}
                  {a.name}
                </span>
                <StatusBadge status={a.status} size="sm" />
              </div>
              <ContextGauge usage={a.usage} />
              <div className="tcard-stats">
                <span>
                  <small>{t('team.tokens')}</small>
                  {compact(a.tokens.in + a.tokens.out)}
                </span>
                <span>
                  <small>{t('team.costToday')}</small>
                  <TodayCost a={a} now={now} />
                </span>
                <span>
                  <small>CPU</small>
                  {a.resources ? `${a.resources.cpu.toFixed(1)}%` : '—'}
                </span>
              </div>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <table className="team2">
      <thead>
        <tr>
          {layout.columns.map((c) => (
            <th key={c} className={NUM_COLS.has(c) ? 'num' : ''} scope="col">
              {colLabel(c)}
            </th>
          ))}
          {layout.expandable && (
            <th className="tm-exp" scope="col">
              <span className="sr-only">{t('team.more')}</span>
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ agent: a, depth }) => {
          const isMain = a.id === mainId;
          const isOpen = open.has(a.id);
          return (
            <Fragment key={a.id}>
              <tr className={isMain ? 'is-main' : ''} onClick={() => !isMain && onOpen(a.id)}>
                {layout.columns.map((c) => (
                  <td key={c} className={NUM_COLS.has(c) ? 'num' : ''}>
                    {cell(a, c, isMain, depth, now)}
                  </td>
                ))}
                {layout.expandable && (
                  <td className="tm-exp">
                    <button
                      type="button"
                      className="tm-exp-btn"
                      aria-expanded={isOpen}
                      aria-label={t('team.details', { name: a.name })}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen((s) => {
                          const n = new Set(s);
                          if (n.has(a.id)) n.delete(a.id);
                          else n.add(a.id);
                          return n;
                        });
                      }}
                    >
                      {isOpen ? '▾' : '▸'}
                    </button>
                  </td>
                )}
              </tr>
              {isOpen && (
                <tr className="tm-more">
                  <td colSpan={layout.columns.length + 1}>
                    {hidden.map((c) => (
                      <span key={c} className="tm-more-item">
                        <small>{colLabel(c)}</small> {cell(a, c, isMain, depth, now)}
                      </span>
                    ))}
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

/** 메인 에이전트를 누르면 열리는 관제 패널: 메인 자신 + 이 오피스 팀의 컨텍스트·관리 상황·리소스 */
export function ControlPanel({ agentId, officeId }: { agentId: string; officeId: string | null }) {
  const allAgents = useStore((s) => s.agents);
  const select = useStore((s) => s.select);
  const pinned = useStore((s) => s.mainPinned);
  const setMainPinned = useStore((s) => s.setMainPinned);
  const now = useNow();
  const sys = useSystem();
  const agents = useMemo(() => (officeId ? agentsInOffice(allAgents, officeId) : allAgents), [allAgents, officeId]);
  const main = agents[agentId] ?? allAgents[agentId];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && useStore.getState().view === 'office') select(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [select]);

  const list = useMemo(() => Object.values(agents), [agents]);
  const rows = useMemo(() => teamRows(agents, agentId), [agents, agentId]);
  const totals = useMemo(() => teamTotals(list, now), [list, now]);
  const alerts = useMemo(() => alertsFor(list), [list]);
  const building = useMemo(() => teamTotals(Object.values(allAgents), now), [allAgents, now]);
  if (!main) return null;
  const memUsed = sys ? (sys.usedMemMb ?? sys.totalMemMb - sys.freeMemMb) / sys.totalMemMb : undefined;
  const herdr = herdrLine(main.meta?.herdr);
  const officeName = main.office?.name;
  const u = main.usage;

  return (
    <ResizablePanel kind="control" className="side control" label={t('cp.label')}>
      <PanelHeader
        agent={main}
        kicker={`♛ ${t('cp.mainAgent')}${officeName ? ` · ${t('cp.officeNamed', { name: officeName })}` : ''}`}
        onClose={() => select(null)}
        meta={herdr && <span className="ph-chip">herdr {herdr}</span>}
      />

      {alerts.length > 0 && (
        <ul className="palerts" aria-label={t('cp.attention')}>
          {alerts.map((a) => (
            <li key={`${a.kind}-${a.agentId}`}>
              <button className={`palert ${a.kind === 'waiting' ? 'waiting' : a.kind === 'error' ? 'error' : 'context'}`} onClick={() => select(a.agentId)}>
                <b>{a.kind === 'waiting' ? t('status.waitingShort') : a.kind === 'error' ? t('status.errorShort') : t('team.context')}</b> {a.name}: {a.text}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="cp-grid">
        <div className="cp-main">
          <Section title={t('cp.mainUsage')}>
            <div className="usage-grid">
              <div className="usage-ctx">
                <div className="mini-label">{t('team.context')}</div>
                <ContextMeter usage={u} />
              </div>
              <div>
                <div className="mini-label">{t('usage.totalTokens')}</div>
                <TokenStack usage={u} fallback={main.tokens} />
              </div>
              <div>
                <div className="mini-label">{t('usage.cost')}</div>
                <CostStat usage={u} now={now} />
              </div>
            </div>
            <KV
              items={[
                [t('team.model'), u?.model ?? '—'],
                [t('usage.session'), u?.firstTs !== undefined ? t('usage.sessionValue', { d: formatDuration(now - u.firstTs), n: u.turns }) : '—'],
              ]}
            />
          </Section>
          <Section title={t('usage.resources')}>
            <ResourceStat r={main.resources} />
          </Section>
          <WorkSection agent={main} now={now} title={t('cp.mainWork')} />
        </div>

        <Section title={officeName ? t('cp.officeNamed', { name: officeName }) : t('tab.office')} className="cp-summary">
          <div className="sum-grid">
            <div className="stat">
              <span className="stat-num">{totals.agents}</span>
              <span className="stat-unit">{t('cp.agents')}</span>
              <div className="stat-sub">
                {t('cp.workingWaiting', { n: totals.working })} <span className={totals.waiting ? 'warn-text' : ''}>{totals.waiting}</span>
              </div>
            </div>
            <div className="stat" title={t('cp.inOut', { in: totals.tokensIn.toLocaleString(locale()), out: totals.tokensOut.toLocaleString(locale()) })}>
              <span className="stat-num">{compact(totals.tokensIn + totals.tokensOut)}</span>
              <span className="stat-unit">{t('team.tokens')}</span>
              <div className="stat-sub">{t('cp.output', { n: compact(totals.tokensOut) })}</div>
            </div>
            <div className="stat" title={`${costTip()}${totals.unpriced > 0 ? ` ${t('cp.unpricedExcl', { n: totals.unpriced })}.` : ''}`}>
              <span className="stat-num">{formatUsd(totals.costToday)}</span>
              <span className="stat-unit">{t('cp.todayEst')}</span>
              <div className="stat-sub">
                {t('cp.total', { usd: formatUsd(totals.costUsd) })}
                {totals.unpriced > 0 && `, ${t('cp.unpricedExcl', { n: totals.unpriced })}`}
              </div>
            </div>
            <div className="stat" title={t('cp.aiCpuTip')}>
              <span className="stat-num">{sys ? `${sys.aiProcs.cpu.toFixed(0)}%` : '—'}</span>
              <span className="stat-unit">AI CPU</span>
              <div className="stat-sub">
                {sys ? t('cp.aiMem', { gb: (sys.aiProcs.rssMb / 1024).toFixed(1), pct: Math.round((memUsed ?? 0) * 100) }) : t('cp.measuring')}
              </div>
            </div>
          </div>
          <p className="building">
            {t('cp.building', { agents: building.agents, working: building.working, tokens: compact(building.tokensIn + building.tokensOut), today: formatUsd(building.costToday), total: formatUsd(building.costUsd) })}
          </p>
        </Section>

        <Section title={t('cp.team', { n: rows.length })} className="cp-team">
          <Team rows={rows} mainId={agentId} now={now} onOpen={(id) => select(id)} />
        </Section>

        <Section title={t('cp.mainLog')} className="cp-log">
          <RecentLog log={main.log} now={now} limit={15} />
        </Section>
      </div>

      <div className="panel-actions">
        {pinned === agentId ? (
          <button className="btn ghost small-btn" onClick={() => setMainPinned(null)}>
            {t('cp.unpin')}
          </button>
        ) : (
          <span className="note">{t('cp.autoMain')}</span>
        )}
      </div>
    </ResizablePanel>
  );
}
