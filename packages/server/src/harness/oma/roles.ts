import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HarnessStatus, OfficeRoles, PaneStartPlan, PaneStartResult, RoleDef, RolePane, RolePreview, RoleRow } from '@oma/shared';
import { isRoleAgent } from '../runtime/assign.ts';
import type { ScanPane } from '../conflicts/types.ts';
import { OMA_DIR } from './config.ts';
import type { PaneStarter } from './paneStart.ts';
import { previewRole } from './roleForm.ts';
import { ROLE_NAME_RE } from './roleFile.ts';
import { isOmaError, type OmaError } from './service.ts';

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
}

type Ready = { status: HarnessStatus & { config: NonNullable<HarnessStatus['config']> } };

export class RoleService {
  constructor(private readonly opts: RoleServiceOptions) {}

  private async ready(officeId: string): Promise<Ready | OmaError> {
    const s = await this.opts.status(officeId);
    if (isOmaError(s)) return s;
    if (!s.config) return { error: '하네스가 초기화되지 않은 오피스입니다 (.oma/config.json 없음)', status: 409 };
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
    return { prefix: status.config.prefix, roles, officeIssues: status.officeIssues, herdr: !!this.opts.starter };
  }

  async preview(officeId: string, body: unknown, editing?: string): Promise<RolePreview | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    if (editing && !r.status.roles.some((f) => f.role?.name === editing)) return { error: `역할 '${editing}'이(가) 없습니다`, status: 404 };
    const { role: _role, ...p } = previewRole(body, { files: r.status.roles, ...(editing ? { editing } : {}), defaultLang: r.status.config.lang.worker });
    return p;
  }

  /** 저장 (새 역할: 파일이 있으면 거절 / 편집: 같은 파일을 덮어씀). 미리보기와 같은 검사를 통과해야 한다 */
  async save(officeId: string, body: unknown, editing?: string): Promise<RolePreview | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    const files = r.status.roles;
    const current = editing ? files.find((f) => f.role?.name === editing) : undefined;
    if (editing && !current) return { error: `역할 '${editing}'이(가) 없습니다`, status: 404 };
    const p = previewRole(body, { files, ...(editing ? { editing } : {}), defaultLang: r.status.config.lang.worker });
    const { role, ...out } = p;
    if (!p.ok || !role) return { error: [...p.issues, ...p.overlaps].filter((i) => i.severity === 'error').map((i) => i.message).join(' / ') || '저장할 수 없습니다', status: 400 };
    const file = current?.file ?? `${role.name}.md`;
    try {
      await writeFile(join(r.status.root, OMA_DIR, 'roles', file), p.text, { flag: editing ? 'w' : 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { error: `역할 파일 ${file}이(가) 이미 있습니다`, status: 409 };
      throw e;
    }
    this.opts.onChange?.(officeId);
    return { ...out, file: `${OMA_DIR}/roles/${file}`, exists: true };
  }

  async remove(officeId: string, name: string): Promise<{ removed: string } | OmaError> {
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    // 깨진 파일도 지울 수 있게 파일 이름으로도 찾는다
    const f = r.status.roles.find((x) => x.role?.name === name) ?? r.status.roles.find((x) => x.file === `${name}.md`);
    if (!f || !/^[a-z0-9][a-z0-9._-]*\.md$/i.test(f.file)) return { error: `역할 '${name}'이(가) 없습니다`, status: 404 };
    await unlink(join(r.status.root, OMA_DIR, 'roles', f.file));
    this.opts.onChange?.(officeId);
    return { removed: `${OMA_DIR}/roles/${f.file}` };
  }

  private async target(officeId: string, name: string): Promise<{ officeId: string; root: string; prefix: string; role: RoleDef } | OmaError> {
    if (!this.opts.starter) return { error: 'herdr를 찾을 수 없어 pane을 띄울 수 없습니다', status: 503 };
    if (!ROLE_NAME_RE.test(name)) return { error: `역할 '${name}'이(가) 없습니다`, status: 404 };
    const r = await this.ready(officeId);
    if (isOmaError(r)) return r;
    const role = r.status.roles.find((f) => f.role?.name === name)?.role;
    if (!role) return { error: `역할 '${name}'이(가) 없거나 파일에 오류가 있습니다`, status: 404 };
    return { officeId, root: r.status.root, prefix: r.status.config.prefix, role };
  }

  async startPlan(officeId: string, name: string): Promise<PaneStartPlan | OmaError> {
    const t = await this.target(officeId, name);
    if (isOmaError(t)) return t;
    try {
      return await this.opts.starter!.plan(t);
    } catch (e) {
      return { error: `herdr를 읽지 못했습니다: ${(e as Error).message}`, status: 502 };
    }
  }

  async start(officeId: string, name: string): Promise<PaneStartResult | OmaError> {
    const t = await this.target(officeId, name);
    if (isOmaError(t)) return t;
    try {
      return await this.opts.starter!.start(t);
    } catch (e) {
      return { error: `herdr 호출이 실패했습니다: ${(e as Error).message}`, status: 502 };
    }
  }
}
