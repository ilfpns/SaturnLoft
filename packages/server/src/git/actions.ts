/**
 * 저장소 안전 조작 (2단계). 되돌릴 수 있는 것은 바로, 기록을 남기거나 밖으로 나가는 것(commit·push·PR)은 확인 창을 거친다.
 * 흐름: preview(무엇이 일어날지 계산 + 짧게 사는 토큰) → execute(토큰). preview 뒤에 HEAD·인덱스가 바뀌었으면 거절한다.
 * 파괴적인 명령(reset --hard, clean, force push, rebase, 브랜치 삭제, stash drop …)은 없다. 명령은 GitRunner 쓰기 화이트리스트만.
 */
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import {
  CONFIRM_ACTIONS,
  isProtectedBranch,
  PR_FOOTER,
  type AgentState,
  type CommitDraft,
  type GitActionCommit,
  type GitActionExecute,
  type GitActionKind,
  type GitActionLogEntry,
  type GitActionPreview,
  type GitActionRequest,
  type GitActionResult,
  type GitActionsInfo,
  type RepoState,
} from '@oma/shared';
import { isMsg, koText, msg, type Msg } from '@oma/shared';
import { CommandFailed, CommandRejected, safePath, type GitRunner } from './exec.ts';
import { githubSlug, parseNumstatZ, parseRemotes, parseStatusV2, type StatusInfo } from './parse.ts';
import { redactSecrets } from '../redact.ts';

export interface ActionError {
  error: string;
  errorMsg?: Msg;
  status: number;
}

export const isActionError = (v: object): v is ActionError => 'error' in v && 'status' in v && typeof (v as ActionError).status === 'number';

/** 조작 대상 저장소 (RepoWatcher) */
export interface ActionRepos {
  target(officeId: string): { root: string; state: RepoState } | undefined;
  refreshOffice(officeId: string): Promise<unknown>;
}

/** 커밋 메시지 초안용 LLM (API 키 연결이 있을 때) */
export interface DraftLlm {
  connections(): Promise<{ id: string; provider?: string; name?: string }[]>;
  complete(connectionId: string, prompt: string): Promise<string>;
}

/** `herdr agent prompt <name> <text>` */
export type HerdrPrompt = (name: string, text: string) => Promise<string>;

export interface GitActionsOptions {
  runner: GitRunner;
  repos: ActionRepos;
  agents: () => AgentState[];
  llm?: DraftLlm;
  herdr?: HerdrPrompt;
  /** 기본 OMA_GIT_ACTIONS_LOG 또는 ~/.oh-my-agents/git-actions.log */
  logFile?: string;
  now?: () => number;
  tokenTtlMs?: number;
  /** 자동 fetch 주기 (기본 10분) */
  autoFetchMs?: number;
}

export const TOKEN_TTL_MS = 2 * 60_000;
export const AUTO_FETCH_MS = 10 * 60_000;
const MAX_PATHS = 500;
const MAX_MESSAGE = 20_000;
const MAX_REQUEST = 4_000;
const OUTPUT_LIMIT = 8 * 1024;
const DRAFT_DIFF_LIMIT = 12 * 1024;

/** 커밋 초안에서 내용을 보내지 않는 파일 (비밀이 흔한 곳, sec-2 F9). 이름만 목록에 남긴다 */
export const DRAFT_SECRET_GLOBS = ['**/.env*', '**/*.pem', '**/*.key', '**/id_*'] as const;
const DRAFT_SECRET_RE = /(?:^|\/)(?:\.env[^/]*|[^/]*\.pem|[^/]*\.key|id_[^/]*)$/;
export const isDraftSecretPath = (p: string) => DRAFT_SECRET_RE.test(p);

const PROVIDER_LABEL: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini' };
/** 초안을 보낼 곳 (UI 안내 문구용) */
export const draftProviderLabel = (c: { provider?: string; name?: string } | undefined): string | undefined =>
  c ? (PROVIDER_LABEL[c.provider ?? ''] ?? (c.name?.trim() || c.provider || 'LLM')) : undefined;
const LOG_KEEP = 500;

/**
 * `git check-ref-format --branch`가 통과시키지만 헷갈리는 이름: `@`(= HEAD), `@{…}`(reflog 문법),
 * 원격 이름이나 `<원격>/…`(원격 추적 브랜치 `origin/main`과 겹침). 문제가 없으면 undefined.
 */
export function branchNameProblem(name: string, remotes: Iterable<string>): string | undefined {
  if (name === '@' || name === 'HEAD') return `브랜치 이름으로 쓸 수 없습니다: ${name}`;
  if (name.includes('@{')) return `브랜치 이름에 @{ 를 쓸 수 없습니다: ${name}`;
  for (const r of remotes) {
    if (name === r || name.startsWith(`${r}/`)) return `원격 브랜치 이름과 헷갈립니다: ${name} (원격 ${r}) — 다른 이름을 쓰세요`;
  }
  return undefined;
}

export function defaultActionLog(env: NodeJS.ProcessEnv = process.env): string {
  return env.OMA_GIT_ACTIONS_LOG ?? join(homedir(), '.oh-my-agents', 'git-actions.log');
}

/**
 * 실제 herdr 실행 (bin이 없으면 undefined).
 * herdr는 `agent prompt` 뒤 첫 두 인자를 무조건 TARGET·TEXT로 읽는다 (`-`로 시작해도). `--`는 지원하지 않으므로
 * (넣으면 `--`가 TARGET이 된다) 붙이지 않는다 — 순서만 지킨다 (sec-2 F6).
 */
export function herdrPrompt(bin: string | undefined): HerdrPrompt | undefined {
  if (!bin) return undefined;
  return (name, text) =>
    new Promise((resolve, reject) => {
      execFile(bin, ['agent', 'prompt', name, text], { timeout: 10_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) reject(new CommandFailed(err.message, (err as NodeJS.ErrnoException).code, String(stderr ?? ''), String(stdout ?? '')));
        else resolve(String(stdout ?? ''));
      });
    });
}

/** 오피스의 git 에이전트: herdr 이름이 `-git`으로 끝나는 살아 있는 에이전트 */
export function findGitAgent(agents: readonly AgentState[], officeId: string): { id: string; name: string; status: string } | undefined {
  for (const a of agents) {
    if (a.office?.id !== officeId || a.status === 'offline') continue;
    const h = a.meta?.herdr;
    const name = typeof h === 'object' && h !== null ? (h as { name?: unknown }).name : undefined;
    if (typeof name === 'string' && /^\w[\w.-]*-git$/.test(name)) return { id: a.id, name, status: a.status };
  }
  return undefined;
}

/** 스테이징된 파일로 만든 커밋 메시지 템플릿 (순수 함수) */
export function templateMessage(files: readonly { path: string; status: string; added?: number | undefined; deleted?: number | undefined }[]): string {
  if (!files.length) return '';
  const base = (p: string) => p.replace(/\/$/, '').split('/').pop() ?? p;
  const verb = files.every((f) => f.status === 'A') ? 'add' : files.every((f) => f.status === 'D') ? 'remove' : 'update';
  const subject = files.length === 1 ? `chore: ${verb} ${base(files[0]!.path)}` : `chore: ${verb} ${files.length} files`;
  const lines = files.slice(0, 30).map((f) => {
    const pm = f.added !== undefined || f.deleted !== undefined ? ` (+${f.added ?? 0} −${f.deleted ?? 0})` : '';
    return `- ${f.status} ${f.path}${pm}`;
  });
  if (files.length > 30) lines.push(`- … ${files.length - 30} more`);
  return `${subject}\n\n${lines.join('\n')}\n`;
}

/** 원격 추적 브랜치 이름 → [원격, 브랜치] */
export function splitUpstream(upstream: string, remotes: Iterable<string>): [string, string] | undefined {
  const names = [...remotes].sort((a, b) => b.length - a.length);
  for (const r of names) if (upstream.startsWith(`${r}/`)) return [r, upstream.slice(r.length + 1)];
  return undefined;
}

interface Pending {
  officeId: string;
  req: GitActionRequest;
  preview: GitActionPreview;
  fingerprint: string;
  expiresAt: number;
}

interface Plan {
  preview: Omit<GitActionPreview, 'token' | 'expiresAt' | 'needsConfirm'>;
  /** 실행 단계 */
  run: (root: string) => Promise<{ output: string; commit?: string; url?: string }>;
}

/** 잘 알려진 git 실패 → 쉬운 문구 (원격이 앞서 있어 push 거절) */
export function knownFailure(stderr: string): Msg | undefined {
  if (/\[rejected\]|\[remote rejected\]|Updates were rejected/.test(stderr) && /fetch first|non-fast-forward|behind its remote/.test(stderr)) return msg('git.pushRejectedBehind');
  return undefined;
}

/** 실패 토스트에 보일 한 줄: "To <원격>" 같은 머리말이 아니라 실제 이유 (error:/fatal:/! [rejected] …) */
export function failureLine(stderr: string): string | undefined {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /^(error|fatal):/i.test(l)) ?? lines.find((l) => /^! \[/.test(l)) ?? lines.find((l) => !/^To\s/.test(l) && !/^hint:/i.test(l)) ?? lines[0];
}

const err = (status: number, error: string | Msg): ActionError => (typeof error === 'string' ? { status, error } : { status, error: koText(error), errorMsg: error });
/** 미리보기 한 줄 (한국어 + 코드) */
const sum = (m: Msg): { summary: string; summaryMsg: Msg } => ({ summary: koText(m), summaryMsg: m });
/** 자리표시자(`<메시지>` 등)가 든 명령 (한국어 + 코드) */
const cmdWith = (before: string, ph: Msg, after = ''): { command: string; commandMsg: Msg } => {
  const m = msg('cmd.ph', { before, ph, after });
  return { command: koText(m), commandMsg: m };
};

const clipOut = (s: string) => (s.length > OUTPUT_LIMIT ? `${s.slice(0, OUTPUT_LIMIT)}\n… (잘림)` : s);

export class GitActions {
  private readonly pending = new Map<string, Pending>();
  private readonly busy = new Map<string, GitActionKind>();
  private readonly autoFetch = new Set<string>();
  private readonly lastAutoFetch = new Map<string, number>();
  private readonly logFile: string;
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly autoFetchMs: number;
  private log: GitActionLogEntry[] | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: GitActionsOptions) {
    this.logFile = opts.logFile ?? defaultActionLog();
    this.now = opts.now ?? Date.now;
    this.ttl = opts.tokenTtlMs ?? TOKEN_TTL_MS;
    this.autoFetchMs = opts.autoFetchMs ?? AUTO_FETCH_MS;
  }

  // ─── 미리보기 · 실행 ──────────────────────────────────────

  async preview(officeId: string, raw: unknown): Promise<GitActionPreview | ActionError> {
    const t = this.opts.repos.target(officeId);
    if (!t) return err(404, 'unknown repo');
    const req = parseRequest(raw);
    if (typeof req === 'string') return err(400, req);
    let plan: Plan | ActionError;
    let fingerprint: string;
    try {
      const status = await this.status(t.root);
      fingerprint = await this.fingerprint(t.root, status);
      plan = await this.plan(officeId, t.root, t.state, status, req);
    } catch (e) {
      return err(500, (e as Error).message.split('\n')[0] ?? msg('git.gitFailed'));
    }
    if (isActionError(plan)) return plan;
    this.sweep();
    const token = randomBytes(18).toString('base64url');
    const expiresAt = this.now() + this.ttl;
    const preview: GitActionPreview = { ...plan.preview, token, expiresAt, needsConfirm: CONFIRM_ACTIONS.has(req.kind) };
    this.pending.set(token, { officeId, req, preview, fingerprint, expiresAt });
    this.plans.set(token, plan);
    return preview;
  }

  private readonly plans = new Map<string, Plan>();

  async execute(officeId: string, raw: unknown): Promise<GitActionResult | ActionError> {
    const body = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<GitActionExecute>;
    if (typeof body.token !== 'string') return err(400, 'token required');
    const p = this.pending.get(body.token);
    const plan = this.plans.get(body.token);
    // 토큰은 한 번만 쓴다 (실패해도 다시 미리보기)
    this.pending.delete(body.token);
    this.plans.delete(body.token);
    if (!p || !plan || p.officeId !== officeId) return err(404, msg('git.unknownToken'));
    if (p.expiresAt < this.now()) return err(410, msg('git.expired'));
    if (p.preview.confirmText !== undefined && body.confirmText !== p.preview.confirmText)
      return err(400, msg('git.confirmBranch', { branch: p.preview.confirmText }));
    const t = this.opts.repos.target(officeId);
    if (!t) return err(404, 'unknown repo');
    if (this.busy.has(officeId)) return err(409, msg('git.busy', { action: this.busy.get(officeId) ?? '' }));
    this.busy.set(officeId, p.req.kind);
    try {
      const status = await this.status(t.root);
      if ((await this.fingerprint(t.root, status)) !== p.fingerprint) return err(409, msg('git.changedSincePreview'));
      if (p.req.kind === 'switch' && dirty(status)) return err(409, msg('git.dirty'));
      return await this.run(officeId, t, p.req.kind, p.preview.summaryMsg ?? p.preview.summary, () => plan.run(t.root));
    } finally {
      this.busy.delete(officeId);
    }
  }

  private async run(
    officeId: string,
    t: { root: string; state: RepoState },
    kind: GitActionKind,
    summaryIn: string | Msg,
    fn: () => Promise<{ output: string; commit?: string; url?: string }>,
  ): Promise<GitActionResult> {
    const s = typeof summaryIn === 'string' ? { summary: summaryIn } : sum(summaryIn);
    let result: GitActionResult;
    try {
      const r = await fn();
      result = { ok: true, kind, ...s, output: clipOut(r.output.trim()) };
      if (r.commit) result.commit = r.commit;
      if (r.url) result.url = r.url;
    } catch (e) {
      const failed = e instanceof CommandFailed;
      const output = failed ? `${e.stderr}${e.stdout ? `\n${e.stdout}` : ''}`.trim() : '';
      const known = failed ? knownFailure(e.stderr) : undefined;
      const first = (failed ? failureLine(e.stderr) : undefined) ?? (e instanceof CommandRejected ? e.reason : (e as Error).message.split('\n')[0]);
      const code = known ?? (first ? undefined : msg('git.failed'));
      result = { ok: false, kind, ...s, output: clipOut(output), ...(code ? { error: koText(code), errorMsg: code } : { error: first! }) };
    }
    await this.opts.repos.refreshOffice(officeId).catch(() => undefined);
    const entry: GitActionLogEntry = { ts: this.now(), officeId, office: t.state.name, action: kind, ok: result.ok, ...s };
    if (result.commit) entry.commit = result.commit;
    if (result.url) entry.url = result.url;
    if (result.error) entry.error = result.error;
    if (result.errorMsg) entry.errorMsg = result.errorMsg;
    await this.append(entry);
    return result;
  }

  // ─── 계획: 동작별 검증과 미리보기 ─────────────────────────────

  private async plan(officeId: string, root: string, state: RepoState, st: StatusInfo, req: GitActionRequest): Promise<Plan | ActionError> {
    const git = (args: string[]) => this.opts.runner.gitWrite(args, { cwd: root });
    const read = (args: string[]) => this.opts.runner.git(args, { cwd: root });
    switch (req.kind) {
      case 'fetch': {
        const remotes = parseRemotes(await read(['remote', '-v']).catch(() => ''));
        if (!remotes.size) return err(409, msg('git.noRemoteFetch'));
        return {
          preview: { kind: 'fetch', ...sum(msg('git.fetchSummary')), command: 'git fetch --prune' },
          run: async () => ({ output: await git(['fetch', '--prune']) }),
        };
      }
      case 'switch': {
        if (st.branch === req.branch) return err(409, msg('git.alreadyOn', { branch: req.branch }));
        if (!(await this.branchExists(root, req.branch))) return err(404, msg('git.noLocalBranch', { branch: req.branch }));
        if (dirty(st)) return err(409, msg('git.dirty'));
        return {
          preview: { kind: 'switch', ...sum(msg('git.switchSummary', { branch: req.branch })), command: `git switch ${req.branch}`, target: { branch: req.branch } },
          run: async () => ({ output: await git(['switch', req.branch]) }),
        };
      }
      case 'branch': {
        const remotes = parseRemotes(await read(['remote', '-v']).catch(() => ''));
        const problem = branchNameProblem(req.name, remotes.keys());
        if (problem) return err(400, problem);
        const ok = await git(['check-ref-format', '--branch', req.name]).then(
          () => true,
          () => false,
        );
        if (!ok) return err(400, msg('git.badBranchName', { name: req.name }));
        if (await this.branchExists(root, req.name)) return err(409, msg('git.branchExists', { name: req.name }));
        return {
          preview: {
            kind: 'branch',
            ...sum(msg('git.branchSummary', { from: st.branch ?? 'HEAD', name: req.name })),
            command: `git switch -c ${req.name}`,
            target: { branch: req.name },
          },
          run: async () => ({ output: await git(['switch', '-c', req.name]) }),
        };
      }
      case 'stage':
      case 'unstage': {
        const paths = await this.checkPaths(root, st, req.paths, req.kind);
        if (typeof paths === 'string') return err(400, paths);
        const files = paths.map((p) => ({ path: p, status: st.changes.find((c) => c.path === p)?.status ?? '?' }));
        const stage = req.kind === 'stage';
        const args = stage ? ['add', '--', ...paths] : ['restore', '--staged', '--', ...paths];
        return {
          preview: {
            kind: req.kind,
            ...sum(msg(stage ? 'git.stageSummary' : 'git.unstageSummary', { n: paths.length })),
            ...(paths.length === 1
              ? { command: `git ${args.slice(0, stage ? 2 : 3).join(' ')} ${paths[0]}` }
              : cmdWith(`git ${args.slice(0, stage ? 2 : 3).join(' ')} `, msg('ph.files', { n: paths.length }))),
            files,
          },
          run: async () => ({ output: await git(args) }),
        };
      }
      case 'commit': {
        const files = st.changes.filter((c) => c.group === 'staged').map((c) => ({ path: c.path, status: c.status }));
        if (!files.length) return err(409, msg('git.nothingStaged'));
        if (st.changes.some((c) => c.group === 'conflict')) return err(409, msg('git.conflictsLeft'));
        const message = req.message.trim();
        return {
          preview: {
            kind: 'commit',
            ...sum(msg('git.commitSummary', { branch: st.branch ?? msg('git.detachedHead'), n: files.length })),
            ...cmdWith('git commit -m ', msg('ph.message')),
            files,
            message,
            target: st.branch ? { branch: st.branch } : {},
          },
          run: async () => {
            const output = await git(['commit', '-m', message]);
            const commit = (await read(['rev-parse', 'HEAD'])).trim();
            return { output, commit };
          },
        };
      }
      case 'push':
        return this.planPush(root, state, st, git, read);
      case 'pr':
        return this.planPr(root, state, st, req);
      case 'delegate': {
        const agent = findGitAgent(this.opts.agents(), officeId);
        if (!agent) return err(404, msg('git.noGitAgent'));
        const herdr = this.opts.herdr;
        if (!herdr) return err(503, msg('git.noHerdr'));
        const text = req.request.trim();
        return {
          preview: { kind: 'delegate', ...sum(msg('git.delegateSummary', { name: agent.name })), command: `herdr agent prompt ${agent.name} "…"`, message: text, agent },
          run: async () => ({ output: (await herdr(agent.name, text)) || `${agent.name}에게 보냈습니다.` }),
        };
      }
    }
  }

  private async planPush(
    root: string,
    state: RepoState,
    st: StatusInfo,
    git: (a: string[]) => Promise<string>,
    read: (a: string[]) => Promise<string>,
  ): Promise<Plan | ActionError> {
    if (st.detached || !st.branch) return err(409, msg('git.pushDetached'));
    const branch = st.branch;
    const remotes = parseRemotes(await read(['remote', '-v']).catch(() => ''));
    if (!remotes.size) return err(409, msg('git.noRemote'));
    let remote: string;
    let remoteBranch: string;
    let setUpstream = false;
    let range: string[];
    if (st.upstream) {
      const split = splitUpstream(st.upstream, remotes.keys());
      if (!split) return err(409, msg('git.noUpstreamRemote', { upstream: st.upstream ?? '' }));
      [remote, remoteBranch] = split;
      range = [`${st.upstream}..HEAD`];
    } else {
      remote = remotes.has('origin') ? 'origin' : [...remotes.keys()][0]!;
      remoteBranch = branch;
      setUpstream = true;
      range = ['HEAD', '--not', `--remotes=${remote}`];
    }
    const out = await read(['log', '-n100', '--format=%H%x1f%h%x1f%s', ...range]);
    const commits: GitActionCommit[] = out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [sha = '', short = '', subject = ''] = l.split('\x1f');
        return { sha, short, subject };
      });
    // upstream이 없는 새 브랜치는 새 커밋이 없어도 올릴 수 있다 (브랜치 공개 + upstream 연결)
    if (!commits.length && !setUpstream) return err(409, msg('git.nothingToPush'));
    const refspec = `${branch}:${remoteBranch}`;
    const args = setUpstream ? ['push', '-u', remote, refspec] : ['push', remote, refspec];
    const protectedTarget = isProtectedBranch(remoteBranch, state.defaultBranch);
    // GitHub 원격이면 "GitHub(origin)", 아니면 원격 이름 (코드 이름 뒤에 조사를 붙이지 않는 문장)
    const where = githubSlug(remotes.get(remote) ?? '') ? msg('git.remoteGithub', { remote }) : remote;
    const summary = commits.length
      ? msg(setUpstream ? 'git.pushSummaryUpstream' : 'git.pushSummary', { n: commits.length, where, branch: remoteBranch })
      : msg('git.pushBranchOnly', { where, branch: remoteBranch });
    const preview: Plan['preview'] = {
      kind: 'push',
      ...sum(st.behind ? msg('git.pushBehind', { summary, n: st.behind }) : summary),
      command: `git ${args.join(' ')}`,
      commits,
      target: { remote, branch: remoteBranch, setUpstream },
    };
    if (protectedTarget) preview.confirmText = remoteBranch;
    return { preview, run: async () => ({ output: await git(args) }) };
  }

  private async planPr(root: string, state: RepoState, st: StatusInfo, req: Extract<GitActionRequest, { kind: 'pr' }>): Promise<Plan | ActionError> {
    const r = state.remote;
    if (r.provider !== 'github') return err(409, msg('git.noGithub'));
    if (!r.available) return err(409, msg('git.githubUnavailable', { reason: r.reasonMsg ?? r.reason ?? '' }));
    if (st.detached || !st.branch) return err(409, msg('git.prDetached'));
    if (!st.upstream) return err(409, msg('git.notOnRemote'));
    if (st.ahead) return err(409, msg('git.unpushed', { n: st.ahead }));
    const head = st.upstream.split('/').slice(1).join('/') || st.branch;
    if (head === req.base) return err(400, msg('git.sameBase'));
    const existing = r.prs.find((p) => p.branch === head && p.state === 'OPEN');
    if (existing) return err(409, msg('git.prExists', { n: existing.number }));
    const title = req.title.trim();
    const body = `${req.body.trimEnd()}${req.body.trim() ? '\n\n' : ''}${PR_FOOTER}`;
    const args = ['pr', 'create', '--repo', r.repo, '--base', req.base, '--head', head, '--title', title, '--body', body];
    return {
      preview: {
        kind: 'pr',
        ...sum(msg('git.prSummary', { repo: r.repo, head, base: req.base })),
        command: `gh pr create --repo ${r.repo} --base ${req.base} --head ${head}`,
        message: title,
        body,
        target: { branch: head, base: req.base },
      },
      run: async () => {
        const output = await this.opts.runner.ghWrite(args, { cwd: root });
        const url = /https?:\/\/\S+/.exec(output)?.[0];
        return url ? { output, url } : { output };
      },
    };
  }

  // ─── 커밋 메시지 초안 ────────────────────────────────────

  async draft(officeId: string): Promise<CommitDraft | ActionError> {
    const t = this.opts.repos.target(officeId);
    if (!t) return err(404, 'unknown repo');
    const read = (args: string[]) => this.opts.runner.git(args, { cwd: t.root, maxBuffer: 32 * 1024 * 1024 });
    const st = await this.status(t.root);
    const stats = parseNumstatZ(await read(['diff', '--cached', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-color']));
    const files = st.changes
      .filter((c) => c.group === 'staged')
      .map((c) => {
        const n = stats.find((s) => s.path === c.path);
        return { path: c.path, status: c.status, added: n?.added, deleted: n?.deleted };
      });
    if (!files.length) return err(409, msg('git.nothingStaged'));
    const template = templateMessage(files);
    const llm = this.opts.llm;
    const conns = llm ? await llm.connections().catch(() => []) : [];
    if (!llm || !conns.length) return { message: template, source: 'template' };
    try {
      // 비밀이 흔한 파일(.env*, *.pem, *.key, id_*)은 내용을 빼고, 남은 글에서도 뚜렷한 비밀 값은 가린다
      const exclude = DRAFT_SECRET_GLOBS.map((g) => `:(exclude,glob)${g}`);
      const diff = redactSecrets(await read(['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', '--', '.', ...exclude]));
      const clipped = diff.length > DRAFT_DIFF_LIMIT ? `${diff.slice(0, DRAFT_DIFF_LIMIT)}\n… (truncated)` : diff;
      const prompt = [
        'Write a git commit message for the staged changes below.',
        'Use Conventional Commits: one subject line (max 72 chars), then optionally a blank line and a short bullet body.',
        'Output only the commit message, no code fences or commentary.',
        '',
        'Files:',
        ...files.map((f) => `${f.status} ${f.path} (+${f.added ?? 0} -${f.deleted ?? 0})${isDraftSecretPath(f.path) ? ' [content not shown]' : ''}`),
        '',
        'Diff:',
        clipped,
      ].join('\n');
      const text = (await llm.complete(conns[0]!.id, prompt)).replace(/^```\w*\n?|```$/g, '').trim();
      return text ? { message: `${text}\n`, source: 'llm' } : { message: template, source: 'template', note: koText(msg('git.llmEmpty')), noteMsg: msg('git.llmEmpty') };
    } catch (e) {
      // LlmClient는 메시지 코드(msg)를 함께 던진다 → 웹이 지금 언어로
      const m = (e as { msg?: unknown }).msg;
      return isMsg(m) ? { message: template, source: 'template', note: koText(m), noteMsg: m } : { message: template, source: 'template', note: (e as Error).message };
    }
  }

  // ─── 기록 · 자동 fetch ───────────────────────────────────

  async info(officeId: string): Promise<GitActionsInfo | ActionError> {
    if (!this.opts.repos.target(officeId)) return { error: 'unknown repo', status: 404 };
    const log = (await this.loadLog()).filter((e) => e.officeId === officeId).slice(-50).reverse();
    const info: GitActionsInfo = { log, autoFetch: this.autoFetch.has(officeId) };
    const busy = this.busy.get(officeId);
    if (busy) info.busy = busy;
    const agent = findGitAgent(this.opts.agents(), officeId);
    if (agent) info.gitAgent = agent;
    const conns = this.opts.llm ? await this.opts.llm.connections().catch(() => []) : [];
    const provider = draftProviderLabel(conns[0]);
    if (provider) info.draftProvider = provider;
    return info;
  }

  setAutoFetch(officeId: string, on: boolean): boolean {
    if (!this.opts.repos.target(officeId)) return false;
    if (on) this.autoFetch.add(officeId);
    else this.autoFetch.delete(officeId);
    if (on && !this.lastAutoFetch.has(officeId)) this.lastAutoFetch.set(officeId, this.now());
    return true;
  }

  /** 1분마다 자동 fetch가 켜진 저장소 중 때가 된 것을 fetch (잠겨 있으면 다음에) */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.autoTick(), 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async autoTick(): Promise<void> {
    const now = this.now();
    for (const id of this.autoFetch) {
      if (this.busy.has(id) || now - (this.lastAutoFetch.get(id) ?? 0) < this.autoFetchMs) continue;
      const t = this.opts.repos.target(id);
      if (!t) continue;
      this.lastAutoFetch.set(id, now);
      this.busy.set(id, 'fetch');
      try {
        await this.run(id, t, 'fetch', msg('git.autoFetch'), () => this.opts.runner.gitWrite(['fetch', '--prune'], { cwd: t.root }).then((output) => ({ output })));
      } finally {
        this.busy.delete(id);
      }
    }
  }

  private async loadLog(): Promise<GitActionLogEntry[]> {
    if (this.log) return this.log;
    const list: GitActionLogEntry[] = [];
    try {
      for (const line of (await readFile(this.logFile, 'utf8')).split('\n')) {
        if (!line.trim()) continue;
        try {
          list.push(JSON.parse(line) as GitActionLogEntry);
        } catch {
          // 깨진 줄은 건너뛴다
        }
      }
    } catch {
      // 아직 파일 없음
    }
    this.log = list.slice(-LOG_KEEP);
    return this.log;
  }

  private async append(entry: GitActionLogEntry): Promise<void> {
    const log = await this.loadLog();
    log.push(entry);
    if (log.length > LOG_KEEP) log.splice(0, log.length - LOG_KEEP);
    try {
      await mkdir(dirname(this.logFile), { recursive: true });
      await appendFile(this.logFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      // 기록 파일을 못 써도 동작 결과는 돌려준다
    }
  }

  // ─── 내부 ────────────────────────────────────────────────

  private async status(root: string): Promise<StatusInfo> {
    return parseStatusV2(await this.opts.runner.git(['status', '--porcelain=v2', '--branch', '--show-stash', '-z'], { cwd: root }));
  }

  /** HEAD + 브랜치 + 인덱스(스테이징된 blob) — 미리보기 뒤 바뀌었는지 비교용 */
  private async fingerprint(root: string, st: StatusInfo): Promise<string> {
    const cached = await this.opts.runner.git(['diff', '--cached', '--raw', '-z', '--no-ext-diff', '--no-textconv', '--no-color'], { cwd: root }).catch(() => '');
    return `${st.head ?? ''}\n${st.branch ?? ''}\n${cached}`;
  }

  private async branchExists(root: string, name: string): Promise<boolean> {
    return this.opts.runner.git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { cwd: root }).then(
      () => true,
      () => false,
    );
  }

  /** 경로 검사: 저장소 안의 상대 경로, 지금 변경 목록에 있는 것 (stage: 스테이징 안 된 쪽, unstage: 스테이징된 쪽) */
  private async checkPaths(root: string, st: StatusInfo, paths: string[], kind: 'stage' | 'unstage'): Promise<string[] | string> {
    if (!paths.length) return '경로가 없습니다';
    if (paths.length > MAX_PATHS) return `한 번에 ${MAX_PATHS}개까지`;
    const uniq = [...new Set(paths)];
    const rootReal = await realpath(root);
    for (const p of uniq) {
      if (!safePath(p)) return `허용되지 않는 경로: ${p}`;
      const hit = st.changes.find((c) => c.path === p && (kind === 'unstage' ? c.group === 'staged' : c.group !== 'staged'));
      if (!hit) return `변경 목록에 없는 경로: ${p}`;
      // 심볼릭 링크로 저장소 밖을 가리키는 폴더는 거절 (삭제된 파일은 폴더가 없을 수 있음)
      const parent = await realpath(dirname(join(root, p.replace(/\/$/, '')))).catch(() => undefined);
      if (parent === undefined) {
        if (hit.status !== 'D') return `파일을 찾을 수 없습니다: ${p}`;
      } else if (parent !== rootReal && !parent.startsWith(rootReal + sep)) return `저장소 밖 경로: ${p}`;
    }
    return uniq;
  }

  private sweep(): void {
    const now = this.now();
    for (const [k, p] of this.pending) {
      if (p.expiresAt < now) {
        this.pending.delete(k);
        this.plans.delete(k);
      }
    }
  }
}

/** 작업 트리에 추적 중인 파일의 변경이 있음 (추적 안 된 새 파일은 따라가도 안전) */
function dirty(st: StatusInfo): boolean {
  return st.changes.some((c) => c.group !== 'untracked');
}

/** 요청 본문 검사 (형식만 — 저장소 기준 검사는 plan에서) */
export function parseRequest(raw: unknown): GitActionRequest | string {
  if (typeof raw !== 'object' || raw === null) return 'body required';
  const r = raw as Record<string, unknown>;
  const s = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : undefined);
  const name = (k: string): string | undefined => {
    const v = s(k)?.trim();
    return v && !v.startsWith('-') && v.length <= 200 ? v : undefined;
  };
  switch (r.kind) {
    case 'fetch':
    case 'push':
      return { kind: r.kind };
    case 'switch': {
      const branch = name('branch');
      return branch ? { kind: 'switch', branch } : '브랜치 이름이 올바르지 않습니다';
    }
    case 'branch': {
      const n = name('name');
      return n ? { kind: 'branch', name: n } : '브랜치 이름이 올바르지 않습니다';
    }
    case 'stage':
    case 'unstage': {
      const paths = r.paths;
      if (!Array.isArray(paths) || !paths.every((p): p is string => typeof p === 'string')) return 'paths must be string[]';
      return { kind: r.kind, paths };
    }
    case 'commit': {
      const m = s('message');
      if (!m?.trim()) return '커밋 메시지가 비어 있습니다';
      if (m.length > MAX_MESSAGE || m.includes('\0')) return '커밋 메시지가 너무 길거나 올바르지 않습니다';
      return { kind: 'commit', message: m };
    }
    case 'pr': {
      const title = s('title')?.trim();
      const body = s('body') ?? '';
      const base = name('base');
      if (!title || title.length > 256) return 'PR 제목이 비었거나 너무 깁니다';
      if (body.length > MAX_MESSAGE || body.includes('\0')) return 'PR 본문이 너무 깁니다';
      if (!base) return 'base 브랜치가 올바르지 않습니다';
      return { kind: 'pr', title, body, base };
    }
    case 'delegate': {
      const req = s('request')?.trim();
      if (!req || req.length > MAX_REQUEST || req.includes('\0')) return '요청 내용이 비었거나 너무 길어요';
      return { kind: 'delegate', request: req };
    }
    default:
      return 'unknown action';
  }
}
