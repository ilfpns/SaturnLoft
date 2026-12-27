import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentEvent, AgentKind, AgentState } from '@oma/shared';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../../office/palette.ts';
import { clock } from '../../time.ts';
import { buildLanes, fetchAgentLog, LANE_WINDOW_MS, needsFullLog, type Lane, type Segment } from '../swimlane.ts';
import { detailText, t } from '../../i18n/index.ts';

const LEGEND: AgentKind[] = ['thinking', 'tool', 'writing', 'waiting-user', 'error', 'done'];
const TICKS = [30, 20, 10, 0];

/** 쉬는 상태는 막대를 그리지 않는다 (흐름이 보이게 바쁜 구간만) */
const DRAWN: ReadonlySet<AgentKind> = new Set([...LEGEND]);

/** 같은 에이전트 로그를 다시 받아 오는 간격 */
const REFETCH_MS = 60_000;

/**
 * 스토어의 로그가 30분 창을 다 덮지 못하는 에이전트만 서버의 전체 로그를 받아 와 이벤트로 돌려준다.
 * (WS는 에이전트당 최근 100개만 보낸다)
 */
function useFullLogs(agents: Record<string, AgentState>, now: number): AgentEvent[] {
  const [fetched, setFetched] = useState<Record<string, { at: number; log: AgentEvent[] }>>({});
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    for (const a of Object.values(agents)) {
      if (!needsFullLog(a, now) || inFlight.current.has(a.id)) continue;
      const prev = fetched[a.id];
      if (prev && now - prev.at < REFETCH_MS) continue;
      inFlight.current.add(a.id);
      void fetchAgentLog(a.id, now - LANE_WINDOW_MS).then((log) => {
        inFlight.current.delete(a.id);
        // 실패해도 시각은 남겨 REFETCH_MS 동안 다시 묻지 않는다
        if (mounted.current) setFetched((s) => ({ ...s, [a.id]: { at: Date.now(), log: log ?? s[a.id]?.log ?? [] } }));
      });
    }
  }, [agents, now, fetched]);
  return useMemo(() => Object.entries(fetched).flatMap(([id, f]) => (id in agents ? f.log : [])), [fetched, agents]);
}

interface Hover {
  lane: Lane;
  seg: Segment;
}

/** 최근 30분 에이전트별 상태 막대. 막대에 올리면 그때 하던 일을 보여 준다. */
export function Swimlanes({ agents, events, now, onOpen }: { agents: Record<string, AgentState>; events: AgentEvent[]; now: number; onOpen: (id: string) => void }) {
  const extra = useFullLogs(agents, now);
  const all = useMemo(() => (extra.length > 0 ? [...extra, ...events] : events), [extra, events]);
  const { lanes, quiet } = useMemo(() => buildLanes(agents, all, now), [agents, all, now]);
  const [hover, setHover] = useState<Hover | null>(null);
  const from = now - LANE_WINDOW_MS;
  const pct = (t: number) => ((t - from) / LANE_WINDOW_MS) * 100;

  return (
    <div className="lanes">
      <div className="lanes-legend" aria-hidden>
        {LEGEND.map((k) => (
          <span key={k}>
            <i style={{ background: cssColor(STATUS_COLORS[k]) }} />
            {STATUS_LABELS[k]}
          </span>
        ))}
      </div>
      {lanes.length === 0 ? (
        <p className="lanes-empty">{t('lanes.empty')}</p>
      ) : (
        <div className="lanes-body" onMouseLeave={() => setHover(null)}>
          {lanes.map((lane) => (
            <div key={lane.agentId} className="lane">
              <button className="lane-name" onClick={() => onOpen(lane.agentId)} title={`${lane.name} (${lane.office.name})`}>
                {lane.name}
              </button>
              <div className="lane-track">
                {lane.segments
                  .filter((s) => DRAWN.has(s.kind))
                  .map((s) => (
                    <span
                      key={s.start}
                      className={`seg ${hover?.seg === s ? 'on' : ''}`}
                      style={{ left: `${pct(s.start)}%`, width: `max(2px, ${pct(s.end) - pct(s.start)}%)`, background: cssColor(STATUS_COLORS[s.kind]) }}
                      onMouseEnter={() => setHover({ lane, seg: s })}
                      title={`${clock(s.start)}–${clock(s.end)} ${STATUS_LABELS[s.kind]}${s.detail ? `: ${detailText(s.detail)}` : ''}`}
                    />
                  ))}
              </div>
            </div>
          ))}
          <div className="lane axis" aria-hidden>
            <span className="lane-name" />
            <div className="lane-track">
              {TICKS.map((m) => (
                <span key={m} className="tick" style={{ left: `${pct(now - m * 60_000)}%` }}>
                  {m === 0 ? t('lanes.now') : t('time.ago', { d: t('time.min', { n: m }) })}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
      <div className="lanes-readout" aria-live="polite">
        {hover ? (
          <>
            <b>{hover.lane.name}</b> {clock(hover.seg.start)}–{clock(hover.seg.end)} <span style={{ color: cssColor(STATUS_COLORS[hover.seg.kind]) }}>{STATUS_LABELS[hover.seg.kind]}</span>
            {hover.seg.detail && <span className="muted"> {detailText(hover.seg.detail)}</span>}
          </>
        ) : (
          <span className="muted">{t('lanes.hint')}{quiet > 0 && ` ${t('lanes.quiet', { n: quiet })}`}</span>
        )}
      </div>
    </div>
  );
}
