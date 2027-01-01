import type { AgentKind } from '@oma/shared';
import { t, type Key } from '../i18n/index.ts';
import type { StatusGroup } from '../store.ts';

/**
 * Status chip words (brief-30 §7): one short state word for chips, cells, tag status lines. dev-85: in the UI language
 * (KO 일하는 중 / 기다리는 중 / 막힘 / 쉬는 중 / 계획 중 / 끝; EN stays lowercase English). Screen-reader labels: `chipSr`.
 */
export type ChipKey = 'working' | 'planning' | 'waiting' | 'approval' | 'failing' | 'sleeping' | 'queued' | 'done';

const WORD: Record<ChipKey, Key> = {
  working: 'chip.working',
  planning: 'chip.planning',
  waiting: 'chip.waiting',
  approval: 'chip.approval',
  failing: 'chip.failing',
  sleeping: 'chip.sleeping',
  queued: 'chip.queued',
  done: 'chip.done',
};
const SR: Record<ChipKey, Key> = {
  working: 'chipSr.working',
  planning: 'chipSr.planning',
  waiting: 'chipSr.waiting',
  approval: 'chipSr.approval',
  failing: 'chipSr.failing',
  sleeping: 'chipSr.sleeping',
  queued: 'chipSr.queued',
  done: 'chipSr.done',
};

/** status filter group → chip */
export const GROUP_CHIP: Record<StatusGroup, ChipKey> = { work: 'working', wait: 'waiting', err: 'failing', rest: 'sleeping' };

const BUSY = new Set<AgentKind>(['thinking', 'tool', 'writing']);

/**
 * agent status → chip: a busy Master (or an agent running the goal's plan task) = planning; any other busy agent = working,
 * thinking included (qa-38 A4: a worker on its task isn't "planning the work"); a resting worker with a task waiting its turn = queued
 */
export function chipOf(status: AgentKind, opts: { lead?: boolean; queued?: boolean; planTask?: boolean } = {}): ChipKey {
  if (BUSY.has(status)) return opts.lead || opts.planTask ? 'planning' : 'working';
  if (status === 'waiting-user') return 'waiting';
  if (status === 'error') return 'failing';
  if (status === 'done') return opts.queued ? 'queued' : 'done';
  return opts.queued ? 'queued' : 'sleeping';
}

export const chipWord = (k: ChipKey): string => t(WORD[k]);
/** UI-language label for screen readers ("응답 대기" / "waiting for reply") */
export const chipSr = (k: ChipKey): string => t(SR[k]);
/** UI-language label with a count ("응답 대기 2명" / "2 waiting for reply") */
export const chipSrCount = (k: ChipKey, n: number): string => t('chipSr.n', { word: chipSr(k), n });
/** "N agents" / "에이전트 N명" (project sub-labels; dev-85: the UI language) */
export const agentsEn = (n: number): string => t(n === 1 ? 'chip.agent1' : 'chip.agentN', { n });
