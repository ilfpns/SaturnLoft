import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * dev-86: the lead's reply from its own Claude Code transcript (read-only, `~/.claude/projects/<cwd>/<session>.jsonl`).
 * The screen hides a multi-line paste as "[Pasted text #1 +N lines]" and a long reply scrolls the echo away, so the
 * transcript is read first and the screen parse stays the fallback.
 */

/** what herdr knows about the lead pane */
export interface ChatPaneInfo {
  /** herdr agent kind (claude, codex, …) */
  agent: string;
  sessionId?: string;
  cwd?: string;
}

/** how much of a transcript's end is read (some are 100+ MB) */
export const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;
/** a transcript user turn may be written a little before our clock says we sent it */
const TURN_SLACK_MS = 60_000;
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/;

type Line = { type?: unknown; isSidechain?: unknown; timestamp?: unknown; message?: { role?: unknown; content?: unknown } };

/** the plain text a user / assistant line carries (string content or its text parts) */
function textParts(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((p) => (p && typeof p === 'object' && (p as { type?: unknown }).type === 'text' && typeof (p as { text?: unknown }).text === 'string' ? [(p as { text: string }).text] : []));
}

const hasPart = (content: unknown, kind: string): boolean => Array.isArray(content) && content.some((p) => p && typeof p === 'object' && (p as { type?: unknown }).type === kind);

/**
 * The reply to what we sent: find the last main-thread user prompt that carries the first line of `sent` (written no
 * earlier than `sentAt` minus a minute), then take the assistant text after its last tool call, up to the next prompt.
 * undefined = our turn is not in this transcript; '' = the turn is there but has no text (yet).
 */
export function replyFromTranscript(jsonl: string, sent: string, sentAt: number): string | undefined {
  const mark = sent.split('\n')[0]!.trim();
  if (mark.length < 2) return undefined;
  const lines: Line[] = [];
  for (const raw of jsonl.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const j = JSON.parse(raw) as unknown;
      if (j && typeof j === 'object') lines.push(j as Line);
    } catch {
      // the first line of a tail read is usually cut
    }
  }
  const isPrompt = (l: Line) => l.type === 'user' && l.isSidechain !== true && !hasPart(l.message?.content, 'tool_result') && textParts(l.message?.content).join('\n').trim().length > 0;
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (!isPrompt(l) || !textParts(l.message?.content).some((t) => t.includes(mark))) continue;
    const ts = typeof l.timestamp === 'string' ? Date.parse(l.timestamp) : NaN;
    if (Number.isFinite(ts) && ts < sentAt - TURN_SLACK_MS) break;
    start = i;
    break;
  }
  if (start < 0) return undefined;
  let texts: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (isPrompt(l)) break;
    if (l.type !== 'assistant' || l.isSidechain === true) continue;
    const content = l.message?.content;
    // the answer is what the lead wrote after its last tool call ("let me check…" lines before it are not)
    if (hasPart(content, 'tool_use')) {
      texts = [];
      continue;
    }
    const t = textParts(content).join('\n').trim();
    if (t) texts.push(t);
  }
  return texts.join('\n\n');
}

/** the folder name Claude Code uses for a cwd (every character outside [A-Za-z0-9] → "-") */
export const claudeProjectDir = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');

/** the last `bytes` of a file (whole file when smaller) */
export async function readTail(file: string, bytes = TRANSCRIPT_TAIL_BYTES): Promise<string> {
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    await fh.close();
  }
}

/**
 * Transcripts that may hold the turn: the pane's session file first, then (a session id can lag after /clear or a
 * resume) the newest other transcripts in the same project folder written since we sent.
 */
export async function claudeTranscripts(projectsRoot: string, info: ChatPaneInfo, sentAt: number): Promise<string[]> {
  if (info.agent !== 'claude') return [];
  const dirs: string[] = [];
  if (info.cwd) dirs.push(join(projectsRoot, claudeProjectDir(info.cwd)));
  const out: string[] = [];
  const session = info.sessionId && SESSION_RE.test(info.sessionId) ? `${info.sessionId}.jsonl` : undefined;
  if (session) {
    for (const d of dirs) if (await stat(join(d, session)).then((s) => s.isFile(), () => false)) out.push(join(d, session));
    if (!out.length) {
      // cwd unknown or moved: look the session up by name
      const all = await readdir(projectsRoot).catch(() => [] as string[]);
      for (const d of all) {
        const f = join(projectsRoot, d, session);
        if (await stat(f).then((s) => s.isFile(), () => false)) {
          out.push(f);
          dirs.push(join(projectsRoot, d));
          break;
        }
      }
    }
  }
  for (const d of dirs.slice(0, 1)) {
    const files = await readdir(d).catch(() => [] as string[]);
    const recent: { f: string; m: number }[] = [];
    for (const name of files) {
      if (!name.endsWith('.jsonl') || name === session) continue;
      const s = await stat(join(d, name)).catch(() => undefined);
      if (s?.isFile() && s.mtimeMs >= sentAt - TURN_SLACK_MS) recent.push({ f: join(d, name), m: s.mtimeMs });
    }
    out.push(...recent.sort((a, b) => b.m - a.m).slice(0, 3).map((x) => x.f));
  }
  return out;
}

/** the reply from the lead's Claude transcript, or undefined (not Claude, no file, turn not found, no text) */
export async function claudeTranscriptReply(projectsRoot: string, info: ChatPaneInfo, sent: string, sentAt: number): Promise<string | undefined> {
  for (const f of await claudeTranscripts(projectsRoot, info, sentAt)) {
    const text = replyFromTranscript(await readTail(f).catch(() => ''), sent, sentAt);
    if (text) return text;
  }
  return undefined;
}
