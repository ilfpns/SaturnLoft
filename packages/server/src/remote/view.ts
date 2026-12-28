import { homedir } from 'node:os';
import { redactSecrets } from '../redact.ts';

/**
 * Everything a phone receives (REST JSON and every WS frame) goes through here (sec-15 M7, S5):
 * - every string is redacted again (the bus already redacts at ingest; this doesn't rely on it)
 * - absolute paths under path-like keys become their last segment (repo name only), so the username and
 *   folder layout never leave the machine; any other mention of the home folder becomes `~`
 * - any other absolute path in free text (outside home: /private/…, /Volumes/…, another user's /Users/…, C:\…)
 *   becomes its last segment (qa-16 B3). Only paths with 2+ segments that start a word: `/clear` and URLs stay.
 */

const PATH_KEYS: ReadonlySet<string> = new Set(['path', 'cwd', 'root', 'worktree', 'transcript', 'actionsLogPath']);
const MAX_DEPTH = 32;

const isAbsolute = (s: string) => s.startsWith('/') || s.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(s);
const lastSegment = (s: string) => s.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

/** One path segment in free text: stops at whitespace, separators, quotes and brackets */
const SEG = '[^\\s\\\\/"\'`()<>\\[\\]{},;]+';
/** An absolute path (POSIX or drive letter) at the start of a word, with at least two segments */
const ABS_IN_TEXT = new RegExp(`(^|[\\s"'\`(\\[{<=,;:])((?:/|[A-Za-z]:[\\\\/])(?:${SEG}[\\\\/])+(?:${SEG})?)`, 'g');
const shortenPaths = (s: string) => s.replace(ABS_IN_TEXT, (_m, pre: string, path: string) => pre + lastSegment(path));

export function remoteView<T>(value: T, home: string = homedir()): T {
  const homeRe = home && home !== '/' ? new RegExp(`${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\\\/]|$)`, 'g') : undefined;
  const str = (s: string) => {
    const r = redactSecrets(s);
    return shortenPaths(homeRe ? r.replace(homeRe, '~') : r);
  };
  const walk = (v: unknown, key: string | undefined, depth: number): unknown => {
    if (typeof v === 'string') return key && PATH_KEYS.has(key) && isAbsolute(v) ? lastSegment(v) : str(v);
    if (v === null || typeof v !== 'object') return v;
    // too deep to be a real payload: drop rather than send unfiltered
    if (depth > MAX_DEPTH) return null;
    if (Array.isArray(v)) return v.map((x) => walk(x, undefined, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, k, depth + 1);
    return out;
  };
  return walk(value, undefined, 0) as T;
}
