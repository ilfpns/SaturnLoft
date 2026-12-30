import { access, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { isMsg, koText, msg, LOUNGE_OFFICE, type Msg, type AgentOffice, type HarnessConfig, type HarnessInitRequest, type HarnessInitResult, type HarnessStatus, type PrefixCheck, type RoleDef, type RoleFileInfo } from '@oma/shared';
import type { GitRunner } from '../../git/exec.ts';
import { resolveRepo, type RepoDirs } from '../../git/collect.ts';
import { budgetError, checkOfficeRoles, checkPrefix, configPath, isOmaError, langError, OMA_DIR, omaError, parseRole, prefixError, presetRoles, serializeRole, suggestPrefix, type NamedPane, type OmaError } from '@oma/harness-core';
import { ensureExcluded, excludePath, isExcluded, OMA_MAX_ROLE_FILES, readConfig, readLock, readRegularText, writeConfig, type LockEnv } from '@oma/harness-runtime';
import { committedUnderOtherCase } from './committed.ts';

export { errBody, isOmaError, omaError, type OmaError } from '@oma/harness-core';

export interface OmaServiceOptions {
  /** 지금 있는 오피스들 */
  offices: () => AgentOffice[];
  /** rev-parse로 저장소 최상위·common dir 확인 (읽기 전용) */
  runner: GitRunner;
  /** herdr pane (접두사 중복 검사) */
  panes?: () => readonly NamedPane[];
  lockEnv?: LockEnv;
  now?: () => Date;
  /** 초기화가 쓴 역할 파일 → 승인한 내용으로 기록 (sec-25 S25-2) */
  onRoleWritten?: (root: string, role: string, text: string) => Promise<void>;
}

interface Office {
  office: AgentOffice;
  dirs: RepoDirs;
}

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

/** 저장소 파일로 짐작한 테스트 명령 (없으면 '') */
export async function suggestTestCommand(root: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readRegularText(join(root, 'package.json'))) as { scripts?: Record<string, unknown> };
    if (typeof pkg.scripts?.test === 'string') {
      if (await exists(join(root, 'pnpm-lock.yaml'))) return 'pnpm test';
      if (await exists(join(root, 'yarn.lock'))) return 'yarn test';
      if ((await exists(join(root, 'bun.lockb'))) || (await exists(join(root, 'bun.lock')))) return 'bun run test';
      return 'npm test';
    }
  } catch {
    // package.json 없음
  }
  if (await exists(join(root, 'Cargo.toml'))) return 'cargo test';
  if (await exists(join(root, 'go.mod'))) return 'go test ./...';
  return '';
}

/**
 * Is `.oma/` part of the committed tree (HEAD)? A cloned repo that ships `.oma/config.json` + `.oma/tasks/state.json`
 * would otherwise make the runtime auto-dispatch repo-authored instructions to the user's herdr agents (prompt injection
 * without any click). `.oma/` created by onboarding is never committed (exclude), so committed = untrusted.
 */
export async function omaCommitted(runner: GitRunner, root: string): Promise<boolean> {
  try {
    await runner.git(['rev-parse', '--verify', '--quiet', `HEAD:${OMA_DIR}`], { cwd: root });
    return true;
  } catch {
    // not in HEAD under that exact name — but `.OMA/` (or another spelling the file system folds to `.oma`) is the same folder (sec-7 S7-2)
    return committedUnderOtherCase(runner, root, OMA_DIR);
  }
}

export const OMA_COMMITTED_ERROR = koText(msg('oma.committed'));

/**
 * 오피스(git 저장소)마다 `.oma/` 하네스 형식을 읽고 만든다 (H1: 런타임 없음).
 * - 쓰는 곳: `.oma/` 아래와 (동의했을 때) `<git-common-dir>/info/exclude`뿐. `.gitignore`·`.claude/`는 건드리지 않는다.
 */
export class OmaService {
  constructor(private readonly opts: OmaServiceOptions) {}

  private async office(officeId: string): Promise<Office | OmaError> {
    const office = this.opts.offices().find((o) => o.id === officeId);
    if (!office) return { error: 'unknown office', status: 404 };
    if (office.id === LOUNGE_OFFICE.id || !office.path) return omaError(400, msg('oma.noRepoFolder'));
    const dirs = await resolveRepo(this.opts.runner, office.path);
    if (!dirs) return omaError(400, msg('oma.notRepoRoot'));
    return { office, dirs };
  }

  /** 런타임용: 초기화된 오피스의 저장소·설정·역할 (초기화 전이면 409) */
  async runtimeInfo(
    officeId: string,
  ): Promise<
    { root: string; config: HarnessConfig; roles: () => Promise<RoleDef[]>; roleErrors: () => Promise<string[]>; readConfig: () => Promise<HarnessConfig | null> } | OmaError
  > {
    const o = await this.office(officeId);
    if (isOmaError(o)) return o;
    const root = o.dirs.root;
    const cfg = await readConfig(root);
    if (!cfg) return omaError(409, msg('harness.none'));
    if (await omaCommitted(this.opts.runner, root)) return omaError(409, msg('oma.committed'));
    if ('error' in cfg) return cfg.errorMsg ? omaError(409, msg('join.colon', { a: '.oma/config.json', b: cfg.errorMsg })) : { error: `.oma/config.json: ${cfg.error}`, status: 409 };
    const roles = async () => (await this.readRoles(root, cfg.lang.worker)).flatMap((r) => (r.role ? [r.role] : []));
    // 예산·멈춤 기준은 바뀔 수 있어 매번 읽는다 (깨졌으면 throw → 런타임은 지난 값 유지)
    const reread = async () => {
      const c = await readConfig(root);
      if (c && 'error' in c) throw new Error(c.error);
      return c;
    };
    // 역할 파일·오피스 단위 error (경고 제외): 런타임은 있으면 배정을 멈춘다
    const roleErrors = async () => {
      const files = await this.readRoles(root, cfg.lang.worker);
      return [
        ...files.flatMap((f) => f.issues.filter((i) => i.severity === 'error').map((i) => `${f.file}${i.field ? ` ${i.field}` : ''}: ${i.message}`)),
        ...checkOfficeRoles(files).filter((i) => i.severity === 'error').map((i) => i.message),
      ];
    };
    return { root, config: cfg, roles, roleErrors, readConfig: reread };
  }

  /** `.oma/`가 HEAD에 커밋돼 있나 (런타임이 돌고 있는 동안에도 확인 — M8) */
  committed(root: string): Promise<boolean> {
    return omaCommitted(this.opts.runner, root);
  }

  async status(officeId: string): Promise<HarnessStatus | OmaError> {
    const o = await this.office(officeId);
    return isOmaError(o) ? o : this.read(o);
  }

  /**
   * GET /harness: status(), but a folder that can't hold a harness is an expected state there, not an error (qa-25 N2) —
   * 200 with `notRepo` (and `repoTop` when it's a subfolder of a repository) so the Tasks view says so without a failed request.
   * Other errors (unknown office, the lounge) stay errors; init·prefix-check keep the 400
   */
  async view(officeId: string): Promise<HarnessStatus | OmaError> {
    const o = await this.office(officeId);
    if (!isOmaError(o)) return this.read(o);
    const path = this.opts.offices().find((x) => x.id === officeId)?.path;
    if (o.errorMsg?.code !== 'oma.notRepoRoot' || !path) return o;
    const top = await this.opts.runner
      .git(['rev-parse', '--show-toplevel'], { cwd: path })
      .then((out) => out.trim())
      .catch(() => '');
    return {
      root: path,
      initialized: false,
      notRepo: top ? 'subfolder' : 'none',
      ...(top ? { repoTop: top } : {}),
      roles: [],
      officeIssues: [],
      lock: null,
      excludeRegistered: false,
      suggestedPrefix: '',
      suggestedTestCommand: '',
    };
  }

  private async read({ office, dirs }: Office): Promise<HarnessStatus> {
    const root = dirs.root;
    const cfg = await readConfig(root);
    const config = cfg && !('error' in cfg) ? cfg : undefined;
    const roles = await this.readRoles(root, config?.lang.worker);
    const [lock, excludeRegistered, suggestedTestCommand] = await Promise.all([readLock(root, this.opts.lockEnv), isExcluded(dirs.commonDir), suggestTestCommand(root)]);
    const status: HarnessStatus = {
      root,
      initialized: cfg !== null,
      roles,
      officeIssues: checkOfficeRoles(roles),
      lock,
      excludeRegistered,
      suggestedPrefix: config?.prefix ?? (await this.prefixFor(office, dirs)).suggestion,
      suggestedTestCommand,
    };
    if (config) status.config = config;
    if (cfg !== null && (await omaCommitted(this.opts.runner, root))) status.committed = true;
    if (cfg && 'error' in cfg) {
      status.configError = cfg.error;
      if (cfg.errorMsg) status.configErrorMsg = cfg.errorMsg;
    }
    return status;
  }

  private async readRoles(root: string, defaultLang: string | undefined): Promise<RoleFileInfo[]> {
    const dir = join(root, OMA_DIR, 'roles');
    let names: string[];
    try {
      // at most OMA_MAX_ROLE_FILES (sec-24 S24-1: thousands of committed symlinks must not multiply the reads)
      names = (await readdir(dir)).filter((n) => n.endsWith('.md')).sort().slice(0, OMA_MAX_ROLE_FILES);
    } catch {
      return [];
    }
    return Promise.all(
      names.map(async (file): Promise<RoleFileInfo> => {
        try {
          const text = await readRegularText(join(dir, file));
          const { role, issues } = parseRole(text, { file, ...(defaultLang ? { defaultLang } : {}) });
          return role ? { file, role, issues } : { file, issues };
        } catch (e) {
          return { file, issues: [{ field: '', message: (e as Error).message, severity: 'error' }] };
        }
      }),
    );
  }

  /** 다른 오피스(저장소)의 `.oma/config.json` 접두사 */
  private async otherPrefixes(root: string): Promise<{ prefix: string; root: string }[]> {
    const paths = new Set(this.opts.offices().flatMap((o) => (o.path && o.path !== root ? [o.path] : [])));
    const out = await Promise.all(
      [...paths].map(async (p) => {
        const c = await readConfig(p);
        return c && !('error' in c) ? [{ prefix: c.prefix, root: p }] : [];
      }),
    );
    return out.flat();
  }

  private async prefixFor(office: AgentOffice, dirs: RepoDirs, prefix?: string): Promise<PrefixCheck> {
    const world = { root: dirs.root, panes: this.opts.panes?.() ?? [], others: await this.otherPrefixes(dirs.root) };
    return checkPrefix(prefix ?? suggestPrefix(office.name || basename(dirs.root)), world);
  }

  async prefixCheck(officeId: string, prefix: string): Promise<PrefixCheck | OmaError> {
    const o = await this.office(officeId);
    return isOmaError(o) ? o : this.prefixFor(o.office, o.dirs, prefix);
  }

  /**
   * `.oma/{config.json,roles/,tasks/}` 생성 (+ 프리셋 역할, + 동의하면 exclude).
   * config.json이 이미 있으면 force 없이는 409. 역할 파일은 force여도 덮어쓰지 않는다.
   */
  async init(officeId: string, body: unknown): Promise<HarnessInitResult | OmaError> {
    const req = parseInit(body);
    if (isMsg(req)) return omaError(400, req);
    const o = await this.office(officeId);
    if (isOmaError(o)) return o;
    const root = o.dirs.root;
    if (!req.force && (await exists(configPath(root)))) return omaError(409, msg('oma.alreadyInit'));
    const check = await this.prefixFor(o.office, o.dirs, req.prefix);
    if (!check.ok) return check.errorMsg ? omaError(409, check.errorMsg) : omaError(409, msg('oma.prefixTaken', { prefix: req.prefix, takenBy: check.takenBy ?? '', suggestion: check.suggestion }));

    const created: string[] = [];
    const skipped: string[] = [];
    for (const d of [OMA_DIR, `${OMA_DIR}/roles`, `${OMA_DIR}/tasks`]) {
      if (await exists(join(root, d))) skipped.push(`${d}/`);
      else {
        await mkdir(join(root, d), { recursive: true });
        created.push(`${d}/`);
      }
    }
    const config: HarnessConfig = {
      prefix: req.prefix,
      ...(req.prefixPinned ? { prefixPinned: true } : {}),
      testCommand: req.testCommand,
      dailyBudgetUsd: req.dailyBudgetUsd,
      lang: req.lang,
      hooksConsent: req.hooksConsent,
      createdAt: (this.opts.now?.() ?? new Date()).toISOString(),
      version: 1,
    };
    await writeConfig(root, config);
    created.push(`${OMA_DIR}/config.json`);

    if (req.roleSet !== 'empty') {
      for (const role of presetRoles(req.lang, req.roleSet)) {
        const rel = `${OMA_DIR}/roles/${role.name}.md`;
        try {
          const text = serializeRole(role);
          await writeFile(join(root, rel), text, { flag: 'wx' });
          await this.opts.onRoleWritten?.(root, role.name, text);
          created.push(rel);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
          skipped.push(rel);
        }
      }
    }
    if (req.addExclude) {
      // 다른 항목처럼 저장소 기준 상대 경로로 (`.git/info/exclude`). 연결된 worktree라 밖에 있으면 절대 경로
      const abs = excludePath(o.dirs.commonDir);
      const rel = relative(root, abs);
      ((await ensureExcluded(o.dirs.commonDir)) ? created : skipped).push(rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : abs);
    }
    return { created, skipped, status: await this.read(o) };
  }
}

/** 요청 본문 검증. 틀리면 이유 문자열 */
export function parseInit(body: unknown): HarnessInitRequest | Msg {
  if (typeof body !== 'object' || body === null) return msg('val.bodyObject');
  const b = body as Record<string, unknown>;
  const bad =
    prefixError(b.prefix) ??
    (typeof b.testCommand !== 'string' ? msg('val.string', { field: 'testCommand' }) : undefined) ??
    budgetError(b.dailyBudgetUsd ?? null) ??
    langError(b.lang) ??
    (b.roleSet !== 'preset' && b.roleSet !== 'small' && b.roleSet !== 'empty' ? msg('cfg.roleSet') : undefined) ??
    (typeof b.addExclude !== 'boolean' ? msg('val.bool', { field: 'addExclude' }) : undefined) ??
    (b.hooksConsent !== undefined && typeof b.hooksConsent !== 'boolean' ? msg('val.bool', { field: 'hooksConsent' }) : undefined) ??
    (b.prefixPinned !== undefined && typeof b.prefixPinned !== 'boolean' ? msg('val.bool', { field: 'prefixPinned' }) : undefined);
  if (bad) return bad;
  const lang = b.lang as HarnessInitRequest['lang'];
  const req: HarnessInitRequest = {
    prefix: b.prefix as string,
    testCommand: (b.testCommand as string).trim(),
    dailyBudgetUsd: (b.dailyBudgetUsd as number | null | undefined) ?? null,
    lang: { user: lang.user, worker: lang.worker },
    roleSet: b.roleSet as HarnessInitRequest['roleSet'],
    addExclude: b.addExclude as boolean,
    hooksConsent: b.hooksConsent === true,
  };
  if (b.force === true) req.force = true;
  if (b.prefixPinned === true) req.prefixPinned = true;
  return req;
}
