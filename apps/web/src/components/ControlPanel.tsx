import { Fragment, useEffect, useMemo, useState } from 'react';
import { costToday, type AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { useNow } from '../hooks.ts';
import { herdrLine } from '../meta.ts';
import { alertsFor, formatDuration, formatUsd, teamRows, teamTotals } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';
import { agentsInOffice } from '../offices.ts';
import { hiddenColumns, teamLayout, type TeamCol } from '../panelLayout.ts';
import { ContextGauge, COST_TIP, useSystem } from './Usage.tsx';
import { ResizablePanel, usePanelMode } from './ResizablePanel.tsx';
import { WorkSection } from './WorkSection.tsx';
import { ContextMeter, CostStat, KV, PanelHeader, RecentLog, ResourceStat, Section, StatusBadge, TokenStack } from './panel/parts.tsx';

const COL_LABEL: Record<TeamCol, string> = { name: '이름', status: '상태', model: '모델', context: '컨텍스트', tokens: '토큰', cost: '오늘 비용', resources: 'CPU·메모리' };
const NUM_COLS: ReadonlySet<TeamCol> = new Set(['tokens', 'cost']);

const shortModel = (m: string | undefined) => (m ? m.replace(/^claude-/, '').replace(/-\d{8}$/, '') : '—');
const resText = (a: AgentState) => (a.resources ? `${a.resources.cpu.toFixed(1)}% · ${a.resources.rssMb}MB` : '—');

/** 팀 비용 칸: 오늘 비용, 툴팁에 누적 */
function TodayCost({ a, now }: { a: AgentState; now: number }) {
  const total = a.usage?.costUsd;
  return <span title={total === undefined ? '단가를 모르는 모델' : `오늘 (추정) · 누적 ${formatUsd(total)}`}>{formatUsd(costToday(a.usage, now))}</span>;
}

function cell(a: AgentState, c: TeamCol, isMain: boolean, depth: number, now: number) {
  switch (c) {
    case 'name':
      return (
        <span className={`tm-name d${depth}`}>
          {depth > 0 && <span className="tm-branch" aria-hidden>└</span>}
          {isMain && <span aria-label="메인">♛ </span>}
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
                  <small>토큰</small>
                  {compact(a.tokens.in + a.tokens.out)}
                </span>
                <span>
                  <small>오늘 비용</small>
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
              {COL_LABEL[c]}
            </th>
          ))}
          {layout.expandable && (
            <th className="tm-exp" scope="col">
              <span className="sr-only">더 보기</span>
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
                      aria-label={`${a.name} 자세히`}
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
                        <small>{COL_LABEL[c]}</small> {cell(a, c, isMain, depth, now)}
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
    <ResizablePanel kind="control" className="side control" label="관제 패널">
      <PanelHeader
        agent={main}
        kicker={`♛ 메인 에이전트${officeName ? ` · ${officeName} 오피스` : ''}`}
        onClose={() => select(null)}
        meta={herdr && <span className="ph-chip">herdr {herdr}</span>}
      />

      {alerts.length > 0 && (
        <ul className="palerts" aria-label="주의 필요">
          {alerts.map((a) => (
            <li key={`${a.kind}-${a.agentId}`}>
              <button className={`palert ${a.kind === 'waiting' ? 'waiting' : a.kind === 'error' ? 'error' : 'context'}`} onClick={() => select(a.agentId)}>
                <b>{a.kind === 'waiting' ? '대기' : a.kind === 'error' ? '오류' : '컨텍스트'}</b> {a.name}: {a.text}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="cp-grid">
        <div className="cp-main">
          <Section title="메인 에이전트 사용량">
            <div className="usage-grid">
              <div className="usage-ctx">
                <div className="mini-label">컨텍스트</div>
                <ContextMeter usage={u} />
              </div>
              <div>
                <div className="mini-label">누적 토큰</div>
                <TokenStack usage={u} fallback={main.tokens} />
              </div>
              <div>
                <div className="mini-label">비용</div>
                <CostStat usage={u} now={now} />
              </div>
            </div>
            <KV
              items={[
                ['모델', u?.model ?? '—'],
                ['세션', u?.firstTs !== undefined ? `${formatDuration(now - u.firstTs)}, 요청 ${u.turns}회` : '—'],
              ]}
            />
          </Section>
          <Section title="리소스">
            <ResourceStat r={main.resources} />
          </Section>
          <WorkSection agent={main} now={now} title="메인 세션의 개발물" />
        </div>

        <Section title={officeName ? `${officeName} 오피스` : '오피스'} className="cp-summary">
          <div className="sum-grid">
            <div className="stat">
              <span className="stat-num">{totals.agents}</span>
              <span className="stat-unit">에이전트</span>
              <div className="stat-sub">
                일하는 중 {totals.working}, 대기 <span className={totals.waiting ? 'warn-text' : ''}>{totals.waiting}</span>
              </div>
            </div>
            <div className="stat" title={`입력 ${totals.tokensIn.toLocaleString()} / 출력 ${totals.tokensOut.toLocaleString()}`}>
              <span className="stat-num">{compact(totals.tokensIn + totals.tokensOut)}</span>
              <span className="stat-unit">토큰</span>
              <div className="stat-sub">출력 {compact(totals.tokensOut)}</div>
            </div>
            <div className="stat" title={`${COST_TIP}${totals.unpriced > 0 ? ` 단가 모름 ${totals.unpriced}명 제외.` : ''}`}>
              <span className="stat-num">{formatUsd(totals.costToday)}</span>
              <span className="stat-unit">오늘 · 추정</span>
              <div className="stat-sub">
                누적 {formatUsd(totals.costUsd)}
                {totals.unpriced > 0 && `, 단가 모름 ${totals.unpriced}명 제외`}
              </div>
            </div>
            <div className="stat" title="claude/codex/ollama 프로세스와 그 자식(MCP 서버·도구 명령) 합계">
              <span className="stat-num">{sys ? `${sys.aiProcs.cpu.toFixed(0)}%` : '—'}</span>
              <span className="stat-unit">AI CPU</span>
              <div className="stat-sub">
                {sys ? `${(sys.aiProcs.rssMb / 1024).toFixed(1)}GB, 머신 메모리 ${Math.round((memUsed ?? 0) * 100)}%` : '측정 중'}
              </div>
            </div>
          </div>
          <p className="building">
            건물 전체: {building.agents} 에이전트, 일하는 중 {building.working}, 토큰 {compact(building.tokensIn + building.tokensOut)}, 비용 오늘 {formatUsd(building.costToday)} · 누적 {formatUsd(building.costUsd)} (추정)
          </p>
        </Section>

        <Section title={`팀 ${rows.length}명`} className="cp-team">
          <Team rows={rows} mainId={agentId} now={now} onOpen={(id) => select(id)} />
        </Section>

        <Section title="메인 에이전트 최근 로그" className="cp-log">
          <RecentLog log={main.log} now={now} limit={15} />
        </Section>
      </div>

      <div className="panel-actions">
        {pinned === agentId ? (
          <button className="btn ghost small-btn" onClick={() => setMainPinned(null)}>
            메인 지정 해제
          </button>
        ) : (
          <span className="note">자동으로 고른 메인입니다 (herdr 이름이 master로 끝나거나 서브에이전트가 가장 많음). 다른 에이전트 패널에서 바꿀 수 있습니다.</span>
        )}
      </div>
    </ResizablePanel>
  );
}
