import { useEffect, type CSSProperties } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { useNow } from '../hooks.ts';
import { herdrLine } from '../meta.ts';
import { contextRatio, formatDuration, pickMainAgent } from '../control.ts';
import { agentsInOffice, masterSelection } from '../offices.ts';
import { REMOTE } from '../remote/mode.ts';
import { recentActivity, resumeCommand, sourceName } from '../easy.ts';
import { shortLine } from '../agentFacts.ts';
import { AgentFactsCard, AgentRoleBlock } from './AgentInfo.tsx';
import { STATUS_LABELS } from '../office/palette.ts';
import { ResizablePanel } from './ResizablePanel.tsx';
import { WorkSection } from './WorkSection.tsx';
import { CopyButton } from './CopyButton.tsx';
import { CopyText, HarnessTaskLine, KV, RecentLog, ResourceStat, Section, UsageGrid } from './panel/parts.tsx';
import { PanelTabs } from './panel/PanelTabs.tsx';
import { ConnTagChip, KindTile, kindName } from './Kind.tsx';
import { agentKind, BETA_SOURCES } from '../connectors.ts';
import { AgentPill, Label, Notice, toneOf } from './ui.tsx';
import { detailText, locale, officeLabel, t } from '../i18n/index.ts';
import { breakable } from './breakable.tsx';
import { LucideIcon } from '../universe/icons.tsx';
import { QuestionCard, useAgentWait } from '../universe/QuestionCard.tsx';
import { DeniedCard, isDenied } from '../universe/DeniedCard.tsx';
import { herdrName } from '../agentRole.ts';
import { focusAgentPane } from '../api.ts';

/** 머리: 상태색 별(26px 칸) · 이름 · "Claude Code · 오피스" · 닫기 */
export function EzPanelHead({ agent, kicker, onClose }: { agent: AgentState; kicker?: string; onClose: () => void }) {
  const office = officeLabel(agent.office) ?? t('office.lounge');
  return (
    <header className="ez-head">
      <span className="ez-head-icon" style={{ '--c': `var(--st-${toneOf(agent.status)})` } as CSSProperties} aria-hidden>
        ✦
      </span>
      <div className="ez-grow">
        {kicker && <div className="ez-kicker">{kicker}</div>}
        <h2 className="ez-name" title={agent.name}>
          {agent.name}
        </h2>
        {!kicker && (
          <div className="ez-dim ez-src-line">
            <KindTile kind={agentKind(agent)} size={18} label={kindName(agentKind(agent))} />
            <span className="ez-ell">
              {sourceName(agent.source)} · {office}
            </span>
            {BETA_SOURCES.has(agent.source) && <ConnTagChip tag="beta" />}
          </div>
        )}
      </div>
      <button type="button" className="icon-btn u-x" onClick={onClose} aria-label={t('rp.closePanel')} title={t('rp.closeEsc')}>
        <LucideIcon name="x" size={16} />
      </button>
    </header>
  );
}

/**
 * 상태 블록 (brief-10 §3-3): 기다림·막힘은 문장형 Notice, 그 밖에는 알약 + 하는 일 한 줄.
 * 대화가 80% 넘게 찼으면 아래에 "대화가 길어요" 안내를 하나 더 붙인다
 */
export function EzStatus({ agent, now }: { agent: AgentState; now: number }) {
  const doing = detailText(agent.detail);
  const since = t('ez.since', { d: relTime(agent.lastTs, now) });
  const r = contextRatio(agent.usage);
  return (
    <>
      {agent.status === 'waiting-user' ? (
        <Notice tone="wait" title={<b>{t('alert.waitingUser')}</b>} sub={since} />
      ) : agent.status === 'error' ? (
        <Notice tone="err" title={<b>{t('ez.gotStuck')}</b>} sub={doing ?? since} />
      ) : (
        <div className="ez-row">
          <AgentPill status={agent.status} live />
          {doing && (
            <span className="ez-grow ez-ell muted" title={doing}>
              {doing}
            </span>
          )}
        </div>
      )}
      <HarnessTaskLine meta={agent.meta} />
      {r !== undefined && r >= 0.8 && <Notice tone="wait" glyph="err" title={<b>{t('att.context')}</b>} sub={t('ez.ctxSub', { pct: Math.round(r * 100) })} />}
    </>
  );
}

/** 최근 활동: 최대 3줄, 왼쪽 상대시간 */
export function EzActivity({ agent, now, limit = 3 }: { agent: AgentState; now: number; limit?: number }) {
  const items = recentActivity(agent.log, limit);
  if (items.length === 0) return null;
  return (
    <div className="ez-card">
      <Label>{t('ez.recent')}</Label>
      <ol className="ez-activity">
        {items.map((e, i) => (
          <li key={`${e.ts}-${i}`}>
            <span className="ez-activity-time" title={new Date(e.ts).toLocaleString(locale())}>
              {relTime(e.ts, now)}
            </span>
            {/* dev3-47: long lines (Bash) shortened, home paths as ~/…, the full line in the tooltip */}
            <span className="ez-grow ez-ell" title={detailText(e.detail)}>
              {detailText(e.detail) ? shortLine(detailText(e.detail)!).short : STATUS_LABELS[e.kind]}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** 활동 탭: 기록에 남은 만큼 (서버가 에이전트마다 최근 기록을 잘라 보낸다) */
export const ACTIVITY_LIMIT = 100;

/** 상태별 주 버튼 (§3-16). 터미널 포커스 동작이 없어 "명령 복사"로 대신한다 */
function NextAction({ agent }: { agent: AgentState }) {
  const cmd = resumeCommand(agent);
  const herdr = herdrLine(agent.meta?.herdr);
  const where = herdr ? t('ez.whereHerdr', { pane: herdr }) : undefined;
  const pane = herdrName(agent);
  const officeId = agent.office?.id;
  if (agent.status === 'waiting-user' || agent.status === 'error') {
    // qa-35 C4: a herdr pane with nothing to copy still gets a way to its terminal (same as the task panel)
    if (!cmd)
      return where ? (
        <div className="ez-next">
          {pane && officeId && !REMOTE && (
            <button type="button" className="btn primary lg block term-act" onClick={() => void focusAgentPane(officeId, pane).catch(() => undefined)}>
              {t('mc.permTerminal')}
            </button>
          )}
          <p className="ez-dim ez-center term-act">{where}</p>
        </div>
      ) : null;
    return (
      <div className="ez-next">
        <CopyButton text={cmd} className="btn primary lg block term-act" label={agent.status === 'waiting-user' ? t('ez.answerCopy') : t('ez.openCopy')} />
        <p className="ez-dim ez-center term-act">{where ?? t('ez.copyHint')}</p>
      </div>
    );
  }
  if (!cmd) return null;
  return (
    <div className="ez-next">
      <CopyButton text={cmd} className="btn block term-act" label={t('ez.openCopy')} />
    </div>
  );
}

/** 일반 에이전트 패널: 머리 → 탭 (개요 = 상태 · 묻고 있는 것 · 할 일 · 최근 활동 / 활동 = 기록 전체 / 설정 = 숫자·모델·세션) */
export function SidePanel({ agentId }: { agentId: string }) {
  const agent = useStore((s) => s.agents[agentId]);
  const select = useStore((s) => s.select);
  const pinned = useStore((s) => s.mainPinned);
  const setMainPinned = useStore((s) => s.setMainPinned);
  const now = useNow();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // universe mode: Esc is handled in one place (UniverseView), one step at a time (brief-30 §30-1)
      if (e.key === 'Escape' && useStore.getState().view === 'office' && useStore.getState().classicView) select(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [select]);

  if (!agent) return null;
  const parent = typeof agent.meta?.parent === 'string' ? agent.meta.parent : undefined;
  // dev3-46: from any agent's panel, jump to this project's Master with the chat input focused (universe, laptop only)
  const officeId = agent.office?.id;
  const talk =
    !REMOTE && officeId && !useStore.getState().classicView
      ? () => {
          const s = useStore.getState();
          s.talkToMaster(masterSelection(pickMainAgent(agentsInOffice(s.agents, officeId), s.mainPinned), officeId));
        }
      : undefined;
  const herdr = herdrLine(agent.meta?.herdr);
  const u = agent.usage;
  // dev2-48: a harness pane's real question (parsed from its screen) instead of "herdr: waiting for an answer"
  const wait = useAgentWait(REMOTE ? undefined : officeId, herdrName(agent));
  // dev2-52: this agent's task the user said no to (latest), with "try another way" / "drop the task"
  const pane = herdrName(agent);
  const denied = useStore((s) =>
    pane && officeId ? s.tasks.filter((x) => x.office === officeId && x.assigneeName === pane && isDenied(x)).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0] : undefined,
  );
  const question = agent.status === 'waiting-user' ? detailText(agent.detail) : undefined;

  return (
    <ResizablePanel kind="side" className="side ez-panel" label={t('side.label')}>
      <EzPanelHead agent={agent} onClose={() => select(null)} />
      {talk && (
        <div className="ez-talk">
          <button type="button" className="btn sm ez-talk-btn" onClick={talk}>
            <LucideIcon name="message-square" size={14} />
            {t('mc.talk')}
          </button>
        </div>
      )}
      <PanelTabs resetKey={agent.id}>
        {{
          overview: (
            <>
              <AgentRoleBlock agent={agent} />
              <EzStatus agent={agent} now={now} />
              {denied && officeId && !REMOTE && (
                <div className="ez-card ez-question">
                  <DeniedCard officeId={officeId} taskId={denied.id} command={denied.deniedCommand ?? ''} />
                </div>
              )}
              {!(wait && officeId) && <AgentFactsCard agent={agent} now={now} />}
              {wait && officeId ? (
                <div className="ez-card ez-question">
                  <Label>{t('ez.asking')}</Label>
                  <QuestionCard officeId={officeId} wait={wait} compact />
                </div>
              ) : (
                question && (
                  <div className="ez-card">
                    <Label>{t('ez.asking')}</Label>
                    {/* dev-92: the phone can't read the pane's screen; the bare "waits for my answer" isn't a question to quote */}
                    {REMOTE && question === t('ad.herdrBlocked') ? null : <p className="ez-quote breakable">“{breakable(question)}”</p>}
                    {REMOTE && <p className="ez-dim">{t(question === t('ad.herdrBlocked') ? 'ez.askPhone' : 'ez.answerOnLaptop')}</p>}
                  </div>
                )
              )}
              {wait && officeId && <AgentFactsCard agent={agent} now={now} />}
              <NextAction agent={agent} />
              <EzActivity agent={agent} now={now} limit={8} />
            </>
          ),
          activity: (
            <div className="side-log">
              <RecentLog log={agent.log} now={now} limit={ACTIVITY_LIMIT} />
            </div>
          ),
          settings: (
            <>
              <KV
                items={[
                  [t('tab.office'), officeLabel(agent.office) ?? t('office.lounge')],
                  [t('side.source'), agent.source],
                  ...(u?.model ? ([[t('team.model'), u.model]] as [string, React.ReactNode][]) : []),
                  ...(parent ? ([[t('side.parent'), <span className="mono-sm">{parent}</span>]] as [string, React.ReactNode][]) : []),
                  [t('side.lastActivity'), <span title={new Date(agent.lastTs).toLocaleString(locale())}>{relTime(agent.lastTs, now)}</span>],
                  ...(u?.firstTs !== undefined ? ([[t('usage.session'), t('usage.sessionValue', { d: formatDuration(now - u.firstTs), n: u.turns })]] as [string, React.ReactNode][]) : []),
                  ...(herdr ? ([['herdr', herdr]] as [string, React.ReactNode][]) : []),
                  [t('parts.agentId'), <CopyText text={agent.id} label={t('parts.agentId')} />],
                ]}
              />
              <Section title={t('side.usage')}>
                <UsageGrid agent={agent} now={now} />
              </Section>
              <Section title={t('usage.resources')}>
                <ResourceStat r={agent.resources} />
              </Section>
              <WorkSection agent={agent} now={now} />
              <div className="panel-actions">
                {pinned === agent.id ? (
                  <button className="btn ghost sm" onClick={() => setMainPinned(null)}>
                    {t('cp.unpin')}
                  </button>
                ) : (
                  <button className="btn ghost sm" onClick={() => setMainPinned(agent.id)} title={t('side.pinTitle')}>
                    ♛ {t('side.pin')}
                  </button>
                )}
              </div>
            </>
          ),
        }}
      </PanelTabs>
    </ResizablePanel>
  );
}
