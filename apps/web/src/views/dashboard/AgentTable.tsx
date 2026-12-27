import { useState } from 'react';
import { costToday, type AgentState, type RepoState } from '@oma/shared';
import { useStore } from '../../store.ts';
import { CI_LABEL, repoSummary, workSummary } from '../../repo.ts';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../../office/palette.ts';
import { relTime } from '../../time.ts';
import { compact } from '../dashboardModel.ts';
import { formatUsd } from '../../control.ts';
import { ContextGauge, COST_TIP } from '../../components/Usage.tsx';
import { DEFAULT_DIR, groupByOffice, lastActivity, type SortDir, type SortKey } from '../dashModel.ts';

const COLUMNS: { key: SortKey | null; label: string; className?: string }[] = [
  { key: 'status', label: '상태' },
  { key: 'name', label: '이름' },
  { key: null, label: '지금 하는 일', className: 'col-doing' },
  { key: 'context', label: '컨텍스트' },
  { key: 'tokens', label: '토큰', className: 'num' },
  { key: 'cost', label: '오늘 비용', className: 'num' },
  { key: null, label: '저장소', className: 'col-repo' },
  { key: 'activity', label: '마지막 활동', className: 'num' },
];

function shortModel(m: string | undefined): string | undefined {
  return m?.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

function Row({ a, now, onOpen, index }: { a: AgentState; now: number; onOpen: (id: string) => void; index: number }) {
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
      title={`${a.name} 열기 (Enter)`}
      className={`agent-row ${a.status === 'offline' ? 'is-away' : ''}`}
    >
      <td className="col-status">
        <span className="dot" style={{ background: cssColor(STATUS_COLORS[a.status]) }} />
        {STATUS_LABELS[a.status]}
      </td>
      <td className="col-name" title={a.id}>
        <div className="nm">{a.name}</div>
        <div className="sub">
          {model ?? a.source}
          {model && <span className="sub-src">{a.source}</span>}
        </div>
      </td>
      <td className="col-doing" title={a.detail}>
        {a.detail ? <span className="doing">{a.detail}</span> : <span className="muted">—</span>}
      </td>
      <td className="col-ctx">
        <ContextGauge usage={a.usage} compactView />
      </td>
      <td className="num" title={`in ${a.tokens.in.toLocaleString()} / out ${a.tokens.out.toLocaleString()}`}>
        {compact(a.tokens.in + a.tokens.out)}
      </td>
      <td className="num" title={a.usage?.costUsd !== undefined ? `오늘 (추정) · 누적 ${formatUsd(a.usage.costUsd)}\n${COST_TIP}` : '단가를 모르는 모델'}>
        {formatUsd(costToday(a.usage, now))}
      </td>
      <td className="col-repo">
        <WorkCell a={a} />
      </td>
      <td className="num muted" title={new Date(last).toLocaleString()}>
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
    <span className="work-cell" title={`건드린 파일 ${w.touched}, 커밋 안 됨 ${w.uncommitted}, 커밋 ${w.commits}, PR ${w.prs}`}>
      {w.uncommitted > 0 && <span className="warn-text">미커밋 {w.uncommitted}</span>}
      {w.commits > 0 && <span>커밋 {w.commits}</span>}
      {w.uncommitted === 0 && w.commits === 0 && <span className="muted">파일 {w.touched}</span>}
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
      <span className={s.changes ? 'warn-text' : 'muted'}>변경 {s.changes}</span>
      {s.ci !== 'none' && (
        <span title={CI_LABEL[s.ci]}>
          <span className={`ci-dot ci-${s.ci}`} aria-hidden /> {CI_LABEL[s.ci]}
        </span>
      )}
    </span>
  );
}

/** 오피스별로 묶은 에이전트 표. 자리 비움은 기본 접힘, 열 제목을 눌러 정렬 */
export function AgentTable({ agents, now, onOpen }: { agents: AgentState[]; now: number; onOpen: (id: string) => void }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'status', dir: 'asc' });
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [showAway, setShowAway] = useState<Set<string>>(new Set());
  const groups = groupByOffice(agents, sort.key, sort.dir);
  const repos = useStore((s) => s.repos);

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

  return (
    <div className="table-wrap">
      <table className="agents2" aria-label="에이전트 목록 (줄에서 Enter = 오피스에서 열기)">
        <thead>
          <tr aria-rowindex={1}>
            {COLUMNS.map((c) => (
              <th
                key={c.label}
                className={c.className}
                aria-sort={c.key && sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
              >
                {c.key ? (
                  <button className={`th-btn ${sort.key === c.key ? 'on' : ''}`} onClick={() => sortBy(c.key!)}>
                    {c.label}
                    <span className="arrow" aria-hidden>
                      {sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}
                    </span>
                  </button>
                ) : (
                  c.label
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
                    {g.active.length}명{g.working > 0 && `, 일하는 중 ${g.working}`}
                  </span>
                  {g.waiting > 0 && <span className="pill warn">대기 {g.waiting}</span>}
                  {g.errors > 0 && <span className="pill err">오류 {g.errors}</span>}
                  <RepoChip repo={repos[g.office.id]} />
                </td>
              </tr>
              {!isCollapsed && g.active.map((a) => <Row key={a.id} a={a} now={now} onOpen={onOpen} index={nextRow()} />)}
              {!isCollapsed && g.away.length > 0 && (
                <tr className="away-toggle" aria-rowindex={nextRow()}>
                  <td colSpan={COLUMNS.length}>
                    <button className="link-btn" aria-expanded={awayOpen} onClick={() => setShowAway((s) => toggle(s, g.office.id))}>
                      {awayOpen ? '자리 비움 숨기기' : `자리 비움 ${g.away.length}`}
                    </button>
                  </td>
                </tr>
              )}
              {!isCollapsed && awayOpen && g.away.map((a) => <Row key={a.id} a={a} now={now} onOpen={onOpen} index={nextRow()} />)}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
