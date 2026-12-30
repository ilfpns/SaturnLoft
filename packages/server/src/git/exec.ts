import { execFile } from 'node:child_process';
import { appendFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CommandFailed } from '@oma/harness-core';

/**
 * git/gh 명령 화이트리스트.
 * - 1단계(모니터링, `git()`·`gh()`): 저장소를 바꾸는 명령은 실행하지 않는다 — `fetch`도 하지 않는다.
 * - 2단계(안전 조작, `gitWrite()`·`ghWrite()`): fetch·switch·add·restore --staged·commit·push·gh pr create의 정해진 형태만.
 * 모든 호출은 이 파일의 runner를 거치고, 화이트리스트에 없으면 실행 전에 거절한다.
 */

type Rule = (rest: readonly string[], cwd?: string) => boolean;

const any: Rule = () => true;

/** git 하위 명령 → 허용 조건 (args[0]이 하위 명령이어야 한다. `-C`·`-c` 같은 전역 옵션은 받지 않는다) */
const GIT_RULES: Record<string, Rule> = {
  status: (r) => r.includes('--porcelain=v2'),
  log: any,
  show: any,
  diff: any,
  'rev-parse': any,
  'rev-list': any,
  'for-each-ref': any,
  'ls-tree': any,
  'merge-base': (r) => r.length === 2 && r.every((x) => !!x && !x.startsWith('-')),
  // 하위 명령이 있는 것은 읽기 형태만
  remote: (r) => r.length === 1 && r[0] === '-v',
  worktree: (r) => r[0] === 'list',
  stash: (r) => r[0] === 'list',
  // "바뀐 내용 기록 만들기" (D119): is there a git name / email? (read only)
  config: (r) => isIdentityGet(r),
};

/** `config --get user.name|user.email` */
function isIdentityGet(r: readonly string[]): boolean {
  return r.length === 2 && r[0] === '--get' && (r[1] === 'user.name' || r[1] === 'user.email');
}

/** the folder-only fallback author for the first commit (D119) — these exact values only, never --global */
export const GIT_INIT_AUTHOR = { name: 'SaturnLoft', email: 'saturnloft@local' } as const;

/** 어떤 명령에서든 금지: 파일을 쓰거나 외부 프로그램을 실행시키는 옵션 */
const FORBIDDEN_ARG = [/^--output(=|$)/, /^--ext-diff$/, /^--textconv$/, /^--exec(=|$)/, /^--upload-pack/, /^--receive-pack/, /^--git-dir/, /^--work-tree/, /^--edit$/, /^--web$/];

/** gh: `<group> <action>` → 허용. 전부 --json으로 읽기만 */
const GH_RULES: Record<string, Rule> = {
  'pr list': (r) => r.includes('--json'),
  'pr view': (r) => r.includes('--json'),
  'run list': (r) => r.includes('--json'),
  'repo view': (r) => r.includes('--json'),
};

/** 거절 이유. 허용이면 undefined */
export function checkGitArgs(args: readonly string[]): string | undefined {
  const [sub, ...rest] = args;
  if (!sub) return 'empty';
  const rule = GIT_RULES[sub];
  if (!rule) return `git ${sub} is not allowed`;
  const bad = args.find((a) => FORBIDDEN_ARG.some((re) => re.test(a)));
  if (bad) return `git option ${bad} is not allowed`;
  if (!rule(rest)) return `git ${sub} ${rest.join(' ')} is not allowed`;
  return undefined;
}

export function checkGhArgs(args: readonly string[]): string | undefined {
  const [group, action, ...rest] = args;
  if (!group || !action) return 'empty';
  const rule = GH_RULES[`${group} ${action}`];
  if (!rule) return `gh ${group} ${action} is not allowed`;
  const bad = args.find((a) => FORBIDDEN_ARG.some((re) => re.test(a)));
  if (bad) return `gh option ${bad} is not allowed`;
  if (!rule(rest)) return `gh ${group} ${action} needs --json`;
  return undefined;
}

// ─── 2단계: 안전 조작 (쓰기) ────────────────────────────────
// 아래 형태만 정확히 허용한다. reset/clean/rebase/branch -D/stash drop/force push 등은 어떤 형태로도 없다.

/** 원격 이름·브랜치 이름처럼 옵션으로 읽힐 수 없는 값 */
const safeName = (v: string | undefined): v is string => !!v && !v.startsWith('-') && !v.startsWith('+') && !/[\s\0~^:?*[\\]/.test(v) && !v.includes('..');
/** 경로 인자: 상대 경로, `..` 없음, 옵션처럼 시작하지 않음 */
export const safePath = (p: string): boolean =>
  !!p && !p.startsWith('-') && !p.startsWith('/') && !p.includes('\0') && !p.split('/').some((seg) => seg === '..') && !/^[A-Za-z]:/.test(p);

/** push refspec `<local>:<remote>` — 강제(+)·삭제(:x) 형태 금지 */
const safeRefspec = (v: string | undefined): boolean => {
  if (!v) return false;
  const [src, dst, ...more] = v.split(':');
  return more.length === 0 && safeName(src) && (dst === undefined || safeName(dst));
};

/** `:(literal)<상대 경로>` pathspec (glob·magic 없음) */
const literalPath = (p: string): boolean => p.startsWith(':(literal)') && safePath(p.slice(':(literal)'.length));

/** 하네스 브랜치 (`oma/<이름>`) — 하네스가 만들고 머지하는 브랜치는 이것만 */
export const isOmaBranch = (v: string | undefined): v is string => safeName(v) && /^oma\/[\w.-]+$/.test(v) && !v.endsWith('.lock');

/** 하네스 worktree 경로: 절대 경로, `<repo>.oma-wt/<이름>` 형태, `..` 없음 */
export const isOmaWorktreePath = (p: string | undefined): p is string => {
  if (!p || !isAbsolute(p) || p.includes('\0') || p.startsWith('-')) return false;
  const segs = p.split(/[\\/]/);
  if (segs.some((s) => s === '..' || s === '.')) return false;
  const i = segs.findIndex((s) => s.endsWith('.oma-wt') && s.length > '.oma-wt'.length);
  return i >= 0 && i === segs.length - 2 && /^[\w.-]+$/.test(segs[i + 1]!);
};

/** worktree: list(읽기) + 하네스 worktree의 add(oma/* 브랜치)·remove(강제 없음)·prune */
const worktreeRule: Rule = (r) =>
  r[0] === 'list' ||
  (r[0] === 'add' && r.length === 3 && isOmaWorktreePath(r[1]) && isOmaBranch(r[2])) ||
  (r[0] === 'remove' && r.length === 2 && isOmaWorktreePath(r[1])) ||
  (r[0] === 'prune' && r.length === 1);

const GIT_WRITE_RULES: Record<string, Rule> = {
  // 이름 검사 (읽기)
  'check-ref-format': (r) => r.length === 2 && r[0] === '--branch' && safeName(r[1]),
  fetch: (r) => r[0] === '--prune' && (r.length === 1 || (r.length === 2 && safeName(r[1]))),
  switch: (r, cwd) =>
    (isOmaWorktreePath(cwd) && r.length === 4 && r[0] === '--discard-changes' && r[1] === '-C' && isOmaBranch(r[2]) && r[2] !== 'oma/integration' && r[3] === 'oma/integration') ||
    (r.length === 1 && (safeName(r[0]) || r[0] === '--detach')) ||
    (r.length === 2 && r[0] === '-c' && safeName(r[1])) ||
    // 하네스 "통합 비우기" (qa-23 M5): oma/integration만 기본 브랜치로 되돌린다 — 지금 내용은 먼저 oma/parked-* 브랜치로 남긴다
    (r.length === 3 && r[0] === '-C' && r[1] === 'oma/integration' && safeName(r[2])),
  add: (r) => r[0] === '--' && r.length > 1 && r.slice(1).every(safePath),
  // 하네스: oma/* 브랜치 만들기만 (`branch oma/x <시작점>`). 삭제·이름 바꾸기·강제는 없다
  branch: (r) => r.length === 2 && isOmaBranch(r[0]) && safeName(r[1]),
  worktree: worktreeRule,
  // 하네스: oma/* 브랜치를 지금 브랜치에 --no-ff로 머지, 또는 충돌 머지 취소
  // 하네스: 두 oma/* 브랜치를 머지해 보기만 (작업 트리·ref는 그대로, 객체만 쓴다) — 충돌 미리 확인
  'merge-tree': (r) => r.length === 5 && r[0] === '--write-tree' && r[1] === '--name-only' && r[2] === '--no-messages' && isOmaBranch(r[3]) && isOmaBranch(r[4]),
  merge: (r) => (r.length === 4 && r[0] === '--no-ff' && r[1] === '-m' && !!r[2]?.trim() && isOmaBranch(r[3])) || (r.length === 1 && r[0] === '--abort'),
  restore: (r) => r[0] === '--staged' && r[1] === '--' && r.length > 2 && r.slice(2).every(safePath),
  commit: (r) => r.length === 2 && r[0] === '-m' && !!r[1]?.trim(),
  // switch의 첫 형태: 하네스 [브랜치 버리고 처음부터 다시] (D106) — 하네스 worktree 안에서 Task 브랜치를 oma/integration에서 새로 (변경은 버림)
  // 하네스 P2 거절 되돌리기 (D106): 하네스 worktree 안에서만, 갈라진 커밋의 내용으로 정확한 파일만 (literal pathspec).
  // 그 worktree가 그 Task의 것이고 `oma/<task>`에 있는지는 런타임이 확인한다
  // 출처는 Task 브랜치가 갈라진 커밋(merge-base SHA) — 런타임이 `merge-base oma/integration oma/<task>`로 구한다
  checkout: (r, cwd) => isOmaWorktreePath(cwd) && r.length >= 3 && /^[0-9a-f]{40}$/.test(r[0] ?? '') && r[1] === '--' && r.slice(2).every(literalPath),
  // D119 "바뀐 내용 기록 만들기": a new repository on branch main (nothing else — no template, no separate git dir)
  init: (r) => r.length === 2 && r[0] === '--quiet' && r[1] === '--initial-branch=main',
  // D119: read the identity, or set the folder-only fallback author (exact values, local config only)
  config: (r) =>
    isIdentityGet(r) || (r.length === 2 && ((r[0] === 'user.name' && r[1] === GIT_INIT_AUTHOR.name) || (r[0] === 'user.email' && r[1] === GIT_INIT_AUTHOR.email))),
  // D119: take a staged secret-looking file out of the first snapshot (index only — the file stays; no -r, no -f)
  rm: (r, cwd) =>
    (isOmaWorktreePath(cwd) && r.length >= 3 && r[0] === '--quiet' && r[1] === '--' && r.slice(2).every(literalPath)) ||
    // D119 (gitInit): index only, literal pathspecs only (no :(magic), no globs; sec-34 S34-1)
    (r.length > 3 && r[0] === '--cached' && r[1] === '--quiet' && r[2] === '--' && r.slice(3).every(literalPath)),
  push: (r) => {
    const rest = r[0] === '-u' ? r.slice(1) : r;
    return rest.length === 2 && safeName(rest[0]) && safeRefspec(rest[1]);
  },
};

/** 쓰기 명령 검사. 읽기 화이트리스트도 함께 허용한다 (조작 중의 미리보기 읽기) */
export function checkGitWriteArgs(args: readonly string[], cwd?: string): string | undefined {
  const [sub, ...rest] = args;
  if (!sub) return 'empty';
  const rule = GIT_WRITE_RULES[sub];
  if (!rule) return checkGitArgs(args);
  // 커밋·머지 메시지는 값이라 옵션 검사에서 뺀다
  const checked = sub === 'commit' ? [] : sub === 'merge' && rest[1] === '-m' ? rest.filter((_, i) => i !== 2) : rest;
  const bad = checked.find((a) => FORBIDDEN_ARG.some((re) => re.test(a)) || /^--(force|force-with-lease|mirror|all|tags|delete|prune-tags|no-verify|recurse-submodules)/.test(a) || a === '-f' || a === '-d' || a === '-D');
  if (bad) return `git option ${bad} is not allowed`;
  if (!rule(rest, cwd)) return `git ${sub} ${rest.join(' ')} is not allowed`;
  return undefined;
}

/** `gh pr create`: --repo/--base/--head/--title/--body 쌍만 (--web, --fill 등 금지) */
const GH_CREATE_FLAGS = new Set(['--repo', '--base', '--head', '--title', '--body']);

export function checkGhWriteArgs(args: readonly string[]): string | undefined {
  const [group, action, ...rest] = args;
  if (group !== 'pr' || action !== 'create') return checkGhArgs(args);
  if (rest.length % 2 !== 0) return 'gh pr create needs flag/value pairs';
  const seen = new Set<string>();
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]!;
    const value = rest[i + 1]!;
    if (!GH_CREATE_FLAGS.has(flag) || seen.has(flag)) return `gh pr create option ${flag} is not allowed`;
    seen.add(flag);
    if (flag !== '--title' && flag !== '--body' && (!safeName(value) && !(flag === '--repo' && /^[\w.-]+\/[\w.-]+$/.test(value)))) return `gh pr create ${flag} value is not allowed`;
  }
  for (const f of ['--repo', '--base', '--head', '--title']) if (!seen.has(f)) return `gh pr create needs ${f}`;
  return undefined;
}

export class CommandRejected extends Error {
  constructor(readonly reason: string) {
    super(`command rejected: ${reason}`);
  }
}

// 런타임 패키지가 instanceof로 구분한다 → 클래스는 @oma/harness-core에 있다
export { CommandFailed };

export interface RunOptions {
  /** 저장소 최상위(오피스 경로). 절대 경로만 */
  cwd: string;
  timeoutMs?: number;
  maxBuffer?: number;
}

export interface AuditEntry {
  ts: number;
  cmd: 'git' | 'gh';
  args: string[];
  cwd: string;
  ok: boolean;
  ms: number;
}

/**
 * 읽기 전용 git 호출에 덧붙이는 설정 (sec-2 F7): 저장소 `.git/config`의 core.fsmonitor 훅(임의 명령)을 끈다.
 * 외부 diff·textconv는 각 호출의 `--no-ext-diff --no-textconv`로 막는다.
 * 사용자 환경에 이미 GIT_CONFIG_COUNT가 있으면 그 뒤에 이어 붙인다.
 */
export function readOnlyConfigEnv(env: NodeJS.ProcessEnv = process.env, blank: readonly string[] = []): Record<string, string> {
  const n = Number(env.GIT_CONFIG_COUNT);
  const base = Number.isInteger(n) && n > 0 ? n : 0;
  const out: Record<string, string> = { GIT_CONFIG_COUNT: String(base + 1 + blank.length), [`GIT_CONFIG_KEY_${base}`]: 'core.fsmonitor', [`GIT_CONFIG_VALUE_${base}`]: 'false' };
  blank.forEach((key, i) => {
    out[`GIT_CONFIG_KEY_${base + 1 + i}`] = key;
    out[`GIT_CONFIG_VALUE_${base + 1 + i}`] = '';
  });
  return out;
}

/** Read-only commands that compare the work tree (and so run `filter.<driver>.clean|process` on changed files) */
const WORKTREE_READS = new Set(['status', 'diff']);
const FILTER_KEY = /^filter\..+\.(clean|smudge|process)$/i;
const UNTRUSTED_SCOPES = new Set(['local', 'worktree']);
const FILTER_TTL_MS = 30_000;

/**
 * sec-7 S7-1: `filter.<driver>.clean/process` defined in the repo's own config (`.git/config`, its includes, `config.worktree`)
 * would run as a command when `git diff`/`git status` hash a changed work-tree file. Keys from that config are blanked
 * (an empty value = no filter). Global/system drivers (git-lfs) stay. Input: `git config --null --list --show-scope --name-only`.
 * `scoped: false` (old git without --show-scope: `--null --list --name-only`) blanks every filter key (fail safe).
 */
export function untrustedFilterKeys(out: string, scoped = true): string[] {
  const parts = out.split('\0');
  const keys = new Set<string>();
  if (!scoped) {
    for (const k of parts) if (FILTER_KEY.test(k)) keys.add(k);
    return [...keys];
  }
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (UNTRUSTED_SCOPES.has(parts[i]!) && FILTER_KEY.test(parts[i + 1]!)) keys.add(parts[i + 1]!);
  }
  return [...keys];
}

/** 실제 실행 함수 (테스트에서 바꾼다) */
export type RawExec = (cmd: string, args: string[], opts: { cwd: string; timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv }) => Promise<string>;

export const rawExec: RawExec = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { ...opts, encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { code?: string | number };
        reject(new CommandFailed(err.message, e.code, String(stderr ?? ''), String(stdout ?? '')));
      } else resolve(stdout);
    });
  });

/**
 * 화이트리스트를 강제하는 git/gh 실행기. 셸 없이 execFile, 타임아웃, 경로 고정.
 * - git은 `GIT_OPTIONAL_LOCKS=0`으로 실행해 `status`가 인덱스를 갱신(쓰기)하지 않게 한다.
 * - 터미널 프롬프트(인증 등)를 막는다.
 * - 호출마다 감사 기록을 남긴다 (최근 500개, OMA_GIT_AUDIT 파일이 지정되면 거기에도 한 줄씩).
 */
export class GitRunner {
  private readonly log: AuditEntry[] = [];
  private readonly counts = new Map<string, number>();
  private rejectedCount = 0;

  constructor(
    private readonly exec: RawExec = rawExec,
    private readonly auditFile: string | undefined = process.env.OMA_GIT_AUDIT,
  ) {}

  git(args: string[], opts: RunOptions): Promise<string> {
    const reason = checkGitArgs(args);
    if (reason) return this.reject(reason);
    const base = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C' };
    if (!WORKTREE_READS.has(args[0]!) || !isAbsolute(opts.cwd)) return this.run('git', args, opts, { ...base, ...readOnlyConfigEnv() });
    return this.filterKeys(opts.cwd, { ...base, ...readOnlyConfigEnv() }).then((blank) => this.run('git', args, opts, { ...base, ...readOnlyConfigEnv(process.env, blank) }));
  }

  /** cwd → last filter probe, reused while `<cwd>/.git/config` is unchanged (mtime/size/inode) and younger than FILTER_TTL_MS */
  private readonly filterCache = new Map<string, { sig: string; at: number; keys: string[] }>();

  /** Repo-local filter drivers to blank before a work-tree read (see untrustedFilterKeys). Not audited: config listing only */
  private async filterKeys(cwd: string, env: Record<string, string>): Promise<string[]> {
    const st = await stat(join(cwd, '.git', 'config')).catch(() => undefined);
    const sig = st?.isFile() ? `${st.mtimeMs}:${st.size}:${st.ino}` : undefined;
    const hit = this.filterCache.get(cwd);
    if (sig && hit && hit.sig === sig && Date.now() - hit.at < FILTER_TTL_MS) return hit.keys;
    const o = { cwd, timeout: 5_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env } };
    let keys: string[];
    try {
      keys = untrustedFilterKeys(await this.exec('git', ['config', '--null', '--list', '--show-scope', '--name-only'], o));
    } catch {
      // git < 2.26 has no --show-scope: blank every filter driver; not a repo / no git → nothing to blank
      keys = await this.exec('git', ['config', '--null', '--list', '--name-only'], o).then((out) => untrustedFilterKeys(out, false), () => []);
    }
    if (sig) {
      if (this.filterCache.size > 200) this.filterCache.clear();
      this.filterCache.set(cwd, { sig, at: Date.now(), keys });
    }
    return keys;
  }

  /**
   * 2단계 안전 조작용: 쓰기 화이트리스트(checkGitWriteArgs). 모니터링 코드는 git()만 쓴다.
   * 네트워크(fetch/push)는 길게 기다리고, 비밀번호·SSH 암호 프롬프트는 띄우지 않는다.
   */
  gitWrite(args: string[], opts: RunOptions): Promise<string> {
    const reason = checkGitWriteArgs(args, opts.cwd);
    if (reason) return this.reject(reason);
    const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C', GIT_EDITOR: 'false' };
    if (!process.env.GIT_SSH_COMMAND) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
    return this.run('git', args, { timeoutMs: 60_000, ...opts }, env);
  }

  ghWrite(args: string[], opts: RunOptions): Promise<string> {
    const reason = checkGhWriteArgs(args);
    if (reason) return this.reject(reason);
    return this.run('gh', args, { timeoutMs: 60_000, ...opts }, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GH_PAGER: 'cat' });
  }

  gh(args: string[], opts: RunOptions): Promise<string> {
    const reason = checkGhArgs(args);
    if (reason) return this.reject(reason);
    return this.run('gh', args, opts, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GH_PAGER: 'cat' });
  }

  /** 지금까지의 호출 요약: 하위 명령별 횟수 (`git status` 등), 거절 수 */
  audit(): { total: number; rejected: number; byCommand: Record<string, number>; recent: AuditEntry[] } {
    let total = 0;
    for (const n of this.counts.values()) total += n;
    return { total, rejected: this.rejectedCount, byCommand: Object.fromEntries(this.counts), recent: this.log.slice(-50) };
  }

  private reject(reason: string): Promise<never> {
    this.rejectedCount++;
    return Promise.reject(new CommandRejected(reason));
  }

  private async run(cmd: 'git' | 'gh', args: string[], opts: RunOptions, env: Record<string, string>): Promise<string> {
    if (!isAbsolute(opts.cwd)) throw new CommandRejected('cwd must be absolute');
    const start = Date.now();
    const key = cmd === 'git' ? `git ${args[0]}` : `gh ${args[0]} ${args[1]}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    let ok = false;
    try {
      const out = await this.exec(cmd, args, {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? (cmd === 'gh' ? 15_000 : 5_000),
        maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
        env: { ...process.env, ...env },
      });
      ok = true;
      return out;
    } finally {
      const entry: AuditEntry = { ts: start, cmd, args, cwd: opts.cwd, ok, ms: Date.now() - start };
      this.log.push(entry);
      if (this.log.length > 500) this.log.splice(0, this.log.length - 500);
      if (this.auditFile) void appendFile(this.auditFile, `${JSON.stringify(entry)}\n`).catch(() => undefined);
    }
  }
}
