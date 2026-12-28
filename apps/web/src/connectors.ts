import type { AgentSource, ConnectionInfo } from '@oma/shared';
import { REPO_URL } from './config.ts';

/**
 * Connector catalog (brief-15): 6 kind glyphs instead of per-tool pictures (no vendor logos),
 * tags (BETA · Observe only · Soon · No key · Runs the harness) and the Connections screen groups.
 */

export type ConnKind = 'cli' | 'ide' | 'cloud' | 'local' | 'mux' | 'hook';
export const CONN_KINDS: readonly ConnKind[] = ['cli', 'ide', 'cloud', 'local', 'mux', 'hook'];

/** Kind colours — never the status colours (green · blue · amber · red · grey) */
export const KIND_COLOR: Record<ConnKind, string> = {
  cli: '#8fe3d0',
  ide: '#f0a8d8',
  cloud: '#d2b4ff',
  local: '#f0bfa0',
  mux: '#b9c0d0',
  hook: '#7fd8ff',
};

type Px = readonly [x: number, y: number, w: number, h: number];
/** 16×16 glyphs, coordinates from the mockup `GLY` object (local = laptop, brief-15 §3-1) */
export const KIND_PIXELS: Record<ConnKind | 'eye', readonly Px[]> = {
  cli: [[2, 4, 2, 2], [4, 6, 2, 2], [6, 8, 2, 2], [4, 10, 2, 2], [2, 12, 2, 2], [9, 12, 5, 2]],
  ide: [[1, 2, 14, 2], [1, 2, 2, 12], [13, 2, 2, 12], [1, 12, 14, 2], [5, 6, 2, 2], [4, 8, 2, 2], [5, 10, 1, 1], [9, 6, 2, 2], [10, 8, 2, 2]],
  cloud: [[6, 4, 5, 2], [4, 6, 9, 2], [2, 8, 12, 3], [3, 11, 10, 2]],
  local: [[3, 3, 10, 7], [1, 11, 14, 2], [6, 13, 4, 1]],
  mux: [[1, 1, 6, 6], [9, 1, 6, 6], [1, 9, 6, 6], [9, 9, 6, 6]],
  hook: [[2, 2, 2, 2], [4, 4, 2, 2], [6, 6, 2, 2], [8, 8, 2, 2], [6, 12, 8, 2], [12, 6, 2, 8]],
  eye: [[4, 5, 8, 1], [2, 6, 3, 1], [11, 6, 3, 1], [1, 7, 2, 2], [13, 7, 2, 2], [2, 9, 3, 1], [11, 9, 3, 1], [4, 10, 8, 1], [7, 7, 2, 2]],
};
/** Laptop screen cut-out + two text lines (drawn over the `local` body) */
export const LOCAL_SCREEN: readonly Px[] = [[4, 4, 8, 5]];
export const LOCAL_LINES: readonly Px[] = [[5, 5, 3, 1], [5, 7, 5, 1]];

export type ConnTag = 'beta' | 'observe' | 'soon' | 'nokey' | 'harness';

/** Agent source → kind (webhook/MCP report in from outside) */
export function sourceKind(source: AgentSource): ConnKind {
  switch (source) {
    case 'claude-code':
    case 'codex':
    case 'gemini-cli':
      return 'cli';
    case 'ollama':
      return 'local';
    case 'api':
      return 'cloud';
    case 'webhook':
    case 'mcp':
      return 'hook';
  }
}

/** Agent → kind. An API key agent on this computer (server sets `meta.local`) is a local model, not a cloud API */
export function agentKind(a: { source: AgentSource; meta?: Record<string, unknown> | undefined }): ConnKind {
  if (a.source === 'api' && a.meta?.local === true) return 'local';
  return sourceKind(a.source);
}

/** Adapters with a "new connector" tag (Gemini CLI onwards) */
export const BETA_SOURCES: ReadonlySet<string> = new Set(['gemini-cli']);

/** SourceStatus id (`/api/sources`) → kind */
export const SOURCE_STATUS_KIND: Record<string, ConnKind> = {
  'claude-code': 'cli',
  codex: 'cli',
  'gemini-cli': 'cli',
  herdr: 'mux',
  ollama: 'local',
  'api-key': 'cloud',
  webhook: 'hook',
};
export const sourceStatusKind = (id: string): ConnKind => SOURCE_STATUS_KIND[id] ?? 'hook';

/** Tags shown next to a source card */
export function sourceTags(id: string): ConnTag[] {
  const tags: ConnTag[] = [];
  if (BETA_SOURCES.has(id)) tags.push('beta');
  if (id === 'herdr') tags.push('harness');
  return tags;
}

/** Key presets shown as "Ready to connect" cards (they open the key dialog pre-selected) */
export type ReadyPreset = 'lmstudio' | 'llamacpp' | 'vllm' | 'openrouter' | 'groq';
export interface PresetCard {
  id: ReadyPreset;
  name: string;
  kind: ConnKind;
  /** host:port the preset points at — used to hide presets that already have a key */
  host: string;
}
export const PRESET_CARDS: readonly PresetCard[] = [
  { id: 'lmstudio', name: 'LM Studio', kind: 'local', host: '127.0.0.1:1234' },
  { id: 'llamacpp', name: 'llama.cpp', kind: 'local', host: '127.0.0.1:8080' },
  { id: 'vllm', name: 'vLLM', kind: 'local', host: '127.0.0.1:8000' },
  { id: 'openrouter', name: 'OpenRouter', kind: 'cloud', host: 'openrouter.ai' },
  { id: 'groq', name: 'Groq', kind: 'cloud', host: 'api.groq.com' },
];

/** "host:port" of a base URL, localhost/[::1] folded into 127.0.0.1 */
export function hostOf(baseUrl: string | undefined): string | undefined {
  const m = /^https?:\/\/([^/?#@]+)/i.exec(baseUrl ?? '');
  if (!m) return undefined;
  return m[1]!.toLowerCase().replace(/^(localhost|\[::1\])(?=:|$)/, '127.0.0.1');
}

/** Preset cards whose address has no key yet */
export function unusedPresets(keys: readonly Pick<ConnectionInfo, 'baseUrl'>[]): PresetCard[] {
  const used = new Set(keys.map((k) => hostOf(k.baseUrl)).filter(Boolean));
  return PRESET_CARDS.filter((p) => !used.has(p.host));
}

/** Coming in the next version (dimmed chips, brief-15 §3-4 ③) */
export interface SoonItem {
  name: string;
  kind: ConnKind;
  /** multiplexers we will only watch */
  observe?: boolean;
}
export const SOON_VERSION = 'v0.5';
export const SOON: readonly SoonItem[] = [
  { name: 'Cursor', kind: 'ide' },
  { name: 'OpenCode', kind: 'cli' },
  { name: 'Aider', kind: 'cli' },
  { name: 'Cline · Roo', kind: 'ide' },
  { name: 'Copilot CLI', kind: 'cli' },
  { name: 'Cursor CLI', kind: 'cli' },
  { name: 'tmux', kind: 'mux', observe: true },
  { name: 'Zellij', kind: 'mux', observe: true },
  { name: 'Conductor', kind: 'mux', observe: true },
  { name: 'Claude Squad', kind: 'mux', observe: true },
];

/** GitHub "Request a connector" issue form */
export const REQUEST_CONNECTOR_URL = `${REPO_URL}/issues/new?template=connector.yml`;

/** Category filter: 'all' or one kind */
export type KindFilter = 'all' | ConnKind;
export const matchesKind = (filter: KindFilter, kind: ConnKind): boolean => filter === 'all' || filter === kind;

/** Distinct kinds among agents, in catalog order — lobby card glyph row (max `max` + "+N") */
export function kindsOf(agents: readonly { source: AgentSource; meta?: Record<string, unknown> | undefined }[], max = 4): { shown: ConnKind[]; more: number } {
  const present = new Set(agents.map((a) => agentKind(a)));
  const all = CONN_KINDS.filter((k) => present.has(k));
  return { shown: all.slice(0, max), more: Math.max(0, all.length - max) };
}
