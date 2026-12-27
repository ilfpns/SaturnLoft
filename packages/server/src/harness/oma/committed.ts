import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitRunner } from '../../git/exec.ts';

/**
 * sec-7 S7-2: is `<root>/<name>` on disk the same entry as some top-level path committed in HEAD under a different spelling?
 * Case-insensitive (macOS/Windows default) or normalizing file systems open a committed `.OMA/` as `.oma/`, while the tree
 * lookup `HEAD:.oma` is exact. Compare file identity (dev+ino) of every top-level HEAD entry with `<root>/<name>`.
 */
export async function committedUnderOtherCase(runner: Pick<GitRunner, 'git'>, root: string, name: string): Promise<boolean> {
  const here = await lstat(join(root, name)).catch(() => undefined);
  if (!here) return false;
  let out: string;
  try {
    out = await runner.git(['ls-tree', '-z', '--name-only', 'HEAD'], { cwd: root });
  } catch {
    return false; // no commits yet
  }
  for (const entry of out.split('\0')) {
    if (!entry || entry === name) continue;
    const st = await lstat(join(root, entry)).catch(() => undefined);
    if (st && st.dev === here.dev && st.ino === here.ino) return true;
  }
  return false;
}
