import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore } from '../../store.ts';
import { agentsInOffice } from '../../offices.ts';
import { filterActivity, latestLine, officeActivity, type ActivityGroup, type ActivityRow } from '../../activity.ts';
import { teamTotals, formatUsd } from '../../control.ts';
import { compact } from '../../views/dashboardModel.ts';
import { relTime } from '../../time.ts';
import { useNow } from '../../hooks.ts';
import { locale, t } from '../../i18n/index.ts';
import { isBool, usePref } from '../../prefs.ts';
import { StatusDot } from '../ui.tsx';
import { Icon } from './icons.tsx';

/** 이 오피스 에이전트와 활동 줄 (오피스를 고르기 전에는 비어 있다). Space (universe) = every project (qa-19 C6) */
function useOfficeRows(): { scoped: Record<string, AgentState>; rows: ActivityRow[] } {
  const agents = useStore((s) => s.agents);
  const events = useStore((s) => s.events);
  const officeId = useStore((s) => s.officeId);
  const all = useStore((s) => s.view === 'lobby' && !s.classicView);
  return useMemo(() => {
    const scoped = all ? agents : officeId ? agentsInOffice(agents, officeId) : {};
    return { scoped, rows: officeActivity(scoped, events) };
  }, [agents, events, officeId, all]);
}

/** 한 줄: 시각 · 상태 기호 · 이름 · 내용 · 행동(열기). 선택한 에이전트 줄은 강조 */
function Row({ row, now, selected, anim, index = 0 }: { row: ActivityRow; now: number; selected: boolean; anim?: 'in' | 'flash'; index?: number }) {
  return (
    <li className={`log-row ${selected ? 'hl' : ''} ${anim ? `log-${anim}` : ''}`} style={anim === 'in' ? ({ '--ri': Math.min(index, 14) } as CSSProperties) : undefined}>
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

/**
 * 토큰 요약: "토큰 13.8M · 오늘 $1.20" (단가를 모르면 "비용 정보 없음"). Dollars only from API-key agents — the same rule
 * as the dashboard Cost card (qa-19 B8); with no API-key agent here the line is tokens only
 */
function tokenLine(scoped: Record<string, AgentState>, now: number): string {
  const tot = teamTotals(Object.values(scoped), now);
  const tokens = t('shell.tokens', { v: compact(tot.tokensIn + tot.tokensOut) });
  if (tot.apiAgents === 0) return tokens;
  const cost = tot.costUsd > 0 ? t('shell.costToday', { v: formatUsd(tot.costToday) }) : t('shell.noCost');
  return `${tokens} · ${cost}`;
}

/** 펼침 기억 (기본 접힘 — 정거장을 가리지 않게, 리뷰 P1-3) */
export const LOG_OPEN_KEY = 'oma.logOpen';

/** 활동 기록 바 (오피스·블록 보기 아래): 접힘 = 최신 한 줄 + 토큰 요약, 펼침 = 최근 6줄 */
export function ActivityBar() {
  const { scoped, rows } = useOfficeRows();
  const selected = useStore((s) => s.selectedAgentId);
  const [open, setOpen] = usePref(LOG_OPEN_KEY, false, isBool);
  const now = useNow(15_000);
  const latest = latestLine(rows, scoped);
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
        <span className="logs-latest ez-ell">{latest ? `${relTime(latest.ts, now)} · ${latest.name}: ${latest.text}` : t('shell.logEmpty')}</span>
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
  { key: 'done', label: () => t('tb.done') },
];

/** universe mode chip words (brief-30 §7 / §27): one English word per group, same on KO and EN */
const SEG_WORD: Record<string, () => string> = {
  all: () => t('chip.all'),
  attention: () => `${t('chip.waiting')}\u00a0· ${t('chip.failing')}`,
  working: () => t('chip.working'),
  resting: () => t('chip.sleeping'),
  done: () => t('chip.done'),
};

/**
 * Activity status filter as a segmented control (brief-30 §27): a thumb slides behind the chosen item (320 ms, slight
 * overshoot), the pressed button dips to .96. radiogroup: ←/→ move and choose at once (roving tabindex).
 */
function StatusSeg({ value, onChange, counts }: { value: ActivityGroup | null; onChange: (g: ActivityGroup | null) => void; counts: Record<string, number> }) {
  const box = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  const idx = GROUPS.findIndex((g) => g.key === value);
  useLayoutEffect(() => {
    const measure = () => {
      const b = box.current?.querySelectorAll<HTMLElement>('[role="radio"]')[idx];
      if (b) setThumb({ x: b.offsetLeft, w: b.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver !== 'function' || !box.current) return;
    const ro = new ResizeObserver(measure);
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [idx, counts]);
  const pick = (i: number) => {
    const g = GROUPS[i]!;
    if (g.key !== value) onChange(g.key);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (idx + step + GROUPS.length) % GROUPS.length;
    pick(next);
    box.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div ref={box} className="aseg" role="radiogroup" aria-label={t('shell.filterStatus')} onKeyDown={onKey}>
      {thumb && <span className="aseg-thumb" aria-hidden style={{ transform: `translateX(${thumb.x - 4}px)`, width: thumb.w }} />}
      {GROUPS.map((g, i) => {
        const on = i === idx;
        const k = g.key ?? 'all';
        return (
          // dev-88 B7: these count log lines, not agents (the header counts agents) — the number says so
          <button key={k} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={`aseg-btn ${on ? 'on' : ''}`} title={t('shell.segLines', { n: counts[k] ?? 0 })} onClick={() => pick(i)}>
            <span className="aseg-w">{SEG_WORD[k]!()}</span>
            <span className="aseg-n">{t('shell.segN', { n: counts[k] ?? 0 })}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 기록 보기 (머리 줄 탭 "기록"): 활동 기록을 화면 전체 목록으로. 이름·상태 필터 칩 */
export function LogView() {
  const { scoped, rows } = useOfficeRows();
  const selected = useStore((s) => s.selectedAgentId);
  const [agent, setAgent] = useState<string | null>(null);
  // opened from the dashboard's "Done today › See all": start on that filter (read once, then cleared)
  const [group, setGroup] = useState<ActivityGroup | null>(() => {
    const g = useStore.getState().logGroup;
    if (g) useStore.getState().setLogGroup(null);
    return g;
  });
  const now = useNow(15_000);
  const shown = filterActivity(rows, agent, group);
  const classic = useStore((s) => s.classicView);
  // §27: after a filter change, rows that weren't shown before rise in; rows that stay only flash
  const [epoch, setEpoch] = useState(0);
  const before = useRef<Set<string> | null>(null);
  const counts = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g.key ?? 'all', filterActivity(rows, agent, g.key).length])), [rows, agent]);
  const choose = (g: ActivityGroup | null) => {
    before.current = new Set(shown.map((r) => r.key));
    setGroup(g);
    setEpoch((n) => n + 1);
  };
  const people = Object.values(scoped)
    .filter((a) => a.status !== 'offline')
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section className="log-view glass-rim" aria-label={t('shell.viewLog')}>
      <div className="log-filters">
        {classic ? (
          <div className="chips" role="group" aria-label={t('shell.filterStatus')}>
            {GROUPS.map((g) => (
              <button key={g.key ?? 'all'} type="button" className={`chip ${group === g.key ? 'on' : ''}`} aria-pressed={group === g.key} onClick={() => setGroup(g.key)}>
                {g.label()}
              </button>
            ))}
          </div>
        ) : (
          <StatusSeg value={group} onChange={choose} counts={counts} />
        )}
        <div className="chips" role="group" aria-label={t('shell.filterName')}>
          {people.map((a) => (
            <button key={a.id} type="button" className={`chip ${agent === a.id ? 'on' : ''}`} aria-pressed={agent === a.id} onClick={() => setAgent(agent === a.id ? null : a.id)}>
              {a.name}
            </button>
          ))}
        </div>
      </div>
      <ol className="log-rows log-full">
        {(() => {
          let fresh = 0;
          return shown.map((r) => {
            const anim = epoch && before.current ? (before.current.has(r.key) ? 'flash' : 'in') : undefined;
            return <Row key={`${r.key}:${epoch}`} row={r} now={now} selected={r.agentId === selected} {...(anim ? { anim } : {})} index={anim === 'in' ? fresh++ : 0} />;
          });
        })()}
        {shown.length === 0 && <li className="log-empty muted">{t('shell.logEmpty')}</li>}
      </ol>
    </section>
  );
}
