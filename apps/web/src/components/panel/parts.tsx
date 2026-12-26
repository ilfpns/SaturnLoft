import { useState, type ReactNode } from 'react';
import type { AgentEvent, AgentKind, AgentResources, AgentState, AgentUsage } from '@oma/shared';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../../office/palette.ts';
import { costToday } from '@oma/shared';
import { contextRatio, formatUsd, gaugeLevel } from '../../control.ts';
import { compact } from '../../views/dashboardModel.ts';
import { relTime } from '../../time.ts';
import { tokenShares } from '../../panelLayout.ts';
import { COST_TIP } from '../Usage.tsx';
import { harnessTaskTitle } from '../../meta.ts';

/** 색만으로 구분하지 않도록 상태마다 기호도 붙인다 */
const STATUS_GLYPH: Record<AgentKind, string> = {
  online: '●',
  offline: '○',
  idle: '–',
  thinking: '…',
  tool: '⚙',
  writing: '✎',
  'waiting-user': '?',
  error: '!',
  done: '✓',
};

export function StatusBadge({ status, size = 'md' }: { status: AgentKind; size?: 'sm' | 'md' }) {
  const c = cssColor(STATUS_COLORS[status]);
  return (
    <span className={`sbadge ${size} s-${status}`} style={{ borderColor: c }}>
      <span className="sbadge-glyph" style={{ background: c }} aria-hidden>
        {STATUS_GLYPH[status]}
      </span>
      {STATUS_LABELS[status]}
    </span>
  );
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
        aria-label={`${label} 복사`}
        title={`${label} 복사`}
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
        {done ? '복사됨' : '복사'}
      </button>
    </span>
  );
}

/** 오피스 하네스가 맡긴 Task (meta.harnessTask) — "지금 하는 일" 위에 한 줄 */
export function HarnessTaskLine({ meta }: { meta: Record<string, unknown> | undefined }) {
  const title = harnessTaskTitle(meta?.harnessTask);
  if (!title) return null;
  return (
    <p className="doing-harness" title={title}>
      <span className="ph-chip">하네스 Task</span> {title}
    </p>
  );
}

/** "지금 하는 일": 본문 크기로 2줄, 길면 펼치기 */
export function Doing({ text }: { text: string | undefined }) {
  const [open, setOpen] = useState(false);
  if (!text) return <p className="doing2 doing2-none">지금 하는 일 정보가 없습니다.</p>;
  const long = text.length > 90;
  return (
    <div className="doing2-wrap">
      <p className={`doing2 ${open ? 'open' : ''}`}>{text}</p>
      {long && (
        <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? '접기' : '전체 보기'}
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
        <button className="close" onClick={onClose} aria-label="패널 닫기 (Esc)" title="닫기 (Esc)">
          ×
        </button>
      </div>
      <div className="ph-status">
        <StatusBadge status={agent.status} />
      </div>
      <HarnessTaskLine meta={agent.meta} />
      <Doing text={agent.detail} />
      <div className="ph-meta">
        <CopyText text={agent.id} label="에이전트 id" />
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
  if (r === undefined) return <div className="meter muted">컨텍스트 정보 없음</div>;
  const pct = Math.round(r * 100);
  const level = gaugeLevel(r);
  return (
    <div className={`meter ${level}`} title={`${usage!.contextTokens!.toLocaleString()} / ${usage!.contextWindow!.toLocaleString()} 토큰`}>
      <div className="meter-num">
        <span className="meter-pct">{pct}%</span>
        <span className="meter-sub">
          {compact(usage!.contextTokens!)} / {compact(usage!.contextWindow!)}
        </span>
        {level !== 'ok' && <span className="meter-warn">{level === 'danger' ? '곧 가득 참' : '80% 넘음'}</span>}
      </div>
      <div className="meter-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="컨텍스트 사용률">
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
        <span className="stat-unit">토큰</span>
        <div className="stat-sub">
          입력 {compact(fallback.in)}, 출력 {compact(fallback.out)}
        </div>
      </div>
    );
  }
  const shares = tokenShares(usage);
  return (
    <div className="stat">
      <span className="stat-num">{compact(total)}</span>
      <span className="stat-unit">토큰</span>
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

/** 오늘 비용(큰 숫자) · 세션 누적(아래 줄). now는 날짜 경계용 */
export function CostStat({ usage, now }: { usage: AgentUsage | undefined; now: number }) {
  const total = usage?.costUsd;
  const today = costToday(usage, now);
  return (
    <div className="stat" title={COST_TIP}>
      <span className="stat-num">{formatUsd(today)}</span>
      {total !== undefined && <span className="stat-unit">오늘 · 추정</span>}
      <div className="stat-sub">{total === undefined ? '단가를 모르는 모델' : `누적 ${formatUsd(total)}`}</div>
    </div>
  );
}

export function ResourceStat({ r }: { r: AgentResources | undefined }) {
  if (!r) return <div className="stat-sub">측정 안 됨 (herdr pane 밖의 에이전트)</div>;
  return (
    <div className="res">
      <div className="stat">
        <span className="stat-num">{r.cpu.toFixed(1)}</span>
        <span className="stat-unit">% CPU</span>
      </div>
      <div className="stat">
        <span className="stat-num">{r.rssMb.toLocaleString()}</span>
        <span className="stat-unit">MB</span>
      </div>
      {r.pid !== undefined && <div className="stat-sub">pid {r.pid} 프로세스 그룹 합계</div>}
    </div>
  );
}

/** 이 에이전트가 사람을 기다리거나 위험할 때 패널 맨 위 띠 */
export function AgentAlert({ agent }: { agent: AgentState }) {
  const r = contextRatio(agent.usage);
  if (agent.status === 'waiting-user') return <div className="palert waiting">사용자 응답을 기다립니다{agent.detail ? `: ${agent.detail}` : ''}</div>;
  if (agent.status === 'error') return <div className="palert error">오류{agent.detail ? `: ${agent.detail}` : ''}</div>;
  if (r !== undefined && r >= 0.8) return <div className="palert context">컨텍스트 {Math.round(r * 100)}% 사용 — 곧 압축되거나 멈출 수 있습니다</div>;
  return null;
}

function LogItem({ e, now }: { e: AgentEvent; now: number }) {
  const [open, setOpen] = useState(false);
  const long = (e.detail?.length ?? 0) > 80;
  return (
    <li className="plog-item">
      <span className="plog-time" title={new Date(e.ts).toLocaleString()}>
        {relTime(e.ts, now)}
      </span>
      <span className="plog-kind">
        <span className="dot" style={{ background: cssColor(STATUS_COLORS[e.kind]) }} aria-hidden />
        {STATUS_LABELS[e.kind]}
      </span>
      {e.detail && (
        <span className={`plog-detail ${open ? 'open' : ''}`}>
          {e.detail}
          {long && (
            <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? '접기' : '더 보기'}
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
  if (items.length === 0) return <p className="muted small">로그가 없습니다.</p>;
  return (
    <ol className="plog">
      {items.map((e, i) => (
        <LogItem key={`${e.ts}-${i}`} e={e} now={now} />
      ))}
    </ol>
  );
}

