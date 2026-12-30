import { parse, stringify } from 'yaml';
import { MODEL_RE } from './protect.ts';
import { koText, msg, ROLE_AUDIENCES, ROLE_TIERS, RUNNER_PREFS, type Msg, type RoleAudience, type RoleDef, type RoleFileInfo, type RoleGitPerm, type RoleIssue, type RoleKind, type RoleTier, type RunnerPref } from '@oma/shared';

/**
 * 역할 파일 `.oma/roles/<name>.md` = YAML frontmatter + 마크다운 본문 (plan-2 §2.1).
 * 파싱은 순수 함수: 기본값을 채우고, 문제는 (field, message)로 모은다. 모르는 키는 extra에 보존한다.
 */

const KINDS: readonly RoleKind[] = ['claude', 'codex'];
/** v2에서 작업자로 쓸 종류 */
const LATER_KINDS = ['api', 'ollama'];
const GIT_PERMS: readonly RoleGitPerm[] = ['none', 'read', 'write'];
const KNOWN = new Set(['name', 'kind', 'model', 'prefer', 'orchestrator', 'permissions', 'context', 'lang', 'result', 'runner', 'description', 'produces', 'tier', 'retireAfterIdleMin', 'audience']);
export const ROLE_NAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export const DEFAULT_CONTEXT = { clearAt: 50, keepForFollowUp: true } as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 문제 하나: 한국어 message(호환) + 메시지 코드 (웹은 지금 언어로 그린다) */
export const roleIssue = (field: string, m: Msg, severity: RoleIssue['severity']): RoleIssue => ({ field, message: koText(m), messageMsg: m, severity });

/** `---\n…\n---\n본문` 분리. frontmatter가 없으면 null */
export function splitFrontmatter(text: string): { yaml: string; body: string } | null {
  const src = text.replace(/^﻿/, '');
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(src);
  if (!m) return null;
  return { yaml: m[1] ?? '', body: (m[2] ?? '').replace(/^\r?\n/, '') };
}

export interface ParseRoleOptions {
  /** lang이 없을 때 (온보딩의 작업자 언어, 기본 en) */
  defaultLang?: string;
  /** 파일 이름 (name과 다르면 경고) */
  file?: string;
}

/** 역할 파일 텍스트 → RoleDef + 문제 목록. error가 하나라도 있으면 role은 없다 */
export function parseRole(text: string, opts: ParseRoleOptions = {}): { role?: RoleDef; issues: RoleIssue[] } {
  const issues: RoleIssue[] = [];
  const err = (field: string, m: Msg) => issues.push(roleIssue(field, m, 'error'));
  const warn = (field: string, m: Msg) => issues.push(roleIssue(field, m, 'warning'));

  const parts = splitFrontmatter(text);
  if (!parts) {
    err('', msg('rv.noFrontmatter'));
    return { issues };
  }
  let fm: unknown;
  try {
    fm = parse(parts.yaml) ?? {};
  } catch (e) {
    err('', msg('rv.yaml', { error: (e as Error).message.split('\n')[0] ?? '' }));
    return { issues };
  }
  if (!isObj(fm)) {
    err('', msg('rv.notMap'));
    return { issues };
  }

  const name = typeof fm.name === 'string' ? fm.name.trim() : '';
  if (!name) err('name', msg('val.required', { field: 'name' }));
  else if (!ROLE_NAME_RE.test(name)) err('name', msg('rv.nameFormat'));
  if (name && opts.file && opts.file.replace(/\.md$/, '') !== name) warn('name', msg('rv.fileNameMismatch', { file: opts.file, name }));

  let kind: RoleKind = 'claude';
  if (fm.kind === undefined) err('kind', msg('rv.kindRequired'));
  else if (LATER_KINDS.includes(String(fm.kind))) err('kind', msg('rv.kindLater', { kind: String(fm.kind) }));
  else if (!KINDS.includes(fm.kind as RoleKind)) err('kind', msg('rv.kindUnknown', { kind: String(fm.kind) }));
  else kind = fm.kind as RoleKind;
  // D105: planner는 계획 JSON 파일을 써야 한다 — Codex pane(읽기 전용 샌드박스)은 못 쓴다
  if (name === 'planner' && kind === 'codex') err('kind', msg('rv.plannerClaude'));

  const optStr = (key: string): string | undefined => {
    const v = fm[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string') {
      err(key, msg('val.string', { field: key }));
      return undefined;
    }
    return v.trim() || undefined;
  };
  const optBool = (field: string, v: unknown, def: boolean): boolean => {
    if (v === undefined || v === null) return def;
    if (typeof v !== 'boolean') {
      err(field, msg('val.bool', { field }));
      return def;
    }
    return v;
  };

  const model = optStr('model');
  if (model !== undefined && !MODEL_RE.test(model)) err('model', msg('rv.model', { value: model.slice(0, 80) }));
  const preferRaw = optStr('prefer');
  let prefer: RoleKind | undefined;
  if (preferRaw !== undefined) {
    if (KINDS.includes(preferRaw as RoleKind)) prefer = preferRaw as RoleKind;
    else err('prefer', msg('rv.prefer', { value: preferRaw }));
  }
  const orchestrator = optBool('orchestrator', fm.orchestrator, false);

  // permissions
  const permissions: RoleDef['permissions'] = { write: false, git: 'none', paths: [] };
  if (fm.permissions !== undefined && fm.permissions !== null) {
    if (!isObj(fm.permissions)) err('permissions', msg('rv.permissions'));
    else {
      const p = fm.permissions;
      permissions.write = optBool('permissions.write', p.write, false);
      if (p.git !== undefined && p.git !== null) {
        if (GIT_PERMS.includes(p.git as RoleGitPerm)) permissions.git = p.git as RoleGitPerm;
        else err('permissions.git', msg('rv.permGit', { value: String(p.git) }));
      }
      if (p.paths !== undefined && p.paths !== null) {
        if (Array.isArray(p.paths) && p.paths.every((x) => typeof x === 'string')) permissions.paths = p.paths as string[];
        else err('permissions.paths', msg('rv.permPaths'));
      }
      for (const k of Object.keys(p)) if (!['write', 'git', 'paths'].includes(k)) warn(`permissions.${k}`, msg('rv.unknownKey', { key: `permissions.${k}` }));
    }
  }
  if (permissions.paths.length && !permissions.write) warn('permissions.paths', msg('rv.pathsUnused'));

  // context
  const context: RoleDef['context'] = { ...DEFAULT_CONTEXT };
  if (fm.context !== undefined && fm.context !== null) {
    if (!isObj(fm.context)) err('context', msg('rv.context'));
    else {
      const c = fm.context;
      if (c.clearAt !== undefined && c.clearAt !== null) {
        if (typeof c.clearAt === 'number' && Number.isFinite(c.clearAt) && c.clearAt >= 0 && c.clearAt <= 100) context.clearAt = c.clearAt;
        else err('context.clearAt', msg('rv.clearAt'));
      }
      context.keepForFollowUp = optBool('context.keepForFollowUp', c.keepForFollowUp, DEFAULT_CONTEXT.keepForFollowUp);
    }
  }

  const lang = optStr('lang') ?? opts.defaultLang ?? 'en';
  const result = optStr('result');
  // 러너 (D51): 없으면 auto
  const runnerRaw = optStr('runner');
  let runner: RunnerPref | undefined;
  if (runnerRaw !== undefined) {
    if (RUNNER_PREFS.includes(runnerRaw as RunnerPref)) runner = runnerRaw as RunnerPref;
    else err('runner', msg('rv.runner', { value: runnerRaw }));
  }

  // plan-12 §2.1 / D44: 라우팅 설명·산출물·등급·은퇴 대기·결과 독자
  const description = optStr('description');
  const produces = optStr('produces');
  const tierRaw = optStr('tier');
  let tier: RoleTier | undefined;
  if (tierRaw !== undefined) {
    if (ROLE_TIERS.includes(tierRaw as RoleTier)) tier = tierRaw as RoleTier;
    else err('tier', msg('rv.tier', { value: tierRaw }));
  }
  const audienceRaw = optStr('audience');
  let audience: RoleAudience | undefined;
  if (audienceRaw !== undefined) {
    if (ROLE_AUDIENCES.includes(audienceRaw as RoleAudience)) audience = audienceRaw as RoleAudience;
    else err('audience', msg('rv.audience', { value: audienceRaw }));
  }
  let retireAfterIdleMin: number | undefined;
  if (fm.retireAfterIdleMin !== undefined && fm.retireAfterIdleMin !== null) {
    const v = fm.retireAfterIdleMin;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1) retireAfterIdleMin = v;
    else err('retireAfterIdleMin', msg('rv.retireAfter'));
  }

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fm)) if (!KNOWN.has(k)) extra[k] = v;

  // D105: Codex 리더는 계획을 맡지 않는다 (planner 역할로 넘어간다) — 오류가 아니라 알림
  if (orchestrator && kind === 'codex') warn('orchestrator', msg('rv.orchCodexPlanner'));
  if (issues.some((i) => i.severity === 'error')) return { issues };
  const role: RoleDef = { name, kind, orchestrator, permissions, context, lang, extra, body: parts.body };
  if (model) role.model = model;
  if (prefer) role.prefer = prefer;
  if (result) role.result = result;
  if (runner && runner !== 'auto') role.runner = runner;
  if (description) role.description = description;
  if (produces) role.produces = produces;
  if (tier) role.tier = tier;
  if (retireAfterIdleMin !== undefined) role.retireAfterIdleMin = retireAfterIdleMin;
  if (audience) role.audience = audience;
  return { role, issues };
}

/** RoleDef → 파일 텍스트 (프리셋·나중의 역할 폼). extra 키는 뒤에 그대로 붙인다 */
export function serializeRole(role: RoleDef): string {
  const fm: Record<string, unknown> = { name: role.name, kind: role.kind };
  if (role.model) fm.model = role.model;
  if (role.prefer) fm.prefer = role.prefer;
  fm.orchestrator = role.orchestrator;
  fm.permissions = { write: role.permissions.write, git: role.permissions.git, paths: role.permissions.paths };
  fm.context = { clearAt: role.context.clearAt, keepForFollowUp: role.context.keepForFollowUp };
  fm.lang = role.lang;
  if (role.result) fm.result = role.result;
  if (role.runner && role.runner !== 'auto') fm.runner = role.runner;
  if (role.tier) fm.tier = role.tier;
  if (role.description) fm.description = role.description;
  if (role.produces) fm.produces = role.produces;
  if (role.retireAfterIdleMin !== undefined) fm.retireAfterIdleMin = role.retireAfterIdleMin;
  if (role.audience) fm.audience = role.audience;
  for (const [k, v] of Object.entries(role.extra)) if (!(k in fm)) fm[k] = v;
  const body = role.body.endsWith('\n') ? role.body : `${role.body}\n`;
  return `---\n${stringify(fm, { lineWidth: 0 })}---\n${body}`;
}

/**
 * 오피스 단위 점검 (역할 사이):
 * - orchestrator: true는 최대 1개 (error)
 * - 같은 name 중복 (error)
 * - git: write 역할이 여럿이면 통합 머지 경합 (warning, plan-2 §2.3)
 */
export function checkOfficeRoles(files: readonly RoleFileInfo[]): RoleIssue[] {
  const roles = files.flatMap((f) => (f.role ? [f.role] : []));
  const out: RoleIssue[] = [];
  const orch = roles.filter((r) => r.orchestrator).map((r) => r.name);
  if (orch.length > 1) out.push(roleIssue('orchestrator', msg('rv.orchMany', { n: orch.length, list: orch.join(', ') }), 'error'));
  const seen = new Map<string, number>();
  for (const r of roles) seen.set(r.name, (seen.get(r.name) ?? 0) + 1);
  for (const [name, n] of seen) if (n > 1) out.push(roleIssue('name', msg('rv.nameDup', { name, n }), 'error'));
  const gitWrite = roles.filter((r) => r.permissions.git === 'write').map((r) => r.name);
  if (gitWrite.length > 1)
    out.push(roleIssue('permissions.git', msg('rv.gitWriteMany', { list: gitWrite.join(', ') }), 'warning'));
  return out;
}
