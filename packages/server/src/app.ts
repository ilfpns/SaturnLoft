import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { freemem, loadavg, totalmem } from 'node:os';
import type { RepoState, ServerMessage, SourceStatus, SystemStatus } from '@oma/shared';
import { Bus } from './bus.ts';
import { registerWebhookRoutes } from './adapters/webhook.ts';
import { ApiKeyAdapter, LlmClient } from './adapters/apiKey.ts';
import { ConnectionStore } from './connections.ts';
import { noopHarness, type Harness, type HarnessContext } from './harness/index.ts';
import { registerTaskRoutes } from './routes/tasks.ts';
import { registerConnectionRoutes } from './routes/connections.ts';
import { registerRepoRoutes, type RepoSource } from './routes/repos.ts';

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
}

const EMPTY_REPOS: RepoSource = {
  list: () => [],
  get: () => undefined,
  diff: async () => ({ error: 'unknown repo', status: 404 }),
  commit: async () => ({ error: 'unknown repo', status: 404 }),
};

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
    send(socket, { type: 'snapshot', ...bus.snapshot(), repos: opts.repos?.list() ?? [] });
  });

  const offs = [
    bus.on('agent', (agent) => broadcast({ type: 'agent', agent })),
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
