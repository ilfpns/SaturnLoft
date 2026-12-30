/**
 * "바뀐 내용 기록 만들기" (plan-16 §6-1 D119, brief-34 §3-8 M8/M8b): the server runs `git init` + one first commit
 * in a project folder that isn't a git repository yet — only after the user clicks the confirm card.
 */

/** why a folder can't get a history (the card shows a reason instead of the button) */
export type GitInitRefusal =
  /** already a repository root: nothing to do */
  | 'already'
  /** inside another repository (`repoTop` = its top folder) */
  | 'inside'
  /** the home folder, `/`, a system / library folder, or a too-broad home folder (Desktop, Documents, Downloads) */
  | 'broad'
  /** the root of a cloud-sync folder (iCloud Drive, Dropbox, Google Drive, OneDrive) */
  | 'sync'
  /** 50,000 files or more, or 1 GB or more (default-ignored folders aren't counted) */
  | 'big'
  /** the folder is gone or can't be read */
  | 'missing'
  /** no `git` program on this computer */
  | 'noGit'
  /** sec-32 S32-1: something named .git is already here but isn't a working repository (broken, a moved worktree pointer) */
  | 'gitBroken'
  /** sec-32 S32-2: git couldn't read the folder (ownership, timeout, a corrupt HEAD) */
  | 'gitError';

export interface GitInitPreview {
  /** full folder path (tooltip only — the UI shows `short`) */
  root: string;
  /** `~/…/name` */
  short: string;
  /** set when the folder can't get a history; the counts below are then 0 / empty */
  refused?: GitInitRefusal;
  /** refused = 'inside': the repository's top folder (short form) */
  repoTop?: string;
  /** files that will be recorded (after .gitignore and the secret list) */
  files: number;
  /** secret-looking files kept out of the first commit (relative paths, at most 50 listed) */
  excluded: string[];
  /** how many were kept out in total (excluded may be cut at 50) */
  excludedCount: number;
  /** a default .gitignore will be written first (there was none) */
  gitignoreNew: boolean;
  /** the commit author: the user's own git name, or "SaturnLoft" set for this folder only */
  author: 'user' | 'saturnloft';
  branch: 'main';
}

export interface GitInitResult {
  ok: true;
  /** first commit sha */
  commit: string;
  files: number;
  excludedCount: number;
  /** "Remove the history" is still possible (no other commit yet) */
  undoable: boolean;
}

/** default .gitignore written when the folder has none (D119) */
export const GIT_INIT_IGNORE = [
  'node_modules/',
  'dist/',
  'build/',
  '.env*',
  '*.pem',
  '*.key',
  'id_*',
  '.DS_Store',
  '*.log',
  // sec-32 S32-3: the same credential names the first snapshot keeps out
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  '*.kdbx',
  '*.ovpn',
  '*.tfvars',
  '*.tfstate',
  '*.tfstate.backup',
  'credentials',
  'credentials*.json',
  '*service-account*.json',
  '*service_account*.json',
  '*serviceaccount*.json',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  '.git-credentials',
  'kubeconfig',
  '.kube/config',
  '.aws/credentials',
  '.docker/config.json',
] as const;

/** limits (D119): at or above these the folder is refused as 'big' */
export const GIT_INIT_MAX_FILES = 50_000;
export const GIT_INIT_MAX_BYTES = 1024 * 1024 * 1024;
