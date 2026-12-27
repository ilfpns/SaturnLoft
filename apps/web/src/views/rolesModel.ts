import { roleToDraft, type RoleDraft, type RoleIssue, type RoleRow } from '@oma/shared';
import { labels, t } from '../i18n/index.ts';

/** 하네스 "역할" 탭 (순수 함수) */

export const roleBodyTemplate = (): string => t('roles.bodyTemplate');

/** 새 역할 폼 기본값 (쓰기 없는 claude 작업자) */
export function emptyDraft(lang: string): RoleDraft {
  return {
    name: '',
    kind: 'claude',
    orchestrator: false,
    permissions: { write: false, git: 'none', paths: [] },
    context: { clearAt: 50, keepForFollowUp: true },
    lang,
    result: '- Summary / Files changed / Verification / Risks',
    body: roleBodyTemplate(),
  };
}

/** 목록의 행 → 편집 폼 (파일에 오류가 있어 읽지 못한 역할은 편집 대신 파일을 직접 고친다) */
export const rowDraft = (row: RoleRow): RoleDraft | undefined => (row.role ? roleToDraft(row.role) : undefined);

/** paths 입력(쉼표·줄바꿈) → 목록 */
export const parsePaths = (text: string): string[] =>
  text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** 폼 값이 미리보기 때와 같은가 (저장 버튼은 같은 내용을 미리 본 뒤에만) */
export const sameDraft = (a: RoleDraft, b: RoleDraft): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 오류 먼저, 그다음 경고 */
export const sortIssues = (list: readonly RoleIssue[]): RoleIssue[] => [...list].sort((x, y) => (x.severity === y.severity ? 0 : x.severity === 'error' ? -1 : 1));

/** 연결된 pane 한 줄 */
export function paneLine(row: RoleRow): string {
  if (!row.panes.length) return t('roles.noPane');
  return row.panes.map((p) => `${p.name} · ${PANE_STATUS[p.status] ?? p.status}${p.paneId ? ` (${p.paneId})` : ''}`).join(', ');
}

export const PANE_STATUS: Record<string, string> = labels({ idle: 'pane.idle', working: 'pane.working', blocked: 'pane.blocked', done: 'pane.done', unknown: 'pane.unknown' });

/** pane 띄우기 버튼을 쓸 수 있나 (역할이 읽히고, 떠 있는 pane이 없고, herdr가 있을 때) */
export const canStart = (row: RoleRow, herdr: boolean): boolean => herdr && !!row.role && row.panes.length === 0;

/** 쉬운 역할 이름 (brief-10 §3-10): 리더 · 개발 · Git 관리, 그 밖에는 원래 이름 */
export function roleTitle(role: { name: string; orchestrator: boolean }): string {
  if (role.orchestrator || role.name === 'master' || role.name === 'lead') return t('ez.roleLead');
  if (role.name === 'dev' || role.name === 'developer') return t('ez.roleDev');
  if (role.name === 'git' || role.name === 'git-keeper') return t('ez.roleGit');
  return role.name;
}

type RolePerm = { orchestrator: boolean; permissions: { write: boolean; git: 'none' | 'read' | 'write' } };

/** 역할 카드 줄: 하는 일 · [코드 권한, git 권한] (권한은 작은 칩) */
export function roleParts(role: RolePerm): { duty: string; perms: [string, string] } {
  const p = role.permissions;
  const duty = role.orchestrator ? t('ez.dutyLead') : p.git === 'write' ? t('ez.dutyGit') : p.write ? t('ez.dutyDev') : t('ez.dutyRead');
  const code = p.write ? t('ez.codeWrite') : t('ez.codeRead');
  const git = p.git === 'write' ? t('ez.gitWrite') : p.git === 'read' ? t('ez.gitRead') : t('ez.gitNone');
  return { duty, perms: [code, git] };
}

/** 역할 한 줄: 무엇을 하는지 · 코드 권한 · git 권한 */
export function roleLine(role: RolePerm): string {
  const { duty, perms } = roleParts(role);
  return [duty, ...perms].join(' · ');
}
