import { useEffect } from 'react';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { useNow } from '../hooks.ts';
import { herdrLine } from '../meta.ts';
import { formatDuration } from '../control.ts';
import { ResizablePanel } from './ResizablePanel.tsx';
import { WorkSection } from './WorkSection.tsx';
import { AgentAlert, ContextMeter, CostStat, KV, PanelHeader, RecentLog, ResourceStat, Section, TokenStack } from './panel/parts.tsx';
import { locale, officeLabel, t } from '../i18n/index.ts';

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
    <ResizablePanel kind="side" className="side" label={t('side.label')}>
      <PanelHeader agent={agent} onClose={() => select(null)} meta={herdr && <span className="ph-chip">herdr {herdr}</span>} />
      <AgentAlert agent={agent} />

      <div className="side-grid">
        <div className="side-main">
          <Section title={t('team.status')}>
            <KV
              items={[
                [t('tab.office'), officeLabel(agent.office) ?? t('office.lounge')],
                [t('side.source'), agent.source],
                [t('team.model'), u?.model ?? '—'],
                ...(parent ? ([[t('side.parent'), <span className="mono-sm">{parent}</span>]] as [string, React.ReactNode][]) : []),
                [t('side.lastActivity'), <span title={new Date(agent.lastTs).toLocaleString(locale())}>{relTime(agent.lastTs, now)}</span>],
                [t('usage.session'), u?.firstTs !== undefined ? t('usage.sessionValue', { d: formatDuration(now - u.firstTs), n: u.turns }) : '—'],
              ]}
            />
          </Section>

          <Section title={t('side.usage')}>
            <div className="usage-grid">
              <div className="usage-ctx">
                <div className="mini-label">{t('team.context')}</div>
                <ContextMeter usage={u} />
              </div>
              <div>
                <div className="mini-label">{t('usage.totalTokens')}</div>
                <TokenStack usage={u} fallback={agent.tokens} />
              </div>
              <div>
                <div className="mini-label">{t('usage.cost')}</div>
                <CostStat usage={u} now={now} />
              </div>
            </div>
          </Section>

          <Section title={t('usage.resources')}>
            <ResourceStat r={agent.resources} />
          </Section>

          <WorkSection agent={agent} now={now} />
        </div>

        <Section title={t('side.recentLog')} className="side-log">
          <RecentLog log={agent.log} now={now} />
        </Section>
      </div>

      <div className="panel-actions">
        {pinned === agent.id ? (
          <button className="btn ghost small-btn" onClick={() => setMainPinned(null)}>
            {t('cp.unpin')}
          </button>
        ) : (
          <button className="btn ghost small-btn" onClick={() => setMainPinned(agent.id)} title={t('side.pinTitle')}>
            ♛ {t('side.pin')}
          </button>
        )}
      </div>
    </ResizablePanel>
  );
}
