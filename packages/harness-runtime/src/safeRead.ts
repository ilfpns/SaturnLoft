import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/**
 * Reading repo-controlled files under `.oma/` (and `package.json`) — sec-24 S24-1.
 * A cloned repo can commit these paths as symlinks to `/dev/zero` (or to a huge file): a plain `readFile` then reads
 * until V8's string limit (~0.5 GB per file, several in parallel → the server dies with "heap out of memory").
 * `.oma/config.json`, `.oma/roles/*.md` and `package.json` are read for any office before the committed-`.oma` check
 * (status card, prefix check, the runtime's 5 s office scan), so a session in such a repo was enough.
 * Same rule as the transcript tailer and the conflict scanner (sec-7 S7-3, sec-10 S10-1): open non-blocking (a FIFO
 * never blocks a libuv thread), the opened fd must be a regular file, and it must fit the cap. Missing files still
 * throw ENOENT, so callers keep their "not there" handling.
 */

/** Hand-written files: `.oma/config.json`, role files, the lock, `package.json` */
export const OMA_TEXT_MAX = 1024 * 1024;
/** Files the runtime and agents write: state, gates, conflicts, task instruction/result files */
export const OMA_STATE_MAX = 64 * 1024 * 1024;
/** Role files read per office (sorted by name; the rest are ignored) */
export const OMA_MAX_ROLE_FILES = 64;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

/** UTF-8 text of a regular file of at most `max` bytes, else throws (ENOENT as is, ENOTREG, EFBIG) */
export async function readRegularText(path: string, max: number = OMA_TEXT_MAX): Promise<string> {
  const fh = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw fail('ENOTREG', 'not a regular file');
    if (st.size > max) throw fail('EFBIG', `file too large (over ${max} bytes)`);
    // read through the checked fd (no stat/open race); a file that grew past the cap meanwhile is refused too
    let buf = Buffer.alloc(Math.min(st.size, max) + 1);
    let n = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
      if (n > max) throw fail('EFBIG', `file too large (over ${max} bytes)`);
      if (n === buf.length) {
        const next = Buffer.alloc(Math.min(buf.length * 2, max + 1));
        buf.copy(next, 0, 0, n);
        buf = next;
      }
    }
    return buf.subarray(0, n).toString('utf8');
  } finally {
    await fh.close();
  }
}
