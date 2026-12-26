import { useMemo, useState } from 'react';
import type { AgentSource } from '@oma/shared';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../office/palette.ts';
import { clock, relTime } from '../time.ts';
import { useNow } from '../hooks.ts';
import { compact, kpis, presentSources, sortForDashboard } from './dashboardModel.ts';
import { formatUsd } from '../control.ts';
import { officeOf } from '../offices.ts';
import { COST_TIP } from '../components/Usage.tsx';

function Dot({ color }: { color: number }) {
  return <span className="dot" style={{ background: cssColor(color) }} />;
}

export function Dashboard() {
  const agentsById = useStore((s) => s.agents);
  const events = useStore((s) => s.events);
  const setView = useStore((s) => s.setView);
  const select = useStore((s) => s.select);
  const enterOffice = useStore((s) => s.enterOffice);
  const now = useNow();
  /** 비어 있으면 전체 */
  const [sources, setSources] = useState<Set<AgentSource>>(new Set());
  const [agentFilter, setAgentFilter] = useState<string>('');
  /** '' = 전체 오피스 */
  const [officeFilter, setOfficeFilter] = useState<string>('');

  const allAgents = useMemo(() => Object.values(agentsById), [agentsById]);
  const officeList = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of allAgents) m.set(officeOf(a).id, officeOf(a).name);
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [allAgents]);
  const agents = useMemo(() => (officeFilter ? allAgents.filter((a) => officeOf(a).id === officeFilter) : allAgents), [allAgents, officeFilter]);
  const k = useMemo(() => kpis(agents), [agents]);
  const available = useMemo(() => presentSources(agents), [agents]);
  const passSource = (s: AgentSource) => sources.size === 0 || sources.has(s);
  const rows = useMemo(() => sortForDashboard(agents.filter((a) => passSource(a.source))), [agents, sources]);
  const timeline = useMemo(() => {
    const inOffice = (id: string) => !officeFilter || (agentsById[id] && officeOf(agentsById[id]!).id === officeFilter);
    const list = events.filter((e) => passSource(e.source) && inOffice(e.agentId) && (!agentFilter || e.agentId === agentFilter));
    return list.slice().reverse();
  }, [events, sources, agentFilter, officeFilter, agentsById]);

  const toggle = (s: AgentSource) =>
    setSources((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });

  const openInOffice = (id: string) => {
    const a = agentsById[id];
    if (a) enterOffice(officeOf(a).id);
    else setView('office');
    select(id);
  };

  return (
    <section className="view">
      <BackBar title="대시보드">
        <div className="chips">
          <button className={`chip ${officeFilter === '' ? 'on' : ''}`} onClick={() => setOfficeFilter('')}>
            전체 오피스
          </button>
          {officeList.map(([id, name]) => (
            <button key={id} className={`chip ${officeFilter === id ? 'on' : ''}`} onClick={() => setOfficeFilter(id)}>
              {name}
            </button>
          ))}
        </div>
      </BackBar>

      <div className="kpis">
        <div className="kpi">
          <div className="kpi-num">{k.connected}</div>
          <div className="kpi-label">연결된 에이전트</div>
        </div>
        <div className="kpi">
          <div className="kpi-num">{k.working}</div>
          <div className="kpi-label">지금 일하는 중</div>
        </div>
        <div className={`kpi ${k.waiting > 0 ? 'kpi-warn' : ''}`}>
          <div className="kpi-num">{k.waiting}</div>
          <div className="kpi-label">사용자 대기</div>
        </div>
        <div className={`kpi ${k.errors > 0 ? 'kpi-err' : ''}`}>
          <div className="kpi-num">{k.errors}</div>
          <div className="kpi-label">오류</div>
        </div>
        <div className="kpi">
          <div className="kpi-num" title={`in ${k.tokensIn.toLocaleString()} · out ${k.tokensOut.toLocaleString()}`}>
            {compact(k.tokensIn)} <span className="kpi-sep">/</span> {compact(k.tokensOut)}
          </div>
          <div className="kpi-label">토큰 in / out</div>
        </div>
        <div className="kpi" title={COST_TIP}>
          <div className="kpi-num">{formatUsd(k.costUsd)}</div>
          <div className="kpi-label">총 추정 비용 · 공개 단가 기준</div>
        </div>
      </div>

      <div className="dash-grid">
        <div className="card">
          <div className="card-head">
            <h2>에이전트</h2>
            <div className="chips">
              <button className={`chip ${sources.size === 0 ? 'on' : ''}`} onClick={() => setSources(new Set())}>
                전체
              </button>
              {available.map((s) => (
                <button key={s} className={`chip ${sources.has(s) ? 'on' : ''}`} onClick={() => toggle(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="table-wrap">
            <table className="agents">
              <thead>
                <tr>
                  <th>상태</th>
                  <th>이름</th>
                  <th>오피스</th>
                  <th>출처</th>
                  <th>내용</th>
                  <th className="num">in</th>
                  <th className="num">out</th>
                  <th>마지막 활동</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id} onClick={() => openInOffice(a.id)} title="오피스에서 보기">
                    <td className="nowrap">
                      <Dot color={STATUS_COLORS[a.status]} />
                      {STATUS_LABELS[a.status]}
                    </td>
                    <td className="name" title={a.id}>
                      {a.name}
                    </td>
                    <td className="muted nowrap oc-col" title={officeOf(a).path}>
                      {officeOf(a).name}
                    </td>
                    <td className="muted nowrap">{a.source}</td>
                    <td className="ellipsis" title={a.detail}>
                      {a.detail ?? ''}
                    </td>
                    <td className="num mono">{compact(a.tokens.in)}</td>
                    <td className="num mono">{compact(a.tokens.out)}</td>
                    <td className="muted nowrap">{relTime(a.lastTs, now)}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr className="empty-row">
                    <td colSpan={8}>표시할 에이전트가 없습니다</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>이벤트</h2>
            <select className="select" value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)}>
              <option value="">모든 에이전트</option>
              {rows.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <ol className="timeline">
            {timeline.map((e, i) => (
              <li key={`${e.ts}-${e.agentId}-${i}`}>
                <span className="mono muted">{clock(e.ts)}</span>
                <span className="tl-name" title={e.agentId}>
                  {agentsById[e.agentId]?.name ?? e.agentId}
                </span>
                <span className="tl-kind">
                  <Dot color={STATUS_COLORS[e.kind]} />
                  {e.kind}
                </span>
                <span className="ellipsis" title={e.detail}>
                  {e.detail ?? ''}
                </span>
              </li>
            ))}
            {timeline.length === 0 && <li className="muted">아직 이벤트가 없습니다 (페이지를 연 뒤부터 쌓입니다)</li>}
          </ol>
        </div>
      </div>
    </section>
  );
}
