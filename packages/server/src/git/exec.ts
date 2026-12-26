import { execFile } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

/**
 * 1단계(모니터링)에서 실행할 수 있는 git/gh 명령 화이트리스트.
 * 서버는 저장소를 바꾸는 명령을 실행하지 않는다 — `fetch`도 하지 않는다.
 * 모든 호출은 이 파일의 runner를 거치고, 화이트리스트에 없으면 실행 전에 거절한다.
 */

type Rule = (rest: readonly string[]) => boolean;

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
  // 하위 명령이 있는 것은 읽기 형태만
  remote: (r) => r.length === 1 && r[0] === '-v',
  worktree: (r) => r[0] === 'list',
  stash: (r) => r[0] === 'list',
};

/** 어떤 명령에서든 금지: 파일을 쓰거나 외부 프로그램을 실행시키는 옵션 */
const FORBIDDEN_ARG = [/^--output(=|$)/, /^--ext-diff$/, /^--exec(=|$)/, /^--upload-pack/, /^--receive-pack/, /^--git-dir/, /^--work-tree/, /^--edit$/, /^--web$/];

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

export class CommandRejected extends Error {
  constructor(readonly reason: string) {
    super(`command rejected: ${reason}`);
  }
}

export class CommandFailed extends Error {
  constructor(
    message: string,
    readonly code: string | number | undefined,
    readonly stderr: string,
  ) {
    super(message);
  }
}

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

/** 실제 실행 함수 (테스트에서 바꾼다) */
export type RawExec = (cmd: string, args: string[], opts: { cwd: string; timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv }) => Promise<string>;

const rawExec: RawExec = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { ...opts, encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { code?: string | number };
        reject(new CommandFailed(err.message, e.code, String(stderr ?? '')));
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
    return this.run('git', args, opts, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C' });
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
