import type { AgentSource } from '@oma/shared';
import { isRecord } from './util.ts';

export type HerdrStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

/** herdr pane 하나 (필요한 필드만) */
export interface HerdrPane {
  paneId: string;
  /** 우리 쪽 agentId (트랜스크립트·훅과 합쳐지도록) */
  agentId: string;
  source: AgentSource;
  /** herdr가 붙인 에이전트 종류 (claude, codex, …) */
  agent: string;
  /** herdr가 아는 세션 id (agent_session.value) */
  sessionId?: string;
  /** herdr agent 이름 (예: oma-dev). 없을 수 있음 */
  name?: string;
  /** 이름이 없을 때 보여 줄 터미널 제목 */
  title?: string;
  status: HerdrStatus;
  workspaceId?: string;
  tabId?: string;
  cwd?: string;
}

const STATUSES: ReadonlySet<string> = new Set(['idle', 'working', 'blocked', 'done', 'unknown']);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** `herdr agent list` JSON → pane 목록. 형식이 이상하면 null. */
export function parseHerdrList(json: unknown): HerdrPane[] | null {
  if (!isRecord(json) || !isRecord(json.result) || !Array.isArray(json.result.agents)) return null;
  const panes: HerdrPane[] = [];
  for (const a of json.result.agents) {
    if (!isRecord(a)) continue;
    const paneId = str(a.pane_id);
    if (!paneId) continue;
    const agent = str(a.agent) ?? 'unknown';
    const session = isRecord(a.agent_session) ? str(a.agent_session.value) : undefined;
    let agentId = `herdr:${paneId}`;
    let source: AgentSource = 'webhook';
    if (agent === 'claude' && session) {
      agentId = `cc:${session}`;
      source = 'claude-code';
    } else if (agent === 'codex' && session) {
      agentId = `codex:${session}`;
      source = 'codex';
    } else if (agent === 'claude') source = 'claude-code';
    else if (agent === 'codex') source = 'codex';
    const status = str(a.agent_status);
    const pane: HerdrPane = {
      paneId,
      agentId,
      source,
      agent,
      status: status && STATUSES.has(status) ? (status as HerdrStatus) : 'unknown',
    };
    if (session) pane.sessionId = session;
    const name = str(a.name);
    const title = str(a.terminal_title_stripped);
    const ws = str(a.workspace_id);
    const tab = str(a.tab_id);
    const cwd = str(a.cwd);
    if (name) pane.name = name;
    if (title) pane.title = title;
    if (ws) pane.workspaceId = ws;
    if (tab) pane.tabId = tab;
    if (cwd) pane.cwd = cwd;
    panes.push(pane);
  }
  return panes;
}
