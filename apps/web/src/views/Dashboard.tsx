import { useMemo, useState } from 'react';
import type { AgentSource } from '@oma/shared';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { cssColor, STATUS_COLORS } from '../office/palette.ts';
import { clock } from '../time.ts';
import { useNow } from '../hooks.ts';
import { compact, presentSources, WORKING_KINDS } from './dashboardModel.ts';
import { formatUsd, teamTotals } from '../control.ts';
import { officeOf } from '../offices.ts';
import { COST_TIP, useSystem } from '../components/Usage.tsx';
import { attentionItems, harnessAttentionItems, matchesQuery } from './dashModel.ts';
import { AttentionStrip } from './dashboard/AttentionStrip.tsx';
import { AgentTable } from './dashboard/AgentTable.tsx';
import { Swimlanes } from './dashboard/Swimlanes.tsx';

export const SEARCH_ID = 'dash-search';

function Kpi({ label, value, sub, tone, title }: { label: string; value: string; sub?: string; tone?: 'warn' | 'err'; title?: string }) {
  return (
    <div className={`kpi2 ${tone ?? ''}`} title={title}>
      <div className="kpi2-label">{label}</div>
      <div className="kpi2-value">{value}</div>
      {sub && <div className="kpi2-sub">{sub}</div>}
    </div>
  );
}

export function Dashboard() {
  const agentsById = useStore((s) => s.agents);
  const events = useStore((s) => s.events);
  const connected = useStore((s) => s.connected);
  const loaded = useStore((s) => s.loaded);
  const setView = useStore((s) => s.setView);
  const select = useStore((s) => s.select);
  const enterOffice = useStore((s) => s.enterOffice);
  const openTask = useStore((s) => s.openTask);
  const tasks = useStore((s) => s.tasks);
  const runtimes = useStore((s) => s.runtimes);
  const conflicts = useStore((s) => s.conflicts);
  const now = useNow(5000);
  const sys = useSystem();
  const [query, setQuery] = useState('');
  const [officeFilter, setOfficeFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState<AgentSource | ''>('');
  const [logAgent, setLogAgent] = useState('');

  const all = useMemo(() => Object.values(agentsById), [agentsById]);
  const offices = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of all) m.set(officeOf(a).id, officeOf(a).name);
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [all]);
  const sources = useMemo(() => presentSources(all), [all]);
  // 오피스·출처 필터는 KPI와 표에, 검색은 표에만
  const scoped = useMemo(
    () => all.filter((a) => (!officeFilter || officeOf(a).id === officeFilter) && (!sourceFilter || a.source === sourceFilter)),
    [all, officeFilter, sourceFilter],
  );
  const rows = useMemo(() => scoped.filter((a) => matchesQuery(a, query)), [scoped, query]);
  const attention = useMemo(() => attentionItems(scoped), [scoped]);
  const harnessAttention = useMemo(() => {
    const names = new Map(offices);
    // 출처 필터는 에이전트에만 — 하네스 알림은 오피스 필터만 따른다
    return harnessAttentionItems(tasks, runtimes, (id) => names.get(id) ?? id, officeFilter ? new Set([officeFilter]) : undefined, conflicts);
  }, [tasks, runtimes, offices, officeFilter, conflicts]);
  const scopedById = useMemo(() => Object.fromEntries(scoped.map((a) => [a.id, a])), [scoped]);

  const live = scoped.filter((a) => a.status !== 'offline');
  const working = live.filter((a) => WORKING_KINDS.has(a.status)).length;
  const tokensIn = scoped.reduce((s, a) => s + a.tokens.in, 0);
  const tokensOut = scoped.reduce((s, a) => s + a.tokens.out, 0);
  const priced = scoped.filter((a) => a.usage?.costUsd !== undefined);
  const costs = teamTotals(scoped, now);
  const top = [...priced].sort((a, b) => b.usage!.costUsd! - a.usage!.costUsd!)[0];
  const waiting = attention.filter((i) => i.kind === 'waiting').length;
  const errors = attention.filter((i) => i.kind === 'error').length;
  const ctxRisk = attention.filter((i) => i.kind === 'context').length;
  const memUsed = sys ? (sys.usedMemMb ?? sys.totalMemMb - sys.freeMemMb) / sys.totalMemMb : undefined;

  const log = useMemo(() => {
    const list = events.filter((e) => scopedById[e.agentId] && (!logAgent || e.agentId === logAgent));
    return list.slice().reverse();
  }, [events, scopedById, logAgent]);

  const openInOffice = (id: string) => {
    const a = agentsById[id];
    if (a) enterOffice(officeOf(a).id);
    else setView('office');
    select(id);
  };
  const clearFilters = () => {
    setQuery('');
    setOfficeFilter('');
    setSourceFilter('');
  };
  const scopeName = officeFilter ? offices.find(([id]) => id === officeFilter)?.[1] : undefined;

  return (
    <section className="view view-scroll dash">
      <BackBar title="대시보드">
        <span className="muted small">
          단축키 <kbd>/</kbd> 검색, <kbd>?</kbd> 도움말
        </span>
      </BackBar>

      {!connected && (
        <div className="banner err" role="alert">
          서버와 연결이 끊겼습니다. 다시 연결하는 중입니다 — 터미널에서 <code>pnpm dev</code>가 실행 중인지 확인하세요.
          {loaded && ' 아래 값은 끊기기 전 마지막 상태입니다.'}
        </div>
      )}

      {!loaded ? (
        <div className="dash-loading" aria-busy="true">
          에이전트 상태를 불러오는 중…
        </div>
      ) : all.length === 0 ? (
        <div className="dash-empty">
          <h2>아직 연결된 AI가 없습니다</h2>
          <p>Claude Code나 Codex를 실행하면 자동으로 나타납니다. 다른 AI는 연결 화면에서 붙일 수 있습니다.</p>
          <button className="btn" onClick={() => setView('connections')}>
            연결 화면 열기
          </button>
        </div>
      ) : (
        <>
          <AttentionStrip items={attention} harness={harnessAttention} now={now} onOpen={openInOffice} onOpenTask={openTask} />

          <div className="kpis2">
            <Kpi label={scopeName ? `${scopeName} 에이전트` : '에이전트'} value={`${working} 일하는 중`} sub={`살아 있음 ${live.length} / 전체 ${scoped.length}`} />
            <Kpi
              label="주의 필요"
              value={String(attention.length + harnessAttention.length)}
              sub={`대기 ${waiting}, 오류 ${errors}, 컨텍스트 위험 ${ctxRisk}${harnessAttention.length ? `, 하네스 ${harnessAttention.length}` : ''}`}
              {...(waiting + errors + harnessAttention.length > 0 ? { tone: 'warn' as const } : {})}
            />
            <Kpi label="토큰" value={compact(tokensIn + tokensOut)} sub={`입력 ${compact(tokensIn)}, 출력 ${compact(tokensOut)}`} title="세션 전체 누적 (캐시 읽기·쓰기 포함)" />
            <Kpi
              label="오늘 추정 비용"
              value={priced.length > 0 ? formatUsd(costs.costToday) : '—'}
              sub={priced.length > 0 ? `이번 주 ${formatUsd(costs.costWeek)} · 누적 ${formatUsd(costs.costUsd)}` : '단가를 아는 모델이 없습니다'}
              title={`${COST_TIP}${top ? ` 누적이 가장 큰 세션: ${top.name} ${formatUsd(top.usage!.costUsd)}.` : ''} 이번 주는 월요일부터.`}
            />
            <Kpi
              label="AI 프로세스"
              value={sys ? `CPU ${sys.aiProcs.cpu.toFixed(0)}%` : '—'}
              sub={sys ? `메모리 ${(sys.aiProcs.rssMb / 1024).toFixed(1)}GB, 머신 ${Math.round((memUsed ?? 0) * 100)}% 사용` : '측정 중'}
              title="claude/codex/ollama 프로세스와 그 자식(MCP 서버·도구 명령)의 합"
            />
          </div>

          <div className="dash-cols">
            <section className="card dash-agents" aria-label="에이전트">
              <div className="toolbar">
                <h2>에이전트</h2>
                <input
                  id={SEARCH_ID}
                  className="input search"
                  type="search"
                  placeholder="이름, 하는 일, 모델로 찾기"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="에이전트 검색 (/)"
                />
                <select className="select" value={officeFilter} onChange={(e) => setOfficeFilter(e.target.value)} aria-label="오피스">
                  <option value="">모든 오피스</option>
                  {offices.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                {sources.length > 1 && (
                  <select className="select" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value as AgentSource | '')} aria-label="출처">
                    <option value="">모든 출처</option>
                    {sources.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {rows.length === 0 ? (
                <div className="dash-none">
                  조건에 맞는 에이전트가 없습니다.{' '}
                  <button className="link-btn" onClick={clearFilters}>
                    필터 지우기
                  </button>
                </div>
              ) : (
                <AgentTable agents={rows} now={now} onOpen={openInOffice} />
              )}
            </section>

            <section className="card dash-activity" aria-label="활동">
              <div className="toolbar">
                <h2>최근 30분 활동</h2>
              </div>
              <Swimlanes agents={scopedById} events={events} now={now} onOpen={openInOffice} />
              <details className="evlog">
                <summary>
                  이벤트 로그 <span className="muted">{log.length}건, 페이지를 연 뒤부터</span>
                </summary>
                <select className="select" value={logAgent} onChange={(e) => setLogAgent(e.target.value)} aria-label="로그 에이전트">
                  <option value="">모든 에이전트</option>
                  {live.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <ol className="timeline">
                  {log.map((e, i) => (
                    <li key={`${e.ts}-${e.agentId}-${i}`}>
                      <span className="tl-time">{clock(e.ts)}</span>
                      <span className="tl-name" title={e.agentId}>
                        {agentsById[e.agentId]?.name ?? e.agentId}
                      </span>
                      <span className="tl-kind">
                        <span className="dot" style={{ background: cssColor(STATUS_COLORS[e.kind]) }} />
                        {e.kind}
                      </span>
                      <span className="ellipsis" title={e.detail}>
                        {e.detail ?? ''}
                      </span>
                    </li>
                  ))}
                  {log.length === 0 && <li className="muted">아직 받은 이벤트가 없습니다.</li>}
                </ol>
              </details>
            </section>
          </div>
        </>
      )}
    </section>
  );
}
