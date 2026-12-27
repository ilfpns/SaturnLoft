import { isOpenConflict, type Conflict, type HarnessLang, type RoleDef, type RoleGitPerm } from '@oma/shared';

/** 하네스 온보딩 (순수 함수) */

export const ONBOARD_STEPS = ['언어', '접두사', '테스트 명령', '일일 예산', '시작 역할', '동의'] as const;

export const LANG_OPTIONS: { value: string; label: string }[] = [
  { value: 'ko', label: '한국어' },
  { value: 'en', label: 'English' },
];

/** 예산 입력 → USD. 빈 칸 = null(상한 없음), 숫자가 아니거나 0 이하 = undefined(오류) */
export function parseBudget(text: string): number | null | undefined {
  const t = text.trim().replace(/^\$/, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export const GIT_LABEL: Record<RoleGitPerm, string> = { none: '없음', read: '읽기', write: '쓰기' };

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
    { name: 'master', kind: 'claude', orchestrator: true, write: false, git: 'read', lang: lang.user, duty: '사용자 대화, 분해, 배정, 검토, 보고' },
    { name: 'dev', kind: 'claude', orchestrator: false, write: true, git: 'none', lang: lang.worker, duty: 'Task 1개 구현·검증' },
    { name: 'git', kind: 'claude', orchestrator: false, write: false, git: 'write', lang: lang.worker, duty: 'worktree·브랜치·커밋·통합 머지 (push는 승인 후)' },
  ];
}

/** 권한 한 줄 요약 */
export function permSummary(p: { write: boolean; git: RoleGitPerm; paths?: string[] }): string {
  const w = p.write ? (p.paths?.length ? `쓰기(${p.paths.join(', ')})` : '쓰기') : '읽기 전용';
  return `${w} · git ${GIT_LABEL[p.git]}`;
}

/** 다른 하네스와의 해결 불가 충돌 수 (작업 그래프 "충돌" 버튼·오피스 배전반 경고등) */
export const openConflictCount = (list: readonly Conflict[] | undefined): number => list?.filter(isOpenConflict).length ?? 0;
