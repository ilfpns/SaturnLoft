import { useState } from 'react';
import { KindTile, kindName } from '../../components/Kind.tsx';
import { agentKind } from '../../connectors.ts';
import { costToday, type AgentState, type RepoState } from '@oma/shared';
import { useStore } from '../../store.ts';
import { CI_LABEL, repoSummary, workSummary } from '../../repo.ts';
import { AgentPill, StatusPill } from '../../components/ui.tsx';
import { relTime } from '../../time.ts';
import { useMedia } from '../../hooks.ts';
import { compact } from '../dashboardModel.ts';
import { formatUsd, moneyUsage } from '../../control.ts';
import { ContextGauge, costTip } from '../../components/Usage.tsx';
import { DEFAULT_DIR, groupByOffice, lastActivity, type SortDir, type SortKey } from '../dashModel.ts';
import { detailText, locale, t } from '../../i18n/index.ts';
import type { DashColumn } from '../../prefs.ts';

type Col = { id: 'status' | 'name' | 'doing' | 'activity' | DashColumn; key: SortKey | null; label: () => string; className?: string };

/** 기본 4열 + 보기 설정에서 켠 열 (상태·이름·하는 일 … 마지막 활동 순서) */
const ALL_COLUMNS: Col[] = [
  { id: 'status', key: 'status', label: () => t('team.status'), className: 'col-status' },
  { id: 'name', key: 'name', label: () => t('team.name'), className: 'col-name' },
  { id: 'doing', key: null, label: () => t('table.doing'), className: 'col-doing' },
  { id: 'model', key: null, label: () => t('dash.colModel'), className: 'col-model' },
  { id: 'context', key: 'context', label: () => t('team.context'), className: 'col-ctx' },
  { id: 'tokens', key: 'tokens', label: () => t('team.tokens'), className: 'num col-tok' },
  { id: 'cost', key: 'cost', label: () => t('team.costToday'), className: 'num col-cost' },
  { id: 'repo', key: null, label: () => t('table.repo'), className: 'col-repo' },
  { id: 'activity', key: 'activity', label: () => t('side.lastActivity'), className: 'num col-activity' },
];

export function visibleColumns(extra: readonly DashColumn[]): Col[] {
  const on = new Set<string>(['status', 'name', 'doing', 'activity', ...extra]);
  return ALL_COLUMNS.filter((c) => on.has(c.id));
}

function shortModel(m: string | undefined): string | undefined {
  return m?.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

function Row({ a, now, onOpen, index, cols }: { a: AgentState; now: number; onOpen: (id: string) => void; index: number; cols: ReadonlySet<string> }) {
  const last = lastActivity(a);
  const model = shortModel(a.usage?.model);
  return (
    <tr
      onClick={() => onOpen(a.id)}
      onKeyDown={(e) => {
        // 줄 자체에 포커스가 있을 때만 (안의 버튼·링크는 각자 처리)
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onOpen(a.id);
      }}
      tabIndex={0}
      aria-rowindex={index}
      title={t('table.openRow', { name: a.name })}
      className={`agent-row ${a.status === 'offline' ? 'is-away' : ''}`}
    >
      <td className="col-status">
        <AgentPill status={a.status} />
      </td>
      <td className="col-name" title={`${a.id} · ${a.source}`}>
        <div className="nm">
          <KindTile kind={agentKind(a)} size={16} label={kindName(agentKind(a))} />
          <span className="ez-ell">{a.name}</span>
        </div>
      </td>
      <td className="col-doing" title={detailText(a.detail)}>
        {a.detail ? <span className="doing">{detailText(a.detail)}</span> : <span className="muted">—</span>}
      </td>
      {cols.has('model') && (
        <td className="col-model">
          {model ?? a.source}
          {model && <span className="sub-src">{a.source}</span>}
        </td>
      )}
      {cols.has('context') && (
        <td className="col-ctx">
          <ContextGauge usage={a.usage} compactView />
        </td>
      )}
      {cols.has('tokens') && (
        <td className="num" title={`in ${a.tokens.in.toLocaleString()} / out ${a.tokens.out.toLocaleString()}`}>
          {compact(a.tokens.in + a.tokens.out)}
        </td>
      )}
      {cols.has('cost') && (
        <td className="num" title={moneyUsage(a)?.costUsd !== undefined ? `${t('cost.todayTotal', { total: formatUsd(a.usage!.costUsd) })}\n${costTip()}` : t(moneyUsage(a) ? 'cost.unpricedModel' : 'cost.notApi')}>
          {formatUsd(costToday(moneyUsage(a), now))}
        </td>
      )}
      {cols.has('repo') && (
        <td className="col-repo">
          <WorkCell a={a} />
        </td>
      )}
      <td className="num muted" title={new Date(last).toLocaleString(locale())}>
        {relTime(last, now)}
      </td>
    </tr>
  );
}

/** 에이전트 행의 저장소 칸: 이 세션의 커밋 안 된 파일 · 만든 커밋 */
function WorkCell({ a }: { a: AgentState }) {
  if (!a.work) return <span className="muted">—</span>;
  const w = workSummary(a.work);
  if (w.touched + w.commits + w.prs === 0) return <span className="muted">—</span>;
  return (
    <span className="work-cell" title={t('table.workTip', { touched: w.touched, uncommitted: w.uncommitted, commits: w.commits, prs: w.prs })}>
      {w.uncommitted > 0 && <span className="warn-text">{t('table.uncommitted', { n: w.uncommitted })}</span>}
      {w.commits > 0 && <span>{t('table.commits', { n: w.commits })}</span>}
      {w.uncommitted === 0 && w.commits === 0 && <span className="muted">{t('table.files', { n: w.touched })}</span>}
    </span>
  );
}

/** 오피스 머리 줄의 저장소 요약: 브랜치 · 변경 수 · CI */
function RepoChip({ repo }: { repo: RepoState | undefined }) {
  const s = repoSummary(repo);
  if (!s) return null;
  return (
    <span className="grp-repo">
      <span className="mono-sm">⎇ {s.branch}</span>
      <span className={s.changes ? 'warn-text' : 'muted'}>{t('table.changes', { n: s.changes })}</span>
      {s.ci !== 'none' && (
        <span title={CI_LABEL[s.ci]}>
          <span className={`ci-dot ci-${s.ci}`} aria-hidden /> {CI_LABEL[s.ci]}
        </span>
      )}
    </span>
  );
}

/** 좁은 화면(≤600) 한 장: 1줄 상태 + 이름 + 마지막 활동, 2줄 하는 일 (말줄임) */
function AgentCard({ a, now, onOpen }: { a: AgentState; now: number; onOpen: (id: string) => void }) {
  const last = lastActivity(a);
  const doing = detailText(a.detail);
  return (
    <li>
      <button type="button" className={`agent-card ${a.status === 'offline' ? 'is-away' : ''}`} onClick={() => onOpen(a.id)} title={t('table.openRow', { name: a.name })}>
        <span className="ac-top">
          <AgentPill status={a.status} className="sm" />
          <span className="ac-name">{a.name}</span>
          <span className="ac-when" title={new Date(last).toLocaleString(locale())}>
            {relTime(last, now)}
          </span>
        </span>
        <span className="ac-doing">{doing ?? '—'}</span>
      </button>
    </li>
  );
}

/** 오피스별로 묶은 에이전트 표. 자리 비움은 기본 접힘, 열 제목을 눌러 정렬 */
export function AgentTable({ agents, now, onOpen, columns = [] }: { agents: AgentState[]; now: number; onOpen: (id: string) => void; columns?: readonly DashColumn[] }) {
  const COLUMNS = visibleColumns(columns);
  const cols = new Set<string>(columns);
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'status', dir: 'asc' });
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [showAway, setShowAway] = useState<Set<string>>(new Set());
  const groups = groupByOffice(agents, sort.key, sort.dir);
  const repos = useStore((s) => s.repos);
  const narrow = useMedia('(max-width: 600px)');

  // aria-rowindex: 머리 줄 = 1, 그 뒤로 보이는 줄마다 하나씩 (오피스 줄·자리 비움 토글 포함)
  let rowIndex = 1;
  const nextRow = () => ++rowIndex;

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  const sortBy = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: DEFAULT_DIR[key] }));

  const groupPills = (g: (typeof groups)[number]) => (
    <>
      {g.waiting > 0 && (
        <StatusPill tone="wait" className="sm grp-pill" aria={t('chip.aria.waiting', { n: g.waiting })}>
          {t('topbar.waiting', { n: g.waiting })}
        </StatusPill>
      )}
      {g.errors > 0 && (
        <StatusPill tone="err" className="sm grp-pill" aria={t('chip.aria.failing', { n: g.errors })}>
          {t('topbar.errors', { n: g.errors })}
        </StatusPill>
      )}
    </>
  );

  // ≤600: 표 대신 카드 목록 (brief-10 fix-2 P1-2) — 오피스 머리 줄·자리 비움 접기는 같다
  if (narrow)
    return (
      <div className="agent-cards" aria-label={t('table.label')} role="group">
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.office.id);
          const awayOpen = showAway.has(g.office.id);
          return (
            <section key={g.office.id} className="ac-group">
              <div className="ac-grp">
                <button className="grp-btn" aria-expanded={!isCollapsed} onClick={() => setCollapsed((s) => toggle(s, g.office.id))}>
                  <span className="caret2" aria-hidden>
                    {isCollapsed ? '▸' : '▾'}
                  </span>
                  <span className="grp-name">{g.office.name}</span>
                </button>
                <span className="grp-meta">{t('topbar.people', { n: g.active.length })}</span>
                {groupPills(g)}
              </div>
              {!isCollapsed && (
                <ul className="ac-list">
                  {g.active.map((a) => (
                    <AgentCard key={a.id} a={a} now={now} onOpen={onOpen} />
                  ))}
                  {awayOpen && g.away.map((a) => <AgentCard key={a.id} a={a} now={now} onOpen={onOpen} />)}
                </ul>
              )}
              {!isCollapsed && g.away.length > 0 && (
                <button className="link-btn ac-away" aria-expanded={awayOpen} onClick={() => setShowAway((s) => toggle(s, g.office.id))}>
                  {awayOpen ? t('table.hideAway') : t('table.away', { n: g.away.length })}
                </button>
              )}
            </section>
          );
        })}
      </div>
    );

  return (
    <div className="table-wrap">
      <table className={`agents2${columns.length ? ' has-extra' : ''}`} aria-label={t('table.label')}>
        <thead>
          <tr aria-rowindex={1}>
            {COLUMNS.map((c) => (
              <th
                key={c.id}
                className={c.className}
                title={c.id === 'context' ? t('tip.context') : undefined}
                aria-sort={c.key && sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
              >
                {c.key ? (
                  <button className={`th-btn ${sort.key === c.key ? 'on' : ''}`} onClick={() => sortBy(c.key!)}>
                    {c.label()}
                    <span className="arrow" aria-hidden>
                      {sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}
                    </span>
                  </button>
                ) : (
                  c.label()
                )}
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.office.id);
          const awayOpen = showAway.has(g.office.id);
          return (
            <tbody key={g.office.id}>
              <tr className="grp" aria-rowindex={nextRow()} onClick={() => setCollapsed((s) => toggle(s, g.office.id))}>
                <td colSpan={COLUMNS.length}>
                  <button
                    className="grp-btn"
                    aria-expanded={!isCollapsed}
                    onClick={(e) => {
                      e.stopPropagation();
                      setCollapsed((s) => toggle(s, g.office.id));
                    }}
                  >
                    <span className="caret2" aria-hidden>
                      {isCollapsed ? '▸' : '▾'}
                    </span>
                    <span className="grp-name">{g.office.name}</span>
                  </button>
                  <span className="grp-meta">
                    {t('topbar.people', { n: g.active.length })}{g.working > 0 && `, ${t('topbar.working', { n: g.working })}`}
                  </span>
                  {groupPills(g)}
                  {cols.has('repo') && <RepoChip repo={repos[g.office.id]} />}
                </td>
              </tr>
              {!isCollapsed && g.active.map((a) => <Row key={a.id} a={a} now={now} onOpen={onOpen} index={nextRow()} cols={cols} />)}
              {!isCollapsed && g.away.length > 0 && (
                <tr className="away-toggle" aria-rowindex={nextRow()}>
                  <td colSpan={COLUMNS.length}>
                    <button className="link-btn" aria-expanded={awayOpen} onClick={() => setShowAway((s) => toggle(s, g.office.id))}>
                      {awayOpen ? t('table.hideAway') : t('table.away', { n: g.away.length })}
                    </button>
                  </td>
                </tr>
              )}
              {!isCollapsed && awayOpen && g.away.map((a) => <Row key={a.id} a={a} now={now} onOpen={onOpen} index={nextRow()} cols={cols} />)}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
