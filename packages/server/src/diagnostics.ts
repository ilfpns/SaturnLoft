import { arch, release } from 'node:os';
import type { AgentState, SourceStatus } from '@oma/shared';
import { redactSecrets } from './redact.ts';

/**
 * "Copy diagnostics" (B38): a plain-text summary the user reviews and pastes into a GitHub issue themselves.
 * Nothing is sent anywhere. Only states and counts — no transcripts, prompts or file contents —
 * and the text is anonymized (home → `~`, repo paths/names → `<repo-N>`) and run through redactSecrets.
 */

/** How many recent error codes the server keeps */
export const ERROR_LOG_LIMIT = 20;

/** Ring buffer of recent API error lines (`<time> <status> <METHOD> <route pattern> [code]`) — no raw URLs or messages */
export class ErrorCodeLog {
  private items: string[] = [];
  constructor(private readonly limit = ERROR_LOG_LIMIT) {}

  push(entry: string): void {
    this.items.push(entry);
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
  }

  list(): readonly string[] {
    return this.items;
  }
}

/** `darwin` → `macOS` etc. (the issue form's OS field) */
export function osFamily(platform: string = process.platform): string {
  return platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform;
}

export interface AnonymizeOptions {
  home?: string;
  /** Repos/offices whose names and paths must not show up (same index for a repo's name and path) */
  repos?: readonly { name?: string; path?: string }[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Repo paths/names → `<repo-N>`, then home → `~`, then secrets → «redacted» */
export function anonymize(text: string, opts: AnonymizeOptions = {}): string {
  let out = text;
  const pairs: { value: string; label: string; path: boolean }[] = [];
  const seen = new Map<string, number>();
  for (const r of opts.repos ?? []) {
    const key = r.path || r.name || '';
    if (!key) continue;
    let n = seen.get(key);
    if (n === undefined) seen.set(key, (n = seen.size + 1));
    const label = `<repo-${n}>`;
    if (r.path && r.path !== '/') pairs.push({ value: r.path, label, path: true });
    if (r.name) pairs.push({ value: r.name, label, path: false });
  }
  // paths first, longest first (a nested repo's path must not be cut by its parent's)
  pairs.sort((a, b) => Number(b.path) - Number(a.path) || b.value.length - a.value.length);
  for (const p of pairs) {
    const re = p.path ? new RegExp(escapeRe(p.value), 'g') : new RegExp(`(?<![\\w.-])${escapeRe(p.value)}(?![\\w-])`, 'g');
    out = out.replace(re, p.label);
  }
  const home = opts.home?.replace(/\/+$/, '');
  if (home) out = out.replace(new RegExp(`${escapeRe(home)}(?![\\w.-])`, 'g'), '~');
  return redactSecrets(out);
}

export interface DiagnosticsInput {
  version: string;
  node?: string;
  platform?: string;
  osRelease?: string;
  arch?: string;
  sources: readonly SourceStatus[];
  agents: readonly AgentState[];
  /** Planner id (`noop` = no external harness) */
  harness: string;
  /** Office harness runtimes running */
  runtimes: number;
  errors: readonly string[];
}

const yn = (v: boolean) => (v ? 'yes' : 'no');

/** Plain-text diagnostics (not anonymized — pass through `anonymize`) */
export function buildDiagnostics(d: DiagnosticsInput): string {
  const counts = new Map<string, number>();
  for (const a of d.agents) counts.set(a.source, (counts.get(a.source) ?? 0) + 1);
  const offices = new Set(d.agents.map((a) => a.office?.id).filter(Boolean)).size;
  const platform = d.platform ?? process.platform;
  const lines = [
    'SaturnLoft diagnostics',
    `Version: ${d.version}`,
    `Node: ${d.node ?? process.version}`,
    `OS: ${osFamily(platform)} (${platform} ${d.osRelease ?? release()}, ${d.arch ?? arch()})`,
    `Harness: ${d.harness === 'noop' ? 'off' : `on (${d.harness})`}; office harnesses running: ${d.runtimes}`,
    `Agents: ${d.agents.length} in ${offices} office(s)`,
    'Adapters:',
    // `id (…)` rather than `id: …` — redactSecrets would read `api-key: detected` as a key/value pair
    ...d.sources.map((s) => `  ${s.id} (detected ${yn(s.detected)}, running ${yn(s.running)}, agents ${counts.get(s.id) ?? 0})`),
    `Recent errors (last ${ERROR_LOG_LIMIT}):`,
    ...(d.errors.length ? d.errors.map((e) => `  ${e}`) : ['  (none)']),
  ];
  return lines.join('\n');
}
