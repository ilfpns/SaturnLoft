import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { remoteSlugs } from './hookScope.ts';
import type { DocFile, SettingsFile } from './types.ts';
import { koText, msg } from '@oma/shared';

/**
 * 충돌 점검에 필요한 파일을 **읽기만** 한다 (사용자 홈·프로젝트 설정·다른 하네스 파일).
 * 모든 읽기는 readText 하나를 거친다 (테스트가 쓰기 없음을 확인하기 쉽게).
 */

const MAX_BYTES = 256 * 1024;

/**
 * 파일 앞부분 (없거나 못 읽으면 undefined). 읽기 전용으로 연다.
 * Regular files only (sec-7 S7-3): paths come from repo-controlled settings (hook commands), so a FIFO or a device
 * (`/dev/stdin`, a named pipe) must not block a libuv thread forever — open non-blocking, then require isFile().
 */
export async function readText(path: string, max = MAX_BYTES): Promise<string | undefined> {
  let fh;
  try {
    fh = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    if (!(await fh.stat()).isFile()) return undefined;
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return undefined;
  } finally {
    await fh?.close();
  }
}

const tilde = (path: string, home: string) => (home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

/** 전역·프로젝트·local Claude settings (없는 파일은 뺀다, JSON이 깨졌으면 json = undefined) */
export async function readSettings(root: string, home: string): Promise<SettingsFile[]> {
  const files: [SettingsFile['scope'], string, string][] = [
    ['global', join(home, '.claude', 'settings.json'), ''],
    ['project', join(root, '.claude', 'settings.json'), '.claude/settings.json'],
    ['local', join(root, '.claude', 'settings.local.json'), '.claude/settings.local.json'],
  ];
  const out: SettingsFile[] = [];
  for (const [scope, path, rel] of files) {
    const text = await readText(path);
    if (text === undefined) continue;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    out.push({ scope, label: rel || tilde(path, home), json });
  }
  return out;
}

/** 전역·프로젝트 지시문 (CLAUDE.md, AGENTS.md) */
export async function readDocs(root: string, home: string): Promise<DocFile[]> {
  const files: [DocFile['scope'], DocFile['kind'], string, string][] = [
    ['global', 'claude', join(home, '.claude', 'CLAUDE.md'), ''],
    ['global', 'codex', join(home, '.codex', 'AGENTS.md'), ''],
    ['project', 'claude', join(root, 'CLAUDE.md'), 'CLAUDE.md'],
    ['project', 'claude', join(root, '.claude', 'CLAUDE.md'), '.claude/CLAUDE.md'],
    ['project', 'codex', join(root, 'AGENTS.md'), 'AGENTS.md'],
  ];
  const out: DocFile[] = [];
  for (const [scope, kind, path, rel] of files) {
    const text = await readText(path);
    if (text !== undefined) {
      const labelMsg = rel ? msg('cf.doc.project', { path: rel }) : msg('cf.doc.global', { path: tilde(path, home) });
      out.push({ scope, kind, label: koText(labelMsg), labelMsg, text });
    }
  }
  return out;
}

/**
 * 훅 명령이 부르는 스크립트 경로 후보: `$CLAUDE_PROJECT_DIR`·`~`·`$HOME`을 풀고, 상대 경로는 저장소 기준.
 * 경로처럼 보이는 낱말(`/` 포함 또는 스크립트 확장자)만.
 */
export function scriptPaths(command: string, root: string, home: string): string[] {
  const out: string[] = [];
  for (const raw of command.split(/\s+/)) {
    let t = raw.replace(/^["']|["';]$/g, '').replace(/["']/g, '');
    if (!t || t.startsWith('-')) continue;
    t = t
      .replace(/^\$\{?CLAUDE_PROJECT_DIR\}?/, root)
      .replace(/^\$\{?HOME\}?/, home)
      .replace(/^~(?=\/)/, home);
    if (t.includes('$')) continue;
    if (!t.includes('/') && !/\.(sh|bash|zsh|py|js|mjs|cjs|ts)$/.test(t)) continue;
    out.push(isAbsolute(t) ? t : resolve(root, t));
  }
  return out;
}

/** 훅 명령 → 스크립트 내용 (읽을 수 있는 첫 경로, 64KB까지) */
export async function readScripts(commands: readonly string[], root: string, home: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const cmd of new Set(commands)) {
    for (const p of scriptPaths(cmd, root, home)) {
      const text = await readText(p, 64 * 1024);
      if (text !== undefined) {
        out[cmd] = text;
        break;
      }
    }
  }
  return out;
}

const INTERPRETERS = /^(?:\S*\/)?(bash|sh|zsh|dash|python[0-9.]*|node|bun|deno|ruby|perl|tsx)$/;

/**
 * 훅 명령이 스크립트 하나를 부르는 단순한 꼴이면 그 경로 (`~/x.sh`, `bash "$CLAUDE_PROJECT_DIR/h.sh"`).
 * 셸 제어(`;`·`&&`·`|`·`if`·`$(`)가 있는 인라인 명령은 undefined.
 */
export function mainScript(command: string, root: string, home: string): string | undefined {
  if (/[;&|`]|\$\(|^\s*(if|case|for|while)\b/.test(command)) return undefined;
  const words = command
    .trim()
    .split(/\s+/)
    .filter((w) => !/^[A-Z_][A-Z0-9_]*=/.test(w));
  let i = 0;
  if (words[0] && INTERPRETERS.test(words[0].replace(/["']/g, ''))) {
    i = 1;
    while (words[i]?.startsWith('-')) i++;
  }
  const w = words[i];
  if (!w) return undefined;
  const [p] = scriptPaths(w, root, home);
  return p;
}

/** 이 저장소 git remote의 `owner/repo` (`.git/config`를 읽기만; 못 읽으면 []) */
export async function readRemoteSlugs(root: string): Promise<string[]> {
  let text = await readText(join(root, '.git', 'config'), 64 * 1024);
  if (text === undefined) {
    // 연결된 worktree: `.git` 파일 → gitdir → commondir
    const link = await readText(join(root, '.git'), 4096);
    const gitdir = link && /^gitdir:\s*(.+)$/m.exec(link)?.[1]?.trim();
    if (gitdir) {
      const abs = resolve(root, gitdir);
      const common = (await readText(join(abs, 'commondir'), 4096))?.trim();
      text = await readText(join(common ? resolve(abs, common) : abs, 'config'), 64 * 1024);
    }
  }
  return text ? remoteSlugs(text) : [];
}
