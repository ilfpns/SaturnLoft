import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { freemem, loadavg, totalmem } from 'node:os';
import { SNAPSHOT_LOG_LIMIT, type AgentOffice, type AgentState, type RepoState, type ServerMessage, type SourceStatus, type SystemStatus } from '@oma/shared';
import { Bus } from './bus.ts';
import { registerWebhookRoutes } from './adapters/webhook.ts';
import { ApiKeyAdapter, LlmClient } from './adapters/apiKey.ts';
import { ConnectionStore } from './connections.ts';
import { noopHarness, type Harness, type HarnessContext } from './harness/index.ts';
import { registerTaskRoutes } from './routes/tasks.ts';
import { registerConnectionRoutes } from './routes/connections.ts';
import { registerRepoRoutes, type RepoSource } from './routes/repos.ts';
import { registerActionRoutes, type ActionRouteOptions, type ActionSource } from './routes/actions.ts';
import { registerHarnessRoutes, type HarnessSource } from './routes/harness.ts';
import { OmaService } from './harness/oma/service.ts';
import type { NamedPane } from './harness/oma/prefix.ts';
import { GitRunner } from './git/exec.ts';

export interface AppOptions {
  bus?: Bus;
  logger?: boolean;
  /** 트랜스크립트 어댑터 등의 상태 (GET /api/sources) */
  sources?: () => SourceStatus[];
  /** API 키 저장소 (기본 OMA_CONFIG 또는 ~/.oh-my-agents/config.json — 요청이 올 때만 읽는다) */
  connections?: ConnectionStore;
  /** 레지스트리와 같은 인스턴스를 쓰려면 넘긴다 */
  apiKey?: ApiKeyAdapter;
  harness?: Harness;
  /** 테스트용 (ping·LLM 호출) */
  fetch?: typeof fetch;
  /** GET /api/system (ResourceMonitor). 없으면 OS 값만 */
  system?: () => SystemStatus;
  /** 오피스 저장소 상태 (RepoWatcher). 없으면 /api/repos는 빈 목록 */
  repos?: RepoSource;
  /** 저장소 갱신 구독 → WS {type:'repo'} 브로드캐스트. 해제 함수를 돌려준다 */
  onRepo?: (listener: (repo: RepoState) => void) => () => void;
  /** 저장소 안전 조작 (GitActions). 없으면 조작 라우트는 404 */
  actions?: ActionSource | ((llm: LlmClient, store: ConnectionStore) => ActionSource);
  /** 세션 토큰·허용 Origin (테스트용) */
  actionRoutes?: ActionRouteOptions;
  /** 오피스 하네스 `.oma/` (기본: bus의 오피스 + 읽기 전용 GitRunner로 OmaService) */
  harnessOffices?: HarnessSource;
  /** herdr pane 목록 (접두사 중복 검사) */
  herdrPanes?: () => readonly NamedPane[];
}

const NO_ACTIONS: ActionSource = {
  preview: async () => ({ error: 'unknown repo', status: 404 }),
  execute: async () => ({ error: 'unknown repo', status: 404 }),
  draft: async () => ({ error: 'unknown repo', status: 404 }),
  info: async () => ({ log: [], autoFetch: false }),
  setAutoFetch: () => false,
};

const EMPTY_REPOS: RepoSource = {
  list: () => [],
  get: () => undefined,
  diff: async () => ({ error: 'unknown repo', status: 404 }),
  commit: async () => ({ error: 'unknown repo', status: 404 }),
};

/** WS로 보낼 에이전트: 로그는 최근 SNAPSHOT_LOG_LIMIT개만 (전체는 GET /api/agents/:id/log) */
export function wireAgent(a: AgentState): AgentState {
  return a.log.length > SNAPSHOT_LOG_LIMIT ? { ...a, log: a.log.slice(-SNAPSHOT_LOG_LIMIT) } : a;
}

/** webhook은 라우트라서 항상 켜져 있다. */
const WEBHOOK_SOURCE: SourceStatus = { id: 'webhook', detected: true, running: true };

/** Fastify 앱을 만든다. listen은 호출하지 않는다 (테스트에서 inject로 쓴다). */
export async function buildApp(
  opts: AppOptions = {},
): Promise<{ app: FastifyInstance; bus: Bus; llm: LlmClient; harness: Harness }> {
  const bus = opts.bus ?? new Bus();
  const app = Fastify({ logger: opts.logger ?? false });
  await app.register(websocket);

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/agents', async () => bus.snapshot());
  app.get<{ Params: { id: string }; Querystring: { since?: string } }>('/api/agents/:id/log', async (req, reply) => {
    const raw = req.query.since;
    const since = raw === undefined || raw === '' ? undefined : Number(raw);
    if (since !== undefined && !Number.isFinite(since)) return reply.code(400).send({ error: 'since must be epoch ms' });
    const log = bus.log(req.params.id, since);
    if (!log) return reply.code(404).send({ error: 'unknown agent' });
    return { log };
  });
  app.get('/api/sources', async () => [...(opts.sources?.() ?? []), WEBHOOK_SOURCE]);
  app.get('/api/system', async (): Promise<SystemStatus> =>
    opts.system?.() ?? {
      aiProcs: { count: 0, cpu: 0, rssMb: 0 },
      loadavg: loadavg(),
      totalMemMb: Math.round(totalmem() / 1048576),
      freeMemMb: Math.round(freemem() / 1048576),
      ts: Date.now(),
    },
  );
  const emit = (e: Parameters<Bus['emit']>[0]) => void bus.emit(e);
  registerWebhookRoutes(app, emit);

  const fetchOpt = opts.fetch ? { fetch: opts.fetch } : {};
  const store = opts.connections ?? new ConnectionStore();
  const apiKey = opts.apiKey ?? new ApiKeyAdapter(store, fetchOpt);
  const llm = new LlmClient(store, emit, fetchOpt);
  const harness = opts.harness ?? noopHarness;
  const ctx: HarnessContext = { bus, agents: () => bus.snapshot().agents, llm };
  registerTaskRoutes(app, bus, harness, ctx);
  registerConnectionRoutes(app, store, apiKey, emit, (id) => bus.remove(id));
  registerRepoRoutes(app, opts.repos ?? EMPTY_REPOS);
  const actions = typeof opts.actions === 'function' ? opts.actions(llm, store) : (opts.actions ?? NO_ACTIONS);
  const { guard } = registerActionRoutes(app, actions, opts.actionRoutes);
  const offices = () => {
    const map = new Map<string, AgentOffice>();
    for (const a of bus.snapshot().agents) if (a.office) map.set(a.office.id, a.office);
    return [...map.values()];
  };
  registerHarnessRoutes(app, opts.harnessOffices ?? new OmaService({ offices, runner: new GitRunner(), ...(opts.herdrPanes ? { panes: opts.herdrPanes } : {}) }), guard);

  const clients = new Set<WebSocket>();
  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };
  const broadcast = (msg: ServerMessage) => {
    for (const ws of clients) send(ws, msg);
  };

  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    const snap = bus.snapshot();
    send(socket, { type: 'snapshot', agents: snap.agents.map(wireAgent), tasks: snap.tasks, repos: opts.repos?.list() ?? [] });
  });

  const offs = [
    bus.on('agent', (agent) => broadcast({ type: 'agent', agent: wireAgent(agent) })),
    bus.on('event', (event) => broadcast({ type: 'event', event })),
    bus.on('tasks', (tasks) => broadcast({ type: 'tasks', tasks })),
    bus.on('removed', (id) => broadcast({ type: 'agent-removed', id })),
    ...(opts.onRepo ? [opts.onRepo((repo) => broadcast({ type: 'repo', officeId: repo.officeId, repo }))] : []),
    bus.on('event', (e) => {
      try {
        harness.onEvent?.(e, ctx);
      } catch (err) {
        app.log.error({ err, harness: harness.id }, 'harness.onEvent failed');
      }
    }),
  ];
  app.addHook('onClose', async () => {
    for (const off of offs) off();
    for (const ws of clients) ws.close();
    clients.clear();
  });

  return { app, bus, llm, harness };
}
