import type { Gate } from '@oma/shared';
import { t } from '../i18n/index.ts';

/**
 * qa-42 N4: where a gate's work goes, in plain words. A merge into the project reads "합칠 작업 → 프로젝트"
 * (not "oma/integration → main"); push and PR gates keep their branch names (the remote needs them)
 */
export function gateRoute(g: Pick<Gate, 'kind' | 'detail'>): string | undefined {
  if (!g.detail) return undefined;
  return g.kind === 'merge-main' ? t('gate.routeMerge') : `${g.detail.from} → ${g.detail.to}`;
}
