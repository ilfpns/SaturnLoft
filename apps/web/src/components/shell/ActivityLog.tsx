import { useMemo, useState } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../../store.ts';
import { agentsInOffice } from '../../offices.ts';
import { filterActivity, officeActivity, type ActivityGroup, type ActivityRow } from '../../activity.ts';
import { teamTotals, formatUsd } from '../../control.ts';
import { compact } from '../../views/dashboardModel.ts';
import { relTime } from '../../time.ts';
import { useNow } from '../../hooks.ts';
import { locale, t } from '../../i18n/index.ts';
import { isBool, usePref } from '../../prefs.ts';
import { StatusDot } from '../ui.tsx';
import { Icon } from './icons.tsx';

/** 이 오피스 에이전트와 활동 줄 (오피스를 고르기 전에는 비어 있다) */
function useOfficeRows(): { scoped: Record<string, AgentState>; rows: ActivityRow[] } {
  const agents = useStore((s) => s.agents);
  const events = useStore((s) => s.events);
  const officeId = useStore((s) => s.officeId);
  return useMemo(() => {
    const scoped = officeId ? agentsInOffice(agents, officeId) : {};
    return { scoped, rows: officeActivity(scoped, events) };
  }, [agents, events, officeId]);
}

/** 한 줄: 시각 · 상태 기호 · 이름 · 내용 · 행동(열기). 선택한 에이전트 줄은 강조 */
function Row({ row, now, selected }: { row: ActivityRow; now: number; selected: boolean }) {
  return (
    <li className={`log-row ${selected ? 'hl' : ''}`}>
      <span className="log-t" title={new Date(row.ts).toLocaleString(locale())}>
        {relTime(row.ts, now)}
      </span>
      <StatusDot tone={row.tone} />
      <span className="log-name ez-ell" title={row.name}>
        {row.name}
      </span>
      <span className="log-text ez-ell" title={row.text}>
        {row.text}
      </span>
      <button type="button" className="btn sm ghost log-act" onClick={() => useStore.getState().select(row.agentId)} aria-label={t('shell.logOpen', { name: row.name })}>
        {t('shell.open')}
      </button>
    </li>
  );
}

/** 토큰 요약: "토큰 13.8M · 오늘 $1.20" (단가를 모르면 "비용 정보 없음") */
function tokenLine(scoped: Record<string, AgentState>, now: number): string {
  const tot = teamTotals(Object.values(scoped), now);
  const cost = tot.costUsd > 0 ? t('shell.costToday', { v: formatUsd(tot.costToday) }) : t('shell.noCost');
  return `${t('shell.tokens', { v: compact(tot.tokensIn + tot.tokensOut) })} · ${cost}`;
}

/** 펼침 기억 (기본 접힘 — 정거장을 가리지 않게, 리뷰 P1-3) */
export const LOG_OPEN_KEY = 'oma.logOpen';

/** 활동 기록 바 (오피스·블록 보기 아래): 접힘 = 최신 한 줄 + 토큰 요약, 펼침 = 최근 6줄 */
export function ActivityBar() {
  const { scoped, rows } = useOfficeRows();
  const selected = useStore((s) => s.selectedAgentId);
  const [open, setOpen] = usePref(LOG_OPEN_KEY, false, isBool);
  const now = useNow(15_000);
  const latest = rows[0];
  return (
    <section
      className={`logs glass-rim ${open ? 'open' : ''}`}
      aria-label={t('shell.activity')}
      // 펼친 기록 안에 포커스가 있을 때 Esc = 접기 (qa-10 P2-13). 다른 Esc 층(대화 상자·패널)은 건드리지 않는다
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.stopPropagation();
        setOpen(false);
        e.currentTarget.querySelector<HTMLButtonElement>('.logs-toggle')?.focus();
      }}
    >
      {open && (
        <ol className="log-rows">
          {rows.slice(0, 6).map((r) => (
            <Row key={r.key} row={r} now={now} selected={r.agentId === selected} />
          ))}
          {rows.length === 0 && <li className="log-empty muted">{t('shell.logEmpty')}</li>}
        </ol>
      )}
      <div className="logs-bar">
        <b>{t('shell.activity')}</b>
        <span className="logs-latest ez-ell">{latest ? `${relTime(latest.ts, now)} · ${latest.name} — ${latest.text}` : t('shell.logEmpty')}</span>
        <span className="logs-tokens ez-ell">{tokenLine(scoped, now)}</span>
        <button type="button" className="icon-btn logs-toggle" aria-expanded={open} aria-label={open ? t('shell.logCollapse') : t('shell.logExpand')} title={open ? t('shell.logCollapse') : t('shell.logExpand')} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevronDown' : 'chevronUp'} size={16} />
        </button>
      </div>
    </section>
  );
}

const GROUPS: { key: ActivityGroup | null; label: () => string }[] = [
  { key: null, label: () => t('dash.fAll') },
  { key: 'attention', label: () => t('dash.fAttention') },
  { key: 'working', label: () => t('dash.fWorking') },
  { key: 'resting', label: () => t('dash.fResting') },
];

/** 기록 보기 (머리 줄 탭 "기록"): 활동 기록을 화면 전체 목록으로. 이름·상태 필터 칩 */
export function LogView() {
  const { scoped, rows } = useOfficeRows();
  const selected = useStore((s) => s.selectedAgentId);
  const [agent, setAgent] = useState<string | null>(null);
  const [group, setGroup] = useState<ActivityGroup | null>(null);
  const now = useNow(15_000);
  const shown = filterActivity(rows, agent, group);
  const people = Object.values(scoped)
    .filter((a) => a.status !== 'offline')
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section className="log-view glass-rim" aria-label={t('shell.viewLog')}>
      <div className="log-filters">
        <div className="chips" role="group" aria-label={t('shell.filterStatus')}>
          {GROUPS.map((g) => (
            <button key={g.key ?? 'all'} type="button" className={`chip ${group === g.key ? 'on' : ''}`} aria-pressed={group === g.key} onClick={() => setGroup(g.key)}>
              {g.label()}
            </button>
          ))}
        </div>
        <div className="chips" role="group" aria-label={t('shell.filterName')}>
          {people.map((a) => (
            <button key={a.id} type="button" className={`chip ${agent === a.id ? 'on' : ''}`} aria-pressed={agent === a.id} onClick={() => setAgent(agent === a.id ? null : a.id)}>
              {a.name}
            </button>
          ))}
        </div>
      </div>
      <ol className="log-rows log-full">
        {shown.map((r) => (
          <Row key={r.key} row={r} now={now} selected={r.agentId === selected} />
        ))}
        {shown.length === 0 && <li className="log-empty muted">{t('shell.logEmpty')}</li>}
      </ol>
    </section>
  );
}
