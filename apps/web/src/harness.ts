import { isOpenConflict, type Conflict, type HarnessLang, type RoleDef, type RoleGitPerm } from '@oma/shared';
import { labelList, labels, selfName, t } from './i18n/index.ts';

/** 하네스 온보딩 (순수 함수) */

export const ONBOARD_STEPS = labelList(['hx.stepAbout', 'hx.stepLang', 'hx.stepPrefix', 'hx.stepTest', 'hx.stepBudget', 'hx.stepRoles', 'hx.stepConsent']);

export const LANG_OPTIONS: { value: string; label: string }[] = [
  { value: 'ko', label: selfName('ko') },
  { value: 'en', label: selfName('en') },
];

/** 예산 입력 → USD. 빈 칸 = null(상한 없음), 숫자가 아니거나 0 이하 = undefined(오류) */
export function parseBudget(text: string): number | null | undefined {
  const t = text.trim().replace(/^\$/, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export const GIT_LABEL: Record<RoleGitPerm, string> = labels({ none: 'hx.gitNone', read: 'hx.gitRead', write: 'hx.gitWrite' });

/** 프리셋 미리보기 (서버 presets.ts와 같은 값) */
export interface PresetPreview {
  name: string;
  kind: RoleDef['kind'];
  orchestrator: boolean;
  write: boolean;
  git: RoleGitPerm;
  lang: string;
  duty: string;
}

export function presetPreview(lang: HarnessLang): PresetPreview[] {
  return [
    { name: 'master', kind: 'claude', orchestrator: true, write: false, git: 'read', lang: lang.user, duty: t('hx.dutyMaster') },
    { name: 'dev', kind: 'claude', orchestrator: false, write: true, git: 'none', lang: lang.worker, duty: t('hx.dutyDev') },
    { name: 'git', kind: 'claude', orchestrator: false, write: false, git: 'write', lang: lang.worker, duty: t('hx.dutyGit') },
  ];
}

/** 권한 한 줄 요약 */
export function permSummary(p: { write: boolean; git: RoleGitPerm; paths?: string[] }): string {
  const w = p.write ? (p.paths?.length ? t('hx.writePaths', { paths: p.paths.join(', ') }) : t('hx.gitWrite')) : t('hx.readOnly');
  return `${w} · git ${GIT_LABEL[p.git]}`;
}

/** 다른 하네스와의 해결 불가 충돌 수 (작업 그래프 "충돌" 버튼·오피스 배전반 경고등) */
export const openConflictCount = (list: readonly Conflict[] | undefined): number => list?.filter(isOpenConflict).length ?? 0;
