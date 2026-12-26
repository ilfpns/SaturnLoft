import { useEffect } from 'react';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { useNow } from '../hooks.ts';
import { herdrLine } from '../meta.ts';
import { formatDuration } from '../control.ts';
import { ResizablePanel } from './ResizablePanel.tsx';
import { WorkSection } from './WorkSection.tsx';
import { AgentAlert, ContextMeter, CostStat, KV, PanelHeader, RecentLog, ResourceStat, Section, TokenStack } from './panel/parts.tsx';

/** 일반 에이전트 패널: 이름·상태 → 지금 하는 일 → 상태 / 사용량 / 리소스 / 최근 로그 */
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
  const parent = typeof agent.meta?.parent === 'string' ? agent.meta.parent : undefined;
  const herdr = herdrLine(agent.meta?.herdr);
  const u = agent.usage;

  return (
    <ResizablePanel kind="side" className="side" label="에이전트 상세">
      <PanelHeader agent={agent} onClose={() => select(null)} meta={herdr && <span className="ph-chip">herdr {herdr}</span>} />
      <AgentAlert agent={agent} />

      <div className="side-grid">
        <div className="side-main">
          <Section title="상태">
            <KV
              items={[
                ['오피스', agent.office?.name ?? '공용 라운지'],
                ['출처', agent.source],
                ['모델', u?.model ?? '—'],
                ...(parent ? ([['상위', <span className="mono-sm">{parent}</span>]] as [string, React.ReactNode][]) : []),
                ['마지막 활동', <span title={new Date(agent.lastTs).toLocaleString()}>{relTime(agent.lastTs, now)}</span>],
                ['세션', u?.firstTs !== undefined ? `${formatDuration(now - u.firstTs)}, 요청 ${u.turns}회` : '—'],
              ]}
            />
          </Section>

          <Section title="사용량">
            <div className="usage-grid">
              <div className="usage-ctx">
                <div className="mini-label">컨텍스트</div>
                <ContextMeter usage={u} />
              </div>
              <div>
                <div className="mini-label">누적 토큰</div>
                <TokenStack usage={u} fallback={agent.tokens} />
              </div>
              <div>
                <div className="mini-label">비용</div>
                <CostStat usage={u} now={now} />
              </div>
            </div>
          </Section>

          <Section title="리소스">
            <ResourceStat r={agent.resources} />
          </Section>

          <WorkSection agent={agent} now={now} />
        </div>

        <Section title="최근 로그" className="side-log">
          <RecentLog log={agent.log} now={now} />
        </Section>
      </div>

      <div className="panel-actions">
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
    </ResizablePanel>
  );
}
