import type { AgentEvent, AgentSource, AgentState } from '@oma/shared';
import { t } from './i18n/index.ts';

/** 쉬운 화면(brief-10)용 작은 순수 함수들 */

/** 에이전트 출처 → 사람이 읽는 이름 */
export function sourceName(source: AgentSource): string {
  switch (source) {
    case 'claude-code':
      return 'Claude Code';
    case 'codex':
      return 'Codex';
    case 'gemini-cli':
      return 'Gemini CLI';
    case 'ollama':
      return 'Ollama';
    case 'api':
      return t('keys.apiKey');
    case 'webhook':
      return t('src.webhook');
    case 'mcp':
      return 'MCP';
  }
}

/**
 * 이 세션을 터미널에서 다시 여는 명령 (터미널 포커스 동작이 없을 때의 "명령 복사", brief-10 §3-16).
 * Claude Code·Codex의 메인 세션만 — 하위 에이전트·다른 출처는 undefined
 */
export function resumeCommand(a: Pick<AgentState, 'id' | 'source' | 'meta'>): string | undefined {
  if (typeof a.meta?.parent === 'string') return undefined;
  if (a.source === 'claude-code' && /^cc:[\w-]+$/.test(a.id)) return `claude --resume ${a.id.slice(3)}`;
  if (a.source === 'codex' && /^codex:[\w-]+$/.test(a.id)) return `codex resume ${a.id.slice(6)}`;
  return undefined;
}

/** "최근 활동" 카드: 최신부터 n줄, 같은 문장은 한 줄로 (최신 시각) */
export function recentActivity(log: readonly AgentEvent[], n = 3): AgentEvent[] {
  const out: AgentEvent[] = [];
  const seen = new Set<string>();
  for (let i = log.length - 1; i >= 0 && out.length < n; i--) {
    const e = log[i]!;
    // 보이는 문장 기준(내용이 있으면 내용, 없으면 상태) — 같은 문장은 최신 한 줄만
    const key = e.detail !== undefined && e.detail !== '' ? `d:${JSON.stringify(e.detail)}` : `k:${e.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/** Claude Code 훅으로 들어온 이벤트가 있나 (연결 화면 "실시간 연결 켜짐") */
export function hooksLive(agents: Record<string, Pick<AgentState, 'source' | 'meta'>>): boolean {
  return Object.values(agents).some((a) => a.source === 'claude-code' && typeof a.meta?.hook === 'string');
}

export type TeamGroupKey = 'work' | 'wait' | 'err' | 'rest';

/** 관제 패널 "팀" 카드: 상태별 4묶음 (일하는 중 · 기다리는 중 · 막힘 · 쉬는 중). 빈 묶음은 뺀다. offline은 세지 않는다 */
export function teamGroups(agents: readonly Pick<AgentState, 'name' | 'status'>[]): { key: TeamGroupKey; names: string[] }[] {
  const g: Record<TeamGroupKey, string[]> = { work: [], wait: [], err: [], rest: [] };
  for (const a of agents) {
    if (a.status === 'offline') continue;
    const k: TeamGroupKey = a.status === 'thinking' || a.status === 'tool' || a.status === 'writing' ? 'work' : a.status === 'waiting-user' ? 'wait' : a.status === 'error' ? 'err' : 'rest';
    g[k].push(a.name);
  }
  return (['work', 'wait', 'err', 'rest'] as const).filter((k) => g[k].length > 0).map((key) => ({ key, names: g[key] }));
}
