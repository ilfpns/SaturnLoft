import { stringify } from 'yaml';
import type { RoleDef, RoleFileInfo, RoleIssue, RolePreview } from '@oma/shared';
import { checkOfficeRoles, parseRole, ROLE_NAME_RE, serializeRole } from './roleFile.ts';

/**
 * 역할 폼 (앱 "역할" 탭) → `.oma/roles/<name>.md`. 검증은 파서가 한다:
 * 폼 값으로 frontmatter를 만들어 parseRole로 읽고, 읽힌 역할을 serializeRole로 다시 쓴다 (스킬·프리셋과 같은 형식).
 */

const DRAFT_KEYS = ['name', 'kind', 'model', 'prefer', 'orchestrator', 'permissions', 'context', 'lang', 'result'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 폼 본문 → 파일 텍스트(검증 전). 빈 문자열 선택 항목은 뺀다 */
function draftText(body: Record<string, unknown>): string {
  const fm: Record<string, unknown> = {};
  for (const k of DRAFT_KEYS) {
    const v = body[k];
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim() && k !== 'name')) continue;
    fm[k] = typeof v === 'string' ? v.trim() : v;
  }
  const md = typeof body.body === 'string' ? body.body : '';
  return `---\n${stringify(fm, { lineWidth: 0 })}---\n${md.endsWith('\n') || !md ? md : `${md}\n`}`;
}

export interface PreviewContext {
  /** 지금 있는 역할 파일들 */
  files: readonly RoleFileInfo[];
  /** 편집 중인 역할 이름 (없으면 새 역할) */
  editing?: string;
  /** lang 기본값 (온보딩의 작업자 언어) */
  defaultLang?: string;
}

/**
 * 폼 → 미리보기 (쓸 텍스트 + 파서 문제 + 다른 역할과의 겹침). 쓰지는 않는다.
 * 편집이면 기존 파일의 모르는 키(extra)를 보존한다.
 */
export function previewRole(body: unknown, ctx: PreviewContext): RolePreview & { role?: RoleDef } {
  if (!isObj(body)) return { file: '', text: '', issues: [{ field: '', message: '역할 내용이 필요합니다', severity: 'error' }], overlaps: [], exists: false, ok: false };
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const file = ROLE_NAME_RE.test(name) ? `.oma/roles/${name}.md` : '';
  const issues: RoleIssue[] = [];
  if (ctx.editing && name !== ctx.editing) issues.push({ field: 'name', message: `이름은 바꿀 수 없습니다 (${ctx.editing}) — 새 역할로 추가하고 이 역할을 지우세요`, severity: 'error' });
  if (body.body !== undefined && typeof body.body !== 'string') issues.push({ field: 'body', message: '본문은 문자열이어야 합니다', severity: 'error' });

  const base = ctx.files.find((f) => f.role?.name === (ctx.editing ?? name))?.role;
  const parsed = parseRole(draftText(body), { file: `${name}.md`, ...(ctx.defaultLang ? { defaultLang: ctx.defaultLang } : {}) });
  issues.push(...parsed.issues);
  let text = draftText(body);
  let role: RoleDef | undefined;
  if (parsed.role) {
    role = { ...parsed.role, extra: ctx.editing && base ? { ...base.extra } : {} };
    text = serializeRole(role);
    // 왕복 확인: 쓸 텍스트를 다시 읽어도 같은 역할이어야 한다
    const again = parseRole(text, { file: `${name}.md` });
    if (!again.role) issues.push(...again.issues.filter((i) => i.severity === 'error'));
  }
  const exists = ctx.files.some((f) => f.file === `${name}.md` || f.role?.name === name);
  if (exists && !ctx.editing) issues.push({ field: 'name', message: `역할 '${name}'이(가) 이미 있습니다 — 편집하거나 다른 이름을 쓰세요`, severity: 'error' });

  // 겹침: 이 역할을 넣은 오피스 전체로 점검하고, 이 역할이 들어간 것만
  let overlaps: RoleIssue[] = [];
  if (role) {
    const others = ctx.files.filter((f) => f.role?.name !== role.name && f.file !== `${role.name}.md`);
    overlaps = checkOfficeRoles([...others, { file: `${role.name}.md`, role, issues: [] }]).filter((i) => i.message.includes(role.name));
    if (role.permissions.write) {
      const writers = others.flatMap((f) => (f.role?.permissions.write && !f.role.permissions.paths.length ? [f.role.name] : []));
      if (writers.length && !role.permissions.paths.length)
        overlaps.push({
          field: 'permissions.write',
          message: `쓰기 역할이 이미 있습니다 (${writers.join(', ')}) — worktree를 켜지 않으면 같은 작업 트리를 함께 고칩니다 (paths로 나누면 좋습니다)`,
          severity: 'warning',
        });
    }
  }
  const ok = !!role && ![...issues, ...overlaps].some((i) => i.severity === 'error');
  return { file, text, issues, overlaps, exists, ok, ...(role ? { role } : {}) };
}
