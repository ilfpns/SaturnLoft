import { useEffect } from 'react';
import { useStore } from '../store.ts';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../office/palette.ts';
import { clock, relTime } from '../time.ts';
import { useNow } from '../hooks.ts';
import { herdrLine } from '../meta.ts';
import { formatDuration } from '../control.ts';
import { ContextGauge, Cost, Resources, TokenBreakdown } from './Usage.tsx';
import { ResizablePanel } from './ResizablePanel.tsx';

const LOG_SHOWN = 20;

export function SidePanel({ agentId }: { agentId: string }) {
  const agent = useStore((s) => s.agents[agentId]);
  const select = useStore((s) => s.select);
  const pinned = useStore((s) => s.mainPinned);
  const setMainPinned = useStore((s) => s.setMainPinned);
  const now = useNow();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && useStore.getState().view === 'office') select(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [select]);

  if (!agent) return null;
  const log = agent.log.slice(-LOG_SHOWN).reverse();
  const parent = typeof agent.meta?.parent === 'string' ? agent.meta.parent : undefined;
  const herdr = herdrLine(agent.meta?.herdr);

  return (
    <ResizablePanel kind="side" className="side" label="에이전트 상세">
      <header className="side-head">
        <div>
          <h2 className="side-name" title={agent.name}>
            {agent.name}
          </h2>
          <div className="side-id" title={agent.id}>
            {agent.id}
          </div>
        </div>
        <button className="close" onClick={() => select(null)} aria-label="닫기 (Esc)" title="닫기 (Esc)">
          ×
        </button>
      </header>

      <dl className="facts">
        <dt>상태</dt>
        <dd>
          <span className="dot" style={{ background: cssColor(STATUS_COLORS[agent.status]) }} />
          {STATUS_LABELS[agent.status]} <span className="muted">({agent.status})</span>
        </dd>
        <dt>출처</dt>
        <dd>{agent.source}</dd>
        {herdr && (
          <>
            <dt>herdr</dt>
            <dd className="mono">{herdr}</dd>
          </>
        )}
        {parent && (
          <>
            <dt>상위</dt>
            <dd className="mono">{parent}</dd>
          </>
        )}
        <dt>내용</dt>
        <dd className="detail">{agent.detail || <span className="muted">—</span>}</dd>
        <dt>모델</dt>
        <dd className="mono">{agent.usage?.model ?? <span className="muted">—</span>}</dd>
        <dt>컨텍스트</dt>
        <dd>
          <ContextGauge usage={agent.usage} />
        </dd>
        <dt>누적 토큰</dt>
        <dd>
          <TokenBreakdown usage={agent.usage} fallback={agent.tokens} />
        </dd>
        <dt>비용</dt>
        <dd>
          <Cost usd={agent.usage?.costUsd} />
          {agent.usage?.firstTs !== undefined && <span className="muted"> · 세션 {formatDuration(now - agent.usage.firstTs)}</span>}
        </dd>
        <dt>CPU·메모리</dt>
        <dd>
          <Resources r={agent.resources} />
        </dd>
        <dt>마지막 활동</dt>
        <dd title={new Date(agent.lastTs).toLocaleString()}>{relTime(agent.lastTs, now)}</dd>
      </dl>
      <div className="side-actions">
        {pinned === agent.id ? (
          <button className="btn ghost small-btn" onClick={() => setMainPinned(null)}>
            메인 지정 해제
          </button>
        ) : (
          <button className="btn ghost small-btn" onClick={() => setMainPinned(agent.id)} title="이 에이전트를 사무실의 메인(관리자 자리)으로">
            ♛ 메인으로 지정
          </button>
        )}
      </div>

      <h3 className="log-title">최근 로그</h3>
      <ol className="log">
        {log.map((e, i) => (
          <li key={`${e.ts}-${i}`}>
            <span className="log-time mono">{clock(e.ts)}</span>
            <span className="log-kind" style={{ color: cssColor(STATUS_COLORS[e.kind]) }}>
              {e.kind}
            </span>
            <span className="log-detail">{e.detail ?? ''}</span>
          </li>
        ))}
        {log.length === 0 && <li className="muted">로그가 없습니다</li>}
      </ol>
    </ResizablePanel>
  );
}
