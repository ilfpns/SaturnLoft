import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { msg, type Msg, type TeamChange } from '@oma/shared';
import { OMA_DIR, ROLE_NAME_RE } from '@oma/harness-core';
import { OMA_TEXT_MAX, readRegularText } from '@oma/harness-runtime';
import { officeKey } from './guard.ts';

/**
 * 역할 파일 지문 (sec-25 S25-2/S25-16): 앱이 쓴(또는 사용자가 받아들인) `.oma/roles/<r>.md` 전체 글(frontmatter의 model·runner 포함)을
 * 사용자 소유 `~/.oh-my-agents/role-trust/<office>/<r>.md`에 남긴다. 디스크 내용이 다르면(에이전트가 Bash로 고침 등)
 * 그 역할에는 배정·자동 시작하지 않고, 사용자가 [받아들이기] 또는 [되돌리기]를 한 번 누를 때까지 기다린다.
 * 기록이 하나도 없는 오피스(예전 오피스)는 처음 본 내용을 기록한다 (처음 사용 시 신뢰).
 */

export interface RoleChange {
  role: string;
  /** dev3-55: this role's part of the pending team change (D78) — accepting the card approves it too */
  team?: TeamChange[];
  file: string;
  /** 승인한 글 (없으면 앱이 모르는 새 역할 파일) */
  approved?: string;
  /** 지금 디스크 글 (없으면 지워짐) */
  current?: string;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class RoleTrust {
  constructor(readonly dir: string) {}

  private officeDir(root: string): string {
    return join(this.dir, officeKey(root));
  }

  private snapPath(root: string, role: string): string {
    if (!ROLE_NAME_RE.test(role)) throw new Error(`bad role name ${role}`);
    return join(this.officeDir(root), `${role}.md`);
  }

  private roleFile(root: string, role: string): string {
    return join(root, OMA_DIR, 'roles', `${role}.md`);
  }

  private async read(path: string): Promise<string | undefined> {
    try {
      return await readRegularText(path, OMA_TEXT_MAX);
    } catch {
      return undefined;
    }
  }

  private async write(path: string, text: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  }

  /** 앱이 역할 파일을 썼다(편집기·초기화) → 그 글을 승인한 것으로. text가 null이면 지움 */
  async record(root: string, role: string, text: string | null): Promise<void> {
    if (text === null) await rm(this.snapPath(root, role), { force: true });
    else await this.write(this.snapPath(root, role), text);
  }

  /** 기록이 아직 없는 오피스: 지금 역할 파일들을 그대로 기록 (처음 사용 시 신뢰) */
  private async seed(root: string): Promise<boolean> {
    const have = await readdir(this.officeDir(root)).catch(() => null);
    if (have) return false;
    const files = await readdir(join(root, OMA_DIR, 'roles')).catch(() => [] as string[]);
    await mkdir(this.officeDir(root), { recursive: true, mode: 0o700 });
    for (const f of files.filter((x) => /\.md$/.test(x)).slice(0, 64)) {
      const role = f.replace(/\.md$/, '');
      if (!ROLE_NAME_RE.test(role)) continue;
      const text = await this.read(this.roleFile(root, role));
      if (text !== undefined) await this.write(this.snapPath(root, role), text);
    }
    return true;
  }

  /** 이 역할을 막아야 하나 (사유) */
  async hold(root: string, role: string): Promise<Msg | undefined> {
    if (!ROLE_NAME_RE.test(role)) return undefined;
    if (await this.seed(root)) return undefined;
    const [approved, current] = await Promise.all([this.read(this.snapPath(root, role)), this.read(this.roleFile(root, role))]);
    if (current === undefined) return undefined; // 파일이 없으면 런타임이 "역할 파일 없음"으로
    if (approved !== undefined && sha(approved) === sha(current)) return undefined;
    return msg('task.roleChanged', { role });
  }

  /** 바뀐 역할 목록 (보기·받아들이기·되돌리기 화면) */
  async changes(root: string): Promise<RoleChange[]> {
    await this.seed(root);
    const names = new Set<string>();
    for (const f of await readdir(join(root, OMA_DIR, 'roles')).catch(() => [] as string[])) if (/\.md$/.test(f)) names.add(f.replace(/\.md$/, ''));
    for (const f of await readdir(this.officeDir(root)).catch(() => [] as string[])) if (/\.md$/.test(f)) names.add(f.replace(/\.md$/, ''));
    const out: RoleChange[] = [];
    for (const role of [...names].filter((n) => ROLE_NAME_RE.test(n)).sort()) {
      const [approved, current] = await Promise.all([this.read(this.snapPath(root, role)), this.read(this.roleFile(root, role))]);
      if (approved === current) continue;
      const c: RoleChange = { role, file: `${OMA_DIR}/roles/${role}.md` };
      if (approved !== undefined) c.approved = approved;
      if (current !== undefined) c.current = current;
      out.push(c);
    }
    return out;
  }

  /** 지금 디스크 내용을 받아들임 */
  async accept(root: string, role: string): Promise<boolean> {
    if (!ROLE_NAME_RE.test(role)) return false;
    const current = await this.read(this.roleFile(root, role));
    if (current === undefined) {
      await this.record(root, role, null);
      return true;
    }
    await this.record(root, role, current);
    return true;
  }

  /** 승인한 내용으로 되돌림 (역할 파일을 다시 씀). 승인 기록이 없으면 false */
  async restore(root: string, role: string): Promise<boolean> {
    if (!ROLE_NAME_RE.test(role)) return false;
    const approved = await this.read(this.snapPath(root, role));
    const path = this.roleFile(root, role);
    if (approved === undefined) {
      // dev3-55: a role file the app never approved (dropped on disk) — "keep the original" = no such role. Set it aside
      // (`<role>.md.rejected`, not read as a role) instead of deleting what someone wrote
      if ((await this.read(path)) === undefined) return false;
      await rename(path, `${path}.rejected`);
      return true;
    }
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, approved, { flag: 'wx' });
    await rename(tmp, path);
    return true;
  }
}
