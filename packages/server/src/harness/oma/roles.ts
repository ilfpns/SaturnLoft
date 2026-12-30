import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { koText, msg, type HarnessStatus, type OfficeRoles, type PaneStartPlan, type PaneStartResult, type RoleDef, type RolePane, type RolePreview, type RoleRow } from '@oma/shared';
import { isRoleAgent, OMA_DIR, parseRole, previewRole, ROLE_NAME_RE } from '@oma/harness-core';
import type { ScanPane } from '@oma/conflict-scanner';
import { herdrErrorMsg, type PaneStarter } from './paneStart.ts';
import { isOmaError, omaError, type OmaError } from './service.ts';

/**
 * 하네스 "역할" 탭: 목록(+연결된 pane), 폼 미리보기·저장·삭제, pane 띄우기.
 * 쓰는 곳: `.oma/roles/<name>.md`뿐. 바뀌면 onChange(→ 충돌 점검).
 */

export interface RoleServiceOptions {
  status: (officeId: string) => Promise<HarnessStatus | OmaError>;
  panes?: () => readonly ScanPane[];
  /** herdr가 없으면 undefined (pane 띄우기 불가) */
  starter?: PaneStarter;
  onChange?: (officeId: string) => void;
  /** 손으로 띄운 담당 → 핸드셰이크 (AutoStarter.adopt) */
  onStarted?: (officeId: string, prefix: string, role: RoleDef, root: string, r: PaneStartResult) => void;
  /** 앱이 역할 파일을 썼다·지웠다 → 승인한 내용으로 기록 (sec-25 S25-2, RoleTrust) */
  onRoleWritten?: (root: string, role: string, text: string | null) => Promise<void>;
  /**
   * dev3-52 (qa-31 #8): the user added / removed roles in the Team roles editor (local CSRF routes only) → the approved team
   * (D78) follows, like a chat-accepted role. Roles that appear on disk any other way still ask
   */
  onTeamEdited?: (officeId: string, change: { added: string[]; removed: string[] }) => Promise<void>;
  /** dev3-54 (qa-33 B1): this role got more power since the team was approved (D78) → its pane waits for that approval */
  teamHolds?: (officeId: string, role: string) => Promise<boolean>;
  /** dev3-54 (qa-33 N2): live panes of deleted roles, listed so they can be closed once idle */
  retired?: (officeId: string) => Promise<NonNullable<OfficeRoles['retired']>>;
}

type Ready = { status: HarnessStatus & { config: NonNullable<HarnessStatus['config']> } };

export class RoleService {
  constructor(private readonly opts: RoleServiceOptions) {}

  private async ready(officeId: string): Promise<Ready | OmaError> {
    const s = await this.opts.status(officeId);
    if (isOmaError(s)) return s;
    if (!s.config) return omaError(409, msg('oma.notInit'));
    return { status: s as Ready['status'] };
  }

  private panesFor(prefix: string, role: string, names: readonly string[]): RolePane[] {
    return (this.opts.panes?.() ?? []).flatMap((p): RolePane[] => {
      if (!p.name || !isRoleAgent(p.name, prefix, role, names)) return [];
      const pane: RolePane = { name: p.name, status: p.status ?? 'unknown' };
      if (p.paneId) pane.paneId = p.paneId;
      if (p.agent) pane.agent = p.agent;
      return [pane];
    });
  }

  async list(officeId: string): Promise<OfficeRoles | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    const { status } = r;
    const names = status.roles.flatMap((f) => (f.role ? [f.role.name] : []));
    const roles: RoleRow[] = status.roles.map((f) => ({ ...f, panes: f.role ? this.panesFor(status.config.prefix, f.role.name, names) : [] }));
    const retired = (await this.opts.retired?.(officeId).catch(() => [])) ?? [];
    return { prefix: status.config.prefix, roles, officeIssues: status.officeIssues, herdr: !!this.opts.starter, ...(retired.length ? { retired } : {}) };
  }

  async preview(officeId: string, body: unknown, editing?: string): Promise<RolePreview | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    if (editing && !r.status.roles.some((f) => f.role?.name === editing)) return omaError(404, msg('role.missing', { name: editing }));
    const { role: _role, ...p } = previewRole(body, { files: r.status.roles, ...(editing ? { editing } : {}), defaultLang: r.status.config.lang.worker });
    return p;
  }

  /** 저장 (새 역할: 파일이 있으면 거절 / 편집: 같은 파일을 덮어씀). 미리보기와 같은 검사를 통과해야 한다 */
  async save(officeId: string, body: unknown, editing?: string): Promise<RolePreview | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    const files = r.status.roles;
    const current = editing ? files.find((f) => f.role?.name === editing) : undefined;
    if (editing && !current) return omaError(404, msg('role.missing', { name: editing }));
    const p = previewRole(body, { files, ...(editing ? { editing } : {}), defaultLang: r.status.config.lang.worker });
    const { role, ...out } = p;
    if (!p.ok || !role) return { error: [...p.issues, ...p.overlaps].filter((i) => i.severity === 'error').map((i) => i.message).join(' / ') || koText(msg('role.cantSave')), status: 400 };
    const file = current?.file ?? `${role.name}.md`;
    try {
      await writeFile(join(r.status.root, OMA_DIR, 'roles', file), p.text, { flag: editing ? 'w' : 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return omaError(409, msg('role.fileExists', { file }));
      throw e;
    }
    await this.opts.onRoleWritten?.(r.status.root, file.replace(/\.md$/, ''), p.text);
    // a name that wasn't a role before = the user added it here (edits can't rename — rv.noRename; `removed` is only a safeguard)
    if (!files.some((f) => f.role?.name === role.name)) {
      const removed = editing && editing !== role.name ? [editing] : [];
      await this.opts.onTeamEdited?.(officeId, { added: [role.name], removed }).catch(() => undefined);
    }
    this.opts.onChange?.(officeId);
    return { ...out, file: `${OMA_DIR}/roles/${file}`, exists: true };
  }

  /**
   * 서버가 만든 역할 파일 (NS1b D116 — Master 제안에서, 카탈로그 base로): 새 파일만(`wx`), 역할 검사를 통과해야 한다.
   * 앱이 쓴 것이라 역할 지문에 기록한다 (밖에서 바뀐 것으로 보류되지 않게)
   */
  async createFromText(officeId: string, name: string, text: string): Promise<{ file: string } | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    if (!ROLE_NAME_RE.test(name)) return omaError(400, msg('role.missing', { name }));
    if (r.status.roles.some((f) => f.role?.name === name || f.file === `${name}.md`)) return omaError(409, msg('role.fileExists', { file: `${name}.md` }));
    const parsed = parseRole(text, { file: `${name}.md`, defaultLang: r.status.config.lang.worker });
    if (!parsed.role || parsed.issues.some((i) => i.severity === 'error')) return omaError(400, msg('role.cantSave'));
    const file = `${name}.md`;
    try {
      await mkdir(join(r.status.root, OMA_DIR, 'roles'), { recursive: true });
      await writeFile(join(r.status.root, OMA_DIR, 'roles', file), text, { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return omaError(409, msg('role.fileExists', { file }));
      throw e;
    }
    await this.opts.onRoleWritten?.(r.status.root, name, text);
    this.opts.onChange?.(officeId);
    return { file: `${OMA_DIR}/roles/${file}` };
  }

  async remove(officeId: string, name: string): Promise<{ removed: string } | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    // 깨진 파일도 지울 수 있게 파일 이름으로도 찾는다
    const f = r.status.roles.find((x) => x.role?.name === name) ?? r.status.roles.find((x) => x.file === `${name}.md`);
    if (!f || !/^[a-z0-9][a-z0-9._-]*\.md$/i.test(f.file)) return omaError(404, msg('role.missing', { name }));
    await unlink(join(r.status.root, OMA_DIR, 'roles', f.file));
    await this.opts.onRoleWritten?.(r.status.root, f.file.replace(/\.md$/, ''), null).catch(() => undefined);
    if (f.role) await this.opts.onTeamEdited?.(officeId, { added: [], removed: [f.role.name] }).catch(() => undefined);
    this.opts.onChange?.(officeId);
    return { removed: `${OMA_DIR}/roles/${f.file}` };
  }

  private async target(officeId: string, name: string): Promise<{ officeId: string; root: string; prefix: string; role: RoleDef } | OmaError> {
    if (!this.opts.starter) return omaError(503, msg('role.noHerdr'));
    if (!ROLE_NAME_RE.test(name)) return omaError(404, msg('role.missing', { name }));
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    const role = r.status.roles.find((f) => f.role?.name === name)?.role;
    if (!role) return omaError(404, msg('role.missingOrBroken', { name }));
    return { officeId, root: r.status.root, prefix: r.status.config.prefix, role };
  }

  async startPlan(officeId: string, name: string): Promise<PaneStartPlan | OmaError> {
    const t = await this.target(officeId, name);
    if (isOmaError(t)) return t;
    try {
      return await this.opts.starter!.plan(t);
    } catch (e) {
      return omaError(502, msg('role.herdrReadFailed', { error: herdrErrorMsg(e) }));
    }
  }

  async start(officeId: string, name: string): Promise<PaneStartResult | OmaError> {
    const t = await this.target(officeId, name);
    if (isOmaError(t)) return t;
    if (await this.opts.teamHolds?.(officeId, t.role.name).catch(() => false)) return omaError(409, msg('auto.teamPending', { roles: t.role.name }));
    try {
      const r = await this.opts.starter!.start(t);
      if (!isOmaError(r)) this.opts.onStarted?.(officeId, t.prefix, t.role, t.root, r);
      return r;
    } catch (e) {
      return omaError(502, msg('role.herdrCallFailed', { error: herdrErrorMsg(e) }));
    }
  }
}
