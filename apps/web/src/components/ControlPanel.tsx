import { useEffect, useMemo } from 'react';
import { useStore } from '../store.ts';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../office/palette.ts';
import { useNow } from '../hooks.ts';
import { herdrLine } from '../meta.ts';
import { alertsFor, formatDuration, teamRows, teamTotals } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';
import { ContextGauge, Cost, COST_TIP, Resources, TokenBreakdown, useSystem } from './Usage.tsx';
import { ResizablePanel } from './ResizablePanel.tsx';
import { agentsInOffice } from '../offices.ts';
import { formatUsd } from '../control.ts';

/** 메인 에이전트를 누르면 열리는 관제 패널: 메인 자신 + 팀 전체의 컨텍스트·관리 상황·리소스 */
export function ControlPanel({ agentId, officeId }: { agentId: string; officeId: string | null }) {
  const allAgents = useStore((s) => s.agents);
  // 팀 표·합계는 이 오피스 기준 (맨 아래에 건물 전체 합계)
  const agents = useMemo(() => (officeId ? agentsInOffice(allAgents, officeId) : allAgents), [allAgents, officeId]);
  const select = useStore((s) => s.select);
  const pinned = useStore((s) => s.mainPinned);
  const setMainPinned = useStore((s) => s.setMainPinned);
  const now = useNow();
  const sys = useSystem();
  const main = agents[agentId];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && useStore.getState().view === 'office') select(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [select]);

  const list = useMemo(() => Object.values(agents), [agents]);
  const rows = useMemo(() => teamRows(agents, agentId), [agents, agentId]);
  const totals = useMemo(() => teamTotals(list), [list]);
  const alerts = useMemo(() => alertsFor(list), [list]);
  const building = useMemo(() => teamTotals(Object.values(allAgents)), [allAgents]);
  const officeName = main?.office?.name;
  if (!main) return null;
  // macOS는 서버가 vm_stat으로 잰 usedMemMb (freemem은 캐시를 빼서 과장됨)
  const memUsed = sys ? (sys.usedMemMb ?? sys.totalMemMb - sys.freeMemMb) / sys.totalMemMb : undefined;
  const herdr = herdrLine(main.meta?.herdr);

  return (
    <ResizablePanel kind="control" className="side control" label="관제 패널">
      <header className="side-head">
        <div>
          <div className="control-kicker">♛ 메인 에이전트 · 관제{officeName && ` · ${officeName} 오피스`}</div>
          <h2 className="side-name" title={main.name}>
            {main.name}
          </h2>
          <div className="side-id">
            {main.id}
            {herdr && ` · herdr ${herdr}`}
          </div>
        </div>
        <button className="close" onClick={() => select(null)} aria-label="닫기 (Esc)" title="닫기 (Esc)">
          ×
        </button>
      </header>

      {alerts.length > 0 && (
        <ul className="alerts">
          {alerts.map((a) => (
            <li key={`${a.kind}-${a.agentId}`} className={`alert ${a.kind}`} onClick={() => select(a.agentId)}>
              <b>{a.kind === 'waiting' ? '대기' : a.kind === 'error' ? '오류' : '컨텍스트'}</b> {a.name} — {a.text}
            </li>
          ))}
        </ul>
      )}

      <section className="control-main">
        <div className="cm-row">
          <span className="cm-label">상태</span>
          <span>
            <span className="dot" style={{ background: cssColor(STATUS_COLORS[main.status]) }} />
            {STATUS_LABELS[main.status]}
            {main.detail && <span className="muted"> — {main.detail}</span>}
          </span>
        </div>
        <div className="cm-row">
          <span className="cm-label">모델</span>
          <span className="mono">{main.usage?.model ?? '—'}</span>
        </div>
        <div className="cm-row">
          <span className="cm-label">컨텍스트</span>
          <ContextGauge usage={main.usage} />
        </div>
        <div className="cm-row">
          <span className="cm-label">세션</span>
          <span>
            {main.usage?.firstTs !== undefined ? formatDuration(now - main.usage.firstTs) : '—'}
            {main.usage && <span className="muted"> · 요청 {main.usage.turns}회</span>}
          </span>
        </div>
        <div className="cm-row">
          <span className="cm-label">누적 토큰</span>
          <TokenBreakdown usage={main.usage} fallback={main.tokens} />
        </div>
        <div className="cm-row">
          <span className="cm-label">비용</span>
          <Cost usd={main.usage?.costUsd} />
        </div>
        <div className="cm-row">
          <span className="cm-label">CPU·메모리</span>
          <Resources r={main.resources} />
        </div>
      </section>

      <section className="control-totals">
        <div>
          <b>{totals.agents}</b> 에이전트 · 일하는 중 <b>{totals.working}</b> · 대기 <b className={totals.waiting ? 'warn' : ''}>{totals.waiting}</b>
        </div>
        <div title={`in ${totals.tokensIn.toLocaleString()} · out ${totals.tokensOut.toLocaleString()}`}>
          토큰 <b>{compact(totals.tokensIn)}</b> / <b>{compact(totals.tokensOut)}</b>
        </div>
        <div title={COST_TIP}>
          총 비용 <b>{formatUsd(totals.costUsd)}</b>
          <sup className="muted">추정</sup>
          {totals.unpriced > 0 && <span className="muted"> (+단가 모름 {totals.unpriced})</span>}
        </div>
        <div title="claude/codex/ollama 프로세스와 그 자식(MCP 서버·도구 명령) 합계">
          AI 프로세스 {sys ? <b>{sys.aiProcs.count}</b> : '—'}
          {sys && (
            <>
              {' '}· CPU <b>{sys.aiProcs.cpu.toFixed(0)}%</b> · <b>{(sys.aiProcs.rssMb / 1024).toFixed(1)}GB</b>
            </>
          )}
        </div>
        <div title={sys ? `${((sys.usedMemMb ?? sys.totalMemMb - sys.freeMemMb) / 1024).toFixed(1)} / ${(sys.totalMemMb / 1024).toFixed(0)}GB (사용 중 = active + wired + 압축)` : undefined}>
          머신 메모리 {memUsed !== undefined ? <b>{Math.round(memUsed * 100)}%</b> : '—'}
          {sys && <span className="muted"> · load {sys.loadavg[0]?.toFixed(1)}</span>}
        </div>
      </section>

      <div className="team-wrap">
        <table className="team">
          <thead>
            <tr>
              <th>이름</th>
              <th>상태</th>
              <th>모델</th>
              <th>컨텍스트</th>
              <th className="num">토큰</th>
              <th className="num">비용</th>
              <th>CPU·메모리</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ agent: a, depth }) => (
              <tr key={a.id} className={a.id === agentId ? 'is-main' : ''} onClick={() => a.id !== agentId && select(a.id)} title={a.id}>
                <td className={`team-name depth-${depth}`}>
                  {depth > 0 && <span className="muted">└ </span>}
                  {a.id === agentId && '♛ '}
                  {a.name}
                </td>
                <td className="nowrap">
                  <span className="dot" style={{ background: cssColor(STATUS_COLORS[a.status]) }} />
                  {STATUS_LABELS[a.status]}
                </td>
                <td className="mono muted nowrap">{shortModel(a.usage?.model)}</td>
                <td>
                  <ContextGauge usage={a.usage} compactView />
                </td>
                <td className="num mono">{compact(a.tokens.in + a.tokens.out)}</td>
                <td className="num">
                  <Cost usd={a.usage?.costUsd} />
                </td>
                <td className="nowrap small">
                  <Resources r={a.resources} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="side-actions">
        {pinned === agentId ? (
          <button className="btn ghost small-btn" onClick={() => setMainPinned(null)}>
            메인 지정 해제
          </button>
        ) : (
          <span className="muted small">자동으로 고른 메인입니다 (herdr 이름이 master로 끝남 / 서브에이전트가 가장 많음). 다른 에이전트 패널에서 바꿀 수 있습니다.</span>
        )}
      </div>
      <div className="building-totals" title={COST_TIP}>
        건물 전체 · {building.agents} 에이전트 · 일하는 중 {building.working} · 대기 {building.waiting} · 토큰 {compact(building.tokensIn)} / {compact(building.tokensOut)} · 비용 {formatUsd(building.costUsd)}
        <sup className="muted">추정</sup>
      </div>
    </ResizablePanel>
  );
}

function shortModel(m: string | undefined): string {
  if (!m) return '—';
  return m.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}
