import type { AgentEvent, AgentKind, AgentState } from '@oma/shared';
import { koText, msg, type Msg } from '@oma/shared';

/**
 * 담당의 트랜스크립트로 본 지금 턴 (herdr idle만으로는 "끝났다"고 볼 수 없다 — 백그라운드 작업을 기다리며 idle일 수 있음):
 * - unknown: 트랜스크립트 이벤트가 없음 (예전처럼 herdr 상태만 믿는다)
 * - ended: 마지막 트랜스크립트 이벤트가 턴 끝(end_turn → done, API 오류, 세션 종료)
 * - in-turn: 마지막 이벤트가 도구·생각·쓰는 중 → 턴이 아직 안 끝남
 * - background: 끝나지 않은 백그라운드 작업이 있음 (Claude Code `run_in_background`, 완료 알림 전)
 * at = 마지막 트랜스크립트 이벤트 시각
 */
export type TurnState = { kind: 'unknown' } | { kind: 'ended' | 'in-turn'; at: number } | { kind: 'background'; at: number; ids: string[] };

/** 턴이 끝난 것으로 보는 이벤트 */
const TURN_END: ReadonlySet<AgentKind> = new Set(['done', 'error', 'offline', 'idle']);

/** in-turn이 이보다 오래됐으면 배정은 막지 않는다 (중단된 세션 등. 결과 없음 판단은 멈춤 경고가 맡는다) */
export const TURN_RECENT_MS = 10 * 60_000;

const fromTranscript = (e: AgentEvent) => typeof e.meta?.transcript === 'string';

/** 트랜스크립트 어댑터가 붙인 `meta.background` (끝나지 않은 백그라운드 작업 id) */
export function backgroundIds(agent: AgentState | undefined): string[] {
  const bg = agent?.meta?.background;
  return Array.isArray(bg) ? bg.filter((x): x is string => typeof x === 'string') : [];
}

export function turnState(agent: AgentState | undefined): TurnState {
  if (!agent) return { kind: 'unknown' };
  let last: AgentEvent | undefined;
  for (let i = agent.log.length - 1; i >= 0; i--) {
    if (fromTranscript(agent.log[i]!)) {
      last = agent.log[i];
      break;
    }
  }
  if (!last) return { kind: 'unknown' };
  const ids = backgroundIds(agent);
  if (ids.length && last.kind !== 'offline') return { kind: 'background', at: last.ts, ids };
  return { kind: TURN_END.has(last.kind) ? 'ended' : 'in-turn', at: last.ts };
}

/** 배정해도 되는가: 턴 진행 중(최근)인 담당에게는 새 지시를 보내지 않는다 */
export function midTurn(agent: AgentState | undefined, now: number): boolean {
  const t = turnState(agent);
  return t.kind === 'in-turn' && now - t.at < TURN_RECENT_MS;
}

/** 사람용 경과 시간: 1분 미만이면 초 */
export function elapsedKo(ms: number): string {
  return koText(elapsedMsg(ms));
}

/** 경과 시간 (메시지 코드) */
export function elapsedMsg(ms: number): Msg {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? msg('elapsed.sec', { n: s }) : msg('elapsed.min', { n: Math.floor(s / 60) });
}
