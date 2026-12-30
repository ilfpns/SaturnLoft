import { useState, type CSSProperties, type ReactNode } from 'react';
import type { AgentEvent, AgentKind, AgentResources, AgentState, AgentUsage } from '@oma/shared';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../../office/palette.ts';
import { AgentPill } from '../ui.tsx';
import { costToday } from '@oma/shared';
import { contextRatio, formatUsd, gaugeLevel, paysPerToken } from '../../control.ts';
import { compact } from '../../views/dashboardModel.ts';
import { relTime } from '../../time.ts';
import { tokenShares } from '../../panelLayout.ts';
import { costTip } from '../Usage.tsx';
import { harnessTaskRef, harnessTaskTitle } from '../../meta.ts';
import { useStore } from '../../store.ts';
import { REMOTE } from '../../remote/mode.ts';
import { detailText, locale, t } from '../../i18n/index.ts';

/** 상태 배지 = 쉬운 화면 상태 알약 (색 + 글리프 + 단어, brief-10 §3-1). sm = 표·목록용 낮은 알약 */
export function StatusBadge({ status, size = 'md' }: { status: AgentKind; size?: 'sm' | 'md' }) {
  return <AgentPill status={status} className={size === 'sm' ? 'sm' : ''} />;
}

/** 긴 id·경로: 말줄임 + 복사 버튼 */
export function CopyText({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <span className="copytext">
      <span className="copytext-value" title={text}>
        {text}
      </span>
      <button
        type="button"
        className="copytext-btn"
        aria-label={t('parts.copyX', { label })}
        title={t('parts.copyX', { label })}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          } catch {
            // 복사할 수 없는 환경
          }
        }}
      >
        {done ? t('copy.copied') : t('copy.copy')}
      </button>
    </span>
  );
}

/** 오피스 하네스가 맡긴 Task (meta.harnessTask) — "지금 하는 일" 위에 한 줄 */
export function HarnessTaskLine({ meta }: { meta: Record<string, unknown> | undefined }) {
  const title = harnessTaskTitle(meta?.harnessTask);
  if (!title) return null;
  // qa-27 U6: the worker's task opens in Tasks (where its result and approvals are) — laptop only
  const ref = REMOTE ? undefined : harnessTaskRef(meta?.harnessTask);
  return (
    <p className="doing-harness" title={title}>
      <span className="ph-chip">{t('parts.harnessTask')}</span> {title}
      {ref && (
        <>
          {' '}
          <button type="button" className="link-btn" onClick={() => useStore.getState().openTask(ref.officeId, ref.taskId)}>
            {t('dh.viewTasks')} ›
          </button>
        </>
      )}
    </p>
  );
}

/** "지금 하는 일": 본문 크기로 2줄, 길면 펼치기 */
export function Doing({ text }: { text: string | undefined }) {
  const [open, setOpen] = useState(false);
  if (!text) return <p className="doing2 doing2-none">{t('parts.noDoing')}</p>;
  const long = text.length > 90;
  return (
    <div className="doing2-wrap">
      <p className={`doing2 ${open ? 'open' : ''}`}>{text}</p>
      {long && (
        <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t('common.collapse') : t('parts.showAll')}
        </button>
      )}
    </div>
  );
}

export function PanelHeader({ agent, kicker, onClose, meta }: { agent: AgentState; kicker?: ReactNode; onClose: () => void; meta?: ReactNode }) {
  return (
    <header className="ph">
      <div className="ph-top">
        <div className="ph-title">
          {kicker && <div className="ph-kicker">{kicker}</div>}
          <h2 className="ph-name" title={agent.name}>
            {agent.name}
          </h2>
        </div>
        <button className="close" onClick={onClose} aria-label={t('rp.closePanel')} title={t('rp.closeEsc')}>
          ×
        </button>
      </div>
      <div className="ph-status">
        <StatusBadge status={agent.status} />
      </div>
      <HarnessTaskLine meta={agent.meta} />
      <Doing text={detailText(agent.detail)} />
      <div className="ph-meta">
        <CopyText text={agent.id} label={t('parts.agentId')} />
        {meta}
      </div>
    </header>
  );
}

export function Section({ title, children, className = '', aside }: { title: string; children: ReactNode; className?: string; aside?: ReactNode }) {
  return (
    <section className={`psec ${className}`}>
      <div className="psec-head">
        <h3 className="psec-title">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** 키-값: 좁으면 라벨 위·값 아래, 넓으면 두 열 (CSS container query) */
export function KV({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v]) => (
        <div className="kv-row" key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 컨텍스트: 큰 % + 두꺼운 막대(80·90% 눈금) + 작은 토큰 수 */
export function ContextMeter({ usage }: { usage: AgentUsage | undefined }) {
  const r = contextRatio(usage);
  if (r === undefined) return <div className="meter muted">{t('parts.noContext')}</div>;
  const pct = Math.round(r * 100);
  const level = gaugeLevel(r);
  return (
    <div className={`meter ${level}`} title={t('usage.ctxTokens', { used: usage!.contextTokens!.toLocaleString(locale()), max: usage!.contextWindow!.toLocaleString(locale()) })}>
      <div className="meter-num">
        <span className="meter-pct">{pct}%</span>
        <span className="meter-sub">
          {compact(usage!.contextTokens!)} / {compact(usage!.contextWindow!)}
        </span>
        {level !== 'ok' && <span className="meter-warn">{level === 'danger' ? t('parts.almostFull') : t('parts.over80')}</span>}
      </div>
      <div className="meter-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('parts.ctxUsage')}>
        <span className="meter-fill" style={{ width: `${Math.min(100, pct)}%` }} />
        <span className="meter-tick" style={{ left: '80%' }} aria-hidden />
        <span className="meter-tick" style={{ left: '90%' }} aria-hidden />
      </div>
    </div>
  );
}

const SHARE_COLORS = { input: '#7aa7d9', cacheRead: '#4f7f8a', cacheWrite: '#b07a46', output: '#e8e4da' } as const;

/** 누적 토큰: 큰 합계 + 입력/캐시읽기/캐시쓰기/출력 스택 바 */
export function TokenStack({ usage, fallback }: { usage: AgentUsage | undefined; fallback: { in: number; out: number } }) {
  const total = fallback.in + fallback.out;
  if (!usage) {
    return (
      <div className="stat">
        <span className="stat-num">{compact(total)}</span>
        <span className="stat-unit">{t('team.tokens')}</span>
        <div className="stat-sub">
          {t('dash.kpiInOut', { in: compact(fallback.in), out: compact(fallback.out) })}
        </div>
      </div>
    );
  }
  const shares = tokenShares(usage);
  return (
    <div className="stat">
      <span className="stat-num">{compact(total)}</span>
      <span className="stat-unit">{t('team.tokens')}</span>
      <div className="stack" aria-hidden>
        {shares.map((s) => (s.share > 0 ? <span key={s.key} style={{ width: `${s.share * 100}%`, background: SHARE_COLORS[s.key] }} /> : null))}
      </div>
      <ul className="stack-legend">
        {shares.map((s) => (
          <li key={s.key}>
            <i style={{ background: SHARE_COLORS[s.key] }} aria-hidden />
            {s.label} <b>{compact(s.value)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 오늘 비용(큰 숫자) · 세션 누적(아래 줄). now는 날짜 경계용. 단가를 모르면 "n/a"(흐림) */
export function CostStat({ usage, now }: { usage: AgentUsage | undefined; now: number }) {
  const total = usage?.costUsd;
  const today = costToday(usage, now);
  return (
    <div className="stat" title={costTip()}>
      <span className={`stat-num ${today === undefined ? 'dim' : ''}`}>{today === undefined ? t('common.na') : formatUsd(today)}</span>
      {total !== undefined && <span className="stat-unit">{t('cp.todayEst')}</span>}
      <div className="stat-sub">{total === undefined ? t('cost.unpricedModel') : t('cp.total', { usd: formatUsd(total) })}</div>
    </div>
  );
}

export function ResourceStat({ r }: { r: AgentResources | undefined }) {
  // herdr 용어는 툴팁에만 (herdr를 쓰는 사람에게만 의미가 있다)
  if (!r)
    return (
      <div className="stat-sub" title={t('parts.notMeasuredTip')}>
        {t('parts.notMeasured')}
      </div>
    );
  return (
    <div className="res">
      <div className="stat">
        <span className="stat-num">{r.cpu.toFixed(1)}</span>
        <span className="stat-unit">% CPU</span>
      </div>
      <div className="stat">
        <span className="stat-num">{r.rssMb.toLocaleString(locale())}</span>
        <span className="stat-unit">MB</span>
      </div>
      {r.pid !== undefined && <div className="stat-sub">{t('usage.pidGroup', { pid: r.pid })}</div>}
    </div>
  );
}

/** 사용량 카드에 보일 칸: 값이 없는 칸은 숨긴다 (webhook·api 에이전트는 보통 아무것도 보내지 않는다) */
// cost: API-key agents only — subscription / webhook tokens are tokens, not dollars (qa-19 B8)
export function usageCells(agent: Pick<AgentState, 'usage' | 'tokens' | 'source'>): { context: boolean; tokens: boolean; cost: boolean } {
  const u = agent.usage;
  return {
    context: contextRatio(u) !== undefined,
    tokens: !!u || agent.tokens.in + agent.tokens.out > 0,
    cost: !!u && paysPerToken(agent),
  };
}

/** 컨텍스트 · 누적 토큰 · 비용 (값 있는 칸만). 하나도 없으면 한 줄 안내 */
export function UsageGrid({ agent, now }: { agent: AgentState; now: number }) {
  const cells = usageCells(agent);
  const u = agent.usage;
  if (!cells.context && !cells.tokens && !cells.cost) return <p className="muted small usage-none">{t('parts.noUsage')}</p>;
  return (
    <div className="usage-grid">
      {cells.context && (
        <div className="usage-ctx">
          <div className="mini-label term" title={t('tip.context')}>{t('team.context')}</div>
          <ContextMeter usage={u} />
        </div>
      )}
      {cells.tokens && (
        <div>
          <div className="mini-label">{t('usage.totalTokens')}</div>
          <TokenStack usage={u} fallback={agent.tokens} />
        </div>
      )}
      {cells.cost && (
        <div>
          <div className="mini-label">{t('usage.cost')}</div>
          <CostStat usage={u} now={now} />
        </div>
      )}
    </div>
  );
}

/** 이 에이전트가 사람을 기다리거나 위험할 때 패널 맨 위 띠 */
export function AgentAlert({ agent }: { agent: AgentState }) {
  const r = contextRatio(agent.usage);
  if (agent.status === 'waiting-user') return <div className="palert waiting">{t('alert.waitingUser')}{agent.detail ? `: ${detailText(agent.detail)}` : ''}</div>;
  if (agent.status === 'error') return <div className="palert error">{t('status.errorShort')}{agent.detail ? `: ${detailText(agent.detail)}` : ''}</div>;
  if (r !== undefined && r >= 0.8) return <div className="palert context">{t('att.contextText', { pct: Math.round(r * 100) })}</div>;
  return null;
}

function LogItem({ e, now }: { e: AgentEvent; now: number }) {
  const [open, setOpen] = useState(false);
  const long = (e.detail?.length ?? 0) > 80;
  return (
    <li className="plog-item">
      <span className="plog-time" title={new Date(e.ts).toLocaleString(locale())}>
        {relTime(e.ts, now)}
      </span>
      <span className="plog-kind">
        <span className="dot" style={{ background: cssColor(STATUS_COLORS[e.kind]) }} aria-hidden />
        {STATUS_LABELS[e.kind]}
      </span>
      {e.detail && (
        <span className={`plog-detail ${open ? 'open' : ''}`}>
          {detailText(e.detail)}
          {long && (
            <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? t('common.collapse') : t('team.more')}
            </button>
          )}
        </span>
      )}
    </li>
  );
}

/** 최근 로그: 상대시간(올리면 절대시간), 색 점 + 라벨, detail 2줄 + 펼치기 */
export function RecentLog({ log, now, limit = 20 }: { log: AgentEvent[]; now: number; limit?: number }) {
  const items = log.slice(-limit).reverse();
  if (items.length === 0) return <p className="muted small">{t('parts.noLog')}</p>;
  return (
    <ol className="plog">
      {items.map((e, i) => (
        <LogItem key={`${e.ts}-${i}`} e={e} now={now} />
      ))}
    </ol>
  );
}

