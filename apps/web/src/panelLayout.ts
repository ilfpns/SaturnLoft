import type { AgentUsage } from '@oma/shared';
import { t } from './i18n/index.ts';

/** 패널 "자기 폭" 기준 단계 (CSS container query와 같은 경계) */
export type PanelMode = 'narrow' | 'medium' | 'wide';
export const NARROW_MAX = 440;
export const WIDE_MIN = 760;

export function panelMode(width: number): PanelMode {
  if (width < NARROW_MAX) return 'narrow';
  if (width > WIDE_MIN) return 'wide';
  return 'medium';
}

export type TeamCol = 'name' | 'status' | 'model' | 'context' | 'tokens' | 'cost' | 'resources';

export interface TeamLayout {
  /** 좁으면 카드 목록, 아니면 표 */
  layout: 'cards' | 'table';
  /** 표에 보일 열 */
  columns: TeamCol[];
  /** 숨긴 열을 행 펼치기로 보여 줄지 */
  expandable: boolean;
}

const ALL: TeamCol[] = ['name', 'status', 'model', 'context', 'tokens', 'cost', 'resources'];

/** 패널 폭 단계 → 관제 팀 목록 모양 */
export function teamLayout(mode: PanelMode): TeamLayout {
  if (mode === 'narrow') return { layout: 'cards', columns: [], expandable: false };
  if (mode === 'medium') return { layout: 'table', columns: ['name', 'status', 'context', 'cost'], expandable: true };
  return { layout: 'table', columns: ALL, expandable: false };
}

/** 표에서 숨겨진 열 (행 펼치기 내용) */
export function hiddenColumns(l: TeamLayout): TeamCol[] {
  return l.layout === 'cards' ? [] : ALL.filter((c) => !l.columns.includes(c));
}

export interface TokenShare {
  key: 'input' | 'cacheRead' | 'cacheWrite' | 'output';
  label: string;
  value: number;
  /** 0~1, 합 1 (전부 0이면 모두 0) */
  share: number;
}

/** 입력 / 캐시읽기 / 캐시쓰기 / 출력 비율 (스택 바) */
export function tokenShares(u: Pick<AgentUsage, 'input' | 'cacheRead' | 'cacheWrite5m' | 'cacheWrite1h' | 'output'>): TokenShare[] {
  const parts: [TokenShare['key'], string, number][] = [
    ['input', t('tok.input'), u.input],
    ['cacheRead', t('tok.cacheRead'), u.cacheRead],
    ['cacheWrite', t('tok.cacheWrite'), u.cacheWrite5m + u.cacheWrite1h],
    ['output', t('tok.output'), u.output],
  ];
  const total = parts.reduce((s, [, , v]) => s + Math.max(0, v), 0);
  return parts.map(([key, label, value]) => ({ key, label, value, share: total > 0 ? Math.max(0, value) / total : 0 }));
}
