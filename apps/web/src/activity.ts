import { ADAPTER_DETAIL, type AgentEvent, type AgentState } from '@oma/shared';
import { toneOf, type Tone } from './components/ui.tsx';
import { STATUS_LABELS } from './office/palette.ts';
import { detailText } from './i18n/index.ts';

/**
 * 오피스 활동 기록 (brief-13 §3-1 기록 바 · §3-4 기록 보기, 순수 함수).
 * 에이전트마다 가진 최근 로그 + 연결 뒤 받은 이벤트를 합쳐 최신부터. 같은 에이전트·시각·상태는 한 줄.
 */

export interface ActivityRow {
  key: string;
  ts: number;
  agentId: string;
  name: string;
  tone: Tone;
  text: string;
}

export function officeActivity(agents: Record<string, AgentState>, events: readonly AgentEvent[], limit = 100): ActivityRow[] {
  const seen = new Set<string>();
  const rows: ActivityRow[] = [];
  const push = (e: AgentEvent) => {
    const a = agents[e.agentId];
    if (!a || e.mode === 'meta') return;
    const key = `${e.agentId}|${e.ts}|${e.kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ key, ts: e.ts, agentId: e.agentId, name: a.name, tone: toneOf(e.kind), text: detailText(e.detail) || STATUS_LABELS[e.kind] });
  };
  for (const a of Object.values(agents)) for (const e of a.log) push(e);
  for (const e of events) push(e);
  rows.sort((x, y) => y.ts - x.ts);
  return rows.slice(0, limit);
}

const WAIT_DETAILS: ReadonlySet<string> = new Set([ADAPTER_DETAIL.herdrBlocked]);

/**
 * dev2-54 (qa-37 O2): the activity bar's one line. A "waiting" row for an agent that isn't waiting any more (it was answered
 * or refused) gives way to what the agent is doing now, at the time that state began
 */
export function latestLine(rows: readonly ActivityRow[], agents: Record<string, AgentState>): ActivityRow | undefined {
  const row = rows[0];
  const a = row ? agents[row.agentId] : undefined;
  if (!row || !a || row.tone !== 'wait' || a.status === 'waiting-user' || toneOf(a.status) === 'wait') return row;
  // dev-88 A7: the agent may still carry the waiting note as its detail after the answer → the state word, not "기다려요" again
  const detail = a.detail && !WAIT_DETAILS.has(a.detail) ? detailText(a.detail) : undefined;
  return { ...row, key: `${row.key}|now`, ts: Math.max(row.ts, a.statusSince ?? a.lastTs), tone: toneOf(a.status), text: detail || STATUS_LABELS[a.status] };
}

/** 상태 묶음 (대시보드 필터·하네스 없는 오피스 묶음과 같은 셋) */
export type ActivityGroup = 'attention' | 'working' | 'resting' | 'done';
/** done = finished events only (dashboard "Done today › See all", brief-27 §3-7a) */
const GROUP_TONES: Record<ActivityGroup, readonly Tone[]> = { attention: ['wait', 'err'], working: ['work', 'think'], resting: ['rest', 'done'], done: ['done'] };

/** 기록 보기 필터: 이름(에이전트 id) · 상태 묶음 (null = 전체) */
export function filterActivity(rows: readonly ActivityRow[], agentId: string | null, group: ActivityGroup | null): ActivityRow[] {
  return rows.filter((r) => (!agentId || r.agentId === agentId) && (!group || GROUP_TONES[group].includes(r.tone)));
}
