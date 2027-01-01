import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { freemem, homedir, loadavg, totalmem } from 'node:os';
import { isSummaryLang, msg, SNAPSHOT_LOG_LIMIT, type AgentOffice, type AgentState, type HarnessStatus, type HerdrCheck, type RepoState, type RoleDef, type ServerInfo, type ServerMessage, type SourceStatus, type SystemStatus } from '@oma/shared';
import { Bus } from './bus.ts';
import { registerWebhookRoutes } from './adapters/webhook.ts';
import { ApiKeyAdapter, LlmClient } from './adapters/apiKey.ts';
import { ConnectionStore } from './connections.ts';
import { noopHarness, type Harness, type HarnessContext } from './harness/index.ts';
import { registerTaskRoutes } from './routes/tasks.ts';
import { registerConnectionRoutes } from './routes/connections.ts';
import { registerRepoRoutes, type RepoSource } from './routes/repos.ts';
import { allowedOrigins, registerActionRoutes, type ActionRouteOptions, type ActionSource, type CsrfGuard } from './routes/actions.ts';
import { registerLocalGate } from './security.ts';
import { registerHarnessRoutes, type HarnessSource } from './routes/harness.ts';
import { registerGitInitRoutes } from './routes/gitInit.ts';
import { GitInitService } from './git/gitInit.ts';
import { errBody, isOmaError, omaError, OmaService, type OmaError } from './harness/oma/service.ts';
import { MasterFlow } from './harness/master/flow.ts';
import { registerMasterRoutes } from './routes/master.ts';
import { GitRunner } from './git/exec.ts';
import { HarnessRuntimes, type HarnessRuntimesOptions, type RuntimeInfoSource } from './harness/runtime/runtimes.ts';
import { execHerdr, leadPlanner, type GitPort, type GuardPolicy, type HarnessRuntime, type HerdrExec } from '@oma/harness-runtime';
import { GuardFiles } from './harness/oma/guard.ts';
import { RoleTrust } from './harness/oma/roleTrust.ts';
import { redactSecrets } from './redact.ts';
import { registerHarnessSecurityRoutes } from './routes/harnessSecurity.ts';
import { registerRuntimeRoutes } from './routes/harnessRuntime.ts';
import { registerConflictRoutes } from './routes/conflicts.ts';
import { registerAutoStartRoutes, registerRoleRoutes } from './routes/roles.ts';
import { registerChatRoutes } from './routes/chat.ts';
import { ChatService, type ChatServiceOptions } from './harness/chat/service.ts';
import { RoleService } from './harness/oma/roles.ts';
import { herdrNotRunning, noWorkspace, PaneStarter } from './harness/oma/paneStart.ts';
import { Background, settleAll } from './background.ts';
import { AutoStarter, type AutoStarterOptions, type AutoStartRuntimeView } from './harness/oma/autoStart.ts';
import { TeamTrust } from './harness/oma/teamTrust.ts';
import { installSkill, skillStatus, type SkillOptions } from './harness/oma/skill.ts';
import { ConflictScanner, type ConflictScannerOptions, type ScanPane } from '@oma/conflict-scanner';
import { serverVersion } from './version.ts';
import { defaultActionLog } from './git/actions.ts';
import { registerStatic } from './static.ts';
import type { LicenseService } from './license/service.ts';
import { registerLicenseRoutes } from './routes/license.ts';
import { findHerdrBin } from './adapters/herdr.ts';
import { anonymize, buildDiagnostics, ErrorCodeLog, osFamily } from './diagnostics.ts';
import { dirname, join } from 'node:path';
import { RemoteManager, type RemoteManagerOptions } from './remote/manager.ts';
import type { EventStream } from './remote/listener.ts';
import { registerRemoteRoutes } from './routes/remote.ts';
import { hasTeamOrHistory, ProjectList } from './projects.ts';

export interface AppOptions {
  bus?: Bus;
  logger?: boolean | { level: string };
  /** 트랜스크립트 어댑터 등의 상태 (GET /api/sources) */
  sources?: () => SourceStatus[];
  /** GET /api/sources 전에 아직 못 찾은 어댑터를 다시 감지한다 (연결 화면의 새로고침) */
  redetectSources?: () => Promise<void>;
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
  /** "바뀐 내용 기록 만들기" (D119). 기본: GitInitService (git allowlist runner). 테스트에서 바꾼다 */
  gitInit?: Pick<GitInitService, 'preview' | 'create' | 'undo'>;
  /** 저장소 안전 조작 (GitActions). 없으면 조작 라우트는 404 */
  actions?: ActionSource | ((llm: LlmClient, store: ConnectionStore) => ActionSource);
  /** 세션 토큰·허용 Origin (테스트용) */
  actionRoutes?: ActionRouteOptions;
  /**
   * 사용자 소유 하네스 폴더 (`~/.oh-my-agents`): role-guard 훅·역할 지문 (sec-25 S25-1/S25-2).
   * 없으면 둘 다 꺼짐 (테스트가 사용자 홈을 건드리지 않게) — index.ts가 넘긴다
   */
  harnessHome?: string;
  /** 오피스 하네스 `.oma/` (기본: bus의 오피스 + 읽기 전용 GitRunner로 OmaService) */
  harnessOffices?: HarnessSource;
  /** herdr pane 목록 (접두사 중복 검사·충돌 점검). herdr가 없으면 undefined */
  herdrPanes?: () => readonly ScanPane[];
  /** 충돌 점검 옵션 덮어쓰기 (테스트: 홈 폴더·주기·시계) */
  conflictOptions?: Pick<ConflictScannerOptions, 'home' | 'intervalMs' | 'now'>;
  /** `/oma-agent` 스킬 설치 위치의 홈·원본 (테스트용; 기본 사용자 홈 + 저장소 skill/) */
  skillOptions?: Partial<SkillOptions>;
  /** 오피스 하네스 런타임이 부를 herdr CLI (경로 또는 테스트용 함수). 없으면 지시를 보내지 않는다 */
  herdr?: string | HerdrExec;
  /** GET /api/herdr: is herdr installed right now (default: findHerdrBin, re-run on each request; tests inject) */
  herdrInstalled?: () => boolean;
  /** 런타임 옵션 덮어쓰기 (테스트: 타이머·시계) */
  runtimeOptions?: Pick<HarnessRuntimesOptions, 'runtime' | 'scanMs' | 'lockEnv' | 'screens' | 'takeoverPollMs' | 'takeoverDrainMs'>;
  /** 빠진 역할 자동 시작 옵션 덮어쓰기 (테스트: 주기·시계·한도) */
  autoStartOptions?: Pick<AutoStarterOptions, 'pollMs' | 'settleMs' | 'retryMs' | 'maxPanes' | 'now'>;
  /** Master chat timing (tests: tickMs 0, echoDelayMs 0) */
  chatOptions?: Pick<ChatServiceOptions, 'tickMs' | 'echoDelayMs' | 'now' | 'turns'>;
  /** 하네스 worktree·통합 머지·게이트용 git (기본: 쓰기 화이트리스트 GitRunner). false = worktree 없이 직렬 */
  runtimeGit?: GitPort | false;
  /** GET /api/info·snapshot.version 덮어쓰기 (기본: OMA_PORT 또는 4317, serverVersion(), defaultActionLog()) */
  info?: Partial<ServerInfo>;
  /** 빌드된 웹 앱 폴더를 같은 포트에서 내보낸다 (CLI 전용). 이때 이 서버 주소(info.port)도 허용 Origin이 된다 */
  webDir?: string;
  /** Team-feature license (ee/). Only passed when ee is on (OMA_EE=1 / config ee.enabled) — otherwise no /api/license, no network */
  license?: LicenseService;
  /** dev2-56 (qa-38 A1): projects kept listed (team or goal history) — default `<harnessHome>/projects.json`, memory without it */
  projects?: ProjectList;
  /** Phone access (B40) overrides for tests: data folder (default: config.json's folder), fake interfaces, loopback listen */
  remote?: Partial<Pick<RemoteManagerOptions, 'dir' | 'interfaces' | 'listenOn' | 'now' | 'checkMs' | 'home' | 'tailscaleIps' | 'wifiSsid'>>;
}

const NO_ACTIONS: ActionSource = {
  preview: async () => ({ error: 'unknown repo', status: 404 }),
  execute: async () => ({ error: 'unknown repo', status: 404 }),
  draft: async () => ({ error: 'unknown repo', status: 404 }),
  info: async () => ({ error: 'unknown repo', status: 404 }),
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
): Promise<{ app: FastifyInstance; bus: Bus; llm: LlmClient; harness: Harness; runtimes: HarnessRuntimes; conflicts: ConflictScanner; remote: RemoteManager; chat: ChatService }> {
  const bus = opts.bus ?? new Bus();
  const app = Fastify({ logger: opts.logger ?? false });
  // 홈 경로는 ~로 줄여 보여 준다
  const home = homedir();
  const logPath = opts.info?.actionsLogPath ?? defaultActionLog();
  const info: ServerInfo = {
    port: opts.info?.port ?? Number(process.env.OMA_PORT ?? 4317),
    version: opts.info?.version ?? serverVersion(),
    actionsLogPath: home && logPath.startsWith(`${home}/`) ? `~${logPath.slice(home.length)}` : logPath,
    ...(opts.license ? { ee: true } : {}),
    node: opts.info?.node ?? process.version,
    os: opts.info?.os ?? osFamily(),
    ...(opts.info?.desktop ? { desktop: true } : {}),
  };
  // One origin set for the gate and the action routes. When the server serves the web build itself (CLI),
  // its own address (actual port, incl. the port-fallback case) is an allowed origin too.
  const origins = opts.actionRoutes?.origins ?? allowedOrigins(process.env, opts.webDir ? info.port : undefined);
  // DNS rebinding / cross-origin pages / cross-origin WS: before every route (incl. /ws and the static files)
  registerLocalGate(app, origins);
  await app.register(websocket);

  // Recent API errors for "Copy diagnostics": status + route pattern + message code only (no raw URL, no message text)
  const errors = new ErrorCodeLog();
  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode < 400 || !req.url.startsWith('/api/')) return payload;
    let code = '';
    if (typeof payload === 'string') {
      try {
        const c = (JSON.parse(payload) as { errorMsg?: { code?: unknown } }).errorMsg?.code;
        if (typeof c === 'string') code = ` ${c}`;
      } catch {
        // not JSON
      }
    }
    errors.push(`${new Date().toISOString()} ${reply.statusCode} ${req.method} ${req.routeOptions.url ?? '(no route)'}${code}`);
    return payload;
  });

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/info', async () => info);
  // Live herdr check (re-runs detection, so "Check again" picks up a fresh install). connected = instructions can be sent
  const herdrInstalled = opts.herdrInstalled ?? (() => findHerdrBin() !== undefined);
  app.get('/api/agents', async () => bus.snapshot());
  app.get<{ Params: { id: string }; Querystring: { since?: string } }>('/api/agents/:id/log', async (req, reply) => {
    const raw = req.query.since;
    const since = raw === undefined || raw === '' ? undefined : Number(raw);
    if (since !== undefined && !Number.isFinite(since)) return reply.code(400).send({ error: 'since must be epoch ms' });
    const log = bus.log(req.params.id, since);
    if (!log) return reply.code(404).send({ error: 'unknown agent' });
    return { log };
  });
  app.get('/api/sources', async () => {
    await opts.redetectSources?.();
    return [...(opts.sources?.() ?? []), WEBHOOK_SOURCE];
  });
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
  // dev-93: work started after a request already answered (notes, scans, ticks, reconnects) — close() waits for it
  const bg = new Background((err) => app.log.warn({ err }, 'background work failed'));
  registerWebhookRoutes(app, emit);

  const fetchOpt = opts.fetch ? { fetch: opts.fetch } : {};
  const store = opts.connections ?? new ConnectionStore();
  const apiKey = opts.apiKey ?? new ApiKeyAdapter(store, fetchOpt);
  const llm = new LlmClient(store, emit, fetchOpt);
  const harness = opts.harness ?? noopHarness;
  const ctx: HarnessContext = { bus, agents: () => bus.snapshot().agents, llm };
  const actions = typeof opts.actions === 'function' ? opts.actions(llm, store) : (opts.actions ?? NO_ACTIONS);
  const { guard } = registerActionRoutes(app, actions, { ...opts.actionRoutes, origins });
  registerTaskRoutes(app, bus, harness, ctx, guard);
  registerConnectionRoutes(app, store, apiKey, emit, (id) => bus.remove(id), guard);
  registerRepoRoutes(app, opts.repos ?? EMPTY_REPOS);
  if (opts.license) registerLicenseRoutes(app, opts.license, guard);
  // qa-38 A1: kept projects (team or goal history) are offices too, with or without a live agent
  const projects = opts.projects ?? new ProjectList(opts.harnessHome ? { file: join(opts.harnessHome, 'projects.json') } : {});
  const offices = () => {
    const map = new Map<string, AgentOffice>();
    for (const p of projects.list()) map.set(p.id, p);
    for (const a of bus.snapshot().agents) if (a.office) map.set(a.office.id, a.office);
    return [...map.values()];
  };
  // D119: a project folder without git history gets one on the user's click (preview → confirm → create / undo)
  registerGitInitRoutes(
    app,
    opts.gitInit ??
      new GitInitService({
        runner: new GitRunner(),
        offices,
        ...(opts.harnessHome ? { logFile: join(opts.harnessHome, 'git-init.log') } : {}),
        onCreated: (id) => opts.repos?.recheck?.(id),
      }),
    guard,
  );
  // role-guard 훅 (D90) · 역할 지문 (S25-2) — 사용자 소유 폴더가 있을 때만
  const roleGuard = opts.harnessHome ? new GuardFiles(join(opts.harnessHome, 'guard')) : undefined;
  const roleTrust = opts.harnessHome ? new RoleTrust(join(opts.harnessHome, 'role-trust')) : undefined;
  const onRoleWritten = roleTrust ? (root: string, role: string, text: string | null) => roleTrust.record(root, role, text) : undefined;
  const oma =
    opts.harnessOffices ?? new OmaService({ offices, runner: new GitRunner(), ...(opts.herdrPanes ? { panes: opts.herdrPanes } : {}), ...(onRoleWritten ? { onRoleWritten } : {}) });

  const clients = new Set<WebSocket>();
  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };
  // Phone listener sockets subscribe here (their own client set, filtered there); local-only messages skip it
  const taps = new Set<(msg: ServerMessage) => void>();
  const broadcastLocal = (msg: ServerMessage) => {
    for (const ws of clients) send(ws, msg);
  };
  const broadcast = (msg: ServerMessage) => {
    broadcastLocal(msg);
    for (const tap of taps) tap(msg);
  };

  // 다른 하네스와의 충돌 점검 (런타임과 서로 참조: 런타임은 보류를 묻고, 점검은 런타임 상태를 본다)
  let conflicts: ConflictScanner | undefined;
  // 오피스 하네스 런타임 (`.oma/config.json`이 있는 오피스마다)
  const herdrExec = typeof opts.herdr === 'string' ? execHerdr(opts.herdr) : opts.herdr;
  // Is the herdr server answering (qa-23 M2: installed but not running must not read "connected"). Cached for 2 s
  let herdrProbe: { at: number; p: Promise<HerdrCheck['down'] | null> } | undefined;
  const herdrDown = (): Promise<HerdrCheck['down'] | null> => {
    if (!herdrExec) return Promise.resolve(null);
    if (!herdrProbe || Date.now() - herdrProbe.at > 2000)
      herdrProbe = {
        at: Date.now(),
        p: herdrExec(['agent', 'list'], 3000).then(
          () =>
            herdrExec(['workspace', 'list'], 3000).then(
              (out) => (noWorkspace(out) ? 'no-workspace' : null),
              () => null, // older herdr: no workspace list — not a reason to call it down
            ),
          (e: Error) => (herdrNotRunning(e) ? 'not-running' : 'error'),
        ),
      };
    return herdrProbe.p;
  };
  app.get('/api/herdr', async (): Promise<HerdrCheck> => {
    const down = await herdrDown();
    return { installed: herdrInstalled() || !!opts.herdr, connected: !!opts.herdr && (down === null || down === 'no-workspace'), started: !!opts.herdr, ...(down ? { down } : {}) };
  });
  // pane 띄우기 전 충돌 점검 (이름 공간·권한) — scanner는 아래에서 만든다
  const paneStarter = herdrExec ? new PaneStarter({ exec: herdrExec, scan: (id) => (conflicts ? conflicts.scan(id) : Promise.resolve([])), ...(roleGuard ? { guard: roleGuard } : {}) }) : undefined;
  const runtimeInfo: RuntimeInfoSource = (id: string) => (oma.runtimeInfo ? oma.runtimeInfo(id) : Promise.resolve({ error: 'harness runtime unavailable', status: 404 }));
  // 빠진 역할 자동 시작 (D49). 동의는 ~/.oh-my-agents/config.json (저장소 최상위마다)
  // D78 (plan-11 §5.5, dev-79): approved team per repo, in the auto-start consent store of the user config
  const teamTrust = new TeamTrust({
    store: { get: (root) => store.teamRecord(root), set: (root, rec) => store.setTeamRecord(root, rec), getScale: (root) => store.scaleRecord(root), setScale: (root, rec) => store.setScaleRecord(root, rec) },
    runner: new GitRunner(),
  });
  const teamInfo = async (id: string) => {
    const i = await runtimeInfo(id);
    return isOmaError(i) ? undefined : { root: i.root, prefix: i.config.prefix, roles: await i.roles() };
  };
  // qa-38 A1: an office with a project team (role files, an approved team) or goal / task history is kept in the project list
  const keepChecked = new Set<string>();
  const maybeKeep = async (o: AgentOffice | undefined, force = false) => {
    if (!o?.path || projects.has(o.id) || (!force && keepChecked.has(o.id))) return;
    keepChecked.add(o.id);
    if (hasTeamOrHistory(o.path) || (await store.teamRecord(o.path).catch(() => undefined))) projects.keep(o);
  };
  bus.on('agent', (a) => bg.run(maybeKeep(a.office)));
  // qa-38 B1: no D78 record for this repo = a team nobody approved here (read at most every 2 s — the runtime asks each tick)
  const teamSeen = new Map<string, { at: number; hold: boolean }>();
  const teamUnapproved = async (root: string) => {
    let c = teamSeen.get(root);
    if (!c || Date.now() - c.at >= 2000) {
      c = { at: Date.now(), hold: !(await store.teamRecord(root).catch(() => undefined)) };
      teamSeen.set(root, c);
    }
    return c.hold ? msg('task.teamApproval') : undefined;
  };
  /** offices set up in this session: their first runtime start isn't a "reconnect" */
  const justSetUp = new Set<string>();
  const approveTeamOf = async (id: string) => {
    const i = await teamInfo(id);
    teamSeen.clear();
    if (i) await teamTrust.approve(i);
  };
  const autoStarter: AutoStarter = new AutoStarter({
    exec: herdrExec,
    starter: paneStarter,
    heldBy: (id) => runtimes.heldElsewhere(id),
    info: async (id) => {
      const i = await runtimeInfo(id);
      return isOmaError(i) ? i : { root: i.root, prefix: i.config.prefix, roles: await i.roles() };
    },
    settings: { get: (root) => store.autoStart(root), set: (root, on) => store.setAutoStart(root, on) },
    // D78 (dev-79): the consent is the approved team record (same autoStart store) — matching team = no question
    team: { check: (i) => teamTrust.check(i), approve: (i, keep) => (teamSeen.clear(), teamTrust.approve(i, keep)), forget: (root) => (teamSeen.clear(), teamTrust.forget(root)), roleApproved: (i, role) => teamTrust.roleApproved(i, role), approveRole: (i, role) => teamTrust.approveRole(i, role) },
    onReconnect: (id) => runtimes.noteReconnected(id),
    ...(roleTrust ? { roleHeld: async (root: string, role: string) => !!(await roleTrust.hold(root, role)), acceptRoleFile: (root: string, role: string) => roleTrust.accept(root, role) } : {}),
    summaryLang: () => store.uiLang(),
    runtime: (id): AutoStartRuntimeView | undefined => {
      const r: HarnessRuntime | undefined = runtimes.running(id);
      if (!r) return undefined;
      return {
        needed: [...new Set(r.tasks().flatMap((t) => (t.status === 'queued' && t.role ? [t.role] : [])))],
        budgetStop: r.runtimeState().budget?.state === 'stop',
        limitedKinds: new Set(runtimes.limits.active().map((l) => l.kind as string)),
        parallel: !!r.runtimeState().worktrees,
        busyAgents: new Set(r.tasks().flatMap((t) => (t.status === 'running' && t.assigneeName ? [t.assigneeName] : []))),
      };
    },
    onChange: (id) => bg.run(runtimes.running(id)?.tick()),
    // dev2-46: `master` is defined below; this runs only after a request
    onScaled: (id, agent, role) => bg.run(master.noteAgentAdded(id, agent, role)),
    log: (msg, extra) => app.log.info(extra ?? {}, msg),
    ...opts.autoStartOptions,
  });
  // NS1a: Master 대화의 제안 카드·진행 줄·합치기 카드·권한 질문 (plan-16 D108/D117/D118). 진행 줄은 로컬에만 (명령 글이 들어 있다)
  const master: MasterFlow = new MasterFlow({
    office: async (id) => {
      const i = await runtimeInfo(id);
      return isOmaError(i) ? i : { root: i.root, prefix: i.config.prefix, roles: i.roles, lang: i.config.lang.worker };
    },
    runtime: (id) => runtimes.get(id),
    // NS1b: 제안의 새 역할 = 앱이 쓰는 역할 파일 (역할 지문 기록) + 보호 설정으로 띄우는 pane. roleService는 아래에서 만든다
    roles: {
      create: (id, name, text) => roleService.createFromText(id, name, text),
      start: (id, name) => roleService.start(id, name),
      // dev2-44 B4: the user's accept adds just these roles to the approved team (D78) — teamTrust is defined above
      approve: async (id, names) => {
        const i = await teamInfo(id);
        if (i) await teamTrust.addRoles(i, names);
      },
    },
    takeoverBusy: (id) => runtimes.takeoverBusy(id),
    peekRuntime: (id) => runtimes.running(id),
    takeoverPhase: (id) => runtimes.takeoverPhase(id),
    // 개수·머리만 (글 없음) → 폰 배지도 받는다
    onInbox: (officeId, count, head, asking) => broadcast({ type: 'inbox', officeId, count, head, ...(asking.length ? { asking } : {}) }),
    ...(opts.runtimeGit === false ? {} : { git: opts.runtimeGit ?? new GitRunner() }),
    herdr: herdrExec,
    ...(roleGuard ? { guard: { write: (root: string, name: string, policy: GuardPolicy) => roleGuard.writePolicy(root, name, policy) } } : {}),
    broadcast: (officeId, event) => broadcastLocal({ type: 'progress', officeId, event }),
    log: (msg, extra) => app.log.info(extra ?? {}, msg),
  });
  const runtimes: HarnessRuntimes = new HarnessRuntimes({
    info: runtimeInfo,
    // the lock says which port this server answers on (qa-27 U4: "another SaturnLoft — this Mac · port 4427"); tests override lockEnv
    lockEnv: { port: info.port },
    offices: () => offices().filter((o) => o.path),
    ...(oma.committed ? { committed: (root: string) => oma.committed!(root) } : {}),
    // OMA_HARNESS가 없으면 오피스는 리더 계획 (plan-12 H7b): 리더 pane이 없으면 예전처럼 목표 = Task 1개 (나누지 않았다고 알림)
    planner: harness.id === 'noop' ? leadPlanner(harness) : harness,
    ctx,
    herdr: herdrExec,
    ...(herdrExec ? { autoStart: (officeId: string, prefix: string) => autoStarter.port(officeId, prefix) } : {}),
    onTask: (officeId, task) => {
      broadcast({ type: 'task', officeId, task });
      bg.run(master.onTask(officeId, task, runtimes.running(officeId)));
    },
    onState: (runtime) => broadcast({ type: 'harness-runtime', officeId: runtime.officeId, runtime }),
    onGates: (officeId, gates) => {
      broadcast({ type: 'gates', officeId, gates });
      bg.run(master.onGates(officeId, gates, runtimes.running(officeId)));
    },
    // 이어받기 (dev-73): 로컬 화면이 열려 있으면 보유자가 10초 [거절] 기회를 준다. 넘겨주면 그 오피스의 자동 시작을 멈춘다
    screens: () => clients.size,
    onHandedOver: (id) => bg.run(autoStarter.cancel(id)),
    takeoverConfirm: { get: (root: string) => store.takeoverConfirm(root), set: (root: string, on: boolean) => store.setTakeoverConfirm(root, on) },
    ...(opts.runtimeGit === false ? {} : { git: opts.runtimeGit ?? new GitRunner() }),
    // 오피스 캐릭터 "지금 하는 일": meta.harnessTask (null = 뗌)
    // sec-25: 사용자 설정(홈)의 orchestration·하루 상한, 역할 지문 보류, role-guard 정책, 비밀 가리기
    extras: (_officeId, root) => ({
      orchestration: async () => (await store.harnessSettings(root)).orchestration,
      orchestrationDeclined: async () => (await store.harnessSettings(root)).declinedLocal,
      dailyCaps: async () => (await store.harnessSettings(root)).dailyCaps,
      redact: redactSecrets,
      ...(roleTrust ? { roleHold: (role: RoleDef) => roleTrust.hold(root, role.name) } : {}),
      // qa-38 B1: a team with no approval record (made outside the app, never OK'd) gets no work until [맡기기] (D78 store)
      ...(opts.harnessHome ? { teamHold: () => teamUnapproved(root) } : {}),
      ...(roleGuard ? { guard: { write: (name: string, policy: GuardPolicy) => roleGuard.writePolicy(root, name, policy), read: (name: string) => roleGuard.readPolicy(root, name) } } : {}),
    }),
    onAssign: (agentId, a) => {
      const agent = bus.snapshot().agents.find((x) => x.id === agentId);
      bus.emit({ agentId, source: agent?.source ?? 'claude-code', kind: 'idle', mode: 'meta', ts: Date.now(), meta: { harnessTask: a } });
    },
    log: (msg, extra) => app.log.info(extra ?? {}, msg),
    holds: (officeId) => conflicts?.holds(officeId) ?? { agents: {} },
    summaryLang: () => store.uiLang(),
    // 오피스 첫 활성화 → 충돌 점검
    onStarted: (officeId) => {
      bg.run(conflicts?.scan(officeId));
      bg.run(maybeKeep(offices().find((o) => o.id === officeId), true));
      // D78: an approved team reconnects by itself (server start, restart, takeover) — not right after the wizard made it
      if (!justSetUp.delete(officeId)) bg.run(autoStarter.reconnect(officeId));
    },
    ...opts.runtimeOptions,
  });
  const gitRead = opts.runtimeGit === false ? undefined : (opts.runtimeGit ?? new GitRunner());
  conflicts = new ConflictScanner({
    info: (id) => (oma.runtimeInfo ? oma.runtimeInfo(id) : Promise.resolve({ error: 'harness runtime unavailable', status: 404 })),
    offices: () => offices().filter((o) => o.path),
    ...(opts.herdrPanes ? { panes: opts.herdrPanes } : {}),
    agents: () => bus.snapshot().agents,
    runtimes,
    limits: () => runtimes.limits.active(),
    ...(gitRead ? { git: (args: string[], cwd: string) => gitRead.git(args, { cwd }) } : {}),
    onConflicts: (officeId, list) => broadcast({ type: 'conflicts', officeId, conflicts: list }),
    log: (msg, extra) => app.log.info(extra ?? {}, msg),
    ...opts.conflictOptions,
  });
  const scanner = conflicts;
  // M4: while another live SaturnLoft server holds this office's `.oma/lock`, this one doesn't start panes or change `.oma/`
  const officeGuard: CsrfGuard = async (req, reply) => {
    const r = await guard(req, reply);
    if (reply.sent) return r;
    const id = (req.params as { id?: unknown } | undefined)?.id;
    if (typeof id !== 'string') return;
    const held = await runtimes.heldElsewhere(id);
    if (held) return reply.code(409).send(errBody(omaError(409, msg('lock.heldBy', { pid: held.pid, host: held.host }))));
  };
  const withRuntime = (id: string, s: HarnessStatus | OmaError): HarnessStatus | OmaError => {
    if (isOmaError(s) || s.notRepo) return s;
    const rt = runtimes.peek(id);
    return rt ? { ...s, ...(rt.budget ? { budget: rt.budget } : {}), limits: rt.limits ?? [] } : s;
  };
  registerHarnessRoutes(
    app,
    {
      // 런타임이 떠 있으면 오늘 예산·레이트리밋을 붙인다
      status: async (id) => withRuntime(id, await oma.status(id)),
      view: async (id) => withRuntime(id, await (oma.view ? oma.view(id) : oma.status(id))),
      prefixCheck: (id, p) => oma.prefixCheck(id, p),
      // 초기화하면 바로 런타임을 띄운다
      init: async (id, body) => {
        const r = await oma.init(id, body);
        if (!isOmaError(r)) {
          // D78: finishing the wizard approves this team — reopening the project later reconnects without asking
          await approveTeamOf(id).catch(() => undefined);
          justSetUp.add(id);
          bg.run(runtimes.get(id));
        }
        return r;
      },
    },
    officeGuard,
  );
  registerRuntimeRoutes(app, runtimes, guard);
  registerMasterRoutes(app, master, guard, () => offices().filter((o) => o.path).map((o) => o.id));
  registerHarnessSecurityRoutes(
    app,
    {
      office: async (id) => {
        const i = await runtimeInfo(id);
        return isOmaError(i) ? i : { root: i.root, localOrchestration: (i.readConfig ? await i.readConfig().catch(() => null) : i.config)?.orchestration };
      },
      changed: (id) => bg.run(runtimes.running(id)?.tick()),
      // dev3-55: the role-trust card listed this role's team change → approve exactly that role (never the whole team)
      roleAccepted: async (id, role) => {
        const i = await teamInfo(id);
        if (i) await teamTrust.acceptRoles(i, [role]);
        autoStarter.teamApproved(id);
      },
      teamChanges: async (id) => {
        const i = await teamInfo(id);
        if (!i) return [];
        const v = await teamTrust.check(i);
        return v.state === 'changed' ? v.changes : [];
      },
      ...(paneStarter ? { guardedAgents: (root: string) => paneStarter.guardedAgents(root) } : {}),
    },
    store,
    roleTrust,
    guard,
  );
  // sec-26 S26-1: conflict actions rewrite `.oma/roles/*.md` and `.oma/conflicts.json` — same M4 rule as the other `.oma/` writers.
  // The route's :id is a conflict id, so look up its office first (unknown conflict → the route's own 404)
  const conflictGuard: CsrfGuard = async (req, reply) => {
    const r = await guard(req, reply);
    if (reply.sent) return r;
    const id = (req.params as { id?: unknown } | undefined)?.id;
    const officeId = typeof id === 'string' ? scanner.officeOf(id) : undefined;
    if (!officeId) return;
    const held = await runtimes.heldElsewhere(officeId);
    if (held) return reply.code(409).send(errBody(omaError(409, msg('lock.heldBy', { pid: held.pid, host: held.host }))));
  };
  registerConflictRoutes(app, scanner, guard, conflictGuard);
  const roleService = new RoleService({
    status: (id) => oma.status(id),
    ...(opts.herdrPanes ? { panes: opts.herdrPanes } : {}),
    ...(paneStarter ? { starter: paneStarter } : {}),
    // 역할이 바뀌면 다시 점검 (dev-21 메모 4)
    onChange: (id) => bg.run(scanner.scan(id)),
    // 손으로 띄운 담당도 핸드셰이크
    onStarted: (id, prefix, role, root, r) => autoStarter.adopt(id, prefix, role, root, r),
    ...(onRoleWritten ? { onRoleWritten } : {}),
    teamHolds: (id, role) => autoStarter.teamHolds(id, role),
    retired: (id) => autoStarter.retired(id),
    // dev3-52 (qa-31 #8): a role the user adds in the Team roles editor is approved right away (like a chat-accepted role,
    // dev2-44); a removed one leaves the record. Then autostart may start it without asking (D78)
    onTeamEdited: async (id, change) => {
      const i = await teamInfo(id);
      if (!i) return;
      if (change.removed.length) await teamTrust.removeRoles(i, change.removed);
      if (change.added.length) await teamTrust.addRoles(i, change.added);
      // dev3-54 (qa-33 N2): a deleted role's idle panes close now (busy ones stay listed until they can be closed)
      if (change.removed.length) await autoStarter.retire(id, change.removed);
      autoStarter.teamApproved(id);
    },
  });
  registerAutoStartRoutes(app, autoStarter, officeGuard);
  // Master chat (plan-11 D79): laptop only, CSRF + office lock guard
  // NS1a turn hooks (dev2-38): before a chat line goes to the lead the flow numbers the turn and adds its note (where a goal
  // proposal may be written); after the reply it turns that proposal into a card. Tests can replace them via chatOptions.turns
  const chat = new ChatService({
    runtimes,
    turns: (id) => ({
      begin: (lead) => master.chatTurn(id, lead).then((r) => (isOmaError(r) ? undefined : r)),
      done: (lead, n) => master.afterChatTurn(id, lead, n).then(() => undefined),
    }),
    ...opts.chatOptions,
    log: (m, extra) => app.log.info(extra ?? {}, m),
  });
  chat.start();
  app.addHook('onClose', async () => chat.stop());
  registerChatRoutes(app, chat, officeGuard);
  const skillOpts: SkillOptions = { home: opts.skillOptions?.home ?? home, ...(opts.skillOptions?.source ? { source: opts.skillOptions.source } : {}) };
  registerRoleRoutes(app, roleService, { status: () => skillStatus(skillOpts), install: (body) => installSkill(skillOpts, body) }, officeGuard);

  // The web app's language (dev-70): agents write result summary values in it. Local UI only (the phone listener is GET-only)
  app.get('/api/ui-lang', async () => ({ lang: await store.uiLang() }));
  app.put('/api/ui-lang', { preHandler: guard }, async (req, reply) => {
    const lang = (req.body as { lang?: unknown } | undefined)?.lang;
    if (!isSummaryLang(lang)) return reply.code(400).send({ error: 'lang must be en or ko' });
    await store.setUiLang(lang);
    return { lang };
  });

  // "Copy diagnostics" (B38): plain text, same-origin only (local gate). Nothing is uploaded — the user copies it
  app.get('/api/diagnostics', async (_req, reply) => {
    const agents = bus.snapshot().agents;
    const text = buildDiagnostics({
      version: info.version,
      node: info.node,
      sources: [...(opts.sources?.() ?? []), WEBHOOK_SOURCE],
      agents,
      harness: harness.id,
      runtimes: runtimes.snapshot().runtimes.length,
      errors: errors.list(),
    });
    const repos = [...offices().map((o) => ({ name: o.name, path: o.path })), ...(opts.repos?.list() ?? []).map((r) => ({ name: r.name, path: r.path }))];
    reply.type('text/plain; charset=utf-8').header('cache-control', 'no-store');
    return anonymize(text, { home, repos });
  });

  const snapshot = (): ServerMessage => {
    const snap = bus.snapshot();
    const rt = runtimes.snapshot();
    return { type: 'snapshot', agents: snap.agents.map(wireAgent), tasks: [...snap.tasks, ...rt.tasks], repos: opts.repos?.list() ?? [], runtimes: rt.runtimes, conflicts: scanner.snapshot(), projects: projects.list(), version: info.version };
  };
  projects.onChange = (list) => broadcast({ type: 'projects', projects: list });
  // the user takes a kept project off the list (it comes back only with a new team / goal there)
  app.delete('/api/projects/:id', { preHandler: guard }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!projects.forget(id)) return reply.code(404).send({ error: 'unknown project' });
    keepChecked.add(id);
    return { ok: true };
  });
  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    send(socket, snapshot());
  });

  // Phone access (B40 slice 1): settings/devices/log routes here (127.0.0.1); the second listener only opens on request
  const stream: EventStream = {
    snapshot,
    subscribe: (fn) => {
      taps.add(fn);
      return () => taps.delete(fn);
    },
  };
  const remote = new RemoteManager({
    settings: store,
    dir: opts.remote?.dir ?? dirname(store.path),
    local: app,
    stream,
    localPort: info.port,
    ...(opts.webDir ? { webDir: opts.webDir } : {}),
    ...opts.remote,
    onStatus: (status) => broadcastLocal({ type: 'remote', status }),
  });
  registerRemoteRoutes(app, remote, guard);
  // 웹 빌드 (CLI만): 모든 라우트 다음 — 와일드카드라 /api·/ws보다 뒤에 둔다 (게이트는 전역 onRequest라 이것도 막는다)
  if (opts.webDir) registerStatic(app, opts.webDir);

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
    await remote.stop();
    await scanner.stop();
    autoStarter.stop();
    master.stop();
    // dev-93: let in-flight handshakes, notes, scans and ticks finish before the runtimes stop (capped, never hangs a close)
    await settleAll([autoStarter, bg]);
    await runtimes.stop();
    for (const off of offs) off();
    for (const ws of clients) ws.close();
    clients.clear();
  });

  return { app, bus, llm, harness, runtimes, conflicts: scanner, remote, chat };
}
