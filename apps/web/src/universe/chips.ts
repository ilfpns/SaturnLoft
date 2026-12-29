import type { AgentKind } from '@oma/shared';
import { t, type Key } from '../i18n/index.ts';
import type { StatusGroup } from '../store.ts';

/**
 * Status chip words (brief-30 §7): one lowercase English word on KO and EN screens alike — chips, cells, tag status lines.
 * Sentences around them stay in the UI language; screen-reader labels use the UI language (`chipSr`).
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
 * agent status → chip: thinking = planning (the status word everywhere, qa-19 C1) and a busy Master = planning;
 * a resting worker with a task waiting its turn = queued
 */
export function chipOf(status: AgentKind, opts: { lead?: boolean; queued?: boolean } = {}): ChipKey {
  if (status === 'thinking') return 'planning';
  if (BUSY.has(status)) return opts.lead ? 'planning' : 'working';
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
/** "N agents" in English on every screen (project sub-labels, brief-30 §7 correction) */
export const agentsEn = (n: number): string => t(n === 1 ? 'chip.agent1' : 'chip.agentN', { n });
