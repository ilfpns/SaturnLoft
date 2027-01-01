import type { Gate, HarnessRuntimeState, Task } from './task.ts';
import type { Conflict } from './conflicts.ts';
import type { AgentWork, RepoState } from './git.ts';
import type { RemoteStatus } from './remote.ts';
import type { MasterHead, ProgressEvent } from './master.ts';

export type AgentSource = 'claude-code' | 'codex' | 'gemini-cli' | 'api' | 'ollama' | 'webhook' | 'mcp';

export type AgentKind =
  | 'online'
  | 'offline'
  | 'idle'
  | 'thinking'
  | 'tool'
  | 'writing'
  | 'waiting-user'
  | 'error'
  | 'done';

export const AGENT_SOURCES: readonly AgentSource[] = ['claude-code', 'codex', 'gemini-cli', 'api', 'ollama', 'webhook', 'mcp'];

export const AGENT_KINDS: readonly AgentKind[] = [
  'online',
  'offline',
  'idle',
  'thinking',
  'tool',
  'writing',
  'waiting-user',
  'error',
  'done',
];

/** 하루치 사용량 (로컬 날짜 버킷) */
export interface DailyUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** 추정 비용 (모르는 모델이면 없음) */
  costUsd?: number;
}

/**
 * 한 번의 요청에서 쓴 토큰 (웹훅 `usage`). 서버가 에이전트 usage에 더한다 (오늘·누적 비용 추정).
 * model이 있으면 에이전트 모델도 바꾼다.
 */
export interface UsageDelta {
  model?: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

/** 세션 전체 누적 사용량 (어댑터가 계산한 절대값 스냅샷) */
export interface AgentUsage {
  model?: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** 추정 비용 (공개 단가 기준). 모르는 모델이면 없음 */
  costUsd?: number;
  /** 마지막 요청의 컨텍스트 크기 */
  contextTokens?: number;
  contextWindow?: number;
  /** 사용자 요청 수 */
  turns: number;
  /** 세션 첫 기록 시각 */
  firstTs?: number;
  /** 로컬 날짜(YYYY-MM-DD) → 그날 사용량. 최근 14일만 */
  daily?: Record<string, DailyUsage>;
}

/** 에이전트가 속한 오피스 = 작업(프로젝트). 같은 git 저장소면 같은 오피스 */
export interface AgentOffice {
  id: string;
  name: string;
  /** git 최상위 폴더(또는 cwd). 공용 라운지·직접 지정이면 '' */
  path: string;
}

export const LOUNGE_OFFICE: AgentOffice = { id: 'lounge', name: '공용 라운지', path: '' };

/** WS(snapshot·agent)로 보내는 에이전트당 로그 개수 */
export const SNAPSHOT_LOG_LIMIT = 100;

/** 에이전트 프로세스 자원 사용 */
export interface AgentResources {
  pid?: number;
  /** CPU % (100 = 코어 하나) */
  cpu: number;
  rssMb: number;
  ts: number;
}

/** GET /api/system */
export interface SystemStatus {
  aiProcs: { count: number; cpu: number; rssMb: number };
  loadavg: number[];
  totalMemMb: number;
  freeMemMb: number;
  /** 실제 사용 중인 메모리 (macOS: active + wired + compressor, Linux: MemTotal - MemAvailable) */
  usedMemMb?: number;
  ts: number;
}

/** GET /api/info — 화면에 보일 실제 서버 설정 (훅 스니펫 주소, 작업 기록 경로) */
export interface ServerInfo {
  /** 서버가 듣는 포트 (OMA_PORT, 기본 4317) */
  port: number;
  /** `<version>+<git short hash>` */
  version: string;
  /** 저장소 안전 조작 기록 파일 (OMA_GIT_ACTIONS_LOG, 기본 ~/.oh-my-agents/git-actions.log) */
  actionsLogPath: string;
  /** Team features (ee/) are on: OMA_EE=1 or config `ee.enabled` (default off) */
  ee?: boolean;
  /** Server Node version (`process.version`) — "Report a bug" prefill */
  node?: string;
  /** OS family: `macOS` / `Linux` / `Windows` (or the raw platform) — "Report a bug" prefill */
  os?: string;
  /** started by the desktop app (OMA_DESKTOP=1): the app, not a terminal, owns this server */
  desktop?: boolean;
}

/** GET /api/herdr — live herdr check (harness wizard step 0, graph banner "Check again") */
export interface HerdrCheck {
  /** herdr binary found now (HERDR_BIN_PATH or PATH, looked up on every request) */
  installed: boolean;
  /** this server was started with herdr and the herdr server answers, so the harness can send instructions */
  connected: boolean;
  /**
   * this server was started with herdr (false + installed = restart needed). Absent on older servers.
   * started && !connected = herdr is installed but its server isn't running / answering (qa-23 M2)
   */
  started?: boolean;
  /** why herdr doesn't answer: not-running (no herdr server), no-workspace (server up, no workspace yet — M9), error */
  down?: 'not-running' | 'no-workspace' | 'error';
}

/** 어댑터가 만들어 내는 통합 이벤트. 캐릭터와 대시보드는 이것만 본다. */
export interface AgentEvent {
  agentId: string;
  source: AgentSource;
  kind: AgentKind;
  name?: string;
  detail?: string;
  taskId?: string;
  tokens?: { in: number; out: number };
  /** epoch ms */
  ts: number;
  meta?: Record<string, unknown>;
  /**
   * 서버 내부용 반영 방식 (기본 'normal'):
   * - 'weak': 지금 thinking/tool/writing 중이면 상태를 덮지 않는다 (더 구체적인 어댑터 우선). 없으면 만든다.
   * - 'meta': 상태·로그는 그대로 두고 name/meta만 갱신한다. 아직 없는 에이전트면 생길 때 적용한다.
   */
  mode?: 'normal' | 'weak' | 'meta';
  /** 세션 누적 사용량 스냅샷. 있으면 에이전트 usage를 통째로 바꾸고, tokens는 여기서 다시 계산한다(e.tokens 무시). */
  usage?: AgentUsage;
  /** 이번 이벤트의 사용량 (웹훅 usage·model). 서버가 누적한다. usage(스냅샷)가 있으면 무시 */
  usageDelta?: UsageDelta;
}

/**
 * Fixed status words adapters put in `detail` (qa-28 N5). These are wire codes, not UI text: the web shows `ad.<key>` in the
 * app language (`detailText`). The Korean value is what older builds sent, so stored logs keep matching — change it only here
 */
export const ADAPTER_DETAIL = {
  apiError: 'API 오류',
  interrupted: '사용자가 중단함',
  handling: '사용자 요청 처리 중',
  toolError: '도구 오류',
  sessionEnded: '세션 종료',
  herdrBlocked: 'herdr: 승인/질문 대기',
  noModels: '로드된 모델 없음',
  modelLoaded: '모델 로드됨',
  modelUnloaded: '모델 내려감',
  ollamaDown: 'Ollama 응답 없음',
  connected: '연결됨',
  connectFailed: '연결 실패',
  callFailed: '호출 실패',
} as const;
export type AdapterDetailKey = keyof typeof ADAPTER_DETAIL;

/** 버스가 이벤트를 모아 만든 에이전트 현재 상태. */
export interface AgentState {
  id: string;
  name: string;
  source: AgentSource;
  status: AgentKind;
  detail?: string;
  lastTs: number;
  /** 지금 상태가 시작된 시각 (epoch ms) */
  statusSince?: number;
  /** 누적 토큰 (호환용: usage가 있으면 in = input+cacheRead+cacheWrite, out = output) */
  tokens: { in: number; out: number };
  usage?: AgentUsage;
  resources?: AgentResources;
  /** 서버가 cwd(→ git 최상위)·부모·meta.office로 정한 오피스 */
  office?: AgentOffice;
  /** 최근 이벤트 (서버는 500개까지, WS로는 최근 SNAPSHOT_LOG_LIMIT개만 — 전체는 GET /api/agents/:id/log) */
  log: AgentEvent[];
  /** meta.displayName(문자열)이 있으면 name보다 우선한다 (예: herdr pane 이름) */
  meta?: Record<string, unknown>;
  /** 이 세션이 만든 개발물 (오피스가 git 저장소이고 트랜스크립트가 있을 때) */
  work?: AgentWork;
}

/** GET /api/sources 항목 */
export interface SourceStatus {
  id: string;
  detected: boolean;
  running: boolean;
  /** 어댑터별 추가 정보 (예: herdr { panes }) */
  info?: Record<string, unknown>;
}

/** 서버 → 웹 WebSocket 메시지 */
export type ServerMessage =
  /** tasks: 외부 하네스 Task + 오피스 하네스 Task(office 있음) */
  /** version: 서버 빌드 버전 (`<package version>+<git short hash>`) — 페이지 빌드와 다르면 새로고침 안내 */
  /** conflicts: 오피스 id → 충돌 목록 (불러온 오피스만) */
  | { type: 'snapshot'; agents: AgentState[]; tasks: Task[]; repos?: RepoState[]; runtimes?: HarnessRuntimeState[]; conflicts?: Record<string, Conflict[]>; /** kept projects (dev2-56) */ projects?: AgentOffice[]; version?: string }
  /** dev2-56 (qa-38 A1): projects kept listed (team or goal history) with or without a live agent — the whole list on change */
  | { type: 'projects'; projects: AgentOffice[] }
  | { type: 'agent'; agent: AgentState }
  | { type: 'event'; event: AgentEvent }
  | { type: 'tasks'; tasks: Task[] }
  /** offline으로 오래 지나 목록에서 지워짐 */
  | { type: 'agent-removed'; id: string }
  /** 오피스 저장소 상태 갱신 */
  | { type: 'repo'; officeId: string; repo: RepoState }
  /** 오피스 하네스 Task 하나 갱신 (`tasks`는 외부 하네스용 전체 목록) */
  | { type: 'task'; officeId: string; task: Task }
  /** 오피스 하네스 런타임 상태 (running/paused) */
  | { type: 'harness-runtime'; officeId: string; runtime: HarnessRuntimeState }
  /** 오피스 하네스 게이트 목록 (바뀔 때마다 전체) */
  | { type: 'gates'; officeId: string; gates: Gate[] }
  /** Master 대화 진행 줄·카드 하나 (NS1a D118, 같은 id는 제자리 갱신) */
  | { type: 'progress'; officeId: string; event: ProgressEvent }
  /** "지금 확인할 것" 개수·Master 머리가 바뀜 (목록은 GET …/inbox) */
  /** asking: herdr agents whose permission question is an inbox item — the web doesn't count them again as waiting agents (qa-28 M2) */
  | { type: 'inbox'; officeId: string; count: number; head: MasterHead; asking?: string[] }
  /** 오피스 충돌 목록 (검사할 때마다 전체: 해결 필요 + 자동 처리 기록) */
  | { type: 'conflicts'; officeId: string; conflicts: Conflict[] }
  /** Phone access status changed (local /ws only — never sent to phones): header "Phone access ON" indicator */
  | { type: 'remote'; status: RemoteStatus };
