import { useMemo, useState } from 'react';
import type { AgentEvent, AgentKind, AgentState } from '@oma/shared';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../../office/palette.ts';
import { clock } from '../../time.ts';
import { buildLanes, LANE_WINDOW_MS, type Lane, type Segment } from '../swimlane.ts';

const LEGEND: AgentKind[] = ['thinking', 'tool', 'writing', 'waiting-user', 'error', 'done'];
const TICKS = [30, 20, 10, 0];

/** 쉬는 상태는 막대를 그리지 않는다 (흐름이 보이게 바쁜 구간만) */
const DRAWN: ReadonlySet<AgentKind> = new Set([...LEGEND]);

interface Hover {
  lane: Lane;
  seg: Segment;
}

/** 최근 30분 에이전트별 상태 막대. 막대에 올리면 그때 하던 일을 보여 준다. */
export function Swimlanes({ agents, events, now, onOpen }: { agents: Record<string, AgentState>; events: AgentEvent[]; now: number; onOpen: (id: string) => void }) {
  const { lanes, quiet } = useMemo(() => buildLanes(agents, events, now), [agents, events, now]);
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
        <p className="lanes-empty">최근 30분 동안 일한 에이전트가 없습니다.</p>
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
                      title={`${clock(s.start)}–${clock(s.end)} ${STATUS_LABELS[s.kind]}${s.detail ? `: ${s.detail}` : ''}`}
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
                  {m === 0 ? '지금' : `${m}분 전`}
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
            {hover.seg.detail && <span className="muted"> {hover.seg.detail}</span>}
          </>
        ) : (
          <span className="muted">막대에 올리면 그때 하던 일이 보입니다.{quiet > 0 && ` 조용했던 에이전트 ${quiet}명은 숨겼습니다.`}</span>
        )}
      </div>
    </div>
  );
}
