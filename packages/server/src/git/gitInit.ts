import { appendFile, lstat, mkdir, opendir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { GIT_INIT_IGNORE, GIT_INIT_MAX_BYTES, GIT_INIT_MAX_FILES, LOUNGE_OFFICE, type AgentOffice, type GitInitPreview, type GitInitRefusal, type GitInitResult } from '@oma/shared';
import { GIT_INIT_AUTHOR, type GitRunner } from './exec.ts';

/**
 * "바뀐 내용 기록 만들기" (plan-16 §6-1 D119, brief-34 §3-8 M8/M8b).
 * A project folder that isn't a git repository gets `git init` + one first commit — only after the user confirms.
 * - Refused: inside another repository, home / `/` / system and library folders, cloud-sync roots, ≥ 50k files or ≥ 1 GB.
 * - A default `.gitignore` first (only when there is none). Secret-looking files are kept out of the first commit
 *   (listed in `.git/info/exclude`, and unstaged again if a `.gitignore` rule re-included them).
 * - Author: the user's own git name if set, otherwise "SaturnLoft <saturnloft@local>" in this repository only.
 * - Branch main. No remote, no push. Undo = remove `.git` (+ our `.gitignore`) while that first commit is the only one.
 * Every git call goes through GitRunner's allowlist (init / config / add / commit / rm --cached with literal pathspecs, in fixed forms).
 */

/** secret-looking names (D119): .env*, keys and certificates, ssh keys, credentials*.json, sqlite files */
// sec-32 S32-3: also package-manager / cloud / infra credentials (.npmrc, .netrc, keystores, tfvars/tfstate, service-account JSON, ~/.aws, kubeconfig)
const SECRET_RE =
  /(?:^|\/)(?:\.env[^/]*|[^/]*\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ovpn|tfvars|tfstate(?:\.backup)?)|id_[^/]*|credentials(?:[^/]*\.json)?|[^/]*service[-_]?account[^/]*\.json|[^/]*\.sqlite3?|\.npmrc|\.pypirc|\.netrc|\.htpasswd|\.git-credentials|kubeconfig|\.kube\/config|\.aws\/credentials|\.docker\/config\.json)$/i;
export const isSecretPath = (p: string): boolean => SECRET_RE.test(p);

/** folders the walk doesn't count (the default .gitignore leaves them out; `.git` can't exist yet) */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git']);
const EXCLUDED_LIST_MAX = 50;
/** above this many secret-looking files the first snapshot is left to the user (command-line length) */
const MAX_SECRET_PATHS = 2_000;
const COMMIT_MESSAGE = 'First snapshot (made by SaturnLoft)';

export interface GitInitOptions {
  runner: GitRunner;
  offices: () => AgentOffice[];
  home?: string;
  /** JSON-lines record of what was made / removed (default ~/.oh-my-agents/git-init.log) */
  logFile?: string;
  /** after a new repository: let the repo watcher look again now */
  onCreated?: (officeId: string) => void;
  now?: () => number;
  /** tests: smaller 'big' limits */
  limits?: { files: number; bytes: number };
}

export interface GitInitError {
  error: string;
  status: number;
  refused?: GitInitRefusal;
}

const fail = (status: number, error: string, refused?: GitInitRefusal): GitInitError => ({ status, error, ...(refused ? { refused } : {}) });
export const isGitInitError = (v: object): v is GitInitError => 'error' in v && 'status' in v;

/** a path inside (or equal to) a base, both resolved */
const within = (p: string, base: string) => p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);

/** `~/…/name` — the UI never shows the full path (brief-34 §3-8) */
export function shortPath(p: string, home: string): string {
  const name = p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  if (p === home) return '~';
  if (within(p, home)) {
    const rest = relative(home, p).split(/[\\/]/);
    return rest.length <= 1 ? `~/${name}` : `~/…/${name}`;
  }
  return `…/${name}`;
}

/**
 * Too broad / system / sync-root folders (pure; paths already resolved).
 * Home, `/`, the top system folders and everything under them, ~/Library (except folders inside a cloud drive),
 * and Desktop / Documents / Downloads themselves. Sync roots get their own reason.
 */
export function folderRefusal(path: string, home: string): 'broad' | 'sync' | undefined {
  const p = resolve(path);
  const h = resolve(home);
  const lib = join(h, 'Library');
  const cloudStorage = join(lib, 'CloudStorage');
  const icloud = join(lib, 'Mobile Documents', 'com~apple~CloudDocs');
  // sync roots: exactly the root
  const syncRoots = [icloud, join(h, 'iCloud Drive'), join(h, 'Dropbox'), join(h, 'Google Drive'), join(h, 'OneDrive')];
  if (syncRoots.includes(p) || (dirname(p) === h && /^OneDrive( - .+)?$/.test(p.slice(h.length + 1)))) return 'sync';
  if (dirname(p) === cloudStorage) return 'sync';
  // inside a cloud drive (below its root): a normal project folder
  if (p === cloudStorage) return 'broad';
  if (within(p, icloud) || within(p, cloudStorage)) return undefined;
  if (p === h || p === parse(p).root) return 'broad';
  if (within(p, lib)) return 'broad';
  if (['Desktop', 'Documents', 'Downloads'].some((d) => p === join(h, d))) return 'broad';
  // the parent of home (/Users, /home) and system folders, with everything below them (not home itself)
  if (p === dirname(h)) return 'broad';
  const system = ['/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/var', '/private/etc', '/private/var', '/opt', '/Applications', '/Volumes', '/cores', '/dev', '/proc', '/sys', '/boot', '/root', '/tmp', '/private/tmp', '/private'];
  if (system.some((s) => p === s)) return 'broad';
  if (['/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/dev', '/proc', '/sys', '/boot'].some((s) => within(p, s))) return 'broad';
  if (/^[A-Za-z]:\\(Windows|Program Files( \(x86\))?|ProgramData)(\\|$)/i.test(p)) return 'broad';
  return undefined;
}

interface Walk {
  files: number;
  bytes: number;
  secrets: string[];
  tooBig: boolean;
}

/** count regular files (no symlinks followed), stop as soon as a limit is reached */
async function walk(root: string, limits = { files: GIT_INIT_MAX_FILES, bytes: GIT_INIT_MAX_BYTES }): Promise<Walk> {
  const out: Walk = { files: 0, bytes: 0, secrets: [], tooBig: false };
  const stack = [root];
  while (stack.length && !out.tooBig) {
    const dir = stack.pop()!;
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      continue;
    }
    for await (const d of handle) {
      const full = join(dir, d.name);
      if (d.isSymbolicLink()) continue;
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) stack.push(full);
        continue;
      }
      if (!d.isFile()) continue;
      const rel = relative(root, full).split(sep).join('/');
      if (isSecretPath(rel)) {
        out.secrets.push(rel);
        continue;
      }
      out.files++;
      out.bytes += await stat(full).then((s) => s.size, () => 0);
      if (out.files >= limits.files || out.bytes >= limits.bytes) {
        out.tooBig = true;
        break;
      }
    }
  }
  out.secrets.sort();
  return out;
}

/** a path as an exact, anchored ignore pattern (`#`, `!`, wildcards and backslashes escaped) */
export function excludePattern(rel: string): string {
  return '/' + rel.replace(/[\\*?[\]!#]/g, (c) => `\\${c}`).replace(/ $/, '\\ ');
}

/** any entry named .git (directory, file, link — even a dangling one) */
const hasGitEntry = (root: string): Promise<boolean> => lstat(join(root, '.git')).then(
  () => true,
  () => false,
);

interface Made {
  officeId: string;
  commit: string;
  /** the .gitignore text we wrote (undo removes it only if unchanged) */
  gitignore?: string;
}

export class GitInitService {
  private readonly home: string;
  private readonly busy = new Set<string>();
  /** root → what we made (undo while it's still the only commit) */
  private readonly made = new Map<string, Made>();
  private readonly logFile: string;
  private readonly now: () => number;

  constructor(private readonly opts: GitInitOptions) {
    this.home = resolve(opts.home ?? homedir());
    this.logFile = opts.logFile ?? join(this.home, '.oh-my-agents', 'git-init.log');
    this.now = opts.now ?? Date.now;
  }

  private async folder(officeId: string): Promise<{ root: string; office: AgentOffice } | GitInitError> {
    const office = this.opts.offices().find((o) => o.id === officeId);
    if (!office) return fail(404, 'unknown office');
    if (office.id === LOUNGE_OFFICE.id || !office.path) return fail(400, 'no folder', 'missing');
    const root = await realpath(office.path).catch(() => undefined);
    if (!root || !(await lstat(root).then((s) => s.isDirectory(), () => false))) return fail(400, 'folder not found', 'missing');
    return { root, office };
  }

  /**
   * the repository top this folder is in ('' = none). undefined = git isn't installed.
   * sec-32 S32-2: only git's own "not a git repository" means none; any other failure (dubious ownership, timeout,
   * a corrupt HEAD) is 'error' — refused, never treated as a plain folder
   */
  private async repoTop(root: string): Promise<string | undefined | 'error'> {
    try {
      const top = (await this.opts.runner.git(['rev-parse', '--show-toplevel'], { cwd: root })).trim();
      return top ? await realpath(top).catch(() => top) : '';
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      if (code === 'ENOENT') return undefined;
      const text = `${e instanceof Error ? e.message : String(e)}\n${String((e as { stderr?: unknown }).stderr ?? '')}`;
      return /not a git repository/i.test(text) ? '' : 'error';
    }
  }

  private async identity(root: string): Promise<'user' | 'saturnloft'> {
    const get = (key: string) =>
      this.opts.runner
        .git(['config', '--get', key], { cwd: root })
        .then((v) => v.trim())
        .catch(() => '');
    const [name, email] = await Promise.all([get('user.name'), get('user.email')]);
    return name && email ? 'user' : 'saturnloft';
  }

  /** GET: what the confirm card shows (or why it's refused) */
  async preview(officeId: string): Promise<(GitInitPreview & { undoable?: boolean }) | GitInitError> {
    const f = await this.folder(officeId);
    if (isGitInitError(f)) return f;
    return this.inspect(f.root);
  }

  private async inspect(root: string): Promise<GitInitPreview & { undoable?: boolean }> {
    const base: GitInitPreview = { root, short: shortPath(root, this.home), files: 0, excluded: [], excludedCount: 0, gitignoreNew: false, author: 'user', branch: 'main' };
    const top = await this.repoTop(root);
    if (top === undefined) return { ...base, refused: 'noGit' };
    if (top === 'error') return { ...base, refused: 'gitError' };
    if (top === root) return { ...base, refused: 'already', ...((await this.undoable(root)) ? { undoable: true } : {}) };
    if (top) return { ...base, refused: 'inside', repoTop: shortPath(top, this.home) };
    // sec-32 S32-1: anything named .git already here (a broken repository, a worktree / submodule pointer, a link) is not ours
    if (await hasGitEntry(root)) return { ...base, refused: 'gitBroken' };
    const where = folderRefusal(root, this.home);
    if (where) return { ...base, refused: where };
    const w = await walk(root, this.opts.limits);
    if (w.tooBig) return { ...base, refused: 'big', files: w.files };
    const gitignoreNew = !(await lstat(join(root, '.gitignore')).then(() => true, () => false));
    return {
      ...base,
      // the new .gitignore is recorded too
      files: w.files + (gitignoreNew ? 1 : 0),
      excluded: w.secrets.slice(0, EXCLUDED_LIST_MAX),
      excludedCount: w.secrets.length,
      gitignoreNew,
      author: await this.identity(root),
    };
  }

  /** POST: re-checks everything (the client's preview isn't trusted), then init + first commit */
  async create(officeId: string): Promise<GitInitResult | GitInitError> {
    const f = await this.folder(officeId);
    if (isGitInitError(f)) return f;
    const { root } = f;
    if (this.busy.has(root)) return fail(409, 'already running');
    this.busy.add(root);
    try {
      const p = await this.inspect(root);
      if (p.refused) return fail(p.refused === 'already' || p.refused === 'gitBroken' ? 409 : 400, `refused: ${p.refused}`, p.refused);
      const run = this.opts.runner;
      let gitignore: string | undefined;
      // sec-32 S32-1: roll back only a .git this very call made
      let madeGit = false;
      try {
        // re-check right before init (a .git may have appeared since inspect)
        if (await hasGitEntry(root)) return fail(409, 'refused: gitBroken', 'gitBroken');
        await run.gitWrite(['init', '--quiet', '--initial-branch=main'], { cwd: root });
        madeGit = true;
        if (p.gitignoreNew) {
          gitignore = `# made by SaturnLoft (first snapshot)\n${GIT_INIT_IGNORE.join('\n')}\n`;
          await writeFile(join(root, '.gitignore'), gitignore, { flag: 'wx' });
        }
        // secret-looking files stay out of the history (also later, until the user changes it)
        const all = await walk(root, { files: Number.MAX_SAFE_INTEGER, bytes: Number.MAX_SAFE_INTEGER });
        if (all.secrets.length) {
          const info = join(root, '.git', 'info');
          await mkdir(info, { recursive: true });
          await appendFile(join(info, 'exclude'), `\n# kept out of the history by SaturnLoft (look like secrets)\n${all.secrets.map(excludePattern).join('\n')}\n`);
        }
        if (p.author === 'saturnloft') {
          await run.gitWrite(['config', 'user.name', GIT_INIT_AUTHOR.name], { cwd: root });
          await run.gitWrite(['config', 'user.email', GIT_INIT_AUTHOR.email], { cwd: root });
        }
        await run.gitWrite(['add', '--', '.'], { cwd: root, timeoutMs: 120_000 });
        // a .gitignore "!" rule can bring a secret back in: take it out of the index again (the file itself stays)
        let staged = (await run.git(['diff', '--cached', '--name-only', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 })).split('\0').filter(Boolean);
        const leaked = staged.filter(isSecretPath);
        if (leaked.length > MAX_SECRET_PATHS) throw new Error('too many secret-looking files');
        if (leaked.length) {
          // literal pathspecs: a name like ":(icase)x.pem" must not be read as pathspec magic (sec-34 S34-1)
          await run.gitWrite(['rm', '--cached', '--quiet', '--', ...leaked.map((p) => `:(literal)${p}`)], { cwd: root });
          // belt and braces: re-read the index; nothing secret-looking may still be staged (a throw rolls back via madeGit)
          staged = (await run.git(['diff', '--cached', '--name-only', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 })).split('\0').filter(Boolean);
          if (staged.some(isSecretPath)) throw new Error('a secret-looking file is still staged');
        }
        if (staged.length === 0) throw new Error('nothing to record');
        await run.gitWrite(['commit', '-m', COMMIT_MESSAGE], { cwd: root });
        const commit = (await run.git(['rev-parse', 'HEAD'], { cwd: root })).trim();
        const files = (await run.git(['ls-tree', '-r', '--name-only', '-z', 'HEAD'], { cwd: root, maxBuffer: 64 * 1024 * 1024 })).split('\0').filter(Boolean).length;
        this.made.set(root, { officeId, commit, ...(gitignore ? { gitignore } : {}) });
        await this.record({ action: 'create', officeId, root, ok: true, commit, files, excluded: all.secrets.length });
        this.opts.onCreated?.(officeId);
        return { ok: true, commit, files, excludedCount: all.secrets.length, undoable: true };
      } catch (e) {
        // leave the folder as it was: no half-made repository — but never touch a .git this call didn't make
        if (madeGit) await rm(join(root, '.git'), { recursive: true, force: true }).catch(() => undefined);
        if (gitignore) await this.removeIfSame(join(root, '.gitignore'), gitignore);
        const error = e instanceof Error ? e.message : String(e);
        await this.record({ action: 'create', officeId, root, ok: false, error });
        return fail(500, error);
      }
    } finally {
      this.busy.delete(root);
    }
  }

  /** still only our first commit (nothing recorded since) */
  private async undoable(root: string): Promise<boolean> {
    const m = this.made.get(root);
    if (!m) return false;
    try {
      const [count, head] = await Promise.all([this.opts.runner.git(['rev-list', '--count', '--all'], { cwd: root }), this.opts.runner.git(['rev-parse', 'HEAD'], { cwd: root })]);
      return count.trim() === '1' && head.trim() === m.commit;
    } catch {
      return false;
    }
  }

  /** POST undo: remove `.git` and the .gitignore we wrote — only while our first commit is the only one */
  async undo(officeId: string): Promise<{ ok: true } | GitInitError> {
    const f = await this.folder(officeId);
    if (isGitInitError(f)) return f;
    const { root } = f;
    if (this.busy.has(root)) return fail(409, 'already running');
    if (!(await this.undoable(root))) return fail(409, 'not undoable');
    this.busy.add(root);
    try {
      const m = this.made.get(root)!;
      await rm(join(root, '.git'), { recursive: true, force: true });
      if (m.gitignore) await this.removeIfSame(join(root, '.gitignore'), m.gitignore);
      this.made.delete(root);
      await this.record({ action: 'undo', officeId, root, ok: true, commit: m.commit });
      return { ok: true };
    } finally {
      this.busy.delete(root);
    }
  }

  private async removeIfSame(file: string, text: string): Promise<void> {
    const now = await readFile(file, 'utf8').catch(() => undefined);
    if (now === text) await rm(file, { force: true });
  }

  private async record(entry: Record<string, unknown>): Promise<void> {
    try {
      await mkdir(dirname(this.logFile), { recursive: true });
      await appendFile(this.logFile, `${JSON.stringify({ ts: this.now(), ...entry })}\n`, { mode: 0o600 });
    } catch {
      // the log is best effort
    }
  }
}
