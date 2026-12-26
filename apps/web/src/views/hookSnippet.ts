/** Claude Code 훅 연결 스니펫과 웹훅 안내 (순수 함수) */

export const DEFAULT_SERVER = 'http://127.0.0.1:4317';

/** 훅이 보낼 서버 주소: 서버가 알려 준 실제 포트 (OMA_PORT), 모르면 기본 4317 */
export function serverOrigin(port: number | undefined): string {
  return port ? `http://127.0.0.1:${port}` : DEFAULT_SERVER;
}

export const CLAUDE_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Notification',
  'Stop',
  'SubagentStop',
  'SessionEnd',
] as const;

/** 도구 훅은 모든 도구에 걸리도록 matcher "*" */
const TOOL_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse']);

/** 서버가 꺼져 있어도 Claude Code를 막지 않는 명령 (2초 제한, 실패 무시) */
export function hookCommand(server = DEFAULT_SERVER): string {
  return `curl -s -m 2 -X POST ${server}/api/hooks/claude -H 'content-type: application/json' --data-binary @- >/dev/null 2>&1 || true`;
}

interface HookEntry {
  matcher?: string;
  hooks: { type: 'command'; command: string }[];
}

/** ~/.claude/settings.json에 넣을 { hooks: {...} } 객체 */
export function claudeHookSettings(server = DEFAULT_SERVER): { hooks: Record<string, HookEntry[]> } {
  const command = hookCommand(server);
  const hooks: Record<string, HookEntry[]> = {};
  for (const ev of CLAUDE_HOOK_EVENTS) {
    const entry: HookEntry = { hooks: [{ type: 'command', command }] };
    hooks[ev] = [TOOL_EVENTS.has(ev) ? { matcher: '*', ...entry } : entry];
  }
  return { hooks };
}

export function claudeHookSnippet(server = DEFAULT_SERVER): string {
  return JSON.stringify(claudeHookSettings(server), null, 2);
}

export function webhookCurlExample(server = DEFAULT_SERVER): string {
  return [
    `curl -X POST ${server}/api/events \\`,
    `  -H 'content-type: application/json' \\`,
    `  -d '{"agentId":"my-bot","name":"My Bot","kind":"tool","detail":"검색 중"}'`,
  ].join('\n');
}

export interface FieldDoc {
  name: string;
  type: string;
  required: boolean;
  desc: string;
}

export const AGENT_EVENT_FIELDS: readonly FieldDoc[] = [
  { name: 'agentId', type: 'string', required: true, desc: '에이전트 고유 id (200자까지). 같은 id는 같은 캐릭터' },
  { name: 'kind', type: 'string', required: true, desc: 'online · offline · idle · thinking · tool · writing · waiting-user · error · done' },
  { name: 'name', type: 'string', required: false, desc: '표시 이름 (120자까지, 기본값 agentId)' },
  { name: 'source', type: 'string', required: false, desc: 'claude-code · codex · api · ollama · webhook · mcp (기본값 webhook)' },
  { name: 'detail', type: 'string', required: false, desc: '지금 하는 일 한 줄' },
  { name: 'taskId', type: 'string', required: false, desc: '작업 그래프의 Task id' },
  { name: 'tokens', type: '{in, out}', required: false, desc: '이번 이벤트의 토큰 (서버가 누적)' },
  { name: 'model', type: 'string', required: false, desc: '모델 id (예: claude-sonnet-4-6). 단가표에 있으면 비용을 추정' },
  {
    name: 'usage',
    type: '{input, output, cacheRead?, cacheWrite5m?, cacheWrite1h?}',
    required: false,
    desc: '이번 요청의 토큰 사용량 (서버가 누적, 오늘·누적 비용 추정). 있으면 tokens는 무시',
  },
  { name: 'ts', type: 'number', required: false, desc: '시각 epoch ms (기본값 지금)' },
  { name: 'meta', type: 'object', required: false, desc: '자유 형식. meta.parent를 주면 서브에이전트로 표시' },
];
