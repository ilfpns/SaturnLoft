import { isOpenConflict, type Conflict, type HarnessLang, type HarnessRoleSet, type RoleDef, type RoleGitPerm } from '@oma/shared';
import { labelList, labels, selfName, t, type Key } from './i18n/index.ts';

/** 하네스 온보딩 (순수 함수) */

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

export function presetPreview(lang: HarnessLang, set: HarnessRoleSet = 'preset'): PresetPreview[] {
  if (set === 'empty') return [];
  const all: PresetPreview[] = [
    { name: 'master', kind: 'claude', orchestrator: true, write: false, git: 'read', lang: lang.user, duty: t('hx.dutyMaster') },
    { name: 'dev', kind: 'claude', orchestrator: false, write: true, git: 'none', lang: lang.worker, duty: t('hx.dutyDev') },
    { name: 'git', kind: 'claude', orchestrator: false, write: false, git: 'write', lang: lang.worker, duty: t('hx.dutyGit') },
  ];
  return set === 'small' ? all.filter((r) => r.name !== 'git') : all;
}

/** onb-3 U9: the team in plain words — "리더(Master) · 개발 · Git 담당", not oma-master, oma-dev, oma-git */
export function teamLabels(names: readonly string[]): string {
  const key: Record<string, Key> = { master: 'hx.roleLead', dev: 'hx.roleDev', git: 'hx.roleGit' };
  return names.map((n) => (key[n] ? t(key[n]) : n)).join(' · ');
}

// ─── 3단계 설정 (brief-10 §3-11): 소개·herdr 확인 → 팀 고르기 → 확인 ───

export const WIZARD_STEPS = labelList(['hx.wStepAbout', 'hx.wStepTeam', 'hx.wStepConfirm']);

/** 팀 프리셋 (추천이 기본). plan-16 Q1: 추천 = 혼자 하는 개발자 (Master + 개발 1명, 승인 적음) */
export const DEFAULT_ROLE_SET: HarnessRoleSet = 'small';
export const TEAM_PRESETS: readonly { id: HarnessRoleSet; size: number; title: string; body: string }[] = (
  [
    ['small', 2, 'hx.teamSmall', 'hx.teamSmallBody'],
    ['preset', 3, 'hx.teamRec', 'hx.teamRecBody'],
    ['empty', 0, 'hx.teamEmpty', 'hx.teamEmptyBody'],
  ] as const
).map(([id, size, title, body]) => ({
  id,
  size,
  get title() {
    return t(title);
  },
  get body() {
    return t(body);
  },
}));

/** 고급 설정 접힘 줄에 보일 지금 값: "언어(English) · 이름(my-app) · 테스트(npm test) · 하루 예산 (없음)" */
export function advancedSummary(v: { lang: HarnessLang; prefix: string; testCommand: string; budget: number | null | undefined }): string {
  return [
    t('hx.advLang', { v: v.lang.user === 'ko' || v.lang.user === 'en' ? selfName(v.lang.user) : v.lang.user }),
    t('hx.advName', { v: v.prefix || '…' }),
    t('hx.advTest', { v: v.testCommand || t('hx.gitNone') }),
    t('hx.advBudget', { v: v.budget === undefined ? '?' : v.budget === null ? t('hx.gitNone') : `$${v.budget}` }),
  ].join(' · ');
}

/** 권한 한 줄 요약 */
export function permSummary(p: { write: boolean; git: RoleGitPerm; paths?: string[] }): string {
  const w = p.write ? (p.paths?.length ? t('hx.writePaths', { paths: p.paths.join(', ') }) : t('hx.gitWrite')) : t('hx.readOnly');
  return `${w} · git ${GIT_LABEL[p.git]}`;
}

/** 다른 하네스와의 해결 불가 충돌 수 (작업 그래프 "충돌" 버튼·오피스 배전반 경고등) */
export const openConflictCount = (list: readonly Conflict[] | undefined): number => list?.filter(isOpenConflict).length ?? 0;
