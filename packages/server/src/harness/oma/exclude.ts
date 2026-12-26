import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * `.oma/`를 git 추적에서 빼는 방법: 추적 파일인 `.gitignore`는 절대 건드리지 않고
 * `<git-common-dir>/info/exclude`에 한 줄을 더한다. worktree도 common dir을 쓰므로 함께 적용된다.
 */

export const EXCLUDE_LINE = '.oma/';
const MATCHES = new Set(['.oma', '.oma/', '/.oma', '/.oma/']);

export const excludePath = (commonDir: string) => join(commonDir, 'info', 'exclude');

const hasLine = (text: string) => text.split(/\r?\n/).some((l) => MATCHES.has(l.trim()));

export async function isExcluded(commonDir: string): Promise<boolean> {
  try {
    return hasLine(await readFile(excludePath(commonDir), 'utf8'));
  } catch {
    return false;
  }
}

/** 이미 있으면 아무것도 하지 않는다. 더했으면 true */
export async function ensureExcluded(commonDir: string): Promise<boolean> {
  const path = excludePath(commonDir);
  let text = '';
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    await mkdir(join(commonDir, 'info'), { recursive: true });
  }
  if (hasLine(text)) return false;
  const sep = text === '' || text.endsWith('\n') ? '' : '\n';
  await appendFile(path, `${sep}# Oh-my-Agents harness\n${EXCLUDE_LINE}\n`);
  return true;
}
