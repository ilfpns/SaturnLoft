/** Screen fixtures for the question parser (tests only — not exported from the package) */

/** dev2-48: the current Claude Bash dialog, from a user's pane (paths anonymised) */
export const CLAUDE_BASH_2026_12 = [
  '⏺ Let me look at the worktree first.',
  '',
  '────────────────────────────────────────────────────────────',
  ' Bash command',
  ' Tip: auto mode handles these prompts for you — choose "switch to auto',
  ' mode" below',
  ' Inspect worktree state and search for related code',
  '╌╌╌╌',
  ' │ cd /Users/alice/proj.oma-wt/proj-dev && git',
  ' │ status --short && git log --oneline -5 && ls',
  '╌╌╌╌',
  ' Brace expansion',
  '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and switch to auto mode · auto mode handles these prompts for you',
  '   3. No',
  '',
  ' Esc to cancel · Tab to amend',
].join('\n');

/** AskUserQuestion-style menu */
export const CLAUDE_CHOICE = [
  '⏺ I need one decision before I continue.',
  '',
  ' ☐ Database',
  '',
  ' Which database should the cache use?',
  '',
  ' ❯ 1. SQLite',
  '      Small and local, no server',
  '   2. Postgres',
  '      Shared with the app',
  '   3. Type something.',
  '',
  ' Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');
